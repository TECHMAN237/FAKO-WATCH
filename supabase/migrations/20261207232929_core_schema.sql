-- Fako Watch core schema.
-- Times are timestamptz and stored in UTC; display is Africa/Douala (UTC+1).
-- Enumerations are text + CHECK so they can grow without type migrations.
-- Phone numbers are never stored in clear in client-readable tables: reporters keep an HMAC hash and a
-- masked form; alert subscribers keep the number encrypted (pgcrypto, key in Vault) and are server-only.

create extension if not exists pg_net with schema extensions;
create extension if not exists pg_cron;
create extension if not exists pgcrypto with schema extensions;

-- ── Regions and zones ───────────────────────────────────────────────────────
create table public.regions (
  id text primary key,
  name text not null,
  center_lat double precision not null,
  center_lon double precision not null,
  radius_km double precision not null default 60,
  timezone text not null default 'Africa/Douala',
  fusion jsonb not null default '{}'::jsonb,          -- overrides of the fusion engine defaults (fusion.ts)
  validation jsonb not null default '{}'::jsonb,      -- overrides of the report validation defaults (reports.ts)
  created_at timestamptz not null default now()
);

create table public.zones (
  id text primary key,
  region_id text not null references public.regions(id),
  name text not null,
  lat double precision not null,
  lon double precision not null,
  radius_km double precision not null default 3,
  elevation_m double precision,
  elevation_band text not null default 'unknown' check (elevation_band in ('high','middle','low','unknown')),
  site_correction double precision not null default 0,
  ussd_index int,
  aliases text[] not null default '{}',
  approximate boolean not null default true,
  created_at timestamptz not null default now()
);

-- ── Sensors ─────────────────────────────────────────────────────────────────
create table public.sensors (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  name text,
  type text not null check (type in ('station','seismoscope')),
  device_kind text,
  region_id text not null default 'fako' references public.regions(id),
  lat double precision not null,
  lon double precision not null,
  elevation_m double precision,
  status text not null default 'offline' check (status in ('online','stale','offline')),
  battery double precision,
  signal double precision,
  power_source text,
  buffered_count int,
  clock_source text,
  noise_level double precision,
  last_seen timestamptz,
  ingest_key_hash text,
  fault_flag boolean not null default false,
  network text,
  provenance text not null check (provenance in ('simulator','real_xb_2005_2007','device')),
  created_at timestamptz not null default now()
);

create table public.seismic_readings (
  id uuid primary key default gen_random_uuid(),
  reading_id text not null unique,
  sensor_id uuid not null references public.sensors(id),
  region_id text not null default 'fako',
  recorded_at timestamptz,
  p_arrival timestamptz not null,
  s_arrival timestamptz,
  amplitude double precision,
  amplitude_unit text,
  pgv_cm_s double precision,
  pga_cm_s2 double precision,
  dominant_freq_hz double precision,
  clock_source text,
  original_offset_minutes int,
  buffered boolean not null default false,
  associated boolean,
  provenance text not null check (provenance in ('simulator','replay','station','csv_upload')),
  raw jsonb not null,
  received_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  check (s_arrival is null or s_arrival > p_arrival)
);
create index seismic_readings_time_idx on public.seismic_readings (region_id, p_arrival);

create table public.seismoscope_readings (
  id uuid primary key default gen_random_uuid(),
  reading_id text unique,
  sensor_id uuid not null references public.sensors(id),
  region_id text not null default 'fako',
  measured_at timestamptz not null,
  time_uncertainty_s double precision not null default 5,
  peak_displacement_mm double precision not null check (peak_displacement_mm >= 0),
  direction text,
  azimuth_deg double precision,
  provenance text not null check (provenance in ('device','observer_form','simulator','replay','csv_upload')),
  buffered boolean not null default false,
  raw jsonb not null,
  received_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  unique (sensor_id, measured_at)
);
create index seismoscope_readings_time_idx on public.seismoscope_readings (region_id, measured_at);

create table public.sensor_heartbeats (
  id bigint generated always as identity primary key,
  sensor_id uuid not null references public.sensors(id) on delete cascade,
  received_at timestamptz not null default now(),
  battery double precision, signal double precision, power_source text, buffered_count int,
  clock_source text, noise_level double precision, raw jsonb
);
create index sensor_heartbeats_sensor_idx on public.sensor_heartbeats (sensor_id, received_at desc);

-- ── Reporters and reports ───────────────────────────────────────────────────
create table public.reporters (
  id uuid primary key default gen_random_uuid(),
  phone_hash text not null unique,          -- HMAC-SHA256(pepper, E.164); server only
  phone_masked text not null,               -- e.g. +237 6•• •• 34 56
  display_name text,
  verified boolean not null default false,
  verification text,                        -- 'network' (SMS/USSD sender), 'mock' (demo app), 'otp'
  trusted_observer boolean not null default false,
  trust_score double precision not null default 0.5 check (trust_score between 0.1 and 1.0),
  reports_count int not null default 0,
  matched_count int not null default 0,
  zone_id text references public.zones(id),
  language text not null default 'en' check (language in ('en','fr')),
  provenance text not null default 'device' check (provenance in ('device','simulator')),
  created_at timestamptz not null default now()
);

create table public.events (
  id uuid primary key default gen_random_uuid(),
  code text unique,
  region_id text not null default 'fako' references public.regions(id),
  fusion_key text,
  origin_time timestamptz not null,
  lat double precision,
  lon double precision,
  radius_km double precision,
  depth_km double precision,
  rms_residual_s double precision,
  location_method text check (location_method in ('triangulation','centroid_fallback','external_catalog','analyst')),
  location_hash text,
  level int not null default 1 check (level between 1 and 5),
  confidence int not null default 0 check (confidence between 0 and 100),
  status text not null default 'unverified' check (status in ('confirmed','unverified','rejected','noise')),
  classification text check (classification in ('instrumental_only','felt','crowd_only')),
  provisional boolean not null default false,
  source_support jsonb not null default '{}'::jsonb,
  score_breakdown jsonb not null default '{}'::jsonb,
  intensity_by_zone jsonb not null default '[]'::jsonb,
  affected_zones text[] not null default '{}',
  visible_signs text[] not null default '{}',
  offline_nearby text[] not null default '{}',
  linked_report_count int not null default 0,
  station_count int not null default 0,
  seismoscope_count int not null default 0,
  predicted_max_mmi double precision,
  instrumental_max_mmi double precision,
  crowd_zone_id text,
  ai_summary text,
  ai_flags jsonb not null default '[]'::jsonb,
  ai_source text,
  ai_input_hash text,
  ai_updated_at timestamptz,
  analyst_override boolean not null default false,
  analyst_level int check (analyst_level between 1 and 5),
  reviewed_by uuid references auth.users(id),
  reviewed_at timestamptz,
  alert_sent boolean not null default false,
  alert_sent_at timestamptz,
  provenance text not null default 'device',
  fusion_updated_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index events_time_idx on public.events (region_id, origin_time desc);

create table public.reports (
  id uuid primary key default gen_random_uuid(),
  client_report_id text unique,                       -- sender's id: queued retries are stored once
  reporter_id uuid not null references public.reporters(id),
  region_id text not null default 'fako',
  channel text not null check (channel in ('app','web','sms','ussd')),
  felt_at timestamptz not null,
  sent_at timestamptz,
  received_at timestamptz not null default now(),
  original_offset_minutes int,
  client_queued boolean not null default false,
  neighbourhood text references public.zones(id),     -- zone id
  lat double precision,
  lon double precision,
  location_source text check (location_source in ('gps','zone','unknown')),
  shaking_level text not null check (shaking_level in ('none','light','moderate','strong','severe')),
  mmi_estimate int check (mmi_estimate between 1 and 12),
  free_text text check (char_length(free_text) <= 500),
  raw_text text check (char_length(raw_text) <= 480),
  duration_s double precision,
  sound text,                                          -- main sound: rumble | boom | null
  sounds text[] not null default '{}',
  visible_signs text[] not null default '{}',
  evidence_paths text[] not null default '{}',
  tags_source text,                                    -- form | gemini | regex
  status text not null default 'pending' check (status in ('pending','linked','review','duplicate','rejected')),
  flags text[] not null default '{}',
  base_weight double precision not null default 0.5,
  weight double precision not null default 0.5,
  validation_checks jsonb not null default '[]'::jsonb,
  checks jsonb not null default '[]'::jsonb,           -- validation + fusion checks, shown as is
  event_id uuid references public.events(id) on delete set null,
  analyst_reviewed boolean not null default false,
  reviewed_by uuid references auth.users(id),
  reviewed_at timestamptz,
  trust_applied boolean not null default false,
  provenance text not null default 'device' check (provenance in ('device','simulator')),
  created_at timestamptz not null default now()
);
create index reports_time_idx on public.reports (region_id, felt_at);
create index reports_reporter_idx on public.reports (reporter_id, felt_at desc);
create index reports_event_idx on public.reports (event_id);

create table public.event_links (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.events(id) on delete cascade,
  source_type text not null check (source_type in ('station','seismoscope','report')),
  source_id uuid not null,
  sensor_id uuid references public.sensors(id),
  distance_km double precision,
  residual_s double precision,
  expected_level int,
  expected_mmi double precision,
  observed_mmi double precision,
  matches boolean not null default true,
  note text,
  created_at timestamptz not null default now(),
  unique (source_type, source_id)
);
create index event_links_event_idx on public.event_links (event_id);

-- ── Alerts ──────────────────────────────────────────────────────────────────
create table public.alert_rules (
  id uuid primary key default gen_random_uuid(),
  region_id text not null default 'fako' references public.regions(id),
  name text not null default 'default',
  min_confidence int not null default 70 check (min_confidence between 0 and 100),
  min_level int not null default 3 check (min_level between 1 and 5),
  min_sources int not null default 2 check (min_sources between 1 and 3),
  duplicate_window_s int not null default 600 check (duplicate_window_s >= 0),
  swarm_factor double precision not null default 3 check (swarm_factor > 0),
  auto_max_level int not null default 3 check (auto_max_level between 1 and 5),
  page_mmi int not null default 5,
  languages text[] not null default '{en,fr}',
  active boolean not null default true,
  updated_by uuid references auth.users(id),
  updated_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create table public.alerts (
  id uuid primary key default gen_random_uuid(),
  event_id uuid references public.events(id) on delete set null,
  kind text not null default 'alert' check (kind in ('alert','responder_pending','responder','all_clear','stand_down')),
  level int,
  confidence int,
  zones text[] not null default '{}',
  channels text[] not null default '{}',
  language text not null default 'multi',
  message text,
  messages jsonb not null default '{}'::jsonb,           -- { en, fr }
  status text not null default 'queued' check (status in ('pending_approval','queued','sent','cancelled','failed')),
  auto boolean not null default false,
  sent_by uuid references auth.users(id),
  approved_by uuid references auth.users(id),
  approved_at timestamptz,
  sent_at timestamptz,
  recipients int not null default 0,
  delivered int not null default 0,
  provenance text not null default 'device',
  created_at timestamptz not null default now()
);
create index alerts_event_idx on public.alerts (event_id);

create table public.alert_subscribers (
  id uuid primary key default gen_random_uuid(),
  phone_hash text not null unique,
  phone_enc bytea not null,                               -- pgp_sym_encrypt(E.164, vault key)
  phone_masked text not null,
  zone_ids text[] not null default '{}',
  language text not null default 'en' check (language in ('en','fr')),
  role text not null default 'resident' check (role in ('resident','responder','analyst')),
  active boolean not null default true,
  test_number boolean not null default false,
  created_at timestamptz not null default now()
);

create table public.outbox (
  id uuid primary key default gen_random_uuid(),
  channel text not null check (channel in ('sms','push','app')),
  to_masked text,
  body text not null,
  language text,
  provider text,
  status text not null check (status in ('sent','mocked','blocked_not_test','failed')),
  provider_response jsonb,
  alert_id uuid references public.alerts(id) on delete cascade,
  reason text,                                            -- ack | alert | responder | test
  provenance text not null default 'device',
  created_at timestamptz not null default now()
);

-- Messages delivered to the app inbox (push mock) and public status.
create table public.app_messages (
  id uuid primary key default gen_random_uuid(),
  alert_id uuid references public.alerts(id) on delete cascade,
  kind text not null check (kind in ('activity','weekly','all_clear')),
  level int, confidence int,
  zones text[] not null default '{}',
  title text not null,
  headline text not null,
  body_en text not null,
  body_fr text not null,
  provenance text not null default 'device',
  created_at timestamptz not null default now()
);

create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  kind text not null,         -- review_report | visible_signs | crowd_only_review | instrument_only_page | approval_needed | analyst_page | rate_anomaly | sensor_offline | coverage_gap | sensor_fault
  severity text not null default 'info' check (severity in ('info','warning','critical')),
  title text not null,
  body text,
  event_id uuid references public.events(id) on delete cascade,
  report_id uuid references public.reports(id) on delete cascade,
  sensor_id uuid references public.sensors(id) on delete cascade,
  dedupe_key text unique,
  read_at timestamptz,
  read_by uuid references auth.users(id),
  provenance text not null default 'device',
  created_at timestamptz not null default now()
);

create table public.ai_messages (
  id uuid primary key default gen_random_uuid(),
  event_id uuid references public.events(id) on delete cascade,
  user_id uuid references auth.users(id),
  thread_id uuid not null default gen_random_uuid(),
  role text not null check (role in ('user','assistant')),
  content text not null,
  sources jsonb not null default '[]'::jsonb,
  model text,
  feedback text check (feedback in ('up','down')),
  correction text,
  created_at timestamptz not null default now()
);

create table public.ussd_sessions (
  session_id text primary key,
  phone_hash text not null,
  state text not null,
  path text not null default '',
  completed boolean not null default false,
  updated_at timestamptz not null default now()
);

-- Single-row lock so overlapping fusion runs (cron + triggers) never write at the same time.
create table public.fusion_lock (
  id int primary key default 1 check (id = 1),
  locked_until timestamptz not null default '-infinity',
  last_run_at timestamptz,
  last_result jsonb
);
insert into public.fusion_lock (id) values (1);

-- Non-secret runtime configuration (functions URL…).
create table public.app_config (
  key text primary key,
  value text not null
);

-- ── Storage ─────────────────────────────────────────────────────────────────
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('report-evidence', 'report-evidence', false, 62914560, array['image/jpeg','image/png','image/webp','image/heic','video/mp4','video/quicktime','video/3gpp'])
on conflict (id) do nothing;

-- ── Realtime ────────────────────────────────────────────────────────────────
alter publication supabase_realtime add table public.events, public.reports, public.sensors, public.notifications, public.alerts;

-- ── Generated secrets (values are created inside the database, never in git) ───
select vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'fako_internal_secret', 'Shared secret for pg_cron/pg_net → Edge Functions calls')
where not exists (select 1 from vault.secrets where name = 'fako_internal_secret');
select vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'fako_phone_key', 'Encryption key for alert subscriber phone numbers')
where not exists (select 1 from vault.secrets where name = 'fako_phone_key');
