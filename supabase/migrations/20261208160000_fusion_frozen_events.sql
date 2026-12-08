-- Fusion: no more "ghost" crowd-only events 2 h 10 after an event.
-- The cron pass loads [now - 2 h, now + 5 min]. Reports are loaded with a 15 min margin but existing events with only
-- 10 min, and picks with none. From 2 h 10 to 2 h 15 after an event, its reports were loaded while the event and its
-- picks were not, so every pass built new crowd-only events from them (56 per simulation run on 2026-12-08, each with
-- a notification and an AI call). Events just before the window were also recomputed from partial picks (a confirmed
-- 100 % event fell back to 85 %).
-- Now every source already linked to an event that started before the window, and that event itself, come with
-- "frozen": true. runFusion (_shared/fusion.ts) leaves them exactly as they are: not regrouped, not re-scored, not
-- reset to pending, never marked noise. Windows that contain the event (insert ± 15 min, review ± 30 min, the
-- simulation's final pass) are unchanged: their events start inside the window, so nothing is frozen.
-- Same function as 20261207233015 otherwise.

create or replace function public.get_fusion_input(p_region text, p_from timestamptz, p_to timestamptz) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'settings', (select fusion from public.regions where id = p_region),
    'sensors', coalesce((select jsonb_agg(jsonb_build_object(
        'id', s.id, 'code', s.code, 'type', s.type, 'lat', s.lat, 'lon', s.lon, 'elevationM', s.elevation_m,
        'status', case when s.provenance = 'real_xb_2005_2007' then 'archived' else s.status end,
        'faultFlag', s.fault_flag, 'noiseLevel', s.noise_level)) from public.sensors s where s.region_id = p_region), '[]'),
    'picks', coalesce((select jsonb_agg(jsonb_build_object(
        'id', r.id, 'sensorId', r.sensor_id, 'pArrival', public.ms(r.p_arrival), 'sArrival', public.ms(r.s_arrival),
        'amplitude', r.amplitude, 'pgvCmS', r.pgv_cm_s, 'pgaCmS2', r.pga_cm_s2, 'provenance', r.provenance,
        'frozen', exists (select 1 from public.event_links l join public.events e on e.id = l.event_id
                           where l.source_type = 'station' and l.source_id = r.id and e.origin_time < p_from)) order by r.p_arrival)
        from public.seismic_readings r where r.region_id = p_region and r.p_arrival between p_from and p_to), '[]'),
    'scopes', coalesce((select jsonb_agg(jsonb_build_object(
        'id', x.id, 'sensorId', x.sensor_id, 'measuredAt', public.ms(x.measured_at), 'uncertaintyS', x.time_uncertainty_s,
        'peakMm', x.peak_displacement_mm, 'provenance', x.provenance,
        'frozen', exists (select 1 from public.event_links l join public.events e on e.id = l.event_id
                           where l.source_type = 'seismoscope' and l.source_id = x.id and e.origin_time < p_from)) order by x.measured_at)
        from public.seismoscope_readings x where x.region_id = p_region
         and x.measured_at between p_from - interval '10 minutes' and p_to + interval '10 minutes'), '[]'),
    'reports', coalesce((select jsonb_agg(jsonb_build_object(
        'id', r.id, 'reporterId', r.reporter_id, 'zoneId', r.neighbourhood, 'lat', case when r.location_source = 'gps' then r.lat end,
        'lon', case when r.location_source = 'gps' then r.lon end, 'feltAt', public.ms(r.felt_at), 'shaking', r.shaking_level,
        'mmi', r.mmi_estimate, 'baseWeight', r.base_weight, 'flags', to_jsonb(r.flags), 'status', r.status,
        'analystReviewed', r.analyst_reviewed, 'trustedObserver', p.trusted_observer, 'visibleSigns', to_jsonb(r.visible_signs),
        'provenance', r.provenance,
        'frozen', exists (select 1 from public.events e where e.id = r.event_id and e.origin_time < p_from)
               or exists (select 1 from public.event_links l join public.events e on e.id = l.event_id
                           where l.source_type = 'report' and l.source_id = r.id and e.origin_time < p_from)) order by r.felt_at)
        from public.reports r join public.reporters p on p.id = r.reporter_id
        where r.region_id = p_region and r.felt_at between p_from - interval '15 minutes' and p_to + interval '15 minutes'), '[]'),
    'zones', coalesce((select jsonb_agg(jsonb_build_object(
        'id', z.id, 'name', z.name, 'lat', z.lat, 'lon', z.lon, 'elevationM', z.elevation_m, 'band', z.elevation_band,
        'siteCorrection', z.site_correction)) from public.zones z where z.region_id = p_region), '[]'),
    'existing', coalesce((select jsonb_agg(jsonb_build_object(
        'id', e.id, 'code', e.code, 'originTime', public.ms(e.origin_time), 'lat', e.lat, 'lon', e.lon, 'status', e.status,
        'classification', e.classification, 'analystOverride', e.analyst_override, 'analystLevel', e.analyst_level,
        'locationHash', e.location_hash, 'crowdZoneId', e.crowd_zone_id,
        'location', case when e.lat is null then null else jsonb_build_object('lat', e.lat, 'lon', e.lon, 'depthKm', e.depth_km,
                     'radiusKm', e.radius_km, 'rmsS', e.rms_residual_s, 'method', e.location_method, 'originTime', public.ms(e.origin_time)) end,
        'sourceIds', coalesce((select jsonb_agg(l.source_id) from public.event_links l where l.event_id = e.id and l.source_type = 'station'), '[]'),
        'frozen', e.origin_time < p_from))
        from public.events e where e.region_id = p_region
         and e.origin_time between p_from - interval '10 minutes' and p_to + interval '10 minutes'
         and e.status <> 'rejected'), '[]')
  )
$$;
