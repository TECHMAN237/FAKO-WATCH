// Gemini call: systemInstruction, temperature 0.2, JSON output with a responseSchema, 5 s timeout per attempt
// (callers with large contexts pass more), 1 retry.
import { env } from '../http.ts';

export type GeminiResult = { ok: true; value: unknown; model: string; ms: number } | { ok: false; reason: string; ms: number };

async function once(system: string, user: string, schema: Record<string, unknown>, timeoutMs: number, withThinking: boolean): Promise<{ status: number; text: string } | { error: string }> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const thinking = env('GEMINI_THINKING_LEVEL', 'minimal');
  try {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(env('GEMINI_MODEL', 'gemini-flash-lite-latest'))}:generateContent`, {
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

export async function callGemini(system: string, user: string, schema: Record<string, unknown>, timeoutMs = 5000): Promise<GeminiResult> {
  const t0 = Date.now();
  if (!env('GEMINI_API_KEY')) return { ok: false, reason: 'no_api_key', ms: 0 };
  let thinking = true;
  for (let attempt = 0; attempt < 2; attempt++) {           // first try + 1 retry
    const r = await once(system, user, schema, timeoutMs, thinking);
    if ('error' in r) { if (attempt === 0) continue; return { ok: false, reason: r.error, ms: Date.now() - t0 }; }
    if (r.status === 400 && thinking) { thinking = false; attempt--; continue; }   // model without thinking levels
    if (r.status === 429 || r.status >= 500) { if (attempt === 0) { await new Promise((x) => setTimeout(x, 300)); continue; } return { ok: false, reason: `http_${r.status}`, ms: Date.now() - t0 }; }
    if (r.status !== 200) return { ok: false, reason: `http_${r.status}`, ms: Date.now() - t0 };
    try {
      const body = JSON.parse(r.text);
      const txt = (body?.candidates?.[0]?.content?.parts ?? []).map((p: { text?: string }) => p.text ?? '').join('');
      return { ok: true, value: JSON.parse(txt), model: env('GEMINI_MODEL', 'gemini-flash-lite-latest'), ms: Date.now() - t0 };
    } catch {
      if (attempt === 0) continue;
      return { ok: false, reason: 'invalid_json', ms: Date.now() - t0 };
    }
  }
  return { ok: false, reason: 'retries_exhausted', ms: Date.now() - t0 };
}
