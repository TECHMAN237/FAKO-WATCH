-- Safeguards for simulation runs that do not depend on Edge Function code (defence in depth):
--   1. An event takes the run_id of a source as soon as fusion links it (trigger on event_links), so the
--      exercise flag on its alerts (alerts_mark_exercise) works even if a fusion-run build lacks tag_event_runs.
--   2. An exercise alert can never reach the public app inbox (and so never the push queue fed by app_messages),
--      whatever send-alert build delivers it.

create or replace function public.tag_event_from_link() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_run uuid;
begin
  if new.source_type = 'station' then select run_id into v_run from public.seismic_readings where id = new.source_id;
  elsif new.source_type = 'seismoscope' then select run_id into v_run from public.seismoscope_readings where id = new.source_id;
  else select run_id into v_run from public.reports where id = new.source_id;
  end if;
  if v_run is not null then
    update public.events set run_id = v_run where id = new.event_id and run_id is null;
  end if;
  return null;
end $$;
drop trigger if exists event_links_tag_run on public.event_links;
create trigger event_links_tag_run after insert on public.event_links for each row execute function public.tag_event_from_link();

create or replace function public.block_exercise_app_message() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.alert_id is not null and exists (select 1 from public.alerts where id = new.alert_id and exercise) then
    return null;   -- drills never reach residents' app inbox or push notifications
  end if;
  return new;
end $$;
drop trigger if exists app_messages_block_exercise on public.app_messages;
create trigger app_messages_block_exercise before insert on public.app_messages for each row execute function public.block_exercise_app_message();

revoke all on function public.tag_event_from_link() from public, anon, authenticated;
revoke all on function public.block_exercise_app_message() from public, anon, authenticated;
grant execute on function public.tag_event_from_link(), public.block_exercise_app_message() to service_role;
