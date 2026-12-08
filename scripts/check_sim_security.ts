// Security checks for the live simulation (PRD-style PASS/FAIL list, exit 1 on failure):
// only signed-in admin/analyst can start or stop a run, only admin can reset, devices only reach their own commands,
// anon has no access to simulation_runs / device_commands, and the recommended danger alerts (send, all clear,
// re-evaluation, acks, analyses, recommendations, deliveries, audit log) need a staff session.
// Usage: bun scripts/check_sim_security.ts   (FAKO_ADMIN_EMAIL / FAKO_ADMIN_PASSWORD; device keys file for the device checks)
import { existsSync } from 'node:fs';
import { adminToken, deviceKeys, FN, KEYS_FILE, PUBLISHABLE_KEY, SUPABASE_URL } from './lib.ts';

const results: boolean[] = [];
const check = (name: string, ok: boolean, detail = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`); };
const req = async (url: string, init: RequestInit = {}) => { const r = await fetch(url, init); return { status: r.status, text: await r.text() }; };
const json = { 'Content-Type': 'application/json' };

// Edge Functions: no session / anon key / a device key instead of a staff session.
for (const [name, body] of [['simulation-start', { scenario: 'synthetic' }], ['simulation-stop', {}], ['simulation-reset', { all: true }]] as const) {
  const none = await req(`${FN}/${name}`, { method: 'POST', headers: json, body: JSON.stringify(body) });
  check(`${name} without a session is refused`, none.status === 401, `HTTP ${none.status}`);
  const anon = await req(`${FN}/${name}`, { method: 'POST', headers: { ...json, apikey: PUBLISHABLE_KEY, Authorization: `Bearer ${PUBLISHABLE_KEY}` }, body: JSON.stringify(body) });
  check(`${name} with the public (anon) key is refused`, anon.status === 401, `HTTP ${anon.status}`);
  const forged = await req(`${FN}/${name}`, { method: 'POST', headers: { ...json, Authorization: 'Bearer eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoiYWRtaW4ifQ.x' }, body: JSON.stringify(body) });
  check(`${name} with a forged JWT is refused`, forged.status === 401, `HTTP ${forged.status}`);
}

// Recommended danger alerts: sending, cancelling and re-evaluating need a staff session.
const someId = '00000000-0000-4000-8000-000000000000';
for (const [name, body] of [['send-alert', { recommendationId: someId }], ['alert-cancel', { alertId: someId }], ['evaluate-recommendation', { eventId: someId }]] as const) {
  const none = await req(`${FN}/${name}`, { method: 'POST', headers: json, body: JSON.stringify(body) });
  check(`${name} without a session is refused`, none.status === 401, `HTTP ${none.status}`);
  const anon = await req(`${FN}/${name}`, { method: 'POST', headers: { ...json, apikey: PUBLISHABLE_KEY, Authorization: `Bearer ${PUBLISHABLE_KEY}` }, body: JSON.stringify(body) });
  check(`${name} with the public (anon) key is refused`, anon.status === 401, `HTTP ${anon.status}`);
}
// alerts-active (the app's HTTPS check): a citizen session is required.
for (const [label, headers] of [['without a session', {}], ['with the public (anon) key', { apikey: PUBLISHABLE_KEY, Authorization: `Bearer ${PUBLISHABLE_KEY}` }]] as const) {
  const r = await req(`${FN}/alerts-active`, { headers });
  check(`alerts-active ${label} is refused`, r.status === 401, `HTTP ${r.status}`);
}
// alert-ack: a phone without a session or a known push token cannot write an acknowledgement.
const ack = await req(`${FN}/alert-ack`, { method: 'POST', headers: json, body: JSON.stringify({ alertId: someId, status: 'acknowledged_safe' }) });
check('alert-ack without a session or push token is refused', ack.status === 401 || ack.status === 403, `HTTP ${ack.status}`);
const ackTok = await req(`${FN}/alert-ack`, { method: 'POST', headers: json, body: JSON.stringify({ alertId: someId, status: 'acknowledged_safe', pushToken: 'ExponentPushToken[unknown-device]' }) });
check('alert-ack with an unknown push token writes nothing', ackTok.status === 401 || ackTok.status === 403 || ackTok.status === 404, `HTTP ${ackTok.status}`);

// RLS: anon cannot read or write the simulation tables.
const anonH = { apikey: PUBLISHABLE_KEY, Authorization: `Bearer ${PUBLISHABLE_KEY}` };
for (const t of ['ai_analyses', 'alert_recommendations', 'alert_deliveries', 'audit_log', 'active_alerts', 'test_accounts']) {
  const r = await req(`${SUPABASE_URL}/rest/v1/${t}?select=id&limit=1`, { headers: anonH });
  check(`anon cannot read ${t}`, r.status === 401 || r.status === 403 || r.text === '[]', `HTTP ${r.status}`);
}
for (const [fn, args] of [['get_recommendations', {}], ['recommendation_criteria', { p_event: someId }], ['dismiss_recommendation', { p_id: someId, p_reason: 'x' }],
  ['danger_alert_fanout', { p_alert_id: someId, p_payload: {}, p_push: true, p_test_only: false }], ['audit', { p_action: 'x', p_target_type: 'x', p_target: someId }],
  ['active_danger_alerts_for', { p_user: someId }], ['record_alert_ack', { p_alert: someId, p_user: someId, p_device: null, p_status: 'delivered', p_via: 'https' }],
  ['count_danger_targets', { p_zones: ['buea'], p_exercise: true }]] as const) {
  const r = await req(`${SUPABASE_URL}/rest/v1/rpc/${fn}`, { method: 'POST', headers: { ...anonH, ...json }, body: JSON.stringify(args) });
  check(`anon cannot call ${fn}`, r.status >= 400, `HTTP ${r.status}`);
}
for (const t of ['simulation_runs', 'device_commands']) {
  const r = await req(`${SUPABASE_URL}/rest/v1/${t}?select=id&limit=1`, { headers: anonH });
  check(`anon cannot read ${t}`, r.status === 401 || r.status === 403 || r.text === '[]', `HTTP ${r.status}`);
}
const ins = await req(`${SUPABASE_URL}/rest/v1/device_commands`, { method: 'POST', headers: { ...anonH, ...json }, body: JSON.stringify({ device_code: 'FKO-SC01', command: 'shake', params: {} }) });
check('anon cannot create a device command', ins.status === 401 || ins.status === 403, `HTTP ${ins.status}`);

// Staff session: reads allowed (RLS is_staff).
const staff = { apikey: PUBLISHABLE_KEY, Authorization: `Bearer ${await adminToken()}` };
const runs = await req(`${SUPABASE_URL}/rest/v1/simulation_runs?select=id&limit=1`, { headers: staff });
check('admin can read simulation_runs', runs.status === 200, `HTTP ${runs.status}`);
const del = await req(`${SUPABASE_URL}/rest/v1/device_commands?id=eq.00000000-0000-0000-0000-000000000000`, { method: 'DELETE', headers: staff });
check('nobody can delete device commands through the API (no DELETE grant)', del.status === 401 || del.status === 403, `HTTP ${del.status}`);

// Devices: their own key only.
const dc = await req(`${FN}/device-commands?device_code=FKO-SC01`, { headers: { 'x-device-key': 'not-a-key' } });
check('device-commands with a wrong key is refused', dc.status === 401, `HTTP ${dc.status}`);
if (existsSync(KEYS_FILE)) {
  const keys = deviceKeys();
  const other = await req(`${FN}/device-commands?device_code=FKO-SC01`, { headers: { 'x-device-key': keys['FKO-ST01'] } });
  check("another device's key cannot read FKO-SC01's commands", other.status === 401, `HTTP ${other.status}`);
  const own = await req(`${FN}/device-commands?device_code=FKO-SC01`, { headers: { 'x-device-key': keys['FKO-SC01'] } });
  check('FKO-SC01 can poll its own commands', own.status === 200, `HTTP ${own.status} ${own.text.slice(0, 80)}`);
} else console.log('SKIP  device key checks (no scripts/.device_keys.json)');

const failed = results.filter((r) => !r).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
