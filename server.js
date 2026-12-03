#!/usr/bin/env node
'use strict';
/**
 * MyROG Launcher — zero-dependency Node.js server.
 *
 * Serves the launcher UI and a small JSON API for:
 *   - library CRUD (games from ANY source: exe, .lnk, URIs, commands)
 *   - launching games + running-process tracking + playtime
 *   - Steam library import (appmanifest parsing, multi-library)
 *   - folder scanning for executables / shortcuts
 *   - cover image upload
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const store = require('./lib/store');
const launch = require('./lib/launch');
const steamLib = require('./lib/steam');
const scanLib = require('./lib/scan');
const webview = require('./lib/webview');
const browsers = require('./lib/browsers');
const jellyfin = require('./lib/jellyfin');

const PORT = Number(process.env.PORT || 8383);
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, 'public');
const MAX_BODY = 12 * 1024 * 1024; // 12 MB — enough for cover uploads
const NO_DEMO = process.env.MYROG_NO_DEMO === '1' || process.env.MYROG_NO_DEMO === 'true';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2'
};

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body)
  });
  res.end(body);
}

function sendFail(res, err) {
  const status = err && err.status ? err.status : 500;
  if (status >= 500) console.error('[myrog]', err);
  sendJson(res, status, { error: (err && err.message) || 'Internal server error' });
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(httpError(413, 'Payload too large (max 12 MB)'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJsonBody(req) {
  const buf = await readBody(req);
  if (!buf.length) return {};
  try {
    return JSON.parse(buf.toString('utf8'));
  } catch (_) {
    throw httpError(400, 'Invalid JSON body');
  }
}

function cleanStr(v, max) {
  return typeof v === 'string' ? v.slice(0, max || 4000) : '';
}

const GAME_TYPES = new Set(['exe', 'uri', 'command', 'web']);
const WEB_MODES = new Set(['proxy', 'direct', 'external']);
const BROWSER_CHOICES = new Set(['auto', 'firefox', 'edge', 'chrome', 'default']);
const ID_RE = /^[A-Za-z0-9_-]{6,64}$/;
const COVER_ID_RE = /^[A-Za-z0-9_-]{6,64}$/;

/* ------------------------------------------------------------------ */
/* game normalization                                                  */
/* ------------------------------------------------------------------ */

function makeGame(body, base) {
  base = base || {};
  const id = ID_RE.test(body.id || '') ? body.id : (base.id || crypto.randomUUID());
  const srcIn = body.source && typeof body.source === 'object' ? body.source : base.source || {};
  const type = GAME_TYPES.has(srcIn.type) ? srcIn.type : 'exe';
  const name = cleanStr(body.name !== undefined ? body.name : base.name, 120).trim();

  // web view mode: explicit → legacy openExternal → inherited from base → default
  let webMode = null;
  if (type === 'web') {
    webMode = WEB_MODES.has(body.webMode) ? body.webMode : null;
    if (!webMode && body.openExternal !== undefined) webMode = body.openExternal ? 'external' : 'direct';
    if (!webMode && base && WEB_MODES.has(base.webMode)) webMode = base.webMode;
    if (!webMode && base && base.openExternal) webMode = 'external';
    if (!webMode) webMode = 'direct';
  }

  const game = {
    id,
    name: name || 'Untitled',
    category:
      cleanStr(body.category !== undefined ? body.category : base.category, 40).trim() ||
      store.getSettings().defaultCategory ||
      'Other',
    favorite: body.favorite !== undefined ? !!body.favorite : !!base.favorite,
    notes: cleanStr(body.notes !== undefined ? body.notes : base.notes, 2000),
    source: {
      type,
      target: cleanStr(srcIn.target !== undefined ? srcIn.target : base.source && base.source.target, 1000).trim(),
      args: cleanStr(srcIn.args !== undefined ? srcIn.args : base.source && base.source.args, 1000),
      cwd: cleanStr(srcIn.cwd !== undefined ? srcIn.cwd : base.source && base.source.cwd, 1000)
    },
    coverUrl: cleanStr(body.coverUrl !== undefined ? body.coverUrl : base.coverUrl, 500).trim(),
    coverFile: cleanStr(body.coverFile !== undefined ? body.coverFile : base.coverFile, 200).trim(),
    ...(type === 'web'
      ? {
          webMode,
          webProxyAll:
            body.webProxyAll !== undefined ? !!body.webProxyAll : !!(base && base.webProxyAll),
          openExternal: webMode === 'external', // kept in sync for backwards compat
          // v1.3.0: launch in a real browser window (Firefox kiosk / Edge-Chrome
          // app mode) instead of the embedded player — the most reliable way to
          // play sites whose players resist proxying
          browserApp: body.browserApp !== undefined ? !!body.browserApp : !!(base && base.browserApp),
          browserChoice: BROWSER_CHOICES.has(body.browserChoice)
            ? body.browserChoice
            : base && BROWSER_CHOICES.has(base.browserChoice)
              ? base.browserChoice
              : 'auto',
          browserKiosk:
            body.browserKiosk !== undefined
              ? !!body.browserKiosk
              : base
                ? base.browserKiosk !== false
                : true
        }
      : {}),
    createdAt: Number.isFinite(body.createdAt) ? body.createdAt : base.createdAt || Date.now(),
    lastPlayedAt: Number.isFinite(body.lastPlayedAt) ? body.lastPlayedAt : base.lastPlayedAt || 0,
    playSeconds: Number.isFinite(body.playSeconds) ? Math.max(0, body.playSeconds) : base.playSeconds || 0,
    launchCount: Number.isFinite(body.launchCount) ? Math.max(0, body.launchCount) : base.launchCount || 0
  };
  if (!game.source.target) throw httpError(400, 'A target (path, URI or command) is required.');
  if (type === 'web' && !/^https?:\/\//i.test(game.source.target)) {
    throw httpError(400, 'Web apps need an http:// or https:// URL');
  }
  if (game.coverUrl && !/^(https?:|file:|\/)/i.test(game.coverUrl)) game.coverUrl = '';
  return game;
}

/* ------------------------------------------------------------------ */
/* demo seeding (first run only)                                       */
/* ------------------------------------------------------------------ */

function seedDemoIfNeeded() {
  const lib = store.getLibrary();
  const settings = store.getSettings();
  if (NO_DEMO || settings.demoSeeded || lib.games.length > 0) return;
  const cdn = 'https://cdn.cloudflare.steamstatic.com/steam/apps/';
  const demos = [
    {
      name: 'Counter-Strike 2',
      category: 'Demo',
      coverUrl: cdn + '730/header.jpg',
      notes: 'Sample tile from the MyROG demo library — delete me.',
      source: { type: 'uri', target: 'steam://rungameid/730', args: '', cwd: '' }
    },
    {
      name: 'Dota 2',
      category: 'Demo',
      coverUrl: cdn + '570/header.jpg',
      notes: 'Sample tile from the MyROG demo library — delete me.',
      source: { type: 'uri', target: 'steam://rungameid/570', args: '', cwd: '' }
    },
    {
      name: 'Demo: 10s countdown',
      category: 'Demo',
      notes: 'Runs a shell command — shows live "running" state + playtime. Delete me.',
      source: { type: 'command', target: 'sleep 10 || timeout /t 10', args: '', cwd: '' }
    },
    {
      name: 'MOVY — Movies & TV',
      category: 'Streaming',
      webMode: 'proxy',
      webProxyAll: true,
      browserApp: false,
      browserChoice: 'auto',
      browserKiosk: true,
      notes: 'Streaming site — plays inside the launcher via the built-in proxy player (embedded players and media are relayed too). Video trouble? ✎ Edit → "Open in a real browser window" (Firefox/Edge/Chrome), or toggle "Route all media through launcher".',
      source: { type: 'web', target: 'https://www.movy.sx/', args: '', cwd: '' }
    }
  ];
  for (const d of demos) {
    const game = makeGame(d);
    // bundle a local cover for the MOVY web tile if shipped
    if (game.category === 'Streaming' && game.source.type === 'web') {
      const bundled = path.join(__dirname, 'assets', 'movy-cover.png');
      if (fs.existsSync(bundled)) {
        const fileName = game.id + '.png';
        fs.mkdirSync(store.COVERS_DIR, { recursive: true });
        fs.copyFileSync(bundled, path.join(store.COVERS_DIR, fileName));
        game.coverFile = fileName;
      }
    }
    store.upsertGame(game);
  }
  settings.demoSeeded = true;
  store.saveSettings(settings);
  console.log('[myrog] seeded demo + streaming tiles — delete them anytime');
}

/* ------------------------------------------------------------------ */
/* one-time migrations                                                */
/* ------------------------------------------------------------------ */

/**
 * v1.3.0: web tiles whose proxy player is clearly not working get promoted to
 * launch a real browser window instead (Firefox kiosk / Edge-Chrome app mode).
 * Only touches tiles still on the default proxy mode with a history of failed
 * proxy launches — any tile the user configured explicitly is left alone.
 */
function migrateBrowserApp() {
  const lib = store.getLibrary();
  let flipped = 0;
  for (const g of lib.games) {
    if (!g || !g.source || g.source.type !== 'web') continue;
    if (g.webMode && g.webMode !== 'proxy') continue;
    if (g.browserApp) continue;
    if (g.openExternal === true || g.webMode === 'external') continue;
    const target = String(g.source.target || '').trim();
    if (!/^https?:\/\//i.test(target)) continue;
    // Only flip tiles the user has actually tried through the proxy and given
    // up on: at least one launch recorded in the last 14 days.
    if ((g.launchCount || 0) < 1 || (g.lastPlayedAt || 0) < Date.now() - 14 * 86400000) continue;
    g.browserApp = true;
    g.browserChoice = g.browserChoice || 'auto';
    g.browserKiosk = g.browserKiosk !== false;
    store.upsertGame(g);
    flipped += 1;
  }
  if (flipped) console.log('[myrog] migrated ' + flipped + ' web tile(s) to browser-window playback');
  return flipped;
}

function migrateWebModes() {
  // v1.1.0: web tiles gained an explicit webMode (proxy | direct | external).
  // The v1.0.x MOVY tile was forced to external because movy.sx blocks iframe
  // embedding — the built-in proxy player now solves that, so flip the seeded
  // tile back to in-launcher playback. Tiles the user configured themselves
  // (any explicit webMode) are left untouched.
  const lib = store.getLibrary();
  const settings = store.getSettings();
  let changed = false;
  for (const g of lib.games) {
    if (!g.source || g.source.type !== 'web' || g.webMode) continue;
    if (g.openExternal && /movy/i.test(String(g.name)) && /movy\.sx/i.test(String(g.source.target || ''))) {
      g.webMode = 'proxy';
      g.openExternal = false;
      store.upsertGame(g);
      changed = true;
    }
  }
  // v1.2.0: the seeded MOVY tile gets "route all media" by default — third-party
  // player embeds and stream hosts routinely block/CORS-stall requests that come
  // from the launcher origin, so relaying everything is what makes playback work.
  // One-time: users can turn it off afterwards and it will not be re-flipped.
  if (!settings.proxyAllSeeded) {
    for (const g of lib.games) {
      if (
        g.source && g.source.type === 'web' && g.webMode === 'proxy' && !g.webProxyAll &&
        /movy/i.test(String(g.name)) && /movy\.sx/i.test(String(g.source.target || ''))
      ) {
        g.webProxyAll = true;
        store.upsertGame(g);
        changed = true;
      }
    }
    settings.proxyAllSeeded = true;
    store.saveSettings(settings);
  }
  if (changed) console.log('[myrog] web-tile migrations applied (proxy player + route-all media)');
}

/* ------------------------------------------------------------------ */
/* routes                                                              */
/* ------------------------------------------------------------------ */

async function handleApi(req, res, pathname, searchParams) {
  const method = req.method;

  /* --- health / state --- */
  if (method === 'GET' && pathname === '/api/webview/debug') {
    return sendJson(res, 200, webview.getDebug());
  }

  if (method === 'GET' && pathname === '/api/browsers') {
    return sendJson(res, 200, browsers.getBrowsers());
  }

  // v1.4.0: look for a Jellyfin media server and add it as a library tile
  if (method === 'POST' && pathname === '/api/scan/jellyfin') {
    const body = await readJsonBody(req).catch(() => ({}));
    const result = await jellyfin.scan(store, typeof body.url === 'string' ? body.url : null);
    return sendJson(res, 200, result);
  }

  if (method === 'GET' && pathname === '/api/health') {
    return sendJson(res, 200, { ok: true, name: 'myrog-launcher', version: '1.4.0', platform: process.platform });
  }

  if (method === 'GET' && pathname === '/api/state') {
    return sendJson(res, 200, {
      games: store.getLibrary().games,
      settings: store.getSettings(),
      running: launch.listRunning(),
      dataDir: store.DATA_DIR,
      serverTime: Date.now()
    });
  }

  /* plain-text feed for desktop widgets (Rainmeter WebParser & friends):
     one "KEY value" per line; names are sanitized (no pipes/newlines) */
  if (method === 'GET' && pathname === '/api/widget') {
    const games = store.getLibrary().games;
    const running = launch.listRunning();
    const settings = store.getSettings();
    const enc = (s) => String(s == null ? '' : s).replace(/[|\r\n\t]+/g, ' ').trim();
    const byRecent = games
      .filter((g) => g.lastPlayedAt)
      .sort((a, b) => b.lastPlayedAt - a.lastPlayedAt);
    const byPlay = games.slice().sort((a, b) => (b.playSeconds || 0) - (a.playSeconds || 0));
    const nameOf = (g) => (g ? enc(g.name) : '-');
    const lines = [
      'MYROG 1',
      'DEVICE ' + enc(settings.deviceLabel),
      'TOTAL ' + games.length,
      'FAVORITES ' + games.filter((g) => g.favorite).length,
      running.length ? 'RUNNING ' + enc(running[0].name) : 'RUNNING -',
      running.length ? 'RUNNINGID ' + running[0].id : 'RUNNINGID -',
      'RUNNERS ' + running.length
    ];
    for (let i = 1; i <= 3; i++) {
      const g = byRecent[i - 1];
      lines.push('LAST' + i + ' ' + nameOf(g));
      lines.push('LAST' + i + 'ID ' + (g ? g.id : '-'));
    }
    for (let i = 1; i <= 3; i++) {
      const g = byPlay[i - 1];
      lines.push('TOP' + i + ' ' + (g && g.playSeconds ? nameOf(g) : '-'));
    }
    res.writeHead(200, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*'
    });
    return res.end(lines.join('\n') + '\n');
  }

  /* --- settings --- */
  if (method === 'PATCH' && pathname === '/api/settings') {
    const body = await readJsonBody(req);
    const patch = {};
    if (typeof body.deviceLabel === 'string') patch.deviceLabel = body.deviceLabel.slice(0, 80);
    if (typeof body.accent === 'string' && /^#[0-9a-fA-F]{6}$/.test(body.accent)) patch.accent = body.accent;
    if (typeof body.steamPath === 'string') patch.steamPath = body.steamPath.slice(0, 500);
    if (typeof body.defaultCategory === 'string') patch.defaultCategory = body.defaultCategory.slice(0, 40) || 'Other';
    if (typeof body.jellyfinUrl === 'string') patch.jellyfinUrl = body.jellyfinUrl.slice(0, 500);
    return sendJson(res, 200, { settings: store.saveSettings(patch) });
  }

  /* --- games CRUD --- */
  if (method === 'POST' && pathname === '/api/games') {
    const body = await readJsonBody(req);
    const game = makeGame(body);
    store.upsertGame(game);
    return sendJson(res, 201, { game });
  }

  if (method === 'POST' && pathname === '/api/games/bulk') {
    const body = await readJsonBody(req);
    if (!Array.isArray(body.games)) throw httpError(400, 'games array required');
    if (body.games.length > 500) throw httpError(400, 'Too many games in one batch (max 500)');
    const existing = store.getLibrary().games;
    const seen = new Set(existing.map((g) => g.source.type + ':' + g.source.target.toLowerCase()));
    const added = [];
    let skipped = 0;
    for (const item of body.games) {
      let game;
      try {
        game = makeGame(item);
      } catch (_) {
        skipped++;
        continue;
      }
      const key = game.source.type + ':' + game.source.target.toLowerCase();
      if (seen.has(key)) { skipped++; continue; }
      seen.add(key);
      store.upsertGame(game);
      added.push(game);
    }
    return sendJson(res, 201, { added, skipped });
  }

  let m = /^\/api\/games\/([A-Za-z0-9_-]{6,64})$/.exec(pathname);
  if (m) {
    const id = m[1];
    const existing = store.getGame(id);
    if (method === 'PATCH') {
      if (!existing) throw httpError(404, 'Game not found');
      const body = await readJsonBody(req);
      const game = makeGame(body, existing);
      game.id = id; // id is immutable
      store.upsertGame(game);
      return sendJson(res, 200, { game });
    }
    if (method === 'DELETE') {
      if (!existing) throw httpError(404, 'Game not found');
      store.removeGame(id);
      store.deleteCoverFile(existing.coverFile);
      return sendJson(res, 200, { ok: true });
    }
  }

  m = /^\/api\/games\/([A-Za-z0-9_-]{6,64})\/launch$/.exec(pathname);
  if (m && method === 'POST') {
    const game = store.getGame(m[1]);
    if (!game) throw httpError(404, 'Game not found');
    const body = await readJsonBody(req).catch(() => ({}));
    // web tiles with browserApp: hand the URL to a real browser engine
    // (Firefox --kiosk / Edge-Chrome --app) instead of the embedded player
    if (game.source && game.source.type === 'web' && game.browserApp) {
      const url = String(game.source.target || '').trim();
      if (!/^https?:\/\//i.test(url)) throw httpError(400, 'This web tile has no http(s) URL');
      const r = browsers.launchBrowser(game, url, game.browserChoice, game.browserKiosk !== false);
      store.touchLaunch(game.id);
      return sendJson(res, 200, { ok: true, browser: r.browser });
    }
    const result = launch.launchGame(game, { args: body.args });
    return sendJson(res, 200, result);
  }

  /* mark a game as played without spawning a process (used by web-app tiles) */
  m = /^\/api\/games\/([A-Za-z0-9_-]{6,64})\/touch$/.exec(pathname);
  if (m && method === 'POST') {
    const game = store.getGame(m[1]);
    if (!game) throw httpError(404, 'Game not found');
    store.touchLaunch(m[1]);
    return sendJson(res, 200, { ok: true });
  }

  /* --- whole-library reset --- */
  if (method === 'DELETE' && pathname === '/api/library') {
    for (const g of store.getLibrary().games) store.deleteCoverFile(g.coverFile);
    store.getLibrary().games = [];
    store.saveLibrary();
    const settings = store.getSettings();
    settings.demoSeeded = false;
    store.saveSettings(settings);
    return sendJson(res, 200, { ok: true });
  }

  /* --- Steam import --- */
  if (method === 'POST' && pathname === '/api/scan/steam') {
    const body = await readJsonBody(req);
    const steamPath = cleanStr(body.path, 500).trim() || store.getSettings().steamPath;
    const result = steamLib.scanSteam(steamPath, { withExes: body.withExes !== false });
    // remember the path that worked
    store.saveSettings({ steamPath: result.root });
    return sendJson(res, 200, result);
  }

  /* --- folder scan --- */
  if (method === 'POST' && pathname === '/api/scan/folder') {
    const body = await readJsonBody(req);
    const result = scanLib.scanFolder(cleanStr(body.path, 1000).trim(), {
      exts: body.exts,
      max: body.max
    });
    return sendJson(res, 200, result);
  }

  /* --- cover upload --- */
  m = /^\/api\/covers\/([A-Za-z0-9_-]{6,64})$/.exec(pathname);
  if (m && method === 'POST') {
    const id = m[1];
    const game = store.getGame(id);
    if (!game) throw httpError(404, 'Game not found — save the game before uploading a cover');
    const body = await readJsonBody(req);
    const dataUrl = cleanStr(body.dataUrl, 14 * 1024 * 1024);
    const match = /^data:image\/(png|jpeg|jpg|webp|gif);base64,([A-Za-z0-9+/=\s]+)$/.exec(dataUrl);
    if (!match) throw httpError(400, 'Expected a base64 image data URL (png/jpeg/webp/gif)');
    const ext = match[1] === 'jpg' ? 'jpeg' : match[1];
    const buf = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
    if (!buf.length || buf.length > 10 * 1024 * 1024) throw httpError(400, 'Image empty or too large (max 10 MB)');
    fs.mkdirSync(store.COVERS_DIR, { recursive: true });
    const fileName = id + '.' + ext;
    fs.writeFileSync(path.join(store.COVERS_DIR, fileName), buf);
    const old = game.coverFile;
    game.coverFile = fileName;
    game.coverUrl = '';
    store.upsertGame(game);
    if (old && old !== fileName) store.deleteCoverFile(old);
    return sendJson(res, 200, { coverFile: fileName, url: '/covers/' + fileName });
  }

  /* --- web-app embeddability probe: checks X-Frame-Options / CSP --- */
  if (method === 'POST' && pathname === '/api/web/probe') {
    const body = await readJsonBody(req);
    const url = cleanStr(body.url, 500).trim();
    if (!/^https?:\/\//i.test(url)) throw httpError(400, 'Probe needs an http:// or https:// URL');
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    try {
      const fres = await fetch(url, {
        method: 'GET',
        redirect: 'follow',
        signal: ctrl.signal,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
          'Accept': 'text/html,application/xhtml+xml'
        }
      });
      if (fres.body) fres.body.cancel().catch(() => {}); // headers are all we need
      const xfo = (fres.headers.get('x-frame-options') || '').trim();
      const csp = (fres.headers.get('content-security-policy') || '').trim();
      let frameBlocked = false;
      if (/deny|sameorigin/i.test(xfo)) frameBlocked = true; // cross-origin embedding always blocked
      if (/frame-ancestors/i.test(csp) && !/frame-ancestors[^;]*\*/i.test(csp)) frameBlocked = true;
      return sendJson(res, 200, {
        reachable: true,
        status: fres.status,
        finalUrl: fres.url,
        frameBlocked,
        xfo: xfo || null,
        cspSnippet: csp ? csp.slice(0, 140) : null
      });
    } catch (err) {
      const detail = err && err.cause && err.cause.code ? err.cause.code : '';
      return sendJson(res, 200, {
        reachable: false,
        error: err && err.name === 'AbortError'
          ? 'timed out after 8s'
          : ((err && err.message) || 'unreachable') + (detail ? ' (' + detail + ')' : '')
      });
    } finally {
      clearTimeout(timer);
    }
  }

  /* --- drive / path helpers --- */
  if (method === 'GET' && pathname === '/api/drives') {
    const out = [];
    if (process.platform === 'win32') {
      for (let c = 67; c <= 90; c++) {
        const letter = String.fromCharCode(c) + ':\\';
        try {
          if (fs.existsSync(letter)) out.push({ path: letter, label: 'Drive ' + letter });
        } catch (_) { /* ignore */ }
      }
    } else {
      const home = require('os').homedir();
      out.push({ path: home, label: 'Home (~)' });
      out.push({ path: store.DATA_DIR, label: 'MyROG data' });
      out.push({ path: '/', label: 'Root' });
    }
    return sendJson(res, 200, { drives: out });
  }

  throw httpError(404, 'Unknown API route: ' + method + ' ' + pathname);
}

/* ------------------------------------------------------------------ */
/* static files                                                        */
/* ------------------------------------------------------------------ */

function serveFile(res, filePath, headers) {
  const ext = path.extname(filePath).toLowerCase();
  const stat = fs.statSync(filePath);
  res.writeHead(200, Object.assign({
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Content-Length': stat.size
  }, headers || {}));
  fs.createReadStream(filePath).pipe(res);
}

function serveStatic(req, res, pathname) {
  let rel;
  try {
    rel = decodeURIComponent(pathname);
  } catch (_) {
    return sendFail(res, httpError(400, 'Bad path'));
  }
  if (rel === '/') rel = '/index.html';

  if (rel.startsWith('/covers/')) {
    const file = rel.slice('/covers/'.length);
    if (!/^[A-Za-z0-9_-]+\.[A-Za-z0-9]{3,5}$/.test(file)) return sendFail(res, httpError(400, 'Bad cover name'));
    const full = path.join(store.COVERS_DIR, file);
    if (!fs.existsSync(full)) return sendFail(res, httpError(404, 'Cover not found'));
    return serveFile(res, full, { 'Cache-Control': 'public, max-age=86400' });
  }

  const full = path.normalize(path.join(PUBLIC_DIR, rel));
  if (full !== PUBLIC_DIR && !full.startsWith(PUBLIC_DIR + path.sep)) {
    return sendFail(res, httpError(403, 'Forbidden'));
  }
  if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
    // SPA fallback → index.html for non-file routes
    const index = path.join(PUBLIC_DIR, 'index.html');
    if (fs.existsSync(index)) return serveFile(res, index);
    return sendFail(res, httpError(404, 'Not found'));
  }
  const isHtml = full.endsWith('.html');
  return serveFile(res, full, { 'Cache-Control': isHtml ? 'no-store' : 'public, max-age=300' });
}

/* ------------------------------------------------------------------ */
/* server                                                              */
/* ------------------------------------------------------------------ */

async function handleWebview(req, res, pathname) {
  const rest = pathname.slice('/webview/'.length);
  const slash = rest.indexOf('/');
  const tileId = slash < 0 ? rest : rest.slice(0, slash);
  const sub = slash < 0 ? '' : rest.slice(slash);
  if (!ID_RE.test(tileId)) throw httpError(400, 'Bad webview id');
  const game = store.getGame(tileId);
  if (
    !game ||
    !game.source ||
    game.source.type !== 'web' ||
    !/^https?:\/\//i.test(String(game.source.target || ''))
  ) {
    throw httpError(404, 'No web tile is registered for this webview id');
  }
  try {
    await webview.proxyWebview(game, tileId, sub, req, res);
  } catch (err) {
    if (!res.headersSent) {
      const status = err && err.status && err.status < 500 ? err.status : 502;
      res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' });
      const msg = String((err && err.message) || 'proxy error').replace(
        /[<>&]/g,
        (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c])
      );
      res.end(
        '<html><body style="background:#10131b;color:#e9ecf4;font-family:system-ui,sans-serif;padding:48px 24px;text-align:center">' +
          '<h2 style="color:#ff5470;margin-bottom:8px">⚠ Embedded view failed</h2>' +
          '<p style="color:#99a1b6">' + msg + '</p>' +
          '<p style="color:#99a1b6;font-size:13px;margin-top:16px">Close the view and try <b>↗ External</b>, or in ✎ Edit enable <b>"Route all media through launcher"</b>.</p>' +
        '</body></html>'
      );
    } else {
      try { res.destroy(); } catch (_) { /* ignore */ }
    }
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const pathname = url.pathname;
  try {
    if (pathname === '/api' || pathname.startsWith('/api/')) {
      await handleApi(req, res, pathname, url.searchParams);
    } else if (
      pathname.startsWith('/webview/') &&
      (req.method === 'GET' || req.method === 'HEAD' || req.method === 'POST' ||
        req.method === 'PUT' || req.method === 'PATCH' || req.method === 'DELETE')
    ) {
      await handleWebview(req, res, pathname);
    } else if (req.method === 'GET' || req.method === 'HEAD') {
      serveStatic(req, res, pathname);
    } else {
      throw httpError(405, 'Method not allowed');
    }
  } catch (err) {
    if (!res.headersSent) sendFail(res, err);
    else try { res.end(); } catch (_) { /* ignore */ }
  }
});

store.load();
seedDemoIfNeeded();
migrateWebModes();
migrateBrowserApp();
// v1.4.0: silently pick up a Jellyfin media server running on this machine
jellyfin.autoSetup(store).then((tile) => {
  if (tile) console.log('[myrog] Jellyfin server detected — added tile "' + tile.name + '"');
}).catch(() => { /* never fatal */ });

server.listen(PORT, HOST, () => {
  console.log('');
  console.log('  __  __ _____ ____   ____       _             ');
  console.log(' |  \\/  | ____|  _ \\ / ___| __ _| |_ __ _  ___  ');
  console.log(' | |\\/| |  _| | |_) | |  _ / _` | __/ _` |/ _ \\ ');
  console.log(' | |  | | |___|  _ <| |_| | (_| | || (_| | (_) |');
  console.log(' |_|  |_|_____|_| \\_\\____|\\__,_|\\__\\__,_|\\___/  ');
  console.log('');
  console.log('  MyROG Launcher  ·  built for ROG Ally (X / Z2)');
  console.log('  →  http://localhost:' + PORT);
  console.log('  →  listening on ' + HOST + ':' + PORT);
  console.log('  →  data directory: ' + store.DATA_DIR);
  console.log('');
});

process.on('SIGINT', () => {
  console.log('\n[myrog] shutting down');
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
});