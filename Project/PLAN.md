# Build Plan: Geospatial OSINT Conflict Tracker

**Stack:** React (Vite) + Supabase (PostgreSQL + PostGIS + pgvector)
**Source documents:** Requirement Analysis (FR1–FR14, UC01–UC10), ER document (6 tables), wireframe deck (W1–W8)
**Written:** 15 Nov 2026. The first demo is on 16 Nov 2026.

---

## 1. Stack decisions

| Area | Documents say | We will use | Why |
|---|---|---|---|
| Database | PostgreSQL 14+ with PostGIS and pgvector | **Supabase Postgres**, with the `postgis`, `vector` and `pg_stat_statements` extensions enabled | It's the same database engine and comes hosted, with an admin dashboard. |
| Back end | FastAPI or Express | **No separate server.** Use Supabase RPCs (SQL functions called through `supabase.rpc()`) for queries, and Supabase Edge Functions where we need code. | Less to build, and the SQL stays visible, which suits a DBMS project. |
| Front end | Leaflet / Mapbox, D3 | **React + react-leaflet + leaflet.markercluster + leaflet.heat**, with Recharts or D3 for the admin charts | Leaflet needs no API key. Mapbox is dropped. |
| Embeddings | all-MiniLM-L6-v2 or text-embedding-3-small | **all-MiniLM-L6-v2 only (384 dimensions)** | Python ETL embeds with `sentence-transformers`; the search box embeds queries in an Edge Function with transformers.js (`Supabase/all-MiniLM-L6-v2`). Both use the same model, so the vectors are comparable. |
| ETL | Python, Pandas, psycopg2 | **Unchanged.** Python connects directly to Supabase's Postgres connection string. | It matches the documents. |

The screen names below follow the **wireframe deck**: W1 Map, W2 Radius, W3 Semantic, W4 Modal, W5 Export, W6 ETL and Model, W7 Records, W8 Metrics.

> **Security note:** the system has no login, so the browser holds Supabase's public `anon` key. Viewer and analyst reads can go through the anon key safely. Admin writes (delete, archive, ETL) must **not** be open to the anon key. Run them through Edge Functions that hold the `service_role` key, or for the demo, only from the Supabase dashboard.

---

## 2. Fixes to the known document issues

We'll resolve these in the build without editing the PDFs.

| # | Issue | Decision in the build |
|---|---|---|
| 1 | The two wireframe sets number the screens differently | Use the deck's numbering, W1–W8. |
| 2 | Archive has no column | Add `archived_at timestamptz NULL` to `incidents` and `osint_reports`. The map only shows rows where `archived_at IS NULL`. |
| 3 | ETL job history has no table | Add an `etl_jobs` table: id, source, file_name, started_at, finished_at, rows_loaded, rows_rejected, status. |
| 4 | Switching embedding models changes the vector size | Fix the column at `vector(384)`. The W6 model picker shows only 384-dimension models, starting with all-MiniLM-L6-v2. |
| 5 | Verification tier is undefined | Use `CHECK (verification_tier IN ('A','B','C'))`. A = confirmed by 2 or more sources, B = 1 reliable source, C = unconfirmed. |
| 6 | Locations is not BCNF (`region → country`) | Split out a `regions` table (region_id, name, country) and have `locations.region_id` reference it. Otherwise, write down why we didn't. |
| 7 | Reports with no incident must be dropped | Keep `incident_id NOT NULL`. ETL logs unmatched reports as rejected rows in `etl_jobs`. |
| 8 | Telegram's role is unclear | Leave it out of ETL for now. It can come back later as `source_name = 'Telegram'` within the ISW/report loader. |
| 9 | Casting to geography bypasses the GiST index | Store `geom geography(Point,4326)` directly, with a GiST index on it. Then `ST_DWithin(geom, point, metres)` uses the index. |

---

## 3. Phases

Each phase ends with something that can be shown. Phase 0 is **tomorrow's demo**.

### Phase 0: Tomorrow's demo (about 1 day)

> **Status (16 Nov 2026): done, running on Supabase with REAL data.** See README.md.
> - Part of Phase 2 is pulled forward: `etl/load_ucdp.py` loads UCDP GED 26.1 (29,102 events,
>   2022–2025) and the geoBoundaries oblast polygons, and logs each run in `etl_jobs`.
> - Added a Regions choropleth layer, a region filter and region boundaries. Each location's
>   region comes from a spatial join.
> - The synthetic seed (`seed/`) is kept only as an offline fallback.

**What we show:** a live map of conflict incidents read from Supabase. Users can filter by date and type and click a marker to see the incident's full details. This demonstrates the relational and spatial engines working end to end.

**Covers:** FR2, FR3, FR4 (incident type only), FR6, FR7, FR10 (clusters), FR11, plus UC05, UC06 and UC09.

Tasks:
1. **Supabase setup (about 30 min)**
   - Create the project.
   - Enable the `postgis` and `vector` extensions under Database → Extensions.
   - Copy the project URL and anon key into `.env`.
2. **Schema (about 1 h).** Run `supabase/migrations/001_schema.sql`, which creates:
   - The 6 tables from the ER document, plus `regions`. `etl_jobs` and `archived_at` can wait until Phase 2 and Phase 4.
   - Primary keys, foreign keys, the `NOT NULL` rules from total participation, and `CHECK (killed >= 0 …)`.
   - A GiST index on `locations.geom` and a B-tree index on `incidents.event_date`.
3. **Seed data (about 1–2 h).** Load about 100–200 incidents from a small hand-checked CSV subset in `seed/`.
   - Real ACLED data needs a registered account, so don't wait on it tonight.
   - Spread incidents over 5–10 Ukrainian cities, with 2–3 weapons and 1–2 reports each.
   - Leave embeddings `NULL` for now.
4. **Read RPCs (about 1 h)**
   - `get_incidents(date_from, date_to, event_type)` returns id, type, date, tier, lat and lon. Lat and lon come from `ST_Y` and `ST_X` on `geom::geometry`.
   - `get_incident_detail(id)` returns one JSON object built with `json_build_object`: the incident, its location, casualty totals, weapons with quantities, and reports.
5. **React app (about 3–4 h)**
   - Vite + React project with `@supabase/supabase-js`, `react-leaflet` and `leaflet.markercluster`.
   - Layout: top bar, filter panel, and full-screen map with clustered markers (W1 without the heatmap or time slider).
   - Clicking a marker opens the incident detail modal (W4).
   - Put the Interface dropdown (Viewer / Analyst / Admin) in the top bar now. Only the Viewer screens work in this phase.
6. **Demo prep (about 30 min)**
   - Show the SQL in the Supabase SQL editor, and one `EXPLAIN ANALYZE` result.
   - Map the ER diagram to the real tables.
   - Click through the demo.

**Done when:** opening the app shows clusters. Changing the dates or type redraws the map, and clicking a marker shows its casualties, weapons and reports from the joined tables.

**Cut list if time runs short (drop in this order):** the type filter, then clustering (plain markers still work), then reports in the modal.

---

### Phase 1: Analyst tools for the spatial engine
**Covers:** FR4 (weapon filter), FR5, plus UC06 and UC07.

> **Status (16 Nov 2026): done.**
> - `supabase/migrations/004_radius_search.sql` adds `radius_search(lat, lon, km, date_from, date_to, event_type, weapon_id, max_rows)`.
>   It checks its input, returns `total` and the nearest `max_rows` incidents, and runs in about 13 ms inside the database.
> - `get_incidents`, `get_region_stats` and `get_filter_options` take a weapon filter or list the weapons.
> - The Interface switch now works for Viewer and Analyst. Analyst adds the Weapon filter and the Search tab (W2).
>   W2 sets the centre from a map click or a city pick, has a 1–100 km slider, draws the circle, and lists the results by distance.
>   Clicking a result opens W4.
> - Not done: the record of `EXPLAIN ANALYZE` for the write-up (README demo query g). It is listed under Phase 6.
- The interface switch does real work: Analyst mode shows the weapon filter and the Search tab.
- `radius_search(lat, lon, km, weapon_id, date_from, date_to)` uses `ST_DWithin(geom, ST_MakePoint(lon,lat)::geography, km*1000)`, ordered by `ST_Distance`.
- Build the W2 screen: pick a centre by clicking the map, a 1–100 km slider, a circle drawn on the map, and a results list sorted by distance. Clicking a result opens the W4 modal.
- Record `EXPLAIN ANALYZE` showing the GiST index is used and the query runs in under 100 ms. This is evidence for objective 3.

### Phase 2: Python ETL with real data
**Covers:** FR1, FR2, plus UC01.
- `etl/` contains Python scripts: `load_acled.py`, `load_kaggle.py` and `load_isw.py`, plus shared cleaning code.
- Cleaning steps:
  - Deduplicate locations by name and region, and build each POINT from lon and lat.
  - Map event types and weapons to a fixed vocabulary.
  - Reject rows with a missing date, missing coordinates or negative counts.
- Each run writes a row to `etl_jobs`, with rows loaded, rows rejected and status.
- Load everything in one transaction per file, using psycopg2 `execute_values`.

### Phase 3: Semantic search with the vector engine
**Covers:** FR8, FR9, plus UC08.

> **Status (16 Nov 2026): done.** Changes from the original plan:
> - **Query text is embedded in the browser, not an Edge Function.** A Web Worker runs
>   transformers.js with the same all-MiniLM-L6-v2 files the ETL uses (served from `app/public/models`).
>   There is nothing to deploy, no server key is needed, and no request goes to Hugging Face or a CDN.
> - **The ETL embeds report headlines.** UCDP has no report text. It uses ONNX Runtime with the
>   same quantized model, one headline at a time (batching changes the vectors).
>   `incidents.embedding` stays NULL: the descriptions are generated from structured fields.
> - `semantic_search(query_vec, top_k, source, date_from, date_to, event_type)`:
>   - Uses an HNSW index with `hnsw.iterative_scan`, so filtered searches still fill `top_k`.
>   - Groups results by article, because one UCDP article can describe several events.
>   - Takes about 5 ms in the database.
- The ETL generates 384-dimension embeddings for `incidents.description` and `osint_reports.report_text`.
- Add an HNSW index: `USING hnsw (embedding vector_cosine_ops)`.
- An Edge Function `embed-query` turns the search text into a vector.
- `semantic_search(query_vec, top_k, source, date_from)` orders by `embedding <=> query_vec` and returns `1 - distance` as the similarity score.
- Build the W3 screen: query box, similarity bars, report cards and "View incident" links that open W4.

### Phase 4: Map extras and export
**Covers:** FR10 (heatmap), FR3 (time slider), FR12, plus UC10.

> **Status (17 Nov 2026): done.** Changes from the original plan:
> - The layer switch has three options: Clusters, Heatmap (`leaflet.heat` 0.2.0, pinned) and the
>   existing Regions choropleth.
> - `get_monthly_counts(type, region, weapon)` returns every month, with 0 for empty ones, so
>   the bars line up with the slider. The slider sets the same date filters as the date fields.
>   Play moves the selected window one month at a time, waiting for each month to load.
> - `export_geojson(...)` takes either the map filters or a radius (lat, lon, km), plus the W5
>   property choices. It returns **pages** of up to 2,000 features, because a public query may
>   run for at most 3 s. The first page lists where every later page starts, so the app fetches
>   four pages at a time: all 29,102 incidents (about 18 MB) take about 8 s.
> - The "Report links" option is called **Linked reports**: UCDP gives headlines, not URLs.
> - The file follows RFC 7946, with a `metadata` member holding the UCDP attribution and the filters.

- Add a Clusters / Heatmap toggle using `leaflet.heat`.
- Add a time slider with monthly bars and play/drag. Bar counts come from a `group by date_trunc('month', event_date)` RPC.
- Build the W5 export dialog:
  - The analyst picks which properties to include.
  - Show a GeoJSON preview.
  - Download a `.geojson` file built from an RPC that uses `ST_AsGeoJSON` and `json_agg`.
- Export works from both the map filters and radius search.

### Phase 5: Admin console
**Covers:** FR13, FR14, plus UC02, UC03 and UC04.

> **Status (17 Nov 2026): done.** Changes from the original plan:
> - **No Edge Function and no service-role key.** The admin signs in with Supabase Auth. The
>   `admin_*` functions are `SECURITY DEFINER` and refuse any token without
>   `app_metadata.role = 'admin'`, which only the database owner can set.
> - **"Regenerate embeddings" queues a request** in `etl_jobs` (status `queued`). The model runs
>   in Python, so the next `embed_reports.py` run picks the request up and marks it done.
> - **Archiving an incident only marks the incident.** Its reports are hidden through the
>   incident. Archived rows are also hidden from the public table API (RLS `archived_at is null`).
>   Bulk changes run in parts (1,000 incidents or 400 reports per call): archiving a report also
>   updates the HNSW index, and a signed-in call may run for at most 8 s. The confirm dialog runs
>   a dry run first. Changes are logged in `admin_log`.
> - **W8 uses `pg_stat_statements` snapshots every 5 minutes** (pg_cron) for the 24-hour tiles
>   and the hourly chart. The slowest list and the index table are cumulative since the last
>   statistics reset.
> - The W3 header count gap noted here was fixed in Phase 6 (`009_report_counts.sql`).

- **W6:** a list of ETL job history. Upload and run stays a CLI or Edge Function step. Add a "Regenerate embeddings" action.
- **W7:** find records by table, cut-off date and tier, then archive (`set archived_at = now()`) or delete. Foreign keys use `ON DELETE CASCADE` so linked casualty, weapon and report rows go too, and a confirm dialog comes first. All of this runs through a service-role Edge Function.
- **W8:**
  - Stat tiles and an hourly chart.
  - A slowest-queries table from `pg_stat_statements`, read through a `security definer` RPC.
  - GiST index hit rate from `pg_stat_user_indexes`.

### Phase 6: Hardening and submission

> **Status (17 Nov 2026): in progress.**
> - **Done:** the performance write-up (`docs/PERFORMANCE.md`) and the normalisation write-up
>   (`docs/NORMALIZATION.md`).
> - **The measurements led to one change:** `semantic_search` now uses `hnsw.ef_search = 400`
>   (`008_tuning.sql`). With 100, recall was 87.5% on conflict queries and 0% on off-topic ones;
>   with 400 it is 98.8% and 90%, for about 3 ms more.
> - **The normalisation check found that `osint_reports` is only 2NF** (`title → embedding`,
>   articles repeated per incident). **Fixed on 18 Nov 2026** by `010_articles_bcnf.sql`, which
>   splits it into `headlines`, `articles` and `article_incidents`, all BCNF. The data was moved
>   and checked in one transaction, and the loader, the embedding ETL, the seed, the functions
>   and the UI were updated.
> - **Deployment prep:** `npm run build` now fetches the model files (pinned, SHA-256 checked),
>   and `app/vercel.json` holds the build settings. A clean-checkout build was tested.
> - **Done:** polish. Every error banner has a Retry button. The map shows a loading pill and
>   an empty state with Reset. Confirmations use toasts. An offline notice is shown. These were
>   tested with simulated outages (20 browser checks).
> - **Done:** the README API list and the ER-to-SQL table.
> - **Done:** `009_report_counts.sql`. The W3 header count now leaves out reports of archived incidents.
> - **Left:** deployment (done by you on Vercel), and updating the technical report PDF.

- Measure performance with `EXPLAIN ANALYZE` on the filter, radius and semantic queries, and write it up for objective 3.
- Normalization write-up (1NF → BCNF), including the `regions` split.
- Polish: loading and empty states, and error toasts.
- Deploy the front end to Vercel or Netlify.
- README with setup steps, the ER-to-SQL mapping and the API (RPC) list.

### Phase 7: Worldwide data

> **Status (3 Dec 2026): done.** The tracker now covers every country with conflict events in
> UCDP GED 26.1, 2022–2025 (87,100 incidents in 85 countries), instead of Ukraine only.
> - **Database (`011_world.sql`):**
>   - `countries` (ISO code, continent) split out of `regions` (`regions.country_id`), and
>     `conflicts` (UCDP conflict name and type of violence) with `incidents.conflict_id`.
>     Both keep every table in BCNF (docs/NORMALIZATION.md, section 7).
>   - Event type "Explosive attack" (IEDs, car and suicide bombs, landmines).
>   - Headline vectors stored as `halfvec(384)`, half the size, so ~80,000 headlines fit the free
>     database.
>   - Materialized views `region_shapes` and `country_shapes`: simplified shapes computed once
>     per load instead of on every map request.
>   - A country filter (`p_country_id`) on the map, time slider, choropleth, export, semantic
>     search and admin record list; country and conflict in the results.
> - **ETL:** `etl/fetch_boundaries.py` downloads geoBoundaries ADM1 for the 85 countries;
>   `etl/load_ucdp.py` loads all of them, places each event with a spatial join restricted to the
>   UCDP country (Israel's events in Gaza and the West Bank go to Palestine), keeps vectors
>   already computed, and refreshes the shapes; `etl/embed_reports.py` uploads vectors as binary
>   `halfvec`.
> - **Performance (`012_world_perf.sql`):** with 3× the data, some first calls passed the public
>   API's 3 s limit. Fixed with custom query plans, a compact map payload, covering indexes,
>   exact ranking for narrow semantic-search filters and counts that skip the vectors; outputs
>   checked identical before and after. The app also retries once on a timeout
>   (docs/PERFORMANCE.md, section 7).
> - **Data checks:** each event's country agrees with UCDP's for all 87,100 events, and the
>   region with UCDP's own first-level label after allowing for spelling (README, "How it was
>   tested"). The checks found three wrong geoBoundaries files (Ethiopia, Myanmar, Tanzania),
>   now pinned to the v6.0.0 release.
> - **App:** world map; country filter grouped by continent, region filter per country;
>   choropleth by country in the world view and by region inside a country; world cities for
>   radius search; country filter in semantic search and the admin record list; conflict in the
>   incident detail.

---

## 4. Suggested repo layout

```
dbms/
├─ PLAN.md
├─ app/                      # React (Vite)
│  ├─ src/
│  │  ├─ lib/supabase.js     # createClient(url, anonKey)
│  │  ├─ components/         # TopBar, FilterPanel, MapView, IncidentModal, ...
│  │  └─ pages/              # MapHome, RadiusSearch, SemanticSearch, Admin/*
│  └─ .env                   # VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY (never commit)
├─ supabase/
│  ├─ migrations/            # 001_schema.sql, 002_real_data.sql, 003_rpcs.sql, ...
│  └─ functions/             # embed-query, admin-records (Edge Functions)
├─ etl/                      # Python loaders + requirements.txt
└─ seed/                     # demo CSV / seed.sql
```

## 5. Phase-to-requirement map

| Phase | FRs | UCs | Screens |
|---|---|---|---|
| 0 (demo), done | FR2, FR3, FR4 (type), FR6, FR7, FR10, FR11 | UC05, UC06, UC09 | W1 (basic), W4 |
| 1, done | FR4 (weapon), FR5 | UC06, UC07 | W2 |
| 2 | FR1, FR2 | UC01 | (CLI) |
| 3, done | FR8, FR9 | UC08 | W3 |
| 4, done | FR3, FR10, FR12 | UC10 | W1 (full), W5 |
| 5, done | FR13, FR14 | UC02, UC03, UC04 | W6, W7, W8 |
| 6 | performance and documentation | none | none |
| 7, done | FR1–FR5, FR8, FR10, FR12, FR13 extended to all countries | UC01, UC05–UC08, UC10 | W1–W7 |

After Phase 5, all 14 FRs and all 10 use cases are covered.
