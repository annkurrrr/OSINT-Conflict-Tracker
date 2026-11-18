# Query performance (objective 3)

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
- The scripts are listed in section 7. The numbers vary from run to run on a shared instance; the tables give the spread.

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

| Index | Type | Used by |
|---|---|---|
| `locations_geom_gix` | GiST on `geography(Point)` | radius search (`ST_DWithin`), nearest-neighbour (`<->`), radius export |
| `regions_boundary_gix` | GiST on the oblast polygons | point-in-polygon (`ST_Covers`), spatial join |
| `osint_reports_embedding_hnsw` | HNSW (`vector_cosine_ops`) | semantic search (`<=>`) |
| `incidents_event_date_idx`, `incidents_event_type_idx`, `incidents_location_idx` | B-tree | date, type and join filters |
| `osint_reports_incident_idx`, `casualties_incident_idx`, `incident_weapons_pkey` | B-tree | the detail view and export joins |
| `osint_reports_title_idx` | B-tree | grouping identical headlines (semantic results, the embedding ETL) |
| `osint_reports_source_idx`, `osint_reports_no_embedding_idx` | partial B-tree | report source list, "missing embedding" count |

The admin console's **Query metrics** page (W8) shows the live call counts and mean times of these functions, read from `pg_stat_statements`, and the scans and cache hit rate of the GiST and HNSW indexes.

## 7. Reproducing the numbers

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
select report_id from osint_reports
order by embedding <=> (select embedding from osint_reports where report_id = 19)
limit 20;
```

The full measurement scripts (Node.js with `pg`) ran each query 8 times and also ran the 1M-point and recall tests:
- `perf.mjs`: sections 2–4;
- `scale.mjs`: the 1M-point test;
- `ef.mjs` and `ef2.mjs`: recall and timing per `ef_search`;
- `rest_rt.mjs`: round trips.

They were kept outside the repository. Ask if you want them added under `docs/scripts/`.
