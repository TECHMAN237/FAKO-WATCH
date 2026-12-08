-- Stop a simulation run from the dashboard (simulation-stop Edge Function).
-- A stopped run is no longer active: the one-run-at-a-time index (status in starting/running/fusing) frees the slot
-- at once, and simulation-reset / simulation-start already treat it as finished. simulation-start's background work
-- re-reads the status before every step and stops there.

-- 1. New status 'stopped'.
alter table public.simulation_runs drop constraint if exists simulation_runs_status_check;
alter table public.simulation_runs add constraint simulation_runs_status_check
  check (status in ('starting', 'running', 'fusing', 'done', 'failed', 'stopped'));

-- 2. Stops one active run: status + finished_at (the timeline triggers only log while finished_at is null), the Wokwi
--    shake command expired (pending or already picked up), the run's [EXERCISE] alerts not delivered yet cancelled,
--    and one 'stopped' step on the timeline. Returns { stopped: false } when the run had already finished.
create or replace function public.stop_simulation_run(p_run uuid, p_by text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v public.simulation_runs;
  n_cmds int;
  n_alerts int;
  n_sent int;
begin
  update public.simulation_runs set status = 'stopped', finished_at = now()
   where id = p_run and status in ('starting', 'running', 'fusing')
  returning * into v;
  if not found then return jsonb_build_object('stopped', false); end if;

  update public.device_commands set status = 'expired' where run_id = p_run and status in ('pending', 'acked');
  get diagnostics n_cmds = row_count;
  update public.alerts set status = 'cancelled' where run_id = p_run and status in ('pending_approval', 'queued');
  get diagnostics n_alerts = row_count;
  select count(*) into n_sent from public.alerts where run_id = p_run and status = 'sent';

  perform public.sim_step(p_run, 'stopped',
    format('%s stopped by %s', v.code, coalesce(nullif(p_by, ''), 'staff'))
      || case when n_cmds > 0 then format(' · Wokwi command cancelled') else '' end
      || case when n_alerts > 0 then format(' · %s exercise alert(s) cancelled', n_alerts) else '' end
      || case when n_sent > 0 then format(' · %s exercise alert(s) already sent before the stop went to test recipients only', n_sent) else '' end,
    jsonb_build_object('by', p_by, 'commandsExpired', n_cmds, 'alertsCancelled', n_alerts, 'alertsAlreadySent', n_sent),
    'warn');
  return jsonb_build_object('stopped', true, 'code', v.code, 'commandsExpired', n_cmds, 'alertsCancelled', n_alerts, 'alertsAlreadySent', n_sent);
end $$;
revoke all on function public.stop_simulation_run(uuid, text) from public, anon, authenticated;
grant execute on function public.stop_simulation_run(uuid, text) to service_role;

-- 3. A fusion pass already under way when the stop arrives can still create an alert for the run's event. It is
--    created cancelled (exercise alerts already go to test recipients only; this keeps a stop a stop). Runs after
--    alerts_guard and alerts_mark_exercise (BEFORE triggers fire in name order), so run_id is set by then.
create or replace function public.cancel_alert_of_stopped_run() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.run_id is not null and new.status in ('pending_approval', 'queued')
     and exists (select 1 from public.simulation_runs r where r.id = new.run_id and r.status = 'stopped') then
    new.status := 'cancelled';
  end if;
  return new;
end $$;
drop trigger if exists alerts_stopped_run on public.alerts;
create trigger alerts_stopped_run before insert on public.alerts for each row execute function public.cancel_alert_of_stopped_run();
revoke all on function public.cancel_alert_of_stopped_run() from public, anon, authenticated;
grant execute on function public.cancel_alert_of_stopped_run() to service_role;

-- 4. The "[EXERCISE] alert queued" timeline step, like event progress (20261208130200), is logged only while the run
--    is open, so a stopped or finished run does not show an alert as queued. Same function as 20261208130000 otherwise.
create or replace function public.sim_alert_queued() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not new.exercise or new.run_id is null then return null; end if;
  if not exists (select 1 from public.simulation_runs r where r.id = new.run_id and r.finished_at is null) then
    return null;
  end if;
  perform public.sim_step(new.run_id, 'alert_exercise_queued',
    format('[EXERCISE] %s Level %s %s, test recipients only (%s)',
           replace(new.kind, '_', ' '), coalesce(new.level, 0),
           case when new.status = 'pending_approval' then 'waiting for analyst approval' else 'queued' end,
           coalesce(array_to_string(new.zones, ', '), '')),
    jsonb_build_object('alertId', new.id, 'kind', new.kind, 'level', new.level, 'status', new.status, 'zones', to_jsonb(new.zones)),
    case when new.status = 'pending_approval' then 'wait' else 'ok' end);
  return null;
end $$;
revoke all on function public.sim_alert_queued() from public, anon, authenticated;
grant execute on function public.sim_alert_queued() to service_role;
