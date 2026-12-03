-- =====================================================================
-- Geospatial OSINT Conflict Tracker · 012_world_perf.sql   (Phase 7)
-- Run after 001-011. Safe to re-run.
--
-- Some functions became slow with the worldwide data (87,100 incidents,
-- 86,211 articles); the public API stops a query after 3 seconds, and a
-- first call (cold cache) took up to 6.8 s (docs/PERFORMANCE.md, section 7):
--
-- 1. get_map_incidents: the map markers in a compact form. One small array
--    per incident, and each location (name, lat, lon) sent once instead of
--    once per incident (18,047 locations for 87,100 incidents). All dates:
--    5 MB instead of 16 MB and ~360 ms instead of ~820 ms in the database.
--    get_incidents (003/011) stays, returning one object per incident.
--    Like the other map functions below, it is plpgsql with custom plans.
--
-- 2. get_report_sources: counted the articles through the incidents and
--    read the whole headlines table (77 MB, the vectors are stored inline)
--    to count embedded ones. Now it counts per source with the source index,
--    and only looks at the exceptions: articles whose incidents are all
--    archived (found from the archived incidents, normally none) and
--    headlines without a vector (a partial index, normally empty).
--    It is security definer: row-level security hides archived incidents
--    from the API roles, and it needs them to find the hidden articles.
--
-- 3. semantic_search: with a narrow filter (for example type "Explosive
--    attack", ~1,300 articles, or a small country or source) the HNSW scan
--    has to walk thousands of neighbours before 20 pass the filter: 28 ms
--    warm, but 5.2 s on a cold cache. Now, when the type / country / source
--    filters leave at most 3,000 articles, those are ranked exactly
--    (distance to each one, no index), which is fast and returns the true
--    top results; otherwise the HNSW index is used as before. The results
--    are built by one helper, semantic_results, for both paths.
--    The country filter is a join to regions with "(p_country_id is null or
--    r.country_id = p_country_id)": each call is planned with its real values
--    (force_custom_plan), so this becomes "r.country_id = 67" and uses
--    regions_country_idx. Written as "region_id in (select ...)" inside the OR,
--    the subquery cannot become a join and every article link is scanned
--    (measured: 1.1 s instead of 0.06 s for Sudan).
--
-- 4. get_incidents, get_region_stats, get_monthly_counts (and
--    get_map_incidents): plpgsql with custom plans (see below).
--
-- 5. export_geojson, radius_search, admin_find_records (already plpgsql):
--    plpgsql plans a query with the real values for its first 5 calls in a
--    session, then may switch to one generic plan. For export_geojson that
--    plan does per-row lookups: 2.2-2.7 s per page (477,000 page reads)
--    instead of 0.35-0.7 s, right at the 3 s limit. They now always plan
--    with the real values (plan_cache_mode = force_custom_plan).
--
-- 6. Covering indexes. The free database reads from disk slowly, so a query
--    that is fast in memory can pass 3 s when its data is not cached: a full
--    read of incidents is 24 MB, mostly descriptions the map never shows.
--    incidents_live_cover holds what the map, choropleth, time slider and
--    filter lists need (5 MB): they read it alone ("index-only scan"), 5-30x
--    fewer pages. casualties_incident_killed_idx does the same for the death
--    counts and replaces casualties_incident_idx (same first column).
--
-- 7. admin_overview: counts embedded headlines without reading the vectors.
-- =====================================================================

set search_path = public, extensions;

-- Loads pgvector in this session, so the hnsw.* function settings are known (008).
select '[1]'::vector;

-- Map columns of the incidents shown (not archived), see 6. above.
create index if not exists incidents_live_cover on public.incidents (event_date, incident_id)
  include (location_id, event_type, verification_tier) where archived_at is null;
create index if not exists casualties_incident_killed_idx on public.casualties (incident_id) include (killed);
drop index if exists public.casualties_incident_idx;

-- Archived articles (normally none), for the admin counts; like incidents_archived_idx (007).
create index if not exists articles_archived_idx on public.articles (article_id) where archived_at is not null;

-- Headlines still waiting for a vector (normally none after an embedding run).
create index if not exists headlines_unembedded_idx on public.headlines (title) where embedding is null;

-- ---------------------------------------------------------------------
-- get_map_incidents(date_from, date_to, event_type, region_id, weapon_id, country_id)
-- Same filters and order as get_incidents (newest first). Returns
--   { "incidents": [[incident_id, event_date, event_type, verification_tier, location_id], ...],
--     "locations": [[location_id, name, lat, lon], ...] }
-- "locations" lists every location used by the incidents, once.
-- ---------------------------------------------------------------------
create or replace function public.get_map_incidents(
  p_date_from  date   default null,
  p_date_to    date   default null,
  p_event_type text   default null,
  p_region_id  bigint default null,
  p_weapon_id  bigint default null,
  p_country_id bigint default null
)
returns json
language plpgsql
stable
set search_path = public, extensions
set plan_cache_mode = force_custom_plan   -- plan each call with its real filter values
as $$
begin
  return (
    with hits as (
      select i.incident_id, i.event_date, i.event_type, i.verification_tier, i.location_id
        from incidents i
        join locations l on l.location_id = i.location_id
       where i.archived_at is null
         and (p_date_from  is null or i.event_date >= p_date_from)
         and (p_date_to    is null or i.event_date <= p_date_to)
         and (p_event_type is null or i.event_type  = p_event_type)
         and (p_region_id  is null or l.region_id   = p_region_id)
         and (p_country_id is null or l.region_id in (select region_id from regions where country_id = p_country_id))
         and (p_weapon_id  is null or exists (select 1 from incident_weapons iw
                                               where iw.incident_id = i.incident_id
                                                 and iw.weapon_id   = p_weapon_id))
    )
    select json_build_object(
      'incidents', coalesce((
        select json_agg(json_build_array(h.incident_id, h.event_date, h.event_type, h.verification_tier, h.location_id)
                        order by h.event_date desc, h.incident_id desc)
          from hits h), '[]'::json),
      'locations', coalesce((
        select json_agg(json_build_array(l.location_id, l.name,
                                         round(ST_Y(l.geom::geometry)::numeric, 5),
                                         round(ST_X(l.geom::geometry)::numeric, 5))
                        order by l.location_id)
          from locations l
         where l.location_id in (select location_id from hits)), '[]'::json)
    )
  );
end;
$$;

-- ---------------------------------------------------------------------
-- get_incidents, get_region_stats, get_monthly_counts: same queries as in
-- 011_world.sql, now run from plpgsql with plan_cache_mode = force_custom_plan.
-- A "language sql" function is planned without its argument values, so
-- "(p_x is null or ...)" cannot be simplified and the planner chose per-row
-- index lookups: ~111,000 page reads for the world view, against ~3,700 for
-- the same query planned with the values (docs/PERFORMANCE.md, section 7).
-- Fast while cached, but on a cold cache it passed the 3 s API limit.
-- Results are identical (checked with md5 over 14 filter combinations).
-- ---------------------------------------------------------------------
create or replace function public.get_incidents(
  p_date_from  date   default null,
  p_date_to    date   default null,
  p_event_type text   default null,
  p_region_id  bigint default null,
  p_weapon_id  bigint default null,
  p_country_id bigint default null
)
returns json
language plpgsql
stable
set search_path = public, extensions
set plan_cache_mode = force_custom_plan   -- plan each call with its real filter values
as $$
begin
  return (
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
       and (p_country_id is null or l.region_id in (select region_id from regions where country_id = p_country_id))
       and (p_weapon_id  is null or exists (select 1 from incident_weapons iw
                                             where iw.incident_id = i.incident_id
                                               and iw.weapon_id   = p_weapon_id))
  );
end;
$$;

create or replace function public.get_region_stats(
  p_date_from  date   default null,
  p_date_to    date   default null,
  p_event_type text   default null,
  p_weapon_id  bigint default null,
  p_country_id bigint default null
)
returns json
language plpgsql
stable
set search_path = public, extensions
set plan_cache_mode = force_custom_plan   -- plan each call with its real filter values
as $$
begin
  return (
    with filtered as (
      select l.region_id,
             count(*)                   as incidents,
             coalesce(sum(c.deaths), 0) as deaths
        from incidents i
        join locations l on l.location_id = i.location_id
        left join (select incident_id, sum(killed) as deaths
                     from casualties
                    group by incident_id) c on c.incident_id = i.incident_id
       where i.archived_at is null
         and (p_date_from  is null or i.event_date >= p_date_from)
         and (p_date_to    is null or i.event_date <= p_date_to)
         and (p_event_type is null or i.event_type  = p_event_type)
         and (p_country_id is null or l.region_id in (select region_id from regions where country_id = p_country_id))
         and (p_weapon_id  is null or exists (select 1 from incident_weapons iw
                                               where iw.incident_id = i.incident_id
                                                 and iw.weapon_id   = p_weapon_id))
       group by l.region_id
    )
    select case when p_country_id is null then
      (select json_build_object(
         'type', 'FeatureCollection',
         'level', 'country',
         'features', coalesce(json_agg(json_build_object(
            'type', 'Feature',
            'geometry', s.geojson::json,
            'properties', json_build_object(
              'country_id', c.country_id,
              'name',       c.name,
              'iso_a3',     c.iso_a3,
              'incidents',  coalesce(t.incidents, 0),
              'deaths',     coalesce(t.deaths, 0))
          ) order by c.name), '[]'::json))
         from countries c
         join country_shapes s on s.country_id = c.country_id
         left join (select r.country_id, sum(f.incidents) as incidents, sum(f.deaths) as deaths
                      from filtered f
                      join regions r on r.region_id = f.region_id
                     group by r.country_id) t on t.country_id = c.country_id)
    else
      (select json_build_object(
         'type', 'FeatureCollection',
         'level', 'region',
         'features', coalesce(json_agg(json_build_object(
            'type', 'Feature',
            'geometry', s.geojson::json,
            'properties', json_build_object(
              'region_id',  r.region_id,
              'name',       r.name,
              'country_id', c.country_id,
              'country',    c.name,
              'iso_code',   r.iso_code,
              'incidents',  coalesce(f.incidents, 0),
              'deaths',     coalesce(f.deaths, 0))
          ) order by r.name), '[]'::json))
         from regions r
         join countries c on c.country_id = r.country_id
         join region_shapes s on s.region_id = r.region_id
         left join filtered f on f.region_id = r.region_id
        where r.country_id = p_country_id)
    end
  );
end;
$$;

create or replace function public.get_monthly_counts(
  p_event_type text   default null,
  p_region_id  bigint default null,
  p_weapon_id  bigint default null,
  p_country_id bigint default null
)
returns json
language plpgsql
stable
set search_path = public, extensions
set plan_cache_mode = force_custom_plan   -- plan each call with its real filter values
as $$
begin
  return (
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
         and (p_country_id is null or l.region_id in (select region_id from regions where country_id = p_country_id))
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
     where b.lo is not null
  );
end;
$$;

-- ---------------------------------------------------------------------
-- admin_overview: same as in 011_world.sql, but counts the embedded headlines
-- as "all minus those without a vector". Counting "embedding is not null"
-- read the whole headlines table (77 MB, the vectors are stored in it); on a
-- cold cache that passed the 8 s limit for signed-in users. Headlines without
-- a vector are found with the small partial index headlines_unembedded_idx.
-- ---------------------------------------------------------------------
create or replace function public.admin_overview()
returns json
language plpgsql
stable
security definer
set search_path = public, extensions
as $$
begin
  perform public.require_admin();
  return json_build_object(
    'user', json_build_object('id', auth.uid(), 'email', auth.jwt() ->> 'email'),
    'jobs', coalesce((
      select json_agg(json_build_object(
               'job_id', j.job_id, 'source', j.source, 'file_name', j.file_name,
               'started_at', j.started_at, 'finished_at', j.finished_at,
               'rows_read', j.rows_read, 'rows_loaded', j.rows_loaded,
               'rows_rejected', j.rows_rejected, 'status', j.status, 'notes', j.notes)
             order by j.started_at desc, j.job_id desc)
        from (select * from etl_jobs order by started_at desc, job_id desc limit 30) j), '[]'::json),
    'counts', json_build_object(
      'incidents',          (select count(*) from incidents where archived_at is null),
      'incidents_archived', (select count(*) from incidents where archived_at is not null),
      'articles',           (select count(*) from articles where archived_at is null),
      'articles_archived',  (select count(*) from articles where archived_at is not null),
      'article_links',      (select count(*) from article_incidents),
      'casualties',         (select count(*) from casualties),
      'locations',          (select count(*) from locations),
      'regions',            (select count(*) from regions),
      'countries',          (select count(*) from countries),
      'conflicts',          (select count(*) from conflicts),
      'weapons',            (select count(*) from weapons)),
    'embeddings', json_build_object(
      'model',      'all-MiniLM-L6-v2',
      'dimensions', (select atttypmod from pg_attribute
                      where attrelid = 'public.headlines'::regclass and attname = 'embedding'),
      'total',      (select count(*) from headlines),
      'embedded',   (select count(*) from headlines)
                    - (select count(*) from headlines where embedding is null),   -- headlines_unembedded_idx
      'last_run',   (select max(finished_at) from etl_jobs
                      where source like 'Embeddings%' and status = 'done'),
      'queued',     (select json_build_object('job_id', job_id, 'requested_at', started_at, 'notes', notes)
                       from etl_jobs where source like 'Embeddings%' and status = 'queued'
                      order by job_id desc limit 1)),
    'log', coalesce((
      select json_agg(json_build_object(
               'at', l.at, 'email', l.email, 'action', l.action, 'table_name', l.table_name,
               'requested', l.requested, 'changed', l.changed, 'details', l.details)
             order by l.at desc, l.log_id desc)
        from (select * from admin_log order by at desc, log_id desc limit 20) l), '[]'::json)
  );
end;
$$;

-- ---------------------------------------------------------------------
-- get_report_sources(): same result as before (010_articles_bcnf.sql):
--   { sources: [{source_name, articles}] (sources with 20+ shown articles),
--     total_articles, embedded_articles }
-- An article is shown when it is not archived and describes at least one
-- incident that is not archived.
-- ---------------------------------------------------------------------
create or replace function public.get_report_sources()
returns json
language sql
stable
security definer   -- must see the archived incidents (hidden from anon by RLS) to subtract
                   -- their articles; it applies every archive filter itself and returns counts only
set search_path = public, extensions
as $$
  with per_source as (       -- every non-archived article, by source (articles_source_idx)
    select source_name, count(*) as n
      from articles
     where archived_at is null
     group by source_name
  ),
  hidden as (                -- non-archived articles whose incidents are ALL archived
    select a.article_id, a.source_name, a.title
      from articles a
     where a.article_id in (select ai.article_id
                              from incidents i
                              join article_incidents ai on ai.incident_id = i.incident_id
                             where i.archived_at is not null)        -- incidents_archived_idx
       and a.archived_at is null
       and not exists (select 1 from article_incidents x
                         join incidents j on j.incident_id = x.incident_id
                        where x.article_id = a.article_id and j.archived_at is null)
  ),
  shown as (
    select p.source_name, p.n - coalesce((select count(*) from hidden h where h.source_name = p.source_name), 0) as n
      from per_source p
  ),
  unembedded as (            -- shown articles whose headline has no vector (headlines_unembedded_idx)
    select count(*) as n
      from headlines h
      join articles a on a.title = h.title
     where h.embedding is null
       and a.archived_at is null
       and a.article_id not in (select article_id from hidden)
  )
  select json_build_object(
    'sources', coalesce((
      select json_agg(json_build_object('source_name', s.source_name, 'articles', s.n)
                      order by s.n desc, s.source_name)
        from shown s
       where s.n >= 20), '[]'::json),
    'total_articles',    (select coalesce(sum(n), 0) from shown),
    'embedded_articles', (select coalesce(sum(n), 0) from shown) - (select n from unembedded)
  );
$$;

-- ---------------------------------------------------------------------
-- semantic_results(ids, distances): the result cards (article, similarity,
-- the visible incidents it describes) for ranked articles, in the given order.
-- ---------------------------------------------------------------------
create or replace function public.semantic_results(p_ids bigint[], p_distances double precision[])
returns json
language sql
stable
set search_path = public, extensions
as $$
  select json_build_object(
    'results', coalesce(json_agg(json_build_object(
        'article_id',     a.article_id,
        'source_name',    a.source_name,
        'published_date', a.published_date,
        'title',          a.title,
        'similarity',     round((1 - t.distance)::numeric, 4),
        'incident_count', n.n,
        'incidents',      coalesce(x.incidents, '[]'::json))
      order by t.ord), '[]'::json)
  )
  from unnest(p_ids, p_distances) with ordinality as t(article_id, distance, ord)
  join articles a on a.article_id = t.article_id
  cross join lateral (       -- every visible incident the article describes
    select count(*) as n
      from article_incidents ai
      join incidents i on i.incident_id = ai.incident_id
     where ai.article_id = a.article_id and i.archived_at is null
  ) n
  cross join lateral (       -- the first 10 of them
    select json_agg(json_build_object(
             'incident_id',   v.incident_id,
             'event_type',    v.event_type,
             'event_date',    v.event_date,
             'location_name', v.location_name,
             'region',        v.region,
             'country',       v.country)
             order by v.event_date, v.incident_id) as incidents
      from (select i.incident_id, i.event_type, i.event_date, l.name as location_name,
                   r.name as region, c.name as country
              from article_incidents ai
              join incidents i on i.incident_id = ai.incident_id
              join locations l on l.location_id = i.location_id
              join regions   r on r.region_id   = l.region_id
              join countries c on c.country_id  = r.country_id
             where ai.article_id = a.article_id and i.archived_at is null
             order by i.event_date, i.incident_id
             limit 10) v
  ) x;
$$;

-- ---------------------------------------------------------------------
-- semantic_search: same arguments and result as in 011_world.sql.
-- ---------------------------------------------------------------------
create or replace function public.semantic_search(
  p_query      vector(384),
  p_top_k      integer default 20,
  p_source     text    default null,
  p_date_from  date    default null,
  p_date_to    date    default null,
  p_event_type text    default null,
  p_country_id bigint  default null
)
returns json
language plpgsql
stable
set search_path = public, extensions
set hnsw.ef_search = 400            -- chosen by measurement (008_tuning.sql, docs/PERFORMANCE.md)
set hnsw.iterative_scan = relaxed_order
set plan_cache_mode = force_custom_plan   -- plan each call with its real filter values (010)
as $$
declare
  v_query     halfvec(384) := p_query::halfvec(384);
  v_k         integer := least(greatest(coalesce(p_top_k, 20), 1), 100);
  v_limit     constant integer := 3000;   -- at most this many candidates: rank them exactly
  v_n         integer;
  v_ids       bigint[];
  v_distances double precision[];
begin
  if v_query is null then
    return json_build_object('results', '[]'::json);
  end if;

  -- How many articles can match the narrowing filters? (stops counting at v_limit + 1)
  if p_event_type is not null or p_country_id is not null or p_source is not null then
    select count(*) into v_n
      from (select 1
              from articles a
             where a.archived_at is null
               and (p_source    is null or a.source_name    = p_source)
               and (p_date_from is null or a.published_date >= p_date_from)
               and (p_date_to   is null or a.published_date <= p_date_to)
               and a.article_id in (select ai.article_id
                                      from incidents i
                                      join article_incidents ai on ai.incident_id = i.incident_id
                                      join locations l on l.location_id = i.location_id
                                      join regions   r on r.region_id   = l.region_id
                                     where i.archived_at is null
                                       and (p_event_type is null or i.event_type   = p_event_type)
                                       and (p_country_id is null or r.country_id   = p_country_id))
             limit v_limit + 1) c;
  end if;

  if v_n is not null and v_n <= v_limit then
    -- Exact ranking of the few candidates ("+ 0" keeps the planner off the index).
    select array_agg(h.article_id order by h.distance, h.article_id),
           array_agg(h.distance   order by h.distance, h.article_id)
      into v_ids, v_distances
      from (select a.article_id, (e.embedding <=> v_query) + 0 as distance
              from articles a
              join headlines e on e.title = a.title
             where e.embedding is not null
               and a.archived_at is null
               and (p_source    is null or a.source_name    = p_source)
               and (p_date_from is null or a.published_date >= p_date_from)
               and (p_date_to   is null or a.published_date <= p_date_to)
               and a.article_id in (select ai.article_id
                                      from incidents i
                                      join article_incidents ai on ai.incident_id = i.incident_id
                                      join locations l on l.location_id = i.location_id
                                      join regions   r on r.region_id   = l.region_id
                                     where i.archived_at is null
                                       and (p_event_type is null or i.event_type   = p_event_type)
                                       and (p_country_id is null or r.country_id   = p_country_id))
             order by 2, 1
             limit v_k) h;
  else
    -- HNSW index in distance order; the iterative scan keeps reading until
    -- v_k articles pass the filters.
    select array_agg(h.article_id order by h.distance, h.article_id),
           array_agg(h.distance   order by h.distance, h.article_id)
      into v_ids, v_distances
      from (select a.article_id, e.embedding <=> v_query as distance
              from headlines e
              join articles a on a.title = e.title
             where e.embedding is not null
               and a.archived_at is null
               and (p_source    is null or a.source_name    = p_source)
               and (p_date_from is null or a.published_date >= p_date_from)
               and (p_date_to   is null or a.published_date <= p_date_to)
               and exists (select 1 from article_incidents ai
                             join incidents i on i.incident_id = ai.incident_id
                             join locations l on l.location_id = i.location_id
                             join regions   r on r.region_id   = l.region_id
                            where ai.article_id = a.article_id
                              and i.archived_at is null
                              and (p_event_type is null or i.event_type = p_event_type)
                              and (p_country_id is null or r.country_id = p_country_id))
             order by e.embedding <=> v_query
             limit v_k) h;
  end if;

  return public.semantic_results(coalesce(v_ids, '{}'), coalesce(v_distances, '{}'));
end;
$$;

grant execute on function public.get_map_incidents(date, date, text, bigint, bigint, bigint) to anon, authenticated;
grant execute on function public.get_report_sources() to anon, authenticated;
grant execute on function public.semantic_results(bigint[], double precision[]) to anon, authenticated;
grant execute on function public.semantic_search(vector, integer, text, date, date, text, bigint) to anon, authenticated;

-- See 5. above.
alter function public.export_geojson(date, date, text, bigint, bigint, double precision, double precision,
                                     double precision, boolean, boolean, boolean, boolean, bigint, integer, bigint)
  set plan_cache_mode = force_custom_plan;
alter function public.radius_search(double precision, double precision, double precision, date, date, text, bigint, integer)
  set plan_cache_mode = force_custom_plan;
alter function public.admin_find_records(text, date, text, text, integer, integer, boolean, bigint)
  set plan_cache_mode = force_custom_plan;

analyze public.incidents;
analyze public.casualties;
analyze public.headlines;

notify pgrst, 'reload schema';
