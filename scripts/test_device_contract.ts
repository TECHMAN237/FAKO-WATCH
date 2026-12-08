// Contract test for the seismoscope command loop, without Wokwi: this script plays the device side of
// device-commands (poll → wait for fire_at → send the reading with commandId → ack) while a real simulation run
// executes, then checks the run used the device reading (no virtual fallback) and resets the run.
// Readings are tagged firmware "contract-test", so they are stored with provenance "simulator", never "wokwi".
// Usage: bun scripts/test_device_contract.ts   (FAKO_ADMIN_* env + device keys file)
import { adminToken, deviceKeys, FN, PUBLISHABLE_KEY, sleep, SUPABASE_URL } from './lib.ts';

const DEVICE = 'FKO-SC01';
const key = deviceKeys()[DEVICE];
const H = { 'Content-Type': 'application/json', 'x-device-key': key };
const staff = async () => ({ 'Content-Type': 'application/json', Authorization: `Bearer ${await adminToken()}` });
const results: boolean[] = [];
const check = (name: string, ok: boolean, detail = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`); };

const start = await fetch(`${FN}/simulation-start`, { method: 'POST', headers: await staff(), body: JSON.stringify({ scenario: 'synthetic', preset: 'east_flank', level: 3, includeWokwi: true, allowVirtual: true, includeReports: false }) });
const run = await start.json();
check('simulation-start accepted', start.status === 202, `${start.status} ${run.code ?? run.error?.message}`);
if (start.status !== 202) process.exit(1);

// Device side: poll until the command arrives.
let cmd: any = null;
for (let i = 0; i < 20 && !cmd; i++) {
  const r = await fetch(`${FN}/device-commands?device_code=${DEVICE}`, { headers: H });
  const b = await r.json();
  cmd = (b.commands ?? []).find((c: any) => c.runId === run.runId) ?? null;
  if (!cmd) await sleep(1000);
}
check('device received the shake command', !!cmd, cmd ? `fire_at ${cmd.params.fire_at}, ${cmd.params.amplitude_g} g` : 'none within 20 s');
if (!cmd) process.exit(1);
const again = await (await fetch(`${FN}/device-commands?device_code=${DEVICE}`, { headers: H })).json();
check('a picked-up command is not returned twice', !(again.commands ?? []).some((c: any) => c.id === cmd.id));

await sleep(Math.max(0, Date.parse(cmd.params.fire_at) - Date.now()));
const g = cmd.params.amplitude_g, mm = Math.round((g * 9.80665) / (2 * Math.PI * cmd.params.freq_hz) ** 2 * 1000 * 1000) / 1000;
const reading = await fetch(`${FN}/ingest-seismoscope`, { method: 'POST', headers: H, body: JSON.stringify([{
  schemaVersion: '1.0', readingId: `ct-${Date.now()}`, regionId: 'fako', deviceId: DEVICE, deviceType: 'low_cost_digital',
  recordedAt: new Date().toISOString(), timeUncertaintyS: 0.5, peakDisplacementMm: mm,
  direction: { majorAxisAzimuthDeg: cmd.params.azimuth_deg % 180, label: 'SE' }, source: 'device', buffered: false,
  firmware: 'contract-test', peakAccelerationG: g, trigger: 'command', commandId: cmd.id, runId: cmd.runId,
}]) });
check('reading accepted', reading.status === 201, `HTTP ${reading.status}`);
const ack = await fetch(`${FN}/device-commands/ack`, { method: 'POST', headers: H, body: JSON.stringify({ deviceId: DEVICE, commandId: cmd.id, status: 'done', result: { peakG: g, peakDisplacementMm: mm, delivered: 'sent' } }) });
check('ack accepted', ack.status === 200, `HTTP ${ack.status}`);

// Follow the run to the end.
let row: any = null;
for (let i = 0; i < 90; i++) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/simulation_runs?id=eq.${run.runId}&select=*`, { headers: { apikey: PUBLISHABLE_KEY, ...(await staff()) } });
  row = (await r.json())[0];
  if (row && ['done', 'failed'].includes(row.status)) break;
  await sleep(2000);
}
const keys = (row?.steps ?? []).map((s: any) => s.key);
check('run finished', row?.status === 'done', row?.status);
check('backend logged the device pickup (wokwi_ack)', keys.includes('wokwi_ack'));
check('backend logged the ack (wokwi_done)', keys.includes('wokwi_done'));
check('the device reading joined the run', keys.includes('seismoscope_reading') && row?.summary?.seismoscopeSource === 'simulator', `source ${row?.summary?.seismoscopeSource}`);
check('no virtual fallback was needed', !keys.includes('virtual_fallback'));
check('event confirmed', row?.summary?.status === 'confirmed', `${row?.summary?.eventCode} ${row?.summary?.status} L${row?.summary?.level} ${row?.summary?.confidence}%`);

const reset = await fetch(`${FN}/simulation-reset`, { method: 'POST', headers: await staff(), body: JSON.stringify({ runId: run.runId }) });
check('run reset', reset.status === 200, JSON.stringify((await reset.json()).deleted));
const failed = results.filter((r) => !r).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
