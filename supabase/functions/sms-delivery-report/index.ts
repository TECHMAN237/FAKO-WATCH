// POST /sms-delivery-report?key=<SMS_WEBHOOK_SECRET> — Africa's Talking delivery reports (also accepts JSON).
// AT dashboard → SMS → Delivery Reports → callback URL. Form fields: id, status (Sent | Submitted | Buffered |
// Rejected | Success | Failed | AbsentSubscriber | Expired), phoneNumber, networkCode, failureReason, retryCount.
// Updates the matching outbox row (provider_message_id); the dashboard shows the delivery status per alert.
import { serve, json, HttpError, env } from '../_shared/http.ts';
import { isInternal, rpc } from '../_shared/db.ts';

export function parseDeliveryReport(fields: Record<string, string>): { id: string; status: string; detail: string | null } | null {
  const id = (fields.id ?? fields.messageId ?? '').trim();
  const status = (fields.status ?? '').trim();
  if (!id || !status || id.length > 100 || status.length > 40) return null;
  const detail = [fields.failureReason, fields.networkCode ? `network ${fields.networkCode}` : '', fields.retryCount ? `retries ${fields.retryCount}` : '']
    .filter(Boolean).join(', ');
  return { id, status, detail: detail || null };
}

if (import.meta.main) {
  serve(async (req) => {
    if (req.method !== 'POST') throw new HttpError(405, 'method_not_allowed');
    const key = new URL(req.url).searchParams.get('key');
    const secret = env('SMS_WEBHOOK_SECRET');
    if (!(secret && key === secret) && !(await isInternal(req))) throw new HttpError(401, 'unauthorized');

    let fields: Record<string, string> = {};
    const ct = req.headers.get('content-type') ?? '';
    if (ct.includes('application/json')) {
      const b = await req.json().catch(() => { throw new HttpError(400, 'invalid_json'); }) as Record<string, unknown>;
      fields = Object.fromEntries(Object.entries(b).map(([k, v]) => [k, String(v ?? '')]));
    } else {
      const f = await req.formData();
      for (const [k, v] of f.entries()) fields[k] = String(v);
    }
    const r = parseDeliveryReport(fields);
    if (!r) throw new HttpError(400, 'validation_failed', [{ field: 'id/status', message: 'required' }]);
    const updated = await rpc<number>('record_sms_delivery', { p_message_id: r.id, p_status: r.status, p_detail: r.detail });
    return json({ ok: true, updated });
  });
}
