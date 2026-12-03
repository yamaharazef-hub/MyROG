'use strict';
/**
 * Steam library importer.
 *
 * Reads a Steam installation folder, discovers extra libraries via
 * libraryfolders.vdf, parses every appmanifest_*.acf (and falls back to
 * appinfo/*.acf for names), and optionally probes each installed game's
 * directory for a direct .exe so games can be launched without Steam.
 */
const fs = require('fs');
const path = require('path');
const kvs = require('./kvs');

const EXCLUDE_EXE =
  /(uninstall|unins|setup|install|redist|vcredist|vc_red|easyanti|battleye|_eac|eac_|crack|directx|dxsetup|dotnet|repair|verify|readme|support|config|launcher64|prerequisite)/i;
const SKIP_SUBDIRS = /^(shader|cache|caches|logs?|tmp|temp|backup|bak|crash|dumps?|dedicated)/i;

function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

function readKvsFile(file) {
  try {
    return kvs.parse(fs.readFileSync(file, 'utf8'));
  } catch (_) {
    return null;
  }
}

function findLibraries(steamRoot) {
  const libs = [];
  const seen = new Set();
  const add = (p) => {
    if (!p || typeof p !== 'string') return;
    const trimmed = p.trim().replace(/^"|"$/g, '');
    if (!trimmed) return;
    const steamapps = path.join(trimmed, 'steamapps');
    let ok = false;
    try {
      ok = fs.statSync(steamapps).isDirectory();
    } catch (_) {
      ok = false;
    }
    if (!ok) return;
    const key = path.resolve(steamapps).toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    libs.push({ root: trimmed, steamapps });
  };

  add(steamRoot);
  const vdf = readKvsFile(path.join(steamRoot, 'steamapps', 'libraryfolders.vdf'));
  const folders = vdf && vdf.LibraryFolders ? vdf.LibraryFolders : null;
  if (folders && typeof folders === 'object') {
    for (const [k, v] of Object.entries(folders)) {
      if (/^\d+$/.test(k) && typeof v === 'string') add(v);
    }
  }
  return libs;
}

function findExeCandidates(installDir, limit) {
  limit = limit || 4;
  if (!installDir) return [];
  let rootEntries;
  try {
    rootEntries = fs.readdirSync(installDir, { withFileTypes: true });
  } catch (_) {
    return [];
  }
  const out = [];
  const consider = (dir, depth) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (_) {
      return;
    }
    for (const ent of entries) {
      if (out.length >= limit * 3) return;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (depth < 1 && !ent.name.startsWith('.') && !SKIP_SUBDIRS.test(ent.name)) {
          consider(full, depth + 1);
        }
      } else if (ent.isFile() && /\.exe$/i.test(ent.name) && !EXCLUDE_EXE.test(ent.name)) {
        let size = 0;
        try { size = fs.statSync(full).size; } catch (_) { /* ignore */ }
        out.push({ path: full, name: ent.name, size, depth });
      }
    }
  };
  consider(installDir, 0);
  // Prefer root-level files, then bigger executables (the game itself usually wins).
  out.sort((a, b) => a.depth - b.depth || b.size - a.size);
  return out.slice(0, limit);
}

function scanSteam(steamRoot, options) {
  options = options || {};
  if (!steamRoot || typeof steamRoot !== 'string') throw httpError(400, 'Steam path is required.');
  let st;
  try {
    st = fs.statSync(steamRoot);
  } catch (_) {
    st = null;
  }
  if (!st || !st.isDirectory()) throw httpError(404, 'Steam folder not found: ' + steamRoot);

  const withExes = options.withExes !== false;
  const libraries = findLibraries(steamRoot);
  const games = [];

  for (const lib of libraries) {
    let entries;
    try {
      entries = fs.readdirSync(lib.steamapps);
    } catch (_) {
      continue;
    }
    for (const name of entries) {
      const m = /^appmanifest_(\d+)\.acf$/.exec(name);
      if (!m) continue;
      const data = readKvsFile(path.join(lib.steamapps, name));
      const appState = data && data.AppState;
      if (!appState) continue;

      const appId = String(appState.appid || m[1]);
      let title = appState.name ? String(appState.name).trim() : '';
      if (!title) {
        const info = readKvsFile(path.join(lib.steamapps, 'appinfo', appId + '.acf'));
        if (info && info.AppInfo && info.AppInfo.name) title = String(info.AppInfo.name).trim();
      }
      if (!title) title = 'App ' + appId;

      const stateFlags = parseInt(appState.StateFlags, 10) || 0;
      // 4 = fully installed; 6 = installed (verify pending); 1024+4 etc. also count via & 4
      const installed = (stateFlags & 4) !== 0 || stateFlags === 6;
      const sizeOnDisk = parseInt(appState.SizeOnDisk, 10) || 0;
      const installdir = appState.installdir ? String(appState.installdir).trim() : '';
      const installDir = installed && installdir
        ? path.join(lib.steamapps, 'common', installdir)
        : '';

      const exes = withExes && installed ? findExeCandidates(installDir, 4) : [];

      games.push({
        appId,
        name: title,
        installed,
        sizeOnDisk,
        library: lib.root,
        installDir: installed ? installDir : '',
        coverUrl: 'https://cdn.cloudflare.steamstatic.com/steam/apps/' + appId + '/header.jpg',
        uri: 'steam://rungameid/' + appId,
        exes
      });
    }
  }

  games.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  return {
    root: steamRoot,
    libraries: libraries.map((l) => l.root),
    games
  };
}

module.exports = { scanSteam, findLibraries };