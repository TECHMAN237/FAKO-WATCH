/* Fako Watch – live-view helpers for Monitor, Inbox and Sensors (load after fako-api.js).
   Provenance badges, SIM tags, map projection, "fresh row" tracking and the Wokwi device status.
   Every value shown comes from the database; this file only formats it. */
(function () {
  'use strict';

  // ── Provenance (never present simulated or virtual data as real) ──────────
  var PROV = {
    station: { label: 'Live station', sim: false, bg: '#2A1D17', fg: '#FFFFFF' },
    device: { label: 'Live device', sim: false, bg: '#2A1D17', fg: '#FFFFFF' },
    observer_form: { label: 'Observer form', sim: false, bg: '#2A1D17', fg: '#FFFFFF' },
    csv_upload: { label: 'CSV upload', sim: false, bg: '#4A3D36', fg: '#FFFFFF' },
    replay: { label: 'Real XB · replay', sim: false, bg: '#E8EEF6', fg: '#1F3F66' },
    real_xb_2005_2007: { label: 'Real XB', sim: true, bg: '#E8EEF6', fg: '#1F3F66' },
    synthetic_physics_based: { label: 'Synthetic', sim: true, bg: '#EFE7F7', fg: '#4B2A73' },
    wokwi: { label: 'Wokwi', sim: true, bg: '#DDF0EE', fg: '#0E5A53' },
    virtual: { label: 'Virtual', sim: true, bg: '#FFF1D6', fg: '#7A4A00' },
    simulated_report: { label: 'Simulated report', sim: true, bg: '#FDE7DA', fg: '#9E3808' },
    simulator: { label: 'Simulator', sim: true, bg: '#EEE9E4', fg: '#4F453F' },
    mixed: { label: 'Mixed sources', sim: false, bg: '#EEE9E4', fg: '#4F453F' }
  };
  var CHIP = 'display: inline-flex; align-items: center; padding: 3px 8px; border-radius: 999px; font-size: 11px; font-weight: 700; white-space: nowrap; ';
  function prov(p) {
    var d = PROV[p] || { label: p || 'unknown', sim: false, bg: '#EEE9E4', fg: '#4F453F' };
    return { label: d.label, sim: d.sim, style: CHIP + 'background: ' + d.bg + '; color: ' + d.fg };
  }
  var SIM_TAG_STYLE = CHIP + 'background: #2A1D17; color: #F7935B; letter-spacing: 0.04em';
  var EXERCISE_TAG_STYLE = CHIP + 'background: #7A4A00; color: #FFFFFF; letter-spacing: 0.04em';

  var STATUS = {
    linked: 'background: #E7F4EA; color: #1E6B34', confirmed: 'background: #E7F4EA; color: #1E6B34',
    review: 'background: #FFF1D6; color: #7A4A00', unverified: 'background: #FFF1D6; color: #7A4A00', pending: 'background: #F4ECE5; color: #4A3D36',
    duplicate: 'background: #EEE9E4; color: #4F453F', noise: 'background: #EEE9E4; color: #4F453F',
    rejected: 'background: #FBE4E1; color: #A3271B'
  };
  function statusStyle(s) { return CHIP + (STATUS[s] || STATUS.pending); }
  function cap(s) { return s ? s.charAt(0).toUpperCase() + s.slice(1).replace(/_/g, ' ') : ''; }

  // ── Map projection (schematic SVG, 600 × 440, no tiles) ──────────────────
  var BOX = { minLat: 3.95, maxLat: 4.40, minLon: 9.00, maxLon: 9.45, w: 600, h: 440 };
  function project(lat, lon) {
    return { x: (lon - BOX.minLon) / (BOX.maxLon - BOX.minLon) * BOX.w, y: (BOX.maxLat - lat) / (BOX.maxLat - BOX.minLat) * BOX.h };
  }
  function unproject(x, y) {
    return { lat: BOX.maxLat - y / BOX.h * (BOX.maxLat - BOX.minLat), lon: BOX.minLon + x / BOX.w * (BOX.maxLon - BOX.minLon) };
  }
  var PX_PER_KM = BOX.h / ((BOX.maxLat - BOX.minLat) * 111.2);

  // ── Fresh rows: ids seen for the first time are highlighted for a few seconds ──
  function freshTracker(ms) {
    var known = null, fresh = {};
    return {
      update: function (ids) {
        var now = Date.now(), out = [];
        if (known) ids.forEach(function (id) { if (!known[id]) fresh[id] = now; });
        known = {}; ids.forEach(function (id) { known[id] = true; });
        Object.keys(fresh).forEach(function (id) { if (now - fresh[id] > (ms || 6000)) delete fresh[id]; else out.push(id); });
        return out;
      },
      isFresh: function (id) { return !!fresh[id] && Date.now() - fresh[id] <= (ms || 6000); }
    };
  }

  // ── Role of the signed-in user (app_metadata.role) ───────────────────────
  var roleP = null;
  function role() {
    roleP = roleP || FakoAuth.client().auth.getSession().then(function (r) {
      var u = r.data && r.data.session ? r.data.session.user : null;
      return (u && u.app_metadata && u.app_metadata.role) || '';
    });
    return roleP;
  }

  // ── Wokwi seismoscope status (heartbeats every 15 s) ─────────────────────
  var WOKWI = 'FKO-SC01';
  function deviceStatus(s) {
    if (!s) return { online: false, label: 'Unknown', style: CHIP + 'background: #EEE9E4; color: #4F453F' };
    var age = s.last_seen ? (Date.now() - Date.parse(s.last_seen)) / 1000 : Infinity;
    var online = age < 45;
    var fw = s.firmware === 'wokwi' ? 'Wokwi' : s.firmware || '';
    return {
      online: online, ageS: age,
      label: online ? 'Online' + (fw ? ' · ' + fw : '') : (s.last_seen ? 'Offline · last seen ' + FakoApi.ago(s.last_seen) : 'Offline'),
      style: CHIP + (online ? 'background: #E7F4EA; color: #1E6B34' : 'background: #EEE9E4; color: #4F453F')
    };
  }

  // ── Tiny event bus between components (map click → simulation panel) ────
  var handlers = {};
  function on(name, fn) { (handlers[name] = handlers[name] || []).push(fn); }
  function emit(name, data) { (handlers[name] || []).forEach(function (fn) { try { fn(data); } catch (e) { console.error(e); } }); }

  // ── Shared CSS: highlights, pulses, spinner (disabled in low-bandwidth mode) ──
  function injectCss() {
    if (document.getElementById('fako-live-css')) return;
    var css = document.createElement('style');
    css.id = 'fako-live-css';
    css.textContent = [
      '@keyframes fakoSlideIn{from{opacity:0;transform:translateY(-10px)}to{opacity:1;transform:none}}',
      '@keyframes fakoFlash{0%{background:#FFE3CF;border-color:#F26A1B}100%{background:#FFFCF9;border-color:#F1E7DE}}',
      '@keyframes fakoPulseDot{0%{box-shadow:0 0 0 0 rgba(229,54,27,.55)}70%{box-shadow:0 0 0 8px rgba(229,54,27,0)}100%{box-shadow:0 0 0 0 rgba(229,54,27,0)}}',
      '@keyframes fakoRing{0%{r:6px;opacity:.9}100%{r:26px;opacity:0}}',
      '@keyframes fakoSpin{to{transform:rotate(360deg)}}',
      '@keyframes fakoGrow{from{opacity:0}to{opacity:1}}',
      '.fako-fresh{animation:fakoSlideIn .45s ease-out,fakoFlash 2.6s ease-out}',
      '.fako-live-dot{display:inline-block;width:8px;height:8px;border-radius:50%;background:#E5361B;animation:fakoPulseDot 1.6s infinite}',
      '.fako-ring{fill:none;stroke:#F26A1B;stroke-width:3;animation:fakoRing 1.4s ease-out 2}',
      '.fako-spin{display:inline-block;width:12px;height:12px;border:2px solid #F2C9AE;border-top-color:#C9480E;border-radius:50%;animation:fakoSpin .8s linear infinite}',
      '.fako-grow{animation:fakoGrow .6s ease-out}',
      '.fako-zone{transition:r .9s ease,cx .9s ease,cy .9s ease}',
      '.fako-bar{transition:width .9s ease}',
      '.fako-gauge{transition:stroke-dasharray .9s ease}',
      // OpenStreetMap map (Leaflet): sensor pins, labels, event label, pulse rings, pick cursor.
      '.fako-pin{background:none;border:0}',
      '.leaflet-container.fako-pick,.leaflet-container.fako-pick .leaflet-grab{cursor:crosshair}',
      '.leaflet-tooltip.fako-tip{padding:1px 5px;border:0;border-radius:4px;background:rgba(255,255,255,.85);box-shadow:none;color:#2A1D17;font:600 11px Inter,system-ui,sans-serif}',
      '.leaflet-tooltip.fako-evtip{padding:6px 9px;border:0;border-radius:8px;background:rgba(42,29,23,.92);box-shadow:0 2px 8px rgba(0,0,0,.25);color:#FFFFFF;font:700 12px Inter,system-ui,sans-serif;text-align:left}',
      '.leaflet-tooltip.fako-tip:before,.leaflet-tooltip.fako-evtip:before{display:none}',
      '.fako-evtip span{font-weight:500;font-size:11px;color:#F7C4A3}',
      '@keyframes fakoPing{0%{transform:scale(1);opacity:.95}100%{transform:scale(4.5);opacity:0}}',
      '.fako-ping{position:absolute;left:-7px;top:-7px;width:14px;height:14px;box-sizing:border-box;border:3px solid #F26A1B;border-radius:50%;opacity:0;animation:fakoPing 1.3s ease-out 2}',
      '.fako-low *{animation:none!important;transition:none!important}'
    ].join('\n');
    document.head.appendChild(css);
  }
  injectCss();

  // ── <fako-map data='{json}'> ─────────────────────────────────────────────
  // data: { sensors:[{code,type,lat,lon,status,provenance,firmware}], zones:[{id,name,lat,lon}], reports:[{id,lat,lon,weight,flagged}],
  //         event:{code,lat,lon,radiusKm,level,confidence,status,simulated}|null, planned:{lat,lon,label}|null,
  //         pulses:{code: token}, clickable: bool, low: bool }
  // What it shows:
  //   1. OpenStreetMap tiles drawn by Leaflet (plain images + SVG, no WebGL, no key) as soon as Leaflet loads. A second
  //      tile server takes over if the first one keeps failing;
  //   2. Google Maps + deck.gl layers in its place, once Google has accepted the browser key. Google is tried on a hidden
  //      map first, so a refused key (ApiNotActivatedMapError…) never shows Google's grey error box, and the 2 MB
  //      deck.gl bundle is only downloaded when Google works. A refusal is remembered for 10 minutes in the tab;
  //   3. the schematic SVG (updated in place so changes animate) while loading, in low-bandwidth mode, or when no map
  //      library or tile server can be reached.
  // One real map per page, built once. The runtime patches the DOM by position, so a banner appearing above the map
  // replaces the <fako-map> element; building a new map each time leaked WebGL contexts (Chrome drops the oldest after
  // ~16 and the map goes blank) and reloaded Google on every re-render. The map "engine" below is moved into
  // whichever <fako-map> is on the page.
  var SVGNS = 'http://www.w3.org/2000/svg';
  function svg(tag, attrs, parent) {
    var el = document.createElementNS(SVGNS, tag);
    Object.keys(attrs || {}).forEach(function (k) { el.setAttribute(k, attrs[k]); });
    if (parent) parent.appendChild(el);
    return el;
  }
  function setAttrs(el, attrs) { Object.keys(attrs).forEach(function (k) { if (el.getAttribute(k) !== String(attrs[k])) el.setAttribute(k, attrs[k]); }); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; });
  }
  function sensorHex(se) {
    if (se.provenance === 'real_xb_2005_2007') return '#5B7DB1';
    if (se.status !== 'online') return '#9C918A';
    return se.type === 'station' ? '#2F8A4C' : '#14857A';
  }
  function rgb(hex) { return [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)]; }
  function sensorLabel(se) {
    var off = se.status !== 'online';
    return se.code.replace('FKO-', '') + (se.firmware === 'wokwi' && !off ? ' · Wokwi' : '') + (off && se.provenance !== 'real_xb_2005_2007' ? ' · ' + se.status : '');
  }
  /** New pulse rings (a sensor whose pulse token changed); keeps en.rings to the ones still animating. */
  function trackPulses(en, d, now) {
    var fresh = [];
    (d.sensors || []).forEach(function (se) {
      var tok = d.pulses && d.pulses[se.code];
      if (tok && en.tokens[se.code] !== tok && !d.low) fresh.push({ lat: se.lat, lon: se.lon, t0: now });
      en.tokens[se.code] = tok;
    });
    en.rings = en.rings.filter(function (r) { return now - r.t0 < 2600; }).concat(fresh);
    return fresh;
  }

  var CENTER = [4.17, 9.20];
  // Map size: the 600:440 ratio by default. A page can set the CSS variable --fako-map-h instead (the Monitor ties it
  // to the window height so most of the map shows without scrolling). isolation keeps the map's own layers
  // (z-index up to 1000) under the badge.
  var HOST_CSS = 'position:relative;isolation:isolate;width:100%;height:var(--fako-map-h, auto);aspect-ratio:600/440;min-height:300px;border-radius:inherit;overflow:hidden';
  // Hidden with opacity (not visibility/display), so Google still lays out and loads its tiles while it checks the key.
  var HIDDEN_CSS = 'position:absolute;inset:0;opacity:0;pointer-events:none;overflow:hidden';
  // engine: the map on screen. probe: Google, hidden, while it checks the key.
  var mapCtl = { el: null, engine: null, probe: null, busy: false, failed: '', failedAt: 0 };
  function mapOwner() { var el = mapCtl.el; return el && el.isConnected ? el : null; }
  function mapHost() { var host = document.createElement('div'); host.style.cssText = HOST_CSS; return host; }
  function mountEngine() {
    var el = mapOwner(), en = mapCtl.engine;
    if (!el) return;
    // light DOM, shown through the shadow <slot>
    if (mapCtl.probe && mapCtl.probe.host.parentNode !== el) el.appendChild(mapCtl.probe.host);
    if (!en) return;
    if (en.host.parentNode !== el) el.insertBefore(en.host, el.firstChild);
    el.svg.style.display = 'none';
    el.setBadge(en.badge);
    en.resize();
    en.draw(el.data || {});
  }
  function setEngine(en) {
    if (mapCtl.engine && mapCtl.engine !== en) mapCtl.engine.destroy();
    mapCtl.engine = en; mapCtl.failed = '';
    mountEngine();
  }
  function mapFailed(reason) {
    if (mapCtl.engine) { mapCtl.engine.destroy(); mapCtl.engine = null; }
    mapCtl.failed = reason; mapCtl.failedAt = Date.now();
    var el = mapOwner(); if (el) el.showSchematic(reason);
  }
  function fallbackReason(e) {
    var m = String((e && e.message) || e);
    if (/no Google Maps key/i.test(m)) return 'no Google Maps key';
    if (/refused/i.test(m)) return 'Google Maps refused the key';
    if (/low-bandwidth/i.test(m)) return 'low-bandwidth mode';
    return 'Google Maps did not load';
  }
  function libFailed(e) { console.warn('[fako-map]', (e && e.message) || e); mapFailed('map library did not load'); }
  function settle(p) { return p.then(function (v) { return v; }, function () { return null; }); }
  /** OpenStreetMap at once, then Google in its place if it accepts the key. Runs once per page (the engine is then reused). */
  function startMap() {
    if (mapCtl.engine || mapCtl.busy) return;
    mapCtl.busy = true;
    var tilesP = tilesEngine('checking Google Maps…').then(function (en) {
      if (mapCtl.engine) { en.destroy(); return null; } // Google was ready first
      setEngine(en);
      return en;
    });
    var googleP = FakoApi.loadGoogle().then(probeGoogle);
    googleP.then(setEngine, function (e) {
      var reason = fallbackReason(e);
      settle(tilesP).then(function (en) { if (en && mapCtl.engine === en) en.setReason(reason); });
    });
    Promise.all([settle(tilesP), settle(googleP)]).then(function () {
      mapCtl.busy = false;
      if (!mapCtl.engine) tilesP.catch(libFailed);
      else if (mapCtl.engine.mode === 'google' && FakoApi.mapsFailed()) switchToTiles('Google Maps refused the key');
    });
  }
  /** From Google back to OpenStreetMap (key refused after the switch, or no WebGL for the data layers). */
  function switchToTiles(reason) {
    if (mapCtl.busy || !mapCtl.engine || mapCtl.engine.mode !== 'google') return;
    mapCtl.busy = true;
    tilesEngine(reason).then(setEngine).catch(libFailed).then(function () { mapCtl.busy = false; });
  }
  // Google can still refuse the key after the switch (gm_authFailure, see fako-api.js): replace its grey error box.
  window.addEventListener('fako:maps-auth-failure', function () { switchToTiles('Google Maps refused the key'); });

  /** deck.gl layers drawn over Google Maps. */
  function deckLayers(D, d, rings, now) {
    var reports = (d.reports || []).filter(function (r) { return r.lat != null; });
    var ev = d.event && d.event.lat != null ? d.event : null;
    return [
      new D.HeatmapLayer({ id: 'heat', data: reports.filter(function (r) { return !r.flagged; }), getPosition: function (r) { return [r.lon, r.lat]; },
        getWeight: function (r) { return Math.max(0.1, r.weight || 0.3); }, radiusPixels: 55, intensity: 1.2, threshold: 0.04,
        colorRange: [[247, 178, 103, 60], [247, 147, 91, 120], [242, 106, 27, 170], [229, 54, 27, 210], [178, 40, 20, 230], [142, 27, 18, 240]] }),
      new D.ScatterplotLayer({ id: 'flagged', data: reports.filter(function (r) { return r.flagged; }), getPosition: function (r) { return [r.lon, r.lat]; },
        radiusUnits: 'pixels', getRadius: 5, getFillColor: [156, 145, 138, 160] }),
      new D.ScatterplotLayer({ id: 'zone', data: ev ? [ev] : [], getPosition: function (e) { return [e.lon, e.lat]; },
        radiusUnits: 'meters', getRadius: function (e) { return Math.max(500, (e.radiusKm || 1) * 1000); }, filled: true, stroked: true,
        getFillColor: [242, 106, 27, 45], getLineColor: [201, 72, 14, 230], lineWidthUnits: 'pixels', getLineWidth: 2,
        transitions: { getRadius: { duration: 900 }, getPosition: { duration: 900 } } }),
      new D.ScatterplotLayer({ id: 'epi', data: ev ? [ev] : [], getPosition: function (e) { return [e.lon, e.lat]; },
        radiusUnits: 'pixels', getRadius: 7, getFillColor: [201, 72, 14], stroked: true, getLineColor: [255, 255, 255], lineWidthUnits: 'pixels', getLineWidth: 3,
        transitions: { getPosition: { duration: 900 } } }),
      new D.ScatterplotLayer({ id: 'rings', data: rings, getPosition: function (r) { return [r.lon, r.lat]; }, radiusUnits: 'pixels', filled: false, stroked: true,
        getRadius: function (r) { return 6 + (now - r.t0) / 1300 % 1 * 24; }, getLineColor: function (r) { return [242, 106, 27, Math.max(0, 230 - ((now - r.t0) % 1300) / 1300 * 230)]; },
        lineWidthUnits: 'pixels', getLineWidth: 3, updateTriggers: { getRadius: now, getLineColor: now } }),
      new D.ScatterplotLayer({ id: 'sensors', data: d.sensors || [], getPosition: function (se) { return [se.lon, se.lat]; }, radiusUnits: 'pixels',
        getRadius: function (se) { return se.type === 'station' ? 9 : 7; }, getFillColor: function (se) { return rgb(sensorHex(se)); }, stroked: true, getLineColor: [255, 255, 255], lineWidthUnits: 'pixels', getLineWidth: 2,
        updateTriggers: { getFillColor: (d.sensors || []).map(function (se) { return se.code + se.status; }).join() } }),
      new D.TextLayer({ id: 'labels', data: d.sensors || [], getPosition: function (se) { return [se.lon, se.lat]; },
        getText: function (se) { return (se.type === 'station' ? '▲ ' : '● ') + se.code.replace('FKO-', '') + (se.firmware === 'wokwi' && se.status === 'online' ? ' · Wokwi' : ''); },
        characterSet: 'auto', getSize: 11, getColor: [42, 29, 23], getPixelOffset: [12, 12], getTextAnchor: 'start', fontFamily: 'Inter, system-ui, sans-serif', fontWeight: 600,
        background: true, getBackgroundColor: [255, 255, 255, 200], backgroundPadding: [3, 1] }),
      new D.TextLayer({ id: 'evlabel', data: ev ? [ev] : [], getPosition: function (e) { return [e.lon, e.lat]; },
        getText: function (e) { return (e.simulated ? 'SIM · ' : '') + e.code + ' · Level ' + e.level + '\n' + e.confidence + '% · ' + e.status + ' · ±' + (Math.round((e.radiusKm || 0) * 10) / 10) + ' km'; },
        characterSet: 'auto', getSize: 12, getColor: [255, 255, 255], getPixelOffset: [0, -38], fontFamily: 'Inter, system-ui, sans-serif', fontWeight: 700,
        background: true, getBackgroundColor: [42, 29, 23, 235], backgroundPadding: [8, 5] }),
      new D.ScatterplotLayer({ id: 'planned', data: d.planned ? [d.planned] : [], getPosition: function (p) { return [p.lon, p.lat]; }, radiusUnits: 'pixels',
        getRadius: 10, filled: false, stroked: true, getLineColor: [42, 29, 23], lineWidthUnits: 'pixels', getLineWidth: 2.5 }),
      new D.TextLayer({ id: 'plannedlabel', data: d.planned ? [d.planned] : [], getPosition: function (p) { return [p.lon, p.lat]; }, getText: function () { return '✛ Planned epicentre'; },
        characterSet: 'auto', getSize: 11, getColor: [42, 29, 23], getPixelOffset: [14, -12], getTextAnchor: 'start', fontWeight: 700, background: true, getBackgroundColor: [255, 255, 255, 220] })
    ];
  }

  /** Google Maps, hidden until probeGoogle() has seen Google accept the key; deck.gl layers attached after that. */
  function googleEngine(google) {
    var host = document.createElement('div');
    host.style.cssText = HIDDEN_CSS;
    var gmap = new google.maps.Map(host, {
      center: { lat: CENTER[0], lng: CENTER[1] }, zoom: 10.5, mapTypeId: 'terrain', streetViewControl: false, fullscreenControl: true,
      mapTypeControl: true, clickableIcons: false, gestureHandling: 'cooperative'
    });
    var en = { mode: 'google', host: host, gmap: gmap, badge: 'Google Maps · deck.gl', data: {}, rings: [], tokens: {}, raf: null };
    var overlay = null, D = null;
    en.attachDeck = function (deck) {
      D = deck;
      overlay = new deck.GoogleMapsOverlay({
        layers: [],
        // No WebGL (GPU blocked, remote desktop…): the data layers cannot draw over Google, so use the OpenStreetMap map, which needs none.
        onError: function (err) {
          var m = String((err && err.message) || err);
          console.warn('[fako-map] deck.gl:', m);
          if (/webgl|context|device/i.test(m)) setTimeout(function () { if (mapCtl.engine === en) switchToTiles('WebGL unavailable'); }, 0);
        }
      });
      overlay.setMap(gmap);
    };
    gmap.addListener('click', function (e) {
      var el = mapOwner();
      if (mapCtl.engine === en && el && el.data && el.data.clickable) emit('pickEpicenter', { lat: e.latLng.lat(), lon: e.latLng.lng() });
    });
    en.draw = function (d) {
      var now = Date.now();
      en.data = d;
      trackPulses(en, d, now);
      gmap.setOptions({ draggableCursor: d.clickable ? 'crosshair' : null });
      if (!overlay) return;
      overlay.setProps({ layers: deckLayers(D, d, en.rings, now) });
      // Keep the pulse rings moving while any is alive.
      if (en.rings.length && !en.raf) en.raf = requestAnimationFrame(function () { en.raf = null; if (mapCtl.engine === en) en.draw(en.data); });
    };
    en.resize = function () { /* Google follows the size of its container */ };
    en.destroy = function () {
      if (en.raf) cancelAnimationFrame(en.raf);
      if (overlay) { try { overlay.setMap(null); overlay.finalize(); } catch (e) { /* already gone */ } }
      try { google.maps.event.clearInstanceListeners(gmap); } catch (e) { /* already gone */ }
      host.remove();
    };
    return en;
  }

  /**
   * Resolves with a visible Google engine once Google has accepted the key, else rejects (refused, slow, no deck.gl).
   * Google gives no "key accepted" callback. With a refused key it shows only a preview image and calls gm_authFailure
   * several seconds later; with an accepted key it requests real map tiles (/maps/vt). So: real tiles = accepted.
   * If Google ever renames that URL, a key also counts as accepted 10 s after the first tiles with no refusal; a later
   * refusal still switches back to OpenStreetMap (see switchToTiles).
   */
  var GOOGLE_TILE = /\/maps\/vt\b|\/vt\?pb=/;
  function probeGoogle(google) {
    if (FakoApi.mapsFailed()) return Promise.reject(new Error('Google Maps refused the key'));
    var en = googleEngine(google);
    mapCtl.probe = en;
    mountEngine();
    var drop = function (e) { if (mapCtl.probe === en) mapCtl.probe = null; en.destroy(); throw e; };
    return new Promise(function (resolve, reject) {
      var t0 = Date.now(), timers = [], done = false, po = null;
      var finish = function (err) {
        if (done) return;
        done = true;
        timers.forEach(clearTimeout);
        if (po) po.disconnect();
        window.removeEventListener('fako:maps-auth-failure', refused);
        if (err) reject(err); else resolve();
      };
      var refused = function () { finish(new Error('Google Maps refused the key')); };
      window.addEventListener('fako:maps-auth-failure', refused);
      if (window.PerformanceObserver) {
        try {
          po = new PerformanceObserver(function (list) {
            if (list.getEntries().some(function (e) { return GOOGLE_TILE.test(e.name); })) finish();
          });
          po.observe({ type: 'resource', buffered: true });
        } catch (e) { po = null; }
      }
      timers.push(setTimeout(function () { finish(new Error('Google Maps did not load in time')); }, 30000));
      google.maps.event.addListenerOnce(en.gmap, 'tilesloaded', function () {
        timers.push(setTimeout(function () { finish(); }, Math.max(10000, 14000 - (Date.now() - t0))));
      });
    }).then(function () { return FakoApi.loadDeck(); }).then(function (deck) {
      if (FakoApi.mapsFailed()) throw new Error('Google Maps refused the key');
      FakoApi.mapsAccepted();
      en.attachDeck(deck);
      en.host.style.cssText = HOST_CSS;
      if (mapCtl.probe === en) mapCtl.probe = null;
      return en;
    }).catch(drop);
  }

  // Tile servers, tried in order: the next one takes over when tiles keep failing (blocked, throttled, down).
  var OSM_CREDIT = '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors';
  var TILE_SERVERS = [
    { name: 'OpenStreetMap', url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', opts: { maxZoom: 19, attribution: OSM_CREDIT } },
    { name: 'OpenStreetMap (CARTO)', url: 'https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png',
      opts: { maxZoom: 19, subdomains: 'abcd', attribution: OSM_CREDIT + ' © <a href="https://carto.com/attributions" target="_blank" rel="noopener">CARTO</a>' } }
  ];
  var HEAT_GRADIENT = '<defs><radialGradient id="fako-heat-grad" cx="50%" cy="50%" r="50%"><stop offset="0%" stop-color="#E5361B" stop-opacity="0.7"/>' +
    '<stop offset="55%" stop-color="#F26A1B" stop-opacity="0.32"/><stop offset="100%" stop-color="#F7B267" stop-opacity="0"/></radialGradient></defs>';

  function tilesEngine(reason) {
    return FakoApi.loadLeaflet().then(function (Lf) {
      var host = mapHost();
      var defs = document.createElementNS(SVGNS, 'svg'); // gradient used by the report "heat" circles
      defs.setAttribute('width', '0'); defs.setAttribute('height', '0'); defs.setAttribute('aria-hidden', 'true');
      defs.style.position = 'absolute';
      defs.innerHTML = HEAT_GRADIENT;
      host.appendChild(defs);
      var map = Lf.map(host, { center: CENTER, zoom: 10.5, zoomSnap: 0.5, zoomControl: false, scrollWheelZoom: false });
      Lf.control.zoom({ position: 'topright' }).addTo(map); // the badge sits top-left
      [['fako-heat', 410], ['fako-zone', 420], ['fako-top', 620]].forEach(function (p) { map.createPane(p[0]).style.zIndex = p[1]; });
      var groups = {};
      ['heat', 'zone', 'sensors', 'top', 'pings'].forEach(function (k) { groups[k] = Lf.layerGroup().addTo(map); });
      var en = { mode: 'tiles', host: host, badge: '', data: {}, rings: [], tokens: {}, key: '' };

      var server = -1, tiles = null, ok = 0, bad = 0;
      function showBadge() {
        en.badge = TILE_SERVERS[server].name + ' · ' + reason;
        var el = mapOwner(); if (el && host.parentNode === el) el.setBadge(en.badge);
      }
      en.setReason = function (r) { reason = r; showBadge(); };
      function useServer(i) {
        if (tiles) map.removeLayer(tiles);
        server = i; ok = 0; bad = 0;
        var s = TILE_SERVERS[i], layer = Lf.tileLayer(s.url, s.opts);
        tiles = layer.addTo(map);
        layer.on('tileload', function () { ok++; });
        layer.on('tileerror', function () {
          bad++;
          if (bad < 6 || bad <= ok * 2) return; // a few failed tiles are normal
          setTimeout(function () {
            if (tiles !== layer || mapCtl.engine !== en) return;
            if (server + 1 < TILE_SERVERS.length) useServer(server + 1);
            else if (!ok) mapFailed('map tiles unreachable');
          }, 0);
        });
        showBadge();
      }
      useServer(0);

      map.on('click', function (e) {
        map.scrollWheelZoom.enable(); // wheel zoom only after a click, so scrolling the page does not zoom the map
        var el = mapOwner();
        if (el && el.data && el.data.clickable) emit('pickEpicenter', { lat: e.latlng.lat, lon: e.latlng.lng });
      });
      map.on('mouseout', function () { map.scrollWheelZoom.disable(); });
      var ro = window.ResizeObserver ? new ResizeObserver(function () { map.invalidateSize(); }) : null;
      if (ro) ro.observe(host);

      function pin(se) {
        var c = sensorHex(se);
        var shape = se.type === 'station'
          ? '<path d="M11 3 L20 18 H2 Z" fill="' + c + '" stroke="#FFFFFF" stroke-width="2" stroke-linejoin="round"/>'
          : '<circle cx="11" cy="11" r="7" fill="' + c + '" stroke="#FFFFFF" stroke-width="2"/>';
        return Lf.divIcon({ className: 'fako-pin', html: '<svg width="22" height="22" viewBox="0 0 22 22" aria-hidden="true">' + shape + '</svg>', iconSize: [22, 22], iconAnchor: [11, 11] });
      }
      var quiet = { interactive: false, keyboard: false };
      en.draw = function (d) {
        var key = JSON.stringify(d);
        if (key === en.key) return; // same data (e.g. the map just moved into a new <fako-map>)
        en.key = key; en.data = d;
        host.classList.toggle('fako-pick', !!d.clickable);
        groups.heat.clearLayers(); groups.zone.clearLayers(); groups.sensors.clearLayers(); groups.top.clearLayers();
        (d.reports || []).forEach(function (r) {
          if (r.lat == null || r.lon == null) return;
          Lf.circleMarker([r.lat, r.lon], r.flagged
            ? { pane: 'fako-heat', interactive: false, radius: 5, stroke: false, fillColor: '#9C918A', fillOpacity: 0.6 }
            : { pane: 'fako-heat', interactive: false, radius: 16 + 22 * Math.max(0.1, Math.min(1, r.weight || 0.3)), stroke: false, fillColor: 'url(#fako-heat-grad)', fillOpacity: 1 }
          ).addTo(groups.heat);
        });
        var ev = d.event && d.event.lat != null ? d.event : null;
        if (ev) {
          Lf.circle([ev.lat, ev.lon], { pane: 'fako-zone', interactive: false, radius: Math.max(500, (ev.radiusKm || 1) * 1000), color: '#C9480E', weight: 2, dashArray: '6 5', fillColor: '#F26A1B', fillOpacity: 0.16 }).addTo(groups.zone);
          Lf.circleMarker([ev.lat, ev.lon], { pane: 'fako-zone', interactive: false, radius: 7, color: '#FFFFFF', weight: 3, fillColor: '#C9480E', fillOpacity: 1 }).addTo(groups.zone)
            .bindTooltip(esc((ev.simulated ? 'SIM · ' : '') + ev.code + ' · Level ' + ev.level) + '<br><span>' +
              esc(ev.confidence + '% · ' + ev.status + ' · ±' + (Math.round((ev.radiusKm || 0) * 10) / 10) + ' km') + '</span>',
              { permanent: true, direction: 'top', offset: [0, -10], className: 'fako-evtip' });
        }
        (d.sensors || []).forEach(function (se) {
          if (se.lat == null || se.lon == null) return;
          Lf.marker([se.lat, se.lon], Object.assign({ icon: pin(se) }, quiet)).addTo(groups.sensors)
            .bindTooltip(esc(sensorLabel(se)), { permanent: true, direction: 'right', offset: [10, 4], className: 'fako-tip' });
        });
        if (d.planned) {
          Lf.circleMarker([d.planned.lat, d.planned.lon], { pane: 'fako-top', interactive: false, radius: 10, color: '#2A1D17', weight: 2.5, dashArray: '3 3', fill: false }).addTo(groups.top)
            .bindTooltip('✛ Planned epicentre', { permanent: true, direction: 'right', offset: [12, -8], className: 'fako-tip' });
        }
        trackPulses(en, d, Date.now()).forEach(function (r) {
          var ping = Lf.marker([r.lat, r.lon], Object.assign({ icon: Lf.divIcon({ className: 'fako-pin', html: '<span class="fako-ping"></span>', iconSize: [0, 0] }) }, quiet)).addTo(groups.pings);
          setTimeout(function () { groups.pings.removeLayer(ping); }, 2700);
        });
      };
      en.resize = function () { map.invalidateSize(); };
      en.destroy = function () { if (ro) ro.disconnect(); try { map.remove(); } catch (e) { /* already gone */ } host.remove(); };
      return en;
    });
  }

  if (window.customElements && !customElements.get('fako-map')) {
    customElements.define('fako-map', class extends HTMLElement {
      static get observedAttributes() { return ['data']; }
      connectedCallback() {
        this.build(); this.draw();
        if (!window.FakoApi) return;
        if (FakoApi.lowBandwidth()) { this.setBadge('Schematic map · low-bandwidth mode'); return; }
        mapCtl.el = this;
        mountEngine();
        if (mapCtl.engine || mapCtl.busy) return;
        if (mapCtl.failed && Date.now() - mapCtl.failedAt < 30000) this.showSchematic(mapCtl.failed);
        else startMap();
      }
      // Nothing to free on disconnect: the engine stays alive for the next <fako-map> (see above).
      attributeChangedCallback() { if (this.root) this.draw(); }
      setBadge(t) { if (this.badge) this.badge.textContent = t; }
      showSchematic(reason) {
        if (!this.root) return;
        this.svg.style.display = '';
        this.setBadge('Schematic map · ' + reason);
        this.drawSvg();
      }
      build() {
        if (this.root) return;
        var shadow = this.attachShadow({ mode: 'open' });
        var style = document.createElement('style');
        // The schematic keeps its 600:440 drawing (clicks are mapped back through it), capped at --fako-map-h when set.
        style.textContent = ':host{display:block;position:relative}svg{display:block;width:min(100%, calc(var(--fako-map-h, 100000px) * 600 / 440));height:auto;margin:0 auto;font-family:Inter,system-ui,sans-serif}' +
          '.badge{position:absolute;top:10px;left:10px;z-index:2;padding:5px 9px;border-radius:8px;background:rgba(255,255,255,.92);font:600 11px Inter,system-ui,sans-serif;color:#5E524B;pointer-events:none}' +
          '.zone{transition:r .9s ease,cx .9s ease,cy .9s ease}.grow{animation:g .7s ease-out}@keyframes g{from{opacity:0;transform-box:fill-box;transform-origin:center;transform:scale(.2)}to{opacity:1;transform:none}}' +
          '.ring{fill:none;stroke:#F26A1B;stroke-width:3;animation:ring 1.3s ease-out 2}@keyframes ring{0%{r:6px;opacity:.95}100%{r:28px;opacity:0}}' +
          '.click{cursor:crosshair}';
        shadow.appendChild(style);
        var s = svg('svg', { viewBox: '0 0 600 440', role: 'img', 'aria-label': 'Schematic map of Mount Cameroon: sensors, event zone and eyewitness reports' });
        shadow.appendChild(s);
        shadow.appendChild(document.createElement('slot'));
        this.badge = document.createElement('div');
        this.badge.className = 'badge';
        this.badge.textContent = 'Schematic map · loading…';
        shadow.appendChild(this.badge);
        var defs = svg('defs', {}, s);
        var g = svg('radialGradient', { id: 'heat', cx: '50%', cy: '50%', r: '50%' }, defs);
        svg('stop', { offset: '0%', 'stop-color': '#E5361B', 'stop-opacity': '0.7' }, g);
        svg('stop', { offset: '55%', 'stop-color': '#F26A1B', 'stop-opacity': '0.32' }, g);
        svg('stop', { offset: '100%', 'stop-color': '#F7B267', 'stop-opacity': '0' }, g);
        svg('rect', { width: 600, height: 440, fill: '#EAF0E6' }, s);
        // Coast (approximate) and the mountain, centred on the summit (4.2035 N, 9.1705 E).
        svg('path', { d: 'M0 300 C 80 320 150 350 210 380 C 250 400 290 420 330 440 L0 440 Z', fill: '#CFE3EE' }, s);
        var top = project(4.2035, 9.1705);
        [[210, 150, '#E4E2CF'], [160, 112, '#DCD3BC'], [110, 76, '#D2C2A6'], [62, 42, '#C6AE8E'], [22, 15, '#B89878']].forEach(function (e) {
          svg('ellipse', { cx: top.x, cy: top.y, rx: e[0], ry: e[1], fill: e[2] }, s);
        });
        svg('path', { d: 'M' + (top.x - 8) + ' ' + (top.y - 2) + ' l8 -10 l8 10', fill: 'none', stroke: '#6B4A33', 'stroke-width': 2 }, s);
        var t = svg('text', { x: top.x + 12, y: top.y - 10, 'font-size': 12, 'font-weight': 700, fill: '#4A3329' }, s); t.textContent = 'Fako summit · 4 040 m';
        var sea = svg('text', { x: 24, y: 424, 'font-size': 11, fill: '#3E6A85', 'font-style': 'italic' }, s); sea.textContent = 'Atlantic Ocean';
        this.gZones = svg('g', {}, s); this.gHeat = svg('g', {}, s); this.gEvent = svg('g', {}, s); this.gSensors = svg('g', {}, s); this.gRings = svg('g', {}, s); this.gTop = svg('g', {}, s);
        this.svg = s; this.root = shadow; this.els = {}; this.tokens = {};
        var self = this;
        s.addEventListener('click', function (ev) {
          if (!self.data || !self.data.clickable) return;
          var r = s.getBoundingClientRect();
          var p = unproject((ev.clientX - r.left) / r.width * 600, (ev.clientY - r.top) / r.height * 440);
          emit('pickEpicenter', p);
        });
      }
      el(key, tag, parent, attrs, cls) {
        var e = this.els[key];
        if (!e) { e = svg(tag, {}, parent); if (cls) e.setAttribute('class', cls); this.els[key] = e; }
        setAttrs(e, attrs); e.__seen = this.pass;
        return e;
      }
      draw() {
        var d; try { d = JSON.parse(this.getAttribute('data') || '{}'); } catch (e) { return; }
        this.data = d;
        if (mapCtl.engine && mapCtl.engine.host.parentNode === this) { mapCtl.engine.draw(d); return; }
        this.drawSvg();
      }
      drawSvg() {
        var d = this.data || {};
        this.pass = (this.pass || 0) + 1;
        this.svg.setAttribute('class', d.clickable ? 'click' : '');
        var self = this;
        (d.zones || []).forEach(function (z) {
          var p = project(z.lat, z.lon);
          self.el('zd:' + z.id, 'circle', self.gZones, { cx: p.x, cy: p.y, r: 3, fill: '#2A1D17' });
          var t = self.el('zt:' + z.id, 'text', self.gZones, { x: p.x + 6, y: p.y + 4, 'font-size': 12, 'font-weight': 700, fill: '#2A1D17' });
          t.textContent = z.name;
        });
        (d.reports || []).forEach(function (r) {
          if (r.lat == null || r.lon == null) return;
          var p = project(r.lat, r.lon);
          var jitter = (parseInt(String(r.id).replace(/[^0-9a-f]/gi, '').slice(-4), 16) || 0) % 13 - 6;
          self.el('r:' + r.id, 'circle', self.gHeat, { cx: p.x + jitter, cy: p.y - jitter / 2, r: 16 + 22 * Math.max(0.1, Math.min(1, r.weight || 0.3)), fill: r.flagged ? '#9C918A' : 'url(#heat)', 'fill-opacity': r.flagged ? 0.25 : 1 }, d.low ? '' : 'grow');
        });
        if (d.event && d.event.lat != null) {
          var p = project(d.event.lat, d.event.lon);
          var rpx = Math.max(10, (d.event.radiusKm || 1) * PX_PER_KM);
          var zc = this.el('ev:zone', 'circle', this.gEvent, { fill: '#F26A1B', 'fill-opacity': 0.16, stroke: '#C9480E', 'stroke-width': 2, 'stroke-dasharray': '6 5' }, 'zone');
          zc.style.cx = p.x + 'px'; zc.style.cy = p.y + 'px'; zc.style.r = rpx + 'px';
          var dot = this.el('ev:dot', 'circle', this.gEvent, { r: 7, fill: '#C9480E', stroke: '#FFFFFF', 'stroke-width': 3 }, 'zone');
          dot.style.cx = p.x + 'px'; dot.style.cy = p.y + 'px';
          var bx = Math.min(356, Math.max(4, p.x - 120)), by = Math.max(4, p.y - rpx - 50);
          this.el('ev:box', 'rect', this.gTop, { x: bx, y: by, width: 240, height: 40, rx: 10, fill: '#2A1D17' });
          var t1 = this.el('ev:t1', 'text', this.gTop, { x: bx + 12, y: by + 17, 'font-size': 12, 'font-weight': 700, fill: '#FFFFFF' });
          t1.textContent = (d.event.simulated ? 'SIM · ' : '') + d.event.code + ' · Level ' + d.event.level;
          var t2 = this.el('ev:t2', 'text', this.gTop, { x: bx + 12, y: by + 32, 'font-size': 11, fill: '#F7C4A3' });
          t2.textContent = d.event.confidence + '% · ' + d.event.status + ' · ±' + (Math.round((d.event.radiusKm || 0) * 10) / 10) + ' km';
        }
        (d.sensors || []).forEach(function (se) {
          if (se.lat < BOX.minLat || se.lat > BOX.maxLat || se.lon < BOX.minLon || se.lon > BOX.maxLon) return;
          var p = project(se.lat, se.lon);
          var off = se.status !== 'online';
          var archived = se.provenance === 'real_xb_2005_2007';
          var color = archived ? '#5B7DB1' : off ? '#9C918A' : se.type === 'station' ? '#2F8A4C' : '#14857A';
          if (se.type === 'station') self.el('s:' + se.code, 'path', self.gSensors, { d: 'M' + p.x + ' ' + (p.y - 9) + ' l9 15 h-18 z', fill: color, stroke: '#FFFFFF', 'stroke-width': 2 });
          else self.el('s:' + se.code, 'circle', self.gSensors, { cx: p.x, cy: p.y, r: 8, fill: color, stroke: '#FFFFFF', 'stroke-width': 2 });
          // Sensor labels sit below-left of the marker; town names are to the right (several sensors stand in a town).
          var lbl = self.el('sl:' + se.code, 'text', self.gSensors, { x: p.x - 9, y: p.y + 17, 'font-size': 10, fill: '#5E524B', 'text-anchor': 'end' });
          lbl.textContent = se.code.replace('FKO-', '') + (se.firmware === 'wokwi' && !off ? ' · Wokwi' : '') + (off && !archived ? ' · ' + se.status : '');
          var tok = d.pulses && d.pulses[se.code];
          if (tok && self.tokens[se.code] !== tok && !d.low) {
            var ring = svg('circle', { cx: p.x, cy: p.y, r: 6, class: 'ring' }, self.gRings);
            setTimeout(function () { ring.remove(); }, 2700);
          }
          self.tokens[se.code] = tok;
        });
        if (d.planned) {
          var q = project(d.planned.lat, d.planned.lon);
          this.el('pl:h', 'path', this.gTop, { d: 'M' + (q.x - 12) + ' ' + q.y + ' h24 M' + q.x + ' ' + (q.y - 12) + ' v24', stroke: '#2A1D17', 'stroke-width': 2.5 });
          this.el('pl:c', 'circle', this.gTop, { cx: q.x, cy: q.y, r: 9, fill: 'none', stroke: '#2A1D17', 'stroke-width': 2, 'stroke-dasharray': '3 3' });
          var pt = this.el('pl:t', 'text', this.gTop, { x: q.x + 13, y: q.y - 8, 'font-size': 11, 'font-weight': 700, fill: '#2A1D17' });
          pt.textContent = 'Planned epicentre';
        }
        // Remove what is no longer in the data.
        Object.keys(this.els).forEach(function (k) { if (self.els[k].__seen !== self.pass) { self.els[k].remove(); delete self.els[k]; } });
      }
    });
  }

  window.FakoLive = {
    prov: prov, SIM_TAG_STYLE: SIM_TAG_STYLE, EXERCISE_TAG_STYLE: EXERCISE_TAG_STYLE, CHIP: CHIP,
    statusStyle: statusStyle, cap: cap,
    project: project, unproject: unproject, PX_PER_KM: PX_PER_KM, BOX: BOX,
    freshTracker: freshTracker, role: role, WOKWI: WOKWI, deviceStatus: deviceStatus,
    on: on, emit: emit
  };
})();
