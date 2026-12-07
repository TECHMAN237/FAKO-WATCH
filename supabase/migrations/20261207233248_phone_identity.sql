-- One phone identity for every channel (app, SMS, USSD): the same person gets ONE reporter.
-- normalize_phone → E.164 (+237XXXXXXXXX for Cameroon numbers), phone_hash → HMAC-SHA256 with a pepper kept
-- in Vault (never in git), phone_mask → "+237 6•• •• 34 56" for display. Server only (service role).

select vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'fako_phone_pepper', 'HMAC pepper for phone number hashes')
where not exists (select 1 from vault.secrets where name = 'fako_phone_pepper');

create or replace function public.normalize_phone(p_raw text) returns text
language plpgsql immutable set search_path = public, pg_temp as $$
declare d text := regexp_replace(coalesce(p_raw, ''), '[^0-9]', '', 'g');
begin
  if d like '00%' then d := substr(d, 3); end if;
  if length(d) = 9 and d ~ '^[26]' then return '+237' || d; end if;          -- local Cameroon number
  if length(d) = 12 and d like '237%' then return '+' || d; end if;
  if length(d) between 8 and 15 and coalesce(p_raw, '') ~ '^\s*(\+|00)' then return '+' || d; end if;  -- other countries
  return null;
end $$;

create or replace function public.phone_hash(p_e164 text) returns text
language sql stable security definer set search_path = public, extensions, pg_temp as $$
  select encode(extensions.hmac(p_e164, (select decrypted_secret from vault.decrypted_secrets where name = 'fako_phone_pepper'), 'sha256'), 'hex')
$$;

create or replace function public.phone_mask(p_e164 text) returns text
language sql immutable set search_path = public, pg_temp as $$
  select case
    when p_e164 ~ '^\+237[0-9]{9}$' then '+237 ' || substr(p_e164, 5, 1) || '•• •• ' || substr(p_e164, 10, 2) || ' ' || substr(p_e164, 12, 2)
    when p_e164 is null then null
    else left(p_e164, 4) || repeat('•', greatest(length(p_e164) - 8, 1)) || right(p_e164, 4) end
$$;

-- Find or create the reporter for a phone number (used by submit-report, sms-webhook, ussd-webhook).
create or replace function public.reporter_for_phone(p_e164 text, p_verification text, p_provenance text default 'device', p_language text default null)
returns public.reporters language plpgsql security definer set search_path = public, pg_temp as $$
declare r public.reporters; v_hash text := public.phone_hash(p_e164);
begin
  insert into public.reporters (phone_hash, phone_masked, verified, verification, provenance, language)
  values (v_hash, public.phone_mask(p_e164), p_verification in ('network','otp','mock'), p_verification, p_provenance, coalesce(p_language, 'en'))
  on conflict (phone_hash) do update set
    verified = public.reporters.verified or excluded.verified,
    verification = case when public.reporters.verification = 'otp' then 'otp' else excluded.verification end
  returning * into r;
  return r;
end $$;

revoke all on function public.phone_hash(text) from public, anon, authenticated;
revoke all on function public.reporter_for_phone(text, text, text, text) from public, anon, authenticated;
grant execute on function public.phone_hash(text) to service_role;
grant execute on function public.reporter_for_phone(text, text, text, text) to service_role;
grant execute on function public.normalize_phone(text), public.phone_mask(text) to service_role;
