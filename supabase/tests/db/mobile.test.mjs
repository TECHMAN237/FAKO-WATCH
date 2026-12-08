// Mobile backend: schema, triggers, RLS and SQL API, run against every migration in PGlite.
//   FAKO_EXTRA_MIGRATIONS=<admin migrations folder> node --test   (until both branches share one folder)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createDb, as, anon, service, user, one, all } from './harness.mjs';

let db;
let seq = 0;
const phone = () => `2376700${String(++seq).padStart(5, '0')}`; // auth.users.phone format (no '+')

before(async () => { ({ db } = await createDb()); });
after(async () => { await db?.close(); });

// ── helpers (run as the database owner, like Supabase Auth and the Edge Functions) ──
async function signUp(p = phone(), { confirm = true } = {}) {
  const u = await one(db, `insert into auth.users (phone) values ($1) returning id`, [p]);
  if (confirm) await db.query(`update auth.users set phone_confirmed_at = now() where id = $1`, [u.id]);
  return { id: u.id, phone: p };
}
const profileOf = (id) => one(db, `select * from public.profiles where user_id = $1`, [id]);
async function report({ reporterId, userId = null, zone = 'buea', feltAt = new Date(Date.now() - 120_000), clientId = null,
                        channel = 'app', freeText = 'Windows rattled', evidence = [], provenance = 'device' }) {
  return one(db, `insert into public.reports (reporter_id, user_id, channel, felt_at, neighbourhood, shaking_level,
                    client_report_id, free_text, evidence_paths, lat, lon, location_source, provenance)
                  values ($1, $2, $3, $4, $5, 'moderate', $6, $7, $8, 4.15371, 9.24123, 'gps', $9) returning *`,
    [reporterId, userId, channel, feltAt.toISOString(), zone, clientId, freeText, evidence, provenance]);
}
async function device(userId, { zone = 'buea', language = 'en', token = `ExponentPushToken[${crypto.randomUUID()}]` } = {}) {
  return one(db, `insert into public.devices (user_id, push_token, platform, language, neighbourhood)
                  values ($1, $2, 'android', $3, $4) returning *`, [userId, token, language, zone]);
}
async function event(over = {}) {
  const e = { status: 'confirmed', classification: 'felt', level: 3, confidence: 80, lat: 4.15371, lon: 9.24123,
              affected_zones: ['buea'], alert_sent: false, origin_time: new Date(Date.now() - 300_000).toISOString(), ...over };
  return one(db, `insert into public.events (origin_time, lat, lon, level, confidence, status, classification, affected_zones, alert_sent)
                  values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning *`,
    [e.origin_time, e.lat, e.lon, e.level, e.confidence, e.status, e.classification, e.affected_zones, e.alert_sent]);
}

// ── 1. Sign-in creates the profile and links the reporter ───────────────────
test('phone sign-up: role citizen, profile, reporter linked once the code is verified', async () => {
  const p = phone();
  const u = await one(db, `insert into auth.users (phone) values ($1) returning id, raw_app_meta_data`, [p]);
  assert.equal(u.raw_app_meta_data.role, 'citizen');
  let prof = await profileOf(u.id);
  assert.equal(prof.role, 'citizen');
  assert.equal(prof.reporter_id, null, 'no reporter before the code is verified');

  await db.query(`update auth.users set phone_confirmed_at = now() where id = $1`, [u.id]);
  prof = await profileOf(u.id);
  assert.ok(prof.reporter_id);
  const r = await one(db, `select * from public.reporters where id = $1`, [prof.reporter_id]);
  assert.equal(r.verified, true);
  assert.equal(r.verification, 'otp');
  assert.equal(r.phone_masked, `+237 ${p[3]}•• •• ${p.slice(8, 10)} ${p.slice(10, 12)}`);
  assert.match(r.phone_hash, /^[0-9a-f]{64}$/);
});

test('staff accounts created by email get no citizen role and no profile', async () => {
  const u = await one(db, `insert into auth.users (email) values ('analyst@example.org') returning id, raw_app_meta_data`);
  assert.equal(u.raw_app_meta_data.role, undefined);
  assert.equal(await profileOf(u.id), undefined);
});

// ── 2. SMS first, then the app: one reporter, one trust score ───────────────
test('same phone: SMS report first, then app sign-in → one reporter shared', async () => {
  const p = phone();
  // What sms-webhook does for an incoming SMS:
  const r = await one(db, `select (public.reporter_for_phone($1, 'network', 'device', 'fr')).*`, ['+' + p]);
  await db.query(`update public.reporters set trust_score = 0.65 where id = $1`, [r.id]);
  await report({ reporterId: r.id, channel: 'sms', freeText: null });

  const u = await signUp(p);
  const prof = await profileOf(u.id);
  assert.equal(prof.reporter_id, r.id, 'the app user is linked to the SMS reporter');
  assert.equal(prof.preferred_language, 'fr', 'language taken from the SMS reporter');
  const n = await one(db, `select count(*)::int n from public.reporters where phone_hash = public.phone_hash($1)`, ['+' + p]);
  assert.equal(n.n, 1);
  const again = await one(db, `select trust_score, verification from public.reporters where id = $1`, [r.id]);
  assert.equal(again.trust_score, 0.65, 'trust score kept');
  assert.equal(again.verification, 'otp', 'verification upgraded to otp');

  // The citizen sees the SMS report in "my reports", through RLS and through the SQL API.
  const viaRls = await as(db, user(u.id), () => all(db, `select id, channel from public.reports`));
  assert.equal(viaRls.length, 1);
  assert.equal(viaRls[0].channel, 'sms');
  const mine = await one(db, `select public.mobile_my_reports($1) j`, [u.id]);
  assert.equal(mine.j.length, 1);
});

test('an unverified OTP request for someone else\'s number does not touch their reporter', async () => {
  const p = phone();
  const r = await one(db, `select (public.reporter_for_phone($1, 'network', 'device', 'en')).*`, ['+' + p]);
  const u = await signUp(p, { confirm: false });
  const after = await one(db, `select verification, verified from public.reporters where id = $1`, [r.id]);
  assert.equal(after.verification, 'network');
  assert.equal((await profileOf(u.id)).reporter_id, r.id, 'linked for display, not re-verified');
});

// ── 3. Idempotent offline queue: client_report_id is unique ─────────────────
test('the same client id cannot create two reports', async () => {
  const u = await signUp();
  const { reporter_id } = await profileOf(u.id);
  const clientId = crypto.randomUUID();
  await report({ reporterId: reporter_id, userId: u.id, clientId });
  await assert.rejects(report({ reporterId: reporter_id, userId: u.id, clientId }), /duplicate key|unique/);
  const n = await one(db, `select count(*)::int n from public.reports where client_report_id = $1`, [clientId]);
  assert.equal(n.n, 1);
});

// ── 5. RLS ──────────────────────────────────────────────────────────────────
test('RLS: user A cannot read user B\'s reports, profile, devices or notifications', async () => {
  const a = await signUp(); const b = await signUp();
  const pb = await profileOf(b.id);
  await report({ reporterId: pb.reporter_id, userId: b.id });
  await device(b.id);
  await db.query(`insert into public.user_notifications (user_id, type, title, body) values ($1, 'report_update', 't', 'b')`, [b.id]);

  await as(db, user(a.id), async () => {
    assert.equal((await all(db, `select * from public.reports where user_id = $1`, [b.id])).length, 0);
    assert.equal((await all(db, `select * from public.profiles where user_id = $1`, [b.id])).length, 0);
    assert.equal((await all(db, `select * from public.devices where user_id = $1`, [b.id])).length, 0);
    assert.equal((await all(db, `select * from public.user_notifications where user_id = $1`, [b.id])).length, 0);
    assert.equal((await all(db, `select * from public.profiles`)).length, 1, 'only their own profile');
  });
  await as(db, user(b.id), async () => {
    assert.equal((await all(db, `select * from public.reports`)).length, 1);
    assert.equal((await all(db, `select * from public.devices`)).length, 1);
    assert.equal((await all(db, `select * from public.user_notifications`)).length, 1);
  });
});

test('RLS: citizens get nothing from admin tables and cannot write reports', async () => {
  const u = await signUp();
  const { reporter_id } = await profileOf(u.id);
  await event();
  await as(db, user(u.id), async () => {
    for (const t of ['events', 'seismic_readings', 'seismoscope_readings', 'sensors', 'event_links', 'alerts', 'alert_rules',
                     'ai_messages', 'notifications', 'outbox', 'reporters', 'sensor_heartbeats']) {
      const rows = await all(db, `select id from public.${t}`);
      assert.equal(rows.length, 0, `citizen reads 0 rows from ${t}`);
    }
    // The phone hash is never readable, even by column (admin column grants).
    await assert.rejects(db.query(`select phone_hash from public.reporters`), /permission denied/);
    for (const t of ['push_queue', 'rate_limits', 'alert_subscribers', 'app_config', 'ussd_sessions']) {
      await assert.rejects(db.query(`select * from public.${t}`), /permission denied/, `no privilege on ${t}`);
    }
    await assert.rejects(
      db.query(`insert into public.reports (reporter_id, channel, felt_at, shaking_level) values ($1, 'app', now(), 'light')`, [reporter_id]),
      /row-level security|permission denied/);
  });
});

test('RLS: a citizen may edit a few profile fields, never role or reporter', async () => {
  const u = await signUp();
  await as(db, user(u.id), async () => {
    await db.query(`update public.profiles set display_name = 'Ngozi', home_neighbourhood = 'molyko' where user_id = $1`, [u.id]);
    await assert.rejects(db.query(`update public.profiles set role = 'admin' where user_id = $1`, [u.id]), /permission denied/);
    await assert.rejects(db.query(`update public.profiles set reporter_id = null where user_id = $1`, [u.id]), /permission denied/);
    await assert.rejects(db.query(`update public.user_notifications set title = 'x'`), /permission denied/);
  });
  assert.equal((await profileOf(u.id)).display_name, 'Ngozi');
});

test('RLS: anonymous clients read public_events (and zones) only', async () => {
  const e = await event({ level: 4 });
  await as(db, anon, async () => {
    const pub = await all(db, `select * from public.public_events where id = $1`, [e.id]);
    assert.equal(pub.length, 1);
    assert.ok((await all(db, `select * from public.zones`)).length >= 8);
    for (const t of ['events', 'reports', 'reporters', 'app_messages', 'user_notifications', 'profiles', 'devices']) {
      const ok = await db.query(`select * from public.${t}`).then((r) => r.rows.length, (err) => err.message);
      assert.ok(ok === 0 || /permission denied/.test(ok), `anon gets nothing from ${t} (got ${ok})`);
    }
    await assert.rejects(db.query(`insert into public.public_event_cards (event_id) values ($1)`, [e.id]), /permission denied/);
  });
});

// ── public_events content ───────────────────────────────────────────────────
test('public_events: confirmed or alerted events only, coordinates rounded to ~1 km, EN and FR text', async () => {
  const ok = await event({ level: 4, confidence: 85, affected_zones: ['buea', 'muea'] });
  const crowd = await event({ classification: 'crowd_only' });
  const unverified = await event({ status: 'unverified' });
  const alerted = await event({ status: 'unverified', alert_sent: true });
  const card = await one(db, `select * from public.public_events where id = $1`, [ok.id]);
  assert.equal(card.latitude, '4.15');
  assert.equal(card.longitude, '9.24');
  assert.equal(card.level_label, 'Strong');
  assert.equal(card.zone_label, 'Buea, Muea');
  assert.match(card.public_summary, /^Level 4 of 5 \(Strong\) near Buea, Muea at \d\d:\d\d on \d+ \w+\. 85% sure\.$/);
  assert.match(card.public_summary_fr, /^Niveau 4 sur 5 \(Forte\) près de Buea, Muea/);
  assert.match(card.safety_advice, /Go outside/);
  const cols = Object.keys(card);
  for (const forbidden of ['lat', 'lon', 'ai_summary', 'reviewed_by', 'linked_report_count', 'reports']) {
    assert.ok(!cols.includes(forbidden), `public_events has no ${forbidden}`);
  }
  assert.equal(await one(db, `select 1 from public.public_events where id = $1`, [crowd.id]), undefined);
  assert.equal(await one(db, `select 1 from public.public_events where id = $1`, [unverified.id]), undefined);
  assert.ok(await one(db, `select 1 from public.public_events where id = $1`, [alerted.id]));
  await db.query(`update public.events set status = 'rejected' where id = $1`, [ok.id]);
  assert.equal(await one(db, `select 1 from public.public_events where id = $1`, [ok.id]), undefined, 'rejected events disappear');
});

// ── 6. Report linked to a confirmed event → notification + push queued ─────
test('fusion links a report to a confirmed event → report_update notification and push queued once', async () => {
  const u = await signUp();
  const { reporter_id } = await profileOf(u.id);
  await device(u.id, { language: 'fr' });
  await db.query(`update public.profiles set preferred_language = 'fr' where user_id = $1`, [u.id]);
  const r = await report({ reporterId: reporter_id, userId: u.id });
  const before = (await one(db, `select count(*)::int n from net.http_request_queue where url like '%/push-dispatch'`)).n;

  const result = {
    events: [{
      key: 'k-' + r.id, originTime: Date.now() - 180_000, lat: 4.153, lon: 9.241, depthKm: 5, radiusKm: 2, rmsS: 0.1,
      locationMethod: 'triangulation', locationHash: 'h', level: 3, confidence: 80, status: 'confirmed', classification: 'felt',
      provisional: false, sourceSupport: { instrumental: true, ground: true }, scoreBreakdown: {}, intensityByZone: [],
      affectedZones: ['buea'], visibleSigns: [], offlineNearby: [], linkedReportCount: 1, stationCount: 3, seismoscopeCount: 0,
      predictedMaxMmi: 4, instrumentalMaxMmi: 4, crowdZoneId: null, provenance: 'simulator',
      links: [{ sourceType: 'report', sourceId: r.id, matches: true }],
    }],
    reportUpdates: [{ id: r.id, eventKey: 'k-' + r.id, status: 'linked', flags: [], weight: 0.5, fusionChecks: [], trustMatch: true }],
  };
  await db.query(`select public.apply_fusion_result('fako', $1::jsonb)`, [JSON.stringify(result)]);

  const n = await all(db, `select * from public.user_notifications where user_id = $1 and report_id = $2`, [u.id, r.id]);
  assert.equal(n.length, 1);
  assert.equal(n[0].type, 'report_update');
  assert.equal(n[0].title, 'Votre signalement a aidé à confirmer un événement');
  const q = await all(db, `select * from public.push_queue where user_notification_id = $1`, [n[0].id]);
  assert.equal(q.length, 1);
  assert.equal(q[0].data.type, 'report_update');
  assert.equal(q[0].data.report_id, r.id);
  const afterN = (await one(db, `select count(*)::int n from net.http_request_queue where url like '%/push-dispatch'`)).n;
  assert.ok(afterN > before, 'push-dispatch was requested');

  // Running fusion again (same result) does not notify twice.
  await db.query(`update public.reports set status = 'pending' where id = $1`, [r.id]);
  await db.query(`update public.reports set status = 'linked' where id = $1`, [r.id]);
  assert.equal((await all(db, `select 1 from public.user_notifications where report_id = $1`, [r.id])).length, 1);
});

test('duplicate or rejected reports change status only: no notification', async () => {
  const u = await signUp();
  const { reporter_id } = await profileOf(u.id);
  const e = await event();
  const r1 = await report({ reporterId: reporter_id, userId: u.id });
  await db.query(`update public.reports set status = 'duplicate', event_id = $2 where id = $1`, [r1.id, e.id]);
  await db.query(`update public.reports set status = 'rejected' where id = $1`, [r1.id]);
  assert.equal((await all(db, `select 1 from public.user_notifications where user_id = $1`, [u.id])).length, 0);
});

test('an SMS reporter who later installed the app is notified too; an event confirmed later notifies its linked reports', async () => {
  const p = phone();
  const r = await one(db, `select (public.reporter_for_phone($1, 'network', 'device', 'en')).*`, ['+' + p]);
  const u = await signUp(p);
  const e = await event({ status: 'unverified' });
  const rep = await report({ reporterId: r.id, channel: 'sms', freeText: null });
  await db.query(`update public.reports set status = 'linked', event_id = $2 where id = $1`, [rep.id, e.id]);
  assert.equal((await all(db, `select 1 from public.user_notifications where user_id = $1`, [u.id])).length, 0, 'event not confirmed yet');
  await db.query(`update public.events set status = 'confirmed' where id = $1`, [e.id]);
  const n = await all(db, `select * from public.user_notifications where user_id = $1`, [u.id]);
  assert.equal(n.length, 1);
  assert.match(n[0].body, /^Thank you\. Your report helped confirm the Level 3 tremor \(Noticeable\) felt near Buea/);
});

// ── 7. Public alert → pushes only to devices of the target zones, in their language ──
test('public alert message → pushes only for devices in the target zones, in each device language', async () => {
  const inBuea = await signUp(); const inLimbe = await signUp(); const subscribed = await signUp();
  const dEn = await device(inBuea.id, { zone: 'buea', language: 'en' });
  const dFr = await device(inBuea.id, { zone: 'buea', language: 'fr' });
  const dLimbe = await device(inLimbe.id, { zone: 'limbe' });
  const dSub = await device(subscribed.id, { zone: 'tiko' });
  await db.query(`update public.profiles set alert_zones = '{muea}', home_neighbourhood = 'tiko' where user_id = $1`, [subscribed.id]);
  await db.query(`update public.profiles set home_neighbourhood = 'buea' where user_id = $1`, [inBuea.id]);
  await db.query(`update public.profiles set home_neighbourhood = 'limbe' where user_id = $1`, [inLimbe.id]);
  const e = await event({ level: 4 });
  const a = await one(db, `insert into public.alerts (event_id, kind, level, confidence, zones, channels, status)
                           values ($1, 'alert', 4, 85, '{buea,muea}', '{sms,app}', 'sent') returning id`, [e.id]);
  // What send-alert's app fan-out writes:
  const m = await one(db, `insert into public.app_messages (alert_id, kind, level, confidence, zones, title, headline, body_en, body_fr)
                           values ($1, 'activity', 4, 85, '{buea,muea}', 'FAKO ALERT', 'Level 4 – Strong',
                                   'FAKO ALERT Level 4 of 5. Go outside.', 'ALERTE FAKO Niveau 4 sur 5. Sortez.') returning id`, [a.id]);
  const q = await all(db, `select q.device_id, q.title, q.body, q.data, d.neighbourhood, p.alert_zones
                             from public.push_queue q join public.devices d on d.id = q.device_id
                             left join public.profiles p on p.user_id = d.user_id where q.app_message_id = $1`, [m.id]);
  const byDevice = new Map(q.map((x) => [x.device_id, x]));
  assert.ok(byDevice.has(dEn.id) && byDevice.has(dFr.id) && byDevice.has(dSub.id));
  assert.ok(!byDevice.has(dLimbe.id), 'Limbe device gets nothing');
  for (const x of q) {
    assert.ok(['buea', 'muea'].includes(x.neighbourhood) || x.alert_zones.some((z) => ['buea', 'muea'].includes(z)),
      'every targeted device is in a target zone or subscribed to one');
  }
  assert.equal(byDevice.get(dEn.id).title, 'FAKO ALERT');
  assert.equal(byDevice.get(dFr.id).title, 'Alerte Fako Watch');
  assert.equal(byDevice.get(dFr.id).body, 'ALERTE FAKO Niveau 4 sur 5. Sortez.');
  assert.equal(byDevice.get(dEn.id).data.type, 'alert');
  assert.equal(byDevice.get(dEn.id).data.event_id, e.id);

  // It is in the inbox of the Buea user, typed 'alert', with the event id.
  const inbox = await one(db, `select public.mobile_notifications($1) j`, [inBuea.id]);
  const item = inbox.j.items.find((x) => x.id === m.id);
  assert.equal(item.type, 'alert');
  assert.equal(item.eventId, e.id);
  const limbeInbox = await one(db, `select public.mobile_notifications($1) j`, [inLimbe.id]);
  assert.equal(limbeInbox.j.items.find((x) => x.id === m.id), undefined);
});

// ── Inbox API ───────────────────────────────────────────────────────────────
test('inbox merges broadcasts and personal notifications; mark read works for both', async () => {
  const u = await signUp();
  await db.query(`update public.profiles set home_neighbourhood = 'buea' where user_id = $1`, [u.id]);
  const m = await one(db, `insert into public.app_messages (kind, level, zones, title, headline, body_en, body_fr)
                           values ('activity', 2, '{buea}', 'Activity update', 'Level 2 – Small activity', 'Small tremor.', 'Petite secousse.') returning id`);
  const n = await one(db, `insert into public.user_notifications (user_id, type, title, body) values ($1, 'report_update', 'T', 'B') returning id`, [u.id]);
  let j = (await one(db, `select public.mobile_notifications($1) j`, [u.id])).j;
  assert.ok(j.items.some((x) => x.id === m.id && x.source === 'broadcast'));
  assert.ok(j.items.some((x) => x.id === n.id && x.source === 'personal'));
  const only = (await one(db, `select public.mobile_notifications($1, 'report_update') j`, [u.id])).j;
  assert.ok(only.items.every((x) => x.type === 'report_update'));
  await db.query(`select public.mobile_mark_read($1, $2::uuid[])`, [u.id, [m.id, n.id]]);
  j = (await one(db, `select public.mobile_notifications($1) j`, [u.id])).j;
  assert.ok(j.items.find((x) => x.id === m.id).readAt);
  assert.ok(j.items.find((x) => x.id === n.id).readAt);
});

// ── Weekly report ───────────────────────────────────────────────────────────
test('weekly report: EN and FR summary of last week, once per week, pushed to every device', async () => {
  const u = await signUp();
  const d = await device(u.id, { zone: 'limbe', language: 'fr' });
  const now = new Date('2027-03-15T07:00:00Z'); // Monday 08:00 in Douala
  await event({ origin_time: '2027-03-10T10:00:00Z', level: 2, affected_zones: ['tiko'] });
  await event({ origin_time: '2027-03-12T18:00:00Z', level: 3, confidence: 82, affected_zones: ['buea', 'muea'] });
  await event({ origin_time: '2027-03-12T19:00:00Z', classification: 'crowd_only', level: 5 }); // never counted
  await event({ origin_time: '2027-03-16T10:00:00Z', level: 5 }); // next week
  const id = (await one(db, `select public.mobile_weekly_report($1) id`, [now.toISOString()])).id;
  assert.ok(id);
  const m = await one(db, `select * from public.app_messages where id = $1`, [id]);
  assert.equal(m.kind, 'weekly');
  assert.equal(m.level, 3);
  assert.equal(m.data.events, 2);
  assert.equal(m.data.periodLabel, '8 Mar – 14 Mar');
  assert.match(m.body_en, /^Fako Watch, week of 8 Mar – 14 Mar: 2 tremors were confirmed near Buea, Muea, Tiko\./);
  assert.match(m.body_en, /Highest Activity Level: 3 of 5 \(Noticeable\)\. 82% sure\./);
  assert.match(m.body_fr, /^Fako Watch, semaine du 8 mars – 14 mars : 2 secousses confirmées/);
  assert.equal((await one(db, `select public.mobile_weekly_report($1) id`, [now.toISOString()])).id, null, 'once per week');
  const q = await one(db, `select * from public.push_queue where app_message_id = $1 and device_id = $2`, [id, d.id]);
  assert.equal(q.title, 'Bilan de la semaine');
  assert.equal(q.data.type, 'weekly');
});

// ── Devices cleanup ─────────────────────────────────────────────────────────
test('devices-cleanup deactivates rejected tokens and devices idle for 90 days', async () => {
  const u = await signUp();
  const old = await device(u.id); const rejected = await device(u.id); const fresh = await device(u.id);
  await db.query(`update public.devices set last_seen = now() - interval '91 days' where id = $1`, [old.id]);
  await db.query(`update public.devices set last_error = 'DeviceNotRegistered' where id = $1`, [rejected.id]);
  await db.query(`select public.devices_cleanup()`);
  const rows = await all(db, `select id, active from public.devices where user_id = $1`, [u.id]);
  const active = Object.fromEntries(rows.map((r) => [r.id, r.active]));
  assert.equal(active[old.id], false);
  assert.equal(active[rejected.id], false);
  assert.equal(active[fresh.id], true);
});

// ── Trusted Observer ────────────────────────────────────────────────────────
test('Trusted Observer: automatic at trust ≥ 0.8 and 6 confirmed reports; admin override wins', async () => {
  const u = await signUp();
  const { reporter_id } = await profileOf(u.id);
  await db.query(`update public.reporters set trust_score = 0.8, matched_count = 5 where id = $1`, [reporter_id]);
  assert.equal((await one(db, `select trusted_observer t from public.reporters where id = $1`, [reporter_id])).t, false);
  await db.query(`update public.reporters set matched_count = 6 where id = $1`, [reporter_id]);
  assert.equal((await one(db, `select trusted_observer t from public.reporters where id = $1`, [reporter_id])).t, true);
  assert.equal((await one(db, `select public.mobile_profile($1) j`, [u.id])).j.trustedObserver, true);
  await db.query(`update public.reporters set observer_override = false where id = $1`, [reporter_id]);
  assert.equal((await one(db, `select trusted_observer t from public.reporters where id = $1`, [reporter_id])).t, false);
});

// ── Profile API ─────────────────────────────────────────────────────────────
test('profile: masked phone, update propagates zone and language to reporter and devices', async () => {
  const u = await signUp();
  const d = await device(u.id, { zone: 'buea', language: 'en' });
  const prof = (await one(db, `select public.mobile_profile($1) j`, [u.id])).j;
  assert.match(prof.phoneMasked, /^\+237 \d•• •• \d\d \d\d$/);
  const upd = (await one(db, `select public.mobile_update_profile($1, $2::jsonb) j`,
    [u.id, JSON.stringify({ displayName: 'Ewane', preferredLanguage: 'fr', homeNeighbourhood: 'limbe', avatarPath: `${u.id}/avatar-1.jpg` })])).j;
  assert.equal(upd.displayName, 'Ewane');
  assert.equal(upd.homeNeighbourhood, 'limbe');
  const r = await one(db, `select zone_id, language from public.reporters where id = (select reporter_id from public.profiles where user_id = $1)`, [u.id]);
  assert.deepEqual([r.zone_id, r.language], ['limbe', 'fr']);
  const dev = await one(db, `select neighbourhood, language from public.devices where id = $1`, [d.id]);
  assert.deepEqual([dev.neighbourhood, dev.language], ['limbe', 'fr']);
  await assert.rejects(db.query(`select public.mobile_update_profile($1, $2::jsonb)`,
    [u.id, JSON.stringify({ avatarPath: 'someone-else/avatar.jpg' })]), /user folder/);
});

// ── 8. Account deletion: anonymize ──────────────────────────────────────────
test('anonymize_account keeps the science, removes the person', async () => {
  const p = phone();
  const u = await signUp(p);
  const { reporter_id } = await profileOf(u.id);
  await device(u.id);
  const rep = await report({ reporterId: reporter_id, userId: u.id, evidence: [`${u.id}/c1/a.jpg`], freeText: 'I live behind the church' });
  await db.query(`select public.subscriber_upsert($1, public.phone_hash($1), public.phone_mask($1), '{buea}', 'en', 'resident', false)`, ['+' + p]);

  const res = (await one(db, `select public.anonymize_account($1) j`, [u.id])).j;
  assert.deepEqual(res.evidencePaths, [`${u.id}/c1/a.jpg`]);
  const r = await one(db, `select * from public.reports where id = $1`, [rep.id]);
  assert.equal(r.user_id, null);
  assert.equal(r.free_text, null);
  assert.deepEqual(r.evidence_paths, []);
  assert.equal(r.shaking_level, 'moderate', 'observation kept');
  assert.equal(r.neighbourhood, 'buea');
  assert.equal(r.lat, 4.153, 'exact GPS replaced by the zone centre');
  const rr = await one(db, `select phone_hash, phone_masked from public.reporters where id = $1`, [reporter_id]);
  assert.match(rr.phone_hash, /^deleted:/);
  assert.equal((await all(db, `select 1 from public.alert_subscribers where phone_hash = public.phone_hash($1)`, ['+' + p])).length, 0);

  // delete-account then deletes the auth user: personal rows go, the anonymized report stays.
  await db.query(`delete from auth.users where id = $1`, [u.id]);
  assert.equal(await profileOf(u.id), undefined);
  assert.equal((await all(db, `select 1 from public.devices where user_id = $1`, [u.id])).length, 0);
  assert.ok(await one(db, `select 1 from public.reports where id = $1`, [rep.id]));
  // The same phone signing up again starts with a new reporter.
  const again = await signUp(p);
  assert.notEqual((await profileOf(again.id)).reporter_id, reporter_id);
});

// ── Auth hook ───────────────────────────────────────────────────────────────
test('before-user-created hook: phone sign-ups pass, unlisted emails are refused', async () => {
  const call = async (u) => (await one(db, `select public.hook_before_user_created($1::jsonb) j`, [JSON.stringify({ metadata: {}, user: u })])).j;
  assert.deepEqual(await call({ phone: '237670000999', email: '', app_metadata: { provider: 'phone' } }), {});
  const refused = await call({ phone: '', email: 'someone@example.org', app_metadata: { provider: 'email' } });
  assert.equal(refused.error.http_code, 403);
  await db.query(`update public.app_config set value = 'analyst@fakowatch.org' where key = 'staff_signup_emails'`);
  assert.deepEqual(await call({ phone: '', email: 'Analyst@FakoWatch.org', app_metadata: { provider: 'email' } }), {});
});

// ── Public feed and rate limits ─────────────────────────────────────────────
test('public feed: level, events and last update, light by default', async () => {
  await event({ level: 4, affected_zones: ['molyko'] });
  const j = (await one(db, `select public.mobile_public_feed(null, 5, 'fr') j`)).j;
  assert.ok(j.level >= 1 && j.level <= 5);
  assert.ok(j.events.length >= 1 && j.events.length <= 5);
  assert.ok(j.lastUpdated);
  assert.equal(j.messages, null);
  assert.equal(typeof j.events[0].summary, 'string');
  assert.ok(Buffer.byteLength(JSON.stringify(j)) < 5000, 'under 5 KB (RES-01)');
});

test('rate_limit_take counts per window', async () => {
  const s = crypto.randomUUID();
  const r1 = (await one(db, `select public.rate_limit_take('t', $1, 2, 60) j`, [s])).j;
  const r2 = (await one(db, `select public.rate_limit_take('t', $1, 2, 60) j`, [s])).j;
  const r3 = (await one(db, `select public.rate_limit_take('t', $1, 2, 60) j`, [s])).j;
  assert.deepEqual([r1.allowed, r2.allowed, r3.allowed], [true, true, false]);
  await as(db, user(crypto.randomUUID()), async () => {
    await assert.rejects(db.query(`select public.rate_limit_take('t', 'x', 1, 60)`), /permission denied/);
  });
});

// ── Push dispatch bookkeeping ───────────────────────────────────────────────
test('push queue: claim once, complete, deactivate rejected tokens, log to outbox without the token', async () => {
  const u = await signUp();
  await db.query(`update public.profiles set home_neighbourhood = 'bokwango' where user_id = $1`, [u.id]);
  const ok = await device(u.id, { zone: 'bokwango' });
  const gone = await device(u.id, { zone: 'bokwango' });
  await db.query(`delete from public.push_queue where status = 'pending'`); // isolate from earlier tests
  const m = await one(db, `insert into public.app_messages (kind, level, zones, title, headline, body_en, body_fr)
                           values ('activity', 3, '{bokwango}', 'Activity update', 'Level 3', 'Felt in Bokwango.', 'Ressentie à Bokwango.') returning id`);
  const claimed = await as(db, service, async () => (await one(db, `select public.push_queue_claim(100) j`)).j);
  const mine = claimed.filter((c) => c.deviceId === ok.id || c.deviceId === gone.id);
  assert.equal(mine.length, 2);
  assert.equal(mine[0].ownerPhone, '+' + u.phone);
  assert.equal(mine[0].personal, false);
  const again = (await one(db, `select public.push_queue_claim(100) j`)).j;
  assert.equal(again.filter((c) => c.deviceId === ok.id).length, 0, 'a claimed push is not claimed twice');

  const results = mine.map((c) => c.deviceId === ok.id
    ? { id: c.id, status: 'sent', ticketId: 'tk-1', error: null, deviceGone: false }
    : { id: c.id, status: 'failed', ticketId: null, error: 'DeviceNotRegistered', deviceGone: true });
  await as(db, service, () => db.query(`select public.push_queue_complete($1::jsonb, 'expo')`, [JSON.stringify(results)]));
  assert.equal((await one(db, `select active from public.devices where id = $1`, [gone.id])).active, false);
  assert.equal((await one(db, `select active from public.devices where id = $1`, [ok.id])).active, true);
  const log = await all(db, `select to_masked, status, reason from public.outbox where channel = 'push' and body like 'Activity update: Felt in Bokwango.%'`);
  assert.equal(log.length, 2);
  assert.ok(log.every((l) => l.to_masked.startsWith('device …') && !l.to_masked.includes('ExponentPushToken')));
  void m;

  // Receipts are checked 15 minutes later; an error receipt marks the push failed.
  await db.query(`update public.push_queue set sent_at = now() - interval '20 minutes' where ticket_id = 'tk-1'`);
  const pending = (await one(db, `select public.push_receipts_pending() j`)).j;
  const p = pending.find((x) => x.ticketId === 'tk-1');
  assert.ok(p);
  await db.query(`select public.push_receipts_apply($1::jsonb)`, [JSON.stringify([{ id: p.id, ok: false, error: 'MessageRateExceeded', deviceGone: false }])]);
  const row = await one(db, `select status, receipt_checked_at from public.push_queue where id = $1`, [p.id]);
  assert.equal(row.status, 'failed');
  assert.ok(row.receipt_checked_at);
});

test('evidence clean-up candidates: expired, orphan and oversize files; forget removes the paths', async () => {
  const u = await signUp();
  const { reporter_id } = await profileOf(u.id);
  const keep = `${u.id}/r-keep/1-a.jpg`, expired = `${u.id}/r-old/1-b.jpg`, orphan = `${u.id}/r-none/1-c.jpg`, big = `${u.id}/r-keep/2-d.jpg`;
  await report({ reporterId: reporter_id, userId: u.id, evidence: [keep, big] });
  const old = await report({ reporterId: reporter_id, userId: u.id, evidence: [expired], feltAt: new Date(Date.now() - 400 * 86400_000) });
  const obj = (name, size, mime, ageDays) => db.query(
    `insert into storage.objects (bucket_id, name, metadata, created_at) values ('report-evidence', $1, $2, now() - make_interval(days => $3))`,
    [name, JSON.stringify({ size, mimetype: mime }), ageDays]);
  await obj(keep, 2_000_000, 'image/jpeg', 1);
  await obj(big, 20_000_000, 'image/jpeg', 1);
  await obj(expired, 1_000, 'image/jpeg', 400);
  await obj(orphan, 1_000, 'image/jpeg', 8);
  const c = (await one(db, `select public.evidence_cleanup_candidates() j`)).j;
  const reasons = Object.fromEntries(c.filter((x) => x.name.startsWith(u.id)).map((x) => [x.name, x.reason]));
  assert.deepEqual(reasons, { [expired]: 'expired', [orphan]: 'orphan', [big]: 'oversize' });
  await db.query(`select public.evidence_forget($1::text[])`, [[expired, big]]);
  assert.deepEqual((await one(db, `select evidence_paths from public.reports where id = $1`, [old.id])).evidence_paths, []);
  const names = (await one(db, `select public.storage_object_names('report-evidence', $1) n`, [u.id])).n;
  assert.equal(names.length, 4);
});

test('drills: simulated events are labelled on public cards and left out of the weekly report', async () => {
  const sim = await one(db, `insert into public.events (origin_time, lat, lon, level, confidence, status, classification, affected_zones, provenance)
                             values ('2027-05-05T10:00:00Z', 4.15, 9.24, 4, 90, 'confirmed', 'felt', '{buea}', 'synthetic_physics_based') returning id`);
  const real = await one(db, `insert into public.events (origin_time, lat, lon, level, confidence, status, classification, affected_zones)
                              values ('2027-05-06T10:00:00Z', 4.15, 9.24, 2, 70, 'confirmed', 'felt', '{tiko}') returning id`);
  const card = await one(db, `select simulated, public_summary, public_summary_fr from public.public_events where id = $1`, [sim.id]);
  assert.equal(card.simulated, true);
  assert.match(card.public_summary, /^Exercise – Level 4 of 5/);
  assert.match(card.public_summary_fr, /^Exercice – Niveau 4 sur 5/);
  assert.equal((await one(db, `select simulated from public.public_events where id = $1`, [real.id])).simulated, false);
  const feed = (await one(db, `select public.mobile_public_feed(null, 50) j`)).j;
  assert.equal(feed.events.find((x) => x.id === sim.id).simulated, true);

  const w = (await one(db, `select public.mobile_weekly_report('2027-05-10T07:00:00Z') id`)).id;
  const m = await one(db, `select level, data from public.app_messages where id = $1`, [w]);
  assert.deepEqual([m.data.events, m.level, m.data.zones], [1, 2, ['tiko']], 'only the real event counts');

  // Once the live-simulation migration adds events.simulated, the column decides.
  await db.query(`alter table public.events add column if not exists simulated boolean`);
  await db.query(`update public.events set simulated = true, confidence = 71 where id = $1`, [real.id]);
  assert.equal((await one(db, `select simulated from public.public_events where id = $1`, [real.id])).simulated, true);
});

// ── Emergency alerts ────────────────────────────────────────────────────────
async function staff(role) {
  const u = await one(db, `insert into auth.users (email, raw_app_meta_data) values ($1, $2) returning id`,
    [`${role}-${++seq}@fakowatch.org`, JSON.stringify({ role })]);
  return u.id;
}
async function proposal(level, confidence, over = {}) {
  const e = await event({ level, confidence });
  return one(db, `insert into public.alerts (event_id, kind, level, confidence, zones, channels, status, auto, provenance)
                  values ($1, 'alert', $2, $3, $4, '{sms,app}', $5, false, 'device') returning *`,
    [e.id, level, confidence, over.zones ?? ['buea'], over.status ?? 'pending_approval']);
}

test('critical proposal (level 5, ≥ 90%): severity critical, proposal recorded, administrator paged', async () => {
  const a = await proposal(5, 92);
  assert.equal(a.severity, 'critical');
  const d = await all(db, `select decision from public.alert_decisions where alert_id = $1`, [a.id]);
  assert.deepEqual(d.map((x) => x.decision), ['proposed']);
  assert.ok(await one(db, `select 1 from public.notifications where kind = 'critical_approval_needed' and dedupe_key = $1`, [`critical:${a.id}`]));
  const b = await proposal(4, 95);
  assert.equal(b.severity, 'normal', 'level 4 is not critical');
  const c = await proposal(5, 85);
  assert.equal(c.severity, 'normal', 'below 90% is not critical');
});

test('a critical alert is never sent automatically and only an administrator can approve it', async () => {
  const auto = await proposal(5, 95, { status: 'queued' });
  assert.equal(auto.status, 'pending_approval', 'queued without an administrator → back to approval');
  const analyst = await staff('analyst');
  const admin = await staff('admin');
  await as(db, user(analyst, 'analyst'), async () => {
    await assert.rejects(db.query(`select public.approve_alert($1)`, [auto.id]), /critical alert needs an administrator/);
  });
  const before = (await one(db, `select count(*)::int n from net.http_request_queue where url like '%/send-alert'`)).n;
  await as(db, user(admin, 'admin'), () => db.query(`select public.approve_alert($1)`, [auto.id]));
  const after = await one(db, `select status, approved_by from public.alerts where id = $1`, [auto.id]);
  assert.deepEqual([after.status, after.approved_by], ['queued', admin]);
  assert.ok((await one(db, `select count(*)::int n from net.http_request_queue where url like '%/send-alert'`)).n > before, 'send-alert requested');
  const trail = await all(db, `select decision, actor_id, actor_role from public.alert_decisions where alert_id = $1 order by created_at`, [auto.id]);
  assert.deepEqual(trail.map((t) => t.decision), ['proposed', 'approved']);
  assert.deepEqual([trail[1].actor_id, trail[1].actor_role], [admin, 'admin']);
  // A normal alert can still be approved by an analyst.
  const normal = await proposal(4, 80);
  await as(db, user(analyst, 'analyst'), () => db.query(`select public.approve_alert($1)`, [normal.id]));
  assert.equal((await one(db, `select status from public.alerts where id = $1`, [normal.id])).status, 'queued');
});

test('composer: an analyst cannot send a critical alert directly; rejection is recorded', async () => {
  const analyst = await staff('analyst');
  const e = await event({ level: 5, confidence: 96 });
  const r = await as(db, user(analyst, 'analyst'), async () =>
    (await one(db, `select public.compose_alert($1, 5, '{buea}', '{"en":"x","fr":"y"}'::jsonb) j`, [e.id])).j);
  assert.equal(r.status, 'pending_approval');
  assert.equal(r.severity, 'critical');
  await as(db, user(analyst, 'analyst'), () => db.query(`select public.cancel_alert($1)`, [r.id]));
  const trail = await all(db, `select decision from public.alert_decisions where alert_id = $1 order by created_at`, [r.id]);
  assert.deepEqual(trail.map((t) => t.decision), ['proposed', 'rejected']);
});

test('DEMO alerts: never queued; fan-out only to test phones, personal DEMO notifications, no public message', async () => {
  await assert.rejects(db.query(`insert into public.alerts (kind, level, confidence, zones, status, demo) values ('alert', 5, 100, '{buea}', 'queued', true)`),
    /DEMO alerts are never distributed publicly/);
  const tester = await signUp('237600000004');
  const other = await signUp();
  const dTest = await device(tester.id, { language: 'fr' });
  const dOther = await device(other.id);
  await db.query(`update public.profiles set preferred_language = 'fr' where user_id = $1`, [tester.id]);
  const a = await one(db, `insert into public.alerts (kind, level, confidence, zones, status, demo, severity, messages, provenance)
                           values ('alert', 5, 100, '{buea}', 'sent', true, 'critical', '{"en":"DEMO - TEST","fr":"DEMO - TEST FR"}', 'simulator') returning id`);
  const msgsBefore = (await one(db, `select count(*)::int n from public.app_messages`)).n;
  const r = (await one(db, `select public.demo_alert_fanout($1, $2::text[]) j`, [a.id, ['+237600000004']])).j;
  assert.deepEqual(r, { users: 1, devices: 1 });
  const q = await all(db, `select device_id, title, data from public.push_queue where data ->> 'alert_id' = $1`, [a.id]);
  assert.deepEqual(q.map((x) => x.device_id), [dTest.id]);
  assert.ok(!q.some((x) => x.device_id === dOther.id));
  assert.equal(q[0].title, 'DÉMO – ALERTE FAKO (test)');
  assert.deepEqual([q[0].data.demo, q[0].data.critical], [true, true]);
  assert.equal((await one(db, `select count(*)::int n from public.app_messages`)).n, msgsBefore, 'nothing in the public feed');
  const inbox = (await one(db, `select public.mobile_notifications($1) j`, [tester.id])).j;
  assert.ok(inbox.items.some((x) => x.type === 'alert_test' && x.body === 'DEMO - TEST FR'));
});

test('critical public alert → pushes flagged critical (emergency sound); delivery report updates the outbox', async () => {
  const u = await signUp();
  await db.query(`update public.profiles set home_neighbourhood = 'ekona' where user_id = $1`, [u.id]);
  const d = await device(u.id, { zone: 'ekona' });
  const a = await proposal(5, 97, { zones: ['ekona'] });
  const m = await one(db, `insert into public.app_messages (alert_id, kind, level, zones, title, headline, body_en, body_fr)
                           values ($1, 'activity', 5, '{ekona}', 'Activity Update', 'Level 5', 'Go out now.', 'Sortez.') returning id`, [a.id]);
  const q = await one(db, `select data from public.push_queue where app_message_id = $1 and device_id = $2`, [m.id, d.id]);
  assert.equal(q.data.critical, true);
  await db.query(`insert into public.outbox (channel, to_masked, body, status, provider, alert_id, reason, provider_message_id)
                  values ('sms', '+237 6•• •• 00 01', 'x', 'sent', 'africastalking', $1, 'alert', 'ATXid_e2e_1')`, [a.id]);
  assert.equal((await one(db, `select public.record_sms_delivery('ATXid_e2e_1', 'Success') n`)).n, 1);
  const admin = await staff('admin');
  const g = await as(db, user(admin, 'admin'), async () => (await one(db, `select public.get_alerts(500) j`)).j);
  const row = g.alerts.find((x) => x.id === a.id);
  assert.equal(row.severity, 'critical');
  assert.equal(row.smsDelivered, 1);
  assert.equal(row.decisions[0].decision, 'proposed');
  assert.ok(g.outbox.some((o) => o.deliveryStatus === 'Success'));
});

test('SMS alert opt-in from the app: subscribes the phone for its zones, opt-out deactivates it', async () => {
  const u = await signUp();
  await db.query(`select public.mobile_update_profile($1, $2::jsonb)`, [u.id, JSON.stringify({ homeNeighbourhood: 'tiko', alertZones: ['limbe'], smsAlerts: true })]);
  const s = await one(db, `select zone_ids, active, language, role from public.alert_subscribers where phone_hash = public.phone_hash($1)`, ['+' + u.phone]);
  assert.deepEqual([s.active, s.role, [...s.zone_ids].sort()], [true, 'resident', ['limbe', 'tiko']]);
  assert.equal((await one(db, `select public.mobile_profile($1) j`, [u.id])).j.smsAlerts, true);
  await db.query(`select public.mobile_update_profile($1, $2::jsonb)`, [u.id, JSON.stringify({ smsAlerts: false })]);
  assert.equal((await one(db, `select active from public.alert_subscribers where phone_hash = public.phone_hash($1)`, ['+' + u.phone])).active, false);
});

test('mobile SQL API is not callable by clients', async () => {
  const u = await signUp();
  for (const call of [`public.mobile_profile('${u.id}')`, `public.anonymize_account('${u.id}')`, `public.mobile_my_reports('${u.id}')`,
                      `public.enqueue_report_update('${u.id}')`, `public.mobile_weekly_report()`]) {
    await as(db, user(u.id), async () => {
      await assert.rejects(db.query(`select ${call}`), /permission denied/, call);
    });
    await as(db, anon, async () => {
      await assert.rejects(db.query(`select ${call}`), /permission denied/, call);
    });
  }
  await as(db, service, async () => { assert.ok((await one(db, `select public.mobile_profile($1) j`, [u.id])).j); });
});
