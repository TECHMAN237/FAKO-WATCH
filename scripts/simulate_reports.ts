// Simulated eyewitness reports through the real channels: app (submit-report), SMS (sms-webhook) and USSD
// (ussd-webhook). All carry simulated=true → provenance "simulator". Phone numbers use the unassigned +999
// country code, so no real person is ever contacted.
// Usage: bun scripts/simulate_reports.ts [--lat 4.19 --lon 9.20 --depth 6 --pgv 6 --minutes-ago 1]
import { FKO_SENSORS, ZONES } from '../supabase/functions/_shared/network.ts';
import { attenuate, mmiFromPgv, mmiToShakingIndex, SHAKING_BY_INDEX, Shaking } from '../supabase/functions/_shared/intensity.ts';
import { hypocentralKm } from '../supabase/functions/_shared/geo.ts';
import { SynthEvent, synthPicks } from '../supabase/functions/_shared/synthetic.ts';
import { arg, call, ENV, iso, log } from './lib.ts';

export interface Planned {
  label: string; channel: 'app' | 'sms' | 'ussd'; phone: string; zoneId: string; shaking: Shaking; offsetS: number;
  sounds?: string[]; signs?: string[]; description?: string; gps?: { latitude: number; longitude: number };
  expect: 'linked' | 'review' | 'duplicate' | 'rejected';
}

/** Expected eyewitness answer per zone, from the nearest station (same attenuation as fusion.ts). */
export function expectedIndex(ev: SynthEvent, zoneId: string): number {
  const stations = FKO_SENSORS.filter((s) => s.type === 'station').map((s) => {
    const r = hypocentralKm(ev.lat, ev.lon, ev.depthKm, s.lat, s.lon, s.elevationM);
    return { r, mmi: mmiFromPgv(synthPicks(ev, s).pgvCmS) };
  }).sort((a, b) => a.r - b.r);
  const z = ZONES.find((x) => x.id === zoneId)!;
  const mmi = attenuate(stations[0].mmi, stations[0].r, hypocentralKm(ev.lat, ev.lon, ev.depthKm, z.lat, z.lon, z.elevationM), z.siteCorrection);
  return Math.max(1, mmiToShakingIndex(mmi));
}

const phone = (n: number) => `+99950${String(n).padStart(6, '0')}`;

/** 23 reports: 21 genuine in 5 zones (3 channels), 1 duplicate, 1 far above the expected level, 1 out of region. */
export function demoPlan(ev: SynthEvent): Planned[] {
  const e = (z: string) => SHAKING_BY_INDEX[expectedIndex(ev, z)];
  const eMinus = (z: string) => SHAKING_BY_INDEX[Math.max(1, expectedIndex(ev, z) - 1)];
  const p: Planned[] = [];
  let n = 1;
  for (let i = 0; i < 6; i++) p.push({ label: `buea-${i + 1}`, channel: 'app', phone: phone(n++), zoneId: 'buea', shaking: i < 4 ? e('buea') : eMinus('buea'), offsetS: 15 + i * 7, sounds: i === 0 ? ['rumble'] : [], expect: 'linked' });
  for (let i = 0; i < 5; i++) p.push({
    label: `bokwango-${i + 1}`, channel: 'app', phone: phone(n++), zoneId: 'bokwango', shaking: e('bokwango'), offsetS: 12 + i * 6,
    ...(i === 1 ? { signs: ['gas_smoke'], description: 'Strong shaking for about 10 seconds, then a smell of gas near the forest above the village.', expect: 'review' as const } : { expect: 'linked' as const }),
  });
  for (let i = 0; i < 3; i++) p.push({ label: `molyko-app-${i + 1}`, channel: 'app', phone: phone(n++), zoneId: 'molyko', shaking: e('molyko'), offsetS: 25 + i * 9, expect: 'linked' });
  for (let i = 0; i < 2; i++) p.push({ label: `molyko-sms-${i + 1}`, channel: 'sms', phone: phone(n++), zoneId: 'molyko', shaking: e('molyko'), offsetS: 0, sounds: ['rumble'], expect: 'linked' });
  for (let i = 0; i < 2; i++) p.push({ label: `muea-${i + 1}`, channel: 'app', phone: phone(n++), zoneId: 'muea', shaking: e('muea'), offsetS: 30 + i * 10, expect: 'linked' });
  p.push({ label: 'muea-ussd', channel: 'ussd', phone: phone(n++), zoneId: 'muea', shaking: e('muea'), offsetS: 0, expect: 'linked' });
  for (let i = 0; i < 2; i++) p.push({ label: `mutengene-${i + 1}`, channel: 'app', phone: phone(n++), zoneId: 'mutengene', shaking: e('mutengene'), offsetS: 40 + i * 10, expect: 'linked' });
  // Fakes
  p.push({ label: 'duplicate-buea-1-by-sms', channel: 'sms', phone: phone(1), zoneId: 'buea', shaking: e('buea'), offsetS: 0, expect: 'duplicate' });
  p.push({ label: 'limbe-far-above-expected', channel: 'app', phone: phone(n++), zoneId: 'limbe', shaking: 'severe', offsetS: 35, description: 'Everything is falling, the whole house is shaking!!', expect: 'review' });
  p.push({ label: 'out-of-region-douala', channel: 'app', phone: phone(n++), zoneId: 'other', shaking: 'strong', offsetS: 50, gps: { latitude: 4.05, longitude: 9.70 }, expect: 'rejected' });
  return p;
}

const LEVEL_DIGIT: Record<Shaking, number> = { none: 0, light: 1, moderate: 2, strong: 3, severe: 4 };

export async function sendPlanned(p: Planned, ev: SynthEvent, runId: string): Promise<{ label: string; http: number; reportId: string | null; status: string | null }> {
  if (p.channel === 'app') {
    const r = await call('submit-report', {
      schemaVersion: '1.0', reportId: `${runId}-${p.label}`, phone: p.phone, channel: 'app', zoneId: p.zoneId, gps: p.gps ?? null,
      feltAt: iso(ev.originMs + p.offsetS * 1000), createdAt: iso(ev.originMs + p.offsetS * 1000 + 20_000), sentAt: iso(Date.now()),
      shaking: p.shaking, sounds: p.sounds ?? [], visibleSigns: p.signs ?? [], description: p.description, language: 'en', media: [], simulated: true,
    });
    return { label: p.label, http: r.status, reportId: r.body?.serverId ?? null, status: r.body?.status ?? r.body?.error?.code ?? null };
  }
  const secret = ENV.SMS_WEBHOOK_SECRET;
  if (!secret) throw new Error('SMS_WEBHOOK_SECRET missing in .env.local');
  const zoneName = ZONES.find((z) => z.id === p.zoneId)!.name.toUpperCase();
  if (p.channel === 'sms') {
    const text = ['FAKO', LEVEL_DIGIT[p.shaking], zoneName, ...(p.sounds ?? []).map((s) => s.toUpperCase())].join(' ');
    const r = await call('sms-webhook', { from: p.phone, text, simulated: true }, {}, `?key=${encodeURIComponent(secret)}`);
    return { label: p.label, http: r.status, reportId: r.body?.stored?.reportId ?? null, status: r.body?.stored?.status ?? r.body?.error?.code ?? null };
  }
  // USSD: walk the menu like a phone would (zone → level → sound → signs → send).
  const z = ZONES.find((x) => x.id === p.zoneId)!;
  const path = ['1', String(z.ussdIndex), String(LEVEL_DIGIT[p.shaking]), '2', '1', '1'];
  const sessionId = `${runId}-${p.label}`;
  let last = { status: 0, text: '' };
  for (let i = 0; i <= path.length; i++) {
    last = await call('ussd-webhook', { sessionId, serviceCode: '*384*3256#', phoneNumber: p.phone, text: path.slice(0, i).join('*'), simulated: true }, {}, `?key=${encodeURIComponent(secret)}`);
  }
  return { label: p.label, http: last.status, reportId: null, status: last.text.slice(0, 40) };
}

if (import.meta.main) {
  const ev: SynthEvent = { lat: Number(arg('lat', '4.19')), lon: Number(arg('lon', '9.20')), depthKm: Number(arg('depth', '6')), originMs: Date.now() - Number(arg('minutes-ago', '1')) * 60_000, pgvAt10Km: Number(arg('pgv', '6')) };
  const runId = 'rep' + Date.now().toString(36);
  for (const p of demoPlan(ev)) log(JSON.stringify(await sendPlanned(p, ev, runId)));
}
