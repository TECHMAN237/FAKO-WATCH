// One-command demo scenario (PRD DEMO-01, simulated data only):
//   reset simulated data → heartbeats → 5 station picks → 3 seismoscopes → 23 reports (app, SMS, USSD, fakes)
//   → wait for fusion → print the event → approve the pending alert (mock SMS) → print deliveries.
// Usage: bun scripts/demo.ts [--check] [--no-approve] [--keep]
//   --check      end-to-end assertions (exit code 1 on failure)
//   --no-approve leave the Level 4–5 alert waiting for an analyst
//   --keep       do not remove the previous simulated data first
import { SynthEvent } from '../supabase/functions/_shared/synthetic.ts';
import { ENV, flag, log, rpc, sleep } from './lib.ts';
import { heartbeatAll } from './simulate_heartbeats.ts';
import { sendSeismoscopes, sendStationPicks } from './simulate_seismoscopes.ts';
import { demoPlan, sendPlanned } from './simulate_reports.ts';

const results: { name: string; ok: boolean; detail: string }[] = [];
const check = (name: string, ok: boolean, detail = '') => { results.push({ name, ok, detail }); log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`); };

const runId = 'demo' + Date.now().toString(36);
if (!flag('keep')) log('reset simulated data:', JSON.stringify(await rpc('reset_simulation')));

// Test numbers become subscribers: the first as a resident (EN), the second as a responder (FR).
const tests = (ENV.SMS_TEST_NUMBERS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
if (tests[0]) await rpc('admin_add_subscriber', { p_phone: tests[0], p_zones: ['all'], p_language: 'en', p_role: 'resident', p_test: true });
if (tests[1]) await rpc('admin_add_subscriber', { p_phone: tests[1], p_zones: ['all'], p_language: 'fr', p_role: 'responder', p_test: true });
log(`subscribers: ${tests.length} test number(s) (SMS stay in the outbox while SMS_PROVIDER=mock)`);

log(`heartbeats: ${await heartbeatAll()} / 8 sensors online`);
const ev: SynthEvent = { lat: 4.19, lon: 9.20, depthKm: 6, originMs: Date.now() - 60_000, pgvAt10Km: 6 };
log(`simulated tremor at ${new Date(ev.originMs).toISOString()} (${ev.lat}, ${ev.lon}), depth ${ev.depthKm} km`);
log(`station picks accepted: ${await sendStationPicks(ev, runId)} / 5`);
log(`seismoscope batches accepted: ${await sendSeismoscopes(ev, runId)} / 3`);

const plan = demoPlan(ev);
const sent: Record<string, { reportId: string | null; status: string | null; http: number }> = {};
for (const p of plan) {
  const r = await sendPlanned(p, ev, runId);
  sent[p.label] = r;
}
const byChannel = plan.reduce<Record<string, number>>((a, p) => ({ ...a, [p.channel]: (a[p.channel] ?? 0) + 1 }), {});
log(`reports sent: ${plan.length} (${Object.entries(byChannel).map(([k, v]) => `${v} ${k}`).join(', ')})`);

// Wait for fusion (triggered on every insert; pg_cron every 10 s catches anything a busy lock skipped).
const from = new Date(ev.originMs - 5 * 60_000).toISOString();
let event: any = null;
const t0 = Date.now();
while (Date.now() - t0 < 150_000) {
  const list = await rpc<any[]>('get_events', { p_from: from, p_to: new Date(Date.now() + 600_000).toISOString(), p_status: null, p_limit: 20 });
  event = list.filter((e) => e.provenance === 'simulator' && e.stationCount >= 3).sort((a, b) => b.linkedReportCount - a.linkedReportCount)[0] ?? null;
  if (event && event.linkedReportCount >= 22 && event.aiSummary) break;
  if ((Date.now() - t0) % 50_000 < 3_000) await heartbeatAll();
  await sleep(3000);
}
if (!event) { log('No event yet. Check the fusion-run logs in the Supabase dashboard.'); process.exit(1); }
const full = await rpc<any>('get_event', { p_id: event.id });
log('──────── EVENT ────────');
log(`${full.code}  status ${full.status} (${full.classification})  Level ${full.level}  confidence ${full.confidence}%`);
log(`breakdown ${JSON.stringify(full.confidenceBreakdown)}`);
log(`epicentre ${full.epicentre?.latitude}, ${full.epicentre?.longitude}  depth ${full.depthKm} km  ±${full.uncertaintyRadiusKm} km (${full.locationMethod}, rms ${full.rmsResidualS} s)`);
log(`sources: ${full.stationCount} stations, ${full.seismoscopeCount} seismoscopes, ${full.linkedReportCount} reports; felt zones: ${full.intensityByZone.filter((z: any) => z.feltValidated).map((z: any) => z.name).join(', ')}`);
log(`AI (${full.aiSource}): ${full.aiSummary}`);

let alerts = full.alerts as any[];
const pending = alerts.find((a) => a.status === 'pending_approval');
if (pending && !flag('no-approve')) {
  log(`approving alert Level ${pending.level} for ${pending.zones.join(', ')} (as the analyst would)…`);
  await rpc('approve_alert', { p_id: pending.id });
  for (let i = 0; i < 15; i++) {
    await sleep(2000);
    alerts = (await rpc<any>('get_event', { p_id: event.id })).alerts;
    if (alerts.every((a) => a.status !== 'queued')) break;
  }
}
log('──────── ALERTS ────────');
for (const a of alerts) log(`${a.kind.padEnd(17)} L${a.level} ${a.status.padEnd(16)} recipients ${a.recipients}, delivered ${a.delivered}  "${(a.messages?.en ?? '').slice(0, 90)}…"`);
const box = await rpc<any>('get_alerts', { p_limit: 20 });
for (const o of box.outbox.slice(0, 6)) log(`outbox ${o.status.padEnd(16)} ${o.to}  ${o.reason}  "${o.body.slice(0, 70)}…"`);

if (flag('check')) {
  log('──────── CHECKS ────────');
  const events = (await rpc<any[]>('get_events', { p_from: from, p_to: new Date(Date.now() + 600_000).toISOString(), p_status: null, p_limit: 50 }))
    .filter((e) => e.provenance === 'simulator' && e.status !== 'noise');
  check('exactly 1 event for the scenario', events.length === 1, events.map((e) => `${e.code}:${e.status}`).join(' '));
  check('the event is confirmed', full.status === 'confirmed', full.status);
  check('stations and seismoscopes linked', full.stationCount === 5 && full.seismoscopeCount === 3, `${full.stationCount} stations, ${full.seismoscopeCount} seismoscopes`);
  check('epicentre within 2 km of the simulated one', !!full.epicentre && Math.hypot((full.epicentre.latitude - ev.lat) * 111, (full.epicentre.longitude - ev.lon) * 111 * Math.cos(ev.lat * Math.PI / 180)) < 2);
  for (const p of plan.filter((x) => x.expect !== 'linked' && sent[x.label].reportId)) {
    const r = await rpc<any>('get_report', { p_id: sent[p.label].reportId });
    check(`${p.label} → ${p.expect}`, r.status === p.expect, `${r.status} [${r.flags.join(', ')}]`);
  }
  check('AI summary present', !!full.aiSummary, full.aiSource);
  check('an alert was queued or sent', alerts.length > 0, alerts.map((a) => `${a.kind}:${a.status}`).join(' '));
  const failed = results.filter((r) => !r.ok).length;
  log(`${results.length - failed}/${results.length} checks passed`);
  process.exit(failed ? 1 : 0);
}
