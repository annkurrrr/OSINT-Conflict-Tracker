-- =====================================================================
-- Geospatial OSINT Conflict Tracker · 003_rpcs.sql
-- Read-only functions the React app calls with supabase.rpc(...).
-- Run after 001_schema.sql and 002_real_data.sql. Safe to re-run.
--
-- Note: Supabase's API returns at most 1000 rows from a function that
-- returns a SET of rows. The map can need more than that, so the list
-- functions return ONE json value instead, which is not cut off.
-- =====================================================================

set search_path = public, extensions;

-- Older versions of these functions had different return types or arguments.
drop function if exists public.get_incidents(date, date, text);
drop function if exists public.get_incidents(date, date, text, bigint);
drop function if exists public.get_region_stats(date, date, text);
-- Phase 1 added p_weapon_id to these two; this file now creates the 5- and 4-argument versions.
drop function if exists public.get_incidents(date, date, text, bigint, bigint);
drop function if exists public.get_region_stats(date, date, text, bigint);

-- ---------------------------------------------------------------------
-- get_filter_options()
-- Values for the filter panel: the incident types and regions present in
-- the data, and the earliest and latest event dates.
-- ---------------------------------------------------------------------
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
    'regions', coalesce(
      (select json_agg(json_build_object('region_id', r.region_id, 'name', r.name) order by r.name)
         from regions r
        where exists (select 1
                        from locations l
                        join incidents i on i.location_id = l.location_id
                       where l.region_id = r.region_id
                         and i.archived_at is null)),
      '[]'::json),
    -- Weapons linked to at least one visible incident (Analyst weapon filter, FR4).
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

-- ---------------------------------------------------------------------
-- get_incidents(date_from, date_to, event_type, region_id, weapon_id) — W1 map (FR3, FR4, FR10).
-- NULL for any argument means "no filter on that column".
-- Returns a JSON array of incidents with their point as lat/lon.
-- ---------------------------------------------------------------------
create or replace function public.get_incidents(
  p_date_from  date   default null,
  p_date_to    date   default null,
  p_event_type text   default null,
  p_region_id  bigint default null,
  p_weapon_id  bigint default null
)
returns json
language sql
stable
set search_path = public, extensions
as $$
  select coalesce(json_agg(json_build_object(
           'incident_id',       i.incident_id,
           'event_date',        i.event_date,
           'event_type',        i.event_type,
           'verification_tier', i.verification_tier,
           'location_name',     l.name,
           'lat',               round(ST_Y(l.geom::geometry)::numeric, 5),
           'lon',               round(ST_X(l.geom::geometry)::numeric, 5))
         order by i.event_date desc, i.incident_id desc), '[]'::json)
    from incidents i
    join locations l on l.location_id = i.location_id
   where i.archived_at is null
     and (p_date_from  is null or i.event_date >= p_date_from)
     and (p_date_to    is null or i.event_date <= p_date_to)
     and (p_event_type is null or i.event_type  = p_event_type)
     and (p_region_id  is null or l.region_id   = p_region_id)
     and (p_weapon_id  is null or exists (select 1 from incident_weapons iw
                                           where iw.incident_id = i.incident_id
                                             and iw.weapon_id   = p_weapon_id));
$$;

-- ---------------------------------------------------------------------
-- get_region_stats(date_from, date_to, event_type, weapon_id) — choropleth layer.
-- A GeoJSON FeatureCollection: one feature per oblast, holding its
-- simplified boundary polygon plus the number of incidents and deaths
-- that match the filters.
-- ---------------------------------------------------------------------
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
        'iso_code',  r.iso_code,
        'incidents', coalesce(f.incidents, 0),
        'deaths',    coalesce(f.deaths, 0))
    ) order by r.name), '[]'::json)
  )
  from regions r
  left join filtered f on f.region_id = r.region_id
  where r.boundary is not null;
$$;

-- ---------------------------------------------------------------------
-- get_incident_detail(incident_id) — W4 modal (FR6, FR7, FR11, UC09).
-- One JSON object that joins all five entities around the incident.
-- Returns NULL if the incident does not exist.
-- "injured" stays NULL when no source reported it (UCDP reports deaths only).
-- ---------------------------------------------------------------------
create or replace function public.get_incident_detail(p_incident_id bigint)
returns json
language sql
stable
set search_path = public, extensions
as $$
  select json_build_object(
    'incident_id',       i.incident_id,
    'external_id',       i.external_id,
    'event_date',        i.event_date,
    'event_type',        i.event_type,
    'description',       i.description,
    'source',            i.source,
    'verification_tier', i.verification_tier,
    'location', json_build_object(
      'name',          l.name,
      'region',        r.name,
      'country',       r.country,
      'geo_precision', l.geo_precision,
      'lat',           ST_Y(l.geom::geometry),
      'lon',           ST_X(l.geom::geometry)
    ),
    'casualty_totals', (
      select json_build_object(
        'killed',         coalesce(sum(c.killed), 0),
        'injured',        sum(c.injured),
        'civilian_count', coalesce(sum(c.civilian_count), 0),
        'military_count', coalesce(sum(c.military_count), 0)
      )
      from casualties c
      where c.incident_id = i.incident_id
    ),
    'casualties', coalesce((
      select json_agg(json_build_object(
               'casualty_id',    c.casualty_id,
               'killed',         c.killed,
               'injured',        c.injured,
               'civilian_count', c.civilian_count,
               'military_count', c.military_count,
               'reported_by',    c.reported_by)
             order by c.casualty_id)
      from casualties c
      where c.incident_id = i.incident_id
    ), '[]'::json),
    'weapons', coalesce((
      select json_agg(json_build_object(
               'weapon_id',      w.weapon_id,
               'name',           w.name,
               'category',       w.category,
               'origin_country', w.origin_country,
               'range_km',       w.range_km,
               'quantity',       iw.quantity)
             order by w.name)
      from incident_weapons iw
      join weapons w on w.weapon_id = iw.weapon_id
      where iw.incident_id = i.incident_id
    ), '[]'::json),
    'reports', coalesce((
      select json_agg(json_build_object(
               'report_id',      o.report_id,
               'source_name',    o.source_name,
               'published_date', o.published_date,
               'title',          o.title,
               'url',            o.url)
             order by o.published_date, o.report_id)
      from osint_reports o
      where o.incident_id = i.incident_id
        and o.archived_at is null
    ), '[]'::json)
  )
  from incidents i
  join locations l on l.location_id = i.location_id
  join regions   r on r.region_id   = l.region_id
  where i.incident_id = p_incident_id;
$$;

grant execute on function public.get_filter_options()                          to anon, authenticated;
grant execute on function public.get_incidents(date, date, text, bigint, bigint) to anon, authenticated;
grant execute on function public.get_region_stats(date, date, text, bigint)     to anon, authenticated;
grant execute on function public.get_incident_detail(bigint)                    to anon, authenticated;

-- Tell the Supabase API (PostgREST) to pick up the new functions now.
notify pgrst, 'reload schema';
