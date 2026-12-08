-- Danger alerts are delivered ONLINE (all HTTPS / TLS):
--   1. push through the Expo Push API (push_queue → push-dispatch), high priority, Android channel danger_alerts;
--   2. Supabase Realtime: the app subscribes to public.active_alerts (RLS decides who sees which row);
--   3. HTTPS check: the Edge Function alerts-active (active_danger_alerts_for), on start, resume, reconnect, every 30 s.
-- The app dedupes by alert id. Outgoing alert SMS are off unless SMS_ALERTS_ENABLED=true (checked in the functions);
-- exercises never use SMS.

-- ── Who may receive what ────────────────────────────────────────────────────
-- Test accounts: phones in SMS_TEST_NUMBERS / SMS_DEMO_NUMBERS (set by register-device and alerts-active, which know
-- the phone). No client access at all: a citizen cannot flag himself as a tester.
create table if not exists public.test_accounts (
  user_id uuid primary key references auth.users(id) on delete cascade,
  updated_at timestamptz not null default now()
);
alter table public.test_accounts enable row level security;
revoke all on public.test_accounts from anon, authenticated;
grant all on public.test_accounts to service_role;

create or replace function public.is_test_user(p_user uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select p_user is not null and (exists (select 1 from public.test_accounts t where t.user_id = p_user)
    or exists (select 1 from public.devices d where d.user_id = p_user and d.active and d.is_test))
$$;
revoke all on function public.is_test_user(uuid) from public, anon, authenticated;
grant execute on function public.is_test_user(uuid) to service_role;

-- Exercise → test accounts only. Real → the alert's zones ('all', the profile's zones or home, a device's zone).
create or replace function public.user_can_receive_danger_alert(p_user uuid, p_exercise boolean, p_zones text[]) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select p_user is not null and case
    when p_exercise then public.is_test_user(p_user)
    else ('all' = any (p_zones)
          or exists (select 1 from public.profiles p where p.user_id = p_user and p.deleted_at is null
                       and (coalesce(p.alert_zones, '{}') && p_zones or p.home_neighbourhood = any (p_zones)))
          or exists (select 1 from public.devices d where d.user_id = p_user and d.active and d.neighbourhood = any (p_zones)))
  end
$$;
revoke all on function public.user_can_receive_danger_alert(uuid, boolean, text[]) from public, anon, authenticated;
grant execute on function public.user_can_receive_danger_alert(uuid, boolean, text[]) to service_role;

-- For RLS (and so for Realtime, which applies the subscriber's RLS to every change).
create or replace function public.can_receive_danger_alert(p_exercise boolean, p_zones text[]) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select public.user_can_receive_danger_alert(auth.uid(), p_exercise, p_zones)
$$;
revoke all on function public.can_receive_danger_alert(boolean, text[]) from public, anon;
grant execute on function public.can_receive_danger_alert(boolean, text[]) to authenticated, service_role;

-- ── active_alerts: what the app shows, streamed by Realtime ────────────────
create table if not exists public.active_alerts (
  alert_id uuid primary key references public.alerts(id) on delete cascade,
  is_exercise boolean not null,
  -- A real rules alert while ALERTS_LIVE is off: test accounts only (same rule as the SMS adapter's test numbers).
  test_only boolean not null default false,
  zones text[] not null,
  level int not null,
  payload jsonb not null,                      -- the same danger payload as the push data
  status text not null default 'active' check (status in ('active', 'cancelled')),
  expires_at timestamptz not null,
  cancelled_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists active_alerts_created_idx on public.active_alerts (created_at desc);
alter table public.active_alerts enable row level security;
drop policy if exists recipient_read on public.active_alerts;
-- Rows of the last day only; the app also checks status and expires_at. An "all clear" is an UPDATE of the same row,
-- so the policy does not filter on status (the recipient must see the cancellation).
create policy recipient_read on public.active_alerts for select to authenticated
  using (created_at > now() - interval '1 day' and public.can_receive_danger_alert(is_exercise or test_only, zones));
revoke all on public.active_alerts from anon;
grant select on public.active_alerts to authenticated;
grant all on public.active_alerts to service_role;
do $$
begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'active_alerts') then
    alter publication supabase_realtime add table public.active_alerts;
  end if;
end $$;

-- ── alert_deliveries: one row per recipient account, with the path(s) that reached it ──
-- Accounts without a push token (no FCM in the build) still get the alert in-app (Realtime / HTTPS), so the row is
-- keyed by user; device_id is the phone that answered. The table is new and empty (no danger alert sent yet).
do $$ begin
  if exists (select 1 from public.alert_deliveries) then raise exception 'alert_deliveries is not empty: migrate its rows first'; end if;
end $$;
alter table public.alert_deliveries add column if not exists user_id uuid not null references auth.users(id) on delete cascade;
alter table public.alert_deliveries alter column device_id drop not null;
alter table public.alert_deliveries drop constraint if exists alert_deliveries_alert_id_device_id_key;
alter table public.alert_deliveries drop constraint if exists alert_deliveries_alert_user_key;
alter table public.alert_deliveries add constraint alert_deliveries_alert_user_key unique (alert_id, user_id);
alter table public.alert_deliveries add column if not exists push_sent_at timestamptz;      -- push queued for this account
alter table public.alert_deliveries add column if not exists via_push_at timestamptz;      -- the app got it by push
alter table public.alert_deliveries add column if not exists via_realtime_at timestamptz;  -- … by Realtime
alter table public.alert_deliveries add column if not exists via_https_at timestamptz;     -- … by the HTTPS check
alter table public.alert_deliveries add column if not exists first_via text check (first_via in ('push', 'realtime', 'https'));

create or replace function public.guard_exercise_delivery() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if public.alert_restricted(new.alert_id)
     and not (public.is_test_user(new.user_id)
              and (new.device_id is null or coalesce((select d.is_test from public.devices d where d.id = new.device_id), false))) then
    raise exception 'exercise alert % cannot be delivered to account % (not a test account)', new.alert_id, new.user_id
      using errcode = '42501';
  end if;
  return new;
end $$;
drop trigger if exists alert_deliveries_exercise_guard on public.alert_deliveries;
create trigger alert_deliveries_exercise_guard before insert or update of alert_id, device_id, user_id on public.alert_deliveries
  for each row execute function public.guard_exercise_delivery();

-- ── Fan-out ────────────────────────────────────────────────────────────────
-- Always: the active_alerts row (Realtime + HTTPS check). p_push: also queue the Expo push for every target device
-- (exercise or p_test_only: test devices only; real: devices of accounts in the zones).
drop function if exists public.danger_alert_fanout(uuid, jsonb, boolean);
create function public.danger_alert_fanout(p_alert_id uuid, p_payload jsonb, p_push boolean default true, p_test_only boolean default false) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare a public.alerts; d record; v_note uuid; v_lang text; v_title text; v_body text; v_devices int := 0; v_users int := 0; v_last_user uuid;
  v_restricted boolean;
begin
  select * into a from public.alerts where id = p_alert_id;
  if not found or a.expires_at is null then raise exception 'not an online danger alert'; end if;
  v_restricted := a.exercise or p_test_only;
  insert into public.active_alerts (alert_id, is_exercise, test_only, zones, level, payload, expires_at)
  values (a.id, a.exercise, p_test_only and not a.exercise, a.zones, coalesce(a.level, (p_payload ->> 'level')::int, 3), p_payload, a.expires_at)
  on conflict (alert_id) do update set payload = excluded.payload, zones = excluded.zones, expires_at = excluded.expires_at, updated_at = now();
  if p_push then
    for d in
      select dv.id, dv.user_id, coalesce(dv.language, p.preferred_language, 'en') as lang
        from public.devices dv left join public.profiles p on p.user_id = dv.user_id
       where dv.active and dv.user_id is not null
         and (case when v_restricted then dv.is_test else public.user_can_receive_danger_alert(dv.user_id, false, a.zones) end)
       order by dv.user_id
    loop
      v_lang := case when d.lang = 'fr' then 'fr' else 'en' end;
      v_title := left(coalesce(p_payload -> 'title' ->> v_lang, p_payload -> 'title' ->> 'en', 'Fako Watch'), 120);
      v_body := left(coalesce(p_payload -> 'body' ->> v_lang, p_payload -> 'body' ->> 'en', ''), 500);
      if v_last_user is distinct from d.user_id then
        insert into public.user_notifications (user_id, type, language, title, body, event_id, data, provenance)
        values (d.user_id, 'danger_alert', v_lang, v_title, v_body, a.event_id, p_payload, case when a.exercise then 'simulator' else 'device' end)
        returning id into v_note;
        insert into public.alert_deliveries (alert_id, user_id, device_id, push_sent_at) values (a.id, d.user_id, d.id, now())
        on conflict (alert_id, user_id) do update set push_sent_at = coalesce(public.alert_deliveries.push_sent_at, now());
        v_users := v_users + 1; v_last_user := d.user_id;
      end if;
      insert into public.push_queue (device_id, user_notification_id, title, body, data, provenance)
      values (d.id, v_note, v_title, left(v_body, 400), p_payload || jsonb_build_object('notification_id', v_note, 'alarm', true),
              case when a.exercise then 'simulator' else 'device' end);
      v_devices := v_devices + 1;
    end loop;
    if v_devices > 0 then perform public.request_push_dispatch(); end if;
  end if;
  update public.alerts set recipients = coalesce(recipients, 0) + v_devices where id = a.id;
  return jsonb_build_object('users', v_users, 'devices', v_devices, 'inApp', true);
end $$;
revoke all on function public.danger_alert_fanout(uuid, jsonb, boolean, boolean) from public, anon, authenticated;
grant execute on function public.danger_alert_fanout(uuid, jsonb, boolean, boolean) to service_role;

-- Restricted = exercise, or a real alert sent while ALERTS_LIVE was off: test accounts only, everywhere.
create or replace function public.alert_restricted(p_alert uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((select a.exercise from public.alerts a where a.id = p_alert), false)
      or coalesce((select aa.test_only from public.active_alerts aa where aa.alert_id = p_alert), false)
$$;
revoke all on function public.alert_restricted(uuid) from public, anon, authenticated;

-- "All clear": the active_alerts row turns 'cancelled' (Realtime UPDATE + HTTPS check) and every device of an account
-- that got the alert receives a danger_alert_cancel push (stops an alarm still ringing).
create or replace function public.danger_alert_cancel_fanout(p_alert_id uuid, p_by uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare a public.alerts; d record; v_note uuid; v_n int := 0; v_title text; v_body text; v_last_user uuid;
begin
  update public.alerts set status = 'cancelled', cancelled_at = now(), cancelled_by = p_by
   where id = p_alert_id and expires_at is not null and status in ('queued', 'sent') returning * into a;
  if not found then raise exception 'this danger alert is not active'; end if;
  update public.active_alerts set status = 'cancelled', cancelled_at = now(), updated_at = now() where alert_id = a.id;
  for d in
    select dv.id as device_id, dv.user_id, coalesce(dv.language, 'en') as lang
      from public.alert_deliveries ad join public.devices dv on dv.user_id = ad.user_id
     where ad.alert_id = a.id and dv.active and (not public.alert_restricted(a.id) or dv.is_test) order by dv.user_id
  loop
    v_title := case when d.lang = 'fr' then (case when a.exercise then '[EXERCICE] ' else '' end) || 'Fin d''alerte'
                    else (case when a.exercise then '[EXERCISE] ' else '' end) || 'All clear' end;
    v_body := case when d.lang = 'fr' then 'L''alerte de danger est levée. Suivez les consignes de la protection civile.'
                   else 'The danger alert has been lifted. Follow civil protection advice.' end;
    if v_last_user is distinct from d.user_id then
      insert into public.user_notifications (user_id, type, language, title, body, event_id, data, provenance)
      values (d.user_id, 'danger_alert_cancel', case when d.lang = 'fr' then 'fr' else 'en' end, v_title, v_body, a.event_id,
              jsonb_build_object('type', 'danger_alert_cancel', 'alert_id', a.id), case when a.exercise then 'simulator' else 'device' end)
      returning id into v_note;
      v_last_user := d.user_id;
    end if;
    insert into public.push_queue (device_id, user_notification_id, title, body, data, provenance)
    values (d.device_id, v_note, v_title, v_body, jsonb_build_object('type', 'danger_alert_cancel', 'alert_id', a.id, 'notification_id', v_note),
            case when a.exercise then 'simulator' else 'device' end);
    v_n := v_n + 1;
  end loop;
  update public.alert_deliveries set cancel_sent_at = now() where alert_id = a.id;
  if v_n > 0 then perform public.request_push_dispatch(); end if;
  return jsonb_build_object('alertId', a.id, 'devices', v_n, 'inApp', true);
end $$;
revoke all on function public.danger_alert_cancel_fanout(uuid, uuid) from public, anon, authenticated;
grant execute on function public.danger_alert_cancel_fanout(uuid, uuid) to service_role;

-- ── Acks from the app (alert-ack) ──────────────────────────────────────────
-- Statuses only move forward; each timestamp is set once; p_via records which online path(s) reached the phone.
drop function if exists public.record_alert_ack(uuid, uuid, text);
create or replace function public.record_alert_ack(p_alert uuid, p_user uuid, p_device uuid, p_status text, p_via text default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare a public.alerts; v public.alert_deliveries; rank_new int; rank_old int;
begin
  if p_status not in ('delivered', 'opened', 'stopped', 'acknowledged_safe') then raise exception 'unknown status %', p_status; end if;
  if p_via is not null and p_via not in ('push', 'realtime', 'https') then raise exception 'unknown path %', p_via; end if;
  select * into a from public.alerts where id = p_alert and expires_at is not null;
  if not found then raise exception 'not a danger alert' using errcode = 'P0002'; end if;
  if not exists (select 1 from public.alert_deliveries where alert_id = p_alert and user_id = p_user)
     and not public.user_can_receive_danger_alert(p_user, public.alert_restricted(a.id), a.zones) then
    raise exception 'this account is not a recipient of this alert' using errcode = '42501';
  end if;
  insert into public.alert_deliveries (alert_id, user_id, device_id) values (p_alert, p_user, p_device) on conflict (alert_id, user_id) do nothing;
  select * into v from public.alert_deliveries where alert_id = p_alert and user_id = p_user for update;
  rank_new := array_position(array['sent', 'delivered', 'opened', 'stopped', 'acknowledged_safe'], p_status);
  rank_old := array_position(array['sent', 'delivered', 'opened', 'stopped', 'acknowledged_safe'], v.status);
  update public.alert_deliveries set
    device_id = coalesce(p_device, device_id),
    status = case when rank_new > rank_old then p_status else status end,
    delivered_at = coalesce(delivered_at, now()),
    opened_at = case when p_status in ('opened', 'stopped', 'acknowledged_safe') then coalesce(opened_at, now()) else opened_at end,
    stopped_at = case when p_status in ('stopped', 'acknowledged_safe') then coalesce(stopped_at, now()) else stopped_at end,
    acknowledged_at = case when p_status = 'acknowledged_safe' then coalesce(acknowledged_at, now()) else acknowledged_at end,
    via_push_at = case when p_via = 'push' then coalesce(via_push_at, now()) else via_push_at end,
    via_realtime_at = case when p_via = 'realtime' then coalesce(via_realtime_at, now()) else via_realtime_at end,
    via_https_at = case when p_via = 'https' then coalesce(via_https_at, now()) else via_https_at end,
    first_via = coalesce(first_via, p_via)
  where id = v.id returning * into v;
  return to_jsonb(v);
end $$;
revoke all on function public.record_alert_ack(uuid, uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function public.record_alert_ack(uuid, uuid, uuid, text, text) to service_role;

-- ── HTTPS check (alerts-active) ─────────────────────────────────────────────
-- Active, unexpired alerts this account may receive and has not answered "I'm safe" to, and the ones cancelled in
-- the last 2 h (so a phone that missed the all clear stops ringing).
create or replace function public.active_danger_alerts_for(p_user uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'alerts', coalesce((select jsonb_agg(aa.payload order by aa.created_at desc) from public.active_alerts aa
       where aa.status = 'active' and aa.expires_at > now() and public.user_can_receive_danger_alert(p_user, aa.is_exercise or aa.test_only, aa.zones)
         and not exists (select 1 from public.alert_deliveries d where d.alert_id = aa.alert_id and d.user_id = p_user and d.acknowledged_at is not null)), '[]'::jsonb),
    'cancelled', coalesce((select jsonb_agg(aa.alert_id) from public.active_alerts aa
       where aa.status = 'cancelled' and aa.cancelled_at > now() - interval '2 hours'
         and public.user_can_receive_danger_alert(p_user, aa.is_exercise or aa.test_only, aa.zones)), '[]'::jsonb),
    'serverTime', public.iso(now()))
$$;
revoke all on function public.active_danger_alerts_for(uuid) from public, anon, authenticated;
grant execute on function public.active_danger_alerts_for(uuid) to service_role;

-- Same answer for the signed-in caller (kept for older app builds that call the RPC).
create or replace function public.get_active_danger_alerts() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null then raise exception 'sign in required' using errcode = '42501'; end if;
  return public.active_danger_alerts_for(auth.uid());
end $$;
revoke all on function public.get_active_danger_alerts() from public, anon;
grant execute on function public.get_active_danger_alerts() to authenticated;

-- ── Admin: per-channel stats and the target count for the confirmation dialog ──
create or replace function public.danger_delivery_stats(p_alert uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'recipients', count(d.id),
    'pushTargets', count(d.id) filter (where d.push_sent_at is not null),
    'pushSent', (select count(*) from public.push_queue q where q.data ->> 'type' = 'danger_alert' and q.data ->> 'alert_id' = p_alert::text and q.status = 'sent'),
    'pushMocked', (select count(*) from public.push_queue q where q.data ->> 'type' = 'danger_alert' and q.data ->> 'alert_id' = p_alert::text and q.status = 'mocked'),
    'pushFailed', (select count(*) from public.push_queue q where q.data ->> 'type' = 'danger_alert' and q.data ->> 'alert_id' = p_alert::text and q.status in ('failed', 'skipped')),
    'pushPending', (select count(*) from public.push_queue q where q.data ->> 'type' = 'danger_alert' and q.data ->> 'alert_id' = p_alert::text and q.status in ('pending', 'sending')),
    'delivered', count(d.id) filter (where d.delivered_at is not null),
    'viaPush', count(d.id) filter (where d.via_push_at is not null),
    'viaRealtime', count(d.id) filter (where d.via_realtime_at is not null),
    'viaHttps', count(d.id) filter (where d.via_https_at is not null),
    'opened', count(d.id) filter (where d.opened_at is not null),
    'stopped', count(d.id) filter (where d.stopped_at is not null),
    'safe', count(d.id) filter (where d.acknowledged_at is not null),
    'sms', (select count(*) from public.outbox o where o.alert_id = p_alert and o.channel = 'sms'))
  from public.alert_deliveries d where d.alert_id = p_alert
$$;
revoke all on function public.danger_delivery_stats(uuid) from public, anon, authenticated;
grant execute on function public.danger_delivery_stats(uuid) to service_role;

create or replace function public.count_danger_targets(p_zones text[], p_exercise boolean) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public.require_role(array['admin', 'analyst']);
  return jsonb_build_object(
    'devices', (select count(*) from public.devices dv where dv.active
                  and (case when p_exercise then dv.is_test else public.user_can_receive_danger_alert(dv.user_id, false, p_zones) end)),
    'accounts', case when p_exercise
                  then (select count(*) from (select t.user_id from public.test_accounts t union select dv.user_id from public.devices dv where dv.active and dv.is_test) x)
                  else (select count(*) from public.profiles p where p.deleted_at is null and public.user_can_receive_danger_alert(p.user_id, false, p_zones)) end);
end $$;
revoke all on function public.count_danger_targets(text[], boolean) from public, anon;
grant execute on function public.count_danger_targets(text[], boolean) to authenticated;

-- get_recommendations / get_alerts: same as 20261208170000, deliveries now per channel (danger_delivery_stats).
create or replace function public.get_recommendations(p_limit int default 20) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public.require_role(array['admin', 'analyst']);
  return coalesce((select jsonb_agg(jsonb_build_object(
      'id', r.id, 'eventId', r.event_id, 'eventCode', e.code, 'runId', r.run_id, 'isExercise', r.is_exercise, 'status', r.status, 'mode', r.mode,
      'criteria', public.recommendation_criteria(r.event_id), 'criteriaSnapshot', r.criteria_snapshot, 'conclusion', r.conclusion, 'draft', r.draft,
      'analystConfirmed', (e.analyst_override and e.status = 'confirmed'), 'eventStatus', e.status, 'level', e.level, 'confidence', e.confidence,
      'originTime', public.iso(e.origin_time), 'lat', e.lat, 'lon', e.lon, 'radiusKm', e.radius_km, 'zones', to_jsonb(e.affected_zones),
      'sources', jsonb_build_object('stations', e.station_count, 'seismoscopes', e.seismoscope_count, 'reports', e.linked_report_count,
        'seismoscopeProvenance', (select jsonb_agg(distinct x.provenance) from public.event_links l join public.seismoscope_readings x on x.id = l.source_id
                                  where l.event_id = e.id and l.source_type = 'seismoscope')),
      'analyses', (select coalesce(jsonb_agg(jsonb_build_object('seq', a.seq, 'confidence', a.engine_confidence, 'level', a.level, 'verdict', a.verdict,
                     'summary', a.summary, 'flags', a.flags, 'source', a.source, 'template', a.is_template, 'at', public.iso(a.created_at)) order by a.seq), '[]'::jsonb)
                   from (select * from public.ai_analyses where event_id = r.event_id order by seq desc limit 6) a),
      'alertId', r.alert_id, 'dismissReason', r.dismiss_reason, 'decidedAt', public.iso(r.decided_at),
      'decidedBy', (select u.email from auth.users u where u.id = r.decided_by), 'createdAt', public.iso(r.created_at), 'updatedAt', public.iso(r.updated_at),
      'alert', (select jsonb_build_object('id', al.id, 'status', al.status, 'sentAt', public.iso(al.sent_at), 'expiresAt', public.iso(al.expires_at),
                  'cancelledAt', public.iso(al.cancelled_at), 'channels', to_jsonb(al.channels), 'zones', to_jsonb(al.zones), 'exercise', al.exercise,
                  'deliveries', public.danger_delivery_stats(al.id))
                 from public.alerts al where al.id = r.alert_id)
    ) order by r.created_at desc)
    from (select * from public.alert_recommendations order by created_at desc limit greatest(1, least(p_limit, 100))) r
    join public.events e on e.id = r.event_id), '[]'::jsonb);
end $$;
revoke all on function public.get_recommendations(int) from public, anon;
grant execute on function public.get_recommendations(int) to authenticated;

create or replace function public.get_alerts(p_limit int default 50) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public.require_role(array['admin','analyst','responder']);
  return jsonb_build_object(
    'alerts', coalesce((select jsonb_agg(jsonb_build_object(
        'id', a.id, 'eventId', a.event_id, 'eventCode', e.code, 'kind', a.kind, 'level', a.level, 'confidence', a.confidence,
        'zones', to_jsonb(a.zones), 'channels', to_jsonb(a.channels), 'messages', a.messages, 'status', a.status, 'auto', a.auto,
        'approvedAt', public.iso(a.approved_at), 'sentAt', public.iso(a.sent_at), 'recipients', a.recipients, 'delivered', a.delivered,
        'createdAt', public.iso(a.created_at), 'provenance', a.provenance,
        'severity', a.severity, 'demo', a.demo, 'exercise', a.exercise, 'expiresAt', public.iso(a.expires_at), 'cancelledAt', public.iso(a.cancelled_at),
        'recommendationId', a.recommendation_id, 'online', a.expires_at is not null,
        'deliveries', case when a.expires_at is not null then public.danger_delivery_stats(a.id) end,
        'decisions', coalesce((select jsonb_agg(jsonb_build_object(
            'decision', d.decision, 'actorRole', d.actor_role,
            'actorEmail', case when public.is_staff() then (select u.email from auth.users u where u.id = d.actor_id) end,
            'at', public.iso(d.created_at), 'note', d.note) order by d.created_at)
          from public.alert_decisions d where d.alert_id = a.id), '[]'::jsonb),
        'smsDelivered', (select count(*) from public.outbox o where o.alert_id = a.id and o.channel = 'sms' and o.delivery_status = 'Success'),
        'smsFailed', (select count(*) from public.outbox o where o.alert_id = a.id and o.channel = 'sms'
                        and (o.status = 'failed' or o.delivery_status in ('Failed','Rejected'))))
        order by a.created_at desc)
      from (select * from public.alerts order by created_at desc limit p_limit) a left join public.events e on e.id = a.event_id), '[]'),
    'rule', (select to_jsonb(r) - 'updated_by' from public.alert_rules r where r.active order by r.updated_at desc limit 1),
    'outbox', case when public.is_staff() then coalesce((select jsonb_agg(jsonb_build_object('id', o.id, 'channel', o.channel, 'to', o.to_masked,
        'status', o.status, 'provider', o.provider, 'reason', o.reason, 'alertId', o.alert_id, 'body', o.body, 'createdAt', public.iso(o.created_at),
        'deliveryStatus', o.delivery_status, 'deliveryDetail', o.delivery_detail, 'deliveryUpdatedAt', public.iso(o.delivery_updated_at))
        order by o.created_at desc) from (select * from public.outbox order by created_at desc limit 100) o), '[]') else '[]'::jsonb end
  );
end $$;

-- The push guard of 20261208170100 now also covers real alerts restricted to test accounts (ALERTS_LIVE off).
create or replace function public.guard_exercise_push() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_alert text := new.data ->> 'alert_id';
begin
  if coalesce(new.data ->> 'type', '') in ('danger_alert', 'danger_alert_cancel')
     and ((v_alert ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' and public.alert_restricted(v_alert::uuid))
          or coalesce(new.data ->> 'is_exercise', 'false') = 'true')
     and not coalesce((select d.is_test from public.devices d where d.id = new.device_id), false) then
    raise exception 'restricted danger push refused for device % (not a test device)', new.device_id using errcode = '42501';
  end if;
  return new;
end $$;
