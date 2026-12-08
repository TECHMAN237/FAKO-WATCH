// SMS adapter: SMS_PROVIDER = mock | android_gateway | africastalking | twilio.
// Safety: unless ALERTS_LIVE=true, real SMS go only to SMS_TEST_NUMBERS; every message is logged in `outbox`
// with a masked number. Credentials are read from Supabase secrets (never from the repo).

import { db } from './db.ts';
import { env } from './http.ts';
import { maskPhone, normalizePhone } from './phone.ts';

export type SmsStatus = 'sent' | 'mocked' | 'blocked_not_test' | 'failed';
export interface SmsResult { status: SmsStatus; provider: string; response?: unknown }

function config() {
  const tests = new Set(env('SMS_TEST_NUMBERS').split(',').map((n) => normalizePhone(n)).filter(Boolean) as string[]);
  return { provider: env('SMS_PROVIDER', 'mock'), live: env('ALERTS_LIVE', 'false') === 'true', tests };
}

export function isTestNumber(e164: string): boolean { return config().tests.has(e164); }

async function providerSend(provider: string, to: string, body: string): Promise<{ ok: boolean; response: unknown }> {
  if (provider === 'android_gateway') {
    // "SMS Gateway for Android" style API: POST {base}/message, basic auth, { message, phoneNumbers }.
    const base = env('SMS_GATEWAY_URL', 'https://api.sms-gate.app/3rdparty/v1').replace(/\/$/, '');
    const auth = btoa(`${env('SMS_GATEWAY_USERNAME')}:${env('SMS_GATEWAY_PASSWORD')}`);
    const res = await fetch(`${base}/message`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Basic ${auth}` }, body: JSON.stringify({ message: body, phoneNumbers: [to] }) });
    return { ok: res.ok, response: { status: res.status, body: (await res.text()).slice(0, 300) } };
  }
  if (provider === 'africastalking') {
    const user = env('AT_USERNAME');
    const host = user === 'sandbox' ? 'https://api.sandbox.africastalking.com' : 'https://api.africastalking.com';
    const form = new URLSearchParams({ username: user, to, message: body });
    if (env('AT_SENDER_ID')) form.set('from', env('AT_SENDER_ID'));
    const res = await fetch(`${host}/version1/messaging`, { method: 'POST', headers: { apiKey: env('AT_API_KEY'), Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' }, body: form });
    return { ok: res.ok, response: { status: res.status, body: (await res.text()).slice(0, 300) } };
  }
  if (provider === 'twilio') {
    const sid = env('TWILIO_ACCOUNT_SID');
    const form = new URLSearchParams({ To: to, From: env('TWILIO_FROM_NUMBER'), Body: body });
    const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, { method: 'POST', headers: { Authorization: `Basic ${btoa(`${sid}:${env('TWILIO_AUTH_TOKEN')}`)}`, 'Content-Type': 'application/x-www-form-urlencoded' }, body: form });
    return { ok: res.ok, response: { status: res.status, body: (await res.text()).slice(0, 300) } };
  }
  return { ok: false, response: { error: `unknown provider ${provider}` } };
}

/** meta.logBody: text written to the outbox instead of the real body (e.g. OTP codes are never logged). */
export async function sendSms(to: string, body: string, meta: { reason: string; alertId?: string | null; language?: string; provenance?: string; logBody?: string }): Promise<SmsResult> {
  const cfg = config();
  let result: SmsResult;
  if (!cfg.live && !cfg.tests.has(to)) result = { status: 'blocked_not_test', provider: cfg.provider };
  else if (cfg.provider === 'mock') result = { status: 'mocked', provider: 'mock' };
  else {
    try {
      const r = await providerSend(cfg.provider, to, body);
      result = { status: r.ok ? 'sent' : 'failed', provider: cfg.provider, response: r.response };
    } catch (e) {
      result = { status: 'failed', provider: cfg.provider, response: { error: e instanceof Error ? e.message : String(e) } };
    }
  }
  await db().from('outbox').insert({
    channel: 'sms', to_masked: maskPhone(to), body: meta.logBody ?? body, language: meta.language ?? null, provider: result.provider, status: result.status,
    provider_response: result.response ?? null, alert_id: meta.alertId ?? null, reason: meta.reason, provenance: meta.provenance ?? 'device',
  });
  return result;
}
