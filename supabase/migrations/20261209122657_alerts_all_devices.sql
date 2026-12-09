-- Every phone running the app receives every danger alert (user decision, 2026-12-09): with or without an account,
-- whatever the account (test or not), whatever its zone, exercises and demo alerts included (they keep their
-- [EXERCISE] label and banner). WHO MAY SEND an alert does not change (analyst confirmation, ALERTS_LIVE + "SEND" for
-- a real alert, an administrator for a critical one).
-- The three online paths, all open to every phone:
--   Realtime   public.active_alerts is readable by anon and authenticated (alert texts only, no personal data);
--   HTTPS      alerts-active answers with or without a session (active_danger_alerts_for(null));
--   push       danger_alert_fanout targets every active device, including devices registered without an account.

-- ── 1. No recipient filter ──────────────────────────────────────────────────
create or replace function public.user_can_receive_danger_alert(p_user uuid, p_exercise boolean, p_zones text[]) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select true
$$;

-- No alert is restricted to test accounts any more (exercise, or a real alert sent while ALERTS_LIVE was off).
create or replace function public.alert_restricted(p_alert uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select false
$$;

-- The guards that kept exercise / test-only pushes and deliveries on test devices are lifted (triggers kept, no-op).
create or replace function public.guard_exercise_push() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  return new;
end $$;

create or replace function public.guard_exercise_delivery() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  return new;
end $$;

-- ── 2. Realtime: every app, signed in or not ────────────────────────────────
drop policy if exists recipient_read on public.active_alerts;
create policy recipient_read on public.active_alerts for select to anon, authenticated
  using (created_at > now() - interval '1 day');
grant select on public.active_alerts to anon, authenticated;

-- ── 3. Devices and deliveries without an account ───────────────────────────
-- A phone that is not signed in can register its push token (register-device without a session): user_id is null.
alter table public.devices alter column user_id drop not null;
-- Its acknowledgements are keyed by the device.
alter table public.alert_deliveries alter column user_id drop not null;
create unique index if not exists alert_deliveries_alert_anon_device_key
  on public.alert_deliveries (alert_id, device_id) where user_id is null;

-- ── 4. Fan-out: every active device ─────────────────────────────────────────
-- p_test_only is kept for the callers' signature but no longer narrows the audience.
create or replace function public.danger_alert_fanout(p_alert_id uuid, p_payload jsonb, p_push boolean default true, p_test_only boolean default false) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare a public.alerts; d record; v_note uuid; v_lang text; v_title text; v_body text; v_devices int := 0; v_users int := 0;
  v_last_user uuid; v_prov text;
begin
  select * into a from public.alerts where id = p_alert_id;
  if not found or a.expires_at is null then raise exception 'not an online danger alert'; end if;
  v_prov := case when a.exercise or a.demo then 'simulator' else 'device' end;
  insert into public.active_alerts (alert_id, is_exercise, test_only, zones, level, payload, expires_at)
  values (a.id, a.exercise, false, a.zones, coalesce(a.level, (p_payload ->> 'level')::int, 3), p_payload, a.expires_at)
  on conflict (alert_id) do update set payload = excluded.payload, zones = excluded.zones, test_only = false,
    expires_at = excluded.expires_at, updated_at = now();
  if p_push then
    for d in
      select dv.id, dv.user_id, coalesce(dv.language, p.preferred_language, 'en') as lang
        from public.devices dv left join public.profiles p on p.user_id = dv.user_id
       where dv.active
       order by dv.user_id nulls last, dv.id
    loop
      v_lang := case when d.lang = 'fr' then 'fr' else 'en' end;
      v_title := left(coalesce(p_payload -> 'title' ->> v_lang, p_payload -> 'title' ->> 'en', 'Fako Watch'), 120);
      v_body := left(coalesce(p_payload -> 'body' ->> v_lang, p_payload -> 'body' ->> 'en', ''), 500);
      if d.user_id is null then
        -- A phone without an account: no inbox entry, one delivery row per device.
        v_note := null;
        insert into public.alert_deliveries (alert_id, user_id, device_id, push_sent_at) values (a.id, null, d.id, now())
        on conflict (alert_id, device_id) where user_id is null
          do update set push_sent_at = coalesce(public.alert_deliveries.push_sent_at, now());
      elsif v_last_user is distinct from d.user_id then
        insert into public.user_notifications (user_id, type, language, title, body, event_id, data, provenance)
        values (d.user_id, 'danger_alert', v_lang, v_title, v_body, a.event_id, p_payload, v_prov)
        returning id into v_note;
        insert into public.alert_deliveries (alert_id, user_id, device_id, push_sent_at) values (a.id, d.user_id, d.id, now())
        on conflict (alert_id, user_id) do update set push_sent_at = coalesce(public.alert_deliveries.push_sent_at, now());
        v_users := v_users + 1; v_last_user := d.user_id;
      end if;
      insert into public.push_queue (device_id, user_notification_id, title, body, data, provenance)
      values (d.id, v_note, v_title, left(v_body, 400), p_payload || jsonb_build_object('notification_id', v_note, 'alarm', true), v_prov);
      v_devices := v_devices + 1;
    end loop;
    if v_devices > 0 then perform public.request_push_dispatch(); end if;
  end if;
  update public.alerts set recipients = coalesce(recipients, 0) + v_devices where id = a.id;
  return jsonb_build_object('users', v_users, 'devices', v_devices, 'inApp', true);
end $$;
revoke all on function public.danger_alert_fanout(uuid, jsonb, boolean, boolean) from public, anon, authenticated;
grant execute on function public.danger_alert_fanout(uuid, jsonb, boolean, boolean) to service_role;

-- "All clear": the active_alerts row turns 'cancelled' (Realtime UPDATE + HTTPS check) and every active device gets a
-- danger_alert_cancel push (the app only acts on an alert it has seen).
create or replace function public.danger_alert_cancel_fanout(p_alert_id uuid, p_by uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare a public.alerts; d record; v_note uuid; v_n int := 0; v_title text; v_body text; v_last_user uuid; v_label boolean; v_prov text;
begin
  update public.alerts set status = 'cancelled', cancelled_at = now(), cancelled_by = p_by
   where id = p_alert_id and expires_at is not null and status in ('queued', 'sent') returning * into a;
  if not found then raise exception 'this danger alert is not active'; end if;
  update public.active_alerts set status = 'cancelled', cancelled_at = now(), updated_at = now() where alert_id = a.id;
  v_label := a.exercise or a.demo;
  v_prov := case when v_label then 'simulator' else 'device' end;
  for d in
    select dv.id as device_id, dv.user_id, coalesce(dv.language, 'en') as lang
      from public.devices dv where dv.active order by dv.user_id nulls last, dv.id
  loop
    v_title := case when d.lang = 'fr' then (case when v_label then '[EXERCICE] ' else '' end) || 'Fin d''alerte'
                    else (case when v_label then '[EXERCISE] ' else '' end) || 'All clear' end;
    v_body := case when d.lang = 'fr' then 'L''alerte de danger est levée. Suivez les consignes de la protection civile.'
                   else 'The danger alert has been lifted. Follow civil protection advice.' end;
    if d.user_id is null then
      v_note := null;
    elsif v_last_user is distinct from d.user_id then
      insert into public.user_notifications (user_id, type, language, title, body, event_id, data, provenance)
      values (d.user_id, 'danger_alert_cancel', case when d.lang = 'fr' then 'fr' else 'en' end, v_title, v_body, a.event_id,
              jsonb_build_object('type', 'danger_alert_cancel', 'alert_id', a.id), v_prov)
      returning id into v_note;
      v_last_user := d.user_id;
    end if;
    insert into public.push_queue (device_id, user_notification_id, title, body, data, provenance)
    values (d.device_id, v_note, v_title, v_body, jsonb_build_object('type', 'danger_alert_cancel', 'alert_id', a.id, 'notification_id', v_note), v_prov);
    v_n := v_n + 1;
  end loop;
  update public.alert_deliveries set cancel_sent_at = now() where alert_id = a.id;
  if v_n > 0 then perform public.request_push_dispatch(); end if;
  return jsonb_build_object('alertId', a.id, 'devices', v_n, 'inApp', true);
end $$;
revoke all on function public.danger_alert_cancel_fanout(uuid, uuid) from public, anon, authenticated;
grant execute on function public.danger_alert_cancel_fanout(uuid, uuid) to service_role;

-- ── 5. Acknowledgements from phones with or without an account ─────────────
create or replace function public.record_alert_ack(p_alert uuid, p_user uuid, p_device uuid, p_status text, p_via text default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare a public.alerts; v public.alert_deliveries; rank_new int; rank_old int;
begin
  if p_status not in ('delivered', 'opened', 'stopped', 'acknowledged_safe') then raise exception 'unknown status %', p_status; end if;
  if p_via is not null and p_via not in ('push', 'realtime', 'https') then raise exception 'unknown path %', p_via; end if;
  if p_user is null and p_device is null then raise exception 'unknown phone' using errcode = '42501'; end if;
  select * into a from public.alerts where id = p_alert and expires_at is not null;
  if not found then raise exception 'not a danger alert' using errcode = 'P0002'; end if;
  if p_user is not null then
    insert into public.alert_deliveries (alert_id, user_id, device_id) values (p_alert, p_user, p_device) on conflict (alert_id, user_id) do nothing;
    select * into v from public.alert_deliveries where alert_id = p_alert and user_id = p_user for update;
  else
    insert into public.alert_deliveries (alert_id, user_id, device_id) values (p_alert, null, p_device)
    on conflict (alert_id, device_id) where user_id is null do nothing;
    select * into v from public.alert_deliveries where alert_id = p_alert and user_id is null and device_id = p_device for update;
  end if;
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

-- ── 6. Alerts page: the confirmation counts every phone and every account ──
create or replace function public.count_danger_targets(p_zones text[], p_exercise boolean) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public.require_role(array['admin', 'analyst']);
  return jsonb_build_object(
    'devices', (select count(*) from public.devices dv where dv.active),
    'accounts', (select count(*) from public.profiles p where p.deleted_at is null));
end $$;
revoke all on function public.count_danger_targets(text[], boolean) from public, anon;
grant execute on function public.count_danger_targets(text[], boolean) to authenticated;

-- ── 7. Public alert broadcasts (app_messages of type alert) push to every device, whatever its zone ──
create or replace function public.on_app_message_inserted() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_zones text[] := coalesce(new.zones, '{}'); v_event uuid; v_critical boolean := false; v_n int; v_alert boolean;
begin
  select a.event_id, a.severity = 'critical' into v_event, v_critical from public.alerts a where a.id = new.alert_id;
  v_event := coalesce(new.event_id, v_event);
  v_alert := public.app_message_type(new) = 'alert';
  insert into public.push_queue (device_id, app_message_id, title, body, data, provenance)
  select d.id, new.id, left(t ->> 'title', 120), left(coalesce(t ->> 'body', t ->> 'headline', ''), 400),
         jsonb_build_object('type', public.app_message_type(new), 'message_id', new.id, 'event_id', v_event,
                            'alert_id', new.alert_id, 'level', new.level, 'critical', coalesce(v_critical, false), 'demo', false),
         new.provenance
    from public.devices d
    left join public.profiles p on p.user_id = d.user_id
    cross join lateral (select public.app_message_text(new, d.language) as t) x
   where d.active
     and (v_alert or cardinality(v_zones) = 0 or 'all' = any (v_zones) or d.neighbourhood = any (v_zones)
          or coalesce(p.alert_zones, '{}') && v_zones)
  on conflict do nothing;
  get diagnostics v_n = row_count;
  if v_n > 0 then perform public.request_push_dispatch(); end if;
  return null;
end $$;
