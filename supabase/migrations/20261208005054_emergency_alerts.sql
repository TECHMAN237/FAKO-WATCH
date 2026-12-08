-- Emergency alerts: critical proposals, administrator approval with an audit trail, SMS delivery tracking,
-- emergency push sound, DEMO test alerts and SMS alert opt-in from the citizen app.
--   • Critical = kind 'alert', level ≥ alert_rules.critical_level (5, the top of the 1–5 scale; the brief's "5–6"
--     maps to 5) and confidence ≥ alert_rules.critical_confidence (90). A critical alert is never sent
--     automatically: it waits for approval, and only an administrator can approve it.
--   • Every proposal and decision is written to alert_decisions (who, role, when, what).
--   • DEMO alerts (alerts.demo) never enter the public path: they can't be queued or approved, never reach
--     app_messages, and only go to test numbers and test devices (test-emergency-alert).
-- Backward compatible: new nullable/defaulted columns; approve_alert, cancel_alert and get_alerts keep their
-- signatures and outputs (get_alerts only gains fields).

-- ── Columns ─────────────────────────────────────────────────────────────────
alter table public.alerts
  add column if not exists severity text not null default 'normal' check (severity in ('normal','critical')),
  add column if not exists demo boolean not null default false,
  add column if not exists idempotency_key text unique;
alter table public.alert_rules
  add column if not exists critical_level int not null default 5 check (critical_level between 1 and 5),
  add column if not exists critical_confidence int not null default 90 check (critical_confidence between 0 and 100);
alter table public.outbox
  add column if not exists provider_message_id text,
  add column if not exists delivery_status text,
  add column if not exists delivery_detail text,
  add column if not exists delivery_updated_at timestamptz;
create index if not exists outbox_provider_message_idx on public.outbox (provider_message_id) where provider_message_id is not null;

alter table public.profiles add column if not exists sms_alerts boolean not null default false;

alter table public.user_notifications drop constraint if exists user_notifications_type_check;
alter table public.user_notifications add constraint user_notifications_type_check check (type in ('report_update','alert_test'));

-- ── Audit trail ─────────────────────────────────────────────────────────────
create table public.alert_decisions (
  id uuid primary key default gen_random_uuid(),
  alert_id uuid not null references public.alerts(id) on delete cascade,
  event_id uuid references public.events(id) on delete set null,
  decision text not null check (decision in ('proposed','approved','rejected','cancelled','test_sent')),
  actor_id uuid references auth.users(id) on delete set null,
  actor_role text,
  severity text not null,
  level int,
  confidence int,
  zones text[] not null default '{}',
  demo boolean not null default false,
  note text,
  created_at timestamptz not null default now()
);
create index alert_decisions_alert_idx on public.alert_decisions (alert_id, created_at);
alter table public.alert_decisions enable row level security;
create policy staff_read on public.alert_decisions for select to authenticated using (public.is_staff());
grant all on public.alert_decisions to service_role;
grant select on public.alert_decisions to authenticated;

create or replace function public.record_alert_decision(a public.alerts, p_decision text, p_note text default null) returns void
language sql security definer set search_path = public, pg_temp as $$
  insert into public.alert_decisions (alert_id, event_id, decision, actor_id, actor_role, severity, level, confidence, zones, demo, note)
  values (a.id, a.event_id, p_decision, auth.uid(), nullif(public.app_role(), ''), a.severity, a.level, a.confidence, a.zones, a.demo, p_note)
$$;

-- ── Severity and the approval guard (BEFORE INSERT OR UPDATE on alerts) ─────
create or replace function public.alerts_guard() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare r public.alert_rules;
begin
  if tg_op = 'INSERT' and new.kind = 'alert' and not new.demo and new.severity = 'normal' then
    select * into r from public.alert_rules where active order by updated_at desc limit 1;
    if coalesce(new.level, 0) >= coalesce(r.critical_level, 5) and coalesce(new.confidence, 0) >= coalesce(r.critical_confidence, 90) then
      new.severity := 'critical';
    end if;
  end if;
  if new.demo and new.status in ('queued', 'pending_approval') then
    raise exception 'DEMO alerts are never distributed publicly' using errcode = '42501';
  end if;
  -- A critical alert goes out only after an administrator approved it (never automatically).
  if new.severity = 'critical' and new.status = 'queued'
     and (tg_op = 'INSERT' or old.status is distinct from 'queued')
     and not (public.app_role() = 'admin' and new.approved_by is not null) then
    new.status := 'pending_approval';
    new.auto := false;
    new.approved_by := null;
    new.approved_at := null;
  end if;
  return new;
end $$;

drop trigger if exists alerts_guard on public.alerts;
create trigger alerts_guard before insert or update of status, severity, demo on public.alerts
  for each row execute function public.alerts_guard();

create or replace function public.on_alert_proposed() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  -- A public alert sent directly by a person (dashboard composer) is its own approval: keep it in the trail.
  if new.status = 'queued' and new.kind = 'alert' and not new.auto and new.approved_by is not null and not new.demo then
    perform public.record_alert_decision(new, 'approved', 'Sent from the composer');
  end if;
  if new.status = 'pending_approval' then
    perform public.record_alert_decision(new, 'proposed');
    if new.severity = 'critical' then
      insert into public.notifications (kind, severity, title, body, event_id, dedupe_key, provenance)
      values ('critical_approval_needed', 'critical', 'CRITICAL alert waiting for an administrator',
              'Level ' || coalesce(new.level, 0) || ' at ' || coalesce(new.confidence, 0) || '% confidence for '
              || array_to_string(new.zones, ', ') || '. Only an administrator can approve it.',
              new.event_id, 'critical:' || new.id, new.provenance)
      on conflict (dedupe_key) do nothing;
    end if;
  end if;
  return null;
end $$;

drop trigger if exists alerts_proposed on public.alerts;
create trigger alerts_proposed after insert on public.alerts for each row execute function public.on_alert_proposed();

-- ── Approval workflow (same signatures as the admin functions) ──────────────
create or replace function public.approve_alert(p_id uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare a public.alerts;
begin
  perform public.require_role(array['admin','analyst']);
  select * into a from public.alerts where id = p_id for update;
  if not found or a.status <> 'pending_approval' then raise exception 'alert is not waiting for approval'; end if;
  if a.severity = 'critical' and public.app_role() <> 'admin' then
    raise exception 'forbidden: a critical alert needs an administrator' using errcode = '42501';
  end if;
  update public.alerts set status = 'queued', approved_by = auth.uid(), approved_at = now(), sent_by = auth.uid()
   where id = p_id returning * into a;
  perform public.record_alert_decision(a, 'approved');
  update public.events set analyst_override = true, status = 'confirmed', analyst_level = a.level, reviewed_by = auth.uid(), reviewed_at = now()
   where id = a.event_id;
  insert into public.alerts (event_id, kind, level, confidence, zones, channels, status, auto, sent_by, approved_by, approved_at, provenance)
  values (a.event_id, 'responder', a.level, a.confidence, a.zones, '{sms}', 'queued', false, auth.uid(), auth.uid(), now(), a.provenance);
  return to_jsonb(a);
end $$;

create or replace function public.cancel_alert(p_id uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare a public.alerts; v_was text;
begin
  perform public.require_role(array['admin','analyst']);
  select status into v_was from public.alerts where id = p_id;
  update public.alerts set status = 'cancelled', sent_by = auth.uid() where id = p_id and status in ('pending_approval','queued') returning * into a;
  if not found then raise exception 'alert cannot be cancelled'; end if;
  perform public.record_alert_decision(a, case when v_was = 'pending_approval' then 'rejected' else 'cancelled' end);
  if exists (select 1 from public.alerts where event_id = a.event_id and kind = 'responder_pending' and status = 'sent') then
    insert into public.alerts (event_id, kind, level, confidence, zones, channels, status, auto, sent_by, provenance)
    values (a.event_id, 'stand_down', a.level, a.confidence, a.zones, '{sms}', 'queued', false, auth.uid(), a.provenance);
  end if;
  return to_jsonb(a);
end $$;

-- get_alerts: same output plus severity, demo, the decision trail and SMS delivery status.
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
        'severity', a.severity, 'demo', a.demo,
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

-- Rule thresholds editable from the dashboard (admin), next to the existing ones.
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
    critical_level = coalesce((p_patch ->> 'critical_level')::int, critical_level),
    critical_confidence = coalesce((p_patch ->> 'critical_confidence')::int, critical_confidence),
    updated_by = auth.uid(), updated_at = now()
  where active returning * into r;
  return to_jsonb(r) - 'updated_by';
end $$;

-- ── SMS delivery reports (Africa's Talking callback, through sms-delivery-report) ──
create or replace function public.record_sms_delivery(p_message_id text, p_status text, p_detail text default null) returns int
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_n int;
begin
  update public.outbox set delivery_status = left(p_status, 40), delivery_detail = left(p_detail, 200), delivery_updated_at = now()
   where provider_message_id = p_message_id;
  get diagnostics v_n = row_count;
  return v_n;
end $$;

-- ── Critical pushes: emergency sound and channel ────────────────────────────
create or replace function public.on_app_message_inserted() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_zones text[] := coalesce(new.zones, '{}'); v_event uuid; v_critical boolean := false; v_n int;
begin
  select a.event_id, a.severity = 'critical' into v_event, v_critical from public.alerts a where a.id = new.alert_id;
  v_event := coalesce(new.event_id, v_event);
  insert into public.push_queue (device_id, app_message_id, title, body, data, provenance)
  select d.id, new.id, left(t ->> 'title', 120), left(coalesce(t ->> 'body', t ->> 'headline', ''), 400),
         jsonb_build_object('type', public.app_message_type(new), 'message_id', new.id, 'event_id', v_event,
                            'alert_id', new.alert_id, 'level', new.level, 'critical', coalesce(v_critical, false), 'demo', false),
         new.provenance
    from public.devices d
    left join public.profiles p on p.user_id = d.user_id
    cross join lateral (select public.app_message_text(new, d.language) as t) x
   where d.active
     and (cardinality(v_zones) = 0 or 'all' = any (v_zones) or d.neighbourhood = any (v_zones)
          or coalesce(p.alert_zones, '{}') && v_zones)
  on conflict do nothing;
  get diagnostics v_n = row_count;
  if v_n > 0 then perform public.request_push_dispatch(); end if;
  return null;
end $$;

-- ── DEMO fan-out: test phones only, personal notifications only, never app_messages ──
-- p_phones: E.164 numbers of test accounts (SMS_TEST_NUMBERS + demo numbers), decided by the Edge Function.
create or replace function public.demo_alert_fanout(p_alert_id uuid, p_phones text[]) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare a public.alerts; u record; v_title text; v_body text; v_id uuid; v_users int := 0; v_devices int := 0; v_n int;
begin
  select * into a from public.alerts where id = p_alert_id;
  if not found or not a.demo then raise exception 'not a DEMO alert'; end if;
  for u in
    select p.user_id, p.preferred_language as lang from public.profiles p join auth.users au on au.id = p.user_id
     where p.deleted_at is null and public.auth_phone_e164(au.phone) = any (coalesce(p_phones, '{}'))
  loop
    v_title := case when u.lang = 'fr' then 'DÉMO – ALERTE FAKO (test)' else 'DEMO – FAKO ALERT (test)' end;
    v_body := coalesce(a.messages ->> u.lang, a.messages ->> 'en', a.message, 'DEMO');
    insert into public.user_notifications (user_id, type, language, title, body, event_id, data, provenance)
    values (u.user_id, 'alert_test', u.lang, v_title, left(v_body, 500), a.event_id,
            jsonb_build_object('type', 'alert', 'demo', true, 'critical', true, 'alert_id', a.id, 'level', a.level), 'simulator')
    returning id into v_id;
    insert into public.push_queue (device_id, user_notification_id, title, body, data, provenance)
    select d.id, v_id, v_title, left(v_body, 400),
           jsonb_build_object('type', 'alert', 'demo', true, 'critical', true, 'alert_id', a.id, 'level', a.level, 'notification_id', v_id),
           'simulator'
      from public.devices d where d.user_id = u.user_id and d.active;
    get diagnostics v_n = row_count;
    v_users := v_users + 1; v_devices := v_devices + v_n;
  end loop;
  if v_devices > 0 then perform public.request_push_dispatch(); end if;
  return jsonb_build_object('users', v_users, 'devices', v_devices);
end $$;

-- ── SMS alert opt-in from the citizen app (alert_subscribers, phone encrypted) ──
create or replace function public.sync_sms_subscription(p_user_id uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare p public.profiles; v_e164 text; v_zones text[];
begin
  select * into p from public.profiles where user_id = p_user_id;
  select public.auth_phone_e164(phone) into v_e164 from auth.users where id = p_user_id;
  if p.user_id is null or v_e164 is null then return; end if;
  if p.sms_alerts and p.deleted_at is null then
    v_zones := array(select distinct z from unnest(array_remove(array[p.home_neighbourhood], null) || p.alert_zones) z);
    perform public.subscriber_upsert(v_e164, public.phone_hash(v_e164), public.phone_mask(v_e164),
      case when cardinality(v_zones) = 0 then array['all'] else v_zones end, p.preferred_language, 'resident', false);
  else
    update public.alert_subscribers set active = false where phone_hash = public.phone_hash(v_e164) and role = 'resident';
  end if;
end $$;

create or replace function public.mobile_profile(p_user_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'userId', p.user_id,
    'phoneMasked', public.phone_mask(public.auth_phone_e164(u.phone)),
    'displayName', p.display_name,
    'avatarPath', p.avatar_path,
    'preferredLanguage', p.preferred_language,
    'homeNeighbourhood', p.home_neighbourhood,
    'alertZones', to_jsonb(p.alert_zones),
    'smsAlerts', p.sms_alerts,
    'role', p.role,
    'trustedObserver', coalesce(r.trusted_observer, false),
    'trustScore', r.trust_score,
    'reportsCount', coalesce(r.reports_count, 0),
    'confirmedReportsCount', coalesce(r.matched_count, 0),
    'createdAt', public.iso(p.created_at),
    'updatedAt', public.iso(p.updated_at))
  from public.profiles p
  join auth.users u on u.id = p.user_id
  left join public.reporters r on r.id = p.reporter_id
  where p.user_id = p_user_id and p.deleted_at is null
$$;

create or replace function public.mobile_update_profile(p_user_id uuid, p_patch jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare p public.profiles;
begin
  if p_patch ? 'avatarPath' and p_patch ->> 'avatarPath' is not null
     and left(p_patch ->> 'avatarPath', 37) <> p_user_id::text || '/' then
    raise exception 'avatar path must be in the user folder' using errcode = '22023';
  end if;
  update public.profiles set
    display_name = case when p_patch ? 'displayName' then nullif(btrim(p_patch ->> 'displayName'), '') else display_name end,
    preferred_language = coalesce(p_patch ->> 'preferredLanguage', preferred_language),
    home_neighbourhood = case when p_patch ? 'homeNeighbourhood' then p_patch ->> 'homeNeighbourhood' else home_neighbourhood end,
    alert_zones = case when p_patch ? 'alertZones' then array(select jsonb_array_elements_text(p_patch -> 'alertZones')) else alert_zones end,
    avatar_path = case when p_patch ? 'avatarPath' then p_patch ->> 'avatarPath' else avatar_path end,
    sms_alerts = coalesce((p_patch ->> 'smsAlerts')::boolean, sms_alerts),
    updated_at = now()
  where user_id = p_user_id and deleted_at is null
  returning * into p;
  if not found then raise exception 'profile not found' using errcode = 'P0002'; end if;

  if p.reporter_id is not null then
    update public.reporters set zone_id = coalesce(p.home_neighbourhood, zone_id), language = p.preferred_language
     where id = p.reporter_id;
  end if;
  update public.devices set language = p.preferred_language, neighbourhood = coalesce(p.home_neighbourhood, neighbourhood)
   where user_id = p_user_id;
  -- SMS alerts follow the profile: zones, language, on/off.
  if p.sms_alerts or p_patch ? 'smsAlerts' then perform public.sync_sms_subscription(p_user_id); end if;
  return public.mobile_profile(p_user_id);
end $$;

-- ── Privileges ──────────────────────────────────────────────────────────────
do $$
declare f text;
begin
  foreach f in array array[
    'record_alert_decision(public.alerts, text, text)', 'alerts_guard()', 'on_alert_proposed()', 'record_sms_delivery(text, text, text)',
    'on_app_message_inserted()', 'demo_alert_fanout(uuid, text[])', 'sync_sms_subscription(uuid)',
    'mobile_profile(uuid)', 'mobile_update_profile(uuid, jsonb)'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
  foreach f in array array['approve_alert(uuid)', 'cancel_alert(uuid)', 'get_alerts(int)', 'update_alert_rules(jsonb)'] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated, service_role', f);
  end loop;
end $$;
