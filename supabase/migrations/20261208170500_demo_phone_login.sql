-- Hackathon demo sign-in (user decision, 2026-12-08): ANY phone number with the shared code (Edge Function
-- phone-sign-in, DEMO_LOGIN_CODE, default 12345678) gets a citizen session in the app, without SMS. Staff accounts can
-- never sign in this way. Turn it off with:
--   update public.app_config set value = 'off' where key = 'demo_phone_login';
insert into public.app_config (key, value) values ('demo_phone_login', 'on') on conflict (key) do nothing;

-- phone-sign-in looks a number up (auth.users.phone is international without '+'). Service role only.
create or replace function public.auth_user_by_phone(p_phone text) returns table (id uuid, role text)
language sql stable security definer set search_path = public, auth, pg_temp as $$
  select u.id, nullif(u.raw_app_meta_data ->> 'role', '') from auth.users u
   where u.phone = p_phone and u.deleted_at is null
   order by u.created_at limit 1
$$;
revoke all on function public.auth_user_by_phone(text) from public, anon, authenticated;
grant execute on function public.auth_user_by_phone(text) to service_role;
