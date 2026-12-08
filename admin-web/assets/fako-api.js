/* Fako Watch – dashboard data layer (no build step). Load after auth.js.
   All reads go through the database RPCs (RLS + role checks server-side); actions through RPCs or Edge Functions.
   Low-bandwidth mode (RES-01): no map tiles, no Realtime socket; get_summary is polled every 60 s instead. */
(function () {
  'use strict';
  var cfg = window.FAKO_AUTH_CONFIG || {};
  var FN = (cfg.url || '') + '/functions/v1';
  var LB_KEY = 'fako.lowBandwidth';
  var DECK = { src: 'https://unpkg.com/deck.gl@9.4.2/dist.min.js', integrity: 'sha384-oJyBrWbHADg6XmcHj3WGQzUa7uBMe9iAcQAUngbIjH/RrtPGtAkvid7x/cRga7fk' };

  function client() { return window.FakoAuth.client(); }

  async function rpc(name, args) {
    var res = await client().rpc(name, args || {});
    if (res.error) throw new Error(res.error.message || ('rpc ' + name + ' failed'));
    return res.data;
  }

  /** Calls an Edge Function with the signed-in user's token. Errors: { error: { code, message } }. */
  async function fn(name, body, method) {
    var s = (await client().auth.getSession()).data.session;
    var res = await fetch(FN + '/' + name, {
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

  function loadScript(src, integrity) {
    return new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = src; s.async = true;
      if (integrity) { s.integrity = integrity; s.crossOrigin = 'anonymous'; }
      s.onload = resolve; s.onerror = function () { reject(new Error('could not load ' + src)); };
      document.head.appendChild(s);
    });
  }

  /** deck.gl alone (used by the OpenStreetMap fallback map). */
  var deckP = null;
  function loadDeck() {
    deckP = deckP || (window.deck ? Promise.resolve() : loadScript(DECK.src, DECK.integrity)).then(function () { return window.deck; });
    return deckP;
  }

  // Google calls window.gm_authFailure when it refuses the key (API not activated, referrer not allowed, billing…).
  // The map then shows Google's grey error box: <fako-map> listens for this event and switches to OpenStreetMap.
  var mapsFailed = false;
  window.gm_authFailure = function () {
    mapsFailed = true;
    window.dispatchEvent(new Event('fako:maps-auth-failure'));
  };

  /** Google Maps JavaScript API + deck.gl (HeatmapLayer via GoogleMapsOverlay). Rejects in low-bandwidth mode or without a key. */
  var mapsP = null;
  function loadMaps() {
    if (lowBandwidth()) return Promise.reject(new Error('low-bandwidth mode'));
    if (mapsFailed) return Promise.reject(new Error('Google Maps refused the key'));
    mapsP = mapsP || config().then(function (c) {
      if (!c.googleMapsKey) throw new Error('no Google Maps key');
      return Promise.all([
        window.google && window.google.maps ? Promise.resolve() : new Promise(function (resolve, reject) {
          window.__fakoMapsReady = resolve;
          loadScript('https://maps.googleapis.com/maps/api/js?key=' + encodeURIComponent(c.googleMapsKey) + '&v=weekly&loading=async&callback=__fakoMapsReady').catch(reject);
        }),
        loadDeck()
      ]).then(function () { return { google: window.google, deck: window.deck }; });
    });
    return mapsP;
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
    zones: zones, config: config, loadMaps: loadMaps, loadDeck: loadDeck, mapsFailed: function () { return mapsFailed; },
    evidenceUrl: evidenceUrl, toast: toast
  };
})();
