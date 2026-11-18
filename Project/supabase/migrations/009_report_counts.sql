-- =====================================================================
-- Geospatial OSINT Conflict Tracker · 009_report_counts.sql   (Phase 6)
-- Run after 001-008. Safe to re-run.
--
-- get_report_sources() (the W3 header "Searching N of M reports" and the
-- source filter) now leaves out the reports of ARCHIVED incidents, like
-- semantic_search already does. Before, archiving an incident in the admin
-- console (W7) hid its reports from the results but not from these counts.
--
-- To stay fast (the public API stops a query after 3 s), the counts are
-- still taken over all reports with the existing indexes, and the reports of
-- archived incidents are subtracted. A partial index finds the archived
-- incidents directly; normally there are none, so that part costs ~nothing.
-- =====================================================================

set search_path = public, extensions;

create index if not exists incidents_archived_idx
  on incidents (incident_id) where archived_at is not null;

create or replace function public.get_report_sources()
returns json
language sql
stable
set search_path = public, extensions
as $$
  with per_source as (           -- every visible report, by source
    select source_name, count(*) as n
      from osint_reports
     where archived_at is null
     group by source_name
  ),
  hidden as (                    -- visible reports whose incident is archived
    select o.source_name,
           count(*)                                  as n,
           count(*) filter (where o.embedding is null) as missing
      from incidents i
      join osint_reports o on o.incident_id = i.incident_id
     where i.archived_at is not null
       and o.archived_at is null
     group by o.source_name
  ),
  shown as (
    select p.source_name, p.n - coalesce(h.n, 0) as n
      from per_source p
      left join hidden h on h.source_name = p.source_name
  ),
  totals as (
    select coalesce(sum(n), 0)::bigint as total from shown
  )
  select json_build_object(
    'sources', coalesce((
      select json_agg(json_build_object('source_name', s.source_name, 'reports', s.n)
                      order by s.n desc, s.source_name)
        from shown s
       where s.n >= 20), '[]'::json),
    'total_reports',    t.total,
    'embedded_reports', t.total - ((select count(*) from osint_reports
                                     where embedding is null and archived_at is null)
                                   - coalesce((select sum(missing) from hidden), 0))
  )
  from totals t;
$$;

grant execute on function public.get_report_sources() to anon, authenticated;

notify pgrst, 'reload schema';
