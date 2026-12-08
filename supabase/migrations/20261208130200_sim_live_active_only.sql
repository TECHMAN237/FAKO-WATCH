-- Simulation timeline: event progress and AI summary are logged only while the run is open (finished_at is null).
-- After a drill the synthetic stations stop sending, a later fusion pass caps the event as provisional (85 %), and
-- that change belongs to the event, not to the finished run's timeline. Same function as 20261208130100 otherwise.

create or replace function public.sim_event_progress() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_progress boolean := false;
  v_ai boolean := false;
begin
  if new.run_id is null then return null; end if;
  if tg_op = 'INSERT' then
    v_progress := true;
    v_ai := new.ai_summary is not null;
  else
    v_progress := old.run_id is distinct from new.run_id or old.status is distinct from new.status
               or old.confidence is distinct from new.confidence or old.level is distinct from new.level;
    v_ai := new.ai_summary is not null
            and (new.ai_summary is distinct from old.ai_summary or old.run_id is distinct from new.run_id);
  end if;
  if not (v_progress or v_ai) then return null; end if;
  if not exists (select 1 from public.simulation_runs r where r.id = new.run_id and r.finished_at is null) then
    return null;
  end if;
  if v_progress then
    perform public.sim_step(new.run_id, 'event_progress',
      format('Event %s %s · %s%% · Level %s (%s stations, %s seismoscope, %s reports)',
             coalesce(new.code, '(new)'), new.status, coalesce(new.confidence, 0), coalesce(new.level, 0),
             coalesce(new.station_count, 0), coalesce(new.seismoscope_count, 0), coalesce(new.linked_report_count, 0)),
      jsonb_build_object('eventId', new.id, 'code', new.code, 'status', new.status, 'confidence', new.confidence,
                         'level', new.level, 'classification', new.classification, 'stations', new.station_count,
                         'seismoscopes', new.seismoscope_count, 'reports', new.linked_report_count),
      case when new.status = 'confirmed' then 'ok' else 'wait' end);
  end if;
  if v_ai then
    perform public.sim_step(new.run_id, 'ai_summary', format('AI summary ready (%s)', coalesce(new.ai_source, 'AI')),
      jsonb_build_object('eventId', new.id, 'summary', left(new.ai_summary, 600), 'source', new.ai_source, 'live', true), 'ok');
  end if;
  return null;
end $$;

revoke all on function public.sim_event_progress() from public, anon, authenticated;
grant execute on function public.sim_event_progress() to service_role;
