-- Mobile (citizen app) identity, on top of the admin backend.
--   Phone sign-in (Supabase Auth OTP) → app_metadata.role = 'citizen' (read by public.app_role())
--   → one profile per auth user → ONE reporter per phone, shared with SMS and USSD reports.
-- Reuses the admin phone identity (normalize_phone, phone_hash, phone_mask, reporter_for_phone).
-- Backward compatible: new tables, functions and triggers; one nullable column on reporters.

-- ── Mobile settings (non-secret, stored in the admin app_config table) ──────
insert into public.app_config (key, value) values
  ('mobile_trusted_observer', '{"minTrust":0.8,"minMatched":6}'),
  ('mobile_evidence_limits', '{"maxFiles":4,"imageMaxBytes":10485760,"videoMaxBytes":62914560,"videoMaxDurationS":60,"imageTypes":["image/jpeg","image/png","image/webp","image/heic"],"videoTypes":["video/mp4","video/quicktime","video/3gpp"]}'),
  ('mobile_avatar_limits', '{"maxBytes":2097152,"types":["image/jpeg","image/png","image/webp"]}'),
  ('mobile_retention', '{"evidenceDays":365,"orphanUploadDays":7,"deviceInactiveDays":90,"onAccountDelete":"anonymize"}'),
  ('staff_signup_emails', '')
on conflict (key) do nothing;

create or replace function public.app_config_json(p_key text) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((select value::jsonb from public.app_config where key = p_key and value like '{%'), '{}'::jsonb)
$$;

-- ── Trusted Observer: automatic threshold, admin override ───────────────────
-- observer_override: null = automatic rule, true = granted by an admin, false = revoked by an admin.
-- The automatic rule only promotes; an admin demotes by setting observer_override = false.
alter table public.reporters add column if not exists observer_override boolean;

create or replace function public.apply_trusted_observer_rule() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare v jsonb := public.app_config_json('mobile_trusted_observer');
begin
  if new.observer_override is not null then
    new.trusted_observer := new.observer_override;
  elsif not new.trusted_observer
        and new.trust_score >= coalesce((v ->> 'minTrust')::float8, 0.8)
        and new.matched_count >= coalesce((v ->> 'minMatched')::int, 6) then
    new.trusted_observer := true;
  end if;
  return new;
end $$;

create trigger reporters_trusted_observer
  before insert or update of trust_score, matched_count, observer_override, trusted_observer on public.reporters
  for each row execute function public.apply_trusted_observer_rule();

-- ── Profiles ────────────────────────────────────────────────────────────────
create table public.profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  reporter_id uuid references public.reporters(id) on delete set null,
  display_name text check (display_name is null or char_length(display_name) between 1 and 60),
  avatar_path text check (avatar_path is null or char_length(avatar_path) <= 200),
  preferred_language text not null default 'en' check (preferred_language in ('en','fr')),
  home_neighbourhood text references public.zones(id),
  alert_zones text[] not null default '{}',
  role text not null default 'citizen' check (role in ('citizen','observer','responder','analyst','admin')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);
create index profiles_reporter_idx on public.profiles (reporter_id);
-- This project exposes nothing automatically: grants are explicit (client grants are in mobile_rls).
grant all on public.profiles to service_role;

-- New phone users get app_metadata.role = 'citizen'. Staff accounts (email) keep the role an admin gives them.
create or replace function public.auth_user_default_role() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if coalesce(new.phone, '') <> '' and coalesce(new.raw_app_meta_data ->> 'role', '') = '' then
    new.raw_app_meta_data := coalesce(new.raw_app_meta_data, '{}'::jsonb) || jsonb_build_object('role', 'citizen');
  end if;
  return new;
end $$;

-- Creates or refreshes the profile of a phone user and links it to the reporter of that phone.
-- Before the code is verified, it only looks up an existing reporter (an OTP request for someone
-- else's number never touches their reporter). Once phone_confirmed_at is set, the reporter is
-- created if needed and marked verified by 'otp' (reporter_for_phone).
create or replace function public.link_user_to_reporter(p_user_id uuid) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare u auth.users; v_e164 text; r public.reporters; v_reporter uuid;
begin
  select * into u from auth.users where id = p_user_id;
  if not found or coalesce(u.phone, '') = '' then return null; end if;
  -- auth.users.phone is international without '+' (e.g. 237680123456).
  v_e164 := public.normalize_phone(case when u.phone like '+%' then u.phone else '+' || u.phone end);
  if v_e164 is null then return null; end if;

  if u.phone_confirmed_at is not null then
    r := public.reporter_for_phone(v_e164, 'otp', 'device', null);
    v_reporter := r.id;
  else
    select id into v_reporter from public.reporters where phone_hash = public.phone_hash(v_e164);
  end if;

  insert into public.profiles (user_id, reporter_id, role, preferred_language, home_neighbourhood)
  select p_user_id, v_reporter, coalesce(nullif(u.raw_app_meta_data ->> 'role', ''), 'citizen'),
         coalesce((select case when language in ('en','fr') then language end from public.reporters where id = v_reporter), 'en'),
         (select zone_id from public.reporters where id = v_reporter)
  on conflict (user_id) do update
    set reporter_id = coalesce(excluded.reporter_id, public.profiles.reporter_id), updated_at = now();
  return v_reporter;
end $$;

create or replace function public.handle_auth_user_created() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform public.link_user_to_reporter(new.id);
  return null;
end $$;

create or replace function public.handle_auth_user_phone() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.phone is distinct from old.phone or new.phone_confirmed_at is distinct from old.phone_confirmed_at then
    perform public.link_user_to_reporter(new.id);
  end if;
  return null;
end $$;

create trigger on_auth_user_role before insert on auth.users
  for each row execute function public.auth_user_default_role();
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_auth_user_created();
create trigger on_auth_user_phone after update of phone, phone_confirmed_at on auth.users
  for each row execute function public.handle_auth_user_phone();

-- Phone users created before this migration get their profile now.
select public.link_user_to_reporter(id) from auth.users where coalesce(phone, '') <> '';

-- ── Before User Created hook: phone sign-ups only (plus listed staff emails) ─
-- Enable in Auth → Hooks → Before User Created: pg-functions://postgres/public/hook_before_user_created
-- Staff accounts: add their email to app_config 'staff_signup_emails' (comma separated) before creating them.
create or replace function public.hook_before_user_created(event jsonb) returns jsonb
language plpgsql stable set search_path = public, pg_temp as $$
declare
  v_phone text := coalesce(event -> 'user' ->> 'phone', '');
  v_email text := lower(coalesce(event -> 'user' ->> 'email', ''));
  v_allow text;
begin
  if v_phone <> '' or (event -> 'user' -> 'app_metadata' ->> 'provider') = 'phone' then
    return '{}'::jsonb;
  end if;
  select value into v_allow from public.app_config where key = 'staff_signup_emails';
  if v_email <> '' and v_email = any (string_to_array(lower(replace(coalesce(v_allow, ''), ' ', '')), ',')) then
    return '{}'::jsonb;
  end if;
  return jsonb_build_object('error', jsonb_build_object('http_code', 403,
    'message', 'Sign up with your phone number in the Fako Watch app.'));
end $$;

grant usage on schema public to supabase_auth_admin;
grant select on public.app_config to supabase_auth_admin;
create policy auth_admin_read_staff_emails on public.app_config for select to supabase_auth_admin
  using (key = 'staff_signup_emails');
grant execute on function public.hook_before_user_created(jsonb) to supabase_auth_admin;

-- ── Function privileges ─────────────────────────────────────────────────────
do $$
declare f text;
begin
  foreach f in array array[
    'app_config_json(text)', 'link_user_to_reporter(uuid)', 'auth_user_default_role()',
    'handle_auth_user_created()', 'handle_auth_user_phone()', 'apply_trusted_observer_rule()'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
  execute 'revoke all on function public.hook_before_user_created(jsonb) from public, anon, authenticated';
end $$;
