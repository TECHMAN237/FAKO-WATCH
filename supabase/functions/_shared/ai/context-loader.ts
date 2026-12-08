// Loads the data of one event (or an overview) from the database and builds the <context> (Deno only).
import { db, rpc } from '../db.ts';
import { haversineKm } from '../geo.ts';
import { buildEventContext, buildReportContext, buildWeeklyContext, Json, ReportLite, RunLite, SensorLite } from './context-builder.ts';

export async function loadSensors(): Promise<SensorLite[]> {
  const { data } = await db().from('sensors').select('code, type, status, last_seen, provenance').order('code');
  return (data ?? []).map((s) => ({ code: s.code, type: s.type, status: s.status, lastSeen: s.last_seen, provenance: s.provenance }));
}

async function swarmStats() {
  const since = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
  const count = async (h: number) => (await db().from('events').select('id', { count: 'exact', head: true }).gte('origin_time', since(h))
    .in('status', ['confirmed', 'unverified']).not('lat', 'is', null)).count ?? 0;
  const [h1, h24, d7] = await Promise.all([count(1), count(24), count(168)]);
  const { data: rule } = await db().from('alert_rules').select('swarm_factor').eq('active', true).order('updated_at', { ascending: false }).limit(1).maybeSingle();
  return { eventsLastHour: h1, eventsLast24h: h24, hourlyMean7d: d7 / 168, dailyMean7d: d7 / 7, threshold: rule?.swarm_factor ?? 3 };
}

async function activeRule() {
  const { data } = await db().from('alert_rules').select('min_confidence, min_level, min_sources').eq('active', true).order('updated_at', { ascending: false }).limit(1).maybeSingle();
  return data ?? null;
}

export async function loadEventContext(eventId: string, opts: { targetZones?: string[] } = {}): Promise<Json | null> {
  const ev = await rpc<Json>('event_json', { p_id: eventId, p_full: true });
  if (!ev) return null;
  const [sensors, swarm, rule, evRow, reportsRes, linksRes, zonesRes] = await Promise.all([
    loadSensors(), swarmStats(), activeRule(),
    db().from('events').select('run_id, simulated').eq('id', eventId).maybeSingle(),
    db().from('reports').select('id, neighbourhood, shaking_level, sound, visible_signs, status, flags, channel, provenance, free_text, raw_text, reporter_id')
      .eq('event_id', eventId).order('felt_at').limit(200),
    db().from('event_links').select('source_id, distance_km, expected_mmi').eq('event_id', eventId).eq('source_type', 'report'),
    db().from('zones').select('id, name'),
  ]);
  ev.simulated = evRow.data?.simulated ?? false;
  let run: RunLite | null = null;
  if (evRow.data?.run_id) {
    const { data: r } = await db().from('simulation_runs').select('code, scenario').eq('id', evRow.data.run_id).maybeSingle();
    run = r ? { code: r.code, scenario: r.scenario } : { code: 'RUN', scenario: null };
  }
  const reports = reportsRes.data ?? [];
  const reporterIds = [...new Set(reports.map((r) => r.reporter_id))];
  const { data: reporters } = reporterIds.length
    ? await db().from('reporters').select('id, trusted_observer, created_at, reports_count').in('id', reporterIds)
    : { data: [] as { id: string; trusted_observer: boolean; created_at: string; reports_count: number }[] };
  const zoneName = new Map((zonesRes.data ?? []).map((z) => [z.id, z.name]));
  const link = new Map((linksRes.data ?? []).map((l) => [l.source_id, l]));
  const who = new Map((reporters ?? []).map((p) => [p.id, p]));
  const lite: ReportLite[] = reports.map((r) => {
    const p = who.get(r.reporter_id), l = link.get(r.id);
    return {
      id: r.id, zone: r.neighbourhood ? zoneName.get(r.neighbourhood) ?? r.neighbourhood : null, shaking: r.shaking_level,
      expectedMmi: l?.expected_mmi ?? null, distanceKm: l?.distance_km ?? null, sound: r.sound, visibleSigns: r.visible_signs ?? [],
      status: r.status, flags: r.flags ?? [], trustedObserver: !!p?.trusted_observer,
      newReporter: !!p && (Date.now() - Date.parse(p.created_at) < 24 * 3600_000 || (p.reports_count ?? 0) <= 1),
      channel: r.channel, provenance: r.provenance, freeText: r.free_text ?? (r.channel === 'sms' ? r.raw_text : null), linked: !!l,
    };
  });
  // Comparable events: last 30 days, nearest first.
  const { data: others } = await db().from('events').select('id, code, origin_time, level, confidence, lat, lon, linked_report_count, status')
    .gte('origin_time', new Date(Date.now() - 30 * 86400_000).toISOString()).neq('id', eventId).in('status', ['confirmed', 'unverified']).limit(50);
  const lat = ev.epicentre?.latitude, lon = ev.epicentre?.longitude;
  const similar = (others ?? []).filter((o) => o.lat !== null)
    .sort((a, b) => (lat === undefined ? 0 : haversineKm(lat, lon, a.lat, a.lon) - haversineKm(lat, lon, b.lat, b.lon)))
    .slice(0, 5).map((o) => ({ code: o.code, originTime: o.origin_time, level: o.level, confidence: o.confidence, epicentre: { latitude: o.lat, longitude: o.lon }, linkedReportCount: o.linked_report_count, status: o.status }));
  return buildEventContext({ now: Date.now(), event: ev, sensors, reports: lite, swarm, similar, rule, run, targetZones: opts.targetZones });
}

/** Context without a selected event (ASK_AI from the overview): recent events, sensors, swarm indicator. */
export async function loadOverviewContext(): Promise<Json> {
  const [sensors, swarm, rule] = await Promise.all([loadSensors(), swarmStats(), activeRule()]);
  const { data: recent } = await db().from('events').select('code, origin_time, level, confidence, lat, lon, linked_report_count, status, provenance, simulated')
    .gte('origin_time', new Date(Date.now() - 7 * 86400_000).toISOString()).neq('status', 'noise').order('origin_time', { ascending: false }).limit(10);
  const live = sensors.filter((s) => s.provenance !== 'real_xb_2005_2007');
  return {
    now_utc: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    run: null,
    recent_events: (recent ?? []).map((e) => ({ id: e.code, origin_time: e.origin_time, level: e.level, confidence: e.confidence,
      lat: e.lat === null ? null : Math.round(e.lat * 1000) / 1000, lon: e.lon === null ? null : Math.round(e.lon * 1000) / 1000,
      reports: e.linked_report_count, status: e.status, provenance: e.provenance, is_simulation: !!e.simulated })),
    sensors: { online: live.filter((s) => s.status === 'online').length, total: live.length, offline: live.filter((s) => s.status !== 'online').map((s) => s.code) },
    swarm: { events_last_hour: swarm.eventsLastHour, events_last_24h: swarm.eventsLast24h,
      rate_vs_7day_baseline: swarm.dailyMean7d > 0 ? Math.round((swarm.eventsLast24h / swarm.dailyMean7d) * 10) / 10 : null, threshold: swarm.threshold },
    alert_rules: rule,
  };
}

export async function loadReportContext(reportId: string): Promise<{ ctx: Json; row: Json } | null> {
  const { data: r } = await db().from('reports').select('id, free_text, raw_text, channel, shaking_level, sounds, visible_signs, neighbourhood, status, flags, duration_s, sound')
    .eq('id', reportId).maybeSingle();
  if (!r) return null;
  const { data: z } = r.neighbourhood ? await db().from('zones').select('name').eq('id', r.neighbourhood).maybeSingle() : { data: null };
  const ctx = buildReportContext({ id: r.id, freeText: r.free_text ?? (r.channel === 'sms' ? r.raw_text : null), shaking: r.shaking_level, sounds: r.sounds ?? [], visibleSigns: r.visible_signs ?? [], zone: z?.name ?? null });
  return { ctx, row: r };
}

export async function loadWeeklyContext(weekEnd = new Date()): Promise<Json> {
  const start = new Date(weekEnd.getTime() - 7 * 86400_000);
  const [{ data: events }, sensors] = await Promise.all([
    db().from('events').select('code, origin_time, level, status, affected_zones, provenance, simulated').gte('origin_time', start.toISOString()).lte('origin_time', weekEnd.toISOString()),
    loadSensors(),
  ]);
  const { data: zones } = await db().from('zones').select('id, name');
  const name = new Map((zones ?? []).map((z) => [z.id, z.name]));
  return buildWeeklyContext({
    weekStart: start.toISOString().slice(0, 10), weekEnd: weekEnd.toISOString().slice(0, 10), sensors,
    events: (events ?? []).filter((e) => !e.simulated).map((e) => ({ code: e.code, originTime: e.origin_time, level: e.level, status: e.status, provenance: e.provenance,
      affectedZones: (e.affected_zones ?? []).map((z: string) => name.get(z) ?? z) })),
  });
}
