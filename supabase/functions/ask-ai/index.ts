// POST /ask-ai { question, eventId?, threadId?, language? } — ASK_AI on the context of one event (or the overview):
// answer citing IDs, sources, confidence note, up to 3 follow-up questions. Answers that write numbers or IDs not in
// the context are replaced by a template. Every exchange is stored in ai_messages.
// Feedback: RPC ai_feedback(message_id, 'up' | 'down', correction).
import { serve, json, readJson, HttpError } from '../_shared/http.ts';
import { db, requireUser } from '../_shared/db.ts';
import { runTask } from '../_shared/ai/index.ts';
import { loadEventContext, loadOverviewContext } from '../_shared/ai/context-loader.ts';
import type { AskAiOut } from '../_shared/ai/schemas.ts';

serve(async (req) => {
  const user = await requireUser(req, ['admin', 'analyst']);
  const b = await readJson(req) as { question?: string; eventId?: string; threadId?: string; language?: string };
  const question = (b.question ?? '').trim();
  if (!question) throw new HttpError(400, 'validation_failed', [{ field: 'question', message: 'required' }]);
  if (question.length > 1000) throw new HttpError(400, 'validation_failed', [{ field: 'question', message: 'at most 1000 characters' }]);

  const ctx = b.eventId ? await loadEventContext(b.eventId) : await loadOverviewContext();
  if (!ctx) throw new HttpError(404, 'not_found');
  const r = await runTask<AskAiOut>('ASK_AI', { context: ctx, question, language: b.language === 'fr' ? 'fr' : 'en', audience: 'analyst', timeoutMs: 8000 });

  const threadId = b.threadId ?? crypto.randomUUID();
  const sources = r.output.sources.map((code: string) => ({ code }));
  await db().from('ai_messages').insert({ event_id: b.eventId ?? null, user_id: user.id, thread_id: threadId, role: 'user', content: question });
  const { data: msg } = await db().from('ai_messages').insert({
    event_id: b.eventId ?? null, user_id: user.id, thread_id: threadId, role: 'assistant', content: r.output.answer, sources, model: r.source,
  }).select('id').single();
  return json({
    messageId: msg?.id ?? null, threadId, answer: r.output.answer, sources, confidenceNote: r.output.confidence_note,
    followUps: r.output.follow_up_suggestions, source: r.source, rejected: r.rejected,
  });
});
