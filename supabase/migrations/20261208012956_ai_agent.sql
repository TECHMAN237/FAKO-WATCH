-- AI agent storage and wiring.
--   events.ai_analysis : full EXPLAIN_EVENT answer (verdict, headline, evidence, flags, actions, quality note, public summary, source)
--   reports.ai_tags    : full EXTRACT_REPORT_TAGS answer (damage, injuries, urgent sign, language, suspicious content…)
--   Trigger: every new report with free text is tagged by extract-report-tags (asynchronous, pg_net).
--   pg_cron: weekly-summary on Monday 07:01 UTC rewrites the body of the weekly app message created at 07:00.

alter table public.events add column if not exists ai_analysis jsonb;
alter table public.reports add column if not exists ai_tags jsonb;

create or replace function public.get_event(p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public.require_role(array['admin','analyst','responder']);
  return public.event_json(p_id, true) || (
    select jsonb_build_object('aiAnalysis', e.ai_analysis, 'simulated', e.simulated, 'runCode', s.code)
      from public.events e left join public.simulation_runs s on s.id = e.run_id where e.id = p_id);
end $$;

create or replace function public.get_report(p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public.require_role(array['admin','analyst']);
  return (select jsonb_build_object(
    'id', r.id, 'ref', 'R-' || upper(substr(replace(r.id::text, '-', ''), 1, 6)),
    'channel', r.channel, 'feltAt', public.iso(r.felt_at), 'sentAt', public.iso(r.sent_at), 'receivedAt', public.iso(r.received_at),
    'clientQueued', r.client_queued, 'zoneId', r.neighbourhood, 'zoneName', z.name, 'lat', r.lat, 'lon', r.lon, 'locationSource', r.location_source,
    'shaking', r.shaking_level, 'mmi', r.mmi_estimate, 'freeText', r.free_text, 'rawText', r.raw_text, 'durationS', r.duration_s,
    'sound', r.sound, 'sounds', to_jsonb(r.sounds), 'visibleSigns', to_jsonb(r.visible_signs), 'tagsSource', r.tags_source, 'aiTags', r.ai_tags,
    'evidencePaths', to_jsonb(r.evidence_paths), 'status', r.status, 'flags', to_jsonb(r.flags), 'weight', r.weight, 'checks', r.checks,
    'analystReviewed', r.analyst_reviewed, 'reviewedAt', public.iso(r.reviewed_at),
    'reporter', jsonb_build_object('id', p.id, 'masked', p.phone_masked, 'displayName', p.display_name, 'verified', p.verified,
       'verification', p.verification, 'trustScore', p.trust_score, 'trustedObserver', p.trusted_observer,
       'reportsCount', p.reports_count, 'matchedCount', p.matched_count, 'since', public.iso(p.created_at)),
    'event', case when r.event_id is null then null else public.event_json(r.event_id, false) end,
    'link', (select jsonb_build_object('distanceKm', l.distance_km, 'expectedMmi', l.expected_mmi, 'expectedLevel', l.expected_level, 'matches', l.matches)
               from public.event_links l where l.source_type = 'report' and l.source_id = r.id),
    'provenance', r.provenance)
    from public.reports r join public.reporters p on p.id = r.reporter_id left join public.zones z on z.id = r.neighbourhood
   where r.id = p_id);
end $$;

create or replace function public.on_report_text() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform public.call_function('extract-report-tags', jsonb_build_object('reportId', new.id));
  return null;
end $$;

drop trigger if exists reports_ai_tags on public.reports;
create trigger reports_ai_tags after insert on public.reports for each row
  when (new.free_text is not null and length(btrim(new.free_text)) > 3)
  execute function public.on_report_text();

revoke all on function public.on_report_text() from public, anon, authenticated;
grant execute on function public.on_report_text() to service_role;
revoke all on function public.get_event(uuid), public.get_report(uuid) from public, anon;
grant execute on function public.get_event(uuid), public.get_report(uuid) to authenticated, service_role;

select cron.unschedule('weekly-ai-summary') where exists (select 1 from cron.job where jobname = 'weekly-ai-summary');
select cron.schedule('weekly-ai-summary', '1 7 * * 1', $job$select public.call_function('weekly-summary', '{}'::jsonb)$job$);
