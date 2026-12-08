-- Triggers and scheduled jobs.
--   • Every insert of readings or reports asks fusion-run to re-correlate the affected time window (pg_net).
--   • pg_cron runs fusion every 10 s while data is arriving, sensor-health every minute, swarm-watch hourly.
--   • An alert that becomes 'queued' (automatic, approved or composed) is handed to send-alert.
--   • Visible volcanic signs always notify an analyst; sign clusters and suspicious report bursts too (INN-02).
-- Anomaly messages never say "eruption" or "prediction": they describe what was observed.

-- ── Fusion on insert ────────────────────────────────────────────────────────
create or replace function public.on_readings_inserted() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_from timestamptz; v_to timestamptz;
begin
  if tg_table_name = 'seismic_readings' then
    select min(p_arrival), max(p_arrival) into v_from, v_to from new_rows;
  elsif tg_table_name = 'seismoscope_readings' then
    select min(measured_at), max(measured_at) into v_from, v_to from new_rows;
  else
    select min(felt_at), max(felt_at) into v_from, v_to from new_rows;
  end if;
  if v_from is not null then
    perform public.request_fusion(v_from - interval '15 minutes', v_to + interval '15 minutes', 'insert:' || tg_table_name);
  end if;
  return null;
end $$;

create trigger seismic_readings_fusion after insert on public.seismic_readings
  referencing new table as new_rows for each statement execute function public.on_readings_inserted();
create trigger seismoscope_readings_fusion after insert on public.seismoscope_readings
  referencing new table as new_rows for each statement execute function public.on_readings_inserted();
create trigger reports_fusion after insert on public.reports
  referencing new table as new_rows for each statement execute function public.on_readings_inserted();

-- ── Report notifications (visible signs, sign clusters, suspicious bursts) ──
create or replace function public.on_report_inserted() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_zone text := coalesce(new.neighbourhood, 'other'); v_n int; v_young int; v_signs text;
begin
  if cardinality(new.visible_signs) > 0 and new.status <> 'rejected' then
    v_signs := replace(array_to_string(new.visible_signs, ', '), '_', ' ');
    insert into public.notifications (kind, severity, title, body, report_id, dedupe_key, provenance)
    values ('visible_signs', 'warning', 'Visible signs reported: ' || v_signs,
            'A ' || new.channel || ' report from ' || v_zone || ' mentions ' || v_signs || '. Review it, whatever the score.',
            new.id, 'signs:' || new.id, new.provenance)
    on conflict (dedupe_key) do nothing;

    -- Volcanic sign cluster: 3 or more different people report gas or ash in one zone within 1 hour.
    select count(distinct reporter_id) into v_n from public.reports
     where neighbourhood is not distinct from new.neighbourhood and felt_at > new.felt_at - interval '1 hour'
       and visible_signs && array['gas_smoke','ash_dust'] and status <> 'rejected';
    if v_n >= 3 then
      insert into public.notifications (kind, severity, title, body, dedupe_key, provenance)
      values ('sign_cluster', 'critical', 'Gas or ash reported by ' || v_n || ' people in ' || v_zone,
              v_n || ' different people reported gas or ash in ' || v_zone || ' within one hour. This is an observation to check, not a forecast.',
              'cluster:' || v_zone || ':' || to_char(date_trunc('hour', new.felt_at), 'YYYYMMDDHH24'), new.provenance)
      on conflict (dedupe_key) do nothing;
    end if;
  end if;

  -- Suspicious burst: 10+ reports in one zone within 10 minutes, half from reporters created in the last 24 h,
  -- and no station reading in the last 10 minutes → weight 0 until an analyst reviews (INN-02).
  select count(*), count(*) filter (where p.created_at > now() - interval '24 hours') into v_n, v_young
    from public.reports r join public.reporters p on p.id = r.reporter_id
   where r.neighbourhood is not distinct from new.neighbourhood and r.felt_at between new.felt_at - interval '10 minutes' and new.felt_at
     and r.status not in ('duplicate','rejected');
  if v_n >= 10 and v_young * 2 >= v_n
     and not exists (select 1 from public.seismic_readings where p_arrival between new.felt_at - interval '10 minutes' and new.felt_at + interval '2 minutes') then
    update public.reports r set flags = array_append(array_remove(r.flags, 'suspicious_burst'), 'suspicious_burst'), weight = 0, base_weight = 0,
           status = case when r.status in ('pending','linked') then 'review' else r.status end,
           validation_checks = r.validation_checks || jsonb_build_array(jsonb_build_object('ok', false, 'text', 'Part of a suspicious burst (many new accounts, no instrument): weight 0 until reviewed.')),
           checks = r.checks || jsonb_build_array(jsonb_build_object('ok', false, 'text', 'Part of a suspicious burst (many new accounts, no instrument): weight 0 until reviewed.'))
     where r.neighbourhood is not distinct from new.neighbourhood and r.felt_at between new.felt_at - interval '10 minutes' and new.felt_at
       and not ('suspicious_burst' = any (r.flags)) and not r.analyst_reviewed;
    insert into public.notifications (kind, severity, title, body, dedupe_key, provenance)
    values ('suspicious_burst', 'warning', 'Suspicious burst of reports in ' || v_zone,
            v_n || ' reports in 10 minutes, ' || v_young || ' from new accounts, and no instrument detection. Their weight is 0 until reviewed.',
            'burst:' || v_zone || ':' || to_char(date_trunc('hour', new.felt_at), 'YYYYMMDDHH24'), new.provenance)
    on conflict (dedupe_key) do nothing;
  end if;

  update public.reporters set reports_count = reports_count + 1 where id = new.reporter_id;
  return null;
end $$;

create trigger reports_notify after insert on public.reports for each row execute function public.on_report_inserted();

-- ── Alerts: queued → send-alert ─────────────────────────────────────────────
create or replace function public.on_alert_queued() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.status = 'queued' and (tg_op = 'INSERT' or old.status is distinct from 'queued') then
    perform public.call_function('send-alert', jsonb_build_object('alertId', new.id));
  end if;
  return null;
end $$;

create trigger alerts_send after insert or update of status on public.alerts for each row execute function public.on_alert_queued();

-- ── Scheduled jobs ──────────────────────────────────────────────────────────
-- Fusion tick: only while data has arrived in the last 2 hours (no calls when the mountain is quiet).
create or replace function public.fusion_tick() returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if exists (select 1 from public.seismic_readings where received_at > now() - interval '2 hours')
     or exists (select 1 from public.seismoscope_readings where received_at > now() - interval '2 hours')
     or exists (select 1 from public.reports where received_at > now() - interval '2 hours') then
    perform public.request_fusion(now() - interval '2 hours', now() + interval '5 minutes', 'cron');
  end if;
end $$;

-- Sensor health (RES-04): stale after 3 min without a heartbeat or reading, offline after 10 min.
create or replace function public.sensor_health() returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_changed int; v_gap text[];
begin
  with upd as (
    update public.sensors s set status = x.next
      from (select id, case when last_seen is null or last_seen < now() - interval '10 minutes' then 'offline'
                            when last_seen < now() - interval '3 minutes' then 'stale' else 'online' end as next
              from public.sensors where provenance <> 'real_xb_2005_2007') x
     where s.id = x.id and s.status is distinct from x.next
    returning s.id, s.code, s.status, s.provenance)
  , notes as (
    insert into public.notifications (kind, severity, title, body, sensor_id, dedupe_key, provenance)
    select 'sensor_offline', 'warning', code || ' is offline', code || ' has sent nothing for 10 minutes.', id,
           'offline:' || code || ':' || to_char(date_trunc('hour', now()), 'YYYYMMDDHH24'), provenance
      from upd where status = 'offline'
    on conflict (dedupe_key) do nothing
    returning 1)
  select count(*) into v_changed from upd;

  select array_agg(code order by code) into v_gap from public.sensors
   where type = 'station' and status <> 'online' and provenance <> 'real_xb_2005_2007' and last_seen is not null;
  if v_gap is not null then
    insert into public.notifications (kind, severity, title, body, dedupe_key, provenance)
    values ('coverage_gap', 'info', 'Coverage gap: ' || array_to_string(v_gap, ', '),
            'Events near these stations are marked provisional until they are back online.',
            'gap:' || to_char(date_trunc('hour', now()), 'YYYYMMDDHH24'), 'device')
    on conflict (dedupe_key) do nothing;
  end if;
  if v_changed > 0 then perform public.request_fusion(now() - interval '1 hour', now() + interval '5 minutes', 'sensor_health'); end if;
  return jsonb_build_object('changed', v_changed, 'coverageGap', to_jsonb(coalesce(v_gap, '{}')));
end $$;

-- Swarm watch (INN-02): located events in the last hour against the 7-day hourly baseline.
create or replace function public.swarm_watch() returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_now int; v_sum numeric; v_sumsq numeric; v_mean numeric; v_sd numeric; v_factor numeric;
begin
  select coalesce(swarm_factor, 3) into v_factor from public.alert_rules where active order by updated_at desc limit 1;
  select count(*) into v_now from public.events
   where origin_time > now() - interval '1 hour' and lat is not null and status in ('confirmed','unverified');
  select coalesce(sum(c), 0), coalesce(sum(c * c), 0) into v_sum, v_sumsq from (
    select count(*) c from public.events
     where origin_time between now() - interval '7 days 1 hour' and now() - interval '1 hour' and lat is not null and status in ('confirmed','unverified')
     group by date_trunc('hour', origin_time)) h;
  v_mean := v_sum / 168.0;
  v_sd := sqrt(greatest(v_sumsq / 168.0 - v_mean * v_mean, 0));
  if v_now >= 5 and v_now >= v_mean + coalesce(v_factor, 3) * v_sd then
    insert into public.notifications (kind, severity, title, body, dedupe_key)
    values ('rate_anomaly', 'warning', 'Unusual number of small tremors',
            v_now || ' located events in the last hour; the 7-day average is ' || round(v_mean, 2) || ' per hour. '
            || 'This is an early warning signal for the analyst, not a forecast.',
            'swarm:' || to_char(date_trunc('hour', now()), 'YYYYMMDDHH24'))
    on conflict (dedupe_key) do nothing;
  end if;
  return jsonb_build_object('lastHour', v_now, 'mean', round(v_mean, 3), 'sd', round(v_sd, 3));
end $$;

do $$
declare f text;
begin
  foreach f in array array['on_readings_inserted()', 'on_report_inserted()', 'on_alert_queued()', 'fusion_tick()', 'sensor_health()', 'swarm_watch()'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;

select cron.schedule('fako-fusion-tick', '10 seconds', 'select public.fusion_tick()');
select cron.schedule('fako-sensor-health', '* * * * *', 'select public.sensor_health()');
select cron.schedule('fako-swarm-watch', '5 * * * *', 'select public.swarm_watch()');
