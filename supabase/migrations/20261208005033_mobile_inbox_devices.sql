-- Mobile data model: reports from the app, the app inbox, push devices, the push queue, avatars, rate limits.
-- Additive only. The admin `notifications` table stays the analyst queue; the citizen inbox is:
--   • public broadcasts  → public.app_messages (admin table, extended here)
--   • personal messages  → public.user_notifications (new)

-- ── Reports sent from the app ───────────────────────────────────────────────
-- Idempotency of the offline queue reuses the admin column reports.client_report_id (unique).
alter table public.reports add column if not exists user_id uuid references auth.users(id) on delete set null;
create index if not exists reports_user_idx on public.reports (user_id, felt_at desc);

-- ── Public broadcasts: app_messages (admin) gets French titles, an event link and data ──
alter table public.app_messages
  add column if not exists title_fr text,
  add column if not exists headline_fr text,
  add column if not exists event_id uuid references public.events(id) on delete set null,
  add column if not exists data jsonb not null default '{}'::jsonb;
create index if not exists app_messages_time_idx on public.app_messages (created_at desc);
create unique index if not exists app_messages_weekly_once on public.app_messages ((data ->> 'weekStart')) where kind = 'weekly';

-- Read state of public broadcasts, per user.
create table public.app_message_reads (
  user_id uuid not null references auth.users(id) on delete cascade,
  message_id uuid not null references public.app_messages(id) on delete cascade,
  read_at timestamptz not null default now(),
  primary key (user_id, message_id)
);

-- ── Personal notifications ──────────────────────────────────────────────────
create table public.user_notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  type text not null check (type in ('report_update')),
  language text not null default 'en' check (language in ('en','fr')),
  title text not null check (char_length(title) <= 120),
  body text not null check (char_length(body) <= 500),
  event_id uuid references public.events(id) on delete set null,
  report_id uuid references public.reports(id) on delete set null,
  data jsonb not null default '{}'::jsonb,
  read_at timestamptz,
  provenance text not null default 'device',
  created_at timestamptz not null default now()
);
create index user_notifications_user_idx on public.user_notifications (user_id, created_at desc);
create unique index user_notifications_once on public.user_notifications (user_id, report_id, type) where report_id is not null;

-- ── Push devices ────────────────────────────────────────────────────────────
create table public.devices (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  push_token text not null unique check (char_length(push_token) between 10 and 4096),
  provider text not null default 'expo' check (provider in ('expo','fcm')),
  platform text not null check (platform in ('android','ios','web')),
  language text not null default 'en' check (language in ('en','fr')),
  neighbourhood text references public.zones(id),
  app_version text check (app_version is null or char_length(app_version) <= 32),
  active boolean not null default true,
  failure_count int not null default 0,
  last_error text,
  last_seen timestamptz not null default now(),
  deactivated_at timestamptz,
  created_at timestamptz not null default now()
);
create index devices_user_idx on public.devices (user_id);
create index devices_zone_idx on public.devices (neighbourhood) where active;

-- ── Push queue (work queue; deliveries are also logged in the admin outbox) ─
create table public.push_queue (
  id uuid primary key default gen_random_uuid(),
  device_id uuid not null references public.devices(id) on delete cascade,
  app_message_id uuid references public.app_messages(id) on delete cascade,
  user_notification_id uuid references public.user_notifications(id) on delete cascade,
  title text not null,
  body text not null,
  data jsonb not null default '{}'::jsonb,
  status text not null default 'pending' check (status in ('pending','sent','mocked','failed','skipped')),
  attempts int not null default 0,
  ticket_id text,
  receipt_checked_at timestamptz,
  error text,
  provenance text not null default 'device',
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  check (app_message_id is not null or user_notification_id is not null),
  unique (device_id, app_message_id),
  unique (device_id, user_notification_id)
);
create index push_queue_pending_idx on public.push_queue (created_at) where status = 'pending';
create index push_queue_receipts_idx on public.push_queue (sent_at) where status = 'sent' and ticket_id is not null and receipt_checked_at is null;

-- ── Avatars (private; read through signed URLs) ─────────────────────────────
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('avatars', 'avatars', false, 2097152, array['image/jpeg','image/png','image/webp'])
on conflict (id) do nothing;

-- ── Rate limits (fixed windows, used by the mobile Edge Functions) ──────────
create table public.rate_limits (
  bucket text not null,
  subject text not null,            -- user id or a hash of the client IP, never a phone number
  window_start timestamptz not null,
  hits int not null default 0,
  primary key (bucket, subject, window_start)
);

create or replace function public.rate_limit_take(p_bucket text, p_subject text, p_max int, p_window_s int) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_start timestamptz := to_timestamp(floor(extract(epoch from now()) / p_window_s) * p_window_s);
  v_hits int;
begin
  insert into public.rate_limits as r (bucket, subject, window_start, hits) values (p_bucket, p_subject, v_start, 1)
  on conflict (bucket, subject, window_start) do update set hits = r.hits + 1
  returning hits into v_hits;
  return jsonb_build_object('allowed', v_hits <= p_max, 'remaining', greatest(p_max - v_hits, 0),
                            'resetAt', public.iso(v_start + make_interval(secs => p_window_s)));
end $$;

revoke all on function public.rate_limit_take(text, text, int, int) from public, anon, authenticated;
grant execute on function public.rate_limit_take(text, text, int, int) to service_role;

-- This project exposes nothing automatically: grants are explicit (client grants are in mobile_rls).
grant all on public.app_message_reads, public.user_notifications, public.devices, public.push_queue, public.rate_limits
  to service_role;
