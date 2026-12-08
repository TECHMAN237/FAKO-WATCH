// POST /sensor-heartbeat — battery, signal, power, buffered count, clock and noise level (PRD RES-04, §14.6).
// A sensor coming back online triggers a re-correlation so the "provisional" flag of nearby events is updated.
// Extra fields (firmware, queueSize, uptimeS, lastCommandId…) are kept in sensor_heartbeats.raw.
import { serve, json, readJson, HttpError } from '../_shared/http.ts';
import { authenticateDevice, db, rpc } from '../_shared/db.ts';
import { fieldErrors, Heartbeat, z } from '../_shared/schemas.ts';

serve(async (req) => {
  if (req.method !== 'POST') throw new HttpError(405, 'method_not_allowed');
  const body = await readJson(req) as unknown;
  const items = Array.isArray(body) ? body : [body];
  const parsed = z.array(Heartbeat).max(50).safeParse(items);
  if (!parsed.success) throw new HttpError(400, 'validation_failed', fieldErrors(parsed.error));
  let recovered = false;
  const now = new Date().toISOString();
  for (const hb of parsed.data) {
    const se = await authenticateDevice(req, hb.deviceId);
    const { data: before } = await db().from('sensors').select('status').eq('id', se.id).single();
    if (before?.status !== 'online') recovered = true;
    await db().from('sensor_heartbeats').insert({
      sensor_id: se.id, battery: hb.battery ?? null, signal: hb.signal ?? null, power_source: hb.powerSource ?? null,
      buffered_count: hb.bufferedCount ?? null, clock_source: hb.clockSource ?? null, noise_level: hb.noiseLevel ?? null, raw: hb,
    });
    await db().from('sensors').update({
      last_seen: now, status: 'online', battery: hb.battery ?? null, signal: hb.signal ?? null, power_source: hb.powerSource ?? null,
      buffered_count: hb.bufferedCount ?? null, clock_source: hb.clockSource ?? null,
      ...(hb.noiseLevel !== undefined ? { noise_level: hb.noiseLevel } : {}),
      // Firmware name sent by the device (e.g. "wokwi" for the simulated ESP32): the dashboard shows it next to the status.
      ...(typeof (hb as Record<string, unknown>).firmware === 'string' ? { firmware: String((hb as Record<string, unknown>).firmware).slice(0, 32) } : {}),
    }).eq('id', se.id);
  }
  if (recovered) await rpc('request_fusion', { p_from: new Date(Date.now() - 3600_000).toISOString(), p_to: new Date(Date.now() + 300_000).toISOString(), p_reason: 'heartbeat' });
  return json({ ok: true, received: parsed.data.length, receivedAt: now });
});
