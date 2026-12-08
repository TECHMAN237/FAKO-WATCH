-- Real seismic data for the "Replay real XB event" scenario, stored in the database so simulation-start needs no
-- local file. Loaded from data/processed/seismic_readings.json and seismic_stations.json (scripts/detect_events.py)
-- by scripts/seed_replay_events.ts, which passes both files, unchanged, to seed_seismic_replay().
--   seismic_replay_stations  the archived XB stations (positions, instrument metadata)
--   seismic_replay_events    one row per detected event, with its SeismicReading records exactly as in the file
-- Only real archived data goes here (provenance real_xb_2005_2007). A run re-times the picks, nothing else.

create table if not exists public.seismic_replay_stations (
  station_id text primary key,                 -- e.g. XB_CM09 (same code as in sensors)
  network text not null,
  latitude double precision not null,
  longitude double precision not null,
  elevation_m double precision,
  provenance text not null default 'real_xb_2005_2007' check (provenance = 'real_xb_2005_2007'),
  meta jsonb not null default '{}'::jsonb,     -- channels, sensor, operating period, days with data…
  updated_at timestamptz not null default now()
);

create table if not exists public.seismic_replay_events (
  event_ref text primary key,                  -- e.g. xb_evt_20060215T003653
  network text not null,
  trigger_time timestamptz not null,
  stations text[] not null,
  pick_quality jsonb not null default '{}'::jsonb,
  pick_spread_s double precision,
  readings jsonb not null check (jsonb_typeof(readings) = 'array' and jsonb_array_length(readings) > 0),
  provenance text not null default 'real_xb_2005_2007' check (provenance = 'real_xb_2005_2007'),
  citation text not null,
  doi text,
  source_file text not null default 'data/processed/seismic_readings.json',
  generated_at timestamptz,                    -- when detect_events.py wrote the file
  meta jsonb not null default '{}'::jsonb,     -- snrByStation, catalogMatch, durationS, coincidenceSum…
  updated_at timestamptz not null default now()
);
create index if not exists seismic_replay_events_time_idx on public.seismic_replay_events (trigger_time);

-- Staff can read them (the simulation panel lists the events); only the service role writes.
alter table public.seismic_replay_stations enable row level security;
alter table public.seismic_replay_events enable row level security;
drop policy if exists staff_read on public.seismic_replay_stations;
drop policy if exists staff_read on public.seismic_replay_events;
create policy staff_read on public.seismic_replay_stations for select to authenticated using (public.is_staff());
create policy staff_read on public.seismic_replay_events for select to authenticated using (public.is_staff());
grant all on public.seismic_replay_stations, public.seismic_replay_events to service_role;
grant select on public.seismic_replay_stations, public.seismic_replay_events to authenticated;

-- Upserts both processed files as they are. Events take their readings from readings[] by readingIds.
create or replace function public.seed_seismic_replay(p_readings jsonb, p_stations jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare n_st int; n_ev int;
begin
  if coalesce(p_readings->>'provenance', '') <> 'real_xb_2005_2007' or coalesce(p_stations->>'provenance', '') <> 'real_xb_2005_2007' then
    raise exception 'seed_seismic_replay: both files must have provenance real_xb_2005_2007';
  end if;

  insert into public.seismic_replay_stations (station_id, network, latitude, longitude, elevation_m, meta, updated_at)
  select s->>'stationId', coalesce(s->>'network', p_stations->>'network'), (s->>'latitude')::float8, (s->>'longitude')::float8,
         (s->>'elevationM')::float8, s - 'stationId' - 'network' - 'latitude' - 'longitude' - 'elevationM', now()
    from jsonb_array_elements(p_stations->'stations') s
  on conflict (station_id) do update set network = excluded.network, latitude = excluded.latitude, longitude = excluded.longitude,
    elevation_m = excluded.elevation_m, meta = excluded.meta, updated_at = now();
  get diagnostics n_st = row_count;

  insert into public.seismic_replay_events (event_ref, network, trigger_time, stations, pick_quality, pick_spread_s, readings,
                                            citation, doi, generated_at, meta, updated_at)
  select e->>'eventRef', p_readings->>'network', (e->>'triggerTime')::timestamptz,
         array(select jsonb_array_elements_text(e->'stations')), coalesce(e->'pickQuality', '{}'::jsonb), (e->>'pickSpreadS')::float8,
         (select jsonb_agg(r order by r->>'pArrival') from jsonb_array_elements(p_readings->'readings') r
           where r->>'readingId' in (select jsonb_array_elements_text(e->'readingIds'))),
         p_readings->>'citation', p_readings->>'doi', (p_readings->>'generatedAt')::timestamptz,
         jsonb_strip_nulls(jsonb_build_object('snrByStation', e->'snrByStation', 'catalogMatch', e->'catalogMatch', 'durationS', e->'durationS',
                                              'coincidenceSum', e->'coincidenceSum', 'firstPArrival', e->'firstPArrival')), now()
    from jsonb_array_elements(p_readings->'events') e
  on conflict (event_ref) do update set network = excluded.network, trigger_time = excluded.trigger_time, stations = excluded.stations,
    pick_quality = excluded.pick_quality, pick_spread_s = excluded.pick_spread_s, readings = excluded.readings,
    citation = excluded.citation, doi = excluded.doi, generated_at = excluded.generated_at, meta = excluded.meta, updated_at = now();
  get diagnostics n_ev = row_count;

  return jsonb_build_object('stations', n_st, 'events', n_ev,
    'readings', (select coalesce(sum(jsonb_array_length(readings)), 0) from public.seismic_replay_events));
end $$;
revoke all on function public.seed_seismic_replay(jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.seed_seismic_replay(jsonb, jsonb) to service_role;
