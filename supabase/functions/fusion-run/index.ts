// POST /fusion-run — re-correlates a time window (pg_net after each insert, pg_cron every 10 s, or an analyst).
// Idempotent: the same data gives the same events; a lock prevents overlapping runs.
import { serve, json, readJson } from '../_shared/http.ts';
import { requireInternalOrUser } from '../_shared/db.ts';
import { runFusionWindow } from '../_shared/pipeline.ts';

serve(async (req) => {
  await requireInternalOrUser(req, ['admin', 'analyst']);
  const b = (req.method === 'POST' ? await readJson(req).catch(() => ({})) : {}) as { from?: string; to?: string; reason?: string };
  const to = b.to ?? new Date(Date.now() + 5 * 60_000).toISOString();
  const from = b.from ?? new Date(Date.now() - 2 * 3600_000).toISOString();
  return json(await runFusionWindow(from, to, b.reason ?? 'manual'));
});
