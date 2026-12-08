// Seismoscope records: one code path for ingest-seismoscope (HTTP, device key, single or offline batch) and
// simulation-start (virtual fallback reading). Idempotent thanks to unique (sensor_id, measured_at).
//
// Provenance: a synthetic FKO device is never stored as real. Readings from the Wokwi firmware (raw.firmware =
// "wokwi") get provenance "wokwi"; a reading that answers a device command inherits the command's run_id.
import { HttpError } from './http.ts';
import { db, rpc, SensorRow } from './db.ts';
import { fieldErrors, parseTimestamp, SeismoscopeReading, z } from './schemas.ts';
import { IngestOptions } from './stations.ts';

export interface ScopeIngestResult { accepted: number; duplicates: number; ids: string[]; receivedAt: string }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function ingestSeismoscopeReadings(items: unknown[], sensorFor: (code: string) => Promise<SensorRow>, opts: IngestOptions = {}): Promise<ScopeIngestResult> {
  if (items.length === 0) throw new HttpError(400, 'validation_failed', [{ field: '(root)', message: 'no readings' }]);
  if (items.length > 500) throw new HttpError(413, 'batch_too_large');
  const parsed = z.array(SeismoscopeReading).safeParse(items);
  if (!parsed.success) throw new HttpError(400, 'validation_failed', fieldErrors(parsed.error));

  const sensors = new Map<string, SensorRow>();
  for (const code of new Set(parsed.data.map((r) => r.deviceId))) sensors.set(code, await sensorFor(code));

  // Readings produced by a device command belong to the command's simulation run (looked up, never trusted from the body).
  const commandIds = [...new Set(parsed.data.map((r) => (r as Record<string, unknown>).commandId).filter((x): x is string => typeof x === 'string' && UUID.test(x)))];
  const commands = new Map<string, { run_id: string | null; device_code: string }>();
  if (commandIds.length && !opts.runId) {
    const { data } = await db().from('device_commands').select('id, run_id, device_code').in('id', commandIds);
    for (const c of data ?? []) commands.set(c.id, { run_id: c.run_id, device_code: c.device_code });
  }

  const rows = parsed.data.map((r) => {
    const se = sensors.get(r.deviceId)!;
    const extra = r as Record<string, unknown>;
    const t = parseTimestamp(r.recordedAt);
    const dir = typeof r.direction === 'string' ? { label: r.direction, az: null } : r.direction ? { label: r.direction.label ?? null, az: r.direction.majorAxisAzimuthDeg } : { label: null, az: null };
    const cmd = typeof extra.commandId === 'string' ? commands.get(extra.commandId) : undefined;
    const runId = opts.runId ?? (cmd && cmd.device_code === se.code ? cmd.run_id : null);
    const provenance = opts.provenance
      ?? (se.provenance === 'simulator' ? (extra.firmware === 'wokwi' ? 'wokwi' : 'simulator') : (r.source ?? 'device'));
    return {
      reading_id: r.readingId ?? null, sensor_id: se.id, region_id: se.region_id, measured_at: new Date(t.ms).toISOString(),
      time_uncertainty_s: r.timeUncertaintyS ?? (r.deviceType === 'mechanical' ? 300 : 1),
      peak_displacement_mm: r.peakDisplacementMm, direction: dir.label, azimuth_deg: dir.az,
      provenance, buffered: r.buffered ?? false, raw: r, run_id: runId,
    };
  });
  const { data, error } = await db().from('seismoscope_readings').upsert(rows, { onConflict: 'sensor_id,measured_at', ignoreDuplicates: true })
    .select('id, measured_at, run_id, provenance, peak_displacement_mm, direction, buffered, sensor_id');
  if (error) throw new Error(error.message);
  const now = new Date().toISOString();
  // A virtual stand-in reading says nothing about the device: it must not make it look online.
  if (opts.provenance !== 'virtual') await db().from('sensors').update({ last_seen: now, status: 'online' }).in('id', [...sensors.values()].map((s) => s.id));

  // Live timeline of the run (dashboard): the seismoscope reading arrived.
  for (const d of data ?? []) {
    if (!d.run_id) continue;
    const code = [...sensors.values()].find((s) => s.id === d.sensor_id)?.code ?? '';
    const what = d.provenance === 'wokwi' ? 'Wokwi' : d.provenance === 'virtual' ? 'virtual stand-in' : d.provenance;
    await rpc('sim_step', {
      p_run: d.run_id, p_key: 'seismoscope_reading', p_state: d.provenance === 'virtual' ? 'warn' : 'ok',
      p_label: `Seismoscope ${code} reading received (${what}): ${Number(d.peak_displacement_mm).toFixed(2)} mm ${d.direction ?? ''}`.trim(),
      p_detail: { readingId: d.id, provenance: d.provenance, measuredAt: d.measured_at, peakMm: d.peak_displacement_mm, direction: d.direction, buffered: d.buffered },
    }).catch(() => undefined);
  }
  const accepted = data?.length ?? 0;
  return { accepted, duplicates: rows.length - accepted, ids: (data ?? []).map((d) => d.id), receivedAt: now };
}
