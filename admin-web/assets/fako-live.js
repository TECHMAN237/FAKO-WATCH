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
      '.fako-low *{animation:none!important;transition:none!important}'
    ].join('\n');
    document.head.appendChild(css);
  }
  injectCss();

  // ── <fako-map data='{json}'>: schematic SVG map, updated in place so changes animate ──
  // data: { sensors:[{code,type,lat,lon,status,provenance}], zones:[{id,name,lat,lon}], reports:[{id,lat,lon,weight,flagged}],
  //         event:{code,lat,lon,radiusKm,level,confidence,status,simulated}|null, planned:{lat,lon,label}|null,
  //         pulses:{code: token}, clickable: bool, low: bool }
  var SVGNS = 'http://www.w3.org/2000/svg';
  function svg(tag, attrs, parent) {
    var el = document.createElementNS(SVGNS, tag);
    Object.keys(attrs || {}).forEach(function (k) { el.setAttribute(k, attrs[k]); });
    if (parent) parent.appendChild(el);
    return el;
  }
  function setAttrs(el, attrs) { Object.keys(attrs).forEach(function (k) { if (el.getAttribute(k) !== String(attrs[k])) el.setAttribute(k, attrs[k]); }); }
  if (window.customElements && !customElements.get('fako-map')) {
    customElements.define('fako-map', class extends HTMLElement {
      static get observedAttributes() { return ['data']; }
      connectedCallback() { this.build(); this.draw(); this.tryGoogle(); }
      attributeChangedCallback() { if (this.root) this.draw(); }
      // Real map: Google Maps + deck.gl when the key works; OpenStreetMap tiles + deck.gl (no key needed) when there is
      // no key or Google refuses it. The schematic SVG stays only in low-bandwidth mode or if deck.gl cannot load.
      tryGoogle() {
        if (this.gTried || !window.FakoApi) return;
        this.gTried = true;
        if (FakoApi.lowBandwidth()) { this.setBadge('Schematic map · low-bandwidth mode'); return; }
        var self = this;
        FakoApi.loadMaps().then(function (m) { self.initGoogle(m.google, m.deck); })
          .catch(function (e) { self.initTiles(/key/i.test(e.message) && !/refused/i.test(e.message) ? 'no Google Maps key' : 'Google Maps refused the key'); });
      }
      setBadge(t) { if (this.badge) this.badge.textContent = t; }
      mapHost() {
        var host = document.createElement('div');
        host.style.cssText = 'position:relative;width:100%;aspect-ratio:600/440;min-height:300px;border-radius:inherit;overflow:hidden';
        this.appendChild(host); // light DOM, shown through the shadow <slot>
        return host;
      }
      initGoogle(google, deck) {
        if (FakoApi.mapsFailed()) { this.initTiles('Google Maps refused the key'); return; }
        var host = this.mapHost();
        this.gmap = new google.maps.Map(host, {
          center: { lat: 4.17, lng: 9.20 }, zoom: 10.5, mapTypeId: 'terrain', streetViewControl: false, fullscreenControl: true,
          mapTypeControl: true, clickableIcons: false, gestureHandling: 'cooperative'
        });
        this.overlay = new deck.GoogleMapsOverlay({ layers: [] });
        this.overlay.setMap(this.gmap);
        var self = this;
        this.gmap.addListener('click', function (e) { if (self.data && self.data.clickable) emit('pickEpicenter', { lat: e.latLng.lat(), lon: e.latLng.lng() }); });
        this.gHost = host; this.deckNs = deck; this.mode = 'google'; this.rings = this.rings || [];
        this.svg.style.display = 'none';
        this.setBadge('Google Maps · deck.gl');
        // Google refuses the key after the map is created (gm_authFailure): replace its grey error box.
        this.onAuthFailure = function () { self.dropGoogle(); self.initTiles('Google Maps refused the key'); };
        window.addEventListener('fako:maps-auth-failure', this.onAuthFailure, { once: true });
        this.drawMap();
      }
      dropGoogle() {
        if (this.mode !== 'google') return;
        try { this.overlay.setMap(null); this.overlay.finalize(); } catch (e) { /* already gone */ }
        if (this.gHost) this.gHost.remove();
        this.gmap = null; this.overlay = null; this.gHost = null; this.mode = null;
      }
      initTiles(reason) {
        if (this.mode === 'tiles') return;
        var self = this;
        FakoApi.loadDeck().then(function (D) {
          var host = self.mapHost();
          var credit = document.createElement('div');
          credit.style.cssText = 'position:absolute;right:0;bottom:0;z-index:1;padding:2px 6px;background:rgba(255,255,255,.85);font:11px Inter,system-ui,sans-serif;color:#5E524B';
          credit.innerHTML = '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener" style="color:inherit">OpenStreetMap</a> contributors';
          host.appendChild(credit);
          self.baseLayer = new D.TileLayer({
            id: 'osm', data: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', minZoom: 0, maxZoom: 19, tileSize: 256,
            renderSubLayers: function (props) {
              var b = props.tile.boundingBox;
              return new D.BitmapLayer(props, { data: null, image: props.data, bounds: [b[0][0], b[0][1], b[1][0], b[1][1]] });
            }
          });
          self.deckgl = new D.Deck({
            parent: host, initialViewState: { longitude: 9.20, latitude: 4.17, zoom: 10.5 },
            controller: { dragRotate: false, touchRotate: false },
            getCursor: function (s) { return self.data && self.data.clickable ? 'crosshair' : s.isDragging ? 'grabbing' : 'grab'; },
            onClick: function (info) { if (self.data && self.data.clickable && info.coordinate) emit('pickEpicenter', { lat: info.coordinate[1], lon: info.coordinate[0] }); }
          });
          self.tHost = host; self.deckNs = D; self.mode = 'tiles'; self.rings = self.rings || [];
          self.svg.style.display = 'none';
          self.setBadge('OpenStreetMap · deck.gl · ' + reason);
          self.drawMap();
        }).catch(function () { self.svg.style.display = ''; self.mode = null; self.draw(); self.setBadge('Schematic map · ' + reason); });
      }
      drawMap() {
        var d = this.data || {}, D = this.deckNs, self = this, now = Date.now();
        var color = function (se) {
          if (se.provenance === 'real_xb_2005_2007') return [91, 125, 177];
          if (se.status !== 'online') return [156, 145, 138];
          return se.type === 'station' ? [47, 138, 76] : [20, 133, 122];
        };
        (d.sensors || []).forEach(function (se) {
          var tok = d.pulses && d.pulses[se.code];
          if (tok && self.tokens[se.code] !== tok && !d.low) self.rings.push({ lat: se.lat, lon: se.lon, t0: now });
          self.tokens[se.code] = tok;
        });
        this.rings = this.rings.filter(function (r) { return now - r.t0 < 2600; });
        var reports = (d.reports || []).filter(function (r) { return r.lat != null; });
        var ev = d.event && d.event.lat != null ? d.event : null;
        var layers = [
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
          new D.ScatterplotLayer({ id: 'rings', data: this.rings, getPosition: function (r) { return [r.lon, r.lat]; }, radiusUnits: 'pixels', filled: false, stroked: true,
            getRadius: function (r) { return 6 + (now - r.t0) / 1300 % 1 * 24; }, getLineColor: function (r) { return [242, 106, 27, Math.max(0, 230 - ((now - r.t0) % 1300) / 1300 * 230)]; },
            lineWidthUnits: 'pixels', getLineWidth: 3, updateTriggers: { getRadius: now, getLineColor: now } }),
          new D.ScatterplotLayer({ id: 'sensors', data: d.sensors || [], getPosition: function (se) { return [se.lon, se.lat]; }, radiusUnits: 'pixels',
            getRadius: function (se) { return se.type === 'station' ? 9 : 7; }, getFillColor: color, stroked: true, getLineColor: [255, 255, 255], lineWidthUnits: 'pixels', getLineWidth: 2,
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
        if (this.mode === 'google') {
          this.overlay.setProps({ layers: layers });
          this.gmap.setOptions({ draggableCursor: d.clickable ? 'crosshair' : null });
        } else if (this.mode === 'tiles') {
          this.deckgl.setProps({ layers: [this.baseLayer].concat(layers) });
        } else return;
        // Keep the pulse rings moving while any is alive.
        if (this.rings.length && !this.raf) {
          this.raf = requestAnimationFrame(function () { self.raf = null; self.drawMap(); });
        }
      }
      build() {
        if (this.root) return;
        var shadow = this.attachShadow({ mode: 'open' });
        var style = document.createElement('style');
        style.textContent = ':host{display:block;position:relative}svg{display:block;width:100%;height:auto;font-family:Inter,system-ui,sans-serif}' +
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
        this.data = d; this.pass = (this.pass || 0) + 1;
        if (this.mode === 'google' || this.mode === 'tiles') { this.drawMap(); return; }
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
