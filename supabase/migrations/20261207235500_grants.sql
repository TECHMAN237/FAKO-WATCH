-- Explicit grants. This project does not expose new tables to the Data API automatically, so every role
-- gets exactly what it needs. RLS policies still decide which rows `authenticated` can read.
--   service_role  : everything (Edge Functions)
--   authenticated : SELECT on dashboard tables (filtered by RLS); reporters only through the column grant
--   anon          : nothing (the app uses get_public_feed and the Edge Functions)

grant usage on schema public to anon, authenticated, service_role;
grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;
alter default privileges in schema public grant all on tables to service_role;
alter default privileges in schema public grant all on sequences to service_role;

grant select on public.regions, public.zones, public.sensors, public.seismic_readings, public.seismoscope_readings,
  public.sensor_heartbeats, public.events, public.reports, public.event_links, public.alert_rules, public.alerts,
  public.outbox, public.app_messages, public.notifications, public.ai_messages to authenticated;
grant select (id, phone_masked, display_name, verified, verification, trusted_observer, trust_score, reports_count,
              matched_count, zone_id, language, provenance, created_at) on public.reporters to authenticated;

-- Helpers used inside RLS policies and RPCs run with the caller's rights.
grant execute on function public.app_role(), public.is_staff(), public.require_role(text[]),
  public.iso(timestamptz), public.ms(timestamptz), public.from_ms(bigint) to anon, authenticated, service_role;
