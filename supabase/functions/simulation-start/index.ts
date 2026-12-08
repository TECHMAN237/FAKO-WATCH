// POST /simulation-start — runs one scenario through the REAL backend (admin or analyst; SIMULATION_ENABLED=true).
//   1. creates the run (one at a time) and returns 202 { runId, code } at once; the rest runs in the background;
//   2. sends a "shake" command to the Wokwi seismoscope FKO-SC01, timed to the expected S arrival;
//   3. replays station readings in real time through the ingest-station code (stations.ts), tagged with run_id
//      (replay_xb: the real archived events are read from the seismic_replay_events table, no local file);
//   4. if the Wokwi device has not picked the command up 5 s after it should fire (or sent nothing 20 s after), and
//      the fallback is allowed, stores a "virtual" seismoscope reading, clearly labelled;
//   5. sends eyewitness reports through the submit-report logic (validation, dedup, trust), fakes included;
//   6. calls fusion-run and explain-event; alert evaluation runs as usual, and the database marks every alert on a
//      simulated event as an exercise (test recipients only, see _shared/exercise.ts).
// Every step is appended to simulation_runs.steps, which the dashboard follows with Realtime.
// A run can be stopped from the dashboard (simulation-stop sets status 'stopped'): the background work re-reads the
// status before every step (and every second while it waits) and ends there, without overwriting 'stopped'.
// GET /simulation-start → presets, XB events and defaults for the dashboard panel.
import { serve, json, readJson, HttpError, env } from '../_shared/http.ts';
import { db, requireUser, rpc } from '../_shared/db.ts';
import { buildPlan, DEFAULT_PARAMS, normalizeParams, PRESETS, ReplaySeed, SimParams, SimPlan, WOKWI_DEVICE, xbEvents } from '../_shared/simplan.ts';
import { loadReplaySeed, REPLAY_SOURCE } from '../_shared/replay.ts';
import { ingestStationReadings, sensorByCode } from '../_shared/stations.ts';
import { ingestSeismoscopeReadings } from '../_shared/scopes.ts';
import { ingestReport } from '../_shared/ingest.ts';
import { normalizePhone } from '../_shared/phone.ts';
import { callFunction } from '../_shared/internal.ts';

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void } | undefined;

const STALE_RUN_MS = 3 * 60_000;
const ACK_GRACE_MS = 5_000;       // Wokwi must have picked the command up 5 s after fire_at
const READING_GRACE_MS = 20_000;  // …and sent its reading 20 s after fire_at
const ACTIVE = ['starting', 'running', 'fusing'];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, Math.max(0, ms)));
const hhmmss = (ms: number) => new Date(ms + 3600_000).toISOString().slice(11, 19); // Africa/Douala

/** Thrown when the run was stopped from the dashboard (simulation-stop): the background work ends quietly. */
class Stopped extends Error { constructor() { super('stopped'); } }
/** True when a stop was requested ('stopping': simulation-stop runs the final pass) or done, or the run was deleted
 *  by a reset. A failed read does not stop the run. */
async function isStopped(runId: string): Promise<boolean> {
  const { data, error } = await db().from('simulation_runs').select('status').eq('id', runId).maybeSingle();
  if (error) return false;
  return !data || data.status === 'stopping' || data.status === 'stopped';
}
async function checkStop(runId: string) { if (await isStopped(runId)) throw new Stopped(); }
/** Sleeps until `at`, checking every second whether the run was stopped. */
async function waitUntil(runId: string, at: number) {
  for (;;) {
    await checkStop(runId);
    const left = at - Date.now();
    if (left <= 0) return;
    await sleep(Math.min(left, 1000));
  }
}

async function step(runId: string, key: string, label: string, detail: Record<string, unknown> = {}, state: 'ok' | 'wait' | 'warn' | 'fail' = 'ok') {
  await rpc('sim_step', { p_run: runId, p_key: key, p_label: label, p_detail: detail, p_state: state }).catch((e) => console.error('sim_step', e));
}


serve(async (req) => {
  if (req.method === 'GET') {
    await requireUser(req, ['admin', 'analyst']);
    let replay: ReplaySeed | null = null, replayError: string | null = null;
    try { replay = await loadReplaySeed(); } catch (e) { replayError = e instanceof Error ? e.message : String(e); }
    return json({ enabled: env('SIMULATION_ENABLED') === 'true', defaults: DEFAULT_PARAMS, presets: PRESETS, xbEvents: xbEvents(replay),
      replay: { source: REPLAY_SOURCE, events: replay?.events.length ?? 0, stations: replay?.stations.length ?? 0, error: replayError }, wokwiDevice: WOKWI_DEVICE });
  }
  if (req.method !== 'POST') throw new HttpError(405, 'method_not_allowed');
  const user = await requireUser(req, ['admin', 'analyst']);
  if (env('SIMULATION_ENABLED') !== 'true') throw new HttpError(403, 'simulation_disabled', undefined, 'Simulations are turned off on this server (SIMULATION_ENABLED is not true).');

  const body = (await readJson(req) ?? {}) as Record<string, unknown>;
  // The real events for a replay come from the database (seismic_replay_events), never from a bundled file.
  const replay = body.scenario === 'replay_xb' ? await loadReplaySeed() : null;
  if (body.scenario === 'replay_xb' && !replay?.events.length) {
    throw new HttpError(409, 'replay_data_missing', undefined, `No real replay events in ${REPLAY_SOURCE}. Seed them with: bun scripts/seed_replay_events.ts`);
  }
  let params: SimParams;
  try { params = normalizeParams(body, replay); } catch (e) {
    if (e instanceof HttpError) throw e;
    throw new HttpError(400, 'validation_failed', [{ field: '(root)', message: e instanceof Error ? e.message : String(e) }]);
  }

  // A run that died (function killed, deploy…) must not block the next one forever.
  await db().from('simulation_runs').update({ status: 'failed', error: 'Timed out (no progress for 3 minutes).', finished_at: new Date().toISOString() })
    .in('status', [...ACTIVE, 'stopping']).lt('created_at', new Date(Date.now() - STALE_RUN_MS).toISOString());

  const id = crypto.randomUUID();
  const code = 'SIM-' + id.slice(0, 4).toUpperCase();
  const plan = buildPlan(params, Date.now(), id, undefined, undefined, replay);
  const { error } = await db().from('simulation_runs').insert({
    id, code, scenario: params.scenario, origin_time: new Date(plan.originMs).toISOString(), status: 'starting', started_by: user.id,
    params: { ...params, epicenter: plan.epicenter, level: plan.level, pgvAt10Km: plan.pgvAt10Km, xb: plan.xb,
      counts: { stations: plan.picks.length, reports: plan.reports.length, fakes: plan.reports.filter((r) => r.kind !== 'genuine').length } },
  });
  if (error) {
    if (error.code === '23505') throw new HttpError(409, 'simulation_running', undefined, 'A simulation is already running. Wait for it to finish.');
    throw new Error(error.message);
  }
  await step(id, 'started', `${code} started by ${user.email ?? user.role}`, { scenario: params.scenario, origin: new Date(plan.originMs).toISOString() });

  const work = execute(id, code, plan, params, user.id).catch(async (e) => {
    if (e instanceof Stopped || await isStopped(id)) { console.log('simulation', code, 'stopped from the dashboard'); return; }
    console.error('simulation', id, e);
    await step(id, 'failed', `Run failed: ${e instanceof Error ? e.message : String(e)}`, {}, 'fail');
    await db().from('simulation_runs').update({ status: 'failed', error: e instanceof Error ? e.message : String(e), finished_at: new Date().toISOString() })
      .eq('id', id).in('status', ACTIVE);
  });
  if (typeof EdgeRuntime !== 'undefined') EdgeRuntime.waitUntil(work); else await work;

  return json({
    runId: id, code, scenario: params.scenario, originTime: new Date(plan.originMs).toISOString(), epicenter: plan.epicenter, level: plan.level,
    stations: plan.picks.length, reports: plan.reports.length, wokwi: plan.scope ? { device: plan.scope.deviceCode, fireAt: new Date(plan.scope.expectedAt).toISOString(), amplitudeG: plan.scope.amplitudeG } : null,
  }, 202);
});

async function execute(runId: string, code: string, plan: SimPlan, p: SimParams, userId: string) {
  await db().from('simulation_runs').update({ status: 'running' }).eq('id', runId).eq('status', 'starting');
  await checkStop(runId);
  const ep = plan.epicenter;
  if (plan.scenario === 'replay_xb') {
    await step(runId, 'scenario', `Replay of real XB event ${plan.xb!.eventRef} from ${plan.xb!.source} (original origin ${plan.xb!.originalOrigin.slice(0, 19)}Z), re-timed to ${hhmmss(plan.originMs)}`,
      { ...plan.xb, epicentre: ep, note: 'Real archived picks and amplitudes, only the time is shifted. Micro-earthquake: not felt.' });
  } else {
    await step(runId, 'scenario', `Synthetic Level ${plan.level} event at ${ep.lat.toFixed(3)}, ${ep.lon.toFixed(3)}, depth ${ep.depthKm} km, origin ${hhmmss(plan.originMs)}`,
      { epicentre: ep, level: plan.level, pgvAt10Km: plan.pgvAt10Km, model: 'Vp 6.0 km/s, Vs 3.5 km/s, ±0.2 s pick noise, PGV ∝ 1/R' });
  }

  // ── Wokwi command ──
  let commandId: string | null = null;
  const scope = plan.scope;
  if (scope) {
    const fireAt = new Date(scope.expectedAt).toISOString();
    const params = { amplitude_g: scope.amplitudeG, duration_s: 3, freq_hz: 4, fire_at: fireAt, azimuth_deg: scope.azimuthDeg };
    const { data, error } = await db().from('device_commands').insert({ device_code: scope.deviceCode, run_id: runId, command: 'shake', params, fire_at: fireAt, created_by: userId }).select('id').single();
    if (error) throw new Error(error.message);
    commandId = data.id;
    await step(runId, 'command_sent', `Shake command sent to ${scope.deviceCode} (Wokwi): ${scope.amplitudeG} g at ${hhmmss(scope.expectedAt)}, ${scope.distanceKm} km from the source`,
      { commandId, ...params, physicalG: scope.physicalG, floorApplied: scope.floorApplied,
        note: scope.floorApplied ? `Amplitude raised to the ${scope.amplitudeG} g detection floor: the computed ground motion (${scope.physicalG} g) is too weak for the seismoscope.` : undefined }, 'wait');
  }

  // ── Timeline ──
  type Task = { at: number; run: () => Promise<void> };
  const tasks: Task[] = [];
  const total = plan.reports.length;
  let sentReports = 0;

  for (const pick of plan.picks) {
    tasks.push({ at: pick.due, run: async () => {
      await ingestStationReadings([pick.reading], (c) => sensorByCode(c, 'station'), { runId, provenance: pick.provenance });
      const r = pick.reading as { pArrival: string; sArrival?: string | null };
      await step(runId, 'station_pick', `Station ${pick.stationId}: ${pick.provenance === 'real_xb_2005_2007' ? 'real XB pick (replayed)' : 'synthetic pick'} P ${hhmmss(Date.parse(r.pArrival))}${r.sArrival ? `, S ${hhmmss(Date.parse(r.sArrival))}` : ''}`,
        { station: pick.stationId, provenance: pick.provenance, pArrival: r.pArrival, sArrival: r.sArrival ?? null });
    } });
  }

  if (scope && commandId) {
    const virtual = async (why: string) => {
      if (!p.allowVirtual) { await step(runId, 'wokwi_missing', `${why}; virtual fallback is off, no seismoscope reading for this run`, {}, 'warn'); return; }
      await db().from('device_commands').update({ status: 'expired' }).eq('id', commandId!).eq('status', 'pending');
      await step(runId, 'virtual_fallback', `${why}: storing a VIRTUAL stand-in reading for ${scope.deviceCode}`, { commandId }, 'warn');
      await ingestSeismoscopeReadings([{
        schemaVersion: '1.0', readingId: `virt-${runId.replace(/-/g, '').slice(0, 12)}`, regionId: 'fako', deviceId: scope.deviceCode, deviceType: 'low_cost_digital',
        recordedAt: new Date(scope.expectedAt).toISOString(), timeUncertaintyS: 1, peakDisplacementMm: scope.displacementMm,
        direction: { majorAxisAzimuthDeg: scope.azimuthDeg % 180, label: scope.direction }, source: 'simulator', buffered: false,
        firmware: 'virtual', peakAccelerationG: scope.amplitudeG, commandId, note: 'Backend stand-in: the Wokwi device did not answer in time.',
      }], (c) => sensorByCode(c, 'seismoscope'), { runId, provenance: 'virtual' });
    };
    tasks.push({ at: scope.expectedAt + ACK_GRACE_MS, run: async () => {
      const { data } = await db().from('device_commands').select('status').eq('id', commandId!).single();
      if (data?.status === 'pending') await virtual('Wokwi did not pick up the command 5 s after it was due (is the simulator running?)');
    } });
    tasks.push({ at: scope.expectedAt + READING_GRACE_MS, run: async () => {
      const { data: cmd } = await db().from('device_commands').select('status').eq('id', commandId!).single();
      if (cmd?.status === 'expired') return; // fallback already done
      const { count } = await db().from('seismoscope_readings').select('id', { count: 'exact', head: true }).eq('run_id', runId);
      if (!count) await virtual(`Wokwi took the command but sent no reading within ${READING_GRACE_MS / 1000} s`);
    } });
  }

  for (const r of plan.reports) {
    tasks.push({ at: r.due, run: async () => {
      const res = await ingestReport({
        channel: r.channel, e164: normalizePhone(r.phone)!, verification: r.channel === 'app' ? 'mock' : 'network', provenance: 'simulator',
        clientReportId: `${runId.replace(/-/g, '').slice(0, 12)}-${r.label}`.slice(0, 64), zoneId: r.zoneId, lat: null, lon: null,
        feltAtMs: r.feltAt, offsetMinutes: 60, sentAtMs: Date.now(), clientQueued: false, shaking: r.shaking, sounds: [], signs: [],
        freeText: null, rawText: r.channel === 'sms' ? `FAKO ${['none', 'light', 'moderate', 'strong', 'severe'].indexOf(r.shaking)} ${r.zoneId.toUpperCase()}` : null,
        durationS: null, language: 'en', runId,
      });
      await db().from('reports').update({ run_id: runId, provenance: 'simulated_report' }).eq('id', res.id);
      sentReports++;
      await step(runId, 'report', `Reports ${sentReports}/${total}: ${res.zoneName ?? r.zoneId}, "${r.shaking}" by ${r.channel}${r.kind !== 'genuine' ? ` (planted fake: ${r.kind.replace(/_/g, ' ')})` : ''} → ${res.status}`,
        { reportId: res.id, kind: r.kind, zoneId: r.zoneId, shaking: r.shaking, channel: r.channel, status: res.status, expect: r.expect, sent: sentReports, total });
    } });
  }

  tasks.sort((a, b) => a.at - b.at);
  for (const t of tasks) {
    await waitUntil(runId, t.at); // also the stop check before each pick, Wokwi check, fallback and report
    try { await t.run(); } catch (e) {
      // A stop during the step makes the database drop its row (halted-run guard): not a failure.
      if (await isStopped(runId)) throw new Stopped();
      await step(runId, 'warning', `A step failed: ${e instanceof Error ? e.message : String(e)}`, {}, 'warn');
    }
  }

  // ── Fusion, AI, alerts ──
  // Fusion already ran after every insert (and explained changed events with the AI); this final pass makes sure the
  // last reports are counted. Phase timings go to the function log.
  await checkStop(runId);
  const tFusion = Date.now();
  console.log('simulation', code, 'tasks done', Math.round((tFusion - plan.originMs) / 1000) + p.leadS, 's after start');
  await db().from('simulation_runs').update({ status: 'fusing' }).eq('id', runId).eq('status', 'running');
  const from = new Date(plan.originMs - 15 * 60_000).toISOString(), to = new Date(plan.originMs + 15 * 60_000).toISOString();
  let fusion: any = null;
  for (let i = 0; i < 12; i++) {
    await checkStop(runId);
    fusion = await callFunction('fusion-run', { from, to, reason: `simulation:${code}` });
    if (!fusion?.skipped) break;
    await sleep(1500);
  }
  console.log('simulation', code, 'final fusion pass', Date.now() - tFusion, 'ms');
  await checkStop(runId);
  const { data: evs } = await db().from('events').select('id, code, status, level, confidence, classification, station_count, seismoscope_count, linked_report_count, score_breakdown, radius_km, provisional')
    .eq('run_id', runId);
  const events = (evs ?? []).sort((a, b) => (b.station_count + b.seismoscope_count + b.linked_report_count) - (a.station_count + a.seismoscope_count + a.linked_report_count));
  await step(runId, 'fusion_done', `Fusion engine: ${events.length} event(s) from this run${fusion?.skipped ? ' (engine busy, results from the last pass)' : ''}`, { fusion: fusion ? { events: fusion.events, changed: fusion.changed, ms: fusion.ms } : null });
  // What the checks and the fusion engine made of the reports (planted fakes end up duplicate or under review).
  if (plan.reports.length) {
    const { data: reps } = await db().from('reports').select('status').eq('run_id', runId);
    const tally: Record<string, number> = {};
    for (const r of reps ?? []) tally[r.status] = (tally[r.status] ?? 0) + 1;
    const parts = [['linked', 'linked'], ['review', 'under review'], ['duplicate', 'duplicate'], ['rejected', 'rejected'], ['pending', 'pending']]
      .filter(([k]) => tally[k]).map(([k, label]) => `${tally[k]} ${label}`);
    await step(runId, 'reports_checked', `Reports after fusion: ${parts.join(' · ') || 'none'}`, tally);
  }
  const main = events[0];
  if (!main) {
    await step(runId, 'no_event', 'No event was created from this run', {}, 'warn');
  } else {
    await db().from('simulation_runs').update({ event_id: main.id }).eq('id', runId);
    await step(runId, `event_${main.status}`, `Event ${main.code} ${main.status}: Level ${main.level}, confidence ${main.confidence}% (${main.classification?.replace('_', ' ')}${main.provisional ? ', provisional' : ''})`,
      { eventId: main.id, ...main }, main.status === 'confirmed' ? 'ok' : 'warn');
    // The AI summary (fresh for the final state; usually already written by a fusion pass) and the alert delivery
    // are independent: wait for both at once.
    const tEnd = Date.now();
    // Never rejects; writes nothing on a run stopped meanwhile.
    const aiDone = (async () => {
      try {
        // The run's final analysis (as after a Stop): the AI re-reads the event's final state once more.
        const ai = await callFunction('explain-event', { eventId: main.id, force: true, final: true, trigger: 'final' });
        if (!(await isStopped(runId))) await step(runId, 'ai_summary', `AI summary ready (${ai?.source ?? 'n/a'})`, { summary: ai?.summary ?? null, source: ai?.source ?? null });
      } catch (e) {
        if (!(await isStopped(runId))) await step(runId, 'ai_summary', `AI summary failed: ${e instanceof Error ? e.message : String(e)}`, {}, 'warn');
      }
      console.log('simulation', code, 'explain-event', Date.now() - tEnd, 'ms');
    })();
    // Alerts were evaluated by fusion; exercise alerts are delivered by send-alert (pg_net), which claims the alert
    // ("sent") BEFORE texting, then logs its own "alert_exercise_sent" step with the counts. Wait for that step.
    let alerts: any[] = [];
    let delivered = new Set<string>();
    for (let i = 0; i < 12; i++) {
      await checkStop(runId);
      const [{ data, error: aErr }, { data: runRow }] = await Promise.all([
        db().from('alerts').select('id, kind, level, status, exercise, recipients, delivered').eq('event_id', main.id),
        db().from('simulation_runs').select('steps').eq('id', runId).single(),
      ]);
      if (aErr) console.error('simulation alerts', aErr.message);
      alerts = data ?? [];
      delivered = new Set(((runRow?.steps ?? []) as any[]).filter((s) => s.key === 'alert_exercise_sent').map((s) => s.detail?.alertId));
      if (alerts.every((a) => ['pending_approval', 'cancelled', 'failed'].includes(a.status) || (a.status === 'sent' && delivered.has(a.id)))) break;
      await sleep(1500);
    }
    console.log('simulation', code, 'alert wait', Date.now() - tEnd, 'ms', JSON.stringify(alerts.map((a) => [a.kind, a.status, delivered.has(a.id)])));
    await aiDone;
    await checkStop(runId);
    if (!alerts.length) {
      const { data: modeRow } = await db().from('alert_rules').select('mode').eq('active', true).order('updated_at', { ascending: false }).limit(1).maybeSingle();
      const why = main.classification === 'instrumental_only' ? 'instrument-only event (nobody felt it): never an automatic alert'
        : main.level < 3 ? `Level ${main.level} is below the alert threshold`
        : (modeRow?.mode ?? 'ai_recommended') === 'ai_recommended' ? 'AI-recommended mode: a person reviews the recommendation and sends it (Alerts page)'
        : 'the alert rule did not ask for one';
      await step(runId, 'alert_none', `No automatic alert: ${why}`, {}, 'ok');
    }
    // "Queued" steps come from the database (alerts_sim_queued trigger) the moment each alert row exists.
    for (const a of alerts) {
      if (a.status === 'pending_approval') {
        await step(runId, 'alert_exercise_pending', `[EXERCISE] Level ${a.level} alert waiting for analyst approval (Alerts page)`, { alertId: a.id, kind: a.kind }, 'wait');
      } else if ((a.kind === 'alert' || a.kind === 'responder_pending') && !delivered.has(a.id)) {
        // Delivered alerts already have their own step (with recipient counts) from send-alert.
        await step(runId, 'alert_exercise_delivering', a.status === 'failed'
          ? `[EXERCISE] ${a.kind.replace('_', ' ')} Level ${a.level}: delivery failed`
          : `[EXERCISE] ${a.kind.replace('_', ' ')} Level ${a.level}: delivery to test recipients in progress`,
          { alertId: a.id, kind: a.kind, status: a.status, exercise: a.exercise }, a.status === 'failed' ? 'fail' : 'wait');
      }
    }
  }

  const tSummary = Date.now();
  const [{ count: picks }, { count: scopes }, { count: reports }] = await Promise.all([
    db().from('seismic_readings').select('id', { count: 'exact', head: true }).eq('run_id', runId),
    db().from('seismoscope_readings').select('id', { count: 'exact', head: true }).eq('run_id', runId),
    db().from('reports').select('id', { count: 'exact', head: true }).eq('run_id', runId),
  ]);
  const { data: scopeRow } = await db().from('seismoscope_readings').select('provenance').eq('run_id', runId).limit(1).maybeSingle();
  // Only an active run becomes 'done': a stop that arrived during the last phase is kept.
  const { data: finished } = await db().from('simulation_runs').update({
    status: 'done', finished_at: new Date().toISOString(),
    summary: { stationReadings: picks ?? 0, seismoscopeReadings: scopes ?? 0, seismoscopeSource: scopeRow?.provenance ?? null, reports: reports ?? 0,
      events: events.length, eventId: main?.id ?? null, eventCode: main?.code ?? null, status: main?.status ?? null, level: main?.level ?? null, confidence: main?.confidence ?? null },
  }).eq('id', runId).in('status', ACTIVE).select('id');
  if (!finished?.length) throw new Stopped();
  console.log('simulation', code, 'summary written', Date.now() - tSummary, 'ms');
  await step(runId, 'done', `${code} finished in ${Math.round((Date.now() - plan.originMs + p.leadS * 1000) / 1000)} s`);
}
