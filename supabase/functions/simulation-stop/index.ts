// POST /simulation-stop { runId? } — admin or analyst. Stops the active simulation run (or the given one, if active).
// SQL stop_simulation_run() (migration 20261208150000): status 'stopped' + finished_at, the Wokwi shake command
// expired, the run's [EXERCISE] alerts not delivered yet cancelled, one 'stopped' step on the timeline.
// simulation-start's background work re-reads the status before each step and ends there. What the run already
// created stays in place (tagged SIM); "Reset simulation data" removes it.
import { serve, json, readJson, HttpError } from '../_shared/http.ts';
import { db, requireUser, rpc } from '../_shared/db.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ACTIVE = ['starting', 'running', 'fusing'];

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

  const r = await rpc<Record<string, unknown>>('stop_simulation_run', { p_run: run.id, p_by: user.email ?? user.role });
  if (!r?.stopped) throw new HttpError(409, 'not_running', undefined, `${run.code} has already finished.`);
  console.log('simulation-stop', run.code, user.email ?? user.role, JSON.stringify(r));
  return json({ ok: true, runId: run.id, code: run.code, commandsExpired: r.commandsExpired, alertsCancelled: r.alertsCancelled, alertsAlreadySent: r.alertsAlreadySent });
});
