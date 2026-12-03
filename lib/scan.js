'use strict';
/**
 * Folder scanner — walks a directory tree and collects launchable files
 * (.exe executables and .lnk shortcuts by default). Useful for importing
 * portable games, mods, emulators and anything else from "any source".
 */
const fs = require('fs');
const path = require('path');

const DEFAULT_EXTS = ['.exe', '.lnk'];
const MAX_DEFAULT = 400;
const DEPTH_LIMIT = 8;

const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  '.svn',
  '.hg',
  '$recycle.bin',
  'system volume information',
  '__pycache__',
  '.cache',
  '.venv',
  'venv',
  '.gradle',
  '.m2'
]);

/** Names that are almost never "the game" itself. */
const EXCLUDE_NAME =
  /(uninstall|unins\d*|setup|install|redist|vcredist|vc_red|easy ?anti ?cheat|battleye|_eac|eac |_eacbinary|directx|dxsetup|dotnet|repair|verify|crack|readme|help|license|eula|config\.exe|settings\.exe)/i;

function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

function normalizeExts(exts) {
  if (!Array.isArray(exts) || !exts.length) return DEFAULT_EXTS.slice();
  const out = [];
  for (const e of exts) {
    if (typeof e !== 'string') continue;
    let v = e.trim().toLowerCase();
    if (!v) continue;
    if (!v.startsWith('.')) v = '.' + v;
    if (/^\.[a-z0-9]{1,6}$/.test(v) && !out.includes(v)) out.push(v);
    if (out.length >= 8) break;
  }
  return out.length ? out : DEFAULT_EXTS.slice();
}

function scanFolder(root, options) {
  options = options || {};
  if (!root || typeof root !== 'string') throw httpError(400, 'Path is required.');
  if (!fs.existsSync(root)) throw httpError(404, 'Folder not found: ' + root);
  let st;
  try {
    st = fs.statSync(root);
  } catch (err) {
    throw httpError(403, 'Cannot read folder: ' + (err.message || err));
  }
  if (!st.isDirectory()) throw httpError(400, 'Not a folder: ' + root);

  const extSet = new Set(normalizeExts(options.exts));
  const max = Math.min(Math.max(parseInt(options.max, 10) || MAX_DEFAULT, 1), 2000);

  const results = [];
  let truncated = false;

  (function walk(dir, depth) {
    if (results.length >= max) { truncated = true; return; }
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (_) {
      return;
    }
    for (const ent of entries) {
      if (results.length >= max) { truncated = true; return; }
      let full;
      try {
        full = path.join(dir, ent.name);
      } catch (_) {
        continue;
      }
      if (ent.isDirectory()) {
        const lower = ent.name.toLowerCase();
        if (depth < DEPTH_LIMIT && !ent.name.startsWith('.') && !SKIP_DIRS.has(lower)) {
          walk(full, depth + 1);
        }
      } else if (ent.isFile()) {
        const ext = path.extname(ent.name).toLowerCase();
        if (!extSet.has(ext)) continue;
        let size = 0;
        let mtime = 0;
        try {
          const fst = fs.statSync(full);
          size = fst.size;
          mtime = fst.mtimeMs;
        } catch (_) { /* ignore */ }
        results.push({
          path: full,
          name: ent.name,
          ext: ext.slice(1),
          size,
          mtime: Math.round(mtime),
          isShortcut: ext === '.lnk',
          probablyNotAGame: EXCLUDE_NAME.test(ent.name)
        });
      }
    }
  })(root, 0);

  results.sort((a, b) => (b.mtime || 0) - (a.mtime || 0));
  return {
    root,
    files: results.slice(0, max),
    count: results.length,
    truncated
  };
}

module.exports = { scanFolder, DEFAULT_EXTS };