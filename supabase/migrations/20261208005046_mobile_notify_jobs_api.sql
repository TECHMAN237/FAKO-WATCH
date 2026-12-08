-- Notifications, push fan-out, scheduled jobs and the SQL API used by the mobile Edge Functions.
--   • A report linked to a confirmed event → personal 'report_update' notification + push (once per report).
--   • Every public app message (alert, activity, weekly, all clear) → push to the devices of its zones,
--     in each device's language. send-alert keeps writing app_messages; no second alert path exists.
--   • Duplicate or rejected reports: status only, no notification.
--   • pg_cron: weekly-report (Monday 08:00 Africa/Douala = 07:00 UTC), devices-cleanup, push-dispatch, mobile-maintenance.
-- Pushes are queued in push_queue and sent by the push-dispatch Edge Function (PUSH_PROVIDER = mock | expo).

-- ── Helpers ─────────────────────────────────────────────────────────────────
-- auth.users.phone is international without '+'.
create or replace function public.auth_phone_e164(p_phone text) returns text
language sql immutable set search_path = public, pg_temp as $$
  select case when coalesce(p_phone, '') = '' then null
              else public.normalize_phone(case when p_phone like '+%' then p_phone else '+' || p_phone end) end
$$;

create or replace function public.request_push_dispatch(p_only_if_pending boolean default false) returns bigint
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if p_only_if_pending and not exists (select 1 from public.push_queue where status = 'pending') then
    return null;
  end if;
  return public.call_function('push-dispatch', '{}'::jsonb);
end $$;

-- Type shown to the app: an activity message created by an alert is an 'alert'.
create or replace function public.app_message_type(m public.app_messages) returns text
language sql stable set search_path = public, pg_temp as $$
  select case when m.kind = 'activity' and m.alert_id is not null then 'alert' else m.kind end
$$;

-- Title, headline and body of a public message in one language (en | fr).
create or replace function public.app_message_text(m public.app_messages, p_lang text) returns jsonb
language plpgsql stable set search_path = public, pg_temp as $$
declare v_type text := public.app_message_type(m);
begin
  if p_lang = 'fr' then
    return jsonb_build_object(
      'title', coalesce(m.title_fr, case v_type when 'alert' then 'Alerte Fako Watch' when 'weekly' then 'Bilan de la semaine'
                                                when 'all_clear' then 'Fin d''alerte' else 'Activité du volcan' end),
      'headline', coalesce(m.headline_fr, case when m.level is not null
                                               then 'Niveau ' || m.level || ' – ' || public.level_label(m.level, 'fr') else m.headline end),
      'body', m.body_fr);
  end if;
  return jsonb_build_object('title', m.title, 'headline', m.headline, 'body', m.body_en);
end $$;

-- ── Push fan-out of public messages ─────────────────────────────────────────
-- Target: active devices whose neighbourhood, or whose owner's alert zones, is in the message zones.
-- A message with no zones (or 'all') goes to every active device.
create or replace function public.on_app_message_inserted() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_zones text[] := coalesce(new.zones, '{}'); v_event uuid; v_n int;
begin
  v_event := coalesce(new.event_id, (select a.event_id from public.alerts a where a.id = new.alert_id));
  insert into public.push_queue (device_id, app_message_id, title, body, data, provenance)
  select d.id, new.id, left(t ->> 'title', 120), left(coalesce(t ->> 'body', t ->> 'headline', ''), 400),
         jsonb_build_object('type', public.app_message_type(new), 'message_id', new.id, 'event_id', v_event,
                            'alert_id', new.alert_id, 'level', new.level),
         new.provenance
    from public.devices d
    left join public.profiles p on p.user_id = d.user_id
    cross join lateral (select public.app_message_text(new, d.language) as t) x
   where d.active
     and (cardinality(v_zones) = 0 or 'all' = any (v_zones) or d.neighbourhood = any (v_zones)
          or coalesce(p.alert_zones, '{}') && v_zones)
  on conflict do nothing;
  get diagnostics v_n = row_count;
  if v_n > 0 then perform public.request_push_dispatch(); end if;
  return null;
end $$;

create trigger app_messages_push after insert on public.app_messages
  for each row execute function public.on_app_message_inserted();

-- ── "Your report helped confirm an event" ───────────────────────────────────
create or replace function public.report_update_text(p_lang text, p_level int, p_origin timestamptz, p_zone text) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select case when p_lang = 'fr' then jsonb_build_object(
      'title', 'Votre signalement a aidé à confirmer un événement',
      'body', format('Merci. Votre signalement a aidé à confirmer la secousse de niveau %s (%s) ressentie près de %s à %s le %s.',
                     p_level, public.level_label(p_level, 'fr'), public.zone_names(array[p_zone], 'fr'),
                     public.douala_time(p_origin), public.douala_date(p_origin, 'fr')))
    else jsonb_build_object(
      'title', 'Your report helped confirm an event',
      'body', format('Thank you. Your report helped confirm the Level %s tremor (%s) felt near %s at %s on %s.',
                     p_level, public.level_label(p_level, 'en'), public.zone_names(array[p_zone], 'en'),
                     public.douala_time(p_origin), public.douala_date(p_origin, 'en'))) end
$$;

-- Creates the notification (once per user and report) and queues its pushes. Returns the number created.
-- Recipients: the app user who sent the report, and any app user whose profile owns the report's reporter
-- (a report sent by SMS before the person installed the app).
create or replace function public.enqueue_report_update(p_report_id uuid) returns int
language plpgsql security definer set search_path = public, pg_temp as $$
declare r public.reports; e public.events; u record; t jsonb; v_id uuid; v_n int := 0;
begin
  select * into r from public.reports where id = p_report_id;
  if not found or r.status <> 'linked' or r.event_id is null then return 0; end if;
  select * into e from public.events where id = r.event_id;
  if not found or e.status <> 'confirmed' then return 0; end if;

  for u in
    select p.user_id, p.preferred_language from public.profiles p
     where p.deleted_at is null and (p.user_id = r.user_id or (r.reporter_id is not null and p.reporter_id = r.reporter_id))
  loop
    t := public.report_update_text(u.preferred_language, e.level, e.origin_time, r.neighbourhood);
    v_id := null;
    insert into public.user_notifications (user_id, type, language, title, body, event_id, report_id, data, provenance)
    values (u.user_id, 'report_update', u.preferred_language, t ->> 'title', t ->> 'body', e.id, r.id,
            jsonb_build_object('type', 'report_update', 'event_id', e.id, 'report_id', r.id), r.provenance)
    on conflict (user_id, report_id, type) where report_id is not null do nothing
    returning id into v_id;
    if v_id is not null then
      v_n := v_n + 1;
      insert into public.push_queue (device_id, user_notification_id, title, body, data, provenance)
      select d.id, v_id, t ->> 'title', t ->> 'body',
             jsonb_build_object('type', 'report_update', 'notification_id', v_id, 'event_id', e.id, 'report_id', r.id),
             r.provenance
        from public.devices d where d.user_id = u.user_id and d.active
      on conflict do nothing;
    end if;
  end loop;
  if v_n > 0 then perform public.request_push_dispatch(); end if;
  return v_n;
end $$;

create or replace function public.on_report_linked() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.status = 'linked' and new.event_id is not null
     and (old.status is distinct from 'linked' or old.event_id is distinct from new.event_id) then
    perform public.enqueue_report_update(new.id);
  end if;
  return null;
end $$;

create trigger reports_report_update after update of status, event_id on public.reports
  for each row execute function public.on_report_linked();

-- An event confirmed after its reports were linked (fusion or analyst) notifies those reporters too.
create or replace function public.on_event_confirmed() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.status = 'confirmed' and old.status is distinct from 'confirmed' then
    perform public.enqueue_report_update(r.id) from public.reports r where r.event_id = new.id and r.status = 'linked';
  end if;
  return null;
end $$;

create trigger events_report_update after update of status on public.events
  for each row execute function public.on_event_confirmed();

-- ── Weekly report (EN / FR) ─────────────────────────────────────────────────
-- Covers the 7 days before the most recent Monday 00:00 Africa/Douala. One message per week.
create or replace function public.mobile_weekly_report(p_now timestamptz default now()) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_end timestamptz := (date_trunc('week', (p_now at time zone 'UTC') + interval '1 hour') - interval '1 hour') at time zone 'UTC';
  v_start timestamptz := v_end - interval '7 days';
  v_n int; v_felt int; v_max int; v_conf int; v_zones text[];
  v_period_en text; v_period_fr text; v_en text; v_fr text; v_id uuid;
begin
  select count(*), count(*) filter (where classification = 'felt'), max(level)
    into v_n, v_felt, v_max
    from public.events
   where origin_time >= v_start and origin_time < v_end and status = 'confirmed' and coalesce(classification, '') <> 'crowd_only';
  select confidence into v_conf from public.events
   where origin_time >= v_start and origin_time < v_end and status = 'confirmed' and coalesce(classification, '') <> 'crowd_only'
   order by level desc, confidence desc limit 1;
  select coalesce(array_agg(distinct z order by z), '{}') into v_zones
    from public.events e, unnest(e.affected_zones) z
   where e.origin_time >= v_start and e.origin_time < v_end and e.status = 'confirmed'
     and coalesce(e.classification, '') <> 'crowd_only' and z <> 'other';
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

-- ── Devices cleanup ─────────────────────────────────────────────────────────
-- Deactivates tokens the push provider rejected and devices not seen for 90 days; trims old queue rows.
create or replace function public.devices_cleanup() returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_days int := coalesce((public.app_config_json('mobile_retention') ->> 'deviceInactiveDays')::int, 90);
  v_dev int; v_rl int; v_q int;
begin
  update public.devices set active = false, deactivated_at = now()
   where active and (last_seen < now() - make_interval(days => v_days) or failure_count >= 3 or last_error = 'DeviceNotRegistered');
  get diagnostics v_dev = row_count;
  delete from public.rate_limits where window_start < now() - interval '2 days';
  get diagnostics v_rl = row_count;
  delete from public.push_queue where status <> 'pending' and created_at < now() - interval '30 days';
  get diagnostics v_q = row_count;
  return jsonb_build_object('devicesDeactivated', v_dev, 'rateLimitRowsDeleted', v_rl, 'pushRowsDeleted', v_q);
end $$;

-- ── Account deletion (retention policy: anonymize) ──────────────────────────
-- Keeps each report's zone, time, shaking, sounds and signs for science. Removes the free text, raw SMS text,
-- exact GPS (replaced by the zone centre), evidence paths, the user link and the phone hash. Returns the
-- storage paths the Edge Function must delete. The auth user is deleted afterwards by delete-account.
create or replace function public.anonymize_account(p_user_id uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_reporter uuid; v_avatar text; v_e164 text; v_paths text[]; v_reports int;
begin
  select reporter_id, avatar_path into v_reporter, v_avatar from public.profiles where user_id = p_user_id;
  select public.auth_phone_e164(phone) into v_e164 from auth.users where id = p_user_id;

  select coalesce(array_agg(distinct p), '{}') into v_paths
    from public.reports r, unnest(r.evidence_paths) p
   where r.user_id = p_user_id or (v_reporter is not null and r.reporter_id = v_reporter);

  update public.reports r set
    user_id = null, free_text = null, raw_text = null, evidence_paths = '{}',
    lat = t.zone_lat, lon = t.zone_lon,
    location_source = case when t.zone_id is null then 'unknown' else 'zone' end
  from (select r2.id, z.id as zone_id, z.lat as zone_lat, z.lon as zone_lon
          from public.reports r2 left join public.zones z on z.id = r2.neighbourhood
         where r2.user_id = p_user_id or (v_reporter is not null and r2.reporter_id = v_reporter)) t
  where r.id = t.id;
  get diagnostics v_reports = row_count;

  if v_reporter is not null then
    update public.reporters set phone_hash = 'deleted:' || gen_random_uuid(), phone_masked = 'deleted',
           display_name = null, zone_id = null, verified = false
     where id = v_reporter;
  end if;
  if v_e164 is not null then
    delete from public.alert_subscribers where phone_hash = public.phone_hash(v_e164);
  end if;
  update public.profiles set deleted_at = now(), display_name = null, avatar_path = null, reporter_id = null, alert_zones = '{}'
   where user_id = p_user_id;
  update public.devices set active = false, deactivated_at = now() where user_id = p_user_id;

  return jsonb_build_object('reporterId', v_reporter, 'reportsAnonymized', v_reports,
                            'evidencePaths', to_jsonb(v_paths), 'avatarPath', v_avatar);
end $$;

-- ── SQL API for the mobile Edge Functions (service role; the caller passes the verified user id) ──
create or replace function public.mobile_profile(p_user_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'userId', p.user_id,
    'phoneMasked', public.phone_mask(public.auth_phone_e164(u.phone)),
    'displayName', p.display_name,
    'avatarPath', p.avatar_path,
    'preferredLanguage', p.preferred_language,
    'homeNeighbourhood', p.home_neighbourhood,
    'alertZones', to_jsonb(p.alert_zones),
    'role', p.role,
    'trustedObserver', coalesce(r.trusted_observer, false),
    'trustScore', r.trust_score,
    'reportsCount', coalesce(r.reports_count, 0),
    'confirmedReportsCount', coalesce(r.matched_count, 0),
    'createdAt', public.iso(p.created_at),
    'updatedAt', public.iso(p.updated_at))
  from public.profiles p
  join auth.users u on u.id = p.user_id
  left join public.reporters r on r.id = p.reporter_id
  where p.user_id = p_user_id and p.deleted_at is null
$$;

-- p_patch keys: displayName, preferredLanguage, homeNeighbourhood, alertZones, avatarPath (already validated by the function).
create or replace function public.mobile_update_profile(p_user_id uuid, p_patch jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare p public.profiles;
begin
  if p_patch ? 'avatarPath' and p_patch ->> 'avatarPath' is not null
     and left(p_patch ->> 'avatarPath', 37) <> p_user_id::text || '/' then
    raise exception 'avatar path must be in the user folder' using errcode = '22023';
  end if;
  update public.profiles set
    display_name = case when p_patch ? 'displayName' then nullif(btrim(p_patch ->> 'displayName'), '') else display_name end,
    preferred_language = coalesce(p_patch ->> 'preferredLanguage', preferred_language),
    home_neighbourhood = case when p_patch ? 'homeNeighbourhood' then p_patch ->> 'homeNeighbourhood' else home_neighbourhood end,
    alert_zones = case when p_patch ? 'alertZones' then array(select jsonb_array_elements_text(p_patch -> 'alertZones')) else alert_zones end,
    avatar_path = case when p_patch ? 'avatarPath' then p_patch ->> 'avatarPath' else avatar_path end,
    updated_at = now()
  where user_id = p_user_id and deleted_at is null
  returning * into p;
  if not found then raise exception 'profile not found' using errcode = 'P0002'; end if;

  -- The registered zone and language also serve SMS reports without a zone (RES-03) and the user's devices.
  if p.reporter_id is not null then
    update public.reporters set zone_id = coalesce(p.home_neighbourhood, zone_id), language = p.preferred_language
     where id = p.reporter_id;
  end if;
  update public.devices set language = p.preferred_language, neighbourhood = coalesce(p.home_neighbourhood, neighbourhood)
   where user_id = p_user_id;
  return public.mobile_profile(p_user_id);
end $$;

create or replace function public.mobile_my_reports(p_user_id uuid, p_limit int default 20, p_before timestamptz default null) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(t.x order by t.felt_at desc), '[]'::jsonb) from (
    select r.felt_at, jsonb_build_object(
      'id', r.id, 'clientId', r.client_report_id, 'channel', r.channel,
      'feltAt', public.iso(r.felt_at), 'receivedAt', public.iso(r.received_at),
      'neighbourhood', r.neighbourhood, 'shakingLevel', r.shaking_level,
      'sounds', to_jsonb(r.sounds), 'visibleSigns', to_jsonb(r.visible_signs),
      'freeText', r.free_text, 'evidenceCount', cardinality(r.evidence_paths), 'status', r.status,
      'event', case when c.event_id is null then null else jsonb_build_object(
        'id', c.event_id, 'originTime', public.iso(c.origin_time), 'level', c.level,
        'levelLabel', c.level_label, 'levelLabelFr', c.level_label_fr,
        'zoneLabel', c.zone_label, 'zoneLabelFr', c.zone_label_fr, 'status', c.status) end) as x
    from public.reports r
    left join public.public_event_cards c on c.event_id = r.event_id
    where (r.user_id = p_user_id
           or r.reporter_id = (select reporter_id from public.profiles where user_id = p_user_id and deleted_at is null))
      and (p_before is null or r.felt_at < p_before)
    order by r.felt_at desc
    limit greatest(1, least(coalesce(p_limit, 20), 100))) t
$$;

-- Inbox: public broadcasts for the user's zones (all of them if the user has no zone) + personal notifications.
create or replace function public.mobile_notifications(p_user_id uuid, p_type text default null, p_limit int default 20,
                                                       p_before timestamptz default null) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  with me as (
    select preferred_language as lang, home_neighbourhood as home, alert_zones as zones
      from public.profiles where user_id = p_user_id and deleted_at is null
  ), pub as (
    select m.created_at, jsonb_build_object(
      'id', m.id, 'source', 'broadcast', 'type', public.app_message_type(m),
      'title', t.v ->> 'title', 'headline', t.v ->> 'headline', 'body', t.v ->> 'body',
      'level', m.level, 'confidence', m.confidence, 'zones', to_jsonb(m.zones),
      'eventId', coalesce(m.event_id, a.event_id), 'reportId', null, 'alertId', m.alert_id, 'data', m.data,
      'readAt', public.iso(rd.read_at), 'createdAt', public.iso(m.created_at)) as x
    from public.app_messages m
    cross join me
    cross join lateral (select public.app_message_text(m, me.lang) as v) t
    left join public.alerts a on a.id = m.alert_id
    left join public.app_message_reads rd on rd.message_id = m.id and rd.user_id = p_user_id
    where m.created_at > now() - interval '30 days'
      and (cardinality(m.zones) = 0 or 'all' = any (m.zones)
           or (me.home is null and cardinality(me.zones) = 0)
           or me.home = any (m.zones) or me.zones && m.zones)
  ), own as (
    select n.created_at, jsonb_build_object(
      'id', n.id, 'source', 'personal', 'type', n.type, 'title', n.title, 'headline', null, 'body', n.body,
      'level', null, 'confidence', null, 'zones', '[]'::jsonb, 'eventId', n.event_id, 'reportId', n.report_id,
      'alertId', null, 'data', n.data, 'readAt', public.iso(n.read_at), 'createdAt', public.iso(n.created_at)) as x
    from public.user_notifications n where n.user_id = p_user_id
  ), merged as (
    select * from pub union all select * from own
  )
  select jsonb_build_object(
    'items', coalesce((select jsonb_agg(s.x order by s.created_at desc) from (
        select * from merged
         where (p_type is null or x ->> 'type' = p_type) and (p_before is null or created_at < p_before)
         order by created_at desc limit greatest(1, least(coalesce(p_limit, 20), 100))) s), '[]'::jsonb),
    'unreadCount', (select count(*) from merged where x ->> 'readAt' is null))
$$;

create or replace function public.mobile_mark_read(p_user_id uuid, p_ids uuid[] default '{}', p_all boolean default false) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_own int; v_pub int;
begin
  update public.user_notifications set read_at = now()
   where user_id = p_user_id and read_at is null and (p_all or id = any (coalesce(p_ids, '{}')));
  get diagnostics v_own = row_count;
  insert into public.app_message_reads (user_id, message_id)
  select p_user_id, m.id from public.app_messages m
   where (p_all and m.created_at > now() - interval '30 days') or m.id = any (coalesce(p_ids, '{}'))
  on conflict do nothing;
  get diagnostics v_pub = row_count;
  return jsonb_build_object('marked', v_own + v_pub);
end $$;

-- Public feed (anonymous): current level (admin rule: highest confirmed felt event of the last 24 h, else 1),
-- the last public events and the last update time. Light: no message bodies unless asked.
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
        'confidence', c.confidence, 'status', c.status, 'alertSent', c.alert_sent,
        'summary', case when v_lang = 'fr' then c.summary_fr else c.summary_en end,
        'safetyAdvice', case when v_lang = 'fr' then c.advice_fr else c.advice_en end) order by c.origin_time desc)
      from (select * from public.public_event_cards
             where p_zone is null or p_zone = any (zone_ids)
             order by origin_time desc limit greatest(1, least(coalesce(p_limit, 10), 50))) c), '[]'::jsonb),
    'messages', case when p_with_messages then coalesce(f -> 'messages', '[]'::jsonb) else null end);
end $$;

-- ── Push dispatch bookkeeping (used by the push-dispatch Edge Function) ─────
alter table public.push_queue drop constraint if exists push_queue_status_check;
alter table public.push_queue add constraint push_queue_status_check
  check (status in ('pending','sending','sent','mocked','failed','skipped'));
alter table public.push_queue add column if not exists claimed_at timestamptz;

-- Atomically claims up to p_limit pending pushes (and pushes stuck in 'sending' for 10 minutes, at most 3 tries).
create or replace function public.push_queue_claim(p_limit int default 500) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v jsonb;
begin
  with picked as (
    select id from public.push_queue
     where status = 'pending' or (status = 'sending' and claimed_at < now() - interval '10 minutes' and attempts < 3)
     order by created_at
     limit greatest(1, least(coalesce(p_limit, 500), 1000))
     for update skip locked
  ), claimed as (
    update public.push_queue q set status = 'sending', attempts = q.attempts + 1, claimed_at = now()
      from picked where q.id = picked.id
    returning q.*
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', c.id, 'title', c.title, 'body', c.body, 'data', c.data,
      'personal', c.user_notification_id is not null,
      'alertId', (select m.alert_id from public.app_messages m where m.id = c.app_message_id),
      'provenance', c.provenance, 'deviceId', d.id, 'token', d.push_token, 'provider', d.provider, 'active', d.active,
      'ownerPhone', public.auth_phone_e164(u.phone)) order by c.created_at), '[]'::jsonb)
    into v
    from claimed c join public.devices d on d.id = c.device_id left join auth.users u on u.id = d.user_id;
  return v;
end $$;

-- p_results: [{ id, status: sent|mocked|failed|skipped, ticketId, error, deviceGone }]
create or replace function public.push_queue_complete(p_results jsonb, p_provider text default 'mock') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_n int;
begin
  with x as (
    select * from jsonb_to_recordset(coalesce(p_results, '[]'::jsonb))
      as t(id uuid, status text, "ticketId" text, error text, "deviceGone" boolean)
  ), upd as (
    update public.push_queue q set status = x.status, ticket_id = x."ticketId", error = left(x.error, 200),
           sent_at = case when x.status in ('sent','mocked') then now() else q.sent_at end
      from x where q.id = x.id and x.status in ('sent','mocked','failed','skipped')
    returning q.id, q.device_id, q.status, q.title, q.body, q.data, q.provenance, q.app_message_id, x.error, x."deviceGone" as gone
  ), dev_gone as (
    update public.devices d set active = false, last_error = 'DeviceNotRegistered', deactivated_at = now()
      from upd where d.id = upd.device_id and upd.gone is true
    returning d.id
  ), dev_fail as (
    update public.devices d set failure_count = d.failure_count + 1, last_error = left(upd.error, 200)
      from upd where d.id = upd.device_id and upd.status = 'failed' and upd.gone is not true
    returning d.id
  ), dev_ok as (
    update public.devices d set failure_count = 0, last_error = null
      from upd where d.id = upd.device_id and upd.status = 'sent'
    returning d.id
  ), logged as (
    -- Delivery log for the dashboard (admin outbox), never with the token.
    insert into public.outbox (channel, to_masked, body, provider, status, alert_id, reason, provenance)
    select 'push', 'device …' || right(replace(d.push_token, ']', ''), 6), left(upd.title || ': ' || upd.body, 480), p_provider,
           upd.status, (select m.alert_id from public.app_messages m where m.id = upd.app_message_id),
           coalesce(upd.data ->> 'type', 'push'), upd.provenance
      from upd join public.devices d on d.id = upd.device_id
     where upd.status in ('sent','mocked','failed')
    returning 1
  )
  select count(*) into v_n from upd;
  return jsonb_build_object('updated', v_n);
end $$;

-- Tickets sent more than 15 minutes ago whose receipt was not checked yet.
create or replace function public.push_receipts_pending(p_limit int default 1000) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'ticketId', ticket_id)), '[]'::jsonb) from (
    select id, ticket_id from public.push_queue
     where status = 'sent' and ticket_id is not null and receipt_checked_at is null and sent_at < now() - interval '15 minutes'
     order by sent_at limit greatest(1, least(coalesce(p_limit, 1000), 1000))) t
$$;

-- p_results: [{ id, ok, error, deviceGone }]
create or replace function public.push_receipts_apply(p_results jsonb) returns int
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_n int;
begin
  with x as (
    select * from jsonb_to_recordset(coalesce(p_results, '[]'::jsonb)) as t(id uuid, ok boolean, error text, "deviceGone" boolean)
  ), upd as (
    update public.push_queue q set receipt_checked_at = now(),
           status = case when x.ok then q.status else 'failed' end, error = case when x.ok then q.error else left(x.error, 200) end
      from x where q.id = x.id
    returning q.device_id, x."deviceGone" as gone
  ), dev as (
    update public.devices d set active = false, last_error = 'DeviceNotRegistered', deactivated_at = now()
      from upd where d.id = upd.device_id and upd.gone is true
    returning 1
  )
  select count(*) into v_n from upd;
  return v_n;
end $$;

-- ── Storage helpers (reading storage.objects is allowed; deletions go through the Storage API) ──
create or replace function public.storage_object_names(p_bucket text, p_user_id uuid) returns text[]
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(array_agg(name order by name), '{}') from storage.objects
   where bucket_id = p_bucket and name like p_user_id::text || '/%'
$$;

-- Evidence files to delete: expired (report older than evidenceDays), orphan uploads (no report after
-- orphanUploadDays) and photos over the size limit.
create or replace function public.evidence_cleanup_candidates(p_limit int default 1000) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  with cfg as (
    select coalesce((public.app_config_json('mobile_retention') ->> 'evidenceDays')::int, 365) as days,
           coalesce((public.app_config_json('mobile_retention') ->> 'orphanUploadDays')::int, 7) as orphan_days,
           coalesce((public.app_config_json('mobile_evidence_limits') ->> 'imageMaxBytes')::bigint, 10485760) as image_max
  ), refs as (
    select p as path, max(r.felt_at) as felt_at from public.reports r, unnest(r.evidence_paths) p group by p
  )
  select coalesce(jsonb_agg(jsonb_build_object('name', c.name, 'reason', c.reason)), '[]'::jsonb) from (
    select o.name,
           case when refs.path is not null and refs.felt_at < now() - make_interval(days => cfg.days) then 'expired'
                when refs.path is null and o.created_at < now() - make_interval(days => cfg.orphan_days) then 'orphan'
                else 'oversize' end as reason
      from storage.objects o cross join cfg left join refs on refs.path = o.name
     where o.bucket_id = 'report-evidence'
       and ((refs.path is not null and refs.felt_at < now() - make_interval(days => cfg.days))
            or (refs.path is null and o.created_at < now() - make_interval(days => cfg.orphan_days))
            or (coalesce(o.metadata ->> 'mimetype', '') like 'image/%' and coalesce((o.metadata ->> 'size')::bigint, 0) > cfg.image_max))
     limit greatest(1, least(coalesce(p_limit, 1000), 5000))) c
$$;

-- Removes deleted files from the reports that referenced them.
create or replace function public.evidence_forget(p_paths text[]) returns int
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_n int;
begin
  update public.reports set evidence_paths = array(select p from unnest(evidence_paths) p where p <> all (p_paths))
   where evidence_paths && p_paths;
  get diagnostics v_n = row_count;
  return v_n;
end $$;

-- ── Scheduled jobs ──────────────────────────────────────────────────────────
select cron.schedule('weekly-report', '0 7 * * 1', $job$select public.mobile_weekly_report()$job$);
select cron.schedule('devices-cleanup', '15 3 * * *', $job$select public.devices_cleanup()$job$);
select cron.schedule('push-dispatch', '* * * * *', $job$select public.request_push_dispatch(true)$job$);
select cron.schedule('mobile-maintenance', '30 3 * * *', $job$select public.call_function('mobile-maintenance', '{}'::jsonb)$job$);

-- ── Function privileges ─────────────────────────────────────────────────────
do $$
declare f text;
begin
  foreach f in array array[
    'request_push_dispatch(boolean)', 'on_app_message_inserted()', 'report_update_text(text, int, timestamptz, text)',
    'enqueue_report_update(uuid)', 'on_report_linked()', 'on_event_confirmed()', 'mobile_weekly_report(timestamptz)',
    'devices_cleanup()', 'anonymize_account(uuid)', 'mobile_profile(uuid)', 'mobile_update_profile(uuid, jsonb)',
    'mobile_my_reports(uuid, int, timestamptz)', 'mobile_notifications(uuid, text, int, timestamptz)',
    'mobile_mark_read(uuid, uuid[], boolean)', 'mobile_public_feed(text, int, text, boolean)',
    'push_queue_claim(int)', 'push_queue_complete(jsonb, text)', 'push_receipts_pending(int)', 'push_receipts_apply(jsonb)',
    'storage_object_names(text, uuid)', 'evidence_cleanup_candidates(int)', 'evidence_forget(text[])',
    'auth_phone_e164(text)', 'app_message_text(public.app_messages, text)', 'app_message_type(public.app_messages)'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;
