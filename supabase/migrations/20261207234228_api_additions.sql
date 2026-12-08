-- API additions: verification ranking, alert subscribers managed from the dashboard.

-- A reporter's verification only goes up: otp > network > mock. NULL never erases it.
create or replace function public.reporter_for_phone(p_e164 text, p_verification text, p_provenance text default 'device', p_language text default null)
returns public.reporters language plpgsql security definer set search_path = public, pg_temp as $$
declare r public.reporters; v_hash text := public.phone_hash(p_e164);
begin
  insert into public.reporters (phone_hash, phone_masked, verified, verification, provenance, language)
  values (v_hash, public.phone_mask(p_e164), coalesce(p_verification in ('network','otp','mock'), false), p_verification, p_provenance, coalesce(p_language, 'en'))
  on conflict (phone_hash) do update set
    verified = public.reporters.verified or excluded.verified,
    verification = case
      when excluded.verification is null then public.reporters.verification
      when (case public.reporters.verification when 'otp' then 3 when 'network' then 2 when 'mock' then 1 else 0 end)
           >= (case excluded.verification when 'otp' then 3 when 'network' then 2 when 'mock' then 1 else 0 end)
        then public.reporters.verification
      else excluded.verification end
  returning * into r;
  return r;
end $$;

-- Admin: add or update an SMS subscriber (resident or responder) for some zones ('all' = every zone).
create or replace function public.admin_add_subscriber(p_phone text, p_zones text[], p_language text default 'en', p_role text default 'resident', p_test boolean default false)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_e164 text := public.normalize_phone(p_phone); v_id uuid;
begin
  perform public.require_role(array['admin']);
  if v_e164 is null then raise exception 'invalid phone number'; end if;
  if p_language not in ('en','fr') then raise exception 'language must be en or fr'; end if;
  v_id := public.subscriber_upsert(v_e164, public.phone_hash(v_e164), public.phone_mask(v_e164), p_zones, p_language, p_role, p_test);
  return jsonb_build_object('id', v_id, 'masked', public.phone_mask(v_e164), 'zones', to_jsonb(p_zones), 'role', p_role, 'language', p_language, 'testNumber', p_test);
end $$;

create or replace function public.get_subscribers() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public.require_role(array['admin','analyst']);
  return coalesce((select jsonb_agg(jsonb_build_object('id', id, 'masked', phone_masked, 'zones', to_jsonb(zone_ids), 'language', language,
      'role', role, 'active', active, 'testNumber', test_number, 'createdAt', public.iso(created_at)) order by role, created_at)
    from public.alert_subscribers), '[]');
end $$;

revoke all on function public.admin_add_subscriber(text, text[], text, text, boolean) from public, anon;
revoke all on function public.get_subscribers() from public, anon;
grant execute on function public.admin_add_subscriber(text, text[], text, text, boolean), public.get_subscribers() to authenticated, service_role;
revoke all on function public.reporter_for_phone(text, text, text, text) from public, anon, authenticated;
grant execute on function public.reporter_for_phone(text, text, text, text) to service_role;
