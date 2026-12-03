'use strict';
/* ================================================================
   MyROG Launcher — front-end (vanilla JS, no build step)
   ================================================================ */

/* ---------------- tiny helpers ---------------- */

const $ = (sel, root) => (root || document).querySelector(sel);
const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

function uuid() {
  if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
  return 'id-' + Date.now().toString(16) + '-' + Math.random().toString(16).slice(2, 10);
}

function fmtPlaytime(sec) {
  sec = Math.floor(sec || 0);
  if (sec <= 0) return '';
  if (sec < 60) return sec + 's';
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (h >= 100) return h + 'h';
  if (h) return h + 'h ' + m + 'm';
  return Math.max(1, Math.round(sec / 60)) + 'm';
}

function fmtBytes(b) {
  if (!b) return '';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (b >= 1024 && i < u.length - 1) { b /= 1024; i++; }
  return (b >= 100 || i === 0 ? Math.round(b) : b.toFixed(1)) + ' ' + u[i];
}

function timeAgo(ts) {
  if (!ts) return '';
  const s = Math.max(1, Math.floor((Date.now() - ts) / 1000));
  if (s < 90) return 'just now';
  const m = Math.floor(s / 60);
  if (m < 60) return m + 'm ago';
  const h = Math.floor(m / 60);
  if (h < 24) return h + 'h ago';
  const d = Math.floor(h / 24);
  if (d < 7) return d + 'd ago';
  return new Date(ts).toLocaleDateString();
}

function hueFor(name) {
  let h = 7;
  const s = String(name || '?');
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h % 360;
}

function initials(name) {
  const words = String(name || '?').replace(/[^\p{L}\p{N} ]+/gu, ' ').split(/\s+/).filter(Boolean);
  const a = (words[0] || '?')[0] || '?';
  const b = words[1] ? words[1][0] : '';
  return (a + b).toUpperCase();
}

function gradFor(name) {
  const h = hueFor(name);
  return 'linear-gradient(135deg, hsl(' + h + ' 62% 36%), hsl(' + ((h + 55) % 360) + ' 68% 16%))';
}

function slug(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

const GAME_TYPES = new Set(['exe', 'uri', 'command', 'web']);

function webModeOf(g) {
  if (!g || !g.source || g.source.type !== 'web') return 'direct';
  return g.webMode || (g.openExternal ? 'external' : 'direct');
}

function webModeTitle(g) {
  const m = webModeOf(g);
  if (m === 'external') return 'Opens in external browser';
  if (m === 'proxy') return 'Plays inside the launcher via the built-in proxy player';
  return 'Opens in an embedded iframe';
}

function dirnameJs(p) {
  return String(p || '').replace(/[\\/][^\\/]*$/, '');
}

function basenameNoExt(p) {
  return String(p || '').split(/[\\/]/).pop().replace(/\.(exe|lnk)$/i, '');
}

/* ---------------- api ---------------- */

const api = {
  async request(method, url, body) {
    const opt = { method, headers: {} };
    if (body !== undefined) {
      opt.headers['Content-Type'] = 'application/json';
      opt.body = JSON.stringify(body);
    }
    const res = await fetch(url, opt);
    let data = null;
    try { data = await res.json(); } catch (_) { /* ignore */ }
    if (!res.ok) throw new Error((data && data.error) || 'HTTP ' + res.status);
    return data;
  },
  get(u) { return this.request('GET', u); },
  post(u, b) { return this.request('POST', u, b === undefined ? {} : b); },
  patch(u, b) { return this.request('PATCH', u, b); },
  del(u) { return this.request('DELETE', u); }
};

/* ---------------- state ---------------- */

const state = {
  games: [],
  settings: {},
  running: [],
  dataDir: '',
  filter: 'all',
  query: '',
  sort: 'recent',
  selectedId: null,
  modalStack: []
};

function getGame(id) {
  return state.games.find((g) => g.id === id) || null;
}

async function refresh(silent) {
  try {
    const s = await api.get('/api/state');
    state.games = s.games || [];
    state.settings = s.settings || {};
    state.running = s.running || [];
    state.dataDir = s.dataDir || '';
    applySettings();
    renderAll();
  } catch (e) {
    if (!silent) toast('Cannot reach launcher server: ' + e.message, 'error');
  }
}

function applySettings() {
  document.documentElement.style.setProperty('--accent', state.settings.accent || '#ff0033');
  $('#deviceTag').textContent = state.settings.deviceLabel || 'ROG Ally X · Z2';
}

/* ---------------- toasts ---------------- */

function toast(msg, type) {
  const box = $('#toasts');
  const t = document.createElement('div');
  t.className = 'toast ' + (type || '');
  t.textContent = msg;
  box.appendChild(t);
  const life = type === 'error' ? 6500 : 3600;
  setTimeout(() => {
    t.classList.add('out');
    setTimeout(() => t.remove(), 300);
  }, life);
}

/* ---------------- filtering / sorting ---------------- */

function categoryCounts() {
  const counts = new Map();
  for (const g of state.games) counts.set(g.category, (counts.get(g.category) || 0) + 1);
  return counts;
}

function visibleGames() {
  let list = state.games.slice();
  const f = state.filter;
  if (f === 'fav') list = list.filter((g) => g.favorite);
  else if (f.startsWith('cat:')) {
    const cat = f.slice(4);
    list = list.filter((g) => g.category === cat);
  }
  const q = state.query.trim().toLowerCase();
  if (q) {
    list = list.filter((g) =>
      (g.name + ' ' + g.category + ' ' + (g.notes || '') + ' ' + ((g.source && g.source.target) || '')).toLowerCase().includes(q)
    );
  }
  const s = state.sort;
  list.sort((a, b) => {
    if (s === 'name') return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
    if (s === 'added') return (b.createdAt || 0) - (a.createdAt || 0);
    if (s === 'playtime') return (b.playSeconds || 0) - (a.playSeconds || 0);
    if (s === 'launches') return (b.launchCount || 0) - (a.launchCount || 0);
    const la = a.lastPlayedAt || 0, lb = b.lastPlayedAt || 0;
    if (la !== lb) return lb - la;
    return (b.createdAt || 0) - (a.createdAt || 0);
  });
  return list;
}

/* ---------------- rendering ---------------- */

function chipHtml(filter, label, count) {
  const active = state.filter === filter ? ' active' : '';
  return '<button class="chip' + active + '" data-filter="' + esc(filter) + '">' +
    esc(label) + '<span class="count">' + count + '</span></button>';
}

function renderFilters() {
  const counts = categoryCounts();
  const favCount = state.games.filter((g) => g.favorite).length;
  let html = chipHtml('all', 'All', state.games.length);
  html += chipHtml('fav', '★ Favorites', favCount);
  for (const cat of [...counts.keys()].sort((a, b) => a.localeCompare(b))) {
    html += chipHtml('cat:' + cat, cat, counts.get(cat));
  }
  $('#filterBar').innerHTML = html;
}

function coverSrc(g) {
  if (g.coverFile) return '/covers/' + g.coverFile;
  return g.coverUrl || '';
}

function tileHtml(g) {
  const run = state.running.find((r) => r.id === g.id);
  const src = coverSrc(g);
  const sel = state.selectedId === g.id ? ' selected' : '';
  return (
    '<article class="tile' + sel + '" data-id="' + esc(g.id) + '">' +
      '<div class="cover">' +
        '<div class="cover-fallback" style="background:' + gradFor(g.name) + '">' + esc(initials(g.name)) + '</div>' +
        (src ? '<img src="' + esc(src) + '" alt="" loading="lazy" onerror="this.remove()">' : '') +
        (g.favorite ? '<div class="tile-fav" title="Favorite">★</div>' : '') +
        (run ? '<div class="tile-running"><span class="pulse"></span>RUNNING</div>' : '') +
      '</div>' +
      '<div class="tile-info">' +
        '<div class="tile-title" title="' + esc(g.name) + '">' + esc(g.name) + '</div>' +
        '<div class="tile-meta">' +
          (g.source && g.source.type === 'web'
            ? '<span class="tag cat-web" title="' + esc((g.browserApp ? 'Opens in a real browser window — ' : '') + webModeTitle(g)) + '">🌐 WEB' + (g.browserApp ? ' 🖥' : webModeOf(g) === 'external' ? ' ↗' : webModeOf(g) === 'proxy' ? ' ⚡' : '') + '</span>'
            : '') +
          '<span class="tag cat-' + slug(g.category) + '">' + esc(g.category) + '</span>' +
          (g.playSeconds ? '<span>⏱ ' + fmtPlaytime(g.playSeconds) + '</span>' : '') +
          (g.lastPlayedAt ? '<span>· ' + timeAgo(g.lastPlayedAt) + '</span>' : '') +
        '</div>' +
      '</div>' +
      '<div class="tile-actions">' +
        '<button class="btn play grow" data-act="play">▶ Play</button>' +
        '<button class="btn" data-act="fav" title="Toggle favorite">' + (g.favorite ? '★' : '☆') + '</button>' +
        '<button class="btn" data-act="edit" title="Edit">✎</button>' +
      '</div>' +
    '</article>'
  );
}

function renderGrid() {
  const grid = $('#grid');
  const list = visibleGames();
  const total = state.games.length;

  $('#resultCount').textContent = total
    ? (list.length === total ? total + ' game' + (total === 1 ? '' : 's') : list.length + ' of ' + total + ' games')
    : '';

  if (!total) {
    grid.innerHTML = '';
    $('#emptyState').hidden = false;
    return;
  }
  $('#emptyState').hidden = true;
  if (!list.length) {
    grid.innerHTML = '<p class="muted" style="grid-column:1/-1;text-align:center;padding:40px 0">No matches — try another filter or search term.</p>';
    return;
  }
  grid.innerHTML = list.map(tileHtml).join('');
}

function renderRecent() {
  const strip = $('#recentStrip');
  const list = state.games
    .filter((g) => g.lastPlayedAt)
    .sort((a, b) => b.lastPlayedAt - a.lastPlayedAt)
    .slice(0, 12);
  if (!list.length) { strip.hidden = true; return; }
  strip.hidden = false;
  $('#recentRow').innerHTML = list.map((g) => {
    const src = coverSrc(g);
    return (
      '<div class="rcard" data-id="' + esc(g.id) + '" title="Launch ' + esc(g.name) + '">' +
        '<div class="cover">' +
          '<div class="cover-fallback" style="background:' + gradFor(g.name) + '">' + esc(initials(g.name)) + '</div>' +
          (src ? '<img src="' + esc(src) + '" alt="" loading="lazy" onerror="this.remove()">' : '') +
        '</div>' +
        '<div class="rcard-info">' +
          '<div class="rcard-title">' + esc(g.name) + '</div>' +
          '<div class="rcard-time">' + timeAgo(g.lastPlayedAt) + (g.playSeconds ? ' · ⏱ ' + fmtPlaytime(g.playSeconds) : '') + '</div>' +
        '</div>' +
      '</div>'
    );
  }).join('');
}

function renderAll() {
  renderFilters();
  renderGrid();
  renderRecent();
}

/* ---------------- selection ---------------- */

function selectTile(id) {
  state.selectedId = id;
  $$('.tile').forEach((t) => t.classList.toggle('selected', t.dataset.id === id));
  if (id) {
    const el = $('.tile.selected');
    if (el) el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
}

function gridCols() {
  const grid = $('#grid');
  const tile = grid && grid.querySelector('.tile');
  if (!grid || !tile) return 1;
  const gap = 16;
  const w = tile.getBoundingClientRect().width + gap;
  return Math.max(1, Math.floor((grid.clientWidth + gap) / w));
}

function moveSelection(delta) {
  const tiles = $$('#grid .tile');
  if (!tiles.length) return;
  const idx = tiles.findIndex((t) => t.dataset.id === state.selectedId);
  let next;
  if (idx < 0) next = delta > 0 ? 0 : tiles.length - 1;
  else next = Math.min(tiles.length - 1, Math.max(0, idx + delta));
  selectTile(tiles[next].dataset.id);
}

/* ---------------- game actions ---------------- */

// browsers available on this machine (GET /api/browsers) — null until known
let browserInfo = null;
let browserInfoAt = 0;
async function getBrowsers(force) {
  if (!force && browserInfo && Date.now() - browserInfoAt < 60000) return browserInfo;
  try {
    browserInfo = await api.get('/api/browsers');
    browserInfoAt = Date.now();
  } catch (_) {
    browserInfo = browserInfo || { firefox: null, edge: null, chrome: null, defaultAvailable: true };
  }
  return browserInfo;
}

async function launchGame(id) {
  const g = getGame(id);
  if (!g) return;
  if (g.source && g.source.type === 'web') {
    if (g.browserApp) {
      // v1.3.0: play in a real browser window (Firefox kiosk / Edge-Chrome app)
      try {
        const r = await api.post('/api/games/' + id + '/launch');
        toast(
          r.browser && r.browser !== 'default'
            ? 'Opening ' + g.name + ' in a ' + r.browser + ' window…'
            : 'Opening ' + g.name + ' in your browser…',
          'ok'
        );
        await refresh(true);
      } catch (e) {
        toast(e.message, 'error');
      }
      return;
    }
    const mode = webModeOf(g);
    if (mode === 'external') {
      // open in the user's browser/tab instead of the embedded view
      window.open(g.source.target, '_blank', 'noopener');
      toast('Opening ' + g.name + '…', 'ok');
      api.post('/api/games/' + id + '/touch').then(() => refresh(true)).catch(() => {});
      return;
    }
    openBrowserOverlay(g, mode);
    return;
  }
  try {
    const r = await api.post('/api/games/' + id + '/launch');
    if (r && r.browser && !r.already) {
      toast(
        r.browser !== 'default'
          ? 'Opening ' + g.name + ' in a ' + r.browser + ' window…'
          : 'Opening ' + g.name + ' in your browser…',
        'ok'
      );
    } else {
      toast(r && r.already ? g.name + ' is already running' : 'Launching ' + g.name + '…', r && r.already ? 'warn' : 'ok');
    }
    await refresh(true);
  } catch (e) {
    toast(e.message, 'error');
  }
}

async function toggleFav(id) {
  const g = getGame(id);
  if (!g) return;
  try {
    await api.patch('/api/games/' + id, { favorite: !g.favorite });
    await refresh(true);
  } catch (e) {
    toast(e.message, 'error');
  }
}

async function deleteGame(id) {
  const g = getGame(id);
  if (!g) return;
  if (!confirm('Delete "' + g.name + '" from the library?\n(This does not delete any files.)')) return;
  try {
    await api.del('/api/games/' + id);
    if (state.selectedId === id) state.selectedId = null;
    toast('Deleted "' + g.name + '"', 'ok');
    await refresh(true);
  } catch (e) {
    toast(e.message, 'error');
  }
}

/* ---------------- embedded browser (web-app tiles) ---------------- */

/**
 * First-time picker shown when the user clicks "🌍 Browser window" on a tile
 * that doesn't have browser-window playback configured yet. Resolves to a
 * PATCH body { browserApp, browserChoice, browserKiosk }, or null on cancel.
 */
function openBrowserPick(g) {
  return new Promise((resolve) => {
    const bodyHtml =
      '<div class="form-grid">' +
        '<p class="muted" style="margin:0 0 12px">Opens <b>' + esc(g.name) + '</b> in a real browser window on this machine — playback runs in the browser engine itself, so players, codecs and cookies behave exactly like normal browsing. Your playtime is still tracked.</p>' +
        '<label class="field"><span>Browser</span>' +
          '<select name="browserChoice">' +
            '<option value="auto">Auto (best available)</option>' +
            '<option value="firefox">Firefox — fullscreen kiosk</option>' +
            '<option value="edge">Microsoft Edge — app window</option>' +
            '<option value="chrome">Google Chrome — app window</option>' +
            '<option value="default">Default browser — normal tab</option>' +
          '</select></label>' +
        '<label class="check"><input type="checkbox" name="browserKiosk" checked> Fullscreen kiosk <span class="muted">(Edge/Chrome ignore this in app windows)</span></label>' +
      '</div>';
    const footer = document.createElement('div');
    footer.className = 'foot-actions';
    footer.innerHTML =
      '<span class="spacer"></span>' +
      '<button class="btn" id="bpCancel">Cancel</button>' +
      '<button class="btn primary" id="bpOk">Open in browser window</button>';
    const m = openModal({ title: 'Browser-window playback', body: bodyHtml, footer, width: 520 });
    const root = m.root;
    const sel = $('select[name=browserChoice]', root);
    const kiosk = $('input[name=browserKiosk]', root);
    const done = (v) => () => { m.close(); resolve(v); };
    $('#bpCancel', root).addEventListener('click', done(null));
    $('#bpOk', root).addEventListener('click', done({
      browserApp: true,
      browserChoice: sel.value,
      browserKiosk: kiosk.checked
    }));
    const prevClose = m.close;
    m.close = () => { prevClose(); resolve(null); };
    // mark installed browsers
    getBrowsers().then((b) => {
      if (!b) return;
      const mark = (v, ok) => {
        const o = sel.querySelector('option[value=' + v + ']');
        if (o && !ok) o.textContent = o.textContent.replace(' — ', ' (not installed — ');
        if (o && !ok) o.textContent += ')';
      };
      mark('firefox', !!b.firefox);
      mark('edge', !!b.edge);
      mark('chrome', !!b.chrome);
    });
    setTimeout(() => sel.focus(), 30);
  });
}

function openBrowserOverlay(g, mode) {
  const url = String((g.source && g.source.target) || '').trim();
  if (!url) { toast('This web app has no URL set', 'error'); return; }
  mode = mode || webModeOf(g);
  const proxying = mode === 'proxy';
  const frameSrc = proxying ? '/webview/' + g.id + '/' : url;
  const shown = proxying ? 'proxy player · ' + url : url;

  const back = document.createElement('div');
  back.className = 'browser-overlay';
  back.innerHTML =
    '<div class="browser-bar">' +
      '<span class="browser-title">🌐 ' + esc(g.name) + (proxying ? ' <span class="tag cat-web">⚡ proxy</span>' : '') + '</span>' +
      '<span class="browser-url muted">' + esc(shown) + '</span>' +
      '<button class="btn br-external" id="brWin" title="Launch this page in a real browser window (Firefox fullscreen / Edge-Chrome app mode) — plays like the browser itself">🌍 Browser window</button>' +
      '<button class="btn" id="brReload" title="Reload">⟳</button>' +
      '<button class="btn br-external" id="brExt" title="Open in default browser">↗ External</button>' +
      '<button class="btn" id="brClose" title="Close (Esc)">✕ Close</button>' +
    '</div>' +
    '<div class="browser-wrap">' +
      '<iframe id="brFrame" src="' + esc(frameSrc) + '" allow="autoplay; fullscreen; encrypted-media; picture-in-picture; clipboard-read" referrerpolicy="no-referrer" sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-downloads allow-modals"></iframe>' +
      '<div class="embed-hint" id="brHint" hidden>' +
        (proxying
          ? 'The proxy could not load this site (or it is down). Try <b>🌍 Browser window</b> for real-browser playback, or <b>↗ External</b>. Page opens but a video won\'t play? ✎ Edit → make sure <b>"Route all media through launcher"</b> is ticked.<br>'
          : 'Stuck on <b>"refused to connect"</b> or a blank page? This site almost certainly blocks iframe embedding — try <b>🌍 Browser window</b> or the <b>⚡ proxy mode</b> in ✎ Edit.<br>') +
        '<button class="btn br-external" id="brHintWin">🌍 Open in browser window</button>' +
      '</div>' +
    '</div>';
  document.body.appendChild(back);

  let watchTimer = 0;
  const m = {
    root: back,
    close() {
      if (watchTimer) { clearInterval(watchTimer); watchTimer = 0; }
      back.remove();
      const i = state.modalStack.indexOf(m);
      if (i >= 0) state.modalStack.splice(i, 1);
    }
  };
  state.modalStack.push(m);

  const frame = $('#brFrame', back);
  const hint = $('#brHint', back);
  let loaded = false;
  let hintTimer = 0;
  // proxied sites can be slow to first byte (the proxy buffers + rewrites);
  // don't cry "stuck" after 4s like the direct mode can afford to
  const hintDelay = proxying ? 12000 : 4000;
  const armHint = () => {
    loaded = false;
    hint.hidden = true;
    clearTimeout(hintTimer);
    hintTimer = setTimeout(() => { if (!loaded) hint.hidden = false; }, hintDelay);
  };
  frame.addEventListener('load', () => { loaded = true; hint.hidden = true; });
  armHint();

  $('#brClose', back).addEventListener('click', m.close);
  $('#brReload', back).addEventListener('click', () => {
    // reload the CURRENT page in place. In proxy mode that's a same-origin
    // reload; if the iframe somehow escaped (cross-origin), fall back to the
    // proxy root — never to the raw site URL, which Chrome would block with
    // "refused to connect".
    let reloaded = false;
    if (proxying) {
      try {
        const href = frame.contentWindow.location.href;
        if (href && href.indexOf(window.location.origin + '/webview/') === 0) {
          frame.contentWindow.location.reload();
          reloaded = true;
        }
      } catch (_) { reloaded = false; }
    }
    if (!reloaded) frame.src = frameSrc;
    armHint();
  });
  $('#brExt', back).addEventListener('click', () => window.open(url, '_blank', 'noopener'));

  // 🌍 Browser window: hand the page to a real browser engine (spawned by the
  // launcher, tracked in the playtime stats). Uses the tile's saved preference
  // when there is one; otherwise asks the tile editor's picker on first use.
  const winHandler = async () => {
    if (!g.browserApp) {
      let pick = null;
      try { pick = await openBrowserPick(g); } catch (_) { pick = null; }
      if (!pick) return;
      try {
        await api.patch('/api/games/' + g.id, pick);
        g.browserApp = true;
        g.browserChoice = pick.browserChoice;
        g.browserKiosk = pick.browserKiosk;
        toast('Saved — future clicks open ' + g.name + ' in a browser window', 'ok');
      } catch (e) {
        toast(e.message, 'error');
        return;
      }
    }
    try {
      const r = await api.post('/api/games/' + g.id + '/launch');
      toast(
        r && r.browser && r.browser !== 'default'
          ? 'Opened in ' + r.browser + ' window'
          : 'Opened in your browser',
        'ok'
      );
      await refresh(true);
      m.close();
    } catch (e) {
      toast(e.message, 'error');
    }
  };
  $('#brWin', back).addEventListener('click', winHandler);
  const hintWin = $('#brHintWin', back);
  if (hintWin) hintWin.addEventListener('click', winHandler);

  // Escape watchdog: a page can still break out of the player through
  // navigations the in-page shim cannot intercept (window.location = …,
  // frame-busting scripts). A same-origin iframe exposes .location; once
  // reading it throws, the frame has gone cross-origin — snap it back to the
  // last proxied page. Rate-limited; gives up after repeated escapes.
  if (proxying) {
    let snaps = 0;
    let snapWindowStart = 0;
    let lastGood = '';
    let gaveUp = false;
    watchTimer = setInterval(() => {
      if (gaveUp) return;
      let href = null;
      try { href = frame.contentWindow.location.href; } catch (_) { href = null; }
      if (href === null) {
        const now = Date.now();
        if (!snapWindowStart || now - snapWindowStart > 20000) { snaps = 0; snapWindowStart = now; }
        snaps += 1;
        if (snaps >= 3) {
          gaveUp = true;
          if (watchTimer) { clearInterval(watchTimer); watchTimer = 0; }
          toast(g.name + ' keeps leaving the player — ↗ External may work better', 'error');
          return;
        }
        try { frame.src = lastGood || frameSrc; } catch (_) { /* ignore */ }
        armHint();
        toast('This site tried to open outside the player — snapped back inside', 'warn');
      } else if (href.indexOf(window.location.origin + '/webview/') === 0) {
        lastGood = href;
      }
      // 'about:blank' / transitional states: ignore
    }, 700);
  }

  // record the play even though no process is spawned
  api.post('/api/games/' + g.id + '/touch').then(() => refresh(true)).catch(() => {});
}

function toggleFullscreen() {
  if (document.fullscreenElement) {
    document.exitFullscreen().catch(() => {});
  } else {
    document.documentElement.requestFullscreen().catch((e) => toast('Fullscreen blocked: ' + e.message, 'warn'));
  }
}

function toggleHints() {
  $('#hintsBar').classList.toggle('hidden');
}

/* ---------------- modal system ---------------- */

function openModal(opts) {
  const back = document.createElement('div');
  back.className = 'modal-backdrop';
  back.innerHTML =
    '<div class="modal" role="dialog" aria-modal="true"' + (opts.width ? ' style="max-width:' + opts.width + 'px"' : '') + '>' +
      '<header class="modal-head"><h2>' + esc(opts.title) + '</h2>' +
      '<button class="modal-close" title="Close (Esc)">✕</button></header>' +
      '<div class="modal-body"></div>' +
      (opts.footer ? '<footer class="modal-foot"></footer>' : '') +
    '</div>';
  const body = $('.modal-body', back);
  if (typeof opts.body === 'string') body.innerHTML = opts.body;
  else if (opts.body) body.appendChild(opts.body);
  if (opts.footer) {
    const f = $('.modal-foot', back);
    if (typeof opts.footer === 'string') f.innerHTML = opts.footer;
    else f.appendChild(opts.footer);
  }
  $('#modalRoot').appendChild(back);

  const m = {
    root: back,
    body,
    close() {
      back.remove();
      const i = state.modalStack.indexOf(m);
      if (i >= 0) state.modalStack.splice(i, 1);
    }
  };
  state.modalStack.push(m);
  $('.modal-close', back).addEventListener('click', m.close);
  back.addEventListener('mousedown', (e) => { if (e.target === back) m.close(); });
  const firstInput = body.querySelector('input:not([type=hidden]):not([disabled]), select, textarea');
  if (firstInput && opts.autofocus !== false) setTimeout(() => firstInput.focus(), 30);
  return m;
}

/* ---------------- add / edit game form ---------------- */

function coverImgHtml(g, dataUrl) {
  const src = dataUrl || coverSrc(g);
  const fallback =
    '<div class="cover-fallback" style="background:' + gradFor(g.name || '?') + '">' +
    esc(initials(g.name || '?')) + '</div>';
  return src ? fallback + '<img src="' + esc(src) + '" alt="" onerror="this.remove()">' : fallback;
}

function openGameForm(game, presetType) {
  const isNew = !game;
  const g = game || {
    id: uuid(),
    name: '',
    category: state.settings.defaultCategory || 'Other',
    favorite: false,
    notes: '',
    coverUrl: '',
    coverFile: '',
    openExternal: false,
    source: { type: GAME_TYPES.has(presetType) ? presetType : 'exe', target: '', args: '', cwd: '' }
  };
  const src = g.source || { type: 'exe', target: '', args: '', cwd: '' };
  const cats = [...categoryCounts().keys()].sort();
  let coverFile = g.coverFile || '';
  let pendingCover = null;

  const bodyHtml =
    '<div class="form-grid">' +
      '<label class="field span2"><span>Name</span>' +
        '<input name="name" value="' + esc(g.name) + '" placeholder="Game title" maxlength="120"></label>' +
      '<label class="field"><span>Source type</span>' +
        '<select name="type">' +
          '<option value="exe"' + (src.type === 'exe' ? ' selected' : '') + '>Executable / shortcut (.exe, .lnk, .bat)</option>' +
          '<option value="web"' + (src.type === 'web' ? ' selected' : '') + '>Web app / streaming site (embedded browser)</option>' +
          '<option value="uri"' + (src.type === 'uri' ? ' selected' : '') + '>Protocol / link (steam://, com.epicgames…)</option>' +
          '<option value="command"' + (src.type === 'command' ? ' selected' : '') + '>Command line (shell)</option>' +
        '</select></label>' +
      '<label class="field"><span>Category</span>' +
        '<input name="category" list="catList" value="' + esc(g.category) + '" maxlength="40">' +
        '<datalist id="catList">' + cats.map((c) => '<option value="' + esc(c) + '">').join('') + '</datalist></label>' +
      '<div class="field span2"><span id="targetLabel">Target</span>' +
        '<div class="row">' +
          '<input name="target" value="' + esc(src.target) + '">' +
          '<button class="btn" id="btnFind" type="button" title="Scan a folder for executables">Find…</button>' +
        '</div></div>' +
      '<div class="field span2" id="webOpts" hidden>' +
        '<label class="field" style="margin-bottom:10px"><span>How this web app opens</span>' +
          '<select name="webMode">' +
            '<option value="proxy">⚡ Proxy player — plays inside the launcher (relays the site AND its embedded video players; works on sites that block embedding, e.g. movy.sx)</option>' +
            '<option value="direct">Embedded iframe — direct connection (fastest; sites with X-Frame-Options/CSP will refuse)</option>' +
            '<option value="external">↗ External browser (last resort — leaves the launcher window)</option>' +
          '</select></label>' +
        '<div class="row" style="align-items:center">' +
          '<button class="btn" id="btnProbe" type="button" title="Ask the launcher server to check whether this site allows iframe embedding (X-Frame-Options / CSP)">Test embeddability</button>' +
          '<span id="probeResult" class="muted" style="font-size:12px;flex:1"></span>' +
        '</div>' +
        '<label class="check" style="margin-top:9px">' +
          '<input type="checkbox" name="webProxyAll">' +
          '<span>Route all media through the launcher <span class="muted">(recommended for streaming sites — fixes players/videos that refuse to play or hang loading; uses more bandwidth)</span></span>' +
        '</label>' +
        '<label class="check" style="margin-top:9px">' +
          '<input type="checkbox" name="browserApp">' +
          '<span>▶ Play in a real browser window <span class="muted">(most reliable for streaming — launches Firefox fullscreen / Edge-Chrome app mode on this machine; playtime still tracked)</span></span>' +
        '</label>' +
        '<div class="row" id="browserOpts" hidden style="margin-top:9px">' +
          '<label class="field" style="flex:1;margin-bottom:0"><span>Browser</span>' +
            '<select name="browserChoice">' +
              '<option value="auto">Auto (Firefox → Edge → Chrome → default)</option>' +
              '<option value="firefox">Firefox</option>' +
              '<option value="edge">Microsoft Edge</option>' +
              '<option value="chrome">Google Chrome</option>' +
              '<option value="default">Default browser (normal tab)</option>' +
            '</select></label>' +
          '<label class="check" style="align-self:flex-end;padding-bottom:6px">' +
            '<input type="checkbox" name="browserKiosk" checked>' +
            ' Fullscreen kiosk' +
          '</label>' +
        '</div>' +
      '</div>' +
      '<label class="field"><span>Launch arguments</span>' +
        '<input name="args" value="' + esc(src.args) + '" placeholder="-windowed -skip-intro"></label>' +
      '<label class="field"><span>Working directory</span>' +
        '<input name="cwd" value="' + esc(src.cwd) + '" placeholder="optional — defaults to target folder"></label>' +
      '<div class="field span2"><span>Cover image</span>' +
        '<div class="cover-edit">' +
          '<div class="cover-preview" id="coverPreview">' + coverImgHtml(g) + '</div>' +
          '<div class="cover-actions">' +
            '<input name="coverUrl" value="' + esc(g.coverUrl) + '" placeholder="https://…/cover.jpg (optional)">' +
            '<div class="row">' +
              '<label class="btn" style="text-align:center">Upload image…' +
                '<input type="file" id="coverFileInput" accept="image/*" hidden></label>' +
              '<button class="btn" id="btnCoverClear" type="button">Clear</button>' +
            '</div>' +
          '</div>' +
        '</div></div>' +
      '<label class="field span2"><span>Notes</span>' +
        '<textarea name="notes" rows="2" maxlength="2000" placeholder="Controls, mods, launch options, where the ROM lives…">' + esc(g.notes) + '</textarea></label>' +
      '<label class="check span2"><input type="checkbox" name="favorite"' + (g.favorite ? ' checked' : '') + '> Favorite (pins to ★ filter)</label>' +
    '</div>';

  const footer = document.createElement('div');
  footer.className = 'foot-actions';
  footer.innerHTML =
    (isNew ? '' : '<button class="btn danger" id="btnDelete">Delete</button>') +
    '<span class="spacer"></span>' +
    (isNew ? '' : '<button class="btn play" id="btnLaunch">▶ Play</button>') +
    '<button class="btn" id="btnCancel">Cancel</button>' +
    '<button class="btn primary" id="btnSave">' + (isNew ? 'Add game' : 'Save changes') + '</button>';

  const m = openModal({ title: isNew ? 'Add game — any source' : 'Edit game', body: bodyHtml, footer, width: 760 });
  const root = m.root;

  const typeSel = $('select[name=type]', root);
  const targetInput = $('input[name=target]', root);
  const targetLabel = $('#targetLabel', root);
  const btnFind = $('#btnFind', root);
  const webOpts = $('#webOpts', root);
  const webModeSel = $('select[name=webMode]', root);
  const urlInput = $('input[name=coverUrl]', root);
  const preview = $('#coverPreview', root);
  webModeSel.value = webModeOf(g);

  function applyType() {
    const t = typeSel.value;
    webOpts.hidden = t !== 'web';
    if (t === 'exe') {
      targetLabel.textContent = 'Executable / shortcut path';
      targetInput.placeholder = 'C:\\Games\\MyGame\\game.exe';
      btnFind.hidden = false;
    } else if (t === 'web') {
      targetLabel.textContent = 'Website URL';
      targetInput.placeholder = 'https://www.movy.sx/';
      btnFind.hidden = true;
    } else if (t === 'uri') {
      targetLabel.textContent = 'Protocol URI / link';
      targetInput.placeholder = 'steam://rungameid/730  ·  com.epicgames.launcher://apps/…?action=launch  ·  https://cloud.site';
      btnFind.hidden = true;
    } else {
      targetLabel.textContent = 'Command line';
      targetInput.placeholder = '"C:\\Emulators\\RetroArch\\retroarch.exe" -L "cores\\…_libretro.dll" "D:\\ROMs\\game.iso"';
      btnFind.hidden = false;
    }
  }
  typeSel.addEventListener('change', applyType);
  applyType();

  // picking the proxy player implies relaying media too (that is what makes
  // streaming sites actually play) — unless the user explicitly unticked it
  const allCb = $('input[name=webProxyAll]', root);
  let allTouched = false;
  allCb.addEventListener('change', () => { allTouched = true; });

  // v1.3.0: browser-window playback options
  const browserAppCb = $('input[name=browserApp]', root);
  const browserOptsRow = $('#browserOpts', root);
  const browserChoiceSel = $('select[name=browserChoice]', root);
  const browserKioskCb = $('input[name=browserKiosk]', root);
  browserAppCb.checked = !!g.browserApp;
  browserChoiceSel.value = g.browserChoice || 'auto';
  browserKioskCb.checked = g.browserKiosk !== false;
  const syncBrowserOpts = () => { browserOptsRow.hidden = !browserAppCb.checked; };
  browserAppCb.addEventListener('change', syncBrowserOpts);
  syncBrowserOpts();
  // mark which browsers are actually installed on this machine
  getBrowsers().then((b) => {
    if (!b) return;
    const mark = (v, ok) => {
      const o = browserChoiceSel.querySelector('option[value=' + v + ']');
      if (o) o.textContent = o.textContent + (ok ? ' ✓' : ' — not found');
    };
    mark('firefox', !!b.firefox);
    mark('edge', !!b.edge);
    mark('chrome', !!b.chrome);
    mark('default', !!b.defaultAvailable);
  });
  webModeSel.addEventListener('change', () => {
    if (webModeSel.value === 'proxy' && !allTouched && !allCb.checked) allCb.checked = true;
  });

  $('#btnProbe', root).addEventListener('click', async () => {
    const res = $('#probeResult', root);
    const btn = $('#btnProbe', root);
    const url = targetInput.value.trim();
    if (!/^https?:\/\//i.test(url)) { res.textContent = 'Enter an http(s):// URL first'; return; }
    res.textContent = 'Testing…';
    btn.disabled = true;
    try {
      const r = await api.post('/api/web/probe', { url });
      if (!r.reachable) {
        res.innerHTML = '❌ Launcher could not reach the site (' + esc(r.error || 'unknown') + ') — it may still work in your browser.';
      } else if (r.frameBlocked) {
        res.innerHTML = '⛔ Blocks embedding (HTTP ' + r.status + (r.xfo ? ' · ' + esc(r.xfo) : '') + ') — use ⚡ Proxy player, or keep ↗ External';
        if (webModeSel.value === 'direct') webModeSel.value = 'external';
      } else {
        res.innerHTML = '✅ Allows embedding (HTTP ' + r.status + ')';
      }
    } catch (err) {
      res.textContent = '❌ ' + err.message;
    } finally {
      btn.disabled = false;
    }
  });

  function refreshPreview() {
    const name = $('input[name=name]', root).value || 'New game';
    preview.innerHTML = coverImgHtml({ name, coverUrl: urlInput.value.trim(), coverFile });
  }

  urlInput.addEventListener('input', () => { coverFile = ''; pendingCover = null; refreshPreview(); });

  $('#coverFileInput', root).addEventListener('change', (e) => {
    const f = e.target.files && e.target.files[0];
    if (!f) return;
    if (f.size > 10 * 1024 * 1024) { toast('Image too large (max 10 MB)', 'error'); return; }
    const reader = new FileReader();
    reader.onload = async () => {
      const dataUrl = String(reader.result);
      urlInput.value = '';
      if (isNew) {
        pendingCover = dataUrl;
        coverFile = '';
        preview.innerHTML = coverImgHtml({ name: $('input[name=name]', root).value || 'New game' }, dataUrl);
      } else {
        try {
          const r = await api.post('/api/covers/' + g.id, { dataUrl });
          coverFile = r.coverFile;
          pendingCover = null;
          preview.innerHTML = coverImgHtml({ name: $('input[name=name]', root).value, coverUrl: '', coverFile });
          toast('Cover image saved', 'ok');
        } catch (err) {
          toast(err.message, 'error');
        }
      }
    };
    reader.readAsDataURL(f);
  });

  $('#btnCoverClear', root).addEventListener('click', () => {
    coverFile = '';
    pendingCover = null;
    urlInput.value = '';
    $('#coverFileInput', root).value = '';
    refreshPreview();
  });

  btnFind.addEventListener('click', () => {
    openFolderScan({
      mode: 'pick',
      startPath: dirnameJs(targetInput.value),
      onPick: (p) => { targetInput.value = p; }
    });
  });

  $('#btnCancel', footer).addEventListener('click', m.close);

  $('#btnSave', footer).addEventListener('click', async () => {
    const saveBtn = $('#btnSave', footer);
    const body = {
      id: g.id,
      name: $('input[name=name]', root).value,
      category: $('input[name=category]', root).value,
      favorite: $('input[name=favorite]', root).checked,
      notes: $('textarea[name=notes]', root).value,
      coverUrl: urlInput.value.trim(),
      coverFile: isNew ? '' : coverFile,
      webMode: webModeSel.value,
      webProxyAll: $('input[name=webProxyAll]', root).checked,
      openExternal: webModeSel.value === 'external',
      browserApp: browserAppCb.checked,
      browserChoice: browserChoiceSel.value,
      browserKiosk: browserKioskCb.checked,
      source: {
        type: typeSel.value,
        target: targetInput.value.trim(),
        args: $('input[name=args]', root).value,
        cwd: $('input[name=cwd]', root).value.trim()
      }
    };
    if (!body.name.trim()) { toast('Name is required', 'error'); return; }
    if (!body.source.target) { toast('A target is required — path, URI or command', 'error'); return; }
    saveBtn.disabled = true;
    try {
      if (isNew) {
        const r = await api.post('/api/games', body);
        if (pendingCover) {
          try { await api.post('/api/covers/' + r.game.id, { dataUrl: pendingCover }); }
          catch (err) { toast('Cover upload failed: ' + err.message, 'warn'); }
        }
        state.selectedId = r.game.id;
        state.filter = 'all';
        state.query = '';
        $('#searchInput').value = '';
        toast('Added "' + r.game.name + '" to your library', 'ok');
      } else {
        await api.patch('/api/games/' + g.id, body);
        toast('Saved changes to "' + body.name + '"', 'ok');
      }
      m.close();
      await refresh(true);
    } catch (err) {
      toast(err.message, 'error');
      saveBtn.disabled = false;
    }
  });

  if (!isNew) {
    if (src.type === 'web') $('#btnLaunch', footer).textContent = '▶ Open';
    $('#btnDelete', footer).addEventListener('click', async () => {
      if (!confirm('Delete "' + g.name + '" from the library?\n(This does not delete any files.)')) return;
      try {
        await api.del('/api/games/' + g.id);
        if (state.selectedId === g.id) state.selectedId = null;
        m.close();
        toast('Deleted "' + g.name + '"', 'ok');
        await refresh(true);
      } catch (err) { toast(err.message, 'error'); }
    });
    $('#btnLaunch', footer).addEventListener('click', () => launchGame(g.id));
  }

  // Enter inside name field saves
  $('input[name=name]', root).addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); $('#btnSave', footer).click(); }
  });
}

/* ---------------- Steam import ---------------- */

async function openSteamScan() {
  let results = [];
  const bodyHtml =
    '<div class="form-grid">' +
      '<label class="field span2"><span>Steam installation folder</span>' +
        '<div class="row">' +
          '<input name="steamPath" value="' + esc(state.settings.steamPath || '') + '" placeholder="C:\\Program Files (x86)\\Steam">' +
          '<button class="btn primary" id="btnSteamGo">Scan</button>' +
        '</div></label>' +
      '<label class="check"><input type="radio" name="launchMode" value="uri" checked> Launch via Steam client</label>' +
      '<label class="check"><input type="radio" name="launchMode" value="exe"> Launch game .exe directly (when found)</label>' +
      '<p class="muted span2" id="steamStatus" style="margin:2px 0">Scans appmanifest files — extra libraries from libraryfolders.vdf are found automatically.</p>' +
      '<div class="select-actions span2" id="steamSelectActions" hidden>' +
        '<button class="btn" id="selAll">Select installed</button>' +
        '<button class="btn" id="selNone">Clear</button>' +
        '<span id="selCount"></span>' +
      '</div>' +
      '<div class="scan-results span2" id="steamResults"></div>' +
    '</div>';

  const footer = document.createElement('div');
  footer.className = 'foot-actions';
  footer.innerHTML =
    '<span class="spacer"></span>' +
    '<button class="btn" id="btnSteamCancel">Cancel</button>' +
    '<button class="btn primary" id="btnSteamImport" disabled>Import selected</button>';

  const m = openModal({ title: 'Import Steam library', body: bodyHtml, footer, width: 780 });
  const root = m.root;
  const status = $('#steamStatus', root);
  const resultsBox = $('#steamResults', root);
  const importBtn = $('#btnSteamImport', footer);

  function updateImportLabel() {
    const n = $$('.pick:checked', root).length;
    importBtn.disabled = !n;
    importBtn.textContent = n ? 'Import ' + n + ' game' + (n === 1 ? '' : 's') : 'Import selected';
    const sc = $('#selCount', root);
    if (sc) sc.textContent = n ? n + ' selected' : '';
  }

  function renderRows() {
    if (!results.length) { resultsBox.innerHTML = '<p class="muted">Nothing found.</p>'; return; }
    resultsBox.innerHTML = results.map((g, i) =>
      '<div class="scan-row">' +
        '<input type="checkbox" class="pick" data-i="' + i + '"' + (g.installed ? ' checked' : '') + (g.installed ? '' : ' disabled') + '>' +
        '<span class="scan-thumb">' +
          '<span class="mini-fallback" style="background:' + gradFor(g.name) + '">' + esc(initials(g.name)) + '</span>' +
          '<img src="' + esc(g.coverUrl) + '" alt="" loading="lazy" onerror="this.remove()">' +
        '</span>' +
        '<span class="scan-main">' +
          '<span class="scan-name">' + esc(g.name) +
            '<span class="badge">APP ' + esc(g.appId) + '</span>' +
            (g.installed ? '<span class="badge ok">INSTALLED</span>' : '<span class="badge warn">NOT INSTALLED</span>') +
          '</span>' +
          '<span class="scan-sub">' +
            (g.sizeOnDisk ? fmtBytes(g.sizeOnDisk) + ' · ' : '') +
            esc(g.installDir || g.library) +
            (g.exes.length ? ' · ' + g.exes.length + ' .exe candidate' + (g.exes.length === 1 ? '' : 's') : '') +
          '</span>' +
        '</span>' +
      '</div>'
    ).join('');
    $('#steamSelectActions', root).hidden = false;
    updateImportLabel();
  }

  async function doScan() {
    const p = $('input[name=steamPath]', root).value.trim();
    if (!p) { status.textContent = 'Enter the Steam folder path first.'; return; }
    const goBtn = $('#btnSteamGo', root);
    goBtn.disabled = true;
    status.textContent = 'Scanning ' + p + ' …';
    resultsBox.innerHTML = '';
    try {
      const r = await api.post('/api/scan/steam', { path: p });
      results = r.games;
      const installed = r.games.filter((g) => g.installed).length;
      status.innerHTML = 'Found <b>' + r.games.length + '</b> app(s) in <b>' + r.libraries.length + '</b> librar' +
        (r.libraries.length === 1 ? 'y' : 'ies') + ' — <b>' + installed + '</b> installed.';
      renderRows();
    } catch (e) {
      results = [];
      status.textContent = e.message;
      $('#steamSelectActions', root).hidden = true;
      updateImportLabel();
    } finally {
      goBtn.disabled = false;
    }
  }

  $('#btnSteamGo', root).addEventListener('click', doScan);
  $('input[name=steamPath]', root).addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); doScan(); }
  });
  resultsBox.addEventListener('change', (e) => { if (e.target.classList.contains('pick')) updateImportLabel(); });
  $('#selAll', root).addEventListener('click', () => {
    $$('.pick:not(:disabled)', root).forEach((c) => { c.checked = true; });
    updateImportLabel();
  });
  $('#selNone', root).addEventListener('click', () => {
    $$('.pick', root).forEach((c) => { c.checked = false; });
    updateImportLabel();
  });
  $('#btnSteamCancel', footer).addEventListener('click', m.close);

  importBtn.addEventListener('click', async () => {
    const mode = $('input[name=launchMode]:checked', root).value;
    const picks = $$('.pick:checked', root).map((cb) => results[Number(cb.dataset.i)]).filter(Boolean);
    if (!picks.length) { toast('Select at least one game', 'warn'); return; }
    const games = picks.map((g) => ({
      name: g.name,
      category: 'Steam',
      coverUrl: g.coverUrl,
      notes: 'Imported from Steam' + (mode === 'exe' && g.exes[0] ? ' — direct .exe launch' : ' — Steam URI launch'),
      source: (mode === 'exe' && g.exes[0])
        ? { type: 'exe', target: g.exes[0].path, args: '', cwd: '' }
        : { type: 'uri', target: g.uri, args: '', cwd: '' }
    }));
    importBtn.disabled = true;
    try {
      const r = await api.post('/api/games/bulk', { games });
      m.close();
      toast('Imported ' + r.added.length + ' game(s)' + (r.skipped ? ' — skipped ' + r.skipped + ' duplicate(s)' : ''), 'ok');
      await refresh(true);
    } catch (e) {
      toast(e.message, 'error');
      importBtn.disabled = false;
    }
  });
}

/* ---------------- folder scan ---------------- */

function guessCategory(p) {
  const s = String(p || '').toLowerCase();
  if (s.includes('steamapps')) return 'Steam';
  if (s.includes('epic')) return 'Epic';
  if (s.includes('gog')) return 'GOG';
  if (/(emulator|retroarch|pcsx2|dolphin|rpcs3|yuzu|ryujinx|cemu|ppsspp|duckstation|xenia|flycast|melonds|desmume|mgba|bsnes|mednafen|nomad|lodash)/.test(s)) return 'Emulator';
  return 'Other';
}

async function openFolderScan(options) {
  options = options || {};
  const mode = options.mode === 'pick' ? 'pick' : 'multi';
  const startPath = options.startPath || '';
  let files = [];

  const bodyHtml =
    '<datalist id="pathHints"></datalist>' +
    '<div class="form-grid">' +
      '<label class="field span2"><span>' + (mode === 'pick' ? 'Folder to browse' : 'Folder to scan') + '</span>' +
        '<div class="row">' +
          '<input name="folderPath" list="pathHints" value="' + esc(startPath) + '" placeholder="C:\\Games  ·  D:\\ROMs  ·  /home/user/Games">' +
          '<button class="btn primary" id="btnScanGo">Scan</button>' +
        '</div></label>' +
      (mode === 'multi'
        ? '<label class="check"><input type="checkbox" name="inclLnk" checked> Include .lnk shortcuts</label>'
        : '<span></span>') +
      '<label class="check"><input type="checkbox" name="hideJunk"> Hide likely installers / uninstallers</label>' +
      '<p class="muted span2" id="folderStatus" style="margin:2px 0">Recursively collects .exe files (up to 400 matches, depth 8).</p>' +
      '<div class="select-actions span2" id="folderSelectActions" hidden>' +
        '<button class="btn" id="selAll">Select all</button>' +
        '<button class="btn" id="selNone">Clear</button>' +
        '<span id="selCount"></span>' +
      '</div>' +
      '<div class="scan-results span2" id="folderResults"></div>' +
    '</div>';

  const footer = document.createElement('div');
  footer.className = 'foot-actions';
  footer.innerHTML = mode === 'pick'
    ? '<span class="spacer"></span><button class="btn" id="btnPickClose">Close</button>'
    : '<span class="spacer"></span><button class="btn" id="btnFolderCancel">Cancel</button>' +
      '<button class="btn primary" id="btnFolderImport" disabled>Import selected</button>';

  const m = openModal({ title: mode === 'pick' ? 'Find an executable' : 'Scan folder for games', body: bodyHtml, footer, width: 780 });
  const root = m.root;
  const status = $('#folderStatus', root);
  const resultsBox = $('#folderResults', root);
  const importBtn = $('#btnFolderImport', footer);

  // fill path hints (drives / common roots)
  api.get('/api/drives').then((r) => {
    $('#pathHints', root).innerHTML = (r.drives || []).map((d) =>
      '<option value="' + esc(d.path) + '">' + esc(d.label) + '</option>').join('');
  }).catch(() => {});

  function updateImportLabel() {
    if (mode !== 'multi') return;
    const n = $$('.pick:checked', root).length;
    importBtn.disabled = !n;
    importBtn.textContent = n ? 'Import ' + n + ' game' + (n === 1 ? '' : 's') : 'Import selected';
    const sc = $('#selCount', root);
    if (sc) sc.textContent = n ? n + ' selected' : '';
  }

  function renderRows() {
    const hideJunk = $('input[name=hideJunk]', root).checked;
    const list = hideJunk ? files.filter((f) => !f.probablyNotAGame) : files;
    if (!list.length) { resultsBox.innerHTML = '<p class="muted">No matching files found.</p>'; return; }
    resultsBox.innerHTML = list.map((f) =>
      '<div class="scan-row" data-path="' + esc(f.path) + '">' +
        (mode === 'multi' ? '<input type="checkbox" class="pick">' : '') +
        '<span class="scan-main">' +
          '<span class="scan-name">' + esc(f.name) +
            (f.isShortcut ? '<span class="badge">SHORTCUT</span>' : '') +
            (f.probablyNotAGame ? '<span class="badge warn">CHECK</span>' : '') +
          '</span>' +
          '<span class="scan-sub">' + esc(f.path) + '</span>' +
        '</span>' +
        (f.size ? '<span class="badge">' + fmtBytes(f.size) + '</span>' : '') +
        (mode === 'pick' ? '<button class="btn use">Use</button>' : '') +
      '</div>'
    ).join('');
    if (mode === 'multi') $('#folderSelectActions', root).hidden = false;
    updateImportLabel();
  }

  resultsBox.addEventListener('click', (e) => {
    const row = e.target.closest('.scan-row');
    if (!row) return;
    if (mode === 'pick') {
      if (e.target.closest('.use') || e.target.closest('.scan-main')) {
        m.close();
        if (options.onPick) options.onPick(row.dataset.path);
      }
      return;
    }
    if (e.target.classList.contains('pick')) return; // native toggle
    const cb = $('.pick', row);
    if (cb) { cb.checked = !cb.checked; updateImportLabel(); }
  });
  resultsBox.addEventListener('change', (e) => { if (e.target.classList.contains('pick')) updateImportLabel(); });
  $('input[name=hideJunk]', root).addEventListener('change', renderRows);

  async function doScan() {
    const p = $('input[name=folderPath]', root).value.trim();
    if (!p) { status.textContent = 'Enter a folder path first.'; return; }
    const goBtn = $('#btnScanGo', root);
    goBtn.disabled = true;
    status.textContent = 'Scanning ' + p + ' …';
    resultsBox.innerHTML = '';
    const exts = ['.exe'];
    if (mode !== 'pick' && $('input[name=inclLnk]', root) && $('input[name=inclLnk]', root).checked) exts.push('.lnk');
    try {
      const r = await api.post('/api/scan/folder', { path: p, exts, max: 400 });
      files = r.files;
      status.innerHTML = '<b>' + files.length + '</b> file(s) found' +
        (r.truncated ? ' (list truncated — scan a narrower folder)' : '') + '.';
      renderRows();
    } catch (e) {
      files = [];
      status.textContent = e.message;
      if (mode === 'multi') $('#folderSelectActions', root).hidden = true;
    } finally {
      goBtn.disabled = false;
    }
  }

  $('#btnScanGo', root).addEventListener('click', doScan);
  $('input[name=folderPath]', root).addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); doScan(); }
  });
  if (mode === 'pick') {
    $('#btnPickClose', footer).addEventListener('click', m.close);
    if (startPath) setTimeout(doScan, 60);
  } else {
    $('#btnFolderCancel', footer).addEventListener('click', m.close);
    $('#selAll', root).addEventListener('click', () => {
      $$('.pick', root).forEach((c) => { c.checked = true; });
      updateImportLabel();
    });
    $('#selNone', root).addEventListener('click', () => {
      $$('.pick', root).forEach((c) => { c.checked = false; });
      updateImportLabel();
    });
    importBtn.addEventListener('click', async () => {
      const picks = $$('.scan-row', root)
        .filter((row) => { const cb = $('.pick', row); return cb && cb.checked; })
        .map((row) => files.find((f) => f.path === row.dataset.path))
        .filter(Boolean);
      if (!picks.length) { toast('Select at least one file', 'warn'); return; }
      const games = picks.map((f) => ({
        name: basenameNoExt(f.name),
        category: guessCategory(f.path),
        notes: '',
        source: { type: 'exe', target: f.path, args: '', cwd: dirnameJs(f.path) }
      }));
      importBtn.disabled = true;
      try {
        const r = await api.post('/api/games/bulk', { games });
        m.close();
        toast('Imported ' + r.added.length + ' game(s)' + (r.skipped ? ' — skipped ' + r.skipped + ' duplicate(s)' : ''), 'ok');
        await refresh(true);
      } catch (e) {
        toast(e.message, 'error');
        importBtn.disabled = false;
      }
    });
  }
}

/* ---------------- settings ---------------- */

function openSettings() {
  const s = state.settings;
  const accents = ['#ff0033', '#ff6a00', '#ffd23e', '#2dd4a7', '#22a7f0', '#8b5cf6', '#ff4fd8'];
  let accent = /^#[0-9a-f]{6}$/i.test(s.accent || '') ? s.accent : '#ff0033';

  const bodyHtml =
    '<div class="form-grid">' +
      '<label class="field span2"><span>Device label</span>' +
        '<input name="deviceLabel" value="' + esc(s.deviceLabel || '') + '" placeholder="ROG Ally X · Z2" maxlength="80"></label>' +
      '<div class="field span2"><span>Accent color</span>' +
        '<div class="swatches" id="swatches">' +
          accents.map((c) => '<button class="swatch' + (c === accent ? ' active' : '') + '" data-color="' + c + '" style="background:' + c + '" title="' + c + '"></button>').join('') +
        '</div></div>' +
      '<label class="field span2"><span>Steam folder (default for Steam import)</span>' +
        '<input name="steamPath" value="' + esc(s.steamPath || '') + '" placeholder="C:\\Program Files (x86)\\Steam"></label>' +
      '<div class="field span2"><span>Jellyfin media server <span class="muted">(personal Netflix — see JELLYFIN.md)</span></span>' +
        '<div class="row">' +
          '<input name="jellyfinUrl" value="' + esc(s.jellyfinUrl || 'http://127.0.0.1:8096') + '" placeholder="http://127.0.0.1:8096" style="flex:1">' +
          '<button class="btn" id="btnJfScan" type="button" title="Look for a Jellyfin server at this address and add it as a tile">📺 Find</button>' +
        '</div>' +
        '<div id="jfScanResult" class="muted" style="font-size:12px;margin-top:4px"></div>' +
      '</div>' +
      '<label class="field"><span>Default category for new games</span>' +
        '<input name="defaultCategory" value="' + esc(s.defaultCategory || 'Other') + '" maxlength="40"></label>' +
      '<div class="field"><span>Library data folder</span>' +
        '<input value="' + esc(state.dataDir || '') + '" disabled></div>' +
    '</div>' +
    '<div class="form-grid" style="margin-top:18px">' +
      '<div class="field span2"><span>Danger zone</span>' +
        '<div class="row">' +
          '<button class="btn" id="btnRemoveDemo">Remove demo tiles</button>' +
          '<button class="btn danger" id="btnResetLib">Reset entire library</button>' +
        '</div></div>' +
    '</div>';

  const footer = document.createElement('div');
  footer.className = 'foot-actions';
  footer.innerHTML = '<span class="spacer"></span>' +
    '<button class="btn" id="btnSettingsCancel">Cancel</button>' +
    '<button class="btn primary" id="btnSettingsSave">Save settings</button>';

  const m = openModal({ title: 'Settings', body: bodyHtml, footer, width: 640 });
  const root = m.root;

  $('#swatches', root).addEventListener('click', (e) => {
    const sw = e.target.closest('.swatch');
    if (!sw) return;
    accent = sw.dataset.color;
    $$('.swatch', root).forEach((x) => x.classList.toggle('active', x === sw));
    document.documentElement.style.setProperty('--accent', accent);
  });

  $('#btnSettingsCancel', footer).addEventListener('click', () => {
    applySettings(); // revert live preview if cancelled
    m.close();
  });

  $('#btnSettingsSave', footer).addEventListener('click', async () => {
    try {
      await api.patch('/api/settings', {
        deviceLabel: $('input[name=deviceLabel]', root).value,
        accent,
        steamPath: $('input[name=steamPath]', root).value,
        defaultCategory: $('input[name=defaultCategory]', root).value,
        jellyfinUrl: $('input[name=jellyfinUrl]', root).value.trim()
      });
      m.close();
      toast('Settings saved', 'ok');
      await refresh(true);
    } catch (e) { toast(e.message, 'error'); }
  });

  // 📺 Find: probe for a Jellyfin server and add it as a library tile
  $('#btnJfScan', root).addEventListener('click', async () => {
    const btn = $('#btnJfScan', root);
    const out = $('#jfScanResult', root);
    const url = $('input[name=jellyfinUrl]', root).value.trim();
    btn.disabled = true;
    out.textContent = 'Looking for a Jellyfin server…';
    try {
      const r = await api.post('/api/scan/jellyfin', { url: url || undefined });
      if (r && r.ok) {
        const v = r.info && r.info.version ? ' v' + r.info.version : '';
        out.textContent = r.added
          ? '✔ Found Jellyfin' + v + ' — tile "' + (r.tile && r.tile.name) + '" added to your library.'
          : '✔ Found Jellyfin' + v + ' — already in your library.';
        await refresh(true);
      } else {
        out.textContent = '✘ ' + ((r && r.error) || 'No Jellyfin server found there.');
      }
    } catch (e) {
      out.textContent = '✘ ' + e.message;
    } finally {
      btn.disabled = false;
    }
  });

  $('#btnRemoveDemo', root).addEventListener('click', async () => {
    const demos = state.games.filter((g) => g.category === 'Demo');
    if (!demos.length) { toast('No demo tiles to remove', 'warn'); return; }
    if (!confirm('Remove ' + demos.length + ' demo tile(s)?')) return;
    try {
      for (const g of demos) await api.del('/api/games/' + g.id);
      toast('Demo tiles removed', 'ok');
      m.close();
      await refresh(true);
    } catch (e) { toast(e.message, 'error'); }
  });

  $('#btnResetLib', root).addEventListener('click', async () => {
    if (!confirm('Delete ALL ' + state.games.length + ' games from the library?\nGame files on disk are NOT touched.')) return;
    if (!confirm('Really reset? This cannot be undone.')) return;
    try {
      await api.del('/api/library');
      state.selectedId = null;
      m.close();
      toast('Library reset', 'ok');
      await refresh(true);
    } catch (e) { toast(e.message, 'error'); }
  });
}

/* ---------------- wiring ---------------- */

function bindTopbar() {
  $('#btnAdd').addEventListener('click', () => openGameForm(null));
  $('#emptyAdd').addEventListener('click', () => openGameForm(null));
  $('#btnSteam').addEventListener('click', openSteamScan);
  $('#emptySteam').addEventListener('click', openSteamScan);
  $('#btnFolder').addEventListener('click', () => openFolderScan({ mode: 'multi' }));
  $('#btnWeb').addEventListener('click', () => openGameForm(null, 'web'));
  $('#emptyFolder').addEventListener('click', () => openFolderScan({ mode: 'multi' }));
  $('#btnSettings').addEventListener('click', openSettings);
  $('#btnFull').addEventListener('click', toggleFullscreen);

  $('#searchInput').addEventListener('input', (e) => {
    state.query = e.target.value;
    renderGrid();
  });
  $('#sortSelect').addEventListener('change', (e) => {
    state.sort = e.target.value;
    renderGrid();
  });

  $('#filterBar').addEventListener('click', (e) => {
    const chip = e.target.closest('.chip');
    if (!chip) return;
    state.filter = chip.dataset.filter;
    renderAll();
  });

  $('#grid').addEventListener('click', (e) => {
    const tile = e.target.closest('.tile');
    if (!tile) return;
    const id = tile.dataset.id;
    const btn = e.target.closest('button[data-act]');
    if (btn) {
      const act = btn.dataset.act;
      if (act === 'play') launchGame(id);
      else if (act === 'edit') openGameForm(getGame(id));
      else if (act === 'fav') toggleFav(id);
      return;
    }
    if (state.selectedId === id) launchGame(id);
    else selectTile(id);
  });

  $('#recentRow').addEventListener('click', (e) => {
    const card = e.target.closest('.rcard');
    if (!card) return;
    launchGame(card.dataset.id);
  });
}

function bindKeyboard() {
  document.addEventListener('keydown', (e) => {
    const tag = (e.target.tagName || '').toLowerCase();
    const typing = tag === 'input' || tag === 'textarea' || tag === 'select' || e.target.isContentEditable;

    if (e.key === 'Escape') {
      if (state.modalStack.length) {
        state.modalStack[state.modalStack.length - 1].close();
      } else if (typing) {
        e.target.blur();
      } else if (state.selectedId) {
        selectTile(null);
      }
      return;
    }
    if (state.modalStack.length) return; // modals handle their own keys

    if (typing) return;

    switch (e.key) {
      case '/': e.preventDefault(); $('#searchInput').focus(); break;
      case 'n': case 'N': openGameForm(null); break;
      case 'Enter': if (state.selectedId) { e.preventDefault(); launchGame(state.selectedId); } break;
      case 'e': case 'E': if (state.selectedId) openGameForm(getGame(state.selectedId)); break;
      case 'f': case 'F': if (state.selectedId) toggleFav(state.selectedId); break;
      case 'Delete': case 'Backspace': if (state.selectedId) { e.preventDefault(); deleteGame(state.selectedId); } break;
      case 'ArrowRight': e.preventDefault(); moveSelection(1); break;
      case 'ArrowLeft': e.preventDefault(); moveSelection(-1); break;
      case 'ArrowDown': e.preventDefault(); moveSelection(gridCols()); break;
      case 'ArrowUp': e.preventDefault(); moveSelection(-gridCols()); break;
      default: break;
    }
  });
}

function startClock() {
  const tick = () => {
    $('#clockTime').textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  };
  tick();
  setInterval(tick, 1000);

  if (navigator.getBattery) {
    navigator.getBattery().then((b) => {
      const el = $('#battery');
      const upd = () => {
        el.hidden = false;
        el.textContent = (b.charging ? '⚡ ' : '🔋 ') + Math.round(b.level * 100) + '%';
      };
      upd();
      b.addEventListener('levelchange', upd);
      b.addEventListener('chargingchange', upd);
    }).catch(() => {});
  }
}

function init() {
  bindTopbar();
  bindKeyboard();
  startClock();
  refresh();
  setInterval(() => refresh(true), 10000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(true); });
}

/* expose for gamepad.js */
window.AppApi = {
  state,
  getGame,
  launchGame,
  getBrowsers,
  openBrowserPick,
  openGameForm,
  toggleFav,
  deleteGame,
  selectTile,
  moveSelection,
  gridCols,
  toggleFullscreen,
  toggleHints,
  openSteamScan,
  openFolderScan,
  openSettings,
  toast,
  refresh
};

init();