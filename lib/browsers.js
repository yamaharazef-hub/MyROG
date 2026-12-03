'use strict';
/**
 * Browser detection + app-window launching (zero dependencies).
 *
 * A web-based launcher UI cannot literally contain a native browser window,
 * but it can hand the URL to a real browser engine in a chromeless "app"
 * window (Edge/Chrome `--app=`) or fullscreen kiosk (Firefox `--kiosk`) —
 * one click from a tile, and streaming sites play exactly like they do in
 * the browser itself (real JS, real codecs, real cookies).
 *
 * Detection order for `auto`: firefox → edge → chrome → default browser.
 */
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const IS_WIN = process.platform === 'win32';
const IS_MAC = process.platform === 'darwin';

function firstExisting(list) {
  for (const p of list) {
    try {
      if (p && fs.existsSync(p)) return p;
    } catch (_) { /* ignore */ }
  }
  return null;
}

function whichBin(names) {
  for (const n of names) {
    try {
      const r = spawnSync(IS_WIN ? 'where.exe' : 'which', [n], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 3000
      });
      if (r && r.status === 0 && r.stdout) {
        const first = String(r.stdout).split(/\r?\n/)[0].trim();
        if (first) return first;
      }
    } catch (_) { /* ignore */ }
  }
  return null;
}

/** Full detection — cheap fs checks first, PATH lookups as backup. */
function detect() {
  const out = { firefox: null, edge: null, chrome: null, defaultAvailable: false, platform: process.platform };
  if (IS_WIN) {
    const pf = process.env.ProgramFiles || 'C:\\Program Files';
    const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const local = process.env.LOCALAPPDATA || '';
    out.firefox = firstExisting([
      path.join(pf, 'Mozilla Firefox', 'firefox.exe'),
      path.join(pf86, 'Mozilla Firefox', 'firefox.exe'),
      local ? path.join(local, 'Mozilla Firefox', 'firefox.exe') : null
    ]);
    out.edge = firstExisting([
      path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      local ? path.join(local, 'Microsoft', 'Edge', 'Application', 'msedge.exe') : null
    ]);
    out.chrome = firstExisting([
      path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      local ? path.join(local, 'Google', 'Chrome', 'Application', 'chrome.exe') : null
    ]);
    if (!out.firefox) out.firefox = whichBin(['firefox']);
    if (!out.edge) out.edge = whichBin(['msedge']);
    if (!out.chrome) out.chrome = whichBin(['chrome']);
    out.defaultAvailable = true; // `start` always exists on Windows
  } else if (IS_MAC) {
    const home = process.env.HOME || '';
    out.firefox = firstExisting([
      '/Applications/Firefox.app/Contents/MacOS/firefox',
      home ? path.join(home, 'Applications/Firefox.app/Contents/MacOS/firefox') : null
    ]);
    out.edge = firstExisting(['/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge']);
    out.chrome = firstExisting([
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      home ? path.join(home, 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome') : null
    ]);
    out.defaultAvailable = true; // `open` always exists on macOS
  } else {
    out.firefox = whichBin(['firefox', 'firefox-esr']);
    out.edge = whichBin(['microsoft-edge', 'microsoft-edge-stable']);
    out.chrome = whichBin(['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser']);
    out.defaultAvailable = !!whichBin(['xdg-open']);
  }
  return out;
}

let cached = null;
let cachedAt = 0;
const CACHE_MS = 60000;

function getBrowsers(force) {
  if (!force && cached && Date.now() - cachedAt < CACHE_MS) return cached;
  cached = detect();
  cachedAt = Date.now();
  return cached;
}

function openDefault(url) {
  const opts = { stdio: 'ignore', detached: true, windowsHide: true };
  if (IS_WIN) return spawn('cmd.exe', ['/c', 'start', '', url], opts);
  if (IS_MAC) return spawn('open', [url], opts);
  return spawn('xdg-open', [url], opts);
}

/**
 * Launch `url` in a browser window.
 * choice: 'auto' | 'firefox' | 'edge' | 'chrome' | 'default'
 * kiosk:  fullscreen where supported (ignored for the default-browser fallback)
 * Returns { browser: 'firefox'|'edge'|'chrome'|'default', exe?, kiosk } —
 * never throws for a missing browser; falls back to the system default.
 */
function launchBrowser(game, url, choice, kiosk) {
  const found = getBrowsers();
  const want = ['firefox', 'edge', 'chrome'].includes(choice) ? [choice] : ['firefox', 'edge', 'chrome'];

  if (choice !== 'default') {
    for (const c of want) {
      const exe = found[c];
      if (!exe) continue;
      const args = [];
      if (c === 'firefox') {
        // Firefox has no --app mode: kiosk (fullscreen) or a plain new window
        args.push(kiosk ? '--kiosk' : '--new-window', url);
      } else {
        if (kiosk) args.push('--kiosk');
        args.push('--app=' + url);
      }
      try {
        const child = spawn(exe, args, { stdio: 'ignore', detached: true, windowsHide: true });
        child.on('error', () => { /* exe vanished between detect and spawn — ignore */ });
        child.unref();
        return { browser: c, exe, kiosk: !!kiosk && c !== 'default' };
      } catch (_) { /* fall through to default */ }
    }
  }

  // default browser (normal tab/window — no chromeless mode available)
  try {
    const child = openDefault(url);
    child.on('error', () => { /* ignore */ });
    child.unref();
  } catch (_) { /* ignore */ }
  return { browser: 'default', kiosk: false };
}

module.exports = { getBrowsers, launchBrowser };