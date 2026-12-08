-- Stop means stop, enforced by the database. Measured on SIM-7D25: a station pick whose insert was already in flight
-- landed 1.1 s after stopped_at, and two fusion-triggered AI analyses were stored after the stop next to the final one.
--  1. New source rows (station picks, seismoscope readings, reports, device commands) of a run that is stopping or
--     stopped are dropped silently (BEFORE INSERT … RETURN NULL), whatever the code path (simulation-start task in
--     flight, Wokwi posting late, virtual fallback). Silent so that a late device does not retry forever.
--  2. After a stop, the only AI analysis stored for the run's events is the final one (trigger 'final').

create or replace function public.run_is_halted(p_run uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select p_run is not null and exists (select 1 from public.simulation_runs r where r.id = p_run and r.status in ('stopping', 'stopped'))
$$;
revoke all on function public.run_is_halted(uuid) from public, anon, authenticated;

create or replace function public.skip_row_of_halted_run() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.run_id is not null and public.run_is_halted(new.run_id) then
    raise log 'dropped % row for halted run %', tg_table_name, new.run_id;
    return null;
  end if;
  return new;
end $$;

do $$
declare t text;
begin
  foreach t in array array['seismic_readings', 'seismoscope_readings', 'reports', 'device_commands'] loop
    execute format('drop trigger if exists %I on public.%I', t || '_halted_run_guard', t);
    execute format('create trigger %I before insert on public.%I for each row execute function public.skip_row_of_halted_run()', t || '_halted_run_guard', t);
  end loop;
end $$;

-- Same function as 20261208170000, plus: a non-final analysis of a halted run's event is not stored.
create or replace function public.record_ai_analysis(p_event uuid, p_verdict text, p_summary text, p_flags jsonb, p_source text,
  p_rejected text default null, p_latency_ms int default null, p_input_hash text default null, p_trigger text default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare e public.events; v_seq int; v_row public.ai_analyses;
begin
  perform pg_advisory_xact_lock(hashtext('ai_analyses:' || p_event::text));
  select * into e from public.events where id = p_event;
  if not found then return null; end if;
  if coalesce(p_trigger, '') <> 'final' and public.run_is_halted(e.run_id) then return null; end if;
  select coalesce(max(seq), 0) + 1 into v_seq from public.ai_analyses where event_id = p_event;
  insert into public.ai_analyses (event_id, run_id, seq, engine_confidence, level, event_status, verdict, summary, flags, sources_count,
                                  model, source, is_template, rejected, latency_ms, input_hash, trigger)
  values (p_event, e.run_id, v_seq, coalesce(e.confidence, 0), coalesce(e.level, 0), e.status, p_verdict, left(p_summary, 1400),
          coalesce(p_flags, '[]'::jsonb),
          jsonb_build_object('stations', coalesce(e.station_count, 0), 'seismoscopes', coalesce(e.seismoscope_count, 0), 'reports', coalesce(e.linked_report_count, 0)),
          case when p_source like 'template%' then null else p_source end, p_source, p_source like 'template%', p_rejected,
          p_latency_ms, p_input_hash, p_trigger)
  returning * into v_row;
  if e.run_id is not null and exists (select 1 from public.simulation_runs r where r.id = e.run_id and r.finished_at is null) then
    perform public.sim_step(e.run_id, 'ai_analysis',
      format('AI analysis #%s: %s, Level %s, %s%% (engine)%s', v_seq, replace(p_verdict, '_', ' '), coalesce(e.level, 0), coalesce(e.confidence, 0),
             case when p_source like 'template%' then ' · template (' || p_source || ')' else '' end),
      jsonb_build_object('eventId', p_event, 'seq', v_seq, 'verdict', p_verdict, 'confidence', e.confidence, 'level', e.level, 'source', p_source),
      case when p_source like 'template%' then 'warn' else 'ok' end);
  end if;
  return to_jsonb(v_row);
end $$;
revoke all on function public.record_ai_analysis(uuid, text, text, jsonb, text, text, int, text, text) from public, anon, authenticated;
grant execute on function public.record_ai_analysis(uuid, text, text, jsonb, text, text, int, text, text) to service_role;
