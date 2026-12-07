// Request schemas (zod), aligned with PRD §14 (camelCase). Unknown fields are kept in `raw`, not rejected,
// so archived files can be replayed as they are.
import { z } from 'npm:zod@4.6.7';

const ISO_TZ = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/;
export const Timestamp = z.string().regex(ISO_TZ, 'ISO 8601 with a time zone (Z or ±hh:mm)');

/** UTC milliseconds and the offset (minutes) the timestamp was sent with (COR-04). */
export function parseTimestamp(s: string): { ms: number; offsetMinutes: number } {
  const ms = Date.parse(s);
  if (Number.isNaN(ms)) throw new Error('bad timestamp');
  const m = s.match(/([+-])(\d{2}):?(\d{2})$/);
  const offsetMinutes = m ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : 0;
  return { ms, offsetMinutes };
}

export const GeoPoint = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  elevationM: z.number().optional(),
  accuracyM: z.number().min(0).optional(),
  accuracy: z.number().min(0).optional(),
});

export const SeismicReading = z.object({
  schemaVersion: z.string().optional(),
  readingId: z.string().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/),
  regionId: z.string().optional(),
  stationId: z.string().min(1).max(64),
  location: GeoPoint.optional(),
  recordedAt: Timestamp.optional(),
  clockSource: z.enum(['gnss', 'ntp', 'unsynced']).optional(),
  pArrival: Timestamp,
  sArrival: Timestamp.nullable().optional(),
  amplitude: z.object({ value: z.number().min(0), unit: z.enum(['counts', 'nm', 'um_s', 'cm_s', 'cm_s2']) }),
  pgvCmS: z.number().min(0).nullable().optional(),
  pgaCmS2: z.number().min(0).nullable().optional(),
  dominantFrequencyHz: z.number().positive().nullable().optional(),
  mode: z.enum(['parametric', 'waveform']).optional(),
  source: z.enum(['station', 'simulator', 'replay', 'csv_upload']).optional(),
  buffered: z.boolean().optional(),
}).passthrough();

export const SeismoscopeReading = z.object({
  schemaVersion: z.string().optional(),
  readingId: z.string().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/).optional(),
  regionId: z.string().optional(),
  deviceId: z.string().min(1).max(64),
  deviceType: z.enum(['mechanical', 'low_cost_digital']).optional(),
  location: GeoPoint.optional(),
  recordedAt: Timestamp,
  timeUncertaintyS: z.number().min(0).max(3600).optional(),
  peakDisplacementMm: z.number().min(0),
  direction: z.union([
    z.string().max(16),
    z.object({ majorAxisAzimuthDeg: z.number().min(0).lt(180), northSouthMm: z.number().optional(), eastWestMm: z.number().optional(), verticalMm: z.number().optional(), label: z.string().max(8).optional() }),
  ]).optional(),
  source: z.enum(['device', 'observer_form', 'simulator', 'replay', 'csv_upload']).optional(),
  buffered: z.boolean().optional(),
}).passthrough();

export const Heartbeat = z.object({
  deviceId: z.string().min(1).max(64),
  sentAt: Timestamp.optional(),
  battery: z.number().min(0).max(100).nullable().optional(),
  signal: z.number().nullable().optional(),
  powerSource: z.enum(['mains', 'solar', 'battery', 'unknown']).optional(),
  bufferedCount: z.number().int().min(0).optional(),
  clockSource: z.enum(['gnss', 'ntp', 'unsynced']).optional(),
  noiseLevel: z.number().min(0).nullable().optional(),
}).passthrough();

const Sign = z.enum(['gas_smoke', 'ash_dust', 'rockfall', 'lava']);

/** Report from the app or the web form: the app's 5 questions (where, shaking, tell us more, evidence, when). */
export const AppReport = z.object({
  schemaVersion: z.string().optional(),
  reportId: z.string().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/),
  phone: z.string().min(6).max(20).optional(),
  channel: z.enum(['app', 'web']).optional(),
  zoneId: z.string().max(32).nullable().optional(),
  gps: GeoPoint.nullable().optional(),
  feltAt: Timestamp,
  createdAt: Timestamp.optional(),
  sentAt: Timestamp.optional(),
  clientQueued: z.boolean().optional(),
  shaking: z.enum(['none', 'light', 'moderate', 'strong', 'severe']),
  sounds: z.array(z.enum(['rumble', 'boom'])).max(2).default([]),
  visibleSigns: z.array(Sign).max(4).default([]),
  description: z.string().max(500).optional(),
  durationS: z.number().min(0).max(3600).optional(),
  language: z.enum(['en', 'fr']).optional(),
  media: z.array(z.object({
    mediaId: z.string().max(64).optional(),
    type: z.enum(['image', 'video']),
    fileName: z.string().max(120).optional(),
    contentType: z.string().max(60).optional(),
    sizeBytes: z.number().int().min(0).optional(),
    durationMs: z.number().int().min(0).optional(),
  }).passthrough()).max(4).default([]),
  simulated: z.boolean().optional(),
}).passthrough();

/** Formats zod issues as field-level errors (PRD ING-SEIS criterion 2). */
export function fieldErrors(e: z.ZodError): { field: string; message: string }[] {
  return e.issues.map((i) => ({ field: i.path.join('.') || '(root)', message: i.message }));
}

export { z };
