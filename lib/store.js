'use strict';
/**
 * Persistence layer: library + settings JSON files and cover images.
 * Everything lives in ./data (override with MYROG_DATA env var).
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATA_DIR = process.env.MYROG_DATA || path.join(__dirname, '..', 'data');
const LIBRARY_FILE = path.join(DATA_DIR, 'library.json');
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
const COVERS_DIR = path.join(DATA_DIR, 'covers');

const DEFAULT_SETTINGS = {
  deviceLabel: 'ROG Ally X · Z2',
  accent: '#ff0033',
  steamPath: 'C:\\Program Files (x86)\\Steam',
  defaultCategory: 'Other',
  jellyfinUrl: 'http://127.0.0.1:8096'
};

let library = null;
let settings = null;

function ensureDirs() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(COVERS_DIR, { recursive: true });
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (_) {
    return fallback;
  }
}

function writeJsonAtomic(file, obj) {
  const tmp = file + '.' + crypto.randomBytes(4).toString('hex') + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2));
  fs.renameSync(tmp, file);
}

function load() {
  ensureDirs();
  library = readJson(LIBRARY_FILE, { games: [] });
  if (!library || !Array.isArray(library.games)) library = { games: [] };
  settings = Object.assign({}, DEFAULT_SETTINGS, readJson(SETTINGS_FILE, {}));
}

function getLibrary() {
  if (!library) load();
  return library;
}

function getSettings() {
  if (!settings) load();
  return settings;
}

function saveLibrary() {
  ensureDirs();
  writeJsonAtomic(LIBRARY_FILE, library);
}

function saveSettings(patch) {
  if (!settings) load();
  if (patch && typeof patch === 'object') {
    for (const [k, v] of Object.entries(patch)) {
      if (k in DEFAULT_SETTINGS || typeof v === 'string' || typeof v === 'boolean') {
        settings[k] = v;
      }
    }
  }
  ensureDirs();
  writeJsonAtomic(SETTINGS_FILE, settings);
  return settings;
}

function getGame(id) {
  return getLibrary().games.find((g) => g.id === id) || null;
}

function upsertGame(game) {
  const lib = getLibrary();
  const idx = lib.games.findIndex((g) => g.id === game.id);
  if (idx >= 0) lib.games[idx] = game;
  else lib.games.push(game);
  saveLibrary();
  return game;
}

function removeGame(id) {
  const lib = getLibrary();
  const idx = lib.games.findIndex((g) => g.id === id);
  if (idx < 0) return null;
  const [removed] = lib.games.splice(idx, 1);
  saveLibrary();
  return removed;
}

function addPlaytime(id, seconds) {
  const g = getGame(id);
  if (!g || !seconds) return;
  g.playSeconds = (g.playSeconds || 0) + seconds;
  saveLibrary();
}

function touchLaunch(id) {
  const g = getGame(id);
  if (!g) return;
  g.lastPlayedAt = Date.now();
  g.launchCount = (g.launchCount || 0) + 1;
  saveLibrary();
}

function deleteCoverFile(file) {
  if (!file || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9]+$/.test(file)) return;
  try {
    fs.unlinkSync(path.join(COVERS_DIR, file));
  } catch (_) {
    /* ignore */
  }
}

module.exports = {
  DATA_DIR,
  COVERS_DIR,
  DEFAULT_SETTINGS,
  load,
  getLibrary,
  getSettings,
  saveLibrary,
  saveSettings,
  getGame,
  upsertGame,
  removeGame,
  addPlaytime,
  touchLaunch,
  deleteCoverFile,
  newId: () => crypto.randomUUID()
};