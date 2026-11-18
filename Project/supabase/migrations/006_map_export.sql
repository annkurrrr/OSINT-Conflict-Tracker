-- =====================================================================
-- Geospatial OSINT Conflict Tracker · 006_map_export.sql   (Phase 4)
-- Run after 001-005. Safe to re-run.
--
--   get_monthly_counts(...)  bars of the W1 time slider (FR3)
--   export_geojson(...)      W5 "Export filtered results" as GeoJSON (FR12, UC10)
--
-- The heatmap layer (FR10) needs no new SQL: it draws the same points
-- that get_incidents already returns.
-- =====================================================================

set search_path = public, extensions;

drop function if exists public.get_monthly_counts(text, bigint, bigint);
drop function if exists public.export_geojson(date, date, text, bigint, bigint,
                                              double precision, double precision, double precision,
                                              boolean, boolean, boolean, boolean, bigint, integer);

-- ---------------------------------------------------------------------
-- get_monthly_counts(event_type, region_id, weapon_id)
-- Incidents per calendar month for the time slider. The dates are not a
-- filter here (the slider is what picks them); the other map filters are.
-- Every month from the first to the last incident is listed, with 0 for
-- months that have none, so the bars line up with the slider positions:
--   [ {"month": "2022-02", "incidents": 1234}, ... ]
-- ---------------------------------------------------------------------
create or replace function public.get_monthly_counts(
  p_event_type text   default null,
  p_region_id  bigint default null,
  p_weapon_id  bigint default null
)
returns json
language sql
stable
set search_path = public, extensions
as $$
  with bounds as (
    select date_trunc('month', min(event_date))::date as lo,
           date_trunc('month', max(event_date))::date as hi
      from incidents
     where archived_at is null
  ),
  counts as (
    select date_trunc('month', i.event_date)::date as m, count(*) as n
      from incidents i
      join locations l on l.location_id = i.location_id
     where i.archived_at is null
       and (p_event_type is null or i.event_type = p_event_type)
       and (p_region_id  is null or l.region_id  = p_region_id)
       and (p_weapon_id  is null or exists (select 1 from incident_weapons iw
                                             where iw.incident_id = i.incident_id
                                               and iw.weapon_id   = p_weapon_id))
     group by 1
  )
  select coalesce(json_agg(json_build_object('month', to_char(g.m, 'YYYY-MM'),
                                             'incidents', coalesce(c.n, 0))
                           order by g.m), '[]'::json)
    from bounds b
    cross join lateral generate_series(b.lo, b.hi, interval '1 month') as g(m)
    left join counts c on c.m = g.m::date
   where b.lo is not null;
$$;

-- ---------------------------------------------------------------------
-- export_geojson(filters..., centre/radius..., property choices..., after_id, limit)
--
-- One page of a GeoJSON FeatureCollection (RFC 7946: Point geometry,
-- WGS 84 / SRID 4326, [lon, lat]). The geometry comes from PostGIS with
-- ST_AsGeoJSON on the stored geography point.
--
-- Filters (NULL = no filter): the W1 map filters (dates, type, region,
-- weapon) and, for a radius-search export, a centre and radius in km
-- (ST_DWithin on the GiST-indexed geography column, as in radius_search).
--
-- Property choices (W5 "Include properties"):
--   incident_id is always included, so each feature can be traced back.
--   p_incident_fields  date, type, tier, source, description, place, region, country, precision
--   p_casualties       killed, civilian_count, military_count, injured (null = not reported)
--   p_weapons          list of weapon names
--   p_reports          linked reports: source, date, headline (UCDP gives no article URLs)
--   A radius export also adds distance_km.
--
-- Paging: Supabase stops a public query after 3 seconds, so the app asks
-- for pages of up to p_limit features ordered by incident_id, passing the
-- "next_after_id" of one page as p_after_id of the next. "total" is the
-- number of features in the whole export; "next_after_id" is null on the
-- last page. The first page (p_after_id null) also lists "page_after_ids",
-- the p_after_id of every later page, so those can be fetched in parallel:
--   { "type": "FeatureCollection", "total": 5586, "next_after_id": 81234,
--     "page_after_ids": [81234, 85120],
--     "features": [ { "type": "Feature", "id": 4817,
--                     "geometry": {"type": "Point", "coordinates": [30.52, 50.45]},
--                     "properties": { "incident_id": 4817, ... } }, ... ] }
-- ---------------------------------------------------------------------
create or replace function public.export_geojson(
  p_date_from       date             default null,
  p_date_to         date             default null,
  p_event_type      text             default null,
  p_region_id       bigint           default null,
  p_weapon_id       bigint           default null,
  p_lat             double precision default null,
  p_lon             double precision default null,
  p_km              double precision default null,
  p_incident_fields boolean          default true,
  p_casualties      boolean          default true,
  p_weapons         boolean          default true,
  p_reports         boolean          default false,
  p_after_id        bigint           default null,
  p_limit           integer          default 2000
)
returns json
language plpgsql
stable
set search_path = public, extensions
as $$
declare
  v_center geography;
  v_fields boolean := coalesce(p_incident_fields, true);
  v_cas    boolean := coalesce(p_casualties, true);
  v_weap   boolean := coalesce(p_weapons, true);
  v_rep    boolean := coalesce(p_reports, false);
begin
  -- A radius needs all three of lat, lon and km, with the same limits as radius_search.
  if p_lat is not null or p_lon is not null or p_km is not null then
    if p_lat is null or p_lon is null or p_km is null then
      raise exception 'A radius export needs p_lat, p_lon and p_km together' using errcode = '22023';
    end if;
    if p_lat not between -90 and 90 or p_lon not between -180 and 180 then
      raise exception 'Centre out of range: lat must be -90..90 and lon -180..180' using errcode = '22023';
    end if;
    if p_km not between 1 and 100 then
      raise exception 'Radius must be between 1 and 100 km' using errcode = '22023';
    end if;
    v_center := ST_SetSRID(ST_MakePoint(p_lon, p_lat), 4326)::geography;
  end if;
  if p_limit is null or p_limit not between 1 and 5000 then
    raise exception 'p_limit must be between 1 and 5000' using errcode = '22023';
  end if;
  if p_date_from is not null and p_date_to is not null and p_date_from > p_date_to then
    raise exception 'p_date_from must be on or before p_date_to' using errcode = '22023';
  end if;

  return (
    with hits as (
      select i.incident_id, i.event_date, i.event_type, i.verification_tier, i.source, i.description,
             l.name as location_name, l.geo_precision, l.geom, r.name as region, r.country
        from incidents i
        join locations l on l.location_id = i.location_id
        join regions   r on r.region_id   = l.region_id
       where i.archived_at is null
         and (p_date_from  is null or i.event_date >= p_date_from)
         and (p_date_to    is null or i.event_date <= p_date_to)
         and (p_event_type is null or i.event_type  = p_event_type)
         and (p_region_id  is null or l.region_id   = p_region_id)
         and (p_weapon_id  is null or exists (select 1 from incident_weapons iw
                                               where iw.incident_id = i.incident_id
                                                 and iw.weapon_id   = p_weapon_id))
         and (v_center     is null or ST_DWithin(l.geom, v_center, p_km * 1000))
    ),
    page as (
      -- one row more than asked for, to tell whether another page follows
      select *
        from hits
       where p_after_id is null or incident_id > p_after_id
       order by incident_id
       limit p_limit + 1
    ),
    shown as (
      select * from page order by incident_id limit p_limit
    ),
    features as (
      select s.incident_id,
             json_build_object(
               'type', 'Feature',
               'id', s.incident_id,
               'geometry', ST_AsGeoJSON(s.geom, 5)::json,
               'properties', props.p) as feature
        from shown s
        -- Casualty totals: sum over the incident's casualty rows. injured stays
        -- null when no source reported it (UCDP reports deaths only).
        left join lateral (
          select coalesce(sum(c.killed), 0)         as killed,
                 coalesce(sum(c.civilian_count), 0) as civilian_count,
                 coalesce(sum(c.military_count), 0) as military_count,
                 sum(c.injured)                     as injured
            from casualties c
           where v_cas and c.incident_id = s.incident_id
        ) cas on true
        -- Properties in a fixed, readable order; switched-off groups are left out.
        cross join lateral (
          select json_object_agg(k, v order by ord) as p
            from (values
              ( 1, 'incident_id',       to_json(s.incident_id),       true),
              ( 2, 'event_date',        to_json(s.event_date),        v_fields),
              ( 3, 'event_type',        to_json(s.event_type),        v_fields),
              ( 4, 'verification_tier', to_json(s.verification_tier), v_fields),
              ( 5, 'source',            to_json(s.source),            v_fields),
              ( 6, 'description',       to_json(s.description),       v_fields),
              ( 7, 'location_name',     to_json(s.location_name),     v_fields),
              ( 8, 'region',            to_json(s.region),            v_fields),
              ( 9, 'country',           to_json(s.country),           v_fields),
              (10, 'geo_precision',     to_json(s.geo_precision),     v_fields),
              (11, 'distance_km',
                   case when v_center is not null
                        then to_json(round((ST_Distance(s.geom, v_center) / 1000)::numeric, 2)) end,
                   v_center is not null),
              (12, 'killed',            to_json(cas.killed),          v_cas),
              (13, 'civilian_count',    to_json(cas.civilian_count),  v_cas),
              (14, 'military_count',    to_json(cas.military_count),  v_cas),
              (15, 'injured',           to_json(cas.injured),         v_cas),
              (16, 'weapons',
                   case when v_weap then coalesce(
                     (select json_agg(w.name order by w.name)
                        from incident_weapons iw
                        join weapons w on w.weapon_id = iw.weapon_id
                       where iw.incident_id = s.incident_id), '[]'::json) end,
                   v_weap),
              (17, 'reports',
                   case when v_rep then coalesce(
                     (select json_agg(json_build_object('source_name',    o.source_name,
                                                        'published_date', o.published_date,
                                                        'title',          o.title)
                                      order by o.published_date, o.report_id)
                        from osint_reports o
                       where o.incident_id = s.incident_id
                         and o.archived_at is null), '[]'::json) end,
                   v_rep)
            ) as t(ord, k, v, keep)
           where keep
        ) props
    )
    select json_build_object(
      'type',          'FeatureCollection',
      'total',         (select count(*) from hits),
      'next_after_id', case when (select count(*) from page) > p_limit
                            then (select max(incident_id) from shown) end,
      -- First page only: the p_after_id of every later page, so the app can
      -- fetch those pages side by side instead of one after another.
      'page_after_ids', case when p_after_id is null then coalesce(
                          (select json_agg(n.incident_id order by n.incident_id)
                             from (select incident_id, row_number() over (order by incident_id) as rn
                                     from hits) n
                            where n.rn % p_limit = 0
                              and n.rn < (select count(*) from hits)), '[]'::json) end,
      'features',      coalesce((select json_agg(f.feature order by f.incident_id) from features f), '[]'::json)
    )
  );
end;
$$;

grant execute on function public.get_monthly_counts(text, bigint, bigint) to anon, authenticated;
grant execute on function public.export_geojson(date, date, text, bigint, bigint,
                                                double precision, double precision, double precision,
                                                boolean, boolean, boolean, boolean, bigint, integer)
  to anon, authenticated;

notify pgrst, 'reload schema';
