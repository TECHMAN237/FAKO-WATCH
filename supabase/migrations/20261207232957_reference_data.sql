-- Reference data: region, zones (approximate centres), sensors, default alert rule, runtime config.
-- FKO-* sensors are a SYNTHETIC demo network (provenance 'simulator'), not real instruments.
-- XB_* stations are real (Wiens & Nyblade 2005, doi:10.7914/SN/XB_2005), used to replay archived data.
-- Device ingest keys are NOT set here: scripts/provision_devices.ts generates them and stores only hashes.

insert into public.regions (id, name, center_lat, center_lon, radius_km, timezone)
values ('fako', 'Mount Cameroon (Fako)', 4.20, 9.17, 60, 'Africa/Douala')
on conflict (id) do nothing;

insert into public.zones (id, region_id, name, lat, lon, radius_km, elevation_m, elevation_band, site_correction, ussd_index, aliases) values
  ('buea',      'fako', 'Buea',      4.1530, 9.2410, 3,   870,  'high',    0, 1, '{BUEA TOWN,GREAT SOPPO,SOPPO}'),
  ('molyko',    'fako', 'Molyko',    4.1480, 9.2880, 2,   520,  'middle',  0, 2, '{UB,CHECKPOINT}'),
  ('muea',      'fako', 'Muea',      4.1250, 9.3020, 2.5, 380,  'middle',  0, 3, '{}'),
  ('bokwango',  'fako', 'Bokwango',  4.1760, 9.2300, 2,   1100, 'high',    0, 4, '{BOKWAI}'),
  ('limbe',     'fako', 'Limbe',     4.0170, 9.2100, 4,   20,   'low',     0, 5, '{VICTORIA}'),
  ('tiko',      'fako', 'Tiko',      4.0750, 9.3600, 3,   10,   'low',     0, 6, '{}'),
  ('mutengene', 'fako', 'Mutengene', 4.0910, 9.3110, 2.5, 150,  'low',     0, 7, '{}'),
  ('ekona',     'fako', 'Ekona',     4.2240, 9.3300, 2.5, 450,  'middle',  0, 8, '{}'),
  ('other',     'fako', 'Other',     4.2000, 9.1700, 60,  null, 'unknown', 0, 9, '{AUTRE}')
on conflict (id) do nothing;

insert into public.sensors (code, name, type, device_kind, region_id, lat, lon, elevation_m, provenance, network) values
  ('FKO-ST01', 'Buea',        'station',     'broadband',        'fako', 4.1560, 9.2350, 950,  'simulator', 'FKO'),
  ('FKO-ST02', 'Ekona',       'station',     'broadband',        'fako', 4.2300, 9.3250, 420,  'simulator', 'FKO'),
  ('FKO-ST03', 'Idenau',      'station',     'broadband',        'fako', 4.2400, 9.0250, 60,   'simulator', 'FKO'),
  ('FKO-ST04', 'Limbe',       'station',     'broadband',        'fako', 4.0300, 9.1950, 40,   'simulator', 'FKO'),
  ('FKO-ST05', 'North flank', 'station',     'broadband',        'fako', 4.3200, 9.1800, 1200, 'simulator', 'FKO'),
  ('FKO-SC01', 'Bokwango',    'seismoscope', 'low_cost_digital', 'fako', 4.1750, 9.2280, 1100, 'simulator', 'FKO'),
  ('FKO-SC02', 'Mapanja',     'seismoscope', 'low_cost_digital', 'fako', 4.1180, 9.1200, 600,  'simulator', 'FKO'),
  ('FKO-SC03', 'Muea',        'seismoscope', 'low_cost_digital', 'fako', 4.1350, 9.3000, 380,  'simulator', 'FKO'),
  ('XB_CM09',  'XB CM09',     'station',     'broadband',        'fako', 4.2340, 9.3280, 354,  'real_xb_2005_2007', 'XB'),
  ('XB_CM13',  'XB CM13',     'station',     'broadband',        'fako', 4.5880, 9.4620, 167,  'real_xb_2005_2007', 'XB'),
  ('XB_CM08',  'XB CM08',     'station',     'broadband',        'fako', 3.9090, 9.8630, 46,   'real_xb_2005_2007', 'XB')
on conflict (code) do nothing;

insert into public.alert_rules (region_id, name)
select 'fako', 'default'
where not exists (select 1 from public.alert_rules where region_id = 'fako' and active);

insert into public.app_config (key, value) values
  ('functions_url', 'https://zxcqrrzeygbhdfaqflrj.supabase.co/functions/v1'),
  ('reporter_verification', 'mock')
on conflict (key) do update set value = excluded.value;
