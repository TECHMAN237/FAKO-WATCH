// POST /explain-event { eventId, force? } — AI summary {summary, flags[]} (Gemini, strict JSON, 5 s timeout,
// template fallback). The AI explains the numbers and never changes them.
import { serve, json, readJson, HttpError, env } from '../_shared/http.ts';
import { db, requireInternalOrUser } from '../_shared/db.ts';
import { explainIfNeeded } from '../_shared/pipeline.ts';

serve(async (req) => {
  await requireInternalOrUser(req, ['admin', 'analyst']);
  const b = await readJson(req) as { eventId?: string; force?: boolean; diagnose?: boolean; probe?: string[] };
  if (b.diagnose) {
    // Lists the Gemini models this key can call (names only), to fix GEMINI_MODEL. Never returns the key.
    const res = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=200', { headers: { 'x-goog-api-key': env('GEMINI_API_KEY') } });
    const body = res.ok ? await res.json() : null;
    const models = (body?.models ?? []).filter((m: { supportedGenerationMethods?: string[] }) => m.supportedGenerationMethods?.includes('generateContent'))
      .map((m: { name: string }) => m.name.replace('models/', ''));
    const probes: Record<string, unknown> = {};
    for (const m of (b as { probe?: string[] }).probe ?? []) {
      const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(m)}:generateContent`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env('GEMINI_API_KEY') },
        body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: 'Reply with {"ok":true}' }] }], generationConfig: { responseMimeType: 'application/json' } }),
      });
      const t0 = await r.text();
      probes[m] = { status: r.status, sample: t0.slice(0, 160) };
    }
    return json({ configuredModel: env('GEMINI_MODEL', '(default gemini-2.5-flash)'), keyStatus: res.status, models, probes });
  }
  if (!b.eventId) throw new HttpError(400, 'validation_failed', [{ field: 'eventId', message: 'required' }]);
  const result = await explainIfNeeded(b.eventId, b.force ?? true);
  const { data } = await db().from('events').select('ai_summary, ai_flags, ai_source, ai_updated_at').eq('id', b.eventId).maybeSingle();
  if (!data) throw new HttpError(404, 'not_found');
  return json({ eventId: b.eventId, result, summary: data.ai_summary, flags: data.ai_flags, source: data.ai_source, updatedAt: data.ai_updated_at });
});
