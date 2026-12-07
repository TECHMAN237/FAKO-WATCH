// POST /evaluate-alerts { eventId } — applies the active alert rule (automatic alert, approval queue, analyst page).
import { serve, json, readJson, HttpError } from '../_shared/http.ts';
import { requireInternalOrUser } from '../_shared/db.ts';
import { evaluateAlertsFor } from '../_shared/pipeline.ts';

serve(async (req) => {
  await requireInternalOrUser(req, ['admin', 'analyst']);
  const b = await readJson(req) as { eventId?: string };
  if (!b.eventId) throw new HttpError(400, 'validation_failed', [{ field: 'eventId', message: 'required' }]);
  return json({ eventId: b.eventId, actions: await evaluateAlertsFor(b.eventId) });
});
