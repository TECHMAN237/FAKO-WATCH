/* Fako Watch – dashboard data layer (no build step). Load after auth.js.
   All reads go through the database RPCs (RLS + role checks server-side); actions through RPCs or Edge Functions.
   Low-bandwidth mode (RES-01): no map tiles, no Realtime socket; get_summary is polled every 60 s instead. */
(function () {
  'use strict';
  var cfg = window.FAKO_AUTH_CONFIG || {};
  var FN = (cfg.url || '') + '/functions/v1';
  var LB_KEY = 'fako.lowBandwidth';
  // Pinned map libraries. Every mirror serves the same bytes, so one SRI hash covers all of them; the next mirror is
  // tried when one is blocked, down or too slow.
  var DECK = { integrity: 'sha384-oJyBrWbHADg6XmcHj3WGQzUa7uBMe9iAcQAUngbIjH/RrtPGtAkvid7x/cRga7fk',
    urls: ['https://unpkg.com/deck.gl@9.4.2/dist.min.js', 'https://cdn.jsdelivr.net/npm/deck.gl@9.4.2/dist.min.js'] };
  var LEAFLET_JS = { integrity: 'sha384-cxOPjt7s7Iz04uaHJceBmS+qpjv2JkIHNVcuOrM+YHwZOmJGBXI00mdUXEq65HTH',
    urls: ['https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.js', 'https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.js', 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js'] };
  var LEAFLET_CSS = { integrity: 'sha384-sHL9NAb7lN7rfvG5lfHpm643Xkcjzp4jFvuavGOndn6pjVqS6ny56CAt3nsEVT4H',
    urls: ['https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.css', 'https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.css', 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css'] };

  function client() { return window.FakoAuth.client(); }

  async function rpc(name, args) {
    var res = await client().rpc(name, args || {});
    if (res.error) throw new Error(res.error.message || ('rpc ' + name + ' failed'));
    return res.data;
  }

  /** Calls an Edge Function with the signed-in user's token. Errors: { error: { code, message } }. */
  async function fn(name, body, method) {
    var s = (await client().auth.getSession()).data.session;
    // forceFunctionRegion (query, so no extra CORS header): run the function in the database's region.
    var region = cfg.functionsRegion ? '?forceFunctionRegion=' + encodeURIComponent(cfg.functionsRegion) : '';
    var res = await fetch(FN + '/' + name + region, {
      method: method || 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (s ? s.access_token : '') },
      body: method === 'GET' ? undefined : JSON.stringify(body || {})
    });
    var data = null;
    try { data = await res.json(); } catch (e) { /* empty body */ }
    if (!res.ok) throw new Error((data && data.error && data.error.message) || ('HTTP ' + res.status));
    return data;
  }

  // ── Low-bandwidth mode ──────────────────────────────────────────────────
  function autoLowBandwidth() {
    var c = navigator.connection || {};
    return !!(c.saveData || /(^|-)2g$/.test(c.effectiveType || ''));
  }
  function lowBandwidth() {
    try { var v = localStorage.getItem(LB_KEY); if (v === '1') return true; if (v === '0') return false; } catch (e) {}
    return autoLowBandwidth();
  }
  function setLowBandwidth(on) {
    try { localStorage.setItem(LB_KEY, on ? '1' : '0'); } catch (e) {}
    location.reload();
  }

  /**
   * Live updates. Normal mode: Supabase Realtime on the given tables (debounced callback).
   * Low-bandwidth mode: polls get_summary every 60 s and calls back when it changes.
   * Returns a function that stops the subscription.
   */
  function live(tables, onChange, debounceMs) {
    var timer = null;
    var fire = function (info) { clearTimeout(timer); timer = setTimeout(function () { onChange(info || {}); }, debounceMs || 800); };
    if (lowBandwidth()) {
      var last = '';
      var poll = async function () {
        try { var s = JSON.stringify(await rpc('get_summary')); if (last && s !== last) fire({ table: 'summary' }); last = s; } catch (e) {}
      };
      poll();
      var iv = setInterval(poll, 60000);
      return function () { clearInterval(iv); };
    }
    var ch = client().channel('fako-' + tables.join('-') + '-' + Math.random().toString(36).slice(2, 7));
    tables.forEach(function (t) {
      ch.on('postgres_changes', { event: '*', schema: 'public', table: t }, function (p) { fire({ table: t, event: p.eventType, row: p.new || p.old }); });
    });
    ch.subscribe(function (status) { connection.realtime = status; });
    return function () { client().removeChannel(ch); };
  }
  var connection = { realtime: 'off' };

  // ── Formatting (display time is Africa/Douala, UTC+1) ───────────────────
  var LEVELS = ['', 'Calm', 'Small activity', 'Noticeable', 'Strong', 'Dangerous'];
  var LEVEL_COLORS = ['', '#2F8A4C', '#8A7A0B', '#C9480E', '#B23F0A', '#8E1B12'];
  function douala(iso) { return iso ? new Date(Date.parse(iso) + 3600000) : null; }
  function pad(n) { return String(n).padStart(2, '0'); }
  function time(iso, withSeconds) {
    var d = douala(iso); if (!d) return '—';
    return pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes()) + (withSeconds ? ':' + pad(d.getUTCSeconds()) : '');
  }
  function dateTime(iso) {
    var d = douala(iso); if (!d) return '—';
    var m = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()];
    return d.getUTCDate() + ' ' + m + ' ' + pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes());
  }
  function ago(iso) {
    if (!iso) return '—';
    var s = Math.round((Date.now() - Date.parse(iso)) / 1000);
    if (s < 60) return s + ' s ago';
    if (s < 3600) return Math.round(s / 60) + ' min ago';
    if (s < 86400) return Math.round(s / 3600) + ' h ago';
    return Math.round(s / 86400) + ' d ago';
  }
  function levelName(n) { return LEVELS[n] || ''; }
  function levelColor(n) { return LEVEL_COLORS[n] || '#6B5A50'; }
  var ROMAN = ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII'];
  function mmi(n) { return n == null ? '—' : ROMAN[Math.max(1, Math.min(12, Math.round(n)))]; }

  // ── Reference data and config ───────────────────────────────────────────
  var zonesP = null, configP = null;
  function zones() {
    zonesP = zonesP || client().from('zones').select('id, name, lat, lon, radius_km, elevation_band').order('ussd_index')
      .then(function (r) { if (r.error) throw new Error(r.error.message); return r.data; });
    return zonesP;
  }
  function config() { configP = configP || fn('get-config', null, 'GET').catch(function () { return {}; }); return configP; }

  /** Adds a <script> or stylesheet <link>; rejects on error or after timeoutMs, so a hung CDN cannot block the page. */
  function loadTag(tag, url, integrity, timeoutMs) {
    return new Promise(function (resolve, reject) {
      var el = document.createElement(tag), done = false, timer = null;
      var finish = function (err) {
        if (done) return;
        done = true; clearTimeout(timer);
        if (err) { el.remove(); reject(err); } else resolve();
      };
      timer = setTimeout(function () { finish(new Error('timed out loading ' + url)); }, timeoutMs || 20000);
      if (integrity) { el.integrity = integrity; el.crossOrigin = 'anonymous'; }
      if (tag === 'link') { el.rel = 'stylesheet'; el.href = url; } else { el.src = url; el.async = true; }
      el.onload = function () { finish(); };
      el.onerror = function () { finish(new Error('could not load ' + url)); };
      document.head.appendChild(el);
    });
  }
  function loadScript(src, integrity, timeoutMs) { return loadTag('script', src, integrity, timeoutMs); }
  /** Tries each mirror in turn until one loads (or `ready()` says a slow earlier one arrived after all). */
  function loadFromMirrors(tag, lib, ready, timeoutMs) {
    return lib.urls.reduce(function (p, url) {
      return p.catch(function () { return ready && ready() ? undefined : loadTag(tag, url, lib.integrity, timeoutMs); });
    }, Promise.reject(new Error('no mirror')));
  }

  /** deck.gl (data layers drawn over Google Maps). */
  var deckP = null;
  function loadDeck() {
    deckP = deckP || (window.deck ? Promise.resolve() : loadFromMirrors('script', DECK, function () { return !!window.deck; }, 30000))
      .then(function () { if (!window.deck) throw new Error('deck.gl did not load'); return window.deck; });
    return deckP;
  }

  /** Leaflet (OpenStreetMap map: plain images and SVG, no WebGL). Kept private: the pages use `L` for FakoLive. */
  var leafletP = null, leafletLib = null;
  function takeLeaflet() {
    if (!leafletLib && window.L && window.L.map && window.L.noConflict) leafletLib = window.L.noConflict();
    return leafletLib;
  }
  function loadLeaflet() {
    leafletP = leafletP || Promise.all([
      loadFromMirrors('link', LEAFLET_CSS, null, 15000),
      takeLeaflet() ? Promise.resolve() : loadFromMirrors('script', LEAFLET_JS, takeLeaflet, 20000)
    ]).then(function () { if (!takeLeaflet()) throw new Error('Leaflet did not load'); return leafletLib; });
    leafletP.catch(function () { leafletP = null; }); // a later map can try again
    return leafletP;
  }

  // Google calls window.gm_authFailure when it refuses the key (API not activated, referrer not allowed, billing…).
  // <fako-map> listens for the event and stays on OpenStreetMap. The refusal is remembered for 10 minutes in this tab
  // (sessionStorage), so the next pages skip the Google check; a new tab checks again. localStorage keeps the time of
  // the last refusal for the Settings page, until Google accepts the key.
  var REFUSED_KEY = 'fako.mapsRefusedAt', REFUSED_TTL = 10 * 60000;
  var mapsFailed = (function () {
    try { var t = Number(sessionStorage.getItem(REFUSED_KEY)); return t > 0 && Date.now() - t < REFUSED_TTL; } catch (e) { return false; }
  })();
  window.gm_authFailure = function () {
    mapsFailed = true;
    try { sessionStorage.setItem(REFUSED_KEY, String(Date.now())); localStorage.setItem(REFUSED_KEY, String(Date.now())); } catch (e) { /* private mode */ }
    window.dispatchEvent(new Event('fako:maps-auth-failure'));
  };
  function mapsAccepted() { try { localStorage.removeItem(REFUSED_KEY); sessionStorage.removeItem(REFUSED_KEY); } catch (e) { /* private mode */ } }
  /** ISO time of the last refusal seen in this browser, or null. */
  function mapsRefusedAt() { try { var t = Number(localStorage.getItem(REFUSED_KEY)); return t > 0 ? new Date(t).toISOString() : null; } catch (e) { return null; } }

  /** Google Maps JavaScript API alone. Rejects in low-bandwidth mode, without a key, when Google refused it, or after 20 s. */
  var googleP = null;
  function loadGoogle() {
    if (lowBandwidth()) return Promise.reject(new Error('low-bandwidth mode'));
    if (mapsFailed) return Promise.reject(new Error('Google Maps refused the key'));
    googleP = googleP || config().then(function (c) {
      if (!c.googleMapsKey) throw new Error('no Google Maps key');
      if (window.google && window.google.maps && window.google.maps.Map) return window.google;
      return new Promise(function (resolve, reject) {
        var timer = setTimeout(function () { reject(new Error('Google Maps did not load in time')); }, 20000);
        window.__fakoMapsReady = function () { clearTimeout(timer); resolve(window.google); };
        loadScript('https://maps.googleapis.com/maps/api/js?key=' + encodeURIComponent(c.googleMapsKey) + '&v=weekly&loading=async&callback=__fakoMapsReady', null, 20000)
          .catch(function (e) { clearTimeout(timer); reject(e); });
      });
    });
    return googleP;
  }
  /** Google Maps + deck.gl (HeatmapLayer via GoogleMapsOverlay). */
  function loadMaps() {
    return loadGoogle().then(function (google) { return loadDeck().then(function (deck) { return { google: google, deck: deck }; }); });
  }

  /** Signed URL (10 min) for a private evidence file. */
  async function evidenceUrl(path) {
    var r = await client().storage.from('report-evidence').createSignedUrl(path, 600);
    if (r.error) throw new Error(r.error.message);
    return r.data.signedUrl;
  }

  function toast(message, kind) {
    var el = document.createElement('div');
    el.setAttribute('role', kind === 'error' ? 'alert' : 'status');
    el.textContent = message;
    el.style.cssText = 'position:fixed;right:16px;bottom:16px;z-index:9999;max-width:360px;padding:12px 16px;border-radius:12px;font:600 14px Inter,system-ui,sans-serif;box-shadow:0 6px 24px rgba(0,0,0,.18);' +
      (kind === 'error' ? 'background:#FDECEA;color:#A12A1B' : 'background:#2A1D17;color:#FFFFFF');
    document.body.appendChild(el);
    setTimeout(function () { el.remove(); }, 5000);
  }

  window.FakoApi = {
    rpc: rpc, fn: fn, live: live, connection: connection,
    lowBandwidth: lowBandwidth, setLowBandwidth: setLowBandwidth,
    time: time, dateTime: dateTime, ago: ago, levelName: levelName, levelColor: levelColor, mmi: mmi,
    zones: zones, config: config, loadGoogle: loadGoogle, loadMaps: loadMaps, loadDeck: loadDeck, loadLeaflet: loadLeaflet, mapsFailed: function () { return mapsFailed; },
    mapsAccepted: mapsAccepted, mapsRefusedAt: mapsRefusedAt,
    evidenceUrl: evidenceUrl, toast: toast
  };
})();
