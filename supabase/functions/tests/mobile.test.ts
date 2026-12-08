// Unit tests of the mobile backend's pure logic. Run: deno test supabase/functions/tests/mobile.test.ts
import { assert, assertEquals, assertFalse } from 'jsr:@std/assert@1';
import { Webhook } from 'npm:standardwebhooks@1.4.2';
import { checkMedia, DEFAULT_EVIDENCE_LIMITS } from '../_shared/mobile/limits.ts';
import { avatarPath, evidencePath, safeName } from '../_shared/mobile/evidence.ts';
import { levelLabel, statusLabel } from '../_shared/mobile/i18n.ts';
import { EvidenceUploadRequest, MarkReadRequest, RegisterDeviceRequest, UpsertProfileRequest, PublicFeedQuery } from '../_shared/mobile/contract.ts';
import { isExpoToken, maskToken, pushStyle, sendPush } from '../_shared/push.ts';
import { otpMessage, verifyHook } from '../auth-send-sms-hook/index.ts';
import { plan } from '../push-dispatch/index.ts';
import { smsSegments } from '../_shared/alerts.ts';
import { parseAfricasTalking } from '../_shared/smsadapter.ts';
import { parseDeliveryReport } from '../sms-delivery-report/index.ts';
import { demoMessages } from '../test-emergency-alert/index.ts';

const MB = 1024 * 1024;

Deno.test("Africa's Talking: success is the recipient statusCode, messageId kept for delivery reports", () => {
  const ok = JSON.stringify({ SMSMessageData: { Message: 'Sent to 1/1', Recipients: [{ statusCode: 101, number: '+237600000001', status: 'Success', cost: 'XAF 0', messageId: 'ATXid_abc' }] } });
  assertEquals(parseAfricasTalking(true, ok), { ok: true, messageId: 'ATXid_abc', status: 'Success' });
  const bad = JSON.stringify({ SMSMessageData: { Message: 'Sent to 0/1', Recipients: [{ statusCode: 403, status: 'InvalidPhoneNumber', messageId: 'None' }] } });
  assertEquals(parseAfricasTalking(true, bad), { ok: false, messageId: null, status: 'InvalidPhoneNumber' });
  assertEquals(parseAfricasTalking(false, 'The supplied authentication is invalid').ok, false);
});

Deno.test('delivery reports: id and status required, details joined', () => {
  assertEquals(parseDeliveryReport({ id: 'ATXid_abc', status: 'Failed', failureReason: 'AbsentSubscriber', networkCode: '62401', retryCount: '1' }),
    { id: 'ATXid_abc', status: 'Failed', detail: 'AbsentSubscriber, network 62401, retries 1' });
  assertEquals(parseDeliveryReport({ id: 'ATXid_abc', status: 'Success' }), { id: 'ATXid_abc', status: 'Success', detail: null });
  assertEquals(parseDeliveryReport({ status: 'Success' }), null);
});

Deno.test('critical pushes use the emergency sound and channel; others the default', () => {
  assertEquals(pushStyle({ critical: true }), { sound: 'emergency.wav', channelId: 'fako-critical', interruptionLevel: 'time-sensitive' });
  assertEquals(pushStyle({ critical: false }).channelId, 'fako-alerts');
  assertEquals(pushStyle({}).sound, 'default');
});

Deno.test('DEMO messages: marked DEMO in both languages, GSM-7, at most 2 SMS segments', () => {
  const m = demoMessages({ level: 5, zones: ['Buea', 'Molyko'], originTime: Date.UTC(2026, 11, 8, 9, 0) });
  assert(m.en.startsWith('DEMO - TEST, NOT A REAL ALERT.'));
  assert(m.fr.startsWith('DEMO - TEST, PAS UNE VRAIE ALERTE.'));
  for (const t of [m.en, m.fr]) {
    const s = smsSegments(t);
    assert(s.gsm7, t);
    assert(s.segments <= 2, `${s.segments} segments: ${t}`);
  }
});

Deno.test('evidence limits: photos ≤ 10 MB, videos ≤ 60 MB and 60 s, allowed types only', () => {
  assertEquals(checkMedia({ type: 'image', contentType: 'image/jpeg', sizeBytes: 9 * MB }), null);
  assertEquals(checkMedia({ type: 'image', contentType: 'image/jpeg', sizeBytes: 11 * MB }), 'file_too_large');
  assertEquals(checkMedia({ type: 'image', contentType: 'application/pdf', sizeBytes: 1000 }), 'unsupported_media_type');
  assertEquals(checkMedia({ type: 'image', contentType: 'video/mp4', sizeBytes: 1000 }), 'unsupported_media_type');
  assertEquals(checkMedia({ type: 'video', contentType: 'video/mp4', sizeBytes: 59 * MB, durationMs: 59_000 }), null);
  assertEquals(checkMedia({ type: 'video', contentType: 'video/quicktime', sizeBytes: 61 * MB }), 'file_too_large');
  assertEquals(checkMedia({ type: 'video', contentType: 'video/mp4', sizeBytes: MB, durationMs: 61_000 }), 'video_too_long');
  assertEquals(checkMedia({ type: 'image', contentType: 'IMAGE/HEIC', sizeBytes: MB }), null, 'case-insensitive type');
  assertEquals(checkMedia({ type: 'image' }), null, 'nothing declared: the bucket enforces type and size');
  assertEquals(DEFAULT_EVIDENCE_LIMITS.maxFiles, 4);
});

Deno.test('evidence paths: user folder for citizens, same path from submit-report and the upload-url function', () => {
  const u = '7d0c1f0e-2b6b-4a4a-9a55-2c1d6f2b9e11';
  assertEquals(evidencePath('r-1', 1, { type: 'image', fileName: 'IMG 001.jpg' }, u), `${u}/r-1/1-IMG_001.jpg`);
  assertEquals(evidencePath('r-1', 2, { type: 'video', mediaId: 'm9' }, null), 'r-1/2-video-m9');
  assertEquals(safeName('../../etc/passwd'), '.._.._etc_passwd');
  assert(!evidencePath('r', 1, { type: 'image', fileName: '../x' }, u).includes('/../'));
  assertEquals(avatarPath(u, 'image/png', 5), `${u}/avatar-5.png`);
  assertEquals(avatarPath(u, 'image/gif'), null);
});

Deno.test('labels: report status and activity level, EN and FR', () => {
  assertEquals(statusLabel('linked'), 'Helped confirm an event');
  assertEquals(statusLabel('review', 'fr'), 'En cours de vérification');
  assertEquals(statusLabel('pending'), 'Pending');
  assertEquals(levelLabel(4), 'Strong');
  assertEquals(levelLabel(2, 'fr'), 'Faible activité');
  assertEquals(levelLabel(9), 'Dangerous');
});

Deno.test('request schemas: strict, typed, sensible limits', () => {
  assert(EvidenceUploadRequest.safeParse({ reportId: crypto.randomUUID(), index: 1, type: 'image', contentType: 'image/jpeg', sizeBytes: 10 }).success);
  assertFalse(EvidenceUploadRequest.safeParse({ reportId: 'bad id!', index: 1, type: 'image', contentType: 'image/jpeg', sizeBytes: 10 }).success);
  assertFalse(EvidenceUploadRequest.safeParse({ reportId: 'r1', index: 5, type: 'image', contentType: 'image/jpeg', sizeBytes: 10 }).success);
  assertFalse(EvidenceUploadRequest.safeParse({ reportId: 'r1', index: 1, type: 'image', contentType: 'image/jpeg', sizeBytes: 10, extra: 1 }).success);
  assert(UpsertProfileRequest.safeParse({ preferredLanguage: 'fr', homeNeighbourhood: 'ekona', alertZones: ['buea'] }).success);
  assertFalse(UpsertProfileRequest.safeParse({ preferredLanguage: 'pcm' }).success, 'English and French only');
  assertFalse(UpsertProfileRequest.safeParse({ role: 'admin' }).success, 'role cannot be set');
  assert(RegisterDeviceRequest.safeParse({ pushToken: 'ExponentPushToken[abcdefghijklmnop]', platform: 'android' }).success);
  assert(MarkReadRequest.safeParse({ all: true }).success);
  assertFalse(MarkReadRequest.safeParse({}).success);
  assertEquals(PublicFeedQuery.parse({}).limit, 10);
  assertFalse(PublicFeedQuery.safeParse({ limit: '500' }).success);
});

Deno.test('push: Expo token format, masked token, mock provider', async () => {
  assert(isExpoToken('ExponentPushToken[xxxxxxxxxxxxxxxxxxxxxx]'));
  assert(isExpoToken('ExpoPushToken[xxxxxxxxxxxxxxxxxxxxxx]'));
  assertFalse(isExpoToken('fcm:abcdef'));
  assertEquals(maskToken('ExponentPushToken[abcdefghij123456]'), '…123456');
  const t = await sendPush([{ to: 'ExponentPushToken[x]', title: 't', body: 'b', data: {} }], 'mock');
  assertEquals(t.length, 1);
  assert(t[0].ok && t[0].ticketId?.startsWith('mock-'));
});

Deno.test('push plan: ALERTS_LIVE gate applies to broadcasts, not to personal notifications', () => {
  const base = { title: 't', body: 'b', data: {}, alertId: null, deviceId: 'd', token: 'ExponentPushToken[x]', provider: 'expo', active: true };
  const claimed = [
    { ...base, id: 'broadcast-test', personal: false, ownerPhone: '+237670000001' },
    { ...base, id: 'broadcast-other', personal: false, ownerPhone: '+237670000002' },
    { ...base, id: 'personal-other', personal: true, ownerPhone: '+237670000002' },
    { ...base, id: 'inactive', personal: true, ownerPhone: null, active: false },
    { ...base, id: 'fcm', personal: true, ownerPhone: null, provider: 'fcm' },
  ];
  const tests = new Set(['+237670000001']);
  const notLive = plan(claimed, { provider: 'expo', live: false, testNumbers: tests });
  assertEquals(notLive.send.map((c) => c.id), ['broadcast-test', 'personal-other']);
  assertEquals(Object.fromEntries(notLive.skipped.map((s) => [s.id, s.error])),
    { 'broadcast-other': 'blocked_not_test', inactive: 'device_inactive', fcm: 'provider_not_supported' });
  const live = plan(claimed, { provider: 'expo', live: true, testNumbers: tests });
  assertEquals(live.send.length, 3);
  const mock = plan(claimed, { provider: 'mock', live: false, testNumbers: new Set() });
  assertEquals(mock.send.length, 4, 'mock sends nothing real, so no gate except inactive devices');
});

Deno.test('Send SMS hook: Standard Webhooks signature verified, wrong secret refused; OTP text is 1 GSM-7 segment', () => {
  const secret = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
  const other = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
  const payload = JSON.stringify({ user: { phone: '237670000001' }, sms: { otp: '123456' } });
  const id = 'msg_' + crypto.randomUUID();
  const at = new Date();
  const signature = new Webhook(secret).sign(id, at, payload);
  const headers = { 'webhook-id': id, 'webhook-timestamp': String(Math.floor(at.getTime() / 1000)), 'webhook-signature': signature };
  assertEquals(verifyHook(payload, headers, `v1,whsec_${secret}`)?.sms?.otp, '123456');
  assertEquals(verifyHook(payload, headers, `v1,whsec_${other}|v1,whsec_${secret}`)?.sms?.otp, '123456', 'rotation: any listed secret');
  assertEquals(verifyHook(payload, headers, `v1,whsec_${other}`), null);
  assertEquals(verifyHook(payload.replace('123456', '000000'), headers, `v1,whsec_${secret}`), null, 'tampered body');
  const s = smsSegments(otpMessage('123456'));
  assert(s.gsm7);
  assertEquals(s.segments, 1);
});
