-- Row Level Security and the database API.
-- Roles come from the JWT: auth.users.raw_app_meta_data.role = admin | analyst | responder | observer.
--   admin, analyst : read everything (phone numbers are never readable, only masked values)
--   responder      : events and alerts only
--   anon / public  : nothing directly; the app uses get_public_feed() and the Edge Functions
-- Devices and the public write only through Edge Functions (service role).

-- ── Helpers ─────────────────────────────────────────────────────────────────
create or replace function public.app_role() returns text
language sql stable set search_path = public, pg_temp as $$
  select coalesce((select auth.jwt()) -> 'app_metadata' ->> 'role', '')
$$;

create or replace function public.is_staff() returns boolean
language sql stable set search_path = public, pg_temp as $$
  select public.app_role() in ('admin', 'analyst')
$$;

create or replace function public.require_role(p_roles text[]) returns void
language plpgsql stable set search_path = public, pg_temp as $$
begin
  if not (public.app_role() = any (p_roles)) then
    raise exception 'forbidden: requires role %', array_to_string(p_roles, ' or ') using errcode = '42501';
  end if;
end $$;

create or replace function public.iso(p timestamptz) returns text
language sql immutable set search_path = public, pg_temp as $$
  select case when p is null then null else to_char(p at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') end
$$;

create or replace function public.ms(p timestamptz) returns bigint
language sql immutable set search_path = public, pg_temp as $$
  select case when p is null then null else (extract(epoch from p) * 1000)::bigint end
$$;

create or replace function public.from_ms(p bigint) returns timestamptz
language sql immutable set search_path = public, pg_temp as $$
  select case when p is null then null else to_timestamp(p / 1000.0) end
$$;

-- ── Row Level Security ──────────────────────────────────────────────────────
alter table public.regions enable row level security;
alter table public.zones enable row level security;
alter table public.sensors enable row level security;
alter table public.seismic_readings enable row level security;
alter table public.seismoscope_readings enable row level security;
alter table public.sensor_heartbeats enable row level security;
alter table public.reporters enable row level security;
alter table public.events enable row level security;
alter table public.reports enable row level security;
alter table public.event_links enable row level security;
alter table public.alert_rules enable row level security;
alter table public.alerts enable row level security;
alter table public.alert_subscribers enable row level security;
alter table public.outbox enable row level security;
alter table public.app_messages enable row level security;
alter table public.notifications enable row level security;
alter table public.ai_messages enable row level security;
alter table public.ussd_sessions enable row level security;
alter table public.fusion_lock enable row level security;
alter table public.app_config enable row level security;

create policy staff_read on public.regions for select to authenticated using (public.app_role() in ('admin','analyst','responder'));
create policy staff_read on public.zones for select to authenticated using (public.app_role() in ('admin','analyst','responder'));
create policy staff_read on public.sensors for select to authenticated using (public.is_staff());
create policy staff_read on public.seismic_readings for select to authenticated using (public.is_staff());
create policy staff_read on public.seismoscope_readings for select to authenticated using (public.is_staff());
create policy staff_read on public.sensor_heartbeats for select to authenticated using (public.is_staff());
create policy staff_read on public.reporters for select to authenticated using (public.is_staff());
create policy staff_read on public.reports for select to authenticated using (public.is_staff());
create policy staff_read on public.event_links for select to authenticated using (public.is_staff());
create policy staff_read on public.alert_rules for select to authenticated using (public.is_staff());
create policy staff_read on public.outbox for select to authenticated using (public.is_staff());
create policy staff_read on public.app_messages for select to authenticated using (public.is_staff());
create policy staff_read on public.notifications for select to authenticated using (public.is_staff());
create policy staff_read on public.ai_messages for select to authenticated using (public.is_staff());
create policy staff_and_responder_read on public.events for select to authenticated using (public.app_role() in ('admin','analyst','responder'));
create policy staff_and_responder_read on public.alerts for select to authenticated using (public.app_role() in ('admin','analyst','responder'));
-- alert_subscribers, ussd_sessions, fusion_lock, app_config: no policy → no client access at all.

-- Phone hashes are never readable by clients, even staff: only masked numbers.
revoke all on public.reporters from anon, authenticated;
grant select (id, phone_masked, display_name, verified, verification, trusted_observer, trust_score, reports_count,
              matched_count, zone_id, language, provenance, created_at) on public.reporters to authenticated;
revoke all on public.alert_subscribers, public.ussd_sessions, public.fusion_lock, public.app_config from anon, authenticated;

-- Evidence: private bucket, staff can read (signed URLs are created by the dashboard with the staff session).
create policy staff_read_evidence on storage.objects for select to authenticated
  using (bucket_id = 'report-evidence' and public.is_staff());

-- ── Internal plumbing (service role only) ──────────────────────────────────
create or replace function public.internal_secret() returns text
language sql stable security definer set search_path = public, pg_temp as $$
  select decrypted_secret from vault.decrypted_secrets where name = 'fako_internal_secret'
$$;

create or replace function public.check_internal_secret(p_secret text) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select p_secret is not null and p_secret = public.internal_secret()
$$;

-- Fire-and-forget call to an Edge Function (pg_net).
create or replace function public.call_function(p_name text, p_body jsonb default '{}'::jsonb) returns bigint
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare v_url text;
begin
  select value into v_url from public.app_config where key = 'functions_url';
  if v_url is null then return null; end if;
  return net.http_post(
    url := v_url || '/' || p_name,
    body := p_body,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-fako-internal', public.internal_secret()),
    timeout_milliseconds := 30000
  );
end $$;

create or replace function public.request_fusion(p_from timestamptz, p_to timestamptz, p_reason text) returns bigint
language sql security definer set search_path = public, pg_temp as $$
  select public.call_function('fusion-run', jsonb_build_object('from', public.iso(p_from), 'to', public.iso(p_to), 'reason', p_reason))
$$;

create or replace function public.fusion_acquire_lock(p_seconds int) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_ok boolean;
begin
  update public.fusion_lock set locked_until = now() + make_interval(secs => p_seconds)
   where id = 1 and locked_until < now()
  returning true into v_ok;
  return coalesce(v_ok, false);
end $$;

create or replace function public.fusion_release_lock(p_result jsonb) returns void
language sql security definer set search_path = public, pg_temp as $$
  update public.fusion_lock set locked_until = '-infinity', last_run_at = now(), last_result = p_result where id = 1
$$;

-- Everything the fusion engine needs for a time window, in one call. Times are epoch milliseconds.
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
        'amplitude', r.amplitude, 'pgvCmS', r.pgv_cm_s, 'pgaCmS2', r.pga_cm_s2, 'provenance', r.provenance) order by r.p_arrival)
        from public.seismic_readings r where r.region_id = p_region and r.p_arrival between p_from and p_to), '[]'),
    'scopes', coalesce((select jsonb_agg(jsonb_build_object(
        'id', x.id, 'sensorId', x.sensor_id, 'measuredAt', public.ms(x.measured_at), 'uncertaintyS', x.time_uncertainty_s,
        'peakMm', x.peak_displacement_mm, 'provenance', x.provenance) order by x.measured_at)
        from public.seismoscope_readings x where x.region_id = p_region
         and x.measured_at between p_from - interval '10 minutes' and p_to + interval '10 minutes'), '[]'),
    'reports', coalesce((select jsonb_agg(jsonb_build_object(
        'id', r.id, 'reporterId', r.reporter_id, 'zoneId', r.neighbourhood, 'lat', case when r.location_source = 'gps' then r.lat end,
        'lon', case when r.location_source = 'gps' then r.lon end, 'feltAt', public.ms(r.felt_at), 'shaking', r.shaking_level,
        'mmi', r.mmi_estimate, 'baseWeight', r.base_weight, 'flags', to_jsonb(r.flags), 'status', r.status,
        'analystReviewed', r.analyst_reviewed, 'trustedObserver', p.trusted_observer, 'visibleSigns', to_jsonb(r.visible_signs),
        'provenance', r.provenance) order by r.felt_at)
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
        'sourceIds', coalesce((select jsonb_agg(l.source_id) from public.event_links l where l.event_id = e.id and l.source_type = 'station'), '[]')))
        from public.events e where e.region_id = p_region
         and e.origin_time between p_from - interval '10 minutes' and p_to + interval '10 minutes'
         and e.status <> 'rejected'), '[]')
  )
$$;

-- Applies one fusion result atomically. Returns the id of every event and which ones changed.
create or replace function public.apply_fusion_result(p_region text, p_result jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  e jsonb; u jsonb; l jsonb;
  v_id uuid; v_old record; v_keys jsonb := '{}'::jsonb; v_changed jsonb := '[]'::jsonb;
  v_event_id uuid; v_code text;
begin
  for e in select * from jsonb_array_elements(coalesce(p_result -> 'events', '[]')) loop
    v_id := nullif(e ->> 'matchId', '')::uuid;
    if v_id is not null then
      select level, confidence, status, linked_report_count, seismoscope_count, station_count, provisional
        into v_old from public.events where id = v_id;
      if not found then v_id := null; end if;
    end if;
    if v_id is null then
      v_code := 'EV-' || to_char(public.from_ms((e ->> 'originTime')::bigint) at time zone 'Africa/Douala', 'YYMMDD-HH24MISS');
      if exists (select 1 from public.events where code = v_code) then
        v_code := v_code || '-' || substr(md5(e ->> 'key' || clock_timestamp()::text), 1, 4);
      end if;
      insert into public.events (region_id, fusion_key, origin_time, code)
      values (p_region, e ->> 'key', public.from_ms((e ->> 'originTime')::bigint), v_code)
      returning id into v_id;
      v_changed := v_changed || to_jsonb(v_id::text);
    elsif v_old.level is distinct from (e ->> 'level')::int or v_old.confidence is distinct from (e ->> 'confidence')::int
       or v_old.status is distinct from (e ->> 'status') or v_old.linked_report_count is distinct from (e ->> 'linkedReportCount')::int
       or v_old.seismoscope_count is distinct from (e ->> 'seismoscopeCount')::int or v_old.station_count is distinct from (e ->> 'stationCount')::int
       or v_old.provisional is distinct from (e ->> 'provisional')::boolean then
      v_changed := v_changed || to_jsonb(v_id::text);
    end if;

    update public.events set
      fusion_key = e ->> 'key',
      origin_time = public.from_ms((e ->> 'originTime')::bigint),
      lat = (e ->> 'lat')::float8, lon = (e ->> 'lon')::float8,
      depth_km = (e ->> 'depthKm')::float8, radius_km = (e ->> 'radiusKm')::float8,
      rms_residual_s = (e ->> 'rmsS')::float8, location_method = e ->> 'locationMethod', location_hash = e ->> 'locationHash',
      level = case when analyst_override and analyst_level is not null then analyst_level else (e ->> 'level')::int end,
      confidence = (e ->> 'confidence')::int,
      status = case when analyst_override then status else e ->> 'status' end,
      classification = e ->> 'classification', provisional = (e ->> 'provisional')::boolean,
      source_support = e -> 'sourceSupport', score_breakdown = e -> 'scoreBreakdown', intensity_by_zone = e -> 'intensityByZone',
      affected_zones = array(select jsonb_array_elements_text(e -> 'affectedZones')),
      visible_signs = array(select jsonb_array_elements_text(e -> 'visibleSigns')),
      offline_nearby = array(select jsonb_array_elements_text(e -> 'offlineNearby')),
      linked_report_count = (e ->> 'linkedReportCount')::int, station_count = (e ->> 'stationCount')::int,
      seismoscope_count = (e ->> 'seismoscopeCount')::int,
      predicted_max_mmi = (e ->> 'predictedMaxMmi')::float8, instrumental_max_mmi = (e ->> 'instrumentalMaxMmi')::float8,
      crowd_zone_id = e ->> 'crowdZoneId', provenance = e ->> 'provenance',
      fusion_updated_at = now(), updated_at = now()
    where id = v_id;

    v_keys := v_keys || jsonb_build_object(e ->> 'key', v_id::text);

    -- Links: replace this event's links; a source moving from another event leaves it.
    delete from public.event_links where event_id = v_id;
    delete from public.event_links el
     using jsonb_array_elements(e -> 'links') x
     where el.source_type = x ->> 'sourceType' and el.source_id = (x ->> 'sourceId')::uuid;
    for l in select * from jsonb_array_elements(coalesce(e -> 'links', '[]')) loop
      insert into public.event_links (event_id, source_type, source_id, sensor_id, distance_km, residual_s, expected_level, expected_mmi, observed_mmi, matches, note)
      values (v_id, l ->> 'sourceType', (l ->> 'sourceId')::uuid, nullif(l ->> 'sensorId', '')::uuid, (l ->> 'distanceKm')::float8,
              (l ->> 'residualS')::float8, (l ->> 'expectedLevel')::int, (l ->> 'expectedMmi')::float8, (l ->> 'observedMmi')::float8,
              coalesce((l ->> 'matches')::boolean, true), l ->> 'note');
    end loop;
    update public.seismic_readings set associated = true
     where id in (select (x ->> 'sourceId')::uuid from jsonb_array_elements(e -> 'links') x where x ->> 'sourceType' = 'station' and (x ->> 'matches')::boolean);
  end loop;

  for u in select * from jsonb_array_elements(coalesce(p_result -> 'reportUpdates', '[]')) loop
    v_event_id := coalesce(nullif(u ->> 'eventId', '')::uuid, nullif(v_keys ->> (u ->> 'eventKey'), '')::uuid);
    update public.reports r set
      status = case when r.analyst_reviewed then r.status else u ->> 'status' end,
      event_id = v_event_id,
      flags = array(select jsonb_array_elements_text(u -> 'flags')),
      weight = (u ->> 'weight')::float8,
      checks = r.validation_checks || coalesce(u -> 'fusionChecks', '[]'::jsonb)
    where r.id = (u ->> 'id')::uuid
      and (r.status, r.event_id, r.flags, r.weight, r.checks) is distinct from
          (case when r.analyst_reviewed then r.status else u ->> 'status' end, v_event_id,
           array(select jsonb_array_elements_text(u -> 'flags')), (u ->> 'weight')::float8,
           r.validation_checks || coalesce(u -> 'fusionChecks', '[]'::jsonb));
    -- Reputation: +0.05 once per report that matches an instrumental event (FLT-03).
    if (u ->> 'trustMatch')::boolean then
      with t as (
        update public.reports set trust_applied = true
         where id = (u ->> 'id')::uuid and not trust_applied
        returning reporter_id
      )
      update public.reporters p set
        trust_score = case when p.trusted_observer then 1 else least(1.0, round((p.trust_score + 0.05)::numeric, 3)::float8) end,
        matched_count = p.matched_count + 1
      from t where p.id = t.reporter_id;
    end if;
  end loop;

  update public.seismic_readings set associated = false
   where id in (select (x #>> '{}')::uuid from jsonb_array_elements(coalesce(p_result -> 'noisePickIds', '[]')) x) and associated is null;

  -- Events whose every source was deleted become noise.
  update public.events ev set status = 'noise', updated_at = now()
   where ev.id in (select (x #>> '{}')::uuid from jsonb_array_elements(coalesce(p_result -> 'orphanEventIds', '[]')) x)
     and not ev.analyst_override and not exists (select 1 from public.event_links l where l.event_id = ev.id);

  return jsonb_build_object('eventIds', v_keys, 'changed', v_changed);
end $$;

-- Encrypted alert subscribers.
create or replace function public.subscriber_upsert(p_phone text, p_hash text, p_masked text, p_zones text[], p_language text, p_role text, p_test boolean)
returns uuid language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare v_id uuid; v_key text;
begin
  select decrypted_secret into v_key from vault.decrypted_secrets where name = 'fako_phone_key';
  insert into public.alert_subscribers (phone_hash, phone_enc, phone_masked, zone_ids, language, role, test_number)
  values (p_hash, extensions.pgp_sym_encrypt(p_phone, v_key), p_masked, p_zones, p_language, p_role, p_test)
  on conflict (phone_hash) do update set zone_ids = excluded.zone_ids, language = excluded.language, role = excluded.role,
     test_number = excluded.test_number, active = true
  returning id into v_id;
  return v_id;
end $$;

create or replace function public.subscribers_for(p_zones text[], p_roles text[])
returns table (id uuid, phone text, phone_masked text, language text, role text, test_number boolean)
language plpgsql stable security definer set search_path = public, extensions, pg_temp as $$
declare v_key text;
begin
  select decrypted_secret into v_key from vault.decrypted_secrets where name = 'fako_phone_key';
  return query
    select s.id, extensions.pgp_sym_decrypt(s.phone_enc, v_key), s.phone_masked, s.language, s.role, s.test_number
      from public.alert_subscribers s
     where s.active and s.role = any (p_roles) and (s.zone_ids && p_zones or 'all' = any (s.zone_ids));
end $$;

-- ── Event JSON (camelCase, PRD §14.5 style) ─────────────────────────────────
create or replace function public.event_json(p_id uuid, p_full boolean) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare e public.events; v jsonb; v_role text := public.app_role();
begin
  select * into e from public.events where id = p_id;
  if not found then return null; end if;
  v := jsonb_build_object(
    'id', e.id, 'code', e.code, 'regionId', e.region_id, 'originTime', public.iso(e.origin_time),
    'epicentre', case when e.lat is null then null else jsonb_build_object('latitude', e.lat, 'longitude', e.lon) end,
    'depthKm', e.depth_km, 'uncertaintyRadiusKm', e.radius_km, 'locationMethod', e.location_method, 'rmsResidualS', e.rms_residual_s,
    'level', e.level, 'confidence', e.confidence, 'confidenceBreakdown', e.score_breakdown,
    'status', e.status, 'classification', e.classification, 'provisional', e.provisional, 'offlineNearby', to_jsonb(e.offline_nearby),
    'sourceSupport', e.source_support, 'stationCount', e.station_count, 'seismoscopeCount', e.seismoscope_count,
    'linkedReportCount', e.linked_report_count, 'intensityByZone', e.intensity_by_zone, 'affectedZones', to_jsonb(e.affected_zones),
    'visibleSigns', to_jsonb(e.visible_signs), 'predictedMaxMmi', e.predicted_max_mmi, 'instrumentalMaxMmi', e.instrumental_max_mmi,
    'aiSummary', e.ai_summary, 'aiFlags', e.ai_flags, 'aiSource', e.ai_source,
    'analystOverride', e.analyst_override, 'reviewedAt', public.iso(e.reviewed_at),
    'alert', jsonb_build_object('sent', e.alert_sent, 'sentAt', public.iso(e.alert_sent_at)),
    'provenance', e.provenance, 'updatedAt', public.iso(e.updated_at), 'createdAt', public.iso(e.created_at)
  );
  if p_full then
    v := v || jsonb_build_object(
      'stations', coalesce((select jsonb_agg(jsonb_build_object(
          'readingId', r.id, 'code', s.code, 'name', s.name, 'lat', s.lat, 'lon', s.lon, 'distanceKm', l.distance_km, 'residualS', l.residual_s,
          'pArrival', public.iso(r.p_arrival), 'sArrival', public.iso(r.s_arrival), 'amplitude', r.amplitude, 'amplitudeUnit', r.amplitude_unit,
          'pgvCmS', r.pgv_cm_s, 'mmi', l.observed_mmi, 'matches', l.matches, 'note', l.note, 'provenance', r.provenance) order by r.p_arrival)
        from public.event_links l join public.seismic_readings r on r.id = l.source_id join public.sensors s on s.id = r.sensor_id
        where l.event_id = e.id and l.source_type = 'station'), '[]'),
      'seismoscopes', coalesce((select jsonb_agg(jsonb_build_object(
          'readingId', x.id, 'code', s.code, 'name', s.name, 'lat', s.lat, 'lon', s.lon, 'distanceKm', l.distance_km, 'dtS', l.residual_s,
          'measuredAt', public.iso(x.measured_at), 'peakDisplacementMm', x.peak_displacement_mm, 'direction', x.direction, 'mmi', l.observed_mmi,
          'provenance', x.provenance) order by x.measured_at)
        from public.event_links l join public.seismoscope_readings x on x.id = l.source_id join public.sensors s on s.id = x.sensor_id
        where l.event_id = e.id and l.source_type = 'seismoscope'), '[]'),
      'reports', case when v_role = 'responder' then '[]'::jsonb else coalesce((select jsonb_agg(jsonb_build_object(
          'id', r.id, 'channel', r.channel, 'zoneId', r.neighbourhood, 'feltAt', public.iso(r.felt_at), 'shaking', r.shaking_level,
          'mmi', r.mmi_estimate, 'expectedMmi', l.expected_mmi, 'expectedLevel', l.expected_level, 'matches', l.matches,
          'distanceKm', l.distance_km, 'status', r.status, 'flags', to_jsonb(r.flags), 'weight', r.weight,
          'visibleSigns', to_jsonb(r.visible_signs), 'sounds', to_jsonb(r.sounds), 'provenance', r.provenance) order by r.felt_at)
        from public.event_links l join public.reports r on r.id = l.source_id
        where l.event_id = e.id and l.source_type = 'report'), '[]') end,
      'alerts', coalesce((select jsonb_agg(jsonb_build_object(
          'id', a.id, 'kind', a.kind, 'level', a.level, 'confidence', a.confidence, 'zones', to_jsonb(a.zones), 'status', a.status,
          'auto', a.auto, 'channels', to_jsonb(a.channels), 'messages', a.messages, 'sentAt', public.iso(a.sent_at),
          'recipients', a.recipients, 'delivered', a.delivered, 'createdAt', public.iso(a.created_at)) order by a.created_at)
        from public.alerts a where a.event_id = e.id), '[]')
    );
  end if;
  return v;
end $$;

-- ── Dashboard API (staff; responders get events, alerts and the summary) ─────
create or replace function public.get_events(p_from timestamptz default now() - interval '7 days', p_to timestamptz default now() + interval '1 hour',
                                             p_status text default null, p_limit int default 100) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public.require_role(array['admin','analyst','responder']);
  return coalesce((select jsonb_agg(public.event_json(e.id, false) order by e.origin_time desc)
    from (select id, origin_time from public.events
           where origin_time between p_from and p_to and (p_status is null or status = p_status)
             and (public.app_role() <> 'responder' or status = 'confirmed')
           order by origin_time desc limit p_limit) e), '[]');
end $$;

create or replace function public.get_event(p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public.require_role(array['admin','analyst','responder']);
  return public.event_json(p_id, true);
end $$;

-- Unified inbox of the three sources. p_source: all | stations | seismoscopes | reports. p_mode: all | review | flagged | unlinked.
create or replace function public.get_inbox(p_source text default 'all', p_mode text default 'all',
                                            p_from timestamptz default now() - interval '24 hours', p_to timestamptz default now() + interval '1 hour',
                                            p_limit int default 200) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public.require_role(array['admin','analyst']);
  return coalesce((select jsonb_agg(t.x order by t.x ->> 'time' desc) from (select u.x from (
    select jsonb_build_object('id', r.id, 'kind', 'station', 'time', public.iso(r.p_arrival), 'sensorCode', s.code, 'sensorName', s.name,
             'pArrival', public.iso(r.p_arrival), 'sArrival', public.iso(r.s_arrival), 'amplitude', r.amplitude, 'amplitudeUnit', r.amplitude_unit,
             'pgvCmS', r.pgv_cm_s, 'dominantFreqHz', r.dominant_freq_hz, 'associated', r.associated,
             'eventId', l.event_id, 'eventCode', ev.code, 'provenance', r.provenance, 'buffered', r.buffered) as x
      from public.seismic_readings r join public.sensors s on s.id = r.sensor_id
      left join public.event_links l on l.source_type = 'station' and l.source_id = r.id
      left join public.events ev on ev.id = l.event_id
     where p_source in ('all','stations') and r.p_arrival between p_from and p_to
       and (p_mode = 'all' or (p_mode = 'unlinked' and l.event_id is null) or (p_mode = 'flagged' and r.associated = false))
    union all
    select jsonb_build_object('id', x.id, 'kind', 'seismoscope', 'time', public.iso(x.measured_at), 'sensorCode', s.code, 'sensorName', s.name,
             'peakDisplacementMm', x.peak_displacement_mm, 'direction', x.direction, 'timeUncertaintyS', x.time_uncertainty_s,
             'eventId', l.event_id, 'eventCode', ev.code, 'provenance', x.provenance, 'buffered', x.buffered)
      from public.seismoscope_readings x join public.sensors s on s.id = x.sensor_id
      left join public.event_links l on l.source_type = 'seismoscope' and l.source_id = x.id
      left join public.events ev on ev.id = l.event_id
     where p_source in ('all','seismoscopes') and x.measured_at between p_from and p_to
       and (p_mode = 'all' or (p_mode = 'unlinked' and l.event_id is null))
    union all
    select jsonb_build_object('id', r.id, 'kind', 'report', 'time', public.iso(r.felt_at), 'receivedAt', public.iso(r.received_at),
             'channel', r.channel, 'zoneId', r.neighbourhood, 'zoneName', z.name, 'shaking', r.shaking_level, 'mmi', r.mmi_estimate,
             'sounds', to_jsonb(r.sounds), 'visibleSigns', to_jsonb(r.visible_signs), 'freeText', left(r.free_text, 140),
             'status', r.status, 'flags', to_jsonb(r.flags), 'weight', r.weight, 'evidenceCount', cardinality(r.evidence_paths),
             'reporterMasked', p.phone_masked, 'trustScore', p.trust_score, 'eventId', r.event_id, 'eventCode', ev.code, 'provenance', r.provenance)
      from public.reports r join public.reporters p on p.id = r.reporter_id
      left join public.zones z on z.id = r.neighbourhood left join public.events ev on ev.id = r.event_id
     where p_source in ('all','reports') and r.felt_at between p_from and p_to
       and (p_mode = 'all' or (p_mode = 'review' and r.status = 'review') or (p_mode = 'flagged' and cardinality(r.flags) > 0)
            or (p_mode = 'unlinked' and r.event_id is null))
  ) u(x) order by u.x ->> 'time' desc limit p_limit) t(x)), '[]');
end $$;

create or replace function public.get_report(p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public.require_role(array['admin','analyst']);
  return (select jsonb_build_object(
    'id', r.id, 'channel', r.channel, 'feltAt', public.iso(r.felt_at), 'sentAt', public.iso(r.sent_at), 'receivedAt', public.iso(r.received_at),
    'clientQueued', r.client_queued, 'zoneId', r.neighbourhood, 'zoneName', z.name, 'lat', r.lat, 'lon', r.lon, 'locationSource', r.location_source,
    'shaking', r.shaking_level, 'mmi', r.mmi_estimate, 'freeText', r.free_text, 'rawText', r.raw_text, 'durationS', r.duration_s,
    'sound', r.sound, 'sounds', to_jsonb(r.sounds), 'visibleSigns', to_jsonb(r.visible_signs), 'tagsSource', r.tags_source,
    'evidencePaths', to_jsonb(r.evidence_paths), 'status', r.status, 'flags', to_jsonb(r.flags), 'weight', r.weight, 'checks', r.checks,
    'analystReviewed', r.analyst_reviewed, 'reviewedAt', public.iso(r.reviewed_at),
    'reporter', jsonb_build_object('id', p.id, 'masked', p.phone_masked, 'displayName', p.display_name, 'verified', p.verified,
       'verification', p.verification, 'trustScore', p.trust_score, 'trustedObserver', p.trusted_observer,
       'reportsCount', p.reports_count, 'matchedCount', p.matched_count, 'since', public.iso(p.created_at)),
    'event', case when r.event_id is null then null else public.event_json(r.event_id, false) end,
    'link', (select jsonb_build_object('distanceKm', l.distance_km, 'expectedMmi', l.expected_mmi, 'expectedLevel', l.expected_level, 'matches', l.matches)
               from public.event_links l where l.source_type = 'report' and l.source_id = r.id),
    'provenance', r.provenance)
    from public.reports r join public.reporters p on p.id = r.reporter_id left join public.zones z on z.id = r.neighbourhood
   where r.id = p_id);
end $$;

-- p_action: accept | reject | duplicate | reopen
create or replace function public.review_report(p_id uuid, p_action text, p_note text default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare r public.reports; v_crowd boolean;
begin
  perform public.require_role(array['admin','analyst']);
  select * into r from public.reports where id = p_id for update;
  if not found then raise exception 'report not found'; end if;
  v_crowd := 'crowd_only' = any (r.flags);
  update public.reports set
    status = case p_action when 'accept' then case when event_id is null then 'pending' else 'linked' end
                           when 'reject' then 'rejected' when 'duplicate' then 'duplicate' else 'pending' end,
    analyst_reviewed = p_action <> 'reopen',
    weight = case when p_action in ('reject','duplicate') then 0 else base_weight end,
    flags = case when p_action = 'reject' then array_append(array_remove(flags, 'analyst_rejected'), 'analyst_rejected') else array_remove(flags, 'analyst_rejected') end,
    checks = checks || jsonb_build_array(jsonb_build_object('ok', p_action = 'accept',
               'text', 'Analyst ' || case p_action when 'accept' then 'accepted' when 'reject' then 'rejected' when 'duplicate' then 'marked as duplicate' else 'reopened' end
                       || ' this report' || coalesce(': ' || p_note, '.'))),
    reviewed_by = auth.uid(), reviewed_at = now()
  where id = p_id;
  -- Reputation −0.1 when an analyst rejects a crowd-only report (FLT-03).
  if p_action = 'reject' and v_crowd then
    update public.reporters set trust_score = greatest(0.1, round((trust_score - 0.1)::numeric, 3)::float8)
     where id = r.reporter_id and not trusted_observer;
  end if;
  perform public.request_fusion(r.felt_at - interval '30 minutes', r.felt_at + interval '30 minutes', 'review_report');
  return public.get_report(p_id);
end $$;

create or replace function public.confirm_event(p_id uuid, p_level int default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform public.require_role(array['admin','analyst']);
  update public.events set status = 'confirmed', analyst_override = true, analyst_level = coalesce(p_level, analyst_level),
         level = coalesce(p_level, level), reviewed_by = auth.uid(), reviewed_at = now(), updated_at = now()
   where id = p_id;
  perform public.call_function('evaluate-alerts', jsonb_build_object('eventId', p_id, 'reason', 'confirm_event'));
  return public.event_json(p_id, true);
end $$;

-- Analyst rejection (rejected) or noise. Queued alerts are cancelled; responders who got a "pending" SMS get a stand-down.
create or replace function public.close_event(p_id uuid, p_status text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare e public.events;
begin
  perform public.require_role(array['admin','analyst']);
  if p_status not in ('rejected','noise') then raise exception 'status must be rejected or noise'; end if;
  update public.events set status = p_status, analyst_override = true, reviewed_by = auth.uid(), reviewed_at = now(), updated_at = now()
   where id = p_id returning * into e;
  update public.alerts set status = 'cancelled' where event_id = p_id and status in ('pending_approval','queued');
  update public.reports set status = 'rejected', weight = 0,
         checks = checks || jsonb_build_array(jsonb_build_object('ok', false, 'text', 'Event closed by an analyst (' || p_status || '): logged only.'))
   where event_id = p_id and not analyst_reviewed;
  if exists (select 1 from public.alerts where event_id = p_id and kind = 'responder_pending' and status = 'sent') then
    insert into public.alerts (event_id, kind, level, confidence, zones, channels, status, auto, sent_by, provenance)
    values (p_id, 'stand_down', e.level, e.confidence, e.affected_zones, '{sms}', 'queued', false, auth.uid(), e.provenance);
  end if;
  return public.event_json(p_id, true);
end $$;

create or replace function public.mark_noise(p_id uuid) returns jsonb
language sql security definer set search_path = public, pg_temp as $$ select public.close_event(p_id, 'noise') $$;
create or replace function public.reject_event(p_id uuid) returns jsonb
language sql security definer set search_path = public, pg_temp as $$ select public.close_event(p_id, 'rejected') $$;

create or replace function public.approve_alert(p_id uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare a public.alerts;
begin
  perform public.require_role(array['admin','analyst']);
  update public.alerts set status = 'queued', approved_by = auth.uid(), approved_at = now(), sent_by = auth.uid()
   where id = p_id and status = 'pending_approval' returning * into a;
  if not found then raise exception 'alert is not waiting for approval'; end if;
  update public.events set analyst_override = true, status = 'confirmed', analyst_level = a.level, reviewed_by = auth.uid(), reviewed_at = now()
   where id = a.event_id;
  insert into public.alerts (event_id, kind, level, confidence, zones, channels, status, auto, sent_by, approved_by, approved_at, provenance)
  values (a.event_id, 'responder', a.level, a.confidence, a.zones, '{sms}', 'queued', false, auth.uid(), auth.uid(), now(), a.provenance);
  return to_jsonb(a);
end $$;

create or replace function public.cancel_alert(p_id uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare a public.alerts;
begin
  perform public.require_role(array['admin','analyst']);
  update public.alerts set status = 'cancelled', sent_by = auth.uid() where id = p_id and status in ('pending_approval','queued') returning * into a;
  if not found then raise exception 'alert cannot be cancelled'; end if;
  if exists (select 1 from public.alerts where event_id = a.event_id and kind = 'responder_pending' and status = 'sent') then
    insert into public.alerts (event_id, kind, level, confidence, zones, channels, status, auto, sent_by, provenance)
    values (a.event_id, 'stand_down', a.level, a.confidence, a.zones, '{sms}', 'queued', false, auth.uid(), a.provenance);
  end if;
  return to_jsonb(a);
end $$;

-- Manual alert from the dashboard composer (analyst). Goes through the same send-alert path.
create or replace function public.compose_alert(p_event_id uuid, p_level int, p_zones text[], p_messages jsonb, p_channels text[] default '{sms,app}')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare a public.alerts; e public.events;
begin
  perform public.require_role(array['admin','analyst']);
  select * into e from public.events where id = p_event_id;
  insert into public.alerts (event_id, kind, level, confidence, zones, channels, messages, message, status, auto, sent_by, approved_by, approved_at, provenance)
  values (p_event_id, 'alert', p_level, e.confidence, p_zones, p_channels, p_messages, p_messages ->> 'en', 'queued', false, auth.uid(), auth.uid(), now(),
          coalesce(e.provenance, 'device'))
  returning * into a;
  return to_jsonb(a);
end $$;

create or replace function public.get_map_layer(p_event_id uuid default null, p_from timestamptz default now() - interval '24 hours',
                                                p_to timestamptz default now() + interval '1 hour') returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public.require_role(array['admin','analyst','responder']);
  return jsonb_build_object(
    'center', jsonb_build_object('latitude', 4.20, 'longitude', 9.17),
    'event', case when p_event_id is null then null else (select jsonb_build_object('id', e.id, 'code', e.code, 'latitude', e.lat, 'longitude', e.lon,
                 'radiusKm', e.radius_km, 'locationMethod', e.location_method, 'level', e.level, 'confidence', e.confidence, 'status', e.status)
               from public.events e where e.id = p_event_id) end,
    'events', coalesce((select jsonb_agg(jsonb_build_object('id', e.id, 'code', e.code, 'latitude', e.lat, 'longitude', e.lon, 'radiusKm', e.radius_km,
                 'locationMethod', e.location_method, 'level', e.level, 'confidence', e.confidence, 'status', e.status, 'originTime', public.iso(e.origin_time)))
               from public.events e where e.origin_time between p_from and p_to and e.lat is not null and e.status <> 'noise'), '[]'),
    'sensors', coalesce((select jsonb_agg(jsonb_build_object('code', s.code, 'name', s.name, 'type', s.type, 'latitude', s.lat, 'longitude', s.lon,
                 'status', s.status, 'battery', s.battery, 'lastSeen', public.iso(s.last_seen), 'provenance', s.provenance))
               from public.sensors s), '[]'),
    'reports', case when public.app_role() = 'responder' then '[]'::jsonb else coalesce((select jsonb_agg(jsonb_build_object(
                 'id', r.id, 'latitude', coalesce(r.lat, z.lat), 'longitude', coalesce(r.lon, z.lon), 'weight', r.weight, 'shaking', r.shaking_level,
                 'mmi', r.mmi_estimate, 'flagged', cardinality(r.flags) > 0, 'status', r.status))
               from public.reports r left join public.zones z on z.id = r.neighbourhood
              where (p_event_id is null and r.felt_at between p_from and p_to) or r.event_id = p_event_id), '[]') end,
    'zones', coalesce((select jsonb_agg(jsonb_build_object('id', z.id, 'name', z.name, 'latitude', z.lat, 'longitude', z.lon, 'radiusKm', z.radius_km,
                 'elevationBand', z.elevation_band,
                 'intensity', (select zi from public.events e, jsonb_array_elements(e.intensity_by_zone) zi where e.id = p_event_id and zi ->> 'zoneId' = z.id)))
               from public.zones z where z.id <> 'other'), '[]')
  );
end $$;

create or replace function public.get_sensors() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public.require_role(array['admin','analyst']);
  return jsonb_build_object(
    'sensors', coalesce((select jsonb_agg(jsonb_build_object(
        'id', s.id, 'code', s.code, 'name', s.name, 'type', s.type, 'deviceKind', s.device_kind, 'latitude', s.lat, 'longitude', s.lon,
        'elevationM', s.elevation_m, 'status', s.status, 'battery', s.battery, 'signal', s.signal, 'powerSource', s.power_source,
        'bufferedCount', s.buffered_count, 'clockSource', s.clock_source, 'noiseLevel', s.noise_level, 'lastSeen', public.iso(s.last_seen),
        'faultFlag', s.fault_flag, 'network', s.network, 'provenance', s.provenance, 'hasKey', s.ingest_key_hash is not null,
        'readings24h', (select count(*) from public.seismic_readings r where r.sensor_id = s.id and r.received_at > now() - interval '24 hours')
                     + (select count(*) from public.seismoscope_readings x where x.sensor_id = s.id and x.received_at > now() - interval '24 hours'))
        order by s.type, s.code) from public.sensors s), '[]'),
    'counts', (select jsonb_build_object('online', count(*) filter (where status = 'online'), 'stale', count(*) filter (where status = 'stale'),
                 'offline', count(*) filter (where status = 'offline'), 'total', count(*)) from public.sensors where provenance <> 'real_xb_2005_2007'),
    'coverageGap', (select coalesce(jsonb_agg(code order by code), '[]') from public.sensors
                     where type = 'station' and status <> 'online' and provenance <> 'real_xb_2005_2007')
  );
end $$;

create or replace function public.get_alerts(p_limit int default 50) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public.require_role(array['admin','analyst','responder']);
  return jsonb_build_object(
    'alerts', coalesce((select jsonb_agg(jsonb_build_object(
        'id', a.id, 'eventId', a.event_id, 'eventCode', e.code, 'kind', a.kind, 'level', a.level, 'confidence', a.confidence,
        'zones', to_jsonb(a.zones), 'channels', to_jsonb(a.channels), 'messages', a.messages, 'status', a.status, 'auto', a.auto,
        'approvedAt', public.iso(a.approved_at), 'sentAt', public.iso(a.sent_at), 'recipients', a.recipients, 'delivered', a.delivered,
        'createdAt', public.iso(a.created_at), 'provenance', a.provenance) order by a.created_at desc)
      from (select * from public.alerts order by created_at desc limit p_limit) a left join public.events e on e.id = a.event_id), '[]'),
    'rule', (select to_jsonb(r) - 'updated_by' from public.alert_rules r where r.active order by r.updated_at desc limit 1),
    'outbox', case when public.is_staff() then coalesce((select jsonb_agg(jsonb_build_object('id', o.id, 'channel', o.channel, 'to', o.to_masked,
        'status', o.status, 'provider', o.provider, 'reason', o.reason, 'alertId', o.alert_id, 'body', o.body, 'createdAt', public.iso(o.created_at))
        order by o.created_at desc) from (select * from public.outbox order by created_at desc limit 100) o), '[]') else '[]'::jsonb end
  );
end $$;

create or replace function public.update_alert_rules(p_patch jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare r public.alert_rules;
begin
  perform public.require_role(array['admin']);
  update public.alert_rules set
    min_confidence = coalesce((p_patch ->> 'min_confidence')::int, min_confidence),
    min_level = coalesce((p_patch ->> 'min_level')::int, min_level),
    min_sources = coalesce((p_patch ->> 'min_sources')::int, min_sources),
    duplicate_window_s = coalesce((p_patch ->> 'duplicate_window_s')::int, duplicate_window_s),
    swarm_factor = coalesce((p_patch ->> 'swarm_factor')::float8, swarm_factor),
    auto_max_level = coalesce((p_patch ->> 'auto_max_level')::int, auto_max_level),
    page_mmi = coalesce((p_patch ->> 'page_mmi')::int, page_mmi),
    updated_by = auth.uid(), updated_at = now()
  where active returning * into r;
  return to_jsonb(r) - 'updated_by';
end $$;

-- Compact status for low-bandwidth mode and responders (RES-01: well under 5 KB).
create or replace function public.get_summary() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare top public.events;
begin
  perform public.require_role(array['admin','analyst','responder']);
  select * into top from public.events
   where origin_time > now() - interval '24 hours' and status = 'confirmed'
   order by level desc, origin_time desc limit 1;
  return jsonb_build_object(
    'generatedAt', public.iso(now()),
    'level', coalesce(top.level, 1), 'confidence', top.confidence, 'eventId', top.id, 'eventCode', top.code,
    'originTime', public.iso(top.origin_time), 'affectedZones', to_jsonb(coalesce(top.affected_zones, '{}')),
    'visibleSigns', to_jsonb(coalesce(top.visible_signs, '{}')), 'provisional', coalesce(top.provisional, false),
    'events24h', (select count(*) from public.events where origin_time > now() - interval '24 hours' and status in ('confirmed','unverified')),
    'sensors', (select jsonb_build_object('online', count(*) filter (where status = 'online'), 'stale', count(*) filter (where status = 'stale'),
                  'offline', count(*) filter (where status = 'offline')) from public.sensors where provenance <> 'real_xb_2005_2007'),
    'pendingReview', (select count(*) from public.reports where status = 'review'),
    'pendingApprovals', (select count(*) from public.alerts where status = 'pending_approval'),
    'unreadNotifications', (select count(*) from public.notifications where read_at is null)
  );
end $$;

create or replace function public.get_notifications(p_unread_only boolean default true, p_limit int default 50) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public.require_role(array['admin','analyst']);
  return coalesce((select jsonb_agg(jsonb_build_object('id', n.id, 'kind', n.kind, 'severity', n.severity, 'title', n.title, 'body', n.body,
      'eventId', n.event_id, 'reportId', n.report_id, 'sensorId', n.sensor_id, 'readAt', public.iso(n.read_at), 'createdAt', public.iso(n.created_at))
      order by n.created_at desc)
    from (select * from public.notifications where not p_unread_only or read_at is null order by created_at desc limit p_limit) n), '[]');
end $$;

create or replace function public.mark_notification_read(p_id uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform public.require_role(array['admin','analyst']);
  update public.notifications set read_at = now(), read_by = auth.uid() where id = p_id;
end $$;

create or replace function public.ai_feedback(p_message_id uuid, p_feedback text, p_correction text default null) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform public.require_role(array['admin','analyst']);
  if p_feedback is not null and p_feedback not in ('up','down') then raise exception 'feedback must be up or down'; end if;
  update public.ai_messages set feedback = p_feedback, correction = p_correction where id = p_message_id and role = 'assistant';
end $$;

-- ── Admin ───────────────────────────────────────────────────────────────────
create or replace function public.admin_set_device_key(p_code text, p_key_hash text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform public.require_role(array['admin']);
  if p_key_hash !~ '^[0-9a-f]{64}$' then raise exception 'expected a sha-256 hex digest'; end if;
  update public.sensors set ingest_key_hash = p_key_hash where code = p_code;
  if not found then raise exception 'unknown sensor %', p_code; end if;
end $$;

create or replace function public.set_user_role(p_email text, p_role text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform public.require_role(array['admin']);
  if p_role not in ('admin','analyst','responder','observer') then raise exception 'unknown role'; end if;
  update auth.users set raw_app_meta_data = coalesce(raw_app_meta_data, '{}'::jsonb) || jsonb_build_object('role', p_role)
   where lower(email) = lower(p_email);
  if not found then raise exception 'no account with this email'; end if;
end $$;

-- Removes every simulated record (provenance simulator); real data is untouched (PRD DEMO-01 criterion 3).
create or replace function public.reset_simulation() returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v jsonb;
begin
  perform public.require_role(array['admin']);
  v := jsonb_build_object(
    'events', (select count(*) from public.events where provenance = 'simulator'),
    'reports', (select count(*) from public.reports where provenance = 'simulator'),
    'readings', (select count(*) from public.seismic_readings where provenance = 'simulator'));
  delete from public.alerts where provenance = 'simulator';
  delete from public.app_messages where provenance = 'simulator';
  delete from public.outbox where provenance = 'simulator';
  delete from public.notifications where provenance = 'simulator'
     or event_id in (select id from public.events where provenance = 'simulator');
  delete from public.ai_messages where event_id in (select id from public.events where provenance = 'simulator');
  delete from public.events where provenance = 'simulator';
  delete from public.event_links where source_type = 'report' and source_id in (select id from public.reports where provenance = 'simulator');
  delete from public.reports where provenance = 'simulator';
  delete from public.reporters r where r.provenance = 'simulator' and not exists (select 1 from public.reports x where x.reporter_id = r.id);
  delete from public.event_links where source_type = 'station' and source_id in (select id from public.seismic_readings where provenance = 'simulator');
  delete from public.event_links where source_type = 'seismoscope' and source_id in (select id from public.seismoscope_readings where provenance = 'simulator');
  delete from public.seismic_readings where provenance = 'simulator';
  delete from public.seismoscope_readings where provenance = 'simulator';
  delete from public.sensor_heartbeats h using public.sensors s where s.id = h.sensor_id and s.provenance = 'simulator';
  update public.sensors set status = 'offline', last_seen = null, battery = null, signal = null where provenance = 'simulator';
  delete from public.alert_subscribers where test_number = false and role = 'resident' and zone_ids = '{sim}';
  return v;
end $$;

-- ── Public feed for the resident app (anon): published messages and the current level only ──
create or replace function public.get_public_feed(p_zone text default null) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  with top as (
    select level, confidence, affected_zones, origin_time from public.events
     where origin_time > now() - interval '24 hours' and status = 'confirmed' and classification = 'felt'
       and (p_zone is null or p_zone = any (affected_zones))
     order by level desc, origin_time desc limit 1)
  select jsonb_build_object(
    'level', coalesce((select level from top), 1),
    'confidence', (select confidence from top),
    'zones', to_jsonb(coalesce((select affected_zones from top), '{}')),
    'updatedAt', public.iso(now()),
    'messages', coalesce((select jsonb_agg(jsonb_build_object('id', m.id, 'kind', m.kind, 'level', m.level, 'confidence', m.confidence,
        'zones', to_jsonb(m.zones), 'title', m.title, 'headline', m.headline, 'bodyEn', m.body_en, 'bodyFr', m.body_fr,
        'sentAt', public.iso(m.created_at)) order by m.created_at desc)
      from (select * from public.app_messages where created_at > now() - interval '14 days'
              and (p_zone is null or p_zone = any (zones) or zones = '{}') order by created_at desc limit 30) m), '[]'))
$$;

-- ── Function privileges ─────────────────────────────────────────────────────
do $$
declare f text;
begin
  -- Internal: service role only.
  foreach f in array array[
    'internal_secret()', 'check_internal_secret(text)', 'call_function(text, jsonb)', 'request_fusion(timestamptz, timestamptz, text)',
    'fusion_acquire_lock(int)', 'fusion_release_lock(jsonb)', 'get_fusion_input(text, timestamptz, timestamptz)',
    'apply_fusion_result(text, jsonb)', 'subscriber_upsert(text, text, text, text[], text, text, boolean)', 'subscribers_for(text[], text[])',
    'event_json(uuid, boolean)', 'close_event(uuid, text)'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
  -- Signed-in staff (roles checked inside each function).
  foreach f in array array[
    'get_events(timestamptz, timestamptz, text, int)', 'get_event(uuid)', 'get_inbox(text, text, timestamptz, timestamptz, int)',
    'get_report(uuid)', 'review_report(uuid, text, text)', 'confirm_event(uuid, int)', 'mark_noise(uuid)', 'reject_event(uuid)',
    'approve_alert(uuid)', 'cancel_alert(uuid)', 'compose_alert(uuid, int, text[], jsonb, text[])',
    'get_map_layer(uuid, timestamptz, timestamptz)', 'get_sensors()', 'get_alerts(int)', 'update_alert_rules(jsonb)', 'get_summary()',
    'get_notifications(boolean, int)', 'mark_notification_read(uuid)', 'ai_feedback(uuid, text, text)',
    'admin_set_device_key(text, text)', 'set_user_role(text, text)', 'reset_simulation()'
  ] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated, service_role', f);
  end loop;
  execute 'grant execute on function public.get_public_feed(text) to anon, authenticated, service_role';
end $$;
