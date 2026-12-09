-- Alerts page "Demo alert" (user decision, 2026-12-08): a DEMO danger alert ("[EXERCISE]" texts, EXERCISE banner in the
-- app) sent to EVERY signed-in app user, online only (Realtime + HTTPS check + push), never SMS. It is alerts.demo = true
-- with zones {all} and no simulation event, so the existing rules deliver it to all accounts; it stays labelled as an
-- exercise everywhere (provenance 'simulator', [EXERCISE] titles).

create or replace function public.alert_is_demo_broadcast(p_alert uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((select a.demo and 'all' = any (a.zones) and a.expires_at is not null from public.alerts a where a.id = p_alert), false)
$$;
revoke all on function public.alert_is_demo_broadcast(uuid) from public, anon, authenticated;

-- Push guard: a demo broadcast carries is_exercise (EXERCISE banner) but is meant for every app user.
create or replace function public.guard_exercise_push() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_alert text := new.data ->> 'alert_id'; v_valid boolean;
begin
  v_valid := coalesce(v_alert ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$', false);
  if coalesce(new.data ->> 'type', '') in ('danger_alert', 'danger_alert_cancel')
     and ((v_valid and public.alert_restricted(v_alert::uuid))
          or (coalesce(new.data ->> 'is_exercise', 'false') = 'true' and not (v_valid and public.alert_is_demo_broadcast(v_alert::uuid))))
     and not coalesce((select d.is_test from public.devices d where d.id = new.device_id), false) then
    raise exception 'restricted danger push refused for device % (not a test device)', new.device_id using errcode = '42501';
  end if;
  return new;
end $$;

-- Same fan-out and all clear as 20261208170300; a demo alert is labelled like an exercise (provenance simulator).
create or replace function public.danger_alert_fanout(p_alert_id uuid, p_payload jsonb, p_push boolean default true, p_test_only boolean default false) returns jsonb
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
        values (d.user_id, 'danger_alert', v_lang, v_title, v_body, a.event_id, p_payload, case when a.exercise or a.demo then 'simulator' else 'device' end)
        returning id into v_note;
        insert into public.alert_deliveries (alert_id, user_id, device_id, push_sent_at) values (a.id, d.user_id, d.id, now())
        on conflict (alert_id, user_id) do update set push_sent_at = coalesce(public.alert_deliveries.push_sent_at, now());
        v_users := v_users + 1; v_last_user := d.user_id;
      end if;
      insert into public.push_queue (device_id, user_notification_id, title, body, data, provenance)
      values (d.id, v_note, v_title, left(v_body, 400), p_payload || jsonb_build_object('notification_id', v_note, 'alarm', true),
              case when a.exercise or a.demo then 'simulator' else 'device' end);
      v_devices := v_devices + 1;
    end loop;
    if v_devices > 0 then perform public.request_push_dispatch(); end if;
  end if;
  update public.alerts set recipients = coalesce(recipients, 0) + v_devices where id = a.id;
  return jsonb_build_object('users', v_users, 'devices', v_devices, 'inApp', true);
end $$;
revoke all on function public.danger_alert_fanout(uuid, jsonb, boolean, boolean) from public, anon, authenticated;
grant execute on function public.danger_alert_fanout(uuid, jsonb, boolean, boolean) to service_role;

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
    v_title := case when d.lang = 'fr' then (case when a.exercise or a.demo then '[EXERCICE] ' else '' end) || 'Fin d''alerte'
                    else (case when a.exercise or a.demo then '[EXERCISE] ' else '' end) || 'All clear' end;
    v_body := case when d.lang = 'fr' then 'L''alerte de danger est levée. Suivez les consignes de la protection civile.'
                   else 'The danger alert has been lifted. Follow civil protection advice.' end;
    if v_last_user is distinct from d.user_id then
      insert into public.user_notifications (user_id, type, language, title, body, event_id, data, provenance)
      values (d.user_id, 'danger_alert_cancel', case when d.lang = 'fr' then 'fr' else 'en' end, v_title, v_body, a.event_id,
              jsonb_build_object('type', 'danger_alert_cancel', 'alert_id', a.id), case when a.exercise or a.demo then 'simulator' else 'device' end)
      returning id into v_note;
      v_last_user := d.user_id;
    end if;
    insert into public.push_queue (device_id, user_notification_id, title, body, data, provenance)
    values (d.device_id, v_note, v_title, v_body, jsonb_build_object('type', 'danger_alert_cancel', 'alert_id', a.id, 'notification_id', v_note),
            case when a.exercise or a.demo then 'simulator' else 'device' end);
    v_n := v_n + 1;
  end loop;
  update public.alert_deliveries set cancel_sent_at = now() where alert_id = a.id;
  if v_n > 0 then perform public.request_push_dispatch(); end if;
  return jsonb_build_object('alertId', a.id, 'devices', v_n, 'inApp', true);
end $$;
revoke all on function public.danger_alert_cancel_fanout(uuid, uuid) from public, anon, authenticated;
grant execute on function public.danger_alert_cancel_fanout(uuid, uuid) to service_role;
