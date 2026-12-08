// Starts a simulation run through the real backend (simulation-start), exactly like the dashboard's "Run simulation"
// button, then prints the run's steps as the backend writes them. Signs in with FAKO_ADMIN_EMAIL / FAKO_ADMIN_PASSWORD.
// Usage:
//   bun scripts/run_simulation.ts [--scenario synthetic|replay_xb] [--preset east_flank|summit|north_west] [--level 3]
//                                 [--lat 4.19 --lon 9.21] [--xb xb_evt_20060215T003653] [--reports 20] [--fakes 0.15]
//                                 [--no-wokwi] [--no-virtual] [--no-reports] [--check] [--stop-after <seconds>]
//   bun scripts/run_simulation.ts --stop [--run <id>]      stops the active run (simulation-stop), like the dashboard's Stop
//   bun scripts/run_simulation.ts --reset [--run <id>]     deletes simulation data (all runs, or one)
// --check exits 1 unless the run finishes with a confirmed event (synthetic) or an event at all (replay).
// --stop-after N stops the run N seconds after it started; with --check it exits 1 unless the run ends 'stopped'
// and at most one step (a task already under way) is written by the run after the stop; the database's own late steps
// (device acks, an alert already being delivered) are listed, not counted.
import { adminToken, arg, FN, flag, log, PUBLISHABLE_KEY, sleep, SUPABASE_URL } from './lib.ts';

async function fn(name: string, body: unknown, method = 'POST') {
  const res = await fetch(`${FN}/${name}`, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await adminToken()}` }, body: method === 'GET' ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json: any = null; try { json = JSON.parse(text); } catch { /* text */ }
  if (!res.ok) throw new Error(`${name} → ${res.status}: ${json?.error?.message ?? text.slice(0, 200)}`);
  return json;
}

/** The run row; on a network hiccup keeps the previous one (the loop retries every second). */
async function getRun(id: string, prev: any = null) {
  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/simulation_runs?id=eq.${id}&select=*`, { headers: { apikey: PUBLISHABLE_KEY, Authorization: `Bearer ${await adminToken()}` }, signal: AbortSignal.timeout(10_000) });
    const rows = await res.json();
    return rows[0] ?? prev;
  } catch (e) {
    log(`(network) run not read, retrying: ${e instanceof Error ? e.message : String(e)}`);
    return prev;
  }
}

/** Source rows of the run stored after the stop (the database drops them; must be 0). Null when not readable. */
async function rowsAfterStop(runId: string, stoppedAt: string): Promise<number | null> {
  let total = 0;
  for (const t of ['seismic_readings', 'seismoscope_readings', 'reports']) {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/${t}?run_id=eq.${runId}&created_at=gt.${encodeURIComponent(stoppedAt)}&select=id`,
      { headers: { apikey: PUBLISHABLE_KEY, Authorization: `Bearer ${await adminToken()}`, Prefer: 'count=exact', Range: '0-0' }, signal: AbortSignal.timeout(10_000) }).catch(() => null);
    const n = Number(res?.headers.get('content-range')?.split('/')[1]);
    if (!res || !res.ok && res.status !== 416 || Number.isNaN(n)) return null;
    total += n;
  }
  return total;
}

if (flag('reset')) {
  const run = arg('run');
  log('reset:', JSON.stringify(await fn('simulation-reset', run ? { runId: run } : { all: true })));
  process.exit(0);
}
if (flag('stop')) {
  const run = arg('run');
  log('stop:', JSON.stringify(await fn('simulation-stop', run ? { runId: run } : {})));
  process.exit(0);
}
const stopAfterS = arg('stop-after') ? Number(arg('stop-after')) : null;

const body = {
  scenario: arg('scenario', 'synthetic'), preset: arg('preset', 'east_flank'), level: Number(arg('level', '3')),
  ...(arg('lat') && arg('lon') ? { epicenter: { lat: Number(arg('lat')), lon: Number(arg('lon')) } } : {}),
  ...(arg('xb') ? { xbEventRef: arg('xb') } : {}),
  includeWokwi: !flag('no-wokwi'), allowVirtual: !flag('no-virtual'), includeReports: !flag('no-reports'),
  nReports: Number(arg('reports', '20')), fakeRatio: Number(arg('fakes', '0.15')),
};
const started = await fn('simulation-start', body);
log(`started ${started.code} (${started.runId}) · origin ${started.originTime} · ${started.stations} stations, ${started.reports} reports` +
  (started.wokwi ? ` · Wokwi ${started.wokwi.device} fires ${started.wokwi.fireAt} at ${started.wokwi.amplitudeG} g` : ''));

let seen = 0, run: any = null, endedAt = 0, stopSent = false;
const t0 = Date.now();
while (Date.now() - t0 < 240_000) {
  run = await getRun(started.runId, run);
  for (const s of (run?.steps ?? []).slice(seen)) log(`${s.state === 'ok' ? '✓' : s.state === 'warn' ? '!' : s.state === 'fail' ? '✕' : '…'} ${s.label}`);
  seen = run?.steps?.length ?? seen;
  if (stopAfterS !== null && !stopSent && Date.now() - t0 >= stopAfterS * 1000) {
    stopSent = true;
    log('stopping:', JSON.stringify(await fn('simulation-stop', { runId: started.runId })));
  }
  // Keep listening a few seconds after the end: send-alert logs the exercise delivery when the SMS are out.
  if (run && ['done', 'failed', 'stopped'].includes(run.status)) { endedAt ||= Date.now(); if (Date.now() - endedAt > 10_000) break; }
  await sleep(1000);
}
log(`run ${run?.status} · summary ${JSON.stringify(run?.summary)}`);
// The AI-recommended alert for the run's event: criteria (deterministic SQL) and the recommendation, if any.
const eventId = run?.event_id ?? run?.summary?.eventId;
if (eventId) {
  try {
    const h = { apikey: PUBLISHABLE_KEY, Authorization: `Bearer ${await adminToken()}`, 'Content-Type': 'application/json' };
    const c = await (await fetch(`${SUPABASE_URL}/rest/v1/rpc/recommendation_criteria`, { method: 'POST', headers: h, body: JSON.stringify({ p_event: eventId }), signal: AbortSignal.timeout(10_000) })).json();
    const rec = (await (await fetch(`${SUPABASE_URL}/rest/v1/alert_recommendations?event_id=eq.${eventId}&select=status,created_at`, { headers: h, signal: AbortSignal.timeout(10_000) })).json())[0];
    log(`analyses ${c?.analyses} · latest ${c?.latestConfidence}% · agreement ${Math.round((c?.agreement ?? 0) * 100)}% · criteria ${c?.ready ? 'met now' : 'not met now'} · recommendation ${rec ? `${rec.status} (created ${rec.created_at.slice(11, 19)})` : 'none'}`);
    (c?.checks ?? []).forEach((k: any) => log(`  ${k.ok ? '✓' : '✗'} ${k.label}`));
  } catch (e) { log(`(recommendation not read: ${e instanceof Error ? e.message : String(e)})`); }
}
if (flag('check') && stopAfterS !== null) {
  // After "Stop requested": the final fusion and the final analysis; the run loop itself adds at most one step (a task
  // already under way), and the database stores no new picks, readings or reports of the run (halted-run guard).
  const steps: any[] = run?.steps ?? [];
  const at = steps.findIndex((s) => s.key === 'stop_requested' || s.key === 'stopped');
  const late = at < 0 ? [] : steps.slice(at + 1);
  const fromRun = late.filter((s) => ['station_pick', 'report', 'virtual_fallback', 'command_sent', 'scenario'].includes(s.key));
  late.forEach((s) => log(`  after the stop: ${s.key} · ${s.label}`));
  const rows = run?.stopped_at ? await rowsAfterStop(started.runId, run.stopped_at) : null;
  const finalAnalysis = steps.some((s) => s.key === 'final_analysis');
  const ok = run?.status === 'stopped' && at >= 0 && !!run.finished_at && fromRun.length <= 1 && rows === 0 && finalAnalysis;
  log(ok ? 'CHECK PASS' : `CHECK FAIL (status ${run?.status}, stop step ${at >= 0}, final analysis ${finalAnalysis}, rows stored after the stop: ${rows ?? 'unknown'}, run steps after the stop: ${fromRun.map((s) => s.key).join(', ') || 'none'})`);
  process.exit(ok ? 0 : 1);
}
if (flag('check')) {
  const ok = run?.status === 'done' && (body.scenario === 'replay_xb' ? !!run.summary?.eventId : run.summary?.status === 'confirmed');
  log(ok ? 'CHECK PASS' : 'CHECK FAIL');
  process.exit(ok ? 0 : 1);
}
