-- Public view of events for the citizen app and anonymous clients.
-- The events table stays staff-only. A trigger keeps public_event_cards in sync with it, holding only
-- what the public may see: confirmed or officially alerted events, never crowd-only clusters,
-- coordinates rounded to 0.01° (about 1.1 km), no links to reports, no personal data.
-- public_events is a security_invoker view over that table, and the table is in the Realtime publication.

-- ── Wording (English / French). Times are shown in Africa/Douala (UTC+1). ────
create or replace function public.level_label(p_level int, p_lang text default 'en') returns text
language sql immutable set search_path = public, pg_temp as $$
  select case when p_lang = 'fr'
    then (array['Calme','Faible activité','Perceptible','Forte','Dangereuse'])[greatest(1, least(5, p_level))]
    else (array['Calm','Small activity','Noticeable','Strong','Dangerous'])[greatest(1, least(5, p_level))] end
$$;

create or replace function public.safety_advice(p_level int, p_lang text default 'en') returns text
language sql immutable set search_path = public, pg_temp as $$
  select case when p_lang = 'fr' then
    case when p_level <= 2 then 'Aucune action nécessaire.'
         when p_level = 3 then 'Restez calme. Si ça tremble, abritez-vous sous une table solide.'
         when p_level = 4 then 'Sortez vers un espace dégagé, loin des murs et des arbres. Attendez le prochain message.'
         else 'Sortez maintenant vers un espace dégagé, loin des murs et des arbres. Suivez la protection civile.' end
  else
    case when p_level <= 2 then 'No action needed.'
         when p_level = 3 then 'Stay calm. If shaking starts, take cover under a strong table.'
         when p_level = 4 then 'Go outside to an open place, away from walls and trees. Wait for the next message.'
         else 'Go outside to an open place now, away from walls and trees. Follow civil protection.' end
  end
$$;

-- "18:14" and "7 Dec" / "7 déc." in Africa/Douala time (UTC+1, no daylight saving).
create or replace function public.douala_time(p_at timestamptz) returns text
language sql immutable set search_path = public, pg_temp as $$
  select to_char((p_at at time zone 'UTC') + interval '1 hour', 'HH24:MI')
$$;

create or replace function public.douala_date(p_at timestamptz, p_lang text default 'en') returns text
language sql immutable set search_path = public, pg_temp as $$
  select extract(day from (p_at at time zone 'UTC') + interval '1 hour')::int || ' ' ||
         case when p_lang = 'fr'
           then (array['janv.','févr.','mars','avr.','mai','juin','juil.','août','sept.','oct.','nov.','déc.'])[extract(month from (p_at at time zone 'UTC') + interval '1 hour')::int]
           else (array['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'])[extract(month from (p_at at time zone 'UTC') + interval '1 hour')::int] end
$$;

create or replace function public.zone_names(p_zones text[], p_lang text default 'en') returns text
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(
    (select string_agg(z.name, ', ' order by array_position(p_zones, z.id)) from public.zones z
      where z.id = any (coalesce(p_zones, '{}')) and z.id <> 'other'),
    case when p_lang = 'fr' then 'la zone du mont Cameroun' else 'the Mount Cameroon area' end)
$$;

-- ── Public cards ────────────────────────────────────────────────────────────
create table public.public_event_cards (
  event_id uuid primary key references public.events(id) on delete cascade,
  region_id text not null,
  origin_time timestamptz not null,
  level int not null check (level between 1 and 5),
  level_label text not null,
  level_label_fr text not null,
  zone_ids text[] not null default '{}',
  zone_label text not null,
  zone_label_fr text not null,
  confidence int not null check (confidence between 0 and 100),
  status text not null,
  alert_sent boolean not null default false,
  latitude numeric(6,2),
  longitude numeric(6,2),
  summary_en text not null,
  summary_fr text not null,
  advice_en text not null,
  advice_fr text not null,
  simulated boolean not null default false,
  published_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index public_event_cards_time_idx on public.public_event_cards (origin_time desc);

create or replace function public.sync_public_event_card(p_event_id uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare e public.events; v_zones text[]; v_en text; v_fr text;
begin
  select * into e from public.events where id = p_event_id;
  if not found
     or e.status in ('rejected', 'noise')
     or not ((e.status = 'confirmed' and coalesce(e.classification, '') <> 'crowd_only') or e.alert_sent) then
    delete from public.public_event_cards where event_id = p_event_id;
    return;
  end if;

  v_zones := array(select z from unnest(coalesce(e.affected_zones, '{}')) z where z <> 'other');
  v_en := public.zone_names(v_zones, 'en');
  v_fr := public.zone_names(v_zones, 'fr');

  insert into public.public_event_cards as c (
    event_id, region_id, origin_time, level, level_label, level_label_fr, zone_ids, zone_label, zone_label_fr,
    confidence, status, alert_sent, latitude, longitude, summary_en, summary_fr, advice_en, advice_fr, simulated)
  values (
    e.id, e.region_id, e.origin_time, e.level, public.level_label(e.level, 'en'), public.level_label(e.level, 'fr'),
    v_zones, v_en, v_fr, e.confidence, e.status, e.alert_sent,
    round(e.lat::numeric, 2), round(e.lon::numeric, 2),
    format('Level %s of 5 (%s) near %s at %s on %s. %s%% sure.', e.level, public.level_label(e.level, 'en'), v_en,
           public.douala_time(e.origin_time), public.douala_date(e.origin_time, 'en'), e.confidence),
    format('Niveau %s sur 5 (%s) près de %s à %s le %s. Fiable à %s %%.', e.level, public.level_label(e.level, 'fr'), v_fr,
           public.douala_time(e.origin_time), public.douala_date(e.origin_time, 'fr'), e.confidence),
    public.safety_advice(e.level, 'en'), public.safety_advice(e.level, 'fr'),
    e.provenance = 'simulator')
  on conflict (event_id) do update set
    region_id = excluded.region_id, origin_time = excluded.origin_time, level = excluded.level,
    level_label = excluded.level_label, level_label_fr = excluded.level_label_fr, zone_ids = excluded.zone_ids,
    zone_label = excluded.zone_label, zone_label_fr = excluded.zone_label_fr, confidence = excluded.confidence,
    status = excluded.status, alert_sent = excluded.alert_sent, latitude = excluded.latitude, longitude = excluded.longitude,
    summary_en = excluded.summary_en, summary_fr = excluded.summary_fr, advice_en = excluded.advice_en,
    advice_fr = excluded.advice_fr, simulated = excluded.simulated, updated_at = now()
  where (c.origin_time, c.level, c.zone_ids, c.confidence, c.status, c.alert_sent, c.latitude, c.longitude)
        is distinct from
        (excluded.origin_time, excluded.level, excluded.zone_ids, excluded.confidence, excluded.status,
         excluded.alert_sent, excluded.latitude, excluded.longitude);
end $$;

create or replace function public.on_event_changed_public_card() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform public.sync_public_event_card(new.id);
  return null;
end $$;

create trigger events_public_card
  after insert or update of status, classification, alert_sent, level, confidence, affected_zones, lat, lon, origin_time
  on public.events for each row execute function public.on_event_changed_public_card();

select public.sync_public_event_card(id) from public.events;

-- ── The view ────────────────────────────────────────────────────────────────
create view public.public_events with (security_invoker = true) as
  select c.event_id as id, c.origin_time, c.level, c.level_label, c.level_label_fr,
         c.zone_ids, c.zone_label, c.zone_label_fr, c.confidence, c.status, c.alert_sent,
         c.latitude, c.longitude,
         c.summary_en as public_summary, c.summary_fr as public_summary_fr,
         c.advice_en as safety_advice, c.advice_fr as safety_advice_fr,
         c.simulated, c.updated_at
    from public.public_event_cards c;

-- Realtime: the app may subscribe to changes of public_event_cards (public columns only, RLS: read by all).
alter publication supabase_realtime add table public.public_event_cards;

grant all on public.public_event_cards, public.public_events to service_role;

do $$
declare f text;
begin
  foreach f in array array['sync_public_event_card(uuid)', 'on_event_changed_public_card()',
                           'level_label(int, text)', 'safety_advice(int, text)', 'douala_time(timestamptz)',
                           'douala_date(timestamptz, text)', 'zone_names(text[], text)'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;
