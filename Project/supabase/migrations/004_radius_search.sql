-- =====================================================================
-- Geospatial OSINT Conflict Tracker · 004_radius_search.sql   (Phase 1)
-- W2 radius search (FR5, UC07): incidents within N km of a point,
-- nearest first. Run after 001, 002 and 003. Safe to re-run.
--
-- How it uses the spatial index:
--   ST_DWithin(locations.geom, centre, metres) on the geography column is
--   answered by the GiST index locations_geom_gix, so only locations near
--   the centre are read. Distances are in metres because geom is geography.
-- =====================================================================

set search_path = public, extensions;

drop function if exists public.radius_search(double precision, double precision, double precision,
                                             date, date, text, bigint, integer);

-- ---------------------------------------------------------------------
-- radius_search(lat, lon, km, date_from, date_to, event_type, weapon_id, max_rows)
-- NULL filters mean "no filter". Returns one JSON object:
--   { center: {lat, lon}, km, total, returned,
--     incidents: [ {incident_id, event_date, event_type, verification_tier,
--                   location_name, region, lat, lon, distance_km}, ... ] }
-- sorted by distance, then newest first. "total" counts every match;
-- "incidents" holds at most max_rows of them (the nearest ones).
-- ---------------------------------------------------------------------
create or replace function public.radius_search(
  p_lat        double precision,
  p_lon        double precision,
  p_km         double precision,
  p_date_from  date    default null,
  p_date_to    date    default null,
  p_event_type text    default null,
  p_weapon_id  bigint  default null,
  p_max_rows   integer default 2000
)
returns json
language plpgsql
stable
set search_path = public, extensions
as $$
declare
  centre geography;
begin
  if p_lat is null or p_lon is null or p_lat not between -90 and 90 or p_lon not between -180 and 180 then
    raise exception 'radius_search: centre must be a valid latitude/longitude'
      using errcode = '22023';
  end if;
  if p_km is null or p_km < 1 or p_km > 100 then
    raise exception 'radius_search: radius must be between 1 and 100 km'
      using errcode = '22023';
  end if;
  if p_max_rows is null or p_max_rows < 1 or p_max_rows > 5000 then
    raise exception 'radius_search: max_rows must be between 1 and 5000'
      using errcode = '22023';
  end if;

  centre := ST_SetSRID(ST_MakePoint(p_lon, p_lat), 4326)::geography;

  return (
    with near as (           -- spatial step: GiST index scan on locations
      select l.location_id,
             l.name                      as location_name,
             r.name                      as region,
             ST_Y(l.geom::geometry)      as lat,
             ST_X(l.geom::geometry)      as lon,
             ST_Distance(l.geom, centre) as metres
        from locations l
        join regions r on r.region_id = l.region_id
       where ST_DWithin(l.geom, centre, p_km * 1000)
    ),
    hits as (                -- relational step: the other filters
      select i.incident_id, i.event_date, i.event_type, i.verification_tier, n.*
        from incidents i
        join near n on n.location_id = i.location_id
       where i.archived_at is null
         and (p_date_from  is null or i.event_date >= p_date_from)
         and (p_date_to    is null or i.event_date <= p_date_to)
         and (p_event_type is null or i.event_type  = p_event_type)
         and (p_weapon_id  is null or exists (select 1 from incident_weapons iw
                                               where iw.incident_id = i.incident_id
                                                 and iw.weapon_id   = p_weapon_id))
    ),
    top as (
      select * from hits
       order by metres, event_date desc, incident_id desc
       limit p_max_rows
    )
    select json_build_object(
      'center',   json_build_object('lat', p_lat, 'lon', p_lon),
      'km',       p_km,
      'total',    (select count(*) from hits),
      'returned', (select count(*) from top),
      'incidents', coalesce((
        select json_agg(json_build_object(
                 'incident_id',       t.incident_id,
                 'event_date',        t.event_date,
                 'event_type',        t.event_type,
                 'verification_tier', t.verification_tier,
                 'location_name',     t.location_name,
                 'region',            t.region,
                 'lat',               round(t.lat::numeric, 5),
                 'lon',               round(t.lon::numeric, 5),
                 'distance_km',       round((t.metres / 1000)::numeric, 2))
               order by t.metres, t.event_date desc, t.incident_id desc)
          from top t), '[]'::json)
    )
  );
end;
$$;

grant execute on function public.radius_search(double precision, double precision, double precision,
                                               date, date, text, bigint, integer) to anon, authenticated;

notify pgrst, 'reload schema';
