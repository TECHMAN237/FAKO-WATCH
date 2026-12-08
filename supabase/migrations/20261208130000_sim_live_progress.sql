-- Live progress of a simulation run, written by the database itself (dashboard "Trigger simulation" timeline):
--   event_progress         every time an event of the run changes status, confidence or level (the gauge rising
--                          from the first station picks to "confirmed"), whichever code path updated it;
--   alert_exercise_queued  as soon as an exercise alert row exists for the run (before send-alert delivers it).
-- Both go through sim_step(), so they land in simulation_runs.steps with a server timestamp and reach the
-- dashboard by Realtime. Runs finished more than 5 minutes ago are left alone (later analyst edits).

create or replace function public.sim_event_progress() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.run_id is null then return null; end if;
  if tg_op = 'UPDATE' and old.run_id is not distinct from new.run_id and old.status is not distinct from new.status
     and old.confidence is not distinct from new.confidence and old.level is not distinct from new.level then
    return null;
  end if;
  if not exists (select 1 from public.simulation_runs r
                  where r.id = new.run_id and (r.finished_at is null or r.finished_at > now() - interval '5 minutes')) then
    return null;
  end if;
  perform public.sim_step(new.run_id, 'event_progress',
    format('Event %s %s · %s%% · Level %s (%s stations, %s seismoscope, %s reports)',
           coalesce(new.code, '(new)'), new.status, coalesce(new.confidence, 0), coalesce(new.level, 0),
           coalesce(new.station_count, 0), coalesce(new.seismoscope_count, 0), coalesce(new.linked_report_count, 0)),
    jsonb_build_object('eventId', new.id, 'code', new.code, 'status', new.status, 'confidence', new.confidence,
                       'level', new.level, 'classification', new.classification, 'stations', new.station_count,
                       'seismoscopes', new.seismoscope_count, 'reports', new.linked_report_count),
    case when new.status = 'confirmed' then 'ok' else 'wait' end);
  return null;
end $$;
drop trigger if exists events_sim_progress on public.events;
create trigger events_sim_progress after insert or update on public.events
  for each row execute function public.sim_event_progress();

create or replace function public.sim_alert_queued() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not new.exercise or new.run_id is null then return null; end if;
  perform public.sim_step(new.run_id, 'alert_exercise_queued',
    format('[EXERCISE] %s Level %s %s, test recipients only (%s)',
           replace(new.kind, '_', ' '), coalesce(new.level, 0),
           case when new.status = 'pending_approval' then 'waiting for analyst approval' else 'queued' end,
           coalesce(array_to_string(new.zones, ', '), '')),
    jsonb_build_object('alertId', new.id, 'kind', new.kind, 'level', new.level, 'status', new.status, 'zones', to_jsonb(new.zones)),
    case when new.status = 'pending_approval' then 'wait' else 'ok' end);
  return null;
end $$;
drop trigger if exists alerts_sim_queued on public.alerts;
create trigger alerts_sim_queued after insert on public.alerts
  for each row execute function public.sim_alert_queued();

revoke all on function public.sim_event_progress() from public, anon, authenticated;
revoke all on function public.sim_alert_queued() from public, anon, authenticated;
grant execute on function public.sim_event_progress(), public.sim_alert_queued() to service_role;
