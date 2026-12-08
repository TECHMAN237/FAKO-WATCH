/* Fako Watch – live simulation control (Monitor page) and the "SIMULATION" banner (Monitor, Inbox, Sensors).
   Load after fako-api.js, fako-live.js and fako-runtime.js. Components: <dc-import name="SimBanner"> and
   <dc-import name="SimPanel" open="{{simOpen}}" on-close="{{closeSim}}">.
   Everything shown comes from the database: simulation_runs (steps written by the backend), device_commands and
   sensors (heartbeats), followed with Realtime. The panel only starts runs (simulation-start) and resets them. */
(function () {
  'use strict';

  // ── Store shared by the banner, the panel and the Monitor page ────────────
  var S = { run: null, cmds: [], device: null, cfg: null, cfgError: null, role: '', loaded: false, listeners: [], form: null };
  var ACTIVE = ['starting', 'running', 'fusing'];

  function notify() { S.listeners.forEach(function (c) { c.forceUpdate(); }); }
  function isActive(run) { return !!run && ACTIVE.indexOf(run.status) >= 0 && Date.now() - Date.parse(run.created_at) < 3 * 60000; }

  var refreshing = null, again = false;
  function refresh() {
    if (refreshing) { again = true; return refreshing; }
    var c = FakoAuth.client();
    refreshing = Promise.all([
      c.from('simulation_runs').select('*').order('created_at', { ascending: false }).limit(1),
      c.from('sensors').select('code, status, last_seen, firmware, buffered_count, battery, signal').eq('code', FakoLive.WOKWI).maybeSingle()
    ]).then(function (r) {
      S.run = r[0].data && r[0].data[0] ? r[0].data[0] : null;
      S.device = r[1].data || null;
      return S.run ? c.from('device_commands').select('*').eq('run_id', S.run.id).order('created_at') : { data: [] };
    }).then(function (r) { S.cmds = r.data || []; S.loaded = true; notify(); })
      .catch(function (e) { console.error('simulation store', e); })
      .then(function () { refreshing = null; if (again) { again = false; refresh(); } });
    return refreshing;
  }

  var started = false;
  function start(component) {
    if (S.listeners.indexOf(component) < 0) S.listeners.push(component);
    if (started) return;
    started = true;
    FakoLive.role().then(function (r) { S.role = r; notify(); });
    refresh();
    FakoApi.live(['simulation_runs', 'device_commands', 'sensors'], refresh, 250);
    // Elapsed time, "waiting for Wokwi" countdown, device age. In low-bandwidth mode, also poll while a run is active.
    setInterval(function () {
      if (isActive(S.run)) { if (FakoApi.lowBandwidth()) refresh(); notify(); }
    }, FakoApi.lowBandwidth() ? 5000 : 1000);
    setInterval(notify, 15000);
  }

  function loadCfg() {
    if (S.cfg || S.cfgLoading) return;
    S.cfgLoading = true;
    FakoApi.fn('simulation-start', null, 'GET').then(function (c) {
      S.cfg = c;
      if (!S.form) S.form = Object.assign({}, c.defaults, { scenario: c.defaults.scenario, preset: c.defaults.preset, xbEventRef: (c.xbEvents[0] || {}).eventRef });
      notify();
    }).catch(function (e) { S.cfgError = e.message; notify(); });
  }

  function plannedEpicenter() {
    if (!S.form || S.form.scenario !== 'synthetic') return null;
    if (S.form.epicenter) return { lat: S.form.epicenter.lat, lon: S.form.epicenter.lon, label: 'Chosen on the map' };
    var p = S.cfg && S.cfg.presets[S.form.preset];
    return p ? { lat: p.lat, lon: p.lon, label: p.label } : null;
  }

  function elapsed(run) {
    if (!run) return '';
    var end = run.finished_at ? Date.parse(run.finished_at) : Date.now();
    var s = Math.max(0, Math.round((end - Date.parse(run.created_at)) / 1000));
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  }

  window.FakoSim = { store: S, refresh: refresh, start: start, isActive: isActive, plannedEpicenter: plannedEpicenter, elapsed: elapsed };

  // ── SimBanner ────────────────────────────────────────────────────────────
  // Wrapped in a stable element (display: contents) so the page's DOM positions never shift when it appears.
  __dcRegister('SimBanner', [
    '<div style="display: contents">',
    '<sc-if value="{{show}}">',
    '<div role="status" style="display: flex; flex-wrap: wrap; align-items: center; gap: 10px; padding: 10px 14px; border-radius: 14px; background: #2A1D17; color: #FFFFFF; font-size: 13px; font-weight: 600">',
    '<span style="padding: 3px 9px; border-radius: 999px; background: #F26A1B; color: #2A1D17; font-size: 12px; font-weight: 800; letter-spacing: 0.06em">SIMULATION</span>',
    '<span>run #{{code}} · {{scenario}} · {{status}} · {{elapsed}}</span>',
    '<span style="color: #D9C9BE; font-weight: 500">Simulated data is tagged SIM; alerts from this run are exercises sent to test recipients only.</span>',
    '<sc-if value="{{showLink}}"><a href="index.html?sim=1" style="margin-left: auto; color: #F7935B; font-weight: 700">Follow the run</a></sc-if>',
    '</div>',
    '</sc-if>',
    '</div>'
  ].join(''), (function () {
    class Banner extends DCLogic {
      constructor(props) { super(props); start(this); }
      renderVals() {
        var r = S.run;
        var show = isActive(r);
        return {
          show: show, code: r ? r.code : '', status: r ? r.status : '', elapsed: elapsed(r),
          scenario: r ? (r.scenario === 'replay_xb' ? 'replay of a real XB event' : 'synthetic event') : '',
          showLink: !this.props.onMonitor
        };
      }
    }
    return Banner;
  })());

  // ── SimPanel ─────────────────────────────────────────────────────────────
  var BTN = 'min-height: 38px; border-radius: 10px; padding: 7px 11px; font-family: inherit; font-size: 12px; font-weight: 700; cursor: pointer; ';
  function seg(on) { return BTN + 'border: 1px solid ' + (on ? '#2A1D17' : '#E3D6CB') + '; background: ' + (on ? '#2A1D17' : '#FFFFFF') + '; color: ' + (on ? '#FFFFFF' : '#2A1D17'); }
  function sw(on) { return 'width: 40px; height: 22px; flex: none; border-radius: 999px; border: 0; padding: 2px; cursor: pointer; display: flex; justify-content: ' + (on ? 'flex-end' : 'flex-start') + '; background: ' + (on ? '#C9480E' : '#D8CCC2'); }
  var KNOB = 'width: 18px; height: 18px; border-radius: 50%; background: #FFFFFF; display: block';

  __dcRegister('SimPanel', [
    '<div style="display: contents">',
    '<sc-if value="{{open}}">',
    '<aside aria-label="Run simulation" style="position: fixed; top: 0; right: 0; bottom: 0; z-index: 60; width: 430px; max-width: 100%; box-sizing: border-box; overflow-y: auto; background: #FFFFFF; border-left: 1px solid #EFE4DA; box-shadow: -12px 0 32px rgba(42,29,23,0.18); padding: 18px; display: flex; flex-direction: column; gap: 14px; font-family: Inter, system-ui, sans-serif; color: #2A1D17">',
    '<div style="display: flex; align-items: center; justify-content: space-between; gap: 8px">',
    '<div><div style="font-size: 12px; font-weight: 700; color: #6B5A50; text-transform: uppercase; letter-spacing: 0.04em">Drill through the real backend</div><h2 style="margin: 2px 0 0; font-size: 20px; font-weight: 800">Run simulation</h2></div>',
    '<button onClick="{{close}}" aria-label="Close" style="width: 40px; height: 40px; border-radius: 12px; border: 1px solid #E3D6CB; background: #FFFFFF; display: flex; align-items: center; justify-content: center"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#2A1D17" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"></path></svg></button>',
    '</div>',

    '<sc-if value="{{cfgError}}"><div role="alert" style="padding: 10px 12px; border-radius: 12px; background: #FBE4E1; color: #A3271B; font-size: 13px">{{cfgError}}</div></sc-if>',
    '<sc-if value="{{disabledServer}}"><div role="alert" style="padding: 10px 12px; border-radius: 12px; background: #FFF1D6; color: #7A4A00; font-size: 13px">Simulations are turned off on the server (SIMULATION_ENABLED).</div></sc-if>',
    '<sc-if value="{{notAllowed}}"><div role="alert" style="padding: 10px 12px; border-radius: 12px; background: #FFF1D6; color: #7A4A00; font-size: 13px">Only admin and analyst accounts can start a simulation.</div></sc-if>',

    '<sc-if value="{{showForm}}">',
    '<div style="display: flex; flex-direction: column; gap: 12px">',
    '<div style="font-size: 12px; font-weight: 700; color: #6B5A50; text-transform: uppercase; letter-spacing: 0.04em">Scenario</div>',
    '<div style="display: flex; gap: 6px"><button onClick="{{pickReplay}}" style="{{replayStyle}}">Replay real XB event</button><button onClick="{{pickSynth}}" style="{{synthStyle}}">Synthetic event</button></div>',

    '<sc-if value="{{isReplay}}">',
    '<div style="display: flex; flex-direction: column; gap: 6px">',
    '<sc-for list="{{xbEvents}}" as="x"><button onClick="{{x.pick}}" style="{{x.style}}">{{x.label}}</button></sc-for>',
    '<div style="font-size: 12px; line-height: 1.45; color: #5E524B; padding: 8px 10px; border-radius: 10px; background: #E8EEF6">Real archived picks (Wiens &amp; Nyblade 2005, doi:10.7914/SN/XB_2005), re-timed to now; amplitudes unchanged. These are micro-earthquakes nobody felt, so the honest outcome is an instrument-only event and <strong>no alert</strong>. Use “Synthetic event” to show the full alert chain.</div>',
    '</div>',
    '</sc-if>',

    '<sc-if value="{{isSynth}}">',
    '<div style="display: flex; flex-direction: column; gap: 8px">',
    '<div style="display: flex; flex-wrap: wrap; gap: 6px"><sc-for list="{{presets}}" as="p"><button onClick="{{p.pick}}" style="{{p.style}}">{{p.label}}</button></sc-for></div>',
    '<div style="font-size: 12px; color: #5E524B">{{epicenterText}} · or click on the map</div>',
    '<div style="display: flex; align-items: center; gap: 8px"><span style="font-size: 13px; font-weight: 700; width: 64px">Level</span><div style="display: flex; gap: 6px"><sc-for list="{{levels}}" as="l"><button onClick="{{l.pick}}" style="{{l.style}}">{{l.n}}</button></sc-for></div></div>',
    '</div>',
    '</sc-if>',

    '<div style="font-size: 12px; font-weight: 700; color: #6B5A50; text-transform: uppercase; letter-spacing: 0.04em">Sources</div>',
    '<div style="display: flex; align-items: center; gap: 10px"><button aria-pressed="{{f.includeWokwi}}" onClick="{{toggleWokwi}}" style="{{wokwiSw}}"><span style="' + KNOB + '"></span></button>',
    '<div style="flex: 1; display: flex; flex-direction: column; gap: 2px"><span style="font-size: 13px; font-weight: 700">Use Wokwi seismoscope {{wokwiCode}}</span><span style="font-size: 12px; color: #5E524B">Queue {{deviceQueue}} · last heartbeat {{deviceSeen}}</span></div>',
    '<span style="{{deviceStyle}}">{{deviceLabel}}</span></div>',
    '<div style="display: flex; align-items: center; gap: 10px"><button aria-pressed="{{f.allowVirtual}}" onClick="{{toggleVirtual}}" style="{{virtualSw}}"><span style="' + KNOB + '"></span></button>',
    '<div style="display: flex; flex-direction: column; gap: 2px"><span style="font-size: 13px; font-weight: 700">Allow virtual fallback</span><span style="font-size: 12px; color: #5E524B">If Wokwi does not answer 5 s after the wave is due, the backend stores a reading labelled “Virtual”.</span></div></div>',
    '<div style="display: flex; align-items: center; gap: 10px"><button aria-pressed="{{f.includeReports}}" onClick="{{toggleReports}}" style="{{reportsSw}}"><span style="' + KNOB + '"></span></button>',
    '<span style="font-size: 13px; font-weight: 700">Generate eyewitness reports</span></div>',
    '<sc-if value="{{f.includeReports}}">',
    '<div style="display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding-left: 50px">',
    '<label style="display: inline-flex; align-items: center; gap: 6px; font-size: 12px; font-weight: 600; color: #4A3D36">Count <input type="number" min="0" max="40" value="{{f.nReports}}" onChange="{{setCount}}" style="width: 64px; min-height: 34px; box-sizing: border-box; border: 1px solid #E3D6CB; border-radius: 8px; padding: 0 8px; font-family: inherit; font-size: 13px"></label>',
    '<span style="font-size: 12px; font-weight: 600; color: #4A3D36">Fakes</span><sc-for list="{{fakes}}" as="k"><button onClick="{{k.pick}}" style="{{k.style}}">{{k.label}}</button></sc-for>',
    '</div>',
    '</sc-if>',

    '<sc-if value="{{startError}}"><div role="alert" style="padding: 10px 12px; border-radius: 12px; background: #FBE4E1; color: #A3271B; font-size: 13px">{{startError}}</div></sc-if>',
    '<button onClick="{{startRun}}" disabled="{{startDisabled}}" style="{{startStyle}}">{{startLabel}}</button>',
    '<div style="font-size: 11px; line-height: 1.45; color: #6B5A50">Runs about one minute. Every value appears as it reaches the database. Alerts from a simulation are marked [EXERCISE] and go to test numbers only.</div>',
    '</div>',
    '</sc-if>',

    '<sc-if value="{{hasRun}}">',
    '<section aria-label="Run timeline" style="display: flex; flex-direction: column; gap: 10px; padding: 14px; border-radius: 16px; background: #FBF6F1; border: 1px solid #F1E7DE">',
    '<div style="display: flex; align-items: center; justify-content: space-between; gap: 8px"><div style="display: flex; align-items: center; gap: 8px"><span style="{{runStatusStyle}}">{{runStatus}}</span><strong style="font-size: 14px">Run #{{run.code}}</strong></div><span style="font-size: 13px; font-weight: 700; font-variant-numeric: tabular-nums">{{elapsed}}</span></div>',
    '<sc-if value="{{waitingWokwi}}"><div style="display: flex; gap: 8px; align-items: flex-start; padding: 10px 12px; border-radius: 12px; background: #FFF1D6; color: #6E4300; font-size: 12px; line-height: 1.45"><span class="fako-spin" style="margin-top: 2px"></span><span><strong>Waiting for Wokwi…</strong> {{waitText}} Start the Wokwi simulator in Antigravity (open firmware/seismoscope/diagram.json → F1 → “Wokwi: Start Simulator”).</span></div></sc-if>',
    '<ol style="list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px">',
    '<sc-for list="{{milestones}}" as="m"><li style="{{m.style}}"><span style="{{m.iconStyle}}">{{m.icon}}</span><div style="display: flex; flex-direction: column; gap: 2px; min-width: 0"><span style="font-size: 13px; font-weight: 700">{{m.title}}</span><span style="font-size: 12px; color: #5E524B; overflow-wrap: anywhere">{{m.text}}</span></div><span style="margin-left: auto; font-size: 11px; color: #6B5A50; font-variant-numeric: tabular-nums">{{m.time}}</span></li></sc-for>',
    '</ol>',
    '<sc-if value="{{canApprove}}"><button onClick="{{approve}}" style="' + BTN + 'border: 0; background: #7A4A00; color: #FFFFFF">Approve the [EXERCISE] alert (test recipients only)</button></sc-if>',
    '<sc-if value="{{hasEvent}}"><a href="{{eventHref}}" style="font-size: 12px; font-weight: 700">Open the event</a></sc-if>',
    '<details><summary style="font-size: 12px; font-weight: 700; cursor: pointer">All steps ({{stepCount}})</summary><ul style="margin: 8px 0 0; padding-left: 16px; display: flex; flex-direction: column; gap: 4px; font-size: 12px; line-height: 1.4">',
    '<sc-for list="{{steps}}" as="s"><li><span style="font-variant-numeric: tabular-nums; color: #6B5A50">{{s.time}}</span> {{s.label}}</li></sc-for>',
    '</ul></details>',
    '</section>',
    '</sc-if>',

    '<sc-if value="{{isAdmin}}">',
    '<div style="display: flex; flex-direction: column; gap: 6px; padding-top: 6px; border-top: 1px solid #F1E7DE">',
    '<button onClick="{{reset}}" disabled="{{resetDisabled}}" style="' + BTN + 'border: 1.5px solid #E8B4AC; background: #FFFFFF; color: #A3271B">Reset simulation data</button>',
    '<span style="font-size: 11px; color: #6B5A50">Deletes every row created by simulation runs (tagged with a run id, or with a simulated-only provenance). Real data is never touched.</span>',
    '</div>',
    '</sc-if>',
    '</aside>',
    '</sc-if>',
    '</div>'
  ].join(''), (function () {
    var MS = [
      ['stations', 'Station readings'], ['command', 'Command sent to Wokwi'], ['ack', 'Wokwi acknowledged'], ['scope', 'Seismoscope reading'],
      ['reports', 'Eyewitness reports'], ['fusion', 'Fusion engine'], ['event', 'Event'], ['ai', 'AI summary'], ['alert', 'Exercise alert']
    ];
    var ICON = { done: '✓', active: '', wait: '…', warn: '!', fail: '✕', skip: '–' };
    var ICON_BG = { done: '#2F8A4C', active: '#C9480E', wait: '#D8CCC2', warn: '#B87800', fail: '#A3271B', skip: '#D8CCC2' };

    class Panel extends DCLogic {
      constructor(props) {
        super(props);
        this.state = { starting: false, startError: '', resetting: false };
        start(this);
        var self = this;
        FakoLive.on('pickEpicenter', function (p) {
          if (!S.form) return;
          S.form.scenario = 'synthetic'; S.form.epicenter = { lat: Math.round(p.lat * 1000) / 1000, lon: Math.round(p.lon * 1000) / 1000 }; S.form.preset = null;
          self.forceUpdate();
        });
      }
      set(patch) { Object.assign(S.form, patch); this.forceUpdate(); }

      milestones(run) {
        var steps = run.steps || [];
        var last = function (pred) { for (var i = steps.length - 1; i >= 0; i--) if (pred(steps[i])) return steps[i]; return null; };
        var has = function (k) { return last(function (s) { return s.key === k; }); };
        var params = run.params || {};
        var counts = params.counts || {};
        var t = function (s) { return s ? FakoApi.time(s.t, true) : ''; };
        var done = !isActive(run);
        var out = [];
        var add = function (id, state, text, s) {
          var title = (MS.filter(function (m) { return m[0] === id; })[0] || [id, id])[1];
          out.push({ id: id, title: title, state: state, text: text, time: t(s) });
        };
        // Stations
        var picks = steps.filter(function (s) { return s.key === 'station_pick'; });
        var lastPick = picks[picks.length - 1];
        add('stations', picks.length >= (counts.stations || 1) ? 'done' : picks.length ? 'active' : done ? 'fail' : 'wait',
          picks.length + '/' + (counts.stations || '?') + (lastPick ? ' · ' + lastPick.label : ''), lastPick);
        // Wokwi
        var cmd = S.cmds[0];
        if (params.includeWokwi) {
          var sent = has('command_sent');
          add('command', sent ? 'done' : done ? 'fail' : 'wait', sent ? sent.label : 'Not sent yet', sent);
          var ack = has('wokwi_ack'), fallback = has('virtual_fallback') || has('wokwi_missing');
          var ackState = ack ? 'done' : fallback ? 'warn' : (cmd && (cmd.status === 'acked' || cmd.status === 'done')) ? 'done' : done ? 'fail' : sent ? 'active' : 'wait';
          add('ack', ackState, ack ? ack.label + (has('wokwi_done') ? ' · ' + has('wokwi_done').label : '') : fallback ? fallback.label : sent ? 'Waiting for the device to poll its commands' : '', ack || fallback);
        }
        var sc = has('seismoscope_reading');
        if (params.includeWokwi) add('scope', sc ? (sc.state === 'warn' ? 'warn' : 'done') : done ? 'fail' : 'wait', sc ? sc.label : 'Not received yet', sc);
        // Reports
        if (params.includeReports && counts.reports) {
          var rep = has('report');
          var d = rep ? rep.detail || {} : {};
          add('reports', rep && d.sent >= d.total ? 'done' : rep ? 'active' : done ? 'fail' : 'wait', rep ? rep.label : '0/' + counts.reports, rep);
        }
        var fu = has('fusion_done');
        add('fusion', fu ? 'done' : run.status === 'fusing' ? 'active' : done ? 'fail' : 'wait', fu ? fu.label : run.status === 'fusing' ? 'Correlating…' : 'Runs on every insert; final pass at the end', fu);
        var ev = last(function (s) { return /^event_/.test(s.key) || s.key === 'no_event'; });
        add('event', ev ? (ev.key === 'event_confirmed' ? 'done' : 'warn') : done ? 'fail' : 'wait', ev ? ev.label : '', ev);
        var ai = has('ai_summary');
        add('ai', ai ? (ai.state === 'warn' ? 'warn' : 'done') : done ? 'skip' : 'wait', ai ? (ai.detail && ai.detail.summary ? ai.detail.summary : ai.label) : '', ai);
        var al = last(function (s) { return /^alert_/.test(s.key); });
        add('alert', al ? (al.key === 'alert_exercise_pending' || al.state === 'wait' ? 'active' : al.state === 'fail' ? 'fail' : 'done') : done ? 'skip' : 'wait', al ? al.label : '', al);
        var fail = has('failed');
        if (fail) add('failed', 'fail', fail.label, fail);
        return out.map(function (m) {
          var bg = ICON_BG[m.state];
          return Object.assign(m, {
            icon: ICON[m.state],
            iconStyle: 'width: 22px; height: 22px; flex: none; border-radius: 50%; display: flex; align-items: center; justify-content: center; font-size: 12px; font-weight: 800; color: #FFFFFF; background: ' + bg + (m.state === 'active' ? '; box-shadow: 0 0 0 4px #FDE7DA' : ''),
            style: 'display: flex; align-items: flex-start; gap: 10px; padding: 8px 10px; border-radius: 12px; background: ' + (m.state === 'active' ? '#FFFFFF' : 'transparent') + (m.state === 'active' ? '; border: 1px solid #F2C9AE' : '; border: 1px solid transparent')
          });
        });
      }

      renderVals() {
        var self = this;
        var open = !!this.props.open;
        if (open) loadCfg();
        var cfg = S.cfg, f = S.form || {};
        var run = S.run, active = isActive(run);
        var staff = S.role === 'admin' || S.role === 'analyst';
        var dev = FakoLive.deviceStatus(S.device);
        var steps = run ? run.steps || [] : [];
        var cmd = S.cmds[0];
        var ackDue = cmd && cmd.fire_at ? Date.parse(cmd.fire_at) + 5000 : null;
        var waitingWokwi = active && cmd && cmd.status === 'pending' && !steps.some(function (s) { return s.key === 'virtual_fallback' || s.key === 'wokwi_ack'; });
        var pending = steps.filter(function (s) { return s.key === 'alert_exercise_pending'; }).pop();
        var approvedAlready = pending && steps.some(function (s) { return s.key === 'alert_exercise_sent' && s.detail && s.detail.kind === 'responder'; });

        return {
          open: open,
          close: function () { if (self.props.onClose) self.props.onClose(); },
          cfgError: S.cfgError, disabledServer: !!cfg && !cfg.enabled, notAllowed: S.role !== '' && !staff,
          showForm: !!cfg && !!S.form && staff,
          f: f,
          isReplay: f.scenario === 'replay_xb', isSynth: f.scenario === 'synthetic',
          replayStyle: seg(f.scenario === 'replay_xb'), synthStyle: seg(f.scenario === 'synthetic'),
          pickReplay: function () { self.set({ scenario: 'replay_xb' }); },
          pickSynth: function () { self.set({ scenario: 'synthetic' }); },
          xbEvents: (cfg ? cfg.xbEvents : []).map(function (x) {
            var q = Object.keys(x.pickQuality || {}).map(function (k) { return k.replace('XB_', '') + ' ' + x.pickQuality[k]; }).join(', ');
            return { label: x.eventRef.replace('xb_evt_', '') + ' · ' + x.stations.length + ' stations (' + q + ')', pick: function () { self.set({ xbEventRef: x.eventRef }); },
              style: seg(f.xbEventRef === x.eventRef) + '; text-align: left' };
          }),
          presets: (cfg ? Object.keys(cfg.presets) : []).map(function (k) {
            return { label: cfg.presets[k].label, pick: function () { self.set({ preset: k, epicenter: null }); }, style: seg(!f.epicenter && f.preset === k) };
          }),
          epicenterText: (function () { var e = plannedEpicenter(); return e ? e.label + ': ' + e.lat.toFixed(3) + '°N ' + e.lon.toFixed(3) + '°E' : ''; })(),
          levels: [2, 3, 4, 5].map(function (n) { return { n: n, pick: function () { self.set({ level: n }); }, style: seg(f.level === n) + '; min-width: 40px' }; }),
          fakes: [0, 0.1, 0.15, 0.25].map(function (v) { return { label: Math.round(v * 100) + '%', pick: function () { self.set({ fakeRatio: v }); }, style: seg(Math.abs((f.fakeRatio || 0) - v) < 1e-6) }; }),
          setCount: function (e) { var n = parseInt(e.target.value, 10); S.form.nReports = isNaN(n) ? 0 : Math.max(0, Math.min(40, n)); },
          toggleWokwi: function () { self.set({ includeWokwi: !f.includeWokwi }); },
          toggleVirtual: function () { self.set({ allowVirtual: !f.allowVirtual }); },
          toggleReports: function () { self.set({ includeReports: !f.includeReports }); },
          wokwiSw: sw(!!f.includeWokwi), virtualSw: sw(!!f.allowVirtual), reportsSw: sw(!!f.includeReports),
          wokwiCode: FakoLive.WOKWI, deviceLabel: dev.label, deviceStyle: dev.style,
          deviceQueue: S.device && S.device.buffered_count != null ? S.device.buffered_count : '—',
          deviceSeen: S.device && S.device.last_seen ? FakoApi.ago(S.device.last_seen) : 'never',
          startError: this.state.startError,
          startDisabled: active || this.state.starting || !cfg || !cfg.enabled,
          startLabel: active ? 'A run is in progress…' : this.state.starting ? 'Starting…' : 'Start',
          startStyle: 'min-height: 46px; border: 0; border-radius: 12px; font-family: inherit; font-size: 15px; font-weight: 800; color: #FFFFFF; cursor: pointer; background: ' + (active || this.state.starting ? '#D8B8A4' : '#C9480E'),
          startRun: function () {
            if (active || self.state.starting) return;
            var body = Object.assign({}, S.form);
            if (body.scenario !== 'synthetic') { delete body.epicenter; }
            self.setState({ starting: true, startError: '' });
            FakoApi.fn('simulation-start', body).then(function (r) {
              FakoApi.toast('Run ' + r.code + ' started');
              return refresh();
            }).catch(function (e) { self.setState({ startError: e.message }); })
              .then(function () { self.setState({ starting: false }); });
          },
          hasRun: !!run, run: run || {},
          runStatus: run ? (active ? run.status : run.status === 'done' ? 'finished' : run.status) : '',
          runStatusStyle: FakoLive.statusStyle(run && run.status === 'failed' ? 'rejected' : active ? 'review' : 'linked'),
          elapsed: elapsed(run),
          milestones: run ? this.milestones(run) : [],
          waitingWokwi: !!waitingWokwi,
          waitText: ackDue ? (Date.now() < ackDue ? 'The command fires at ' + FakoApi.time(cmd.fire_at, true) + '; fallback in ' + Math.max(0, Math.round((ackDue - Date.now()) / 1000)) + ' s.' : 'Past the deadline; the backend decides now.') : '',
          canApprove: !!pending && !approvedAlready && staff,
          approve: function () {
            if (!pending || !pending.detail) return;
            FakoApi.rpc('approve_alert', { p_id: pending.detail.alertId }).then(function () { FakoApi.toast('Exercise alert approved'); refresh(); })
              .catch(function (e) { FakoApi.toast(e.message, 'error'); });
          },
          hasEvent: !!(run && run.event_id), eventHref: run && run.event_id ? 'events.html?id=' + run.event_id : '#',
          stepCount: steps.length,
          steps: steps.slice().reverse().map(function (s) { return { time: FakoApi.time(s.t, true), label: s.label }; }),
          isAdmin: S.role === 'admin',
          resetDisabled: active || this.state.resetting,
          reset: function () {
            if (active || self.state.resetting) return;
            if (!window.confirm('Delete ALL simulation data (runs, simulated readings, reports, events and exercise alerts)? Real data is not touched.')) return;
            self.setState({ resetting: true });
            FakoApi.fn('simulation-reset', { all: true }).then(function (r) {
              var d = r.deleted || {};
              FakoApi.toast('Deleted ' + (d.runs || 0) + ' run(s), ' + (d.events || 0) + ' event(s), ' + (d.reports || 0) + ' report(s), ' + ((d.stationReadings || 0) + (d.seismoscopeReadings || 0)) + ' reading(s)');
              return refresh();
            }).catch(function (e) { FakoApi.toast(e.message, 'error'); })
              .then(function () { self.setState({ resetting: false }); });
          }
        };
      }
    }
    return Panel;
  })());
})();
