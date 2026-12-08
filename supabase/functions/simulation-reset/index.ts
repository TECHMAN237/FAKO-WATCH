// POST /simulation-reset { runId } | { all: true } — admin only.
// Deletes what simulation runs created (rows tagged with a run_id, and for "all" also rows whose provenance can only
// be simulated: wokwi, virtual, simulated_report, synthetic_physics_based). Real data is never selected.
// Refuses while a run is in progress. SQL: reset_simulation_runs() (migration 20261208090000).
import { serve, json, readJson, HttpError } from '../_shared/http.ts';
import { db, requireUser, rpc } from '../_shared/db.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

serve(async (req) => {
  if (req.method !== 'POST') throw new HttpError(405, 'method_not_allowed');
  const user = await requireUser(req, ['admin']);
  const b = (await readJson(req) ?? {}) as { runId?: string; all?: boolean };
  if (!b.all && !(typeof b.runId === 'string' && UUID.test(b.runId))) {
    throw new HttpError(400, 'validation_failed', [{ field: 'runId', message: 'a run id, or { "all": true }' }]);
  }
  const { data: active } = await db().from('simulation_runs').select('id, code, created_at').in('status', ['starting', 'running', 'fusing', 'stopping'])
    .gt('created_at', new Date(Date.now() - 3 * 60_000).toISOString());
  if (active?.length && (b.all || active.some((r) => r.id === b.runId))) {
    throw new HttpError(409, 'simulation_running', undefined, `${active[0].code} is still running. Reset when it has finished.`);
  }
  const deleted = await rpc<Record<string, number>>('reset_simulation_runs', { p_run: b.all ? null : b.runId });
  console.log('simulation-reset', user.email, b.all ? 'all' : b.runId, JSON.stringify(deleted));
  return json({ ok: true, scope: b.all ? 'all' : b.runId, deleted });
});
