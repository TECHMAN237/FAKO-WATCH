-- Exercise safety enforced by the database, whatever the code path: an exercise danger alert (or its all clear) can
-- only reach phones flagged devices.is_test. Same idea as alerts_mark_exercise / block_exercise_app_message: function
-- code (danger_alert_fanout) already filters on is_test; these triggers refuse anything that slips past it.

create or replace function public.alert_is_exercise(p_alert uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((select a.exercise from public.alerts a where a.id = p_alert), false)
$$;
revoke all on function public.alert_is_exercise(uuid) from public, anon, authenticated;

-- alert_deliveries: one row per phone that got a danger alert.
create or replace function public.guard_exercise_delivery() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if public.alert_is_exercise(new.alert_id)
     and not coalesce((select d.is_test from public.devices d where d.id = new.device_id), false) then
    raise exception 'exercise alert % cannot be delivered to device % (not a test device)', new.alert_id, new.device_id
      using errcode = '42501';
  end if;
  return new;
end $$;
drop trigger if exists alert_deliveries_exercise_guard on public.alert_deliveries;
create trigger alert_deliveries_exercise_guard before insert or update of alert_id, device_id on public.alert_deliveries
  for each row execute function public.guard_exercise_delivery();

-- push_queue: what push-dispatch actually sends. A danger alert or all clear of an exercise alert (looked up from the
-- alert row, never trusted from the payload) needs a test device. A payload that says is_exercise needs one too.
create or replace function public.guard_exercise_push() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_alert text := new.data ->> 'alert_id';
begin
  if coalesce(new.data ->> 'type', '') in ('danger_alert', 'danger_alert_cancel')
     and ((v_alert ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' and public.alert_is_exercise(v_alert::uuid))
          or coalesce(new.data ->> 'is_exercise', 'false') = 'true')
     and not coalesce((select d.is_test from public.devices d where d.id = new.device_id), false) then
    raise exception 'exercise danger push refused for device % (not a test device)', new.device_id using errcode = '42501';
  end if;
  return new;
end $$;
drop trigger if exists push_queue_exercise_guard on public.push_queue;
create trigger push_queue_exercise_guard before insert or update of device_id, data on public.push_queue
  for each row execute function public.guard_exercise_push();
