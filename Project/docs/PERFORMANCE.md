# Query performance (objective 3)

> **Two measurements.** Sections 2–5 were measured on the Ukraine-only data (17 Nov 2026).
> Section 7 is the current state: the worldwide data of Phase 7 (3 Dec 2026), the problems it
> exposed, and how migration `012_world_perf.sql` fixed them. Section 6 lists the current indexes.

Measured on 17 Nov 2026 against the live Supabase database:
- PostgreSQL 17, PostGIS 3.3.7, pgvector 0.8.2, on Supabase's smallest shared instance (`shared_buffers` 224 MB).
- 29,102 incidents, 2,318 locations, 27 oblast polygons, 36,743 report headlines with 384-number embeddings.

**The objective was a radius query under 100 ms. It is met:**
- A typical radius search (20–50 km) takes 1.6–13 ms inside the database.
- On a synthetic table of 1,000,000 points, the indexed radius query still takes under 50 ms up to 50 km.
- Over the internet, the whole request takes about 300 ms. The network accounts for nearly all of that.

## 1. How it was measured

- **Database time** is the `Execution Time` from `EXPLAIN (ANALYZE, BUFFERS)`.
  - Each query ran 8 times. The first run was discarded (cold cache), and the median of the other 7 is reported, with the minimum and maximum.
  - The app's functions ran as the `anon` role, as the browser does, so Row Level Security applies.
- **"Index OFF"** reruns the same query with `enable_indexscan`, `enable_bitmapscan` and `enable_indexonlyscan` turned off for that transaction. That shows the cost without the index on the same data.
- **Round-trip time** is measured from a client over the internet through the Supabase REST API, which is what the browser does. It is the median of 7 calls.
- **Nothing was changed.** Every test ran inside a transaction that was rolled back, including the 1M-point table.
- The scripts are listed in section 8. The numbers vary from run to run on a shared instance; the tables give the spread.

## 2. The app's database functions (time inside the database)

| Function call (screen) | Median | Min – max | Notes |
|---|---:|---:|---|
| `radius_search` Kharkiv 20 km, 2025 (W2) | **1.6 ms** | 1.0 – 1.7 | 18 incidents |
| `radius_search` Donetsk 50 km, drone strikes, all dates (W2) | **13 ms** | 7.1 – 15 | 66 incidents |
| `radius_search` Donetsk 100 km, everything (W2) | **102 ms** | 101 – 113 | 14,942 matches: counts all of them, sorts by distance and returns the nearest 2,000 as JSON |
| `semantic_search` top 20 (W3) | **8.1 ms** | 7.9 – 8.5 | HNSW, `ef_search` 400 (section 4) |
| `semantic_search` top 20, source = Ukrinform (W3) | **8.4 ms** | 8.2 – 9.3 | filtered, iterative index scan |
| `get_incident_detail` (W4) | **1.2 ms** | 1.1 – 1.5 | primary-key lookups in 6 tables |
| `get_incidents` 2025, all types (W1 default) | **65 ms** | 63 – 73 | 5,586 incidents built into one JSON array |
| `get_incidents` Kharkiv Oblast + drone strikes (W1) | **5.0 ms** | 4.9 – 5.2 | |
| `get_incidents` all dates (W1) | **260 ms** | 249 – 292 | 29,102 incidents, 5.3 MB of JSON |
| `get_region_stats` 2025 (W1 choropleth) | **77 ms** | 75 – 81 | 27 polygons simplified and converted to GeoJSON |
| `get_monthly_counts` (W1 time slider) | **37 ms** | 36 – 38 | 47 months |
| `export_geojson`, one 2,000-feature page (W5) | **96 ms** | 96 – 101 | well under the 3 s limit for public queries |

**What stands out:**
- The searches themselves are fast. Radius search takes 1.6–13 ms and semantic search about 8 ms.
- The slower calls spend their time **building large JSON answers**, not finding rows. The map's 5,586 incidents take 65 ms and all 29,102 take 260 ms.
- The 100 km radius is the one case slightly over 100 ms. It matches 14,942 incidents, half the dataset: the index can only rule out the other half, and most of the time goes into sorting and converting the 2,000 rows it returns.

## 3. The spatial (GiST) index

### 3.1 On the real data

| Query | GiST index | Index OFF | Faster by | Plan with the index |
|---|---:|---:|---:|---|
| `ST_DWithin` 20 km of Kharkiv | **0.17 ms** | 4.2 ms | 25× | Index Scan on `locations_geom_gix` |
| `ST_DWithin` 100 km of Donetsk | **1.5 ms** | 3.5 ms | 2.4× | Index Scan on `locations_geom_gix` |
| 5 nearest locations to Kyiv (`<->` KNN) | **0.16 ms** | 2.0 ms | 12× | Index Scan, ordered by distance |
| Which oblast contains a point (`ST_Covers`) | **1.1 ms** | 14 ms | 12× | Index Scan on `regions_boundary_gix` |

The real table has only 2,318 locations, so even a full scan is fast and the gains are modest. They grow with the radius's selectivity: a small circle skips almost everything, while a 100 km circle covers a large share of the points. The scale test below shows what the index is really for.

### 3.2 Scale test: 1,000,000 points

A temporary, rolled-back table was used:
- 1,000,000 random points spread over Ukraine's bounding box, stored as `geography(Point)` like `locations.geom`.
- The table is 66 MB and its GiST index 70 MB. The index took 13.6 s to build.
- Every query is centred on Kharkiv.

| Radius | Points found | GiST index | Index OFF | Faster by | Plan with the index |
|---:|---:|---:|---:|---:|---|
| 5 km | 55 | **0.44 ms** | 1,273 ms | 2,900× | Index Scan |
| 20 km | 1,107 | **43 ms** | 1,276 ms | 30× | parallel Bitmap Index Scan + Bitmap Heap Scan |
| 50 km | 6,806 | **44 ms** | 1,106 ms | 25× | parallel Bitmap Index Scan + Bitmap Heap Scan |
| 100 km | 27,242 | **102 ms** | 999 ms | 10× | parallel Bitmap Index Scan + Bitmap Heap Scan |

**What this shows:**
- **Without the index** every query reads all 1M rows, about 1–1.3 s whatever the radius.
- **With the index** the time follows the number of points found, not the table size. Up to 50 km stays under 50 ms, and 100 km (27k points found) is at about 100 ms.
- **The jump from 5 km to 20 km** is mostly the planner switching to a parallel bitmap scan, whose worker start-up costs some tens of milliseconds on this instance.
- **The random points have no ordering on disk**, so this is close to a worst case for the heap reads. Real data loaded region by region is usually better clustered.

### 3.3 Why `geom` is stored as geography (PLAN.md fix 9)

The project documents proposed `ST_DWithin(geom::geography, point, metres)` on a geometry column. Casting the column hides it from its index. The same 20 km query was tested both ways on the same 2,318 points:

| Column type and query | Plan | Time |
|---|---|---:|
| `geometry` column, `ST_DWithin(geom::geography, …)` | Seq Scan (index not usable) | 14.9 ms |
| `geography` column, `ST_DWithin(geom, …)`, as built | Index Scan on `locations_geom_gix` | 2.8 ms |

This test was one cold run each. On 1M rows the cast version would take the "Index OFF" times from section 3.2.

## 4. The vector (HNSW) index

### 4.1 Speed

| Query (20 nearest headlines) | Median | Plan |
|---|---:|---|
| HNSW index, `ef_search` 100 | **1.8 ms** | Index Scan on `osint_reports_embedding_hnsw` |
| HNSW index, `ef_search` 400 (used by the app) | **5.0 ms** | Index Scan |
| Exact search (index OFF) | **29–31 ms** | Seq Scan + Sort over 36,743 vectors |

**Notes on these figures:**
- At this size exact search is also under 100 ms. The index gives a 6–16× speed-up now and matters more as the number of reports grows, because the exact search grows linearly.
- One exact run took 653 ms, because the 86 MB table had to be read back into memory after other work. The HNSW index (44 MB) avoids reading the table.

### 4.2 Accuracy, and the tuning it led to

HNSW is approximate: it may miss some of the true nearest neighbours. Recall was measured as the share of the exact top 20 that the index also returns. Ties are counted by distance, because many reports share a headline. Three groups of queries were used:
- 30 real headlines;
- 4 conflict-related test sentences ("attack on power stations and energy infrastructure", "drone hits apartment building at night", "civilians killed at a railway station", "Ukrainian forces recapture a village");
- 2 off-topic sentences ("A man is eating food.", "A man is eating a piece of bread.").

| `ef_search` | Real headlines | Conflict sentences | Off-topic sentences | Median time (warm) |
|---:|---:|---:|---:|---:|
| 40 (pgvector default) | 96.5% | 78.8% | 0% | 1.2 ms |
| 100 (Phase 3 setting) | 100% | 87.5% | 0% | 1.9 ms |
| 200 | 100% | 97.5% | 50% | 3.0 ms |
| **400 (now used)** | **100%** | **98.8%** | **90%** | **5.0 ms** |
| 1000 | 100% | 100% | 97.5% | 8.9 ms |

**What the measurement showed:**
- With the Phase 3 setting, off-topic queries returned **none** of their true nearest headlines.
- When a query is far from every headline, the graph search stops in the wrong area. More candidates (`ef_search`) fix it.

**The decision:** `semantic_search` now uses `ef_search = 400` (migration `008_tuning.sql`). That costs about 3 ms more and lifts recall on realistic queries to 98.8–100%. In the app's own check (the "power stations" query), `semantic_search` now finds 20 of the true top 20, up from 18.

## 5. Where the time goes for the user

Round trip from a client over the internet to the Supabase REST API (median of 7):

| Call | Round trip | Database share | Response size |
|---|---:|---:|---:|
| `radius_search` Kharkiv 20 km | 305 ms | 1.6 ms | 4 KB |
| `semantic_search` top 20 | 309 ms | 8 ms | 9 KB |
| `get_incident_detail` | 306 ms | 1.2 ms | 1 KB |
| `get_filter_options` | 307 ms | about 180 ms (W8 average) | 3 KB |
| `get_incidents` 2025 | 1,061 ms | 65 ms | 992 KB |

**What this shows:**
- About 300 ms of every request is network and API overhead: TLS, the API gateway, and the distance to the Supabase region. The database work is a small part of it.
- The map's first load is the largest response, close to 1 MB. Most of its second is transfer time.
- To make the app feel faster, the next steps are a region closer to the users and smaller map responses (for example, sending only the points at low zoom). More indexes would not help.
- Semantic search also spends about 15 ms in the browser turning the text into a vector, which is not counted above.

## 6. Indexes in the database and what uses them

Current (after `012_world_perf.sql`):

| Index | Type | Used by |
|---|---|---|
| `locations_geom_gix` | GiST on `geography(Point)` | radius search (`ST_DWithin`), nearest-neighbour (`<->`), radius export |
| `regions_boundary_gix` | GiST on the region polygons | point-in-polygon (`ST_Covers`), the spatial join of the ETL |
| `headlines_embedding_hnsw` | HNSW (`halfvec_cosine_ops`) | semantic search (`<=>`) |
| `incidents_live_cover` | partial B-tree with `INCLUDE`, non-archived incidents | the map, choropleth, time slider and filter lists read it alone (index-only scans, section 7.3) |
| `incidents_event_date_idx`, `incidents_event_type_idx`, `incidents_location_idx`, `incidents_conflict_idx` | B-tree | date, type and join filters |
| `regions_country_idx`, `locations_region_idx` | B-tree | the country and region filters |
| `casualties_incident_killed_idx` | B-tree with `INCLUDE (killed)` | death counts (choropleth), the detail view and export |
| `article_incidents_pkey`, `article_incidents_incident_idx`, `incident_weapons_pkey` | B-tree | the detail view, export and semantic results |
| `articles_title_idx`, `headlines_pkey` | B-tree | joining articles to their headline vector |
| `articles_source_idx` | partial B-tree | report source list |
| `incidents_archived_idx`, `articles_archived_idx`, `headlines_unembedded_idx` | partial B-tree (normally empty) | the exceptions: archived rows, headlines without a vector |
| `region_shapes_pk`, `country_shapes_pk` | B-tree on the materialized views | the simplified shapes of the choropleth |

The admin console's **Query metrics** page (W8) shows the live call counts and mean times of these functions, read from `pg_stat_statements`, and the scans and cache hit rate of the GiST and HNSW indexes.

## 7. Worldwide data (Phase 7, 3 Dec 2026)

Data: 87,100 incidents in 85 countries, 18,047 locations, 1,657 region polygons, 86,211 articles,
80,486 headline vectors (`halfvec(384)`). Database size 360 MB of the free tier's 500 MB.

### 7.1 What went wrong at 3× the data

The public API stops a query after **3 seconds** (`anon` role; 8 s when signed in). With the
worldwide data, first calls after other work timed out (HTTP 500, code 57014), although the same
calls took 100–500 ms once cached:

| Problem | Cause | Measured before |
|---|---|---|
| Map, choropleth and time slider read ~111,000 pages per call | A `language sql` function is planned **without its argument values**, so `(p_x is null or ...)` cannot be simplified, and the planner chose per-row index lookups | 111,314 pages for the time slider, against 3,675 for the same query planned with the values |
| `export_geojson` slowed down after 5 calls | plpgsql plans with the real values for 5 calls, then may switch to one generic plan | 2.2–2.7 s per page (477,000 pages) instead of 0.35–0.7 s |
| Filtered semantic search: 1.1 s per country filter | `region_id in (select ...)` inside an `OR` cannot become a join, so every article link was scanned | 1.1 s instead of 0.06 s (Sudan) |
| Semantic search with a narrow filter: up to 5.2 s cold | the HNSW scan walks thousands of neighbours before 20 pass a rare filter | 28 ms warm, 5.2 s cold (type "Explosive attack") |
| `get_report_sources`: 0.8 s warm, 6.8 s cold | it read the whole `headlines` table (77 MB, vectors inline) to count embedded ones | |
| `admin_overview` passed 8 s cold | same count of embedded headlines | 586 ms warm for that count alone |
| Every cold full read of `incidents` | 24 MB, mostly descriptions the map never shows; the free instance reads from disk slowly | `get_filter_options` 3.5–4.7 s on the first call |

### 7.2 The fixes (`012_world_perf.sql`)

1. **Custom plans.** `get_incidents`, `get_map_incidents`, `get_region_stats` and
   `get_monthly_counts` run the same query from plpgsql with `plan_cache_mode = force_custom_plan`;
   `export_geojson`, `radius_search` and `admin_find_records` got the same setting. Every output was
   compared before and after with `md5` (19 calls, several filter combinations): identical.
2. **Compact map payload.** `get_map_incidents` sends `[id, date, type, tier, location_id]` per
   incident and each location once: 5 MB instead of 16 MB for all dates.
3. **Semantic search, two paths.** If the type, country or source filters leave at most 3,000
   articles, they are ranked exactly (no index); otherwise HNSW as before. The country filter is a
   join to `regions`.
4. **Counts without the vectors.** Embedded headlines = all − those without a vector (a partial
   index, normally empty). `get_report_sources` counts per source with an index and only looks at
   the exceptions (archived incidents). It is `security definer`, because Row Level Security hides
   archived incidents from the API roles; it returns counts only.
5. **Covering indexes** (section 6): `incidents_live_cover` (5 MB) and
   `casualties_incident_killed_idx`. The ETL now runs `VACUUM (ANALYZE)` after a load, which
   index-only scans need.
6. **The app retries once on a timeout** (`app/src/lib/api.js`). A timed-out statement is rolled
   back, so a retry is safe, and the failed attempt has already read the data into memory.

### 7.3 Results (database time, role `anon`, warm, median of 5)

| Function call | Median | Min – max | Pages read |
|---|---:|---:|---:|
| `get_filter_options` | 97 ms | 94 – 102 | 4,100 |
| `get_map_incidents`, 2025, world (W1 default) | 95 ms | 92 – 109 | 452 |
| `get_map_incidents`, all dates, world | 409 ms | 341 – 480 | 935 |
| `get_map_incidents`, all dates, Sudan | 25 ms | 25 – 27 | 1,113 |
| `get_region_stats`, 2025, world (countries) | 91 ms | 89 – 118 | 1,487 |
| `get_region_stats`, 2025, Ukraine (regions) | 54 ms | 53 – 63 | 896 |
| `get_monthly_counts`, world | 67 ms | 66 – 70 | 718 |
| `radius_search`, Gaza City 10 km, 2024 | 24 ms | 23 – 25 | 2,189 |
| `radius_search`, Kharkiv 50 km, all dates | 14 ms | 14 – 14 | 1,876 |
| `semantic_search` top 20, no filter | 12 ms | 12 – 131 | 7,186 |
| `semantic_search` top 20, country = Sudan (exact path) | 46 ms | 44 – 49 | 41,364 |
| `semantic_search` top 20, type = Explosive attack (exact path) | 40 ms | 40 – 49 | 33,556 |
| `export_geojson`, one 2,000-feature page | 361 ms | 350 – 378 | 15,774 |
| `get_report_sources` | 20 ms | 20 – 20 | 197 |
| `get_incident_detail` | 2 ms | 2 – 4 | 118 |

Before the fixes the world map (all dates) read 165,455 pages, the 2025 choropleth 114,303 and
the time slider 111,314; now 935, 1,487 and 718. Fewer pages is what matters on a cold cache.

### 7.4 Semantic search accuracy with 80,486 `halfvec` vectors

Recall = share of the exact top 20 that the HNSW index returns (30 real headlines, 8 conflict
sentences, 2 off-topic sentences):

| `ef_search` | Real headlines | Conflict sentences | Off-topic |
|---:|---:|---:|---:|
| 40 | 99.5% | 73.8% | 35.0% |
| 100 | 99.5% | 88.8% | 90.0% |
| 200 | 100% | 95.6% | 95.0% |
| **400 (used)** | **100%** | **98.1%** | **97.5%** |
| 1000 | 100% | 98.8% | 97.5% |

`ef_search` 400 is still the right setting. With filters, the exact path returns the true top 20
(checked against a full scan for 8 filtered queries); a broad filter such as type = Battle stays on
the index and found 15 of the true top 20 in one test (the same with strict ordering). Storing the
vectors as 16-bit `halfvec` halves their size, and the recall shows no loss.

### 7.5 Over the internet

From the test machine (India, slow line: about 0.6 s round trip and 30 KB/s download), every
public call returned HTTP 200 after the fixes. The map's first load (2025, 21,354 incidents) is
294 KB compressed. On a normal connection that is well under a second; on the test line it took
about 6 s, nearly all of it transfer.

## 8. Reproducing the numbers

In the Supabase SQL Editor (each one is safe to run):

```sql
-- Radius search with and without the GiST index
explain (analyze, buffers)
select count(*) from locations
where ST_DWithin(geom, ST_MakePoint(36.2304, 49.9935)::geography, 20000);

begin;
set local enable_indexscan = off; set local enable_bitmapscan = off;
explain (analyze, buffers)
select count(*) from locations
where ST_DWithin(geom, ST_MakePoint(36.2304, 49.9935)::geography, 20000);
rollback;

-- The whole radius function, as the app calls it
explain analyze select radius_search(49.9935, 36.2304, 20, '2025-01-01', '2025-12-31');

-- HNSW at work (uses an existing headline's vector as the query)
explain analyze
select title from headlines
order by embedding <=> (select embedding from headlines where embedding is not null limit 1)
limit 20;

-- A map call as the browser makes it (Phase 7: index-only scan of incidents_live_cover)
set role anon;
explain (analyze, buffers) select get_map_incidents('2025-01-01', '2025-12-31');
reset role;
```

The full measurement scripts (Node.js with `pg`) ran each query 8 times and also ran the 1M-point and recall tests:
- `perf.mjs`: sections 2–4;
- `scale.mjs`: the 1M-point test;
- `ef.mjs` and `ef2.mjs`: recall and timing per `ef_search`;
- `rest_rt.mjs`: round trips.
- Phase 7 (Python with `psycopg2`, section 7): server timings and pages read as `anon`, the
  `md5` before/after comparison of every changed function, and the recall test per `ef_search`.

They were kept outside the repository. Ask if you want them added under `docs/scripts/`.
