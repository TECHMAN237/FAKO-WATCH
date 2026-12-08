// Gemini call: systemInstruction, temperature 0.2, JSON output with a responseSchema, 5 s timeout per attempt
// (callers with large contexts pass more), 1 retry. The retry goes to the next model of the chain
// (GEMINI_MODEL, then GEMINI_FALLBACK_MODELS) when the first one is overloaded (429/5xx), times out or is gone (404).
import { env } from '../http.ts';

export type GeminiResult = { ok: true; value: unknown; model: string; ms: number } | { ok: false; reason: string; ms: number };

const DEFAULT_MODEL = 'gemini-flash-lite-latest';
// Probed on 2026-12-08 with explain-event { diagnose, probe }: these answered in < 1 s; gemini-flash-latest timed out
// and gemini-2.5-* returned 404 for this key.
const DEFAULT_FALLBACKS = 'gemini-3.5-flash,gemini-3.5-flash-lite';

/** Primary model, then the fallbacks, without duplicates. */
export function modelChain(): string[] {
  const list = [env('GEMINI_MODEL', DEFAULT_MODEL), ...env('GEMINI_FALLBACK_MODELS', DEFAULT_FALLBACKS).split(',')];
  return [...new Set(list.map((m) => m.trim()).filter(Boolean))];
}

async function once(model: string, system: string, user: string, schema: Record<string, unknown>, timeoutMs: number, withThinking: boolean): Promise<{ status: number; text: string } | { error: string }> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const thinking = env('GEMINI_THINKING_LEVEL', 'minimal');
  try {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env('GEMINI_API_KEY') },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: 'user', parts: [{ text: user }] }],
        generationConfig: {
          temperature: 0.2, responseMimeType: 'application/json', responseSchema: schema, maxOutputTokens: 2048,
          ...(withThinking && thinking !== 'off' ? { thinkingConfig: { thinkingLevel: thinking } } : {}),
        },
      }),
      signal: ctrl.signal,
    });
    return { status: res.status, text: await res.text() };
  } catch (e) {
    return { error: e instanceof DOMException && e.name === 'AbortError' ? 'timeout' : 'network' };
  } finally {
    clearTimeout(timer);
  }
}

export async function callGemini(system: string, user: string, schema: Record<string, unknown>, timeoutMs = 5000, models = modelChain()): Promise<GeminiResult> {
  const t0 = Date.now();
  if (!env('GEMINI_API_KEY')) return { ok: false, reason: 'no_api_key', ms: 0 };
  let thinking = true;
  let m = 0;                                                // index in the model chain
  const next = () => { if (m + 1 < models.length) { m++; thinking = true; return true; } return false; };
  for (let attempt = 0; attempt < 2; attempt++) {           // first try + 1 retry
    const model = models[m];
    const r = await once(model, system, user, schema, timeoutMs, thinking);
    if ('error' in r) { if (attempt === 0) { next(); continue; } return { ok: false, reason: r.error, ms: Date.now() - t0 }; }
    if (r.status === 400 && thinking) { thinking = false; attempt--; continue; }   // model without thinking levels
    if (r.status === 404) { if (next()) { attempt--; continue; } return { ok: false, reason: 'http_404', ms: Date.now() - t0 }; }
    if (r.status === 429 || r.status >= 500) {
      if (attempt === 0) { if (!next()) await new Promise((x) => setTimeout(x, 800)); continue; }
      return { ok: false, reason: `http_${r.status}`, ms: Date.now() - t0 };
    }
    if (r.status !== 200) return { ok: false, reason: `http_${r.status}`, ms: Date.now() - t0 };
    try {
      const body = JSON.parse(r.text);
      const txt = (body?.candidates?.[0]?.content?.parts ?? []).map((p: { text?: string }) => p.text ?? '').join('');
      return { ok: true, value: JSON.parse(txt), model, ms: Date.now() - t0 };
    } catch {
      if (attempt === 0) continue;
      return { ok: false, reason: 'invalid_json', ms: Date.now() - t0 };
    }
  }
  return { ok: false, reason: 'retries_exhausted', ms: Date.now() - t0 };
}

/** One tiny structured call per model, for the diagnose endpoint: which models answer, how fast. */
export async function probeModels(models: string[], timeoutMs = 8000): Promise<{ model: string; status: number | string; ms: number }[]> {
  const schema = { type: 'OBJECT', properties: { ok: { type: 'BOOLEAN' } }, required: ['ok'] };
  return await Promise.all(models.slice(0, 8).map(async (model) => {
    const t0 = Date.now();
    let r = await once(model, 'Answer in JSON.', 'Reply {"ok": true}.', schema, timeoutMs, true);
    if (!('error' in r) && r.status === 400) r = await once(model, 'Answer in JSON.', 'Reply {"ok": true}.', schema, timeoutMs, false);
    return { model, status: 'error' in r ? r.error : r.status, ms: Date.now() - t0 };
  }));
}
