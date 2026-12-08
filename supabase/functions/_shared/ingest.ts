// One path for every eyewitness report (app, web, SMS, USSD): identity → tags → validate_report → insert.
import { db, rpc } from './db.ts';
import { HttpError } from './http.ts';
import { DEFAULT_RULES, validateReport, ValidationRules, ZoneRef } from './reports.ts';
import { extractTags } from './ai.ts';
import { Shaking } from './intensity.ts';

export interface IngestInput {
  channel: 'app' | 'web' | 'sms' | 'ussd';
  e164: string;
  verification: 'mock' | 'network' | 'otp';
  provenance: 'device' | 'simulator';
  clientReportId: string | null;
  zoneId: string | null;
  lat: number | null; lon: number | null;
  feltAtMs: number; offsetMinutes: number | null; sentAtMs: number | null; clientQueued: boolean;
  shaking: Shaking; sounds: string[]; signs: string[];
  freeText: string | null; rawText: string | null; durationS: number | null;
  language: 'en' | 'fr' | null;
  evidencePaths?: string[];
  /** Signed-in app user (mobile backend). Null for SMS, USSD and the demo/web form. */
  userId?: string | null;
  /** Simulation run (simulation-start only): tagged at insert, so a stopped run's late report is dropped by the database. */
  runId?: string | null;
}

export interface IngestResult {
  id: string; status: string; flags: string[]; checks: { ok: boolean; text: string }[];
  receivedAt: string; repeated: boolean; reporterId: string; reporterLanguage: string; zoneId: string | null; zoneName: string | null;
}

let zoneCache: (ZoneRef & { ussdIndex: number | null; aliases: string[] })[] | null = null;
export async function loadZones() {
  if (zoneCache) return zoneCache;
  const { data, error } = await db().from('zones').select('id, name, lat, lon, radius_km, ussd_index, aliases').order('ussd_index');
  if (error) throw new Error(error.message);
  zoneCache = (data ?? []).map((z) => ({ id: z.id, name: z.name, lat: z.lat, lon: z.lon, radiusKm: z.radius_km, ussdIndex: z.ussd_index, aliases: z.aliases ?? [] }));
  return zoneCache;
}

async function rules(): Promise<ValidationRules> {
  const [{ data: rule }, { data: region }] = await Promise.all([
    db().from('alert_rules').select('duplicate_window_s').eq('active', true).order('updated_at', { ascending: false }).limit(1).maybeSingle(),
    db().from('regions').select('center_lat, center_lon, radius_km, validation').eq('id', 'fako').maybeSingle(),
  ]);
  return {
    ...DEFAULT_RULES,
    ...((region?.validation as Partial<ValidationRules>) ?? {}),
    duplicateWindowS: rule?.duplicate_window_s ?? DEFAULT_RULES.duplicateWindowS,
    regionCenter: region ? { lat: region.center_lat, lon: region.center_lon } : DEFAULT_RULES.regionCenter,
    regionRadiusKm: region?.radius_km ?? DEFAULT_RULES.regionRadiusKm,
  };
}

const COLUMNS = 'id, status, flags, checks, received_at, reporter_id, neighbourhood, user_id';

export async function ingestReport(inp: IngestInput): Promise<IngestResult> {
  const zones = await loadZones();
  const zoneName = (id: string | null) => zones.find((z) => z.id === id)?.name ?? null;

  // Idempotent: a queued report sent twice is stored once.
  if (inp.clientReportId) {
    const { data } = await db().from('reports').select(COLUMNS).eq('client_report_id', inp.clientReportId).maybeSingle();
    if (data) {
      // A client id belongs to the app user who first sent it: never return someone else's report.
      if ((data.user_id ?? null) !== (inp.userId ?? null)) {
        throw new HttpError(409, 'client_id_conflict', undefined, 'This report id is already used. Generate a new one.');
      }
      const { data: rep } = await db().from('reporters').select('language').eq('id', data.reporter_id).maybeSingle();
      return { id: data.id, status: data.status, flags: data.flags, checks: data.checks, receivedAt: data.received_at, repeated: true,
        reporterId: data.reporter_id, reporterLanguage: rep?.language ?? 'en', zoneId: data.neighbourhood, zoneName: zoneName(data.neighbourhood) };
    }
  }

  const reporter = await rpc<{ id: string; verified: boolean; trust_score: number; trusted_observer: boolean; language: string; zone_id: string | null }>(
    'reporter_for_phone', { p_e164: inp.e164, p_verification: inp.verification, p_provenance: inp.provenance, p_language: inp.language });

  // Free text → duration, sound and signs (Gemini with a regex fallback). Signs found in the text are added.
  let tagsSource = 'form';
  let durationS = inp.durationS;
  const sounds = new Set(inp.sounds);
  const signs = new Set(inp.signs);
  if (inp.freeText && inp.freeText.trim().length > 3 && (inp.channel === 'app' || inp.channel === 'web')) {
    const t = await extractTags(inp.freeText);
    tagsSource = t.source;
    if (durationS === null && t.tags.durationS !== null) durationS = t.tags.durationS;
    if (t.tags.sound && t.tags.sound !== 'none') sounds.add(t.tags.sound);
    t.tags.visibleSigns.forEach((s) => signs.add(s));
  }

  const now = Date.now();
  const since = new Date(now - 72 * 3600_000).toISOString();
  const { data: recentRows, error: recentErr } = await db().from('reports').select('felt_at, received_at, channel, status')
    .eq('reporter_id', reporter.id).gte('received_at', since);
  if (recentErr) throw new Error(recentErr.message);
  const recent = recentRows ?? [];
  const activity = {
    previousFeltAt: recent.filter((r) => r.status !== 'duplicate' && r.status !== 'rejected').map((r) => Date.parse(r.felt_at)),
    reportsLast24h: recent.filter((r) => Date.parse(r.received_at) > now - 24 * 3600_000).length,
    smsUssdLastHour: recent.filter((r) => (r.channel === 'sms' || r.channel === 'ussd') && Date.parse(r.received_at) > now - 3600_000).length,
  };

  const v = validateReport(
    { channel: inp.channel, zoneId: inp.zoneId ?? reporter.zone_id, lat: inp.lat, lon: inp.lon, feltAt: inp.feltAtMs, sentAt: inp.sentAtMs,
      receivedAt: now, shaking: inp.shaking, visibleSigns: [...signs] },
    { verified: reporter.verified, trust: reporter.trust_score, trustedObserver: reporter.trusted_observer },
    activity, zones, await rules(),
  );
  if (tagsSource !== 'form') v.checks.push({ ok: true, text: `Details read from the description (${tagsSource}).` });

  const soundList = [...sounds];
  const { data: row, error } = await db().from('reports').insert({
    client_report_id: inp.clientReportId, reporter_id: reporter.id, channel: inp.channel,
    felt_at: new Date(v.feltAt).toISOString(), sent_at: inp.sentAtMs ? new Date(inp.sentAtMs).toISOString() : null,
    original_offset_minutes: inp.offsetMinutes, client_queued: inp.clientQueued,
    neighbourhood: v.zoneId, lat: v.lat, lon: v.lon, location_source: v.locationSource,
    shaking_level: inp.shaking, mmi_estimate: v.mmi, free_text: inp.freeText, raw_text: inp.rawText, duration_s: durationS,
    sound: soundList.includes('boom') ? 'boom' : soundList[0] ?? null, sounds: soundList, visible_signs: [...signs],
    evidence_paths: inp.evidencePaths ?? [], tags_source: tagsSource,
    status: v.status, flags: v.flags, base_weight: v.weight, weight: v.weight, validation_checks: v.checks, checks: v.checks,
    provenance: inp.provenance, user_id: inp.userId ?? null, run_id: inp.runId ?? null,
  }).select(COLUMNS).single();
  if (error) {
    // A concurrent retry of the same queued report: return the stored one.
    if (error.code === '23505' && inp.clientReportId) return ingestReport({ ...inp });
    throw new Error(error.message);
  }
  return { id: row.id, status: row.status, flags: row.flags, checks: row.checks, receivedAt: row.received_at, repeated: false,
    reporterId: reporter.id, reporterLanguage: reporter.language, zoneId: v.zoneId, zoneName: zoneName(v.zoneId) };
}
