// POST /evaluate-recommendation { eventId } — runs the deterministic recommendation criteria for one event (≥ N
// analyses, latest engine confidence, agreement on verdict and level, level, engine status) and creates or updates
// its single pending recommendation; in 'automatic' mode it also sends when the existing rules match (exercise-only
// for simulations). Called in-process after every analysis and after a simulation stop; internal or admin/analyst.
import { serve, json, readJson, HttpError } from '../_shared/http.ts';
import { requireInternalOrUser } from '../_shared/db.ts';
import { evaluateRecommendation } from '../_shared/recommend.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

serve(async (req) => {
  if (req.method !== 'POST') throw new HttpError(405, 'method_not_allowed');
  await requireInternalOrUser(req, ['admin', 'analyst']);
  const b = (await readJson(req) ?? {}) as { eventId?: string; reason?: string };
  if (!b.eventId || !UUID.test(b.eventId)) throw new HttpError(400, 'validation_failed', [{ field: 'eventId', message: 'an event id' }]);
  return json(await evaluateRecommendation(b.eventId, typeof b.reason === 'string' ? b.reason.slice(0, 40) : 'manual'));
});
