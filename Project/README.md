# Geospatial OSINT Conflict Tracker

A React + Supabase (PostgreSQL + PostGIS + pgvector) app that maps **real conflict events
worldwide** (85 countries, 2022–2025). It has a clustered incident map, a heatmap and a
choropleth (countries in the world view, their regions once a country is chosen), a monthly
time slider, filters for date, type, country and region, and an incident detail view with the
UCDP conflict. In **Analyst** mode it adds a weapon filter, a **radius search** (Phase 1,
PostGIS), a **semantic search** over the news reports (Phase 3, pgvector) and **GeoJSON export**
of the filtered results (Phase 4). In **Admin** mode, a signed-in admin gets a console (Phase 5)
with the ETL job history and embedding model, archive / restore / delete of records, and query
performance metrics. Phase 7 extended the data from Ukraine to the whole world. See `PLAN.md`
for all phases.

## Data (real, open, credited in the app)

| Source | What we use | Licence |
|---|---|---|
| [UCDP Georeferenced Event Dataset (GED) 26.1](https://ucdp.uu.se/downloads/), Uppsala University | Conflict events worldwide, 1 Jan 2022 – 31 Dec 2025: date, coordinates, deaths (civilian / combatant / unknown), UCDP conflict, source articles | CC BY 4.0 |
| [geoBoundaries](https://www.geoboundaries.org/) gbOpen ADM1 | First-level region polygons (states, provinces, oblasts) of the 85 countries with events | Per country, all open (mostly ODbL 1.0, CC BY or public domain); recorded by `etl/fetch_boundaries.py` |
| [all-MiniLM-L6-v2](https://huggingface.co/Xenova/all-MiniLM-L6-v2) (sentence-transformers, ONNX export by Xenova) | Language model that turns headlines and search text into 384-number vectors | Apache-2.0 |

What was loaded (`etl/load_ucdp.py`, recorded in the `etl_jobs` table):
- **417,968** events in the UCDP file (all countries, 1989–2025); **87,100** kept. The rest were dropped:
  - **313,697** fall outside the window 2022–2025.
  - **15,979** have imprecise locations, such as region- or country-level summaries, which would
    put a misleading pin on the map.
  - **1,192** have imprecise dates.
- **85 countries** and their **1,657 regions** (geoBoundaries ADM1). The largest: Ukraine 29,133
  incidents, Mexico 10,260, Palestine 7,431, Brazil 5,656, DR Congo 3,587, Syria 3,041.
- **18,047** locations. Each one was placed in a region by a **spatial join** (`ST_Covers`
  against the polygons), restricted to the country UCDP filed the event under (UCDP's Israel
  events in Gaza and the West Bank go to Palestine). None was left outside a region.
- **507** UCDP conflicts (for example "Russia - Ukraine", "Sudan: Government", "Mexico: Sinaloa
  Cartel - CJNG"), each incident linked to its conflict.
- **87,100** casualty records and **346** weapon links.
- **86,211** source articles (80,486 distinct headlines) with **122,329** article–incident
  links: UCDP often cites one article for several events, so each article is stored once and
  linked to every incident it describes (`010_articles_bcnf.sql`).

Honesty notes:
- **Event types are inferred.** UCDP has no attack-type field, so the type (Missile strike, Drone
  strike, Explosive attack, Airstrike, Shelling) is inferred from the source headlines: each
  headline votes, and the most votes win. Without a keyword, the type is UCDP's own category:
  Battle (any armed clash, including gang and cartel fighting), or Violence against civilians.
  Every incident description says this. "Explosive attack" (IEDs, car and suicide bombs,
  landmines) is checked before Airstrike, so a car bomb is not counted as an air raid; a bare
  "bombing" still counts as Airstrike. "Rocket attack" counts as a missile strike only in the
  Russia–Ukraine war, where it translates *raketnyi udar*; elsewhere (Gaza, Lebanon, Iraq) it is
  unguided rocket fire and counts as Shelling.
- **No injuries.** UCDP reports deaths only, so injuries show as **n/r** (not reported), not 0.
- **Weapons come from headlines.** They are linked only when a headline names them, with quantity
  n/r. The weapon specs (category, origin, range) are approximate public figures. The list is
  mostly the weapons of the Russia–Ukraine war, plus the Bayraktar TB2.
- **No URLs on reports.** Reports are the news items UCDP cites. UCDP gives no URLs, so each
  report has a "Find article" link that searches the web for its outlet and headline.
- **Semantic search covers headlines.** UCDP gives a headline per report, not the article text,
  so the vectors are built from headlines. Incident descriptions are generated from the
  structured fields, so they carry no extra meaning to search.
- **Regions are first-level only.** geoBoundaries ADM1 years differ by country (2005–2024), and
  disputed areas (Kashmir, Crimea) appear in both claimants' files; the loader skips Russia's
  Crimea and Sevastopol because UCDP files events there under Ukraine.
- **Three boundary files come from an older release.** The current geoBoundaries files of
  Ethiopia, Myanmar and Tanzania are wrong (regions missing or mislabelled: in Myanmar, Chin
  State was inside "Sagaing"), so `etl/fetch_boundaries.py` pins them to release v6.0.0 (2023)
  and says why. Region levels also differ by country: the Philippines and Uganda are split into
  regions, not provinces or districts, and some new units (Burkina Faso's 2025 regions, Mali's
  Ménaka) are not in the files yet.

## What's in the repo

| Path | What it is |
|---|---|
| `supabase/migrations/001_schema.sql` | Tables (ER document + PLAN.md fixes), indexes, read-only access rules |
| `supabase/migrations/002_real_data.sql` | Region polygons, location precision, UCDP ids, "not reported" NULLs, `etl_jobs` |
| `supabase/migrations/003_rpcs.sql` | `get_filter_options`, `get_incidents`, `get_region_stats`, `get_incident_detail` (with the Analyst weapon filter) |
| `supabase/migrations/004_radius_search.sql` | `radius_search`: incidents within 1–100 km of a point, nearest first (Phase 1) |
| `supabase/migrations/005_semantic_search.sql` | HNSW vector index, `semantic_search`, `get_report_sources` (Phase 3) |
| `supabase/migrations/006_map_export.sql` | `get_monthly_counts` (time slider) and `export_geojson` (W5 export, paged) (Phase 4) |
| `supabase/migrations/010_articles_bcnf.sql` | Splits `osint_reports` into `headlines`, `articles`, `article_incidents` (BCNF), moves the data, rewrites the functions that read reports (Phase 6) |
| `supabase/migrations/009_report_counts.sql` | Report counts on the W3 header leave out reports of archived incidents (Phase 6) |
| `supabase/migrations/008_tuning.sql` | Sets the HNSW search width of `semantic_search` to 400, chosen by measurement (Phase 6) |
| `supabase/migrations/012_world_perf.sql` | Phase 7 performance: compact map payload, custom plans, covering indexes, exact ranking for narrow semantic filters, cheaper counts (`docs/PERFORMANCE.md` §7) |
| `supabase/migrations/011_world.sql` | Worldwide data (Phase 7): `countries` and `conflicts` tables, `regions.country_id`, the "Explosive attack" type, `halfvec` headline vectors, the `region_shapes` / `country_shapes` materialized views, and a country filter on every map, search, export and admin function |
| `docs/PERFORMANCE.md` | Measured query times, index vs no index, the 1M-point scale test, HNSW recall and tuning (objective 3) |
| `docs/NORMALIZATION.md` | 1NF → BCNF for every table, with the dependencies tested on the data |
| `supabase/migrations/007_admin.sql` | Admin console (Phase 5): admin role check, `admin_*` functions, `admin_log`, metric snapshots (pg_cron), archived rows hidden from the public API |
| `etl/fetch_boundaries.py` | Downloads the geoBoundaries ADM1 polygons of every country with events (plus licence metadata) |
| `etl/countries.py` | UCDP country codes → ISO codes and display names |
| `etl/load_ucdp.py` | Python ETL (psycopg2): loads UCDP + boundaries in one transaction |
| `etl/embed_reports.py` | Python ETL step: embeds every report headline (all-MiniLM-L6-v2) and rebuilds the HNSW index |
| `app/scripts/ensure-model.mjs` | Downloads the model files (23 MB) into `app/public/models/`, pinned and checksum-verified; runs before every build |
| `app/vercel.json` | Vercel build settings and cache headers |
| `seed/` | 160 **synthetic** incidents. Offline fallback only: running it replaces the real data. |
| `app/` | React (Vite) front end |

## Setup from scratch

### 1. Database
In the Supabase dashboard, open **SQL Editor**. Run these files **in order**:
1. `001_schema.sql`
2. `002_real_data.sql`
3. `003_rpcs.sql`
4. `004_radius_search.sql`
5. `005_semantic_search.sql`
6. `006_map_export.sql`
7. `007_admin.sql` (also turns on `pg_cron` for the 5-minute metric snapshots)
8. `008_tuning.sql`
9. `009_report_counts.sql`
10. `010_articles_bcnf.sql` (converts the old reports table; run the files in order from 001 if you re-run them)
11. `011_world.sql` (countries, conflicts, map shapes; converts the vectors to `halfvec`)
12. `012_world_perf.sql` (faster map, search and admin functions for the worldwide data; see `docs/PERFORMANCE.md` §7)

All of them are safe to re-run.

### 2. Load the real data
```bash
# one-time: Python environment for the ETL
python3 -m venv etl/.venv && etl/.venv/bin/pip install -r etl/requirements.txt

# downloads: the UCDP file (about 40 MB) and the region polygons of 85 countries (about 63 MB)
curl -LO https://ucdp.uu.se/downloads/ged/ged261-csv.zip
etl/.venv/bin/python etl/fetch_boundaries.py --out data/boundaries     # data/ is git-ignored

# Supabase -> Connect -> Direct connection. Keep the password out of files.
export DATABASE_URL='postgresql://postgres:<password>@db.<ref>.supabase.co:5432/postgres'
etl/.venv/bin/python etl/load_ucdp.py --ged ged261-csv.zip --boundaries-dir data/boundaries --dry-run   # check first
etl/.venv/bin/python etl/load_ucdp.py --ged ged261-csv.zip --boundaries-dir data/boundaries
```
The load uploads about 60 MB (mostly polygons), so its time depends on your connection: 18–35
minutes at 250 KB/s. It runs as one transaction, so if it fails nothing changes. Vectors already
stored for a headline are kept, so the next step only embeds new headlines. `--countries UKR,MEX`
loads only those countries (ISO codes, see `etl/countries.py`).

Then the vectors for semantic search (Phase 3):
```bash
(cd app && npm run fetch-model)   # model files -> app/public/models/ (also used by the browser)
etl/.venv/bin/python etl/embed_reports.py --model-dir app/public/models/Xenova/all-MiniLM-L6-v2 --dry-run
etl/.venv/bin/python etl/embed_reports.py --model-dir app/public/models/Xenova/all-MiniLM-L6-v2
```
This embeds the headlines that have no vector yet (about 440 a second on a laptop CPU), sends
them as 16-bit `halfvec` values in a binary COPY, and rebuilds the HNSW index, in one
transaction. `--all` re-embeds every headline.

### 3. App
```bash
cd app
cp .env.example .env     # paste the Project URL and the anon/publishable key (never service_role)
npm install
npm run dev              # http://localhost:5173
```

### Deploying the front end (Vercel)
1. Put the project in a Git repository (GitHub, GitLab or Bitbucket) and import it in Vercel.
   Alternatively, run `npx vercel` inside `app/`.
2. In **Project Settings → General**, set **Root Directory** to `app` (`Project/app` when the
   repository keeps this folder as `Project/`). `app/vercel.json` already sets the framework
   (Vite), `npm ci --ignore-scripts`, `npm run build` and the `dist` output folder, and
   `package.json` pins Node 24.x.
3. In **Project Settings → Environment Variables**, add `VITE_SUPABASE_URL` and
   `VITE_SUPABASE_ANON_KEY`, with the same values as `app/.env`. Use the public anon or
   publishable key, **never** the `service_role` key. Then redeploy: Vite builds these values
   into the page, so a change needs a new build.
4. Nothing else is needed:
   - The model files are not in Git. `npm run build` downloads them first
     (`scripts/ensure-model.mjs`), pinned to one revision and checked by SHA-256.
   - The app has a single page and no server routes.
   - Admin sign-in uses email and password, so no redirect URLs need setting in Supabase Auth.
5. To check: open the site, try the map, run a semantic search (the model loads from your own
   domain), and sign in on the Admin tab.

### 4. An admin account (for the Admin console)
1. Supabase → **Authentication → Users → Add user → Create new user**. Enter the admin's email
   and a strong password, and tick **Auto Confirm User**.
2. Give that account the admin role in the **SQL Editor** (only the database owner can do this,
   so a user can never make themselves an admin):
   ```sql
   update auth.users
      set raw_app_meta_data = coalesce(raw_app_meta_data, '{}') || '{"role": "admin"}'
    where email = 'admin@your-domain';
   ```
3. In the app, set **Interface → Admin**, open the **Admin** tab and sign in.

To remove the role, run the same update with `raw_app_meta_data - 'role'`. The role is read from
the sign-in token, so a change applies at the next sign-in. A token that is already open stays
valid until it expires (1 hour by default).

## Demo script (about 16 minutes)

1. **Map (W1).** It opens on the world and the most recent 12 months: 21,354 real incidents in
   2025, in clusters (Ukraine, Gaza, Mexico, the Sahel, Sudan, Myanmar, …). Zoom in and the
   clusters split up. The marker colours are the incident types in the legend.
2. **Filters (FR3, FR4).**
   - The **Country** list is grouped by continent and shows each country's incident count. The
     **Region** list is empty until a country is chosen, then lists that country's regions.
   - Set *Country = Ukraine*, *Region = Kharkiv Oblast*, *Incident type = Drone strike* and press
     **Apply filters**: the map flies to the oblast, 72 incidents in 2025.
   - Set *Country = Sudan*, *Region = All regions*, *Incident type = Airstrike*: 111 in 2025, most
     of them in Darfur. Then press **Reset**.
3. **Time slider and heatmap (Phase 4, FR3, FR10).**
   - Under the map, each bar is one month (Jan 2022 – Dec 2025). The dark bars are the selected
     months. Click the **Aug 2024** bar: the map shows that month only (1,855 incidents worldwide).
     Drag the handles to widen it; the date fields follow.
   - Choose a country (for example *Ukraine*), click a single month (*Feb 2022*), then press
     **▶**. The month steps forward about once a second, waiting for each month's data: you can
     watch the front line move. Press **❚❚** to stop.
   - Switch **Map layer → Heatmap**: the same incidents drawn as density (blue = few, red =
     many). The slider and filters change it too. Then press **Reset**.
4. **Regions layer (spatial).** Switch **Map layer → Regions**.
   - In the world view this is a choropleth of **countries**: Ukraine is the darkest (5,586 in
     2025), then Palestine, Mexico and Pakistan. Hover a country for its incidents and deaths.
   - Click a country: the map zooms to it and shows its **regions** (first-level, geoBoundaries).
     Click Sudan: North Darfur is the darkest. Click a region to filter the map to it.
   - The shapes are simplified once per load into two materialized views (`region_shapes`,
     `country_shapes`); the counts are computed live, so they follow the filters.
5. **Incident detail (W4, FR6, FR7, FR11).** Click a marker. The detail view joins all the
   entities: location (PostGIS point, precision, UCDP id), the UCDP **conflict** and its type of
   violence, the incident and its tier, casualties (deaths by civilian or combatant, injuries
   n/r), weapons named in the sources, and the source reports.
6. **Analyst mode (Phase 1, FR4, FR5).** Set **Interface → Analyst**.
   - A **Weapon** filter appears on the map. Pick *Shahed-136 / Geran-2* and Apply: only incidents
     whose headlines name that weapon remain (11 in 2025).
   - Open the **Search** tab. Pick *Gaza City* as the centre (the list has cities in 21
     countries, or click anywhere on the map), set the radius to **10 km** and the dates to
     2024, then press **Search**: 1,657 incidents, nearest first, with the circle on the map.
     Click a result to open its detail view.
   - Try *Donetsk*, **50 km**, the whole war and *Incident type = Drone strike*: 66 incidents.
   - The answer comes from `radius_search`, which uses `ST_DWithin` on the GiST-indexed geography
     column (14–24 ms inside the database).
7. **GeoJSON export (Phase 4, W5, FR12, UC10).**
   - On the **Map** tab (Analyst), press **Export GeoJSON**. The dialog lists the active filters
     (including the country) and the feature count (21,354 for 2025), lets you choose the
     properties (incident fields with conflict and country, casualty totals, weapons, linked
     reports), and previews the first feature.
   - Press **Download .geojson**. The file opens in [geojson.io](https://geojson.io) or QGIS.
   - In **Search → Radius search**, run a search and press **Export GeoJSON** under it: the file
     holds every incident in the circle, each with `distance_km`.
   - How it works: `export_geojson` builds the features in PostGIS (`ST_AsGeoJSON` on the stored
     point, `json_agg`). It returns pages of 2,000 features (about 0.36 s each in the database),
     because a public query may run for at most 3 s. The first page lists where the others
     start, so the app fetches four at a time.
8. **Semantic search (Phase 3, FR8, FR9).** Still in Analyst mode, open **Search → Semantic search**.
   - Click the example *airstrike on a refugee camp*. The top results come from Sudan, Ethiopia
     and Mali and use other words ("shelter for displaced people", "camp for displaced"). This
     is search by **meaning**, not keywords.
   - Each card shows the similarity (1 = same meaning), the outlet and date, and the incidents the
     article describes, with their country. **View incident** opens the detail view.
   - Try the filters: *Incident country = Sudan*, *Incident type = Explosive attack* (for *car
     bomb explodes near a market*), *Source = Ukrinform*, or a date range.
   - How it works: the browser turns the text into 384 numbers with all-MiniLM-L6-v2 (on the
     user's machine). The database ranks the 80,486 headline vectors by cosine distance (`<=>`)
     with an HNSW index, in about 12 ms. When the filters leave at most 3,000 articles (one
     country, a rare type), it ranks those exactly instead, in about 45 ms.
9. **SQL Editor: the spatial queries.** All of these are tested on this data:

```sql
-- (a) Spatial join: incidents per region, computed live from the polygons (ST_Covers)
select r.name as region, c.name as country, count(*) as incidents
from incidents i
join locations l on l.location_id = i.location_id
join regions   r on ST_Covers(r.boundary, l.geom)
join countries c on c.country_id = r.country_id
group by r.name, c.name
order by incidents desc
limit 5;

-- (b) Radius search (FR5): incidents within 20 km of central Kharkiv in 2025
select l.name, i.event_date, i.event_type,
       round((ST_Distance(l.geom, ST_MakePoint(36.2304, 49.9935)::geography) / 1000)::numeric, 1) as km
from incidents i
join locations l on l.location_id = i.location_id
where ST_DWithin(l.geom, ST_MakePoint(36.2304, 49.9935)::geography, 20000)
  and i.event_date between '2025-01-01' and '2025-12-31'
order by km, i.event_date
limit 5;

-- (c) Area and density: incidents per 1,000 km² (2022–2025)
select r.name,
       round(ST_Area(r.boundary) / 1e6) as area_km2,
       count(i.incident_id) as incidents,
       round(count(i.incident_id) / (ST_Area(r.boundary) / 1e9)::numeric, 1) as per_1000_km2
from regions r
left join locations l on l.region_id = r.region_id
left join incidents i on i.location_id = l.location_id
group by r.region_id
order by per_1000_km2 desc
limit 5;

-- (d) Nearest neighbours (KNN with the <-> operator): locations closest to Kyiv city centre
select l.name, round((ST_Distance(l.geom, ST_MakePoint(30.5234, 50.4501)::geography) / 1000)::numeric, 1) as km
from locations l
order by l.geom <-> ST_MakePoint(30.5234, 50.4501)::geography
limit 5;

-- (e) The GiST index at work: look for "Index Scan using locations_geom_gix"
explain analyze
select count(*) from locations
where ST_DWithin(geom, ST_MakePoint(36.2304, 49.9935)::geography, 20000);

-- (f) ETL audit trail
select source, rows_read, rows_loaded, rows_rejected, status, notes from etl_jobs order by job_id desc;

-- (g) The Phase 1 radius search function (what the Search tab calls): drone strikes within 50 km of Donetsk
select json_array_length(radius_search(48.0159, 37.8028, 50, null, null, 'Drone strike') -> 'incidents');
explain analyze select radius_search(49.9935, 36.2304, 20, '2025-01-01', '2025-12-31');

-- (h) pgvector: the 5 headlines closest in meaning to an existing one (no model needed).
--     This one compares against every headline (exact search); (i) shows the index doing it.
select h2.title, round((1 - (h2.embedding <=> h1.embedding))::numeric, 3) as similarity
from headlines h1, headlines h2
where h1.title = (select min(title) from headlines where title ilike '%thermal power%')
  and h2.title <> h1.title
order by h2.embedding <=> h1.embedding
limit 5;

-- (i) The HNSW index at work: look for "Index Scan using headlines_embedding_hnsw"
explain analyze
select title from headlines
order by embedding <=> (select embedding from headlines limit 1)
limit 10;

-- (i2) BCNF check: every headline has exactly one vector, stored once (0 rows = holds)
select title from headlines group by title having count(*) > 1;

-- (j) Phase 4: incidents per month (time slider bars) and one GeoJSON feature from the export
select get_monthly_counts('Drone strike');
select jsonb_pretty((export_geojson(p_date_from => '2025-01-01', p_limit => 1) -> 'features' -> 0)::jsonb);
```

Results on this data:
- **(h)** "Bodies of two dead found at site of airstrike on thermal power plant in Akhtyrka" finds
  other headlines about bodies recovered after airstrikes (similarity 0.62–0.65).
- **(a)** Donetsk Oblast (Ukraine) 15,852, Gaza (Palestine) 6,903, Kharkiv Oblast 3,526,
  Zaporizhzhia Oblast 2,591, Kherson Oblast 2,589.
- **(c)** Gaza has about 18,900 incidents per 1,000 km², then Beirut, Banadir (Mogadishu) and
  Donetsk Oblast (548).
- **(e)** The query runs in about 0.1 ms.
- **(a)** takes several seconds, because it checks 87,100 points against 1,657 polygons. The
  loader does this once and stores the region on each location.

10. **Admin console (Phase 5).** Set **Interface → Admin** and open **Admin**. Sign in with the
    admin account (setup step 4).
    - **ETL & embeddings (W6, UC01, UC02):**
      - The UCDP source card shows the last load (87,100 loaded, 330,868 rejected: other years,
        imprecise places or dates), and the table sizes, including countries and conflicts.
      - The job history comes from `etl_jobs`.
      - **Regenerate embeddings** queues a request. The next `embed_reports.py` run picks it up
        and marks it done. The model runs in Python, not in the browser or the database.
    - **Manage records (W7, FR13, UC03):** pick *Incidents*, *Older than 01/03/2022*, *Tier A*
      and press **Find** (511 incidents; the *Country* filter narrows them further).
      - Tick two rows and press **Archive**. The dialog first runs a dry run in the database and
        says exactly what will change. Confirm.
      - The two incidents are now hidden from the map, the searches, the export and the public
        API.
      - Set *Status = Archived*, **Find**, select them and **Restore**.
      - **Delete** asks you to type DELETE. It shows how many casualty rows, weapon links and
        article links go with the incidents (`ON DELETE CASCADE`), and how many articles describe
        no other incident and are removed too. Only do this if you can reload the
        data with the ETL.
      - Every change is listed under *Recent changes* (`admin_log`).
    - **Query metrics (W8, FR14, UC04):** stat tiles (average radius and semantic query time,
      with the target of under 100 ms, the number of queries, and the GiST cache hit rate), the
      hourly chart, the slowest functions, and the spatial and vector indexes.
      - It is all read from `pg_stat_statements` and `pg_stat_user_indexes`, not from
        application tables. Snapshots every 5 minutes (`pg_cron`) give the 24-hour view.
      - Run a few radius and semantic searches first, so the tiles have numbers.
11. **Security.**
    - The public key is read-only. Row Level Security on every table has a SELECT policy and no
      write policies, and archived rows are hidden from it too.
    - The admin functions are `SECURITY DEFINER`. Each one checks the admin role in the
      sign-in token (`app_metadata`, which users cannot change) and refuses everyone else.
    - No `service_role` key is used anywhere.

## From the ER document to SQL

| ER entity / relationship (ER document) | SQL table(s) | What changed and why |
|---|---|---|
| LOCATION | `countries` + `regions` + `locations` | `region → country` broke 3NF, so regions got their own table with the boundary polygon (`001`), and with worldwide data `country → ISO code, continent` broke it again, so countries got theirs (`011`). `geom` is `geography(Point, 4326)` with a GiST index; `geo_precision` added from UCDP. Key: `location_id`. `(name, region_id)` is **not** unique: UCDP uses one name for different points in a region (`docs/NORMALIZATION.md` §4). |
| INCIDENT | `incidents` | `archived_at` (archive, FR13), `external_id` (the UCDP event id, unique), `verification_tier` limited to A/B/C, `event_type` limited to the 7 types ("Explosive attack" added in `011`), `conflict_id` → `conflicts`. The ER document's `embedding` column was dropped in `011` (descriptions are generated, so the vectors are on the headlines). |
| CASUALTY, SUFFERS (1:N) | `casualties` (`incident_id` NOT NULL, `ON DELETE CASCADE`) | `injured` may be NULL = not reported. |
| WEAPON | `weapons` | `name` unique. |
| INVOLVES (M:N, attribute quantity) | `incident_weapons`, key `(incident_id, weapon_id)` | Deleting an incident removes its links (`CASCADE`); a weapon in use cannot be deleted (`RESTRICT`). |
| OSINT_REPORT, DESCRIBES | `headlines` + `articles` + `article_incidents` | Decomposed to BCNF (`010_articles_bcnf.sql`). `headlines(title, embedding)` holds `title → embedding` with the HNSW index; `articles` stores each article once (key `(source_name, published_date, title)`, `archived_at`); DESCRIBES is M:N in the real data (one article for several events), so `article_incidents` links them (`ON DELETE CASCADE` on both sides). The ER document's single `osint_reports` table was only 2NF (`docs/NORMALIZATION.md` §5). |
| (not in the ER document) | `conflicts` | The UCDP conflict of each incident (name, type of violence): `conflict_id → name, violence_type`, so it has its own table (`011`). |
| (not in the ER document) | `region_shapes`, `country_shapes` | Materialized views: simplified map shapes, refreshed by the loader. Derived data, not facts (`docs/NORMALIZATION.md` §7.3). |
| (not in the ER document) | `etl_jobs` | ETL run history (rows read / loaded / rejected, status), also the "regenerate embeddings" queue. |
| (not in the ER document) | `admin_log`, `query_stats_snapshots` | Admin change log (W7) and `pg_stat_statements` snapshots for the metrics page (W8). |

## Database API (what the app calls)

The app talks to the database only through these functions (Supabase `rpc`). Each returns one
JSON value. "Public" functions are callable with the read-only public key; "Admin" functions need
a signed-in admin and check the role themselves (`SECURITY DEFINER`).

| Function | Arguments (all optional unless noted) | Returns | Used by | Access |
|---|---|---|---|---|
| `get_filter_options()` | none | incident types, countries (ISO code, continent, count, map box), regions (with country), weapons in use, first/last date | W1 filters | Public |
| `get_map_incidents(...)` | `date_from, date_to, event_type, region_id, weapon_id, country_id` | `{incidents: [[id, date, type, tier, location_id]], locations: [[location_id, name, lat, lon]]}`: compact, each location once (`012`) | W1 map, heatmap | Public |
| `get_incidents(...)` | same as `get_map_incidents` | `[ {incident_id, event_date, event_type, verification_tier, location_name, lat, lon} ]` (one object per incident) | API users | Public |
| `get_region_stats(...)` | `date_from, date_to, event_type, weapon_id, country_id` | GeoJSON FeatureCollection with incident and death counts: countries (`level: country`), or the regions of `country_id` (`level: region`) | W1 Regions layer | Public |
| `get_monthly_counts(...)` | `event_type, region_id, weapon_id, country_id` | `[ {month, incidents} ]`, every month | W1 time slider | Public |
| `get_incident_detail(incident_id)` | `incident_id` (required) | incident with location (region, country), UCDP conflict, casualty totals, weapons, linked articles (`reports`) | W4 detail | Public |
| `radius_search(lat, lon, km, ...)` | `lat, lon, km` (required, 1–100 km), `date_from, date_to, event_type, weapon_id, max_rows` | `{center, km, total, returned, incidents: [... distance_km, country]}` nearest first | W2 | Public |
| `semantic_search(query, ...)` | `query vector(384)` (required), `top_k` (1–100), `source, date_from, date_to, event_type, country_id` | `{results: [ {article_id, title, source_name, published_date, similarity, incident_count, incidents} ]}` | W3 | Public |
| `get_report_sources()` | none | sources with 20+ articles, total and embedded article counts | W3 filters, header | Public |
| `export_geojson(...)` | map filters (with `country_id`) or `lat, lon, km`; `incident_fields, casualties, weapons, reports`; `after_id, limit` (paging, ≤ 5,000) | one page of a GeoJSON FeatureCollection + `total`, `next_after_id`, `page_after_ids` | W5 export | Public |
| `is_admin()` | none | true / false for the caller's token | Admin UI | Public |
| `admin_overview()` | none | job history, table counts, embedding status, change log | W6, W7 | Admin |
| `admin_request_embeddings()` / `admin_cancel_embeddings()` | none | the queued request / number cancelled | W6 | Admin |
| `admin_find_records(table, ...)` | `table` ('incidents' or 'articles', required), `older_than, tier, status, offset, limit, ids_only, country_id` (incidents only) | `{total, rows}` or `{total, ids}` | W7 | Admin |
| `admin_change_records(table, action, ids, dry_run)` | `table`, `action` ('archive', 'restore', 'delete'), `ids` (≤ 2,000; ≤ 100,000 for a dry run) | `{requested, found, changed, casualties, weapon_links, article_links, articles}` | W7 | Admin |
| `admin_metrics()` | none | tiles, 24 hourly buckets, slowest functions, GiST/HNSW index stats | W8 | Admin |

Bad arguments are rejected with SQLSTATE `22023` and a plain message; a missing admin role with
`42501` ("Admin sign-in required"). Internal helpers (`require_admin`, `snapshot_query_stats`)
cannot be called through the API.

## Troubleshooting

| Symptom | Fix |
|---|---|
| "Supabase is not configured" | `app/.env` is missing or still has the example values. Fill it in and restart `npm run dev`. |
| "Could not find the function …" | Run the migration files in order (001 to 012). |
| A red banner with **Retry** | A request failed (network or database). The banner says which; press Retry. Notices in the top-right corner are confirmations and close on their own. |
| "Time slider unavailable" or export fails with "function not found" | `006_map_export.sql` has not been run. |
| Admin: "Not an admin account" | Give the account the admin role (setup step 4), then sign out and in again. |
| Admin: "Admin sign-in required" | The sign-in token has no admin role, or it is an old token from before the role was granted. Sign out and in again. |
| W8 tiles show "-" | No radius or semantic searches yet in the window. Run some, wait up to 5 minutes for the next snapshot, then press **Refresh**. |
| Semantic search: "Model failed to load" | The model files are missing: run `npm run fetch-model` in `app/` (or restart `npm run dev` after it), then reload. |
| Semantic search: "No report has an embedding yet" | Run `etl/embed_reports.py` (setup step 2). |
| Map shows 0 incidents | The ETL has not been run (step 2). |
| Grey map with no streets | The base map comes from Esri. If several tiles fail, the app switches to OpenStreetMap on its own. If both are grey, the network is blocking them. |
| Slow first load | The default view (12 months, about 21,000 incidents worldwide) is about 300 KB compressed. The first query after the database was idle reads from disk and can pass the 3 s limit ("canceling statement due to statement timeout"); the app retries it once on its own. If it still fails, press **Retry**. |

## How it was tested

- **Locally:** the SQL files were run twice in a row against PostgreSQL with PostGIS and pgvector,
  calling the functions as the browser's `anon` role. Constraints, cascades and read-only access
  were checked, and the radius filter uses the GiST index.
- **On Supabase, the ETL:**
  - A dry run first, then the real load.
  - The spatial join was checked against UCDP's own oblast labels: 99.98% agree.
  - Every API call was timed. All are under 2.5 s, below Supabase's 3 s limit.
- **In the browser, against the real Supabase data (20 checks):**
  - The default count and the type, region and type+region filter counts all match the database.
  - Reset works.
  - The choropleth hides the markers, the tooltips work, and clicking a region filters to it.
  - The detail view's figures match the database, injuries show as n/r, and there are no fake
    links.
  - There is no horizontal scroll on a phone and no console errors.
- **Phase 7 (worldwide data, 3 Dec 2026):**
  - **The load:** a dry run, then the real load (one transaction). All 87,100 incidents are
    placed in a region; none is more than 30 km outside every polygon. All 80,486 headlines
    have a vector.
  - **Against UCDP's own labels:** the country matches for all 87,100 events. The region
    matches UCDP's first-level label for 97.6% (names compared allowing for spelling). The rest
    are other names for the same place (Liban-Sud = South Lebanon), a different level
    (Philippine regions against provinces), units newer than the polygons (Mali's Ménaka), or
    a town on a river border (Juazeiro, Bahia, filed in Pernambuco on the 2006 polygon).
  - **That check found three wrong boundary files** (Ethiopia, Myanmar, Tanzania). After
    pinning them to geoBoundaries v6.0.0, they agree 99.3%, 99.4% and 94.8%, and test cities
    (Hakha, Loikaw, Mwanza, Semera, Jijiga) fall in the right region. A scan of every region for
    large pieces far from the rest found only real islands.
  - **SQL:** every function changed in `012` gives identical output before and after (`md5`
    over 19 calls), also as `anon` with archived rows; filtered semantic search returns the
    true top 20; admin find, archive, restore and the counts work as a simulated admin, and
    the public key is refused. Normal forms re-checked (`docs/NORMALIZATION.md` §7.4).
  - **Timings:** every public function runs in 2–410 ms in the database and returns HTTP 200
    through the API (`docs/PERFORMANCE.md` §7).
  - **Browser (headless Chromium, real data):** world map, country choropleth, country and
    region filters (Sudan, Ethiopia), heatmap, export dialog, radius search (Gaza City),
    incident detail with conflict, semantic search with a country filter. No console errors.
- **Phase 5 (admin console):**
  - **40 SQL checks.** Signed-in users are simulated the way the Supabase API does it (role
    `authenticated` plus the token's claims). Every write was rolled back.
    - **Access:** the public key, a signed-in non-admin, and a `user_metadata` "admin" (which a
      user can set themselves) are all refused by every admin function.
    - **W6:** the counts and job history match the tables. The embeddings request is queued
      once, can be cancelled, and is closed by the ETL's update. The ETL's `--dry-run` was also
      run against a queued request.
    - **W7, find:** totals, paging, the ids-only list and the report search are correct.
    - **W7, archive:** archive, archive again, a dry run, and restore all work. An archived
      incident is hidden from the public table, the map and the detail view. An archived report
      is gone from semantic search.
    - **W7, delete:** the dry-run cascade counts match. Delete removes the incident with its
      casualties, weapon links and reports.
    - **W7, other:** every change is logged. Bad input is rejected. Parts of 2,000 rows finish
      inside the 8 s limit.
    - **W8:** a snapshot is taken. There are 24 hourly buckets, the slowest list comes from
      `pg_stat_statements`, and the GiST and HNSW indexes are listed. The `pg_cron` job is
      scheduled.
    - Through the real API with the public key, `admin_overview` and `admin_log` are refused
      (401).
  - **41 browser checks.** The sign-in step is answered locally, so no real account or password
    is used. Calls made with that session run the real database functions, as the API would.
    - **Tabs and sign-in:** the Admin tab only appears in Admin mode. A wrong sign-in shows the
      error. A non-admin account gets no console, and its direct calls are refused.
    - **W6:** the counts and job history are correct. Queue and cancel work.
    - **W7, on 4 test incidents** (inserted for the test and removed afterwards):
      - Find works.
      - Archiving two shows the dry run in the dialog first, then changes the database and
        hides them from the public.
      - Restore works.
      - Delete with cascade is blocked until DELETE is typed in capitals. It then removes all
        linked rows.
      - The change log works.
    - **W7, other:** paging and "select all 5,485 matching" work. The dry run for 5,485 rows
      takes about 2 s, and cancelling changes nothing.
    - **W8:** the tiles, chart, hover, slowest table and index table work.
    - **Other:** the map still works after sign-in, and sign-out works. On a phone there is no
      horizontal scroll on W6, W7 or W8, and there are no console errors. Nothing was left behind.
  - The Phase 3 and 4 suites were run again after the new security rules, and all pass.
- **Phase 4 (heatmap, time slider, GeoJSON export):**
  - **26 SQL checks** against the live database:
    - The monthly bars cover every month from Feb 2022 to Dec 2025 with no gaps. They add up to
      all 29,102 incidents and match the type, region and weapon filters.
    - The export total equals the map count. Walking every page gives exactly the matching
      incidents, each once and in order. The parallel page list equals the sequential one.
    - Coordinates are `[lon, lat]` of the PostGIS point. Property values match the tables, with a
      fixed property order. Each property group can be switched off, and `incident_id` always stays.
    - The weapons and linked-report lists are correct. The radius export equals `radius_search`,
      including `distance_km`.
    - An empty result works. Bad input (half a radius, 0 km, latitude 91, page size 0 or 5,001,
      from > to) is rejected.
    - The largest page runs well inside the 3 s limit as `anon`.
  - **33 browser checks:**
    - The slider: clicking a bar, keyboard, dragging, following the date fields, and play/pause
      all give counts that match the database. The bars follow the type filter.
    - The heatmap draws, hides the markers, and survives a tab switch.
    - Viewers see no Export button. The dialog count, filter list and preview are correct, and
      the preview follows the property choice.
    - The downloaded files hold exactly the matching incidents with valid points and only the
      chosen properties: 5,586 features (2025), all 29,102 (about 18 MB in about 8 s), and a
      Kharkiv 20 km radius search.
    - Radius and semantic search still work.
    - The phone layout works (map, slider and dialog) and there are no console errors.
  - The production build (`vite build` + `vite preview`) was checked with the heatmap and export.
- **Phase 3 (semantic search):**
  - **Same model in Python and the browser.** The two tokenizers give identical tokens on 301
    texts. The vectors agree to a mean cosine of 0.9994 (worst 0.994): the 8-bit model rounds
    slightly differently on the PC and in WebAssembly, which moves a score by at most ~0.006.
  - **Each headline is embedded on its own.** In a batch, the quantized model gives slightly
    different vectors (measured worst case 0.967), so the ETL embeds one headline at a time, as
    the browser does.
  - **17 SQL checks** (as `anon`):
    - All reports are embedded.
    - Results come sorted, one per article, with similarity = 1 − cosine distance and exact
      incident counts.
    - 18 of the top 20 match an exact (no-index) search. HNSW is approximate.
    - The source, date and type filters work, with iterative index scans filling `top_k`.
    - `top_k` is limited to 1–100, an empty query returns nothing, and a wrong-size vector is
      rejected.
    - The HNSW index is used. The search takes about 5 ms inside the database.
  - **20 browser checks:**
    - The Phase 0/1 screens still work.
    - The model loads from the app itself, with no Hugging Face or CDN requests.
    - The UI results equal the SQL results for the same query (20/20).
    - View incident, Find article, Enter-to-search, and the source, top-k and date filters work.
    - Results survive a tab switch.
    - The phone layout works and there are no console errors.
- **Phase 1 (radius search and weapon filter):**
  - 16 SQL checks run as the `anon` role:
    - Radius totals match a brute-force distance count.
    - Results are sorted by distance.
    - The type, weapon and row-cap filters work.
    - Bad input is rejected: a radius outside 1–100 km, an invalid latitude, a row cap of 0.
    - The weapon filter works in `get_incidents` and `get_region_stats`.
    - The GiST index is used.
  - 26 browser checks:
    - Viewer vs Analyst: Search and the weapon filter appear only in Analyst mode.
    - Map counts with a weapon filter match the database.
    - Clicking the map or picking a city sets the centre.
    - Search counts match the database for Kharkiv 20 km, Donetsk 50 km drones, and Donetsk
      100 km (14,942 results, of which the map shows the nearest 2,000).
    - Clicking a result opens the detail view.
    - The "press Search to update" note appears when the centre or radius changes.
    - Clear works.
    - The Map tab keeps its state.
    - The phone layout works and there are no console errors.
