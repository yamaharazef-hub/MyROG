'use strict';
/* ================================================================
   MyROG webview shim — keeps a proxied site inside the launcher.

   Injected into every HTML document served through
   /webview/<tileId>/… The server sets window.__MYROG_WV__ first:
     P       — proxy prefix, e.g. "/webview/abc123/"
     O       — context origin, e.g. "https://www.movy.sx"
     HOST    — context host[:port]
     ORIGINS — array of context origins (scheme variants)
     ALL     — route every fetch/XHR/media through the proxy
     U       — 1 when this document itself was fetched via /__u/
               (a nested, third-party document — own-origin URLs go
               through /__u/ and <base> injection makes relative
               URLs resolve against the upstream document)
   ================================================================ */
(function () {
  var cfg = window.__MYROG_WV__;
  if (!cfg || !cfg.P || !cfg.O) return;
  var P = cfg.P;
  var O = cfg.O;
  var ORIGINS = cfg.ORIGINS && cfg.ORIGINS.length ? cfg.ORIGINS : [cfg.O];
  var U = !!cfg.U;
  var ALL = !!cfg.ALL || U; // nested docs always route everything
  var DOC = cfg.DOC || null; // the document's real (upstream) URL

  /* Resolution base for relative URLs: the upstream document URL when the
     server told us (so 'api/x' means the upstream path, not the /webview/
     mirror path), otherwise the document base/location. */
  function resolveBase() {
    if (DOC) {
      try { new URL('.', DOC); return DOC; } catch (_) { /* fall through */ }
    }
    try { return document.baseURI || window.location.href; } catch (_) { return window.location.href; }
  }
  function abs(u) {
    try { return new URL(u, resolveBase()).href; } catch (_) { return null; }
  }
  function encRoute(a) { return P + '__u/' + encodeURIComponent(a); }
  function pathRoute(a) {
    for (var i = 0; i < ORIGINS.length; i++) {
      var o = ORIGINS[i];
      if (a === o) return P;
      if (a.indexOf(o + '/') === 0) return P + a.slice(o.length).replace(/^\/+/, '');
      if (a.indexOf(o + '?') === 0) return P + a.slice(o.length);
    }
    return null;
  }

  /* Resolve a URL into the proxy.
     kind 'embed' — navigational (iframes, links, window.open, forms):
                    cross-origin URLs are proxied too, because embed
                    players and target pages usually block/break when
                    loaded from the launcher origin directly.
     kind 'all'   — data (fetch/XHR/media/beacon): cross-origin only
                    when ALL is on.
     Returns null when the URL should stay untouched. */
  function toProxy(u, kind) {
    if (typeof u !== 'string' || !u) return null;
    var v = u.trim();
    if (!v) return null;
    if (v.indexOf(P) === 0) return v; // already proxied
    // cheap reject before URL parsing: only http(s), protocol-relative and
    // path-relative values can ever be ours
    var c0 = v.charAt(0);
    if (c0 !== '/' && c0 !== '.' && c0 !== 'h' && v.slice(0, 2) !== '//') return null;
    var a = abs(v);
    if (!a || !/^https?:/i.test(a)) return null; // skip data:, blob:, javascript:, mailto:…
    for (var i = 0; i < ORIGINS.length; i++) {
      var o = ORIGINS[i];
      if (a === o || a.indexOf(o + '/') === 0 || a.indexOf(o + '?') === 0) {
        return U ? encRoute(a) : (pathRoute(a) || encRoute(a));
      }
    }
    if (ALL || kind === 'embed') return encRoute(a);
    return null;
  }

  /* Navigational routes (/__u/) carry the embedding page's URL so the proxy
     can present the Referer the target host expects. */
  function withRef(r) {
    if (!r || !DOC || r.indexOf(P + '__u/') !== 0) return r;
    if (r.indexOf('__mref=') >= 0) return r;
    return r + (r.indexOf('?') >= 0 ? '&' : '?') + '__mref=' + encodeURIComponent(DOC);
  }

  /* ---- window.open: keep proxied pages inside the view ---- */
  var nativeOpen = window.open;
  window.open = function (u, name, feats) {
    if (typeof u === 'string' && u) {
      var r = withRef(toProxy(u, 'embed'));
      if (r) {
        try { window.location.assign(r); } catch (_) { /* ignore */ }
        return window;
      }
    }
    return nativeOpen.call(window, u, name, feats);
  };

  /* ---- location.assign / replace ---- */
  try {
    var loc = window.location;
    var nativeAssign = loc.assign.bind(loc);
    var nativeReplace = loc.replace.bind(loc);
    loc.assign = function (u) { return nativeAssign(withRef(toProxy(String(u), 'embed')) || String(u)); };
    loc.replace = function (u) { return nativeReplace(withRef(toProxy(String(u), 'embed')) || String(u)); };
  } catch (_) { /* ignore */ }

  /* ---- fetch (routed requests carry X-Myrog-Ref so the proxy can send the
         Referer the upstream host expects) ---- */
  var nativeFetch = window.fetch;
  if (nativeFetch) {
    window.fetch = function (input, init) {
      try {
        var orig = null;
        if (typeof input === 'string') orig = input;
        else if (input && typeof input === 'object' && input.url) orig = input.url;
        if (orig) {
          var a = abs(orig);
          var r = a ? toProxy(a, 'all') : null;
          if (r && r !== orig) {
            if (typeof input === 'string') {
              input = r;
              init = init || {};
              var hdrs = init.headers ? new Headers(init.headers) : new Headers();
              if (DOC) hdrs.set('X-Myrog-Ref', DOC);
              init.headers = hdrs;
            } else {
              input = new Request(r, input);
              if (DOC) { try { input.headers.set('X-Myrog-Ref', DOC); } catch (_) { /* ignore */ } }
            }
          }
        }
      } catch (_) { /* ignore */ }
      return nativeFetch.call(window, input, init);
    };
  }

  /* ---- XMLHttpRequest ---- */
  var nativeXhrOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url) {
    var args = Array.prototype.slice.call(arguments);
    this.__myrogRef = null;
    if (typeof url === 'string') {
      var a = abs(url);
      var r = a ? toProxy(a, 'all') : null;
      if (r) {
        args[1] = r;
        if (DOC) this.__myrogRef = DOC;
      }
    }
    return nativeXhrOpen.apply(this, args);
  };
  var nativeXhrSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function () {
    try {
      if (this.__myrogRef) this.setRequestHeader('X-Myrog-Ref', this.__myrogRef);
    } catch (_) { /* ignore */ }
    return nativeXhrSend.apply(this, arguments);
  };

  /* ---- sendBeacon (best effort) ---- */
  if (navigator.sendBeacon) {
    var nativeBeacon = navigator.sendBeacon.bind(navigator);
    navigator.sendBeacon = function (u, data) {
      return nativeBeacon(toProxy(String(u), 'all') || String(u), data);
    };
  }

  /* ---- forms: rewrite the action before default submission ---- */
  document.addEventListener('submit', function (e) {
    var f = e.target;
    if (!f || typeof f.getAttribute !== 'function') return;
    var action = f.getAttribute('action');
    if (action) {
      var r = withRef(toProxy(action, 'embed'));
      if (r && r !== action) f.setAttribute('action', r);
    }
  }, true);

  /* ---- clicks on links (static hrefs are rewritten server-side; this
         catches JS-generated ones and cross-origin embed navigations) ---- */
  document.addEventListener('click', function (e) {
    var t = e.target;
    var a = t && t.closest ? t.closest('a[href]') : null;
    if (!a) return;
    var raw = a.getAttribute('href') || '';
    if (!raw || raw.charAt(0) === '#') return;
    if (raw.indexOf(P) === 0) return; // already proxied by static rewriting
    var r = withRef(toProxy(a.href, 'embed'));
    if (!r || r === a.href) return;
    e.preventDefault();
    e.stopPropagation();
    try { window.location.assign(r); } catch (_) { /* ignore */ }
  }, true);

  /* ---- history API: never hand absolute upstream URLs to pushState
         (SecurityError); nested-doc pushes become same-origin /__u/ paths ---- */
  ['pushState', 'replaceState'].forEach(function (m) {
    var native = history[m].bind(history);
    history[m] = function (state, title, url) {
      if (typeof url === 'string' && url) {
        var r = toProxy(url, 'embed');
        if (r) url = r;
      }
      try {
        return native(state, title, url);
      } catch (_) {
        // last resort: same-origin /__u/ path never throws
        if (typeof url === 'string' && url) {
          var a = abs(url);
          if (a && /^https?:/i.test(a)) {
            try { return native(state, title, encRoute(a)); } catch (__) { /* ignore */ }
          }
        }
        return undefined;
      }
    };
  });

  /* ---- attribute funnel: setAttribute('src'|'href'|…) ---- */
  var ATTRS = { src: 1, href: 1, action: 1, poster: 1, 'data-src': 1, 'data-poster': 1, 'xlink:href': 1 };
  function routeAttrValue(el, name, val) {
    if (typeof val !== 'string' || !val) return null;
    if (name === 'srcset') {
      var changed = false;
      var nv = val
        .split(',')
        .map(function (part) {
          var bits = part.trim().split(/\s+/);
          if (!bits[0]) return part;
          var r = toProxy(bits[0], 'all');
          if (r && r !== bits[0]) { changed = true; bits[0] = r; }
          return bits.join(' ');
        })
        .join(',');
      return changed ? nv : null;
    }
    var kind = el && el.tagName === 'IFRAME' && name === 'src' ? 'embed' : 'all';
    return withRef(toProxy(val, kind));
  }
  var nativeSetAttribute = Element.prototype.setAttribute;
  Element.prototype.setAttribute = function (name, value) {
    try {
      var lname = String(name).toLowerCase();
      if (ATTRS[lname] || lname === 'srcset') {
        var nv = routeAttrValue(this, lname, value);
        if (nv && nv !== value) {
          return nativeSetAttribute.call(this, name, nv);
        }
      }
    } catch (_) { /* ignore */ }
    return nativeSetAttribute.call(this, name, value);
  };

  /* ---- property setters: el.src = … / el.href = … on media, scripts,
         links, images and iframes (setAttribute above covers the rest) ---- */
  function hookProp(proto, prop, kind) {
    try {
      var desc = Object.getOwnPropertyDescriptor(proto, prop);
      if (!desc || !desc.set || !desc.get) return;
      Object.defineProperty(proto, prop, {
        configurable: true,
        get: desc.get,
        set: function (v) {
          var r = null;
          try { r = withRef(toProxy(String(v), kind)); } catch (_) { r = null; }
          desc.set.call(this, r || String(v));
        }
      });
    } catch (_) { /* ignore */ }
  }
  if (window.HTMLIFrameElement) hookProp(window.HTMLIFrameElement.prototype, 'src', 'embed');
  if (window.HTMLMediaElement) {
    hookProp(window.HTMLMediaElement.prototype, 'src', 'all');
    hookProp(window.HTMLMediaElement.prototype, 'poster', 'all');
  }
  if (window.HTMLSourceElement) hookProp(window.HTMLSourceElement.prototype, 'src', 'all');
  if (window.HTMLScriptElement) hookProp(window.HTMLScriptElement.prototype, 'src', 'all');
  if (window.HTMLImageElement) hookProp(window.HTMLImageElement.prototype, 'src', 'all');
  if (window.HTMLLinkElement) hookProp(window.HTMLLinkElement.prototype, 'href', 'all');

  /* ---- MutationObserver: dynamically inserted nodes (innerHTML,
         appendChild, framework renders) get the same treatment ---- */
  function processElement(el) {
    if (!el || el.nodeType !== 1 || !el.getAttribute) return;
    var i, name, val, nv;
    var names = ['src', 'href', 'action', 'poster', 'data-src', 'data-poster', 'srcset', 'xlink:href'];
    for (i = 0; i < names.length; i++) {
      name = names[i];
      if (!el.hasAttribute || !el.hasAttribute(name)) continue;
      val = el.getAttribute(name);
      nv = routeAttrValue(el, name, val);
      if (nv && nv !== val) {
        try { nativeSetAttribute.call(el, name, nv); } catch (_) { /* ignore */ }
      }
    }
  }
  function processNode(node) {
    if (!node) return;
    if (node.nodeType === 1) {
      processElement(node);
      var els = node.querySelectorAll ? node.querySelectorAll('[src],[href],[action],[poster],[data-src],[data-poster],[srcset]') : [];
      for (var i = 0; i < els.length; i++) processElement(els[i]);
    } else if (node.nodeType === 11 && node.querySelectorAll) { // document fragment
      var els2 = node.querySelectorAll('[src],[href],[action],[poster],[data-src],[data-poster],[srcset]');
      for (var j = 0; j < els2.length; j++) processElement(els2[j]);
    }
  }
  try {
    if (window.MutationObserver && document.documentElement) {
      var observer = new MutationObserver(function (records) {
        for (var i = 0; i < records.length; i++) {
          var rec = records[i];
          if (rec.type === 'attributes') processElement(rec.target);
          else if (rec.addedNodes) {
            for (var j = 0; j < rec.addedNodes.length; j++) processNode(rec.addedNodes[j]);
          }
        }
      });
      var startObserve = function () {
        try {
          observer.observe(document.documentElement, {
            subtree: true, childList: true, attributes: true,
            attributeFilter: ['src', 'href', 'action', 'poster', 'data-src', 'data-poster', 'srcset', 'xlink:href']
          });
        } catch (_) { /* ignore */ }
      };
      if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', startObserve, { once: true });
        startObserve(); // best effort even before DOMContentLoaded
      } else {
        startObserve();
      }
    }
  } catch (_) { /* ignore */ }
})();