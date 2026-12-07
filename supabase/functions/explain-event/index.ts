// POST /explain-event { eventId, force? } — AI summary {summary, flags[]} (Gemini, strict JSON, 5 s timeout,
// template fallback). The AI explains the numbers and never changes them.
import { serve, json, readJson, HttpError } from '../_shared/http.ts';
import { db, requireInternalOrUser } from '../_shared/db.ts';
import { explainIfNeeded } from '../_shared/pipeline.ts';

serve(async (req) => {
  await requireInternalOrUser(req, ['admin', 'analyst']);
  const b = await readJson(req) as { eventId?: string; force?: boolean };
  if (!b.eventId) throw new HttpError(400, 'validation_failed', [{ field: 'eventId', message: 'required' }]);
  const result = await explainIfNeeded(b.eventId, b.force ?? true);
  const { data } = await db().from('events').select('ai_summary, ai_flags, ai_source, ai_updated_at').eq('id', b.eventId).maybeSingle();
  if (!data) throw new HttpError(404, 'not_found');
  return json({ eventId: b.eventId, result, summary: data.ai_summary, flags: data.ai_flags, source: data.ai_source, updatedAt: data.ai_updated_at });
});
