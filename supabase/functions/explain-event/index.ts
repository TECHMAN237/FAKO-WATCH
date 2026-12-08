// POST /explain-event { eventId, force?, language? } — EXPLAIN_EVENT: verdict, headline, summary, key evidence,
// flags, recommended actions, data-quality note, public summary. Gemini (strict JSON, 10 s per attempt, 1 retry on the
// next model of the chain), checked against the engine's numbers; a template built from the engine values replaces any
// answer that differs.
// { diagnose: true, probe?: [models] } lists the models this key can call and, with probe, how each one answers right
// now (status, ms). It never returns the key.
import { serve, json, readJson, HttpError, env } from '../_shared/http.ts';
import { db, requireInternalOrUser } from '../_shared/db.ts';
import { explainIfNeeded } from '../_shared/pipeline.ts';
import { modelChain, probeModels } from '../_shared/ai/gemini.ts';

serve(async (req) => {
  await requireInternalOrUser(req, ['admin', 'analyst']);
  const b = await readJson(req) as { eventId?: string; force?: boolean; language?: string; diagnose?: boolean; probe?: string[]; trigger?: string; final?: boolean };
  if (b.diagnose) {
    const res = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=200', { headers: { 'x-goog-api-key': env('GEMINI_API_KEY') } });
    const body = res.ok ? await res.json() : null;
    const models = (body?.models ?? []).filter((m: { supportedGenerationMethods?: string[] }) => m.supportedGenerationMethods?.includes('generateContent'))
      .map((m: { name: string }) => m.name.replace('models/', ''));
    const probe = Array.isArray(b.probe) ? b.probe.filter((m) => typeof m === 'string' && /^[\w.-]{3,80}$/.test(m)) : [];
    return json({ configuredModel: env('GEMINI_MODEL', 'gemini-flash-lite-latest'), chain: modelChain(), keyStatus: res.status, models,
      probe: probe.length ? await probeModels(probe) : undefined });
  }
  if (!b.eventId) throw new HttpError(400, 'validation_failed', [{ field: 'eventId', message: 'required' }]);
  const language = b.language === 'fr' ? 'fr' : 'en';
  // Each analysis is also stored in ai_analyses (one row per analysis, engine values snapshotted by the database).
  const trigger = typeof b.trigger === 'string' && /^[a-z_]{2,30}$/.test(b.trigger) ? b.trigger : undefined;
  const result = await explainIfNeeded(b.eventId, b.force ?? true, language, { trigger, final: b.final === true });
  const { data } = await db().from('events').select('ai_summary, ai_flags, ai_source, ai_updated_at, ai_analysis').eq('id', b.eventId).maybeSingle();
  if (!data) throw new HttpError(404, 'not_found');
  return json({ eventId: b.eventId, result, summary: data.ai_summary, flags: data.ai_flags, analysis: data.ai_analysis, source: data.ai_source, updatedAt: data.ai_updated_at });
});
