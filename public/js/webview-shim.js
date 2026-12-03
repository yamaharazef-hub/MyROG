'use strict';
/* ================================================================
   MyROG webview shim — keeps a proxied site inside the launcher.

   Injected into every HTML document served through
   /webview/<tileId>/. The server sets window.__MYROG_WV__ first:
     P    — proxy prefix, e.g. "/webview/abc123/"
     O    — upstream origin, e.g. "https://www.movy.sx"
     HOST — upstream host[:port]
     ALL  — route every fetch/XHR through the proxy (__u/)
   ================================================================ */
(function () {
  var cfg = window.__MYROG_WV__;
  if (!cfg || !cfg.P || !cfg.O) return;
  var P = cfg.P;
  var O = cfg.O;
  var HOST = cfg.HOST;
  var ALL = !!cfg.ALL;

  /* Resolve a URL into the proxy. Returns null when it is not ours. */
  function proxyOf(u) {
    if (typeof u !== 'string' || !u) return null;
    if (u.indexOf(P) === 0) return u;
    if (u === O || u.indexOf(O + '/') === 0) return P + u.slice(O.length).replace(/^\/+/, '');
    if (u.indexOf(O + '?') === 0) return P + u.slice(O.length);
    var pr = '//' + HOST;
    if (u === pr || u.indexOf(pr + '/') === 0) return P + u.slice(pr.length).replace(/^\/+/, '');
    if (u.indexOf(pr + '?') === 0) return P + u.slice(pr.length);
    if (u.charAt(0) === '/' && u.charAt(1) !== '/') return P + u.slice(1);
    return null;
  }

  function route(u) {
    var r = proxyOf(u);
    if (r !== null) return r;
    if (ALL && /^https?:\/\//i.test(u)) return P + '__u/' + encodeURIComponent(u);
    return null;
  }

  function abs(u) {
    try { return new URL(u, window.location.href).href; } catch (_) { return u; }
  }

  /* ---- window.open: keep proxied pages inside the view ---- */
  var nativeOpen = window.open;
  window.open = function (u, name, feats) {
    if (typeof u === 'string' && u) {
      var r = proxyOf(abs(u));
      if (r) {
        try { window.location.assign(r); } catch (_) { /* ignore */ }
        return window;
      }
    }
    return nativeOpen.call(window, u, name, feats);
  };

  /* ---- location.assign / location.replace ---- */
  try {
    var loc = window.location;
    var nativeAssign = loc.assign.bind(loc);
    var nativeReplace = loc.replace.bind(loc);
    loc.assign = function (u) { return nativeAssign(route(String(u)) || String(u)); };
    loc.replace = function (u) { return nativeReplace(route(String(u)) || String(u)); };
  } catch (_) { /* ignore */ }

  /* ---- fetch ---- */
  var nativeFetch = window.fetch;
  if (nativeFetch) {
    window.fetch = function (input, init) {
      try {
        if (typeof input === 'string') {
          var r = route(input);
          if (r) input = r;
        } else if (input && typeof input === 'object' && input.url) {
          var r2 = route(input.url);
          if (r2) input = new Request(r2, input);
        }
      } catch (_) { /* ignore */ }
      return nativeFetch.call(window, input, init);
    };
  }

  /* ---- XMLHttpRequest ---- */
  var nativeXhrOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url) {
    var args = Array.prototype.slice.call(arguments);
    if (typeof url === 'string') {
      var r = route(url);
      if (r) args[1] = r;
    }
    return nativeXhrOpen.apply(this, args);
  };

  /* ---- sendBeacon (best effort) ---- */
  if (navigator.sendBeacon) {
    var nativeBeacon = navigator.sendBeacon.bind(navigator);
    navigator.sendBeacon = function (u, data) {
      return nativeBeacon(route(String(u)) || String(u), data);
    };
  }

  /* ---- forms: rewrite the action before default submission ---- */
  document.addEventListener('submit', function (e) {
    var f = e.target;
    if (!f || typeof f.getAttribute !== 'function') return;
    var action = f.getAttribute('action');
    if (action) {
      var r = proxyOf(abs(action));
      if (r && r !== action) f.setAttribute('action', r);
    }
  }, true);

  /* ---- clicks on JS-generated links (static hrefs are rewritten server-side) ---- */
  document.addEventListener('click', function (e) {
    var t = e.target;
    var a = t && t.closest ? t.closest('a[href]') : null;
    if (!a) return;
    var raw = a.getAttribute('href') || '';
    if (!raw || raw.charAt(0) === '#') return;
    if (raw.indexOf(P) === 0) return; // already proxied by static rewriting
    var r = proxyOf(a.href);
    if (!r) return;
    e.preventDefault();
    try { window.location.assign(r); } catch (_) { /* ignore */ }
  }, true);

  /* ---- history API: never hand absolute upstream URLs to pushState (SecurityError) ---- */
  ['pushState', 'replaceState'].forEach(function (m) {
    var native = history[m].bind(history);
    history[m] = function (state, title, url) {
      if (typeof url === 'string' && url) {
        var r = proxyOf(abs(url));
        if (r) url = r;
      }
      return native(state, title, url);
    };
  });

  /* ---- iframe src assignments ---- */
  try {
    var desc = Object.getOwnPropertyDescriptor(window.HTMLIFrameElement.prototype, 'src');
    if (desc && desc.set && desc.get) {
      Object.defineProperty(window.HTMLIFrameElement.prototype, 'src', {
        configurable: true,
        get: desc.get,
        set: function (v) { desc.set.call(this, route(String(v)) || String(v)); }
      });
    }
  } catch (_) { /* ignore */ }
})();