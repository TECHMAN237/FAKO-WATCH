// Supabase Auth "Send SMS" hook: sends the sign-in code through the shared SMS adapter (_shared/smsadapter.ts).
// Auth → Hooks → Send SMS → HTTPS: https://<project>.supabase.co/functions/v1/auth-send-sms-hook
// The request is signed (Standard Webhooks); SEND_SMS_HOOK_SECRETS holds "v1,whsec_<base64>" (several with '|').
// The code is never written to the outbox. With SMS_PROVIDER=mock it is printed in the function log (dev only).
// Same safety rule as every SMS: unless ALERTS_LIVE=true, real SMS only go to SMS_TEST_NUMBERS.
// Supabase test phone numbers never reach this hook.
import { Webhook } from 'npm:standardwebhooks@1.4.2';
import { env } from '../_shared/http.ts';
import { maskPhone, normalizePhone } from '../_shared/phone.ts';
import { sendSms } from '../_shared/smsadapter.ts';

interface SendSmsEvent { user?: { id?: string; phone?: string }; sms?: { otp?: string } }

function reply(status: number, body: Record<string, unknown>, retry = false): Response {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (retry) headers['retry-after'] = 'true';
  return new Response(JSON.stringify(body), { status, headers });
}
const fail = (status: number, message: string, retry = false) => reply(status, { error: { http_code: status, message } }, retry);

export function verifyHook(payload: string, headers: Record<string, string>, secrets: string): SendSmsEvent | null {
  for (const s of secrets.split('|').map((x) => x.trim().replace(/^v1,whsec_/, '')).filter(Boolean)) {
    try { return new Webhook(s).verify(payload, headers) as SendSmsEvent; } catch { /* try the next secret */ }
  }
  return null;
}

export function otpMessage(otp: string): string {
  // GSM-7 only, one segment, both languages (the user's language is not known before sign-in).
  return `Fako Watch code: ${otp}. Votre code: ${otp}. Do not share it / Ne le partagez pas.`;
}

if (import.meta.main) {
  Deno.serve(async (req) => {
    if (req.method !== 'POST') return fail(405, 'Method not allowed.');
    const secrets = env('SEND_SMS_HOOK_SECRETS');
    if (!secrets) { console.error('[auth-send-sms-hook] SEND_SMS_HOOK_SECRETS is not set'); return fail(500, 'SMS hook is not configured.'); }
    const event = verifyHook(await req.text(), Object.fromEntries(req.headers), secrets);
    if (!event) return fail(401, 'Invalid signature.');

    const raw = event.user?.phone ?? '';
    const e164 = normalizePhone(raw.startsWith('+') ? raw : `+${raw}`);
    const otp = event.sms?.otp ?? '';
    if (!e164 || !/^\d{4,10}$/.test(otp)) return fail(400, 'Invalid hook payload.');

    const r = await sendSms(e164, otpMessage(otp), { reason: 'otp', logBody: 'Fako Watch code: •••••• (sign-in code, not logged)' });
    if (env('SMS_PROVIDER', 'mock') === 'mock') {
      console.log(`[auth-send-sms-hook] mock SMS, sign-in code for ${maskPhone(e164)}: ${otp}`);
      return reply(200, {});
    }
    if (r.status === 'sent' || r.status === 'mocked') return reply(200, {});
    if (r.status === 'blocked_not_test') return fail(400, 'SMS are limited to test numbers (ALERTS_LIVE=false). Use a test number.');
    console.error(`[auth-send-sms-hook] provider ${r.provider} failed for ${maskPhone(e164)}`);
    return fail(503, 'The SMS provider is not available. Try again.', true);
  });
}
