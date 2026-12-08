// POST /ask-ai { question, eventId?, threadId? } — answer from database context (the event, its links,
// comparable recent events), citing the event codes used. Every exchange is stored in ai_messages.
// Feedback: RPC ai_feedback(message_id, 'up' | 'down', correction).
import { serve, json, readJson, HttpError } from '../_shared/http.ts';
import { db, requireUser, rpc } from '../_shared/db.ts';
import { askAi } from '../_shared/ai.ts';

serve(async (req) => {
  const user = await requireUser(req, ['admin', 'analyst']);
  const b = await readJson(req) as { question?: string; eventId?: string; threadId?: string };
  const question = (b.question ?? '').trim();
  if (!question) throw new HttpError(400, 'validation_failed', [{ field: 'question', message: 'required' }]);
  if (question.length > 1000) throw new HttpError(400, 'validation_failed', [{ field: 'question', message: 'at most 1000 characters' }]);

  // deno-lint-ignore no-explicit-any
  const event = b.eventId ? await rpc<any>('event_json', { p_id: b.eventId, p_full: true }) : null;
  const { data: recentIds } = await db().from('events').select('id').gte('origin_time', new Date(Date.now() - 7 * 86400_000).toISOString())
    .neq('status', 'noise').order('origin_time', { ascending: false }).limit(8);
  // deno-lint-ignore no-explicit-any
  const recent = await Promise.all((recentIds ?? []).filter((r) => r.id !== b.eventId).map((r) => rpc<any>('event_json', { p_id: r.id, p_full: false })));

  const r = await askAi(question, { event, recent });
  const threadId = b.threadId ?? crypto.randomUUID();
  const sources = r.usedIds.map((code) => ({ code, id: code === event?.code ? event.id : recent.find((e) => e.code === code)?.id ?? null }));
  await db().from('ai_messages').insert({ event_id: b.eventId ?? null, user_id: user.id, thread_id: threadId, role: 'user', content: question });
  const { data: msg } = await db().from('ai_messages').insert({
    event_id: b.eventId ?? null, user_id: user.id, thread_id: threadId, role: 'assistant', content: r.answer, sources, model: r.source,
  }).select('id').single();
  return json({ messageId: msg?.id ?? null, threadId, answer: r.answer, sources, source: r.source });
});
