-- =====================================================================
-- Geospatial OSINT Conflict Tracker · 008_tuning.sql   (Phase 6)
-- Run after 001-007. Safe to re-run.
--
-- HNSW search width for semantic_search, chosen by measurement
-- (docs/PERFORMANCE.md, section 4). ef_search is how many candidates the
-- graph search keeps; more means better recall and a little more time.
-- Recall of the true top 20 (exact search as the reference), warm cache:
--   ef_search 100: real headlines 100%, conflict sentences 87.5%, off-topic 0%,   1.9 ms
--   ef_search 400: real headlines 100%, conflict sentences 98.8%, off-topic 90%,  5.0 ms
-- 400 costs about 3 ms more and fixes most misses, so semantic_search uses it.
-- =====================================================================

set search_path = public, extensions;

-- Using the vector type loads pgvector in this session, so Postgres knows the
-- hnsw.* settings (without it, setting one is refused as an unknown parameter).
select '[1]'::vector;

alter function public.semantic_search(vector, integer, text, date, date, text)
  set hnsw.ef_search = 400;
