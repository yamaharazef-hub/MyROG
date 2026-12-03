'use strict';
/**
 * Rewriting proxy that powers the "proxy player" mode of web tiles.
 *
 * Why: many sites (most streaming sites, e.g. movy.sx) send
 * X-Frame-Options / CSP frame-ancestors headers, so browsers refuse to
 * render them inside an iframe ("refused to connect"). By proxying the
 * site through the launcher's own origin and stripping those headers,
 * the page renders inside the launcher; an injected shim
 * (public/js/webview-shim.js) keeps navigation, fetch/XHR, forms and
 * iframe srcs inside the proxy.
 *
 * v1.2.0 additions (streaming-site support):
 *  - NESTED documents: HTML fetched through the /__u/ catch-all gets its
 *    own rewrite context (own-origin URLs → /__u/, <base> injection,
 *    U-flag shim), so third-party video-player embeds and their
 *    subresources stay inside the proxy instead of being blocked.
 *  - POST/PUT/PATCH/DELETE forwarding (logins, form submits, API calls).
 *  - Referer set to the requested origin (many media hosts hotlink-guard).
 *  - Small in-memory LRU cache for cacheable static assets (css/js/img/
 *    fonts) — fewer upstream round-trips, faster page loads.
 *  - ALL-mode playlist rewriting routes cross-origin .ts/.m4s lines too.
 *
 * Routes (dispatched in server.js):
 *   GET|POST|… /webview/<tileId>/<path...>      proxied site (path mirrors upstream)
 *   GET|POST|… /webview/<tileId>/__u/<encoded>  fetch any http(s) URL ("route all media")
 */
const { Readable } = require('stream');

/** jarKey → Map(cookieName → value) */
const jars = new Map();

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

const REWRITE_HTML = /^text\/html/i;
const REWRITE_CSS = /^text\/css/i;
const REWRITE_PLAYLIST = /mpegurl/i;
const TEXT_CT =
  /^(text\/|application\/(json|xml|javascript|ecmascript|xhtml\+xml|manifest\+json)|image\/svg\+xml|.*mpegurl)/i;
const MAX_REWRITE_BYTES = 24 * 1024 * 1024;

/* ---- in-memory LRU cache for cacheable static assets ------------------ */
const CACHE_MAX_BYTES = 48 * 1024 * 1024;
const CACHE_ENTRY_MAX = 4 * 1024 * 1024;
const CACHEABLE_CT =
  /^(image\/|font\/|text\/css|application\/(javascript|ecmascript|x-font-woff2?|font-woff2?)|.*\b(woff2?|ttf|otf|eot)\b)/i;
/** url → { status, headers, body: Buffer, expires } */
const assetCache = new Map();
let cacheBytes = 0;

function cacheGet(url) {
  const e = assetCache.get(url);
  if (!e) return null;
  if (e.expires && Date.now() > e.expires) {
    cacheDrop(url);
    return null;
  }
  assetCache.delete(url); // LRU touch
  assetCache.set(url, e);
  return e;
}
function cacheDrop(url) {
  const e = assetCache.get(url);
  if (e) {
    cacheBytes -= e.body.length;
    assetCache.delete(url);
  }
}
function cacheSet(url, entry) {
  if (entry.body.length > CACHE_ENTRY_MAX) return;
  cacheDrop(url);
  assetCache.set(url, entry);
  cacheBytes += entry.body.length;
  while (cacheBytes > CACHE_MAX_BYTES && assetCache.size > 1) {
    const oldest = assetCache.keys().next().value;
    cacheDrop(oldest);
  }
}
function cacheTtl(headers) {
  const cc = headers.get('cache-control') || '';
  const m = /max-age=(\d+)/i.exec(cc);
  if (m) return Math.min(parseInt(m[1], 10), 600) * 1000; // cap staleness at 10 min
  if (/(^|,)\s*(public|immutable)/i.test(cc) || headers.get('etag') || headers.get('last-modified')) {
    return 120000;
  }
  return 0; // no explicit freshness → treat as dynamic, don't cache
}

const FORWARDED_METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']);
const MAX_BODY_BYTES = 8 * 1024 * 1024;
const UPSTREAM_TIMEOUT_MS = 30000; // slow streaming sites often have sluggish TTFB

/* ---- debug ring buffer (GET /api/webview/debug) ---- */
const recentEvents = [];
function noteEvent(ev) {
  try {
    recentEvents.push(ev);
    if (recentEvents.length > 40) recentEvents.shift();
  } catch (_) { /* ignore */ }
}
function safeUrl(u) {
  try {
    const x = new URL(u);
    return x.origin + x.pathname; // no query — may contain stream tokens
  } catch (_) {
    return String(u).slice(0, 120);
  }
}

function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

function jarKey(tileId, origin) {
  return tileId + '\u0000' + origin;
}

function parseCookies(header) {
  const out = [];
  if (!header) return out;
  for (const part of String(header).split(';')) {
    const i = part.indexOf('=');
    if (i > 0) {
      const k = part.slice(0, i).trim();
      const v = part.slice(i + 1).trim();
      if (k && v) out.push([k, v]);
    }
  }
  return out;
}

function captureSetCookies(jar, headers) {
  let list = [];
  try {
    if (typeof headers.getSetCookie === 'function') list = headers.getSetCookie();
    else {
      const one = headers.get('set-cookie');
      if (one) list = [one];
    }
  } catch (_) { /* ignore */ }
  for (const sc of list) {
    const [pair] = String(sc).split(';');
    const i = pair.indexOf('=');
    if (i > 0) jar.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim());
  }
}

function cookieHeader(jar) {
  if (!jar || !jar.size) return '';
  const out = [];
  for (const [k, v] of jar) out.push(k + '=' + v);
  return out.join('; ');
}

function joinPaths(basePath, sub) {
  const b = basePath && basePath !== '/' ? basePath.replace(/\/+$/, '') : '';
  const s = sub && sub !== '/' ? sub : '';
  return b + s || '/';
}

function readRawBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(httpError(413, 'Request body too large to proxy'));
        try { req.destroy(); } catch (_) { /* ignore */ }
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/* ------------------------------------------------------------------ */
/* URL rewriting                                                       */
/* ------------------------------------------------------------------ */

function sameOriginList(val, origins) {
  for (const o of origins) {
    if (val === o) return true;
    if (val.indexOf(o + '/') === 0) return true;
    if (val.indexOf(o + '?') === 0) return true; // origin + ?query
  }
  return false;
}

/**
 * Path-mode rewrite (tile root): the proxy path mirrors the upstream path,
 * so relative URLs keep working on their own. Only absolute upstream URLs,
 * protocol-relative URLs and root-relative URLs need rewriting.
 */
function rewriteValuePath(val, cfg) {
  if (!val) return val;
  if (val.indexOf(cfg.P) === 0) return val;
  const pr = '//' + cfg.HOST;
  for (const o of cfg.origins) {
    if (val === o) return cfg.P;
    if (val.indexOf(o + '/') === 0) return cfg.P + val.slice(o.length).replace(/^\/+/, '');
    if (val.indexOf(o + '?') === 0) return cfg.P + val.slice(o.length);
  }
  if (val === pr) return cfg.P;
  if (val.indexOf(pr + '/') === 0) return cfg.P + val.slice(pr.length).replace(/^\/+/, '');
  if (val.indexOf(pr + '?') === 0) return cfg.P + val.slice(pr.length);
  if (val.charAt(0) === '/' && val.charAt(1) !== '/') return cfg.P + val.slice(1);
  return val;
}

/**
 * Nested-mode rewrite (/__u/ documents): resolve against the document's
 * effective base, then route own-origin URLs through /__u/ so the whole
 * nested document (and its subresources) stays inside the proxy.
 */
function rewriteValueU(val, cfg) {
  if (!val) return val;
  if (val.indexOf(cfg.P) === 0) return val;
  let a;
  try {
    a = new URL(val, cfg.baseHref).href;
  } catch (_) {
    return val;
  }
  if (!/^https?:/i.test(a)) return val; // data:, blob:, javascript:, mailto: …
  if (sameOriginList(a, cfg.origins)) return cfg.P + '__u/' + encodeURIComponent(a);
  return val; // third-party (CDN scripts, images) → direct, saves bandwidth
}

function rewriteValue(val, cfg) {
  return cfg.mode === 'u' ? rewriteValueU(val, cfg) : rewriteValuePath(val, cfg);
}

/** Media URLs (playlists): same as rewriteValue, but in ALL mode cross-origin
 *  stream lines are routed through /__u/ too (hotlink/CORS-safe playback). */
function rewriteMediaUrl(val, cfg) {
  const r = rewriteValue(val, cfg);
  if (r !== val) return r;
  if (cfg.ALL && /^https?:\/\//i.test(val)) return cfg.P + '__u/' + encodeURIComponent(val);
  if (cfg.ALL && val.indexOf('//') === 0) {
    return cfg.P + '__u/' + encodeURIComponent((cfg.secure ? 'https:' : 'http:') + val);
  }
  return val;
}

function shimTag(cfg) {
  const conf = {
    P: cfg.P,
    O: cfg.O,
    HOST: cfg.HOST,
    ALL: !!cfg.ALL,
    U: cfg.mode === 'u' ? 1 : 0,
    ORIGINS: cfg.origins,
    // the document's real (upstream) URL — the shim resolves relative JS
    // URLs against this instead of the /webview/… location
    DOC: cfg.baseHref
  };
  return (
    '<script>window.__MYROG_WV__=' +
    JSON.stringify(conf) +
    ';</script><script src="/js/webview-shim.js"></script>'
  );
}

/**
 * iframe srcs are NAVIGATIONAL: third-party player embeds (the usual reason
 * a movie won't play) must go through the proxy even when ALL is off, because
 * loading them from the launcher origin directly gets them blocked by their
 * own framing headers. Runs after the generic attribute pass (same-origin
 * values are already P-prefixed there and are kept).
 *
 * Cross-origin embeds also carry ?__mref=<this document's URL> so the proxy
 * can send the Referer the embed host expects (the embedding page, not a
 * bare origin root).
 */
function appendRef(u, ref) {
  if (!ref) return u;
  return u + (u.indexOf('?') >= 0 ? '&' : '?') + '__mref=' + encodeURIComponent(ref);
}

function rewriteIframeSrc(val, cfg) {
  if (!val) return val;
  if (val.indexOf(cfg.P) === 0) return val;
  if (cfg.mode === 'u') {
    let a;
    try {
      a = new URL(val, cfg.baseHref).href;
    } catch (_) {
      return val;
    }
    if (!/^https?:/i.test(a)) return val;
    return appendRef(cfg.P + '__u/' + encodeURIComponent(a), cfg.baseHref);
  }
  for (const o of cfg.origins) {
    if (val === o) return cfg.P;
    if (val.indexOf(o + '/') === 0) return cfg.P + val.slice(o.length).replace(/^\/+/, '');
    if (val.indexOf(o + '?') === 0) return cfg.P + val.slice(o.length);
  }
  if (/^\/\//i.test(val)) {
    return appendRef(cfg.P + '__u/' + encodeURIComponent((cfg.secure ? 'https:' : 'http:') + val), cfg.baseHref);
  }
  if (/^https?:\/\//i.test(val)) {
    return appendRef(cfg.P + '__u/' + encodeURIComponent(val), cfg.baseHref);
  }
  if (val.charAt(0) === '/' && val.charAt(1) !== '/') return cfg.P + val.slice(1);
  return val;
}

function rewriteHtml(html, cfg) {
  // drop in-document CSP meta tags (they can break scripts inside the wrapper)
  html = html.replace(/<meta[^>]+http-equiv\s*=\s*["']?content-security-policy["']?[^>]*>/gi, '');

  // rewrite navigational / resource attributes
  html = html.replace(
    /(\s(?:href|src|srcset|action|poster|data-src|data-poster|cite|background|xlink:href)\s*=\s*)("([^"]*)"|'([^']*)')/gi,
    (m, pre, q, dq, sq) => {
      const quote = dq !== undefined ? '"' : "'";
      const val = dq !== undefined ? dq : sq !== undefined ? sq : '';
      const attr = pre.trim().split(/\s+/)[0].toLowerCase();
      let nv;
      if (attr === 'srcset') {
        nv = val
          .split(',')
          .map((part) => {
            const bits = part.trim().split(/\s+/);
            if (!bits[0]) return part;
            bits[0] = rewriteValue(bits[0], cfg);
            return bits.join(' ');
          })
          .join(',');
      } else {
        nv = rewriteValue(val, cfg);
      }
      return pre + quote + nv + quote;
    }
  );

  // iframe src: navigational → always proxied (see rewriteIframeSrc)
  html = html.replace(
    /(<iframe\b[^>]*?\bsrc\s*=\s*)(["'])([^"']*)\2/gi,
    (m, pre, q, val) => pre + q + rewriteIframeSrc(val, cfg) + q
  );

  // <meta http-equiv="refresh" content="0;url=…">
  html = html.replace(
    /(<meta[^>]+http-equiv\s*=\s*["']?refresh["']?[^>]+content\s*=\s*["'])([^"']*url\s*=\s*)([^"']+)(["'][^>]*>)/gi,
    (m, a, b, u, c) => {
      const qm = /^\s*(['"])(.*?)\1\s*$/.exec(u);
      if (qm) return a + b + qm[1] + rewriteValue(qm[2].trim(), cfg) + qm[1] + c;
      return a + b + rewriteValue(u.trim(), cfg) + c;
    }
  );

  // NOTE: no <base> injection — a base tag would make every rewritten
  // /webview/… URL resolve against the upstream origin. The shim receives the
  // document's real URL via __MYROG_WV__.DOC and resolves JS-relative URLs
  // against that instead.
  const inject = shimTag(cfg);
  if (/<head[^>]*>/i.test(html)) html = html.replace(/<head[^>]*>/i, (m) => m + inject);
  else if (/<html[^>]*>/i.test(html)) html = html.replace(/<html[^>]*>/i, (m) => m + inject);
  else html = inject + html;
  return html;
}

function rewriteCss(css, cfg) {
  css = css.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (m, q, u) => {
    return 'url(' + q + rewriteValue(u.trim(), cfg) + q + ')';
  });
  css = css.replace(/(@import\s*)(['"])([^'"]+)\2/gi, (m, a, q, u) => {
    return a + q + rewriteValue(u.trim(), cfg) + q;
  });
  return css;
}

function rewritePlaylist(text, cfg) {
  return text
    .split('\n')
    .map((line) => {
      const t = line.trim();
      if (!t || t.charAt(0) === '#') return line;
      const ws = line.slice(0, line.length - line.trimStart().length);
      return ws + rewriteMediaUrl(t, cfg);
    })
    .join('\n');
}

/* ------------------------------------------------------------------ */
/* Proxy                                                               */
/* ------------------------------------------------------------------ */

function buildOutHeaders(up, opts) {
  const out = {};
  const copyList = [
    ['content-type', 'Content-Type'],
    ['content-range', 'Content-Range'],
    ['accept-ranges', 'Accept-Ranges'],
    ['content-disposition', 'Content-Disposition'],
    ['etag', 'ETag'],
    ['last-modified', 'Last-Modified'],
    ['cache-control', 'Cache-Control'],
    ['expires', 'Expires'],
    ['content-language', 'Content-Language']
  ];
  for (const [src, dst] of copyList) {
    const v = up.headers.get(src);
    if (v) out[dst] = v;
  }
  if (opts.contentTypeOverride) out['Content-Type'] = opts.contentTypeOverride;
  // NOTE: allowlist copy — set-cookie, CSP, X-Frame-Options, content-encoding
  // and transfer-encoding are never forwarded.
  const noBody = up.status === 204 || up.status === 304;
  if (!noBody) {
    if (opts.contentLength !== undefined) out['Content-Length'] = String(opts.contentLength);
    else if (opts.keepLength && up.headers.get('content-length')) {
      out['Content-Length'] = up.headers.get('content-length');
    }
  }
  out['X-Myrog-Proxy'] = '1';
  return out;
}

function effectiveBase(upUrl, htmlProbe) {
  // honour a page-declared <base href> when it is absolute
  if (htmlProbe) {
    const m = /<base[^>]+href\s*=\s*["']?([^"'\s>]+)/i.exec(htmlProbe);
    if (m) {
      try {
        const b = new URL(m[1], upUrl.href);
        if (/^https?:/i.test(b.protocol)) return b.href;
      } catch (_) { /* fall through */ }
    }
  }
  return upUrl.href;
}

async function proxyWebview(game, tileId, sub, req, res) {
  const target = String((game.source && game.source.target) || '').trim();
  let base;
  try {
    base = new URL(target);
  } catch (_) {
    throw httpError(400, 'Tile target is not a valid URL');
  }
  if (base.protocol !== 'http:' && base.protocol !== 'https:') {
    throw httpError(400, 'Only http(s) targets can be proxied');
  }

  const P = '/webview/' + tileId + '/';
  const isU = sub.indexOf('/__u/') === 0;

  /* --- resolve upstream URL --- */
  let upUrl;
  if (isU) {
    // the encoded blob may be followed by proxy-level params (?__mref=…) —
    // split those off BEFORE decoding, or they end up inside the URL
    const qi = sub.indexOf('?');
    const encPart = qi >= 0 ? sub.slice(5, qi) : sub.slice(5);
    let dec;
    try {
      dec = decodeURIComponent(encPart);
    } catch (_) {
      throw httpError(400, 'Bad __u encoding');
    }
    if (!/^https?:\/\//i.test(dec)) throw httpError(400, '__u needs an http(s) URL');
    upUrl = new URL(dec);
  } else {
    upUrl = new URL(target);
    upUrl.pathname = joinPaths(base.pathname, sub || '');
    const q = req.url.indexOf('?');
    upUrl.search = q >= 0 ? req.url.slice(q) : '';
  }

  /* --- Referer fidelity: stream hosts often reject requests whose Referer
         is not the page that embedded them. The shim/server may pass the
         originating page URL via ?__mref= (navigations) or the
         X-Myrog-Ref header (fetch/XHR). --- */
  let refFrom = '';
  try {
    const rq = new URL(req.url, 'http://launcher.local');
    const mref = rq.searchParams.get('__mref');
    if (mref && /^https?:\/\//i.test(mref) && mref.length <= 500) refFrom = mref;
    upUrl.searchParams.delete('__mref'); // never forward it upstream
  } catch (_) { /* ignore */ }
  const xref = req.headers['x-myrog-ref'];
  if (xref && /^https?:\/\//i.test(String(xref)) && String(xref).length <= 500) refFrom = String(xref);

  const altOrigin =
    (upUrl.protocol === 'https:' ? 'http:' : 'https:') + '//' + upUrl.host;
  const cfg = {
    mode: isU ? 'u' : 'path',
    P,
    O: upUrl.origin,
    HOST: upUrl.host,
    origins: Array.from(new Set([upUrl.origin, altOrigin])),
    baseHref: upUrl.href,
    secure: upUrl.protocol === 'https:',
    ALL: isU ? true : !!game.webProxyAll
  };

  /* --- method + body (POST logins / form submits / API calls) --- */
  const method = FORWARDED_METHODS.has(req.method) ? req.method : 'GET';
  let bodyBuf = null;
  if (method !== 'GET' && method !== 'HEAD') {
    bodyBuf = await readRawBody(req, MAX_BODY_BYTES);
  }

  /* --- cookie jar (per tile + origin) --- */
  const jk = jarKey(tileId, upUrl.origin);
  let jar = jars.get(jk);
  if (!jar) {
    jar = new Map();
    jars.set(jk, jar);
  }
  for (const [k, v] of parseCookies(req.headers['cookie'])) {
    if (!jar.has(k)) jar.set(k, v);
  }

  /* --- cache lookup (GET only, never for ranged requests).
         Keyed per tile: rewritten output embeds the tile's proxy prefix. --- */
  const cacheKey = tileId + '\u0000' + upUrl.href;
  const cacheable = method === 'GET' && !req.headers.range;
  if (cacheable) {
    const hit = cacheGet(cacheKey);
    if (hit) {
      const h = Object.assign({}, hit.headers, { 'X-Myrog-Cache': 'hit' });
      res.writeHead(hit.status, h);
      if (method === 'HEAD') return res.end();
      return res.end(hit.body);
    }
  }

  const headers = {
    'User-Agent': UA,
    'Accept':
      req.headers['accept'] ||
      'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
    'Accept-Language': req.headers['accept-language'] || 'en-US,en;q=0.9',
    // the embedding page when known (hosts hotlink-guard on Referer),
    // otherwise the origin's own root
    'Referer': refFrom || upUrl.origin + '/'
  };
  if (req.headers['range']) headers['Range'] = req.headers['range'];
  if (req.headers['if-none-match']) headers['If-None-Match'] = req.headers['if-none-match'];
  if (req.headers['if-modified-since']) headers['If-Modified-Since'] = req.headers['if-modified-since'];
  if (req.headers['content-type']) headers['Content-Type'] = req.headers['content-type'];
  const ck = cookieHeader(jar);
  if (ck) headers['Cookie'] = ck;

  /* --- fetch upstream (timeout covers header receipt only).
         Aborted early when the client (the iframe) goes away — e.g. the user
         reloads or closes the player — so dead requests don't pile up. --- */
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), UPSTREAM_TIMEOUT_MS);
  let nodeStream = null;
  res.on('close', () => {
    if (!res.writableFinished) {
      try { ctrl.abort(); } catch (_) { /* ignore */ }
      if (nodeStream) { try { nodeStream.destroy(); } catch (_) { /* ignore */ } }
    }
  });
  const t0 = Date.now();
  let up;
  try {
    up = await fetch(upUrl, {
      method,
      headers,
      body: bodyBuf && bodyBuf.length ? bodyBuf : undefined,
      redirect: 'follow',
      signal: ctrl.signal
    });
  } catch (err) {
    clearTimeout(timer);
    const detail = err && err.cause && err.cause.code ? ' (' + err.cause.code + ')' : '';
    noteEvent({ tile: tileId, method, url: safeUrl(upUrl.href), ms: Date.now() - t0, err: String((err && err.message) || err) + detail });
    throw httpError(502, 'Upstream fetch failed: ' + ((err && err.message) || err) + detail);
  }
  clearTimeout(timer);
  noteEvent({ tile: tileId, method, url: safeUrl(upUrl.href), status: up.status, ms: Date.now() - t0 });

  captureSetCookies(jar, up.headers);

  const ctFull = up.headers.get('content-type') || '';
  const ct = ctFull.split(';')[0].trim().toLowerCase();
  const isHtml = REWRITE_HTML.test(ct);
  const isCss = REWRITE_CSS.test(ct);
  const isPlaylist = REWRITE_PLAYLIST.test(ct);
  const isText = isHtml || isCss || isPlaylist || TEXT_CT.test(ct);
  const lenHeader = parseInt(up.headers.get('content-length') || '', 10);

  /* --- text: buffer + rewrite --- */
  if (isText && (!Number.isFinite(lenHeader) || lenHeader <= MAX_REWRITE_BYTES)) {
    let buf;
    try {
      buf = Buffer.from(await up.arrayBuffer());
    } catch (err) {
      throw httpError(502, 'Upstream body error: ' + ((err && err.message) || err));
    }
    if (buf.length > MAX_REWRITE_BYTES) {
      throw httpError(502, 'Resource too large to rewrite (' + buf.length + ' bytes)');
    }
    let text = buf.toString('utf8');
    if (isHtml) {
      if (isU) cfg.baseHref = effectiveBase(upUrl, text.slice(0, 4096));
      text = rewriteHtml(text, cfg);
    } else if (isCss) text = rewriteCss(text, cfg);
    else if (isPlaylist) text = rewritePlaylist(text, cfg);

    const outBody = Buffer.from(text, 'utf8');
    const outHeaders = buildOutHeaders(up, {
      contentLength: outBody.length,
      // always declare utf-8 when we rewrote the payload
      contentTypeOverride: ct ? ct + '; charset=utf-8' : undefined
    });

    // cache rewritten static assets (css/js/images/fonts), never HTML/playlists
    if (cacheable && up.status === 200 && !isHtml && !isPlaylist && CACHEABLE_CT.test(ct)) {
      const ttl = cacheTtl(up.headers);
      if (ttl > 0) {
        cacheSet(cacheKey, {
          status: up.status,
          headers: outHeaders,
          body: outBody,
          expires: Date.now() + ttl
        });
      }
    }

    res.writeHead(up.status, outHeaders);
    if (method === 'HEAD') return res.end();
    return res.end(outBody);
  }

  /* --- everything else: stream (media, big binaries, non-text) --- */
  const outHeaders = buildOutHeaders(up, {
    keepLength: !up.headers.get('content-encoding') && Number.isFinite(lenHeader)
  });
  res.writeHead(up.status, outHeaders);
  if (method === 'HEAD') return res.end();
  if (!up.body) return res.end();
  nodeStream = Readable.fromWeb(up.body);
  nodeStream.on('error', () => {
    try { res.destroy(); } catch (_) { /* ignore */ }
  });
  nodeStream.pipe(res);
}

module.exports = {
  proxyWebview,
  getDebug() {
    return {
      cache: { entries: assetCache.size, bytes: cacheBytes },
      jars: jars.size,
      recent: recentEvents.slice()
    };
  }
};