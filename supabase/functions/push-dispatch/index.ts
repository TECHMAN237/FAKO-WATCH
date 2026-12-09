// POST /push-dispatch — sends queued push notifications (push_queue) through the push adapter (_shared/push.ts).
// Called by the database (pg_net, x-fako-internal) right after something is queued, and by pg_cron every minute.
// Admins may call it by hand. Also checks Expo delivery receipts 15 minutes after sending.
import { serve, json, env } from '../_shared/http.ts';
import { requireInternalOrUser, rpc } from '../_shared/db.ts';
import { normalizePhone } from '../_shared/phone.ts';
import { getReceipts, pushProvider, pushStyle, sendPush } from '../_shared/push.ts';

interface Claimed {
  id: string; title: string; body: string; data: Record<string, unknown>; personal: boolean; alertId: string | null;
  deviceId: string; token: string; provider: string; active: boolean; ownerPhone: string | null;
}
interface Result { id: string; status: 'sent' | 'mocked' | 'failed' | 'skipped'; ticketId: string | null; error: string | null; deviceGone: boolean }

/** Alert pushes reach every phone (20261209090000_alerts_all_devices): never held back by the ALERTS_LIVE gate. */
const ALERT_TYPES = new Set(['danger_alert', 'danger_alert_cancel', 'alert']);

/** Pure decision: which claimed pushes may go out (ALERTS_LIVE gate for non-alert broadcasts, inactive devices, providers). */
export function plan(claimed: Claimed[], opts: { provider: 'mock' | 'expo'; live: boolean; testNumbers: Set<string> }) {
  const send: Claimed[] = [];
  const skipped: Result[] = [];
  for (const c of claimed) {
    const skip = (error: string) => skipped.push({ id: c.id, status: 'skipped', ticketId: null, error, deviceGone: false });
    if (!c.active) { skip('device_inactive'); continue; }
    if (opts.provider === 'expo' && c.provider !== 'expo') { skip('provider_not_supported'); continue; }
    const isAlert = ALERT_TYPES.has(String(c.data?.type ?? ''));
    if (opts.provider !== 'mock' && !opts.live && !c.personal && !isAlert && !(c.ownerPhone && opts.testNumbers.has(c.ownerPhone))) {
      skip('blocked_not_test'); continue;
    }
    send.push(c);
  }
  return { send, skipped };
}

if (import.meta.main) {
  serve(async (req) => {
    await requireInternalOrUser(req, ['admin']);
    const provider = pushProvider();
    const live = env('ALERTS_LIVE', 'false') === 'true';
    const testNumbers = new Set(env('SMS_TEST_NUMBERS').split(',').map((n) => normalizePhone(n)).filter(Boolean) as string[]);

    const claimed = await rpc<Claimed[]>('push_queue_claim', { p_limit: 500 });
    const { send, skipped } = plan(claimed, { provider, live, testNumbers });
    const tickets = await sendPush(send.map((c) => ({ to: c.token, title: c.title, body: c.body, data: c.data, ...pushStyle(c.data) })), provider);
    const results: Result[] = [...skipped, ...tickets.map((t, i): Result => ({
      id: send[i].id, status: provider === 'mock' ? 'mocked' : t.ok ? 'sent' : 'failed',
      ticketId: t.ticketId, error: t.error, deviceGone: t.deviceGone,
    }))];
    if (results.length) await rpc('push_queue_complete', { p_results: results, p_provider: provider });

    let receiptsChecked = 0;
    if (provider === 'expo') {
      const pending = await rpc<{ id: string; ticketId: string }[]>('push_receipts_pending', { p_limit: 1000 });
      if (pending.length) {
        const receipts = await getReceipts(pending.map((p) => p.ticketId), provider);
        const applied = pending.filter((p) => receipts[p.ticketId]).map((p) => ({ id: p.id, ...receipts[p.ticketId] }));
        receiptsChecked = applied.length ? await rpc<number>('push_receipts_apply', { p_results: applied }) : 0;
      }
    }
    const count = (s: Result['status']) => results.filter((r) => r.status === s).length;
    return json({ provider, claimed: claimed.length, sent: count('sent'), mocked: count('mocked'), failed: count('failed'),
                  skipped: count('skipped'), receiptsChecked });
  });
}
