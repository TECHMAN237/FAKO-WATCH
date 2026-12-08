-- Row Level Security for citizens (role 'citizen') and anonymous clients.
-- Admin policies are untouched; these policies are added next to them.
--   anon        : public_events (and zones) only
--   citizen     : own profile, own devices, own reports (read only), own notifications + public broadcasts
--   no citizen policy on sensors, readings, heartbeats, reporters, event_links, alerts, alert_rules, outbox,
--   notifications (analyst), ai_messages, ussd_sessions, push_queue, rate_limits: RLS denies by default.
-- Writes from the app go through the Edge Functions (service role), except the few columns granted below.

alter table public.profiles enable row level security;
alter table public.devices enable row level security;
alter table public.user_notifications enable row level security;
alter table public.app_message_reads enable row level security;
alter table public.push_queue enable row level security;
alter table public.rate_limits enable row level security;
alter table public.public_event_cards enable row level security;

-- ── profiles ────────────────────────────────────────────────────────────────
create policy own_read on public.profiles for select to authenticated
  using (user_id = (select auth.uid()));
create policy own_update on public.profiles for update to authenticated
  using (user_id = (select auth.uid()) and deleted_at is null)
  with check (user_id = (select auth.uid()));
create policy staff_read on public.profiles for select to authenticated using (public.is_staff());
revoke all on public.profiles from anon, authenticated;
grant select on public.profiles to authenticated;
grant update (display_name, preferred_language, home_neighbourhood, alert_zones) on public.profiles to authenticated;

-- ── devices ─────────────────────────────────────────────────────────────────
create policy own_read on public.devices for select to authenticated
  using (user_id = (select auth.uid()));
create policy own_update on public.devices for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));
revoke all on public.devices from anon, authenticated;
grant select on public.devices to authenticated;
grant update (language, neighbourhood, active) on public.devices to authenticated;

-- ── reports: a citizen reads their own (app reports, and SMS/USSD reports of their phone) ──
create policy citizen_read_own on public.reports for select to authenticated
  using (
    user_id = (select auth.uid())
    or reporter_id = (select p.reporter_id from public.profiles p
                       where p.user_id = (select auth.uid()) and p.deleted_at is null)
  );
-- No insert/update/delete policy for citizens: reports are written by submit-report, sms-webhook, ussd-webhook.

-- ── inbox ───────────────────────────────────────────────────────────────────
create policy own_read on public.user_notifications for select to authenticated
  using (user_id = (select auth.uid()));
create policy own_mark_read on public.user_notifications for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));
revoke all on public.user_notifications from anon, authenticated;
grant select on public.user_notifications to authenticated;
grant update (read_at) on public.user_notifications to authenticated;

-- Public broadcasts: every signed-in user. Anonymous clients read them through public-feed.
create policy signed_in_read on public.app_messages for select to authenticated using (true);

create policy own_read on public.app_message_reads for select to authenticated
  using (user_id = (select auth.uid()));
create policy own_insert on public.app_message_reads for insert to authenticated
  with check (user_id = (select auth.uid()));
revoke all on public.app_message_reads from anon, authenticated;
grant select, insert on public.app_message_reads to authenticated;

-- ── public events and zones: everyone ──────────────────────────────────────
create policy public_read on public.public_event_cards for select to anon, authenticated using (true);
revoke all on public.public_event_cards, public.public_events from anon, authenticated;
grant select on public.public_event_cards, public.public_events to anon, authenticated;

create policy public_read on public.zones for select to anon, authenticated using (true);
grant select on public.zones to anon, authenticated;

-- Already granted by the admin grants migration; repeated so this file stands on its own.
grant select on public.reports, public.app_messages to authenticated;

-- ── server-only tables ──────────────────────────────────────────────────────
revoke all on public.push_queue, public.rate_limits from anon, authenticated;
