-- Drills and simulations never look like real activity to residents.
--   • public_event_cards.simulated follows events.simulated (generated column added by the live-simulation
--     migrations) and falls back to the provenance list when that column does not exist yet.
--   • Simulated cards say so in their text ("Exercise – …" / "Exercice – …").
--   • The weekly report counts real events only.
-- The current level shown to residents comes from get_public_feed(), which the live-simulation migration
-- filters with `not simulated`; nothing here redefines it.

create or replace function public.event_is_simulated(e public.events) returns boolean
language sql stable set search_path = public, pg_temp as $$
  select coalesce(
    (to_jsonb(e) ->> 'simulated')::boolean,
    (to_jsonb(e) ->> 'run_id') is not null
      or e.provenance in ('simulator','wokwi','virtual','simulated_report','synthetic_physics_based'))
$$;

create or replace function public.sync_public_event_card(p_event_id uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare e public.events; v_zones text[]; v_en text; v_fr text; v_sim boolean; v_pre_en text; v_pre_fr text;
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
  v_sim := public.event_is_simulated(e);
  v_pre_en := case when v_sim then 'Exercise – ' else '' end;
  v_pre_fr := case when v_sim then 'Exercice – ' else '' end;

  insert into public.public_event_cards as c (
    event_id, region_id, origin_time, level, level_label, level_label_fr, zone_ids, zone_label, zone_label_fr,
    confidence, status, alert_sent, latitude, longitude, summary_en, summary_fr, advice_en, advice_fr, simulated)
  values (
    e.id, e.region_id, e.origin_time, e.level, public.level_label(e.level, 'en'), public.level_label(e.level, 'fr'),
    v_zones, v_en, v_fr, e.confidence, e.status, e.alert_sent,
    round(e.lat::numeric, 2), round(e.lon::numeric, 2),
    v_pre_en || format('Level %s of 5 (%s) near %s at %s on %s. %s%% sure.', e.level, public.level_label(e.level, 'en'), v_en,
           public.douala_time(e.origin_time), public.douala_date(e.origin_time, 'en'), e.confidence),
    v_pre_fr || format('Niveau %s sur 5 (%s) près de %s à %s le %s. Fiable à %s %%.', e.level, public.level_label(e.level, 'fr'), v_fr,
           public.douala_time(e.origin_time), public.douala_date(e.origin_time, 'fr'), e.confidence),
    public.safety_advice(e.level, 'en'), public.safety_advice(e.level, 'fr'),
    v_sim)
  on conflict (event_id) do update set
    region_id = excluded.region_id, origin_time = excluded.origin_time, level = excluded.level,
    level_label = excluded.level_label, level_label_fr = excluded.level_label_fr, zone_ids = excluded.zone_ids,
    zone_label = excluded.zone_label, zone_label_fr = excluded.zone_label_fr, confidence = excluded.confidence,
    status = excluded.status, alert_sent = excluded.alert_sent, latitude = excluded.latitude, longitude = excluded.longitude,
    summary_en = excluded.summary_en, summary_fr = excluded.summary_fr, advice_en = excluded.advice_en,
    advice_fr = excluded.advice_fr, simulated = excluded.simulated, updated_at = now()
  where (c.origin_time, c.level, c.zone_ids, c.confidence, c.status, c.alert_sent, c.latitude, c.longitude, c.simulated)
        is distinct from
        (excluded.origin_time, excluded.level, excluded.zone_ids, excluded.confidence, excluded.status,
         excluded.alert_sent, excluded.latitude, excluded.longitude, excluded.simulated);
end $$;

-- A provenance change (fusion rewrites it) can turn an event into a simulated one: resync then too.
drop trigger if exists events_public_card on public.events;
create trigger events_public_card
  after insert or update of status, classification, alert_sent, level, confidence, affected_zones, lat, lon, origin_time, provenance
  on public.events for each row execute function public.on_event_changed_public_card();

select public.sync_public_event_card(id) from public.events;

-- Public feed: each event says whether it is an exercise.
create or replace function public.mobile_public_feed(p_zone text default null, p_limit int default 10, p_lang text default 'en',
                                                     p_with_messages boolean default false) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare f jsonb := public.get_public_feed(p_zone); v_level int; v_lang text := case when p_lang = 'fr' then 'fr' else 'en' end;
begin
  v_level := coalesce((f ->> 'level')::int, 1);
  return jsonb_build_object(
    'level', v_level,
    'levelLabel', public.level_label(v_level, v_lang),
    'confidence', f -> 'confidence',
    'zones', coalesce(f -> 'zones', '[]'::jsonb),
    'safetyAdvice', public.safety_advice(v_level, v_lang),
    'lastUpdated', public.iso(greatest(
        (select max(updated_at) from public.public_event_cards),
        (select max(created_at) from public.app_messages where created_at > now() - interval '14 days'))),
    'generatedAt', public.iso(now()),
    'events', coalesce((select jsonb_agg(jsonb_build_object(
        'id', c.event_id, 'originTime', public.iso(c.origin_time), 'level', c.level,
        'levelLabel', case when v_lang = 'fr' then c.level_label_fr else c.level_label end,
        'zoneIds', to_jsonb(c.zone_ids), 'zoneLabel', case when v_lang = 'fr' then c.zone_label_fr else c.zone_label end,
        'confidence', c.confidence, 'status', c.status, 'alertSent', c.alert_sent, 'simulated', c.simulated,
        'summary', case when v_lang = 'fr' then c.summary_fr else c.summary_en end,
        'safetyAdvice', case when v_lang = 'fr' then c.advice_fr else c.advice_en end) order by c.origin_time desc)
      from (select * from public.public_event_cards
             where p_zone is null or p_zone = any (zone_ids)
             order by origin_time desc limit greatest(1, least(coalesce(p_limit, 10), 50))) c), '[]'::jsonb),
    'messages', case when p_with_messages then coalesce(f -> 'messages', '[]'::jsonb) else null end);
end $$;

-- Weekly report: real events only.
create or replace function public.mobile_weekly_report(p_now timestamptz default now()) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_end timestamptz := (date_trunc('week', (p_now at time zone 'UTC') + interval '1 hour') - interval '1 hour') at time zone 'UTC';
  v_start timestamptz := v_end - interval '7 days';
  v_n int; v_felt int; v_max int; v_conf int; v_zones text[];
  v_period_en text; v_period_fr text; v_en text; v_fr text; v_id uuid;
begin
  select count(*), count(*) filter (where e.classification = 'felt'), max(e.level) into v_n, v_felt, v_max
    from public.events e
   where e.origin_time >= v_start and e.origin_time < v_end and e.status = 'confirmed'
     and coalesce(e.classification, '') <> 'crowd_only' and not public.event_is_simulated(e);
  select e.confidence into v_conf from public.events e
   where e.origin_time >= v_start and e.origin_time < v_end and e.status = 'confirmed'
     and coalesce(e.classification, '') <> 'crowd_only' and not public.event_is_simulated(e)
   order by e.level desc, e.confidence desc limit 1;
  select coalesce(array_agg(distinct z order by z), '{}') into v_zones
    from public.events e, unnest(e.affected_zones) z
   where e.origin_time >= v_start and e.origin_time < v_end and e.status = 'confirmed'
     and coalesce(e.classification, '') <> 'crowd_only' and not public.event_is_simulated(e) and z <> 'other';
  v_max := coalesce(v_max, 1);
  v_period_en := public.douala_date(v_start, 'en') || ' – ' || public.douala_date(v_end - interval '1 second', 'en');
  v_period_fr := public.douala_date(v_start, 'fr') || ' – ' || public.douala_date(v_end - interval '1 second', 'fr');

  v_en := 'Fako Watch, week of ' || v_period_en || ': '
    || case when v_n = 0 then 'no tremor was confirmed. The mountain was calm.'
            else v_n || case when v_n = 1 then ' tremor was' else ' tremors were' end || ' confirmed'
                 || case when cardinality(v_zones) > 0 then ' near ' || public.zone_names(v_zones, 'en') else '' end || '. '
                 || case when v_felt = 0 then 'None was felt in town.' when v_felt = 1 then '1 was felt by residents.'
                         else v_felt || ' were felt by residents.' end end
    || ' Highest Activity Level: ' || v_max || ' of 5 (' || public.level_label(v_max, 'en') || ').'
    || coalesce(' ' || v_conf || '% sure.', '') || ' ' || public.safety_advice(v_max, 'en');
  v_fr := 'Fako Watch, semaine du ' || v_period_fr || ' : '
    || case when v_n = 0 then 'aucune secousse confirmée. La montagne est restée calme.'
            else v_n || case when v_n = 1 then ' secousse confirmée' else ' secousses confirmées' end
                 || case when cardinality(v_zones) > 0 then ' près de ' || public.zone_names(v_zones, 'fr') else '' end || '. '
                 || case when v_felt = 0 then 'Aucune n''a été ressentie en ville.' when v_felt = 1 then '1 a été ressentie par les habitants.'
                         else v_felt || ' ont été ressenties par les habitants.' end end
    || ' Niveau d''activité le plus élevé : ' || v_max || ' sur 5 (' || public.level_label(v_max, 'fr') || ').'
    || coalesce(' Fiable à ' || v_conf || ' %.', '') || ' ' || public.safety_advice(v_max, 'fr');

  insert into public.app_messages (kind, level, confidence, zones, title, headline, body_en, body_fr, title_fr, headline_fr, data)
  values ('weekly', v_max, v_conf, '{}', 'Weekly report', 'Level ' || v_max || ' – ' || public.level_label(v_max, 'en'), v_en, v_fr,
          'Bilan de la semaine', 'Niveau ' || v_max || ' – ' || public.level_label(v_max, 'fr'),
          jsonb_build_object('weekStart', public.iso(v_start), 'weekEnd', public.iso(v_end), 'periodLabel', v_period_en,
                             'periodLabelFr', v_period_fr, 'events', v_n, 'felt', v_felt, 'maxLevel', v_max, 'zones', to_jsonb(v_zones)))
  on conflict ((data ->> 'weekStart')) where kind = 'weekly' do nothing
  returning id into v_id;
  return v_id;
end $$;

revoke all on function public.event_is_simulated(public.events) from public, anon, authenticated;
grant execute on function public.event_is_simulated(public.events) to service_role;
