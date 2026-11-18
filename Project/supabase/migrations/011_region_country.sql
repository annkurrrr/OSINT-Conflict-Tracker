-- =====================================================================
-- Geospatial OSINT Conflict Tracker · 011_region_country.sql   (Phase 6)
-- Run after 001-010. Safe to re-run.
--
-- The loader can now also load this war's events outside Ukraine (UCDP
-- records strikes in Russia and one in Poland under the "Russia - Ukraine"
-- conflict), with those countries' regions. The region filter and the
-- choropleth tooltip therefore need each region's country.
-- Only the 'regions' item of get_filter_options and the feature properties
-- of get_region_stats change.
-- =====================================================================

set search_path = public, extensions;

create or replace function public.get_filter_options()
returns json
language sql
stable
set search_path = public, extensions
as $$
  select json_build_object(
    'event_types', coalesce(
      (select json_agg(t.event_type order by t.event_type)
         from (select distinct event_type
                 from incidents
                where archived_at is null) t),
      '[]'::json),
    -- Ukraine's regions first, then other countries; by name within a country.
    'regions', coalesce(
      (select json_agg(json_build_object('region_id', r.region_id, 'name', r.name, 'country', r.country)
                       order by r.country <> 'Ukraine', r.country, r.name)
         from regions r
        where exists (select 1
                        from locations l
                        join incidents i on i.location_id = l.location_id
                       where l.region_id = r.region_id
                         and i.archived_at is null)),
      '[]'::json),
    'weapons', coalesce(
      (select json_agg(json_build_object('weapon_id', w.weapon_id, 'name', w.name,
                                         'category', w.category, 'incidents', w.n)
                       order by w.name)
         from (select w.weapon_id, w.name, w.category, count(*) as n
                 from weapons w
                 join incident_weapons iw on iw.weapon_id = w.weapon_id
                 join incidents i on i.incident_id = iw.incident_id
                where i.archived_at is null
                group by w.weapon_id) w),
      '[]'::json),
    'min_date', (select min(event_date) from incidents where archived_at is null),
    'max_date', (select max(event_date) from incidents where archived_at is null)
  );
$$;

create or replace function public.get_region_stats(
  p_date_from  date default null,
  p_date_to    date default null,
  p_event_type text default null,
  p_weapon_id  bigint default null
)
returns json
language sql
stable
set search_path = public, extensions
as $$
  with filtered as (
    select l.region_id,
           count(*)                    as incidents,
           coalesce(sum(c.deaths), 0)  as deaths
      from incidents i
      join locations l on l.location_id = i.location_id
      left join (select incident_id, sum(killed) as deaths
                   from casualties
                  group by incident_id) c on c.incident_id = i.incident_id
     where i.archived_at is null
       and (p_date_from  is null or i.event_date >= p_date_from)
       and (p_date_to    is null or i.event_date <= p_date_to)
       and (p_event_type is null or i.event_type  = p_event_type)
       and (p_weapon_id  is null or exists (select 1 from incident_weapons iw
                                             where iw.incident_id = i.incident_id
                                               and iw.weapon_id   = p_weapon_id))
     group by l.region_id
  )
  select json_build_object(
    'type', 'FeatureCollection',
    'features', coalesce(json_agg(json_build_object(
      'type', 'Feature',
      'geometry', ST_AsGeoJSON(ST_SimplifyPreserveTopology(r.boundary::geometry, 0.01), 5)::json,
      'properties', json_build_object(
        'region_id', r.region_id,
        'name',      r.name,
        'country',   r.country,
        'iso_code',  r.iso_code,
        'incidents', coalesce(f.incidents, 0),
        'deaths',    coalesce(f.deaths, 0))
    ) order by r.name), '[]'::json)
  )
  from regions r
  left join filtered f on f.region_id = r.region_id
  where r.boundary is not null;
$$;

grant execute on function public.get_filter_options() to anon, authenticated;
grant execute on function public.get_region_stats(date, date, text, bigint) to anon, authenticated;

notify pgrst, 'reload schema';
