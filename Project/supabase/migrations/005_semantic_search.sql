-- =====================================================================
-- Geospatial OSINT Conflict Tracker · 005_semantic_search.sql   (Phase 3)
-- W3 semantic search (FR8, FR9, UC08) with pgvector.
-- Run after 001-004. Safe to re-run.
--
-- How it works:
--   * etl/embed_reports.py turns every report headline into a 384-number
--     vector with all-MiniLM-L6-v2 and stores it in osint_reports.embedding.
--   * The browser turns the search text into a vector with the SAME model
--     files (app/public/models/...), then calls semantic_search().
--   * semantic_search() orders reports by cosine distance (<=>) using the
--     HNSW index below and returns similarity = 1 - distance.
-- =====================================================================

set search_path = public, extensions;

-- HNSW index for cosine distance (PLAN.md Phase 3). On an empty column this
-- is instant; embed_reports.py rebuilds it after loading the vectors.
create index if not exists osint_reports_embedding_hnsw
  on osint_reports using hnsw (embedding vector_cosine_ops);

-- Finds every report with the same headline (grouping results by article).
create index if not exists osint_reports_title_idx on osint_reports (title);

-- Small indexes so get_report_sources() never reads the wide table (each
-- row carries a 1.5 kB vector): per-source counts come from an index-only
-- scan, and the "not embedded yet" count from a partial index that is empty
-- once every report has a vector.
create index if not exists osint_reports_source_idx
  on osint_reports (source_name) where archived_at is null;
create index if not exists osint_reports_no_embedding_idx
  on osint_reports (report_id) where embedding is null and archived_at is null;

drop function if exists public.semantic_search(vector, integer, text, date, date, text);
drop function if exists public.get_report_sources();

-- ---------------------------------------------------------------------
-- get_report_sources() — values for the W3 "Source" filter: outlets with
-- at least 20 visible reports, most reports first, plus how many reports
-- have an embedding (shown on the search screen).
-- ---------------------------------------------------------------------
create or replace function public.get_report_sources()
returns json
language sql
stable
set search_path = public, extensions
as $$
  with per_source as (
    select source_name, count(*) as n
      from osint_reports
     where archived_at is null
     group by source_name
  ),
  totals as (
    select coalesce(sum(n), 0)::bigint as total from per_source
  )
  select json_build_object(
    'sources', coalesce((
      select json_agg(json_build_object('source_name', s.source_name, 'reports', s.n)
                      order by s.n desc, s.source_name)
        from per_source s
       where s.n >= 20), '[]'::json),
    'total_reports',    t.total,
    'embedded_reports', t.total - (select count(*) from osint_reports
                                    where embedding is null and archived_at is null)
  )
  from totals t;
$$;

-- ---------------------------------------------------------------------
-- semantic_search(query_vector, top_k, source, date_from, date_to, event_type)
-- The report headlines whose meaning is closest to the query.
-- NULL filters mean "no filter"; top_k is kept between 1 and 100.
-- Dates filter on the report's publication date.
--
-- UCDP often cites one article for several events, so the same headline is
-- stored once per event. Results are grouped by article (title + source +
-- date): each result is one article with the incidents it describes.
-- Returns { results: [ {report_id, source_name, published_date, title,
--   similarity, incident_count, incidents: [ {incident_id, event_type,
--   event_date, location_name, region}, ... ] }, ... ] }, most similar first.
--
-- hnsw.iterative_scan lets the HNSW index keep searching when the filters
-- remove candidates, so a filtered search still fills top_k (pgvector 0.8).
-- relaxed_order may return rows slightly out of order, so the results are
-- sorted again by distance.
-- ---------------------------------------------------------------------
create or replace function public.semantic_search(
  p_query      vector(384),
  p_top_k      integer default 20,
  p_source     text    default null,
  p_date_from  date    default null,
  p_date_to    date    default null,
  p_event_type text    default null
)
returns json
language sql
stable
set search_path = public, extensions
set hnsw.ef_search = 100   -- raised to 400 by 008_tuning.sql after measuring recall (docs/PERFORMANCE.md)
set hnsw.iterative_scan = relaxed_order
as $$
  with hits as materialized (
    select o.report_id, o.incident_id, o.source_name, o.published_date, o.title,
           o.embedding <=> p_query as distance
      from osint_reports o
     where p_query is not null
       and o.embedding is not null
       and o.archived_at is null
       and (p_source    is null or o.source_name    = p_source)
       and (p_date_from is null or o.published_date >= p_date_from)
       and (p_date_to   is null or o.published_date <= p_date_to)
       and (p_event_type is null or exists (select 1 from incidents ie
                                             where ie.incident_id = o.incident_id
                                               and ie.event_type  = p_event_type))
       and exists (select 1 from incidents iv
                    where iv.incident_id = o.incident_id
                      and iv.archived_at is null)
     order by o.embedding <=> p_query
     -- 5 report rows per wanted article leaves room for repeated headlines.
     limit 5 * least(greatest(coalesce(p_top_k, 20), 1), 100)
  ),
  articles as (              -- one row per article, best match first
    select h.title, h.source_name, h.published_date,
           min(h.distance)  as distance,
           min(h.report_id) as report_id
      from hits h
     group by h.title, h.source_name, h.published_date
     order by min(h.distance), min(h.report_id)
     limit least(greatest(coalesce(p_top_k, 20), 1), 100)
  )
  select json_build_object(
    'results', coalesce(json_agg(json_build_object(
        'report_id',      a.report_id,
        'source_name',    a.source_name,
        'published_date', a.published_date,
        'title',          a.title,
        'similarity',     round((1 - a.distance)::numeric, 4),
        'incident_count', c.n,
        'incidents',      coalesce(x.incidents, '[]'::json))
      order by a.distance, a.report_id), '[]'::json)
  )
  from articles a
  -- Every visible incident this article describes (exact count, first 10 listed).
  cross join lateral (
    select count(*) as n
      from osint_reports o
      join incidents i on i.incident_id = o.incident_id
     where o.title = a.title
       and o.source_name = a.source_name
       and o.published_date is not distinct from a.published_date
       and o.archived_at is null
       and i.archived_at is null
  ) c
  cross join lateral (
    select json_agg(json_build_object(
             'incident_id',   t.incident_id,
             'event_type',    t.event_type,
             'event_date',    t.event_date,
             'location_name', t.location_name,
             'region',        t.region)
             order by t.event_date, t.incident_id) as incidents
      from (select i.incident_id, i.event_type, i.event_date, l.name as location_name, r.name as region
              from osint_reports o
              join incidents i on i.incident_id = o.incident_id
              join locations l on l.location_id = i.location_id
              join regions   r on r.region_id   = l.region_id
             where o.title = a.title
               and o.source_name = a.source_name
               and o.published_date is not distinct from a.published_date
               and o.archived_at is null
               and i.archived_at is null
             order by i.event_date, i.incident_id
             limit 10) t
  ) x;
$$;

grant execute on function public.get_report_sources() to anon, authenticated;
grant execute on function public.semantic_search(vector, integer, text, date, date, text) to anon, authenticated;

notify pgrst, 'reload schema';
