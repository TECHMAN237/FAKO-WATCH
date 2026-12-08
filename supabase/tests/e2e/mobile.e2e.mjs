// End-to-end tests of the citizen-app backend against a DEPLOYED project (Auth, Storage, Edge Functions, pg_net).
// Uses the demo test numbers (+237 6 00 00 00 01…05, code 123456), SMS_PROVIDER=mock and PUSH_PROVIDER=mock.
// Every record it creates is marked simulated or deleted at the end.
//
//   cd supabase/tests/e2e && npm install
//   node --env-file=.env.e2e.local --test mobile.e2e.mjs      (variables: see .env.example in this folder)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createClient } from '@supabase/supabase-js';

const URL_ = process.env.SUPABASE_URL;
const ANON = process.env.SUPABASE_PUBLISHABLE_KEY ?? process.env.SUPABASE_ANON_KEY;
const SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY ?? process.env.SUPABASE_SECRET_KEY;
// The SMS webhook accepts ?key=SMS_WEBHOOK_SECRET or the internal secret from Vault (read with the service key).
const SMS_SECRET = process.env.SMS_WEBHOOK_SECRET ?? null;
for (const [k, v] of Object.entries({ SUPABASE_URL: URL_, SUPABASE_PUBLISHABLE_KEY: ANON, SUPABASE_SERVICE_ROLE_KEY: SERVICE })) {
  if (!v) throw new Error(`${k} is required`);
}
// Push status after dispatch: 'mocked' with PUSH_PROVIDER=mock; with expo, the fake test tokens end 'failed' or 'skipped'.
const DISPATCHED = ['mocked', 'sent', 'failed', 'skipped'];
const FN = `${URL_}/functions/v1`;
const TEST = ['+237600000001', '+237600000002', '+237600000003', '+237600000004'];
const admin = createClient(URL_, SERVICE, { auth: { persistSession: false, autoRefreshToken: false } });
const sessions = {};
const createdEvents = [];

async function signIn(phone) {
  const c = createClient(URL_, ANON, { auth: { persistSession: false, autoRefreshToken: false } });
  const { error: e1 } = await c.auth.signInWithOtp({ phone });
  assert.equal(e1, null, `signInWithOtp ${phone}: ${e1?.message}`);
  const { data, error } = await c.auth.verifyOtp({ phone, token: '123456', type: 'sms' });
  assert.equal(error, null, `verifyOtp ${phone}: ${error?.message}`);
  return { client: c, token: data.session.access_token, userId: data.user.id };
}
async function call(name, { method = 'POST', token = ANON, body, query = '', headers = {} } = {}) {
  const res = await fetch(`${FN}/${name}${query}`, {
    method, headers: { Authorization: `Bearer ${token}`, apikey: ANON, 'Content-Type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, json, headers: res.headers };
}
async function until(fn, ms = 20_000) {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - t0 > ms) return v;
    await new Promise((r) => setTimeout(r, 1000));
  }
}
const reportBody = (over = {}) => ({
  reportId: crypto.randomUUID(), zoneId: 'buea', feltAt: new Date(Date.now() - 90_000).toISOString(),
  shaking: 'moderate', sounds: ['rumble'], visibleSigns: [], description: 'Windows rattled for a few seconds', simulated: true, ...over,
});

before(async () => {
  // Fresh state for the test numbers: remove earlier test accounts.
  const { data } = await admin.auth.admin.listUsers({ perPage: 1000 });
  for (const u of data.users.filter((x) => TEST.includes(`+${x.phone}`))) await admin.auth.admin.deleteUser(u.id);
});

after(async () => {
  for (const id of createdEvents) await admin.from('events').delete().eq('id', id);
  for (const s of Object.values(sessions)) await admin.auth.admin.deleteUser(s.userId).catch(() => {});
});

test('1. OTP sign-in with a test number → citizen profile linked to a reporter', async () => {
  sessions.a = await signIn(TEST[0]);
  const r = await call('upsert-profile', { method: 'GET', token: sessions.a.token });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.profile.role, 'citizen');
  assert.match(r.json.profile.phoneMasked, /^\+237 6•• •• 00 01$/);
  const { data: p } = await admin.from('profiles').select('reporter_id').eq('user_id', sessions.a.userId).single();
  assert.ok(p.reporter_id);
  const { data: rep } = await admin.from('reporters').select('verification, verified').eq('id', p.reporter_id).single();
  assert.deepEqual([rep.verified, rep.verification], [true, 'otp']);
});

test('2. same phone: SMS report first, then app sign-in → one reporter, shared trust score', async () => {
  const auth = SMS_SECRET ? { query: `?key=${encodeURIComponent(SMS_SECRET)}`, headers: {} }
    : { query: '', headers: { 'x-fako-internal': (await admin.rpc('internal_secret')).data } };
  const sms = await call('sms-webhook', { query: auth.query, headers: auth.headers, body: { from: TEST[1], text: 'FAKO 2 MOLYKO RUMBLE', simulated: true } });
  assert.equal(sms.status, 200, JSON.stringify(sms.json));
  const { data: smsReport } = await admin.from('reports').select('reporter_id').eq('id', sms.json.stored.reportId).single();
  sessions.b = await signIn(TEST[1]);
  const { data: p } = await admin.from('profiles').select('reporter_id').eq('user_id', sessions.b.userId).single();
  assert.equal(p.reporter_id, smsReport.reporter_id);
  const { data: hash } = await admin.rpc('phone_hash', { p_e164: TEST[1] });
  const { count } = await admin.from('reporters').select('id', { count: 'exact', head: true }).eq('phone_hash', hash);
  assert.equal(count, 1);
  const mine = await call('my-reports', { method: 'GET', token: sessions.b.token });
  assert.ok(mine.json.items.some((x) => x.channel === 'sms'), 'the SMS report shows in My reports');
});

test('3. submit-report twice with the same client id → one report', async () => {
  const body = reportBody();
  const r1 = await call('submit-report', { token: sessions.a.token, body });
  assert.equal(r1.status, 201, JSON.stringify(r1.json));
  const r2 = await call('submit-report', { token: sessions.a.token, body });
  assert.equal(r2.status, 200);
  assert.equal(r2.json.repeated, true);
  assert.equal(r2.json.serverId, r1.json.serverId);
  const { count } = await admin.from('reports').select('id', { count: 'exact', head: true }).eq('client_report_id', body.reportId);
  assert.equal(count, 1);
  const { data: row } = await admin.from('reports').select('user_id').eq('id', r1.json.serverId).single();
  assert.equal(row.user_id, sessions.a.userId);
  // Another user cannot reuse (or read through) that client id.
  const r3 = await call('submit-report', { token: sessions.b.token, body });
  assert.equal(r3.status, 409);
  assert.equal(r3.json.error.code, 'client_id_conflict');
});

test('4. evidence upload URL rejects a too-large or wrong-type file', async () => {
  const reportId = crypto.randomUUID();
  const ok = await call('create-evidence-upload-url', { token: sessions.a.token, body: { reportId, index: 1, type: 'image', contentType: 'image/jpeg', sizeBytes: 2_000_000, fileName: 'a.jpg' } });
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  assert.equal(ok.json.path, `${sessions.a.userId}/${reportId}/1-a.jpg`);
  const big = await call('create-evidence-upload-url', { token: sessions.a.token, body: { reportId, index: 2, type: 'image', contentType: 'image/jpeg', sizeBytes: 11 * 1024 * 1024 } });
  assert.equal(big.status, 413);
  assert.equal(big.json.error.code, 'file_too_large');
  const pdf = await call('create-evidence-upload-url', { token: sessions.a.token, body: { reportId, index: 2, type: 'image', contentType: 'application/pdf', sizeBytes: 1000 } });
  assert.equal(pdf.status, 415);
  const anon = await call('create-evidence-upload-url', { body: { reportId, index: 1, type: 'image', contentType: 'image/jpeg', sizeBytes: 10 } });
  assert.equal(anon.status, 401);
});

test('5. RLS: user A cannot read user B\'s data; anon reads only public_events and public-feed', async () => {
  await call('register-device', { token: sessions.b.token, body: { pushToken: `ExponentPushToken[e2e-b-${crypto.randomUUID()}]`, platform: 'android' } });
  const a = sessions.a.client;
  for (const t of ['reports', 'profiles', 'devices', 'user_notifications']) {
    const { data } = await a.from(t).select('*').eq('user_id', sessions.b.userId);
    assert.equal((data ?? []).length, 0, `A reads nothing of B in ${t}`);
  }
  const { data: own } = await a.from('profiles').select('user_id');
  assert.deepEqual(own.map((x) => x.user_id), [sessions.a.userId]);
  for (const t of ['events', 'seismic_readings', 'event_links', 'alerts', 'ai_messages', 'alert_rules', 'notifications']) {
    const { data } = await a.from(t).select('id').limit(1);
    assert.equal((data ?? []).length, 0, `citizen reads nothing from ${t}`);
  }
  const anon = createClient(URL_, ANON, { auth: { persistSession: false } });
  const pub = await anon.from('public_events').select('id, level, zone_label').limit(5);
  assert.equal(pub.error, null);
  for (const t of ['reports', 'profiles', 'devices', 'events', 'reporters', 'app_messages']) {
    const { data } = await anon.from(t).select('*').limit(1);
    assert.equal((data ?? []).length, 0, `anon reads nothing from ${t}`);
  }
  const feed = await call('public-feed', { method: 'GET', query: '?limit=3' });
  assert.equal(feed.status, 200);
  assert.ok(feed.json.level >= 1);
  assert.match(feed.headers.get('cache-control') ?? '', /max-age=30/);
});

test('6. full chain: report → fusion links it to a confirmed event → report_update notification → push (mock)', async () => {
  await call('register-device', { token: sessions.a.token, body: { pushToken: `ExponentPushToken[e2e-a-${crypto.randomUUID()}]`, platform: 'android', neighbourhood: 'buea' } });
  const sent = await call('submit-report', { token: sessions.a.token, body: reportBody() });
  const reportId = sent.json.serverId;
  // The fusion engine's output for one confirmed, felt event (same call fusion-run makes).
  const key = `e2e-${reportId}`;
  const { data: applied, error } = await admin.rpc('apply_fusion_result', { p_region: 'fako', p_result: {
    events: [{ key, originTime: Date.now() - 120_000, lat: 4.153, lon: 9.241, depthKm: 5, radiusKm: 2, rmsS: 0.1, locationMethod: 'triangulation',
      locationHash: key, level: 3, confidence: 80, status: 'confirmed', classification: 'felt', provisional: false,
      sourceSupport: { instrumental: true, ground: true }, scoreBreakdown: {}, intensityByZone: [], affectedZones: ['buea'], visibleSigns: [],
      offlineNearby: [], linkedReportCount: 1, stationCount: 3, seismoscopeCount: 0, predictedMaxMmi: 4, instrumentalMaxMmi: 4,
      crowdZoneId: null, provenance: 'simulator', links: [{ sourceType: 'report', sourceId: reportId, matches: true }] }],
    reportUpdates: [{ id: reportId, eventKey: key, status: 'linked', flags: [], weight: 0.5, fusionChecks: [], trustMatch: true }] } });
  assert.equal(error, null, error?.message);
  createdEvents.push(applied.eventIds[key]);

  const inbox = await until(async () => {
    const r = await call('notifications-list', { method: 'GET', token: sessions.a.token, query: '?type=report_update' });
    return r.json?.items?.find((x) => x.reportId === reportId) ? r.json : null;
  });
  assert.ok(inbox, 'report_update notification created');
  const item = inbox.items.find((x) => x.reportId === reportId);
  assert.equal(item.title, 'Your report helped confirm an event');
  const pushed = await until(async () => {
    const { data } = await admin.from('push_queue').select('status').eq('data->>report_id', reportId);
    return data?.length && data.every((x) => DISPATCHED.includes(x.status)) ? data : null;
  }, 40_000);
  assert.ok(pushed, 'push dispatched by push-dispatch (pg_net trigger or the every-minute cron)');
  const mine = await call('my-reports', { method: 'GET', token: sessions.a.token });
  const r = mine.json.items.find((x) => x.id === reportId);
  assert.equal(r.statusLabel, 'Helped confirm an event');
  // The live fusion engine re-runs every 10 s and may recompute the level: only check that the public event is linked.
  assert.ok(r.event && r.event.level >= 1 && r.event.level <= 5);
});

test('7. public alert → notifications and pushes only for devices in the target zones, in their language', async () => {
  // A fresh device for A: with PUSH_PROVIDER=expo, the fake token of test 6 was rejected and deactivated (as designed).
  await call('register-device', { token: sessions.a.token, body: { pushToken: `ExponentPushToken[e2e-a2-${crypto.randomUUID()}]`, platform: 'android', neighbourhood: 'buea' } });
  sessions.c = await signIn(TEST[2]);
  await call('upsert-profile', { token: sessions.c.token, body: { preferredLanguage: 'fr', homeNeighbourhood: 'buea' } });
  await call('register-device', { token: sessions.c.token, body: { pushToken: `ExponentPushToken[e2e-c-${crypto.randomUUID()}]`, platform: 'android' } });
  await call('upsert-profile', { token: sessions.b.token, body: { homeNeighbourhood: 'limbe' } });

  const { data: ev } = await admin.from('events').insert({ origin_time: new Date(Date.now() - 60_000).toISOString(), lat: 4.15, lon: 9.24, level: 4,
    confidence: 85, status: 'confirmed', classification: 'felt', affected_zones: ['buea'], provenance: 'simulator' }).select('id').single();
  createdEvents.push(ev.id);
  // An analyst-approved alert: the alerts trigger hands it to send-alert (SMS adapter + app fan-out).
  const { data: alert } = await admin.from('alerts').insert({ event_id: ev.id, kind: 'alert', level: 4, confidence: 85, zones: ['buea'],
    channels: ['app'], status: 'queued', provenance: 'simulator' }).select('id').single();

  const msg = await until(async () => (await admin.from('app_messages').select('id, title_fr').eq('alert_id', alert.id).maybeSingle()).data);
  assert.ok(msg, 'send-alert wrote the app message');
  const rows = await until(async () => {
    const { data } = await admin.from('push_queue').select('title, status, device:devices(user_id, language)').eq('app_message_id', msg.id);
    return data?.length && data.every((x) => x.status !== 'pending' && x.status !== 'sending') ? data : null;
  });
  const byUser = Object.fromEntries(rows.map((x) => [x.device.user_id, x]));
  assert.ok(byUser[sessions.a.userId], 'Buea (en) device pushed');
  assert.ok(byUser[sessions.c.userId], 'Buea (fr) device pushed');
  assert.equal(byUser[sessions.b.userId], undefined, 'Limbe device not pushed');
  assert.equal(byUser[sessions.c.userId].title, 'Mise à jour de l’activité');
  const inboxB = await call('notifications-list', { method: 'GET', token: sessions.b.token, query: '?type=alert' });
  assert.ok(!inboxB.json.items.some((x) => x.alertId === alert.id), 'not in the Limbe inbox');
  const inboxC = await call('notifications-list', { method: 'GET', token: sessions.c.token, query: '?type=alert' });
  assert.ok(inboxC.json.items.some((x) => x.alertId === alert.id && x.eventId === ev.id));
});

test('8. delete-account anonymizes the reports and deletes the account', async () => {
  sessions.d = await signIn(TEST[3]);
  const sent = await call('submit-report', { token: sessions.d.token, body: reportBody({ description: 'I live behind the market', gps: { latitude: 4.1555, longitude: 9.2433 } }) });
  const id = sent.json.serverId;
  const bad = await call('delete-account', { token: sessions.d.token, body: {} });
  assert.equal(bad.status, 400);
  const del = await call('delete-account', { token: sessions.d.token, body: { confirm: 'DELETE' } });
  assert.equal(del.status, 200, JSON.stringify(del.json));
  assert.equal(del.json.policy, 'anonymize');
  const { data: r } = await admin.from('reports').select('user_id, free_text, lat, neighbourhood, shaking_level').eq('id', id).single();
  assert.deepEqual([r.user_id, r.free_text, r.neighbourhood, r.shaking_level], [null, null, 'buea', 'moderate']);
  const { data: u } = await admin.auth.admin.getUserById(sessions.d.userId);
  assert.equal(u.user, null);
  delete sessions.d;
});
