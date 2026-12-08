// Heartbeats for the synthetic FKO sensors (PRD RES-04). Data is simulated.
// Usage: bun scripts/simulate_heartbeats.ts [--loop] [--interval 50] [--except FKO-ST04,FKO-SC02]
import { FKO_SENSORS } from '../supabase/functions/_shared/network.ts';
import { arg, call, deviceKeys, flag, log, sleep } from './lib.ts';

export async function heartbeatAll(except: string[] = []): Promise<number> {
  const keys = deviceKeys();
  let ok = 0;
  for (const s of FKO_SENSORS) {
    if (except.includes(s.code)) continue;
    const r = await call('sensor-heartbeat', {
      deviceId: s.code, sentAt: new Date().toISOString(), battery: 70 + (s.code.charCodeAt(7) % 30), signal: -70,
      powerSource: s.type === 'station' ? 'solar' : 'battery', bufferedCount: 0, clockSource: s.type === 'station' ? 'gnss' : 'ntp',
    }, { Authorization: `Bearer ${keys[s.code]}` });
    if (r.status === 200) ok++; else log(`heartbeat ${s.code} → ${r.status} ${r.text.slice(0, 120)}`);
  }
  return ok;
}

if (import.meta.main) {
  const except = (arg('except') ?? '').split(',').filter(Boolean);
  const interval = Number(arg('interval', '50')) * 1000;
  do {
    log(`heartbeats sent: ${await heartbeatAll(except)}`);
    if (flag('loop')) await sleep(interval);
  } while (flag('loop'));
}
