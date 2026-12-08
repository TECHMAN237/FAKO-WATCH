// POST /simulation-stop { runId? } — admin or analyst. Stops the active simulation run (or the given one, if active).
//   1. stop_simulation_run(): status 'stopping' + stopped_by/stopped_at, the Wokwi command expired, automatic exercise
//      alerts not sent yet cancelled, step 'stop_requested'. simulation-start's background loop re-reads the status
//      before every step and exits; no new data is injected after this point.
//   2. In the background: one final fusion pass over the run's window, one final AI analysis of the run's event
//      (stored in ai_analyses, then the recommendation engine runs), step 'final_analysis'.
//   3. finish_simulation_run(): status 'stopped', finished_at, step 'stopped_by_user' ("Stopped by <name> at <time>").
// Data already ingested is kept (tagged SIM); "Reset simulation data" removes it.
import { serve, json, readJson, HttpError } from '../_shared/http.ts';
import { db, requireUser, rpc } from '../_shared/db.ts';
import { callFunction } from '../_shared/internal.ts';

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void } | undefined;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ACTIVE = ['starting', 'running', 'fusing'];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, Math.max(0, ms)));

async function step(runId: string, key: string, label: string, detail: Record<string, unknown> = {}, state: 'ok' | 'wait' | 'warn' | 'fail' = 'ok') {
  await rpc('sim_step', { p_run: runId, p_key: key, p_label: label, p_detail: detail, p_state: state }).catch((e) => console.error('sim_step', e));
}

async function finalize(runId: string, code: string, by: string, originIso: string | null) {
  // The start function's loop checks the status at least every second: give an in-flight step time to land.
  await sleep(1500);
  const origin = originIso ? Date.parse(originIso) : Date.now();
  const from = new Date(origin - 15 * 60_000).toISOString(), to = new Date(origin + 15 * 60_000).toISOString();
  // deno-lint-ignore no-explicit-any
  let fusion: any = null;
  for (let i = 0; i < 12; i++) {
    fusion = await callFunction('fusion-run', { from, to, reason: `simulation_stop:${code}` }).catch((e) => ({ error: String(e) }));
    if (!fusion?.skipped) break;
    await sleep(1500);
  }
  const { data: evs } = await db().from('events').select('id, code, station_count, seismoscope_count, linked_report_count').eq('run_id', runId);
  const main = (evs ?? []).sort((a, b) => (b.station_count + b.seismoscope_count + b.linked_report_count) - (a.station_count + a.seismoscope_count + a.linked_report_count))[0];
  let criteria: Record<string, any> | null = null;
  if (main) {
    await db().from('simulation_runs').update({ event_id: main.id }).eq('id', runId);
    // Final analysis: always runs (no 5 s gap), stored in ai_analyses; the recommendation engine runs after it.
    const ai = await callFunction('explain-event', { eventId: main.id, force: true, final: true, trigger: 'final' }).catch((e) => ({ error: String(e) }));
    criteria = await rpc<Record<string, any>>('recommendation_criteria', { p_event: main.id }).catch(() => null);
    await step(runId, 'final_analysis',
      `Final analysis of ${main.code}: ${criteria?.analyses ?? '?'} analyses · ${criteria?.latestConfidence ?? '?'}% (engine) · agreement ${criteria ? Math.round(criteria.agreement * 100) : '?'}% · recommendation ${criteria?.ready ? 'ready (Alerts page)' : 'not yet'}`,
      { eventId: main.id, source: ai?.source ?? null, error: ai?.error ?? null, criteria }, ai?.error ? 'warn' : 'ok');
  } else {
    await step(runId, 'final_analysis', 'No event from this run yet: nothing to analyse', { fusion }, 'warn');
  }
  const [{ count: picks }, { count: scopes }, { count: reports }] = await Promise.all([
    db().from('seismic_readings').select('id', { count: 'exact', head: true }).eq('run_id', runId),
    db().from('seismoscope_readings').select('id', { count: 'exact', head: true }).eq('run_id', runId),
    db().from('reports').select('id', { count: 'exact', head: true }).eq('run_id', runId),
  ]);
  await rpc('finish_simulation_run', { p_run: runId, p_by: by, p_summary: {
    stopped: true, stationReadings: picks ?? 0, seismoscopeReadings: scopes ?? 0, reports: reports ?? 0, eventId: main?.id ?? null, eventCode: main?.code ?? null,
    analyses: criteria?.analyses ?? 0, recommendationReady: !!criteria?.ready,
  } });
}

serve(async (req) => {
  if (req.method !== 'POST') throw new HttpError(405, 'method_not_allowed');
  const user = await requireUser(req, ['admin', 'analyst']);
  const b = (await readJson(req) ?? {}) as { runId?: unknown };
  if (b.runId !== undefined && b.runId !== null && !(typeof b.runId === 'string' && UUID.test(b.runId))) {
    throw new HttpError(400, 'validation_failed', [{ field: 'runId', message: 'a run id, or nothing for the active run' }]);
  }
  let q = db().from('simulation_runs').select('id, code').in('status', ACTIVE);
  if (typeof b.runId === 'string') q = q.eq('id', b.runId);
  const { data: runs, error } = await q.order('created_at', { ascending: false }).limit(1);
  if (error) throw new Error(error.message);
  const run = runs?.[0];
  if (!run) throw new HttpError(409, 'not_running', undefined, 'No simulation is running.');

  const by = user.email ?? user.role;
  const r = await rpc<Record<string, unknown>>('stop_simulation_run', { p_run: run.id, p_by: by, p_user: user.id });
  if (!r?.stopped) throw new HttpError(409, 'not_running', undefined, `${run.code} has already finished.`);
  await rpc('audit', { p_action: 'simulation_stopped', p_target_type: 'simulation_run', p_target: run.id, p_actor: user.id, p_details: { code: run.code } }).catch(() => undefined);

  const work = finalize(run.id, run.code, by, (r.origin as string) ?? null).catch(async (e) => {
    console.error('simulation-stop finalize', run.code, e);
    await step(run.id, 'final_analysis', `Final pass failed: ${e instanceof Error ? e.message : String(e)}`, {}, 'warn');
    await rpc('finish_simulation_run', { p_run: run.id, p_by: by, p_summary: { stopped: true, finalizeError: true } }).catch(() => undefined);
  });
  if (typeof EdgeRuntime !== 'undefined') EdgeRuntime.waitUntil(work); else await work;
  console.log('simulation-stop', run.code, by, JSON.stringify(r));
  return json({ ok: true, runId: run.id, code: run.code, status: 'stopping', commandsExpired: r.commandsExpired, alertsCancelled: r.alertsCancelled }, 202);
});
