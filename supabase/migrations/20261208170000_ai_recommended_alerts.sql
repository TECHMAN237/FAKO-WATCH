-- AI-recommended danger alerts (mission 2026-12-08). EN/FR only (no Pidgin).
--   A. Simulation stop in two steps: 'stopping' (no new data, final fusion + final analysis) then 'stopped'.
--   B. ai_analyses: one row per AI analysis of an event (engine values snapshotted here, never taken from the AI).
--   C. Recommendation engine: alert_rules.mode + thresholds, recommendation_criteria() (deterministic, used by the
--      server and the dashboard), alert_recommendations (one per event).
--   D. Dispatch: alerts.severity 'danger', expires_at, payload; devices.is_test; alert_deliveries + acks;
--      danger push fan-out and cancel ("all clear"); get_active_danger_alerts() for the app's fallback poll.
--   E. audit_log for every decision (send, dismiss, cancel, mode change).
-- Safety (unchanged and enforced here too): an alert on a simulated event is an exercise (alerts_mark_exercise) and
-- its danger push only reaches devices flagged is_test.

-- ── A. Simulation stop ──────────────────────────────────────────────────────
alter table public.simulation_runs add column if not exists stopped_by uuid references auth.users(id) on delete set null;
alter table public.simulation_runs add column if not exists stopped_at timestamptz;
alter table public.simulation_runs drop constraint if exists simulation_runs_status_check;
alter table public.simulation_runs add constraint simulation_runs_status_check
  check (status in ('starting', 'running', 'fusing', 'stopping', 'done', 'failed', 'stopped'));
-- 'stopping' still holds the one-run slot: the final fusion and analysis belong to this run.
drop index if exists public.simulation_runs_one_active;
create unique index simulation_runs_one_active on public.simulation_runs ((true))
  where status in ('starting', 'running', 'fusing', 'stopping');

drop function if exists public.stop_simulation_run(uuid, text);
-- Step 1 of a stop: status 'stopping' (simulation-start's loop exits at its next check), Wokwi command expired,
-- automatic exercise alerts not sent yet cancelled. finished_at stays null until finish_simulation_run.
create or replace function public.stop_simulation_run(p_run uuid, p_by text, p_user uuid default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v public.simulation_runs; n_cmds int; n_alerts int;
begin
  update public.simulation_runs set status = 'stopping', stopped_by = p_user, stopped_at = now()
   where id = p_run and status in ('starting', 'running', 'fusing')
  returning * into v;
  if not found then return jsonb_build_object('stopped', false); end if;
  update public.device_commands set status = 'expired' where run_id = p_run and status in ('pending', 'acked');
  get diagnostics n_cmds = row_count;
  update public.alerts set status = 'cancelled' where run_id = p_run and auto and status in ('pending_approval', 'queued');
  get diagnostics n_alerts = row_count;
  perform public.sim_step(p_run, 'stop_requested',
    format('Stop requested by %s · no new data · final fusion and final analysis next', coalesce(nullif(p_by, ''), 'staff'))
      || case when n_cmds > 0 then ' · Wokwi command cancelled' else '' end
      || case when n_alerts > 0 then format(' · %s automatic exercise alert(s) cancelled', n_alerts) else '' end,
    jsonb_build_object('by', p_by, 'commandsExpired', n_cmds, 'alertsCancelled', n_alerts), 'warn');
  return jsonb_build_object('stopped', true, 'code', v.code, 'origin', public.iso(v.origin_time), 'commandsExpired', n_cmds, 'alertsCancelled', n_alerts);
end $$;
revoke all on function public.stop_simulation_run(uuid, text, uuid) from public, anon, authenticated;
grant execute on function public.stop_simulation_run(uuid, text, uuid) to service_role;

-- Step 2: after the final fusion and analysis. "Stopped by <name> at <time>" on the timeline.
create or replace function public.finish_simulation_run(p_run uuid, p_by text, p_summary jsonb default '{}'::jsonb) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare v public.simulation_runs;
begin
  update public.simulation_runs set status = 'stopped', finished_at = now(), summary = coalesce(p_summary, '{}'::jsonb)
   where id = p_run and status = 'stopping' returning * into v;
  if not found then return false; end if;
  perform public.sim_step(p_run, 'stopped_by_user',
    format('Stopped by %s at %s', coalesce(nullif(p_by, ''), 'staff'), to_char(coalesce(v.stopped_at, now()) at time zone 'Africa/Douala', 'HH24:MI:SS')),
    jsonb_build_object('by', p_by, 'stoppedAt', public.iso(v.stopped_at)), 'warn');
  return true;
end $$;
revoke all on function public.finish_simulation_run(uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.finish_simulation_run(uuid, text, jsonb) to service_role;

-- Only AUTOMATIC alerts of a stopping/stopped run are created cancelled (a fusion pass already under way). An alert
-- an analyst sends from a recommendation after the stop is a human decision and goes out.
create or replace function public.cancel_alert_of_stopped_run() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.run_id is not null and new.auto and new.status in ('pending_approval', 'queued')
     and exists (select 1 from public.simulation_runs r where r.id = new.run_id and r.status in ('stopping', 'stopped')) then
    new.status := 'cancelled';
  end if;
  return new;
end $$;

-- ── B. AI analyses ─────────────────────────────────────────────────────────
create table if not exists public.ai_analyses (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.events(id) on delete cascade,
  run_id uuid references public.simulation_runs(id) on delete cascade,
  seq int not null,
  engine_confidence int not null,            -- the fusion engine's value at analysis time, never the AI's
  level int not null,                        -- engine level at analysis time
  event_status text,
  verdict text not null check (verdict in ('real_tremor', 'likely_tremor', 'unverified', 'noise')),
  summary text not null,
  flags jsonb not null default '[]'::jsonb,
  sources_count jsonb not null default '{}'::jsonb,
  model text,                                -- model name, or null for a template
  source text not null,                      -- model name or "template:<reason>"
  is_template boolean not null default false,
  rejected text,                             -- why the AI answer was rejected (numbers differ, schema…)
  latency_ms int,
  input_hash text,
  trigger text,
  created_at timestamptz not null default now(),
  unique (event_id, seq)
);
create index if not exists ai_analyses_event_idx on public.ai_analyses (event_id, seq desc);
alter table public.ai_analyses enable row level security;
drop policy if exists staff_read on public.ai_analyses;
create policy staff_read on public.ai_analyses for select to authenticated using (public.is_staff());
grant select on public.ai_analyses to authenticated;
grant all on public.ai_analyses to service_role;

-- Appends one analysis with the engine's current values. Serialized per event (advisory lock) so seq is gapless.
create or replace function public.record_ai_analysis(p_event uuid, p_verdict text, p_summary text, p_flags jsonb, p_source text,
  p_rejected text default null, p_latency_ms int default null, p_input_hash text default null, p_trigger text default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare e public.events; v_seq int; v_row public.ai_analyses;
begin
  perform pg_advisory_xact_lock(hashtext('ai_analyses:' || p_event::text));
  select * into e from public.events where id = p_event;
  if not found then return null; end if;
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

-- ── C. Recommendation rules, criteria and recommendations ──────────────────
alter table public.alert_rules add column if not exists mode text not null default 'ai_recommended';
alter table public.alert_rules drop constraint if exists alert_rules_mode_check;
alter table public.alert_rules add constraint alert_rules_mode_check check (mode in ('ai_recommended', 'automatic'));
alter table public.alert_rules add column if not exists min_analyses int not null default 4;
alter table public.alert_rules drop constraint if exists alert_rules_min_analyses_check;
alter table public.alert_rules add constraint alert_rules_min_analyses_check check (min_analyses between 4 and 6);
-- Named recommend_min_confidence: min_confidence already exists for the approval rule (Level 4–5 at ≥ 70 %).
alter table public.alert_rules add column if not exists recommend_min_confidence int not null default 90;
alter table public.alert_rules drop constraint if exists alert_rules_recommend_min_confidence_check;
alter table public.alert_rules add constraint alert_rules_recommend_min_confidence_check check (recommend_min_confidence between 50 and 100);
alter table public.alert_rules add column if not exists min_agreement numeric(3,2) not null default 0.80;
alter table public.alert_rules drop constraint if exists alert_rules_min_agreement_check;
alter table public.alert_rules add constraint alert_rules_min_agreement_check check (min_agreement between 0.5 and 1);

-- Deterministic criteria (the LLM never decides). agreement = share of the last N analyses whose verdict AND level
-- equal the latest one. Wording: confidence that the event is real and stable, never an eruption probability.
create or replace function public.recommendation_criteria(p_event uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare r public.alert_rules; e public.events; latest public.ai_analyses; n_req int; n int; agree int; total int; v_agreement numeric;
  c_n boolean; c_conf boolean; c_agree boolean; c_level boolean; c_status boolean; v_trend jsonb;
begin
  if not (public.is_staff() or coalesce(auth.role(), '') = 'service_role') then
    raise exception 'staff only' using errcode = '42501';
  end if;
  select * into r from public.alert_rules where active order by updated_at desc limit 1;
  select * into e from public.events where id = p_event;
  if not found then return null; end if;
  n_req := coalesce(r.min_analyses, 4);
  select count(*) into n from public.ai_analyses where event_id = p_event;
  select * into latest from public.ai_analyses where event_id = p_event order by seq desc limit 1;
  select count(*) filter (where verdict = latest.verdict and level = latest.level), count(*) into agree, total
    from (select verdict, level from public.ai_analyses where event_id = p_event order by seq desc limit n_req) x;
  v_agreement := case when total > 0 then round(agree::numeric / total, 2) else 0 end;
  select coalesce(jsonb_agg(jsonb_build_object('seq', seq, 'confidence', engine_confidence, 'level', level, 'verdict', verdict, 'template', is_template, 'at', public.iso(created_at)) order by seq), '[]'::jsonb)
    into v_trend from (select * from public.ai_analyses where event_id = p_event order by seq desc limit 6) t;
  c_n := n >= n_req;
  c_conf := coalesce(latest.engine_confidence, 0) >= coalesce(r.recommend_min_confidence, 90);
  c_agree := v_agreement >= coalesce(r.min_agreement, 0.8);
  c_level := coalesce(e.level, 0) >= coalesce(r.min_level, 3);
  c_status := e.status = 'confirmed';
  return jsonb_build_object(
    'eventId', e.id, 'mode', coalesce(r.mode, 'ai_recommended'), 'ready', c_n and c_conf and c_agree and c_level and c_status,
    'analyses', n, 'minAnalyses', n_req, 'latestConfidence', latest.engine_confidence, 'minConfidence', coalesce(r.recommend_min_confidence, 90),
    'agreement', v_agreement, 'minAgreement', coalesce(r.min_agreement, 0.8), 'agreeing', agree, 'window', total,
    'latestVerdict', latest.verdict, 'level', e.level, 'minLevel', coalesce(r.min_level, 3), 'eventStatus', e.status, 'trend', v_trend,
    'checks', jsonb_build_array(
      jsonb_build_object('key', 'analyses', 'ok', c_n, 'label', format('%s/%s analyses', least(n, n_req), n_req)),
      jsonb_build_object('key', 'confidence', 'ok', c_conf, 'label', format('%s%% ≥ %s%%', coalesce(latest.engine_confidence, 0), coalesce(r.recommend_min_confidence, 90))),
      jsonb_build_object('key', 'agreement', 'ok', c_agree, 'label', format('agreement %s%% ≥ %s%%', round(v_agreement * 100), round(coalesce(r.min_agreement, 0.8) * 100))),
      jsonb_build_object('key', 'level', 'ok', c_level, 'label', format('Level %s ≥ %s', coalesce(e.level, 0), coalesce(r.min_level, 3))),
      jsonb_build_object('key', 'status', 'ok', c_status, 'label', 'confirmed by the engine')));
end $$;
revoke all on function public.recommendation_criteria(uuid) from public, anon;
grant execute on function public.recommendation_criteria(uuid) to authenticated, service_role;

create table if not exists public.alert_recommendations (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null unique references public.events(id) on delete cascade,
  run_id uuid references public.simulation_runs(id) on delete cascade,
  is_exercise boolean not null default false,
  status text not null default 'pending' check (status in ('pending', 'approved', 'sent', 'dismissed', 'expired')),
  mode text not null default 'ai_recommended' check (mode in ('ai_recommended', 'automatic')),
  criteria_snapshot jsonb not null default '{}'::jsonb,
  conclusion jsonb not null default '{}'::jsonb,
  draft jsonb,
  analyst_confirmed boolean not null default false,
  alert_id uuid references public.alerts(id) on delete set null,
  dismiss_reason text,
  decided_by uuid references auth.users(id) on delete set null,
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.alert_recommendations enable row level security;
drop policy if exists staff_read on public.alert_recommendations;
create policy staff_read on public.alert_recommendations for select to authenticated using (public.is_staff());
grant select on public.alert_recommendations to authenticated;
grant all on public.alert_recommendations to service_role;

-- "Confirm event" on the Events page (confirm_event) sets analyst_override + status confirmed.
create or replace function public.sync_recommendation_confirmation() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update public.alert_recommendations set analyst_confirmed = (new.analyst_override and new.status = 'confirmed'), updated_at = now()
   where event_id = new.id and analyst_confirmed is distinct from (new.analyst_override and new.status = 'confirmed');
  return null;
end $$;
drop trigger if exists events_recommendation_confirmation on public.events;
create trigger events_recommendation_confirmation after update of analyst_override, status on public.events
  for each row execute function public.sync_recommendation_confirmation();

-- ── E. Audit log ───────────────────────────────────────────────────────────
create table if not exists public.audit_log (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid references auth.users(id) on delete set null,
  actor_email text,
  action text not null,        -- recommendation_created | recommendation_sent | recommendation_dismissed | alert_cancelled | rules_changed | …
  target_type text, target_id uuid,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists audit_log_created_idx on public.audit_log (created_at desc);
alter table public.audit_log enable row level security;
drop policy if exists staff_read on public.audit_log;
create policy staff_read on public.audit_log for select to authenticated using (public.is_staff());
grant select on public.audit_log to authenticated;
grant all on public.audit_log to service_role;

-- p_actor: the person, when the call comes from an Edge Function (service role: auth.uid() is null there).
create or replace function public.audit(p_action text, p_target_type text, p_target uuid, p_details jsonb default '{}'::jsonb, p_actor uuid default null) returns void
language sql security definer set search_path = public, pg_temp as $$
  insert into public.audit_log (actor_id, actor_email, action, target_type, target_id, details)
  values (coalesce(p_actor, auth.uid()), (select email from auth.users where id = coalesce(p_actor, auth.uid())), p_action, p_target_type, p_target,
          coalesce(p_details, '{}'::jsonb))
$$;
revoke all on function public.audit(text, text, uuid, jsonb, uuid) from public, anon, authenticated;
grant execute on function public.audit(text, text, uuid, jsonb, uuid) to service_role;

create or replace function public.dismiss_recommendation(p_id uuid, p_reason text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v public.alert_recommendations;
begin
  perform public.require_role(array['admin', 'analyst']);
  if coalesce(btrim(p_reason), '') = '' then raise exception 'a reason is required'; end if;
  update public.alert_recommendations set status = 'dismissed', dismiss_reason = left(btrim(p_reason), 500), decided_by = auth.uid(), decided_at = now(), updated_at = now()
   where id = p_id and status = 'pending' returning * into v;
  if not found then raise exception 'this recommendation is not pending'; end if;
  perform public.audit('recommendation_dismissed', 'alert_recommendation', v.id, jsonb_build_object('eventId', v.event_id, 'reason', v.dismiss_reason, 'exercise', v.is_exercise));
  return to_jsonb(v);
end $$;
revoke all on function public.dismiss_recommendation(uuid, text) from public, anon;
grant execute on function public.dismiss_recommendation(uuid, text) to authenticated;

-- Rules (admin): the recommendation mode and thresholds join the existing rule fields. Every change is audited.
create or replace function public.update_alert_rules(p_patch jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare r public.alert_rules; before public.alert_rules;
begin
  perform public.require_role(array['admin']);
  select * into before from public.alert_rules where active order by updated_at desc limit 1;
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
    mode = coalesce(p_patch ->> 'mode', mode),
    min_analyses = coalesce((p_patch ->> 'min_analyses')::int, min_analyses),
    recommend_min_confidence = coalesce((p_patch ->> 'recommend_min_confidence')::int, recommend_min_confidence),
    min_agreement = coalesce((p_patch ->> 'min_agreement')::numeric, min_agreement),
    updated_by = auth.uid(), updated_at = now()
  where active returning * into r;
  perform public.audit(case when before.mode is distinct from r.mode then 'mode_changed' else 'rules_changed' end, 'alert_rules', r.id,
    jsonb_build_object('before', to_jsonb(before) - 'updated_by', 'after', to_jsonb(r) - 'updated_by'));
  return to_jsonb(r) - 'updated_by';
end $$;

-- ── D. Dispatch: danger alerts, test devices, deliveries ───────────────────
alter table public.alerts drop constraint if exists alerts_severity_check;
alter table public.alerts add constraint alerts_severity_check check (severity in ('normal', 'critical', 'danger'));
alter table public.alerts add column if not exists expires_at timestamptz;
alter table public.alerts add column if not exists recommendation_id uuid references public.alert_recommendations(id) on delete set null;
alter table public.alerts add column if not exists payload jsonb;           -- the danger push data (EN/FR), also served to the app's fallback poll
alter table public.alerts add column if not exists cancelled_at timestamptz;
alter table public.alerts add column if not exists cancelled_by uuid references auth.users(id) on delete set null;

alter table public.devices add column if not exists is_test boolean not null default false;

alter table public.user_notifications drop constraint if exists user_notifications_type_check;
alter table public.user_notifications add constraint user_notifications_type_check
  check (type in ('report_update', 'alert_test', 'danger_alert', 'danger_alert_cancel'));

create table if not exists public.alert_deliveries (
  id uuid primary key default gen_random_uuid(),
  alert_id uuid not null references public.alerts(id) on delete cascade,
  device_id uuid not null references public.devices(id) on delete cascade,
  status text not null default 'sent' check (status in ('sent', 'delivered', 'opened', 'stopped', 'acknowledged_safe')),
  sent_at timestamptz not null default now(),
  delivered_at timestamptz, opened_at timestamptz, stopped_at timestamptz, acknowledged_at timestamptz,
  cancel_sent_at timestamptz,
  unique (alert_id, device_id)
);
create index if not exists alert_deliveries_alert_idx on public.alert_deliveries (alert_id);
alter table public.alert_deliveries enable row level security;
drop policy if exists staff_read on public.alert_deliveries;
create policy staff_read on public.alert_deliveries for select to authenticated using (public.is_staff());
grant select on public.alert_deliveries to authenticated;
grant all on public.alert_deliveries to service_role;

-- Queues the danger push for every target device and records one delivery row each.
-- Exercise: only devices flagged is_test. Real: devices in the alert's zones (the caller checked ALERTS_LIVE).
-- p_payload: { type, alert_id, level, is_exercise, title{en,fr}, body{en,fr}, safety_tips{en[],fr[]}, expires_at, event_id }
create or replace function public.danger_alert_fanout(p_alert_id uuid, p_payload jsonb, p_alarm boolean default true) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare a public.alerts; d record; v_note uuid; v_lang text; v_title text; v_body text; v_devices int := 0; v_users int := 0; v_last_user uuid;
begin
  select * into a from public.alerts where id = p_alert_id;
  if not found or a.severity <> 'danger' then raise exception 'not a danger alert'; end if;
  for d in
    select dv.id, dv.user_id, coalesce(dv.language, p.preferred_language, 'en') as lang
      from public.devices dv left join public.profiles p on p.user_id = dv.user_id
     where dv.active and dv.user_id is not null
       and (case when a.exercise then dv.is_test
                 else ('all' = any (a.zones) or dv.neighbourhood = any (a.zones) or coalesce(p.alert_zones, '{}') && a.zones
                       or p.home_neighbourhood = any (a.zones)) end)
     order by dv.user_id
  loop
    v_lang := case when d.lang = 'fr' then 'fr' else 'en' end;
    v_title := left(coalesce(p_payload -> 'title' ->> v_lang, p_payload -> 'title' ->> 'en', 'Fako Watch'), 120);
    v_body := left(coalesce(p_payload -> 'body' ->> v_lang, p_payload -> 'body' ->> 'en', ''), 500);
    if v_last_user is distinct from d.user_id then
      insert into public.user_notifications (user_id, type, language, title, body, event_id, data, provenance)
      values (d.user_id, 'danger_alert', v_lang, v_title, v_body, a.event_id, p_payload, case when a.exercise then 'simulator' else 'device' end)
      returning id into v_note;
      v_users := v_users + 1; v_last_user := d.user_id;
    end if;
    insert into public.push_queue (device_id, user_notification_id, title, body, data, provenance)
    values (d.id, v_note, v_title, left(v_body, 400), p_payload || jsonb_build_object('notification_id', v_note, 'alarm', p_alarm),
            case when a.exercise then 'simulator' else 'device' end);
    insert into public.alert_deliveries (alert_id, device_id) values (a.id, d.id) on conflict (alert_id, device_id) do nothing;
    v_devices := v_devices + 1;
  end loop;
  if v_devices > 0 then perform public.request_push_dispatch(); end if;
  update public.alerts set recipients = coalesce(recipients, 0) + v_devices where id = a.id;
  return jsonb_build_object('users', v_users, 'devices', v_devices);
end $$;
revoke all on function public.danger_alert_fanout(uuid, jsonb, boolean) from public, anon, authenticated;
grant execute on function public.danger_alert_fanout(uuid, jsonb, boolean) to service_role;

-- "All clear": cancels the alert and pushes danger_alert_cancel to every device that got it (stops ringing alarms).
create or replace function public.danger_alert_cancel_fanout(p_alert_id uuid, p_by uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare a public.alerts; d record; v_note uuid; v_n int := 0; v_title text; v_body text; v_last_user uuid;
begin
  update public.alerts set status = 'cancelled', cancelled_at = now(), cancelled_by = p_by
   where id = p_alert_id and severity = 'danger' and status in ('queued', 'sent') returning * into a;
  if not found then raise exception 'this danger alert is not active'; end if;
  for d in
    select ad.device_id, dv.user_id, coalesce(dv.language, 'en') as lang
      from public.alert_deliveries ad join public.devices dv on dv.id = ad.device_id
     where ad.alert_id = a.id and dv.active order by dv.user_id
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
    update public.alert_deliveries set cancel_sent_at = now() where alert_id = a.id and device_id = d.device_id;
    v_n := v_n + 1;
  end loop;
  if v_n > 0 then perform public.request_push_dispatch(); end if;
  return jsonb_build_object('alertId', a.id, 'devices', v_n);
end $$;
revoke all on function public.danger_alert_cancel_fanout(uuid, uuid) from public, anon, authenticated;
grant execute on function public.danger_alert_cancel_fanout(uuid, uuid) to service_role;

-- Acks from the app (alert-ack). Statuses only move forward; each timestamp is set once.
create or replace function public.record_alert_ack(p_alert uuid, p_device uuid, p_status text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v public.alert_deliveries; rank_new int; rank_old int;
begin
  if p_status not in ('delivered', 'opened', 'stopped', 'acknowledged_safe') then raise exception 'unknown status %', p_status; end if;
  insert into public.alert_deliveries (alert_id, device_id) values (p_alert, p_device) on conflict (alert_id, device_id) do nothing;
  select * into v from public.alert_deliveries where alert_id = p_alert and device_id = p_device for update;
  rank_new := array_position(array['sent', 'delivered', 'opened', 'stopped', 'acknowledged_safe'], p_status);
  rank_old := array_position(array['sent', 'delivered', 'opened', 'stopped', 'acknowledged_safe'], v.status);
  update public.alert_deliveries set
    status = case when rank_new > rank_old then p_status else status end,
    delivered_at = coalesce(delivered_at, now()),
    opened_at = case when p_status in ('opened', 'stopped', 'acknowledged_safe') then coalesce(opened_at, now()) else opened_at end,
    stopped_at = case when p_status in ('stopped', 'acknowledged_safe') then coalesce(stopped_at, now()) else stopped_at end,
    acknowledged_at = case when p_status = 'acknowledged_safe' then coalesce(acknowledged_at, now()) else acknowledged_at end
  where id = v.id returning * into v;
  return to_jsonb(v);
end $$;
revoke all on function public.record_alert_ack(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.record_alert_ack(uuid, uuid, text) to service_role;

-- The app's fallback while it is open (alongside push): active danger alerts for the signed-in citizen, and the
-- ones cancelled in the last 2 h. Exercises only for accounts with a test device.
create or replace function public.get_active_danger_alerts() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_zones text[]; v_test boolean;
begin
  if auth.uid() is null then raise exception 'sign in required' using errcode = '42501'; end if;
  select array_remove(array[p.home_neighbourhood], null) || coalesce(p.alert_zones, '{}') into v_zones from public.profiles p where p.user_id = auth.uid();
  v_zones := coalesce(v_zones, '{}') || coalesce((select array_agg(d.neighbourhood) from public.devices d where d.user_id = auth.uid() and d.active and d.neighbourhood is not null), '{}');
  select exists (select 1 from public.devices d where d.user_id = auth.uid() and d.active and d.is_test) into v_test;
  return jsonb_build_object(
    'alerts', coalesce((select jsonb_agg(a.payload order by a.created_at desc) from public.alerts a
       where a.severity = 'danger' and a.payload is not null and a.status in ('queued', 'sent') and a.expires_at > now()
         and (case when a.exercise then v_test else ('all' = any (a.zones) or a.zones && v_zones) end)), '[]'::jsonb),
    'cancelled', coalesce((select jsonb_agg(a.id) from public.alerts a
       where a.severity = 'danger' and a.status = 'cancelled' and a.cancelled_at > now() - interval '2 hours'
         and (case when a.exercise then v_test else ('all' = any (a.zones) or a.zones && v_zones) end)), '[]'::jsonb));
end $$;
revoke all on function public.get_active_danger_alerts() from public, anon;
grant execute on function public.get_active_danger_alerts() to authenticated;

-- Alerts page: recommendations with their analyses, criteria and delivery stats.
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
                  'deliveries', (select jsonb_build_object('sent', count(*), 'delivered', count(*) filter (where d.delivered_at is not null),
                                   'opened', count(*) filter (where d.opened_at is not null), 'stopped', count(*) filter (where d.stopped_at is not null),
                                   'safe', count(*) filter (where d.acknowledged_at is not null)) from public.alert_deliveries d where d.alert_id = al.id),
                  'smsDelivered', (select count(*) from public.outbox o where o.alert_id = al.id and o.channel = 'sms' and (o.status in ('sent', 'mocked'))))
                 from public.alerts al where al.id = r.alert_id)
    ) order by r.created_at desc)
    from (select * from public.alert_recommendations order by created_at desc limit greatest(1, least(p_limit, 100))) r
    join public.events e on e.id = r.event_id), '[]'::jsonb);
end $$;
revoke all on function public.get_recommendations(int) from public, anon;
grant execute on function public.get_recommendations(int) to authenticated;

-- History: danger fields and delivery stats (same function as 20261208005054 otherwise).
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
        'recommendationId', a.recommendation_id,
        'deliveries', case when a.severity = 'danger' then (select jsonb_build_object('sent', count(*), 'delivered', count(*) filter (where d.delivered_at is not null),
            'opened', count(*) filter (where d.opened_at is not null), 'stopped', count(*) filter (where d.stopped_at is not null),
            'safe', count(*) filter (where d.acknowledged_at is not null)) from public.alert_deliveries d where d.alert_id = a.id) end,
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

-- ── Realtime ───────────────────────────────────────────────────────────────
do $$
declare t text;
begin
  foreach t in array array['ai_analyses', 'alert_recommendations', 'alert_deliveries', 'alerts'] loop
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;
