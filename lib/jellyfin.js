'use strict';
/**
 * Jellyfin media-server integration (zero dependencies).
 *
 * Jellyfin is the recommended "personal Netflix" for the ROG Ally: a free
 * open-source server that streams the user's OWN movie/TV library. MyROG
 * detects a running server and adds it as a web tile so it plays from the
 * launcher grid like any other game.
 *
 * Detection: GET <url>/System/Info/Public — the server's public API endpoint.
 * The web client does not send X-Frame-Options by default, so the tile opens
 * as a normal embedded iframe; if a future version (or a reverse proxy in
 * front of it) DOES block framing, the tile is created with browser-window
 * playback instead, which always works.
 */
const crypto = require('crypto');

const DEFAULT_URL = 'http://127.0.0.1:8096';
const PROBE_TIMEOUT_MS = 3000;

/** 'http://host:8096/' or 'host:8096' -> 'http://host:8096' */
function normalizeUrl(u) {
  let s = String(u || '').trim();
  if (!s) return DEFAULT_URL;
  if (!/^https?:\/\//i.test(s)) s = 'http://' + s;
  return s.replace(/\/+$/, '');
}

/**
 * Probe a URL for a Jellyfin server.
 * Resolves to { ok:true, name, version, product, frameBlocked } or
 * { ok:false, error }. Never throws.
 */
async function probe(rawUrl) {
  const url = normalizeUrl(rawUrl);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), PROBE_TIMEOUT_MS);
  try {
    const res = await fetch(url + '/System/Info/Public', {
      signal: ctrl.signal,
      redirect: 'follow',
      headers: { Accept: 'application/json' }
    });
    if (!res.ok) return { ok: false, error: 'Server answered HTTP ' + res.status + ' (not a Jellyfin API?)' };
    const xfo = String(res.headers.get('x-frame-options') || '');
    const csp = String(res.headers.get('content-security-policy') || '');
    const frameBlocked = !!xfo.trim() || /frame-ancestors/i.test(csp);
    let info = null;
    try { info = await res.json(); } catch (_) { info = null; }
    if (!info || typeof info !== 'object' || !/jellyfin/i.test(String(info.ProductName || ''))) {
      return { ok: false, error: 'That URL answered, but it does not look like a Jellyfin server' };
    }
    return {
      ok: true,
      url,
      name: String(info.Name || '').trim() || 'Jellyfin',
      version: String(info.Version || info.DisplayVersion || '').trim(),
      product: String(info.ProductName || 'Jellyfin Server').trim(),
      frameBlocked
    };
  } catch (e) {
    const msg = e && e.name === 'AbortError' ? 'timed out after ' + PROBE_TIMEOUT_MS + 'ms' : (e && e.message) || 'connection failed';
    return { ok: false, error: 'No Jellyfin server answered at ' + url + ' (' + msg + ')' };
  } finally {
    clearTimeout(timer);
  }
}

function tileFor(url, info) {
  const id = crypto.randomUUID();
  const pretty = /jellyfin/i.test(info.name) ? 'Jellyfin' : info.name;
  return {
    id,
    name: pretty === 'Jellyfin' ? 'Jellyfin — Movies & TV' : pretty + ' — Jellyfin',
    category: 'Media',
    favorite: false,
    notes:
      'Auto-added by MyROG: Jellyfin media server (' + (info.version || '?') + ') at ' + url +
      '. Plays your own movie/TV library. Video trouble inside the launcher? ✎ Edit → "▶ Play in a real browser window".',
    coverUrl: '',
    coverFile: '',
    createdAt: Date.now(),
    lastPlayedAt: 0,
    playSeconds: 0,
    launchCount: 0,
    webMode: 'direct',
    webProxyAll: false,
    openExternal: false,
    // if the server blocks iframe embedding, go straight to a real browser window
    browserApp: !!info.frameBlocked,
    browserChoice: 'auto',
    browserKiosk: true,
    source: { type: 'web', target: url, args: '', cwd: '' }
  };
}

function findTile(store, url) {
  const lib = store.getLibrary();
  const games = (lib && lib.games) || [];
  return games.find(
    (g) => g && g.source && g.source.type === 'web' &&
      normalizeUrl(g.source.target) === normalizeUrl(url)
  ) || null;
}

/**
 * Scan `url` (or settings.jellyfinUrl) for a Jellyfin server.
 * If found and no tile points at it yet, add one. Returns
 * { ok, info, added, tile?, error? }. Never throws.
 */
async function scan(store, rawUrl) {
  const settings = store.getSettings();
  const url = normalizeUrl(rawUrl || settings.jellyfinUrl || DEFAULT_URL);
  const info = await probe(url);
  if (!info.ok) return { ok: false, error: info.error };
  const existing = findTile(store, url);
  if (existing) {
    return { ok: true, info, added: false, tile: existing };
  }
  const tile = tileFor(url, info);
  store.upsertGame(tile);
  // remember: this server has been added — don't re-create it automatically
  // after the user deletes it (a manual rescan still brings it back)
  store.saveSettings({ jellyfinUrl: url, jellyfinAutoAdded: url });
  return { ok: true, info, added: true, tile };
}

/**
 * Startup auto-setup: if a Jellyfin server answers at the configured URL and
 * hasn't been auto-added before, drop a tile in. Silent + never throws — a
 * missing server is the normal case for most users.
 */
async function autoSetup(store) {
  try {
    const settings = store.getSettings();
    const url = normalizeUrl(settings.jellyfinUrl || DEFAULT_URL);
    if (settings.jellyfinAutoAdded === url) return null; // already added once; respect deletions
    if (findTile(store, url)) return null; // tile already there
    const info = await probe(url);
    if (!info.ok) return null; // no server — nothing to do
    const tile = tileFor(url, info);
    store.upsertGame(tile);
    store.saveSettings({ jellyfinUrl: url, jellyfinAutoAdded: url });
    return tile;
  } catch (_) {
    return null;
  }
}

module.exports = { DEFAULT_URL, normalizeUrl, probe, scan, autoSetup, tileFor, findTile };