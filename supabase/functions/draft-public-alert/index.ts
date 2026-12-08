// POST /draft-public-alert { eventId, zones?: zoneIds[] } — DRAFT_PUBLIC_ALERT for the Alerts page composer:
// title, body, SMS (≤ 160 chars) and safety tips in English and French. Never sent automatically: an analyst
// edits and sends it (requires_human_approval is always true). Simulations always start with "[EXERCISE]".
import { serve, json, readJson, HttpError } from '../_shared/http.ts';
import { db, requireUser } from '../_shared/db.ts';
import { runTask } from '../_shared/ai/index.ts';
import { loadEventContext } from '../_shared/ai/context-loader.ts';
import type { DraftPublicAlertOut } from '../_shared/ai/schemas.ts';

serve(async (req) => {
  await requireUser(req, ['admin', 'analyst']);
  const b = await readJson(req) as { eventId?: string; zones?: string[] };
  if (!b.eventId) throw new HttpError(400, 'validation_failed', [{ field: 'eventId', message: 'required' }]);
  const { data: zones } = await db().from('zones').select('id, name');
  const names = (b.zones ?? []).map((z) => zones?.find((x) => x.id === z)?.name ?? z);
  const ctx = await loadEventContext(b.eventId, { targetZones: names.length ? names : undefined });
  if (!ctx) throw new HttpError(404, 'not_found');
  const r = await runTask<DraftPublicAlertOut>('DRAFT_PUBLIC_ALERT', { context: ctx, audience: 'public', timeoutMs: 8000 });
  return json({ eventId: b.eventId, draft: r.output, exercise: !!ctx.run?.is_simulation, source: r.source, rejected: r.rejected, adjusted: r.adjusted });
});
