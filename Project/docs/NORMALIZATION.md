# Normalisation: 1NF to BCNF

This document checks every table in the live database against 1NF, 2NF, 3NF and BCNF.
- **Dependencies were tested against the data.** Where a functional dependency (FD) might hold, it was checked with SQL on the real data (29,102 incidents, 36,743 report rows) on 17 Nov 2026, not only assumed. Sections 3–6 keep the figures of that Ukraine-only data; section 7.4 re-runs the main checks on the worldwide data (3 Dec 2026).
- **Result: every table is now in BCNF.** The check found one table, `osint_reports`, in 2NF but **not 3NF**. Section 5 shows the problem and the decomposition, which was then applied on 18 Nov 2026 (`010_articles_bcnf.sql`, section 5.4).
- **The ER document is wrong on two points.** It says all six tables are in BCNF "because in every table the only determinant is a candidate key". That missed `region → country` in LOCATION (fixed by the `regions` split) and `title → embedding` in OSINT_REPORT (fixed by `010_articles_bcnf.sql`).

## 1. The rules used

- **1NF:** every column holds one atomic value, there are no repeating groups, and each row has a key.
- **2NF:** 1NF, and no non-key column depends on only part of a composite candidate key.
- **3NF:** 2NF, and no non-key column depends on another non-key column (no transitive dependency `key → A → B`).
- **BCNF:** for every non-trivial FD `X → Y`, `X` is a superkey. In other words, only candidate keys determine anything.

A table whose only candidate keys are single columns is automatically in 2NF. Partial dependencies need a composite key.

**On the PostGIS and pgvector types:**
- `geography(Point)`, `geography(MultiPolygon)` and `vector(384)` are treated as **atomic values**: the database stores, compares and indexes each one as a single value.
- A point is not a repeating group of coordinates, any more than a `date` is a repeating group of day, month and year.
- So they do not break 1NF.

## 2. The schema

Keys are shown as **PK** (primary key) and **CK** (other candidate key, enforced by a `UNIQUE` constraint). **FK** marks a foreign key.

| Table | Columns | Keys |
|---|---|---|
| `countries` | country_id, name, iso_a3, continent, subregion | PK country_id · CK name · CK iso_a3 |
| `regions` | region_id, name, country_id **FK**, iso_code, boundary | PK region_id · CK (name, country_id) · CK iso_code |
| `locations` | location_id, name, region_id **FK**, geom, geo_precision | PK location_id |
| `conflicts` | conflict_id, name, violence_type | PK conflict_id (UCDP's conflict id) |
| `incidents` | incident_id, location_id **FK**, conflict_id **FK**, event_date, event_type, description, source, verification_tier, archived_at, external_id | PK incident_id · CK external_id |
| `casualties` | casualty_id, incident_id **FK**, killed, injured, civilian_count, military_count, reported_by | PK casualty_id |
| `weapons` | weapon_id, name, category, origin_country, range_km | PK weapon_id · CK name |
| `incident_weapons` | incident_id **FK**, weapon_id **FK**, quantity | PK (incident_id, weapon_id) |
| `headlines` | title, embedding | PK title |
| `articles` | article_id, source_name, published_date, title **FK**, report_text, url, archived_at | PK article_id · CK (source_name, published_date, title) |
| `article_incidents` | article_id **FK**, incident_id **FK** | PK (article_id, incident_id) |
| `etl_jobs` | job_id, source, file_name, started_at, finished_at, rows_read, rows_loaded, rows_rejected, status, notes | PK job_id |
| `admin_log` | log_id, at, user_id, email, action, table_name, requested, changed, details | PK log_id |
| `query_stats_snapshots` | taken_at, fn, calls, total_ms, max_ms | PK (taken_at, fn) |

`regions` to `incident_weapons` come from the ER document, with `regions` split out of LOCATION. `headlines`, `articles` and `article_incidents` replace the ER document's OSINT_REPORT (section 5). `countries` and `conflicts` came with the worldwide data (section 7). `etl_jobs`, `admin_log` and `query_stats_snapshots` support the ETL (Phase 2) and the admin console (Phase 5). The two materialized views `region_shapes` and `country_shapes` hold derived map shapes, not facts (section 7.3).
The checks in sections 4 and 5 were made on the old `osint_reports` table, before the change; section 5.4 checks the new tables.

## 3. From the ER document to BCNF: the `regions` split (PLAN.md fix 6)

The ER document's LOCATION was:

```
LOCATION(location_id, name, region, country, geom)
  location_id → name, region, country, geom
  region      → country            -- an oblast lies in one country
```

**Why that breaks the rules:**
- `region` is not a key, and `country` depends on it. So `location_id → region → country` is a transitive dependency, and LOCATION is **not in 3NF**, let alone BCNF.
- Each country name would be repeated for every location in the oblast, giving three anomalies:
  - **update anomaly:** renaming a country means changing many rows;
  - **insertion anomaly:** an oblast cannot be recorded until it has a location;
  - **deletion anomaly:** deleting an oblast's last location loses which country it is in.

**Decomposition** on `region → country`:

```
REGIONS(region_id, name, country, iso_code, boundary)   region_id → name, country, iso_code, boundary
LOCATIONS(location_id, name, region_id, geom, geo_precision)
```

**Why the split is safe:**
- **Lossless:** the shared column `region_id` is the key of `regions`, so joining the two tables rebuilds exactly the original rows.
- **Dependency-preserving:** every FD can be checked inside one table.
- **It also gave the oblast polygon (`boundary`) a natural home.** One polygon per oblast is stored once, instead of being repeated on every point. The spatial queries (`ST_Covers`, the choropleth) depend on that.

## 4. Table by table

### `regions`: BCNF
- **FDs:**
  - `region_id → name, country, iso_code, boundary`
  - `(name, country) → region_id, …`
  - `iso_code → region_id, …`
- **Every determinant is a candidate key** (all three are enforced as unique).
- A polygon could in theory determine the region too, but its uniqueness is not enforced, and the polygon is the data, not an identifier. Even if `boundary` were a determinant it would be a candidate key, which BCNF allows.

### `locations`: BCNF
- **FD:** `location_id → name, region_id, geom, geo_precision`
- **`(name, region_id)` is not a key.** The ER document made it unique, but UCDP uses one place name for different points in the same region (for example a district name and a village inside it), so `002_real_data.sql` dropped that constraint. In the data, 137 `(name, region_id)` pairs occur more than once (59 in the Ukraine-only data). The loader keeps one row per `(name, point)`.
- **`geom → region_id` is not an FD by design.** The loader assigns the region with a spatial join restricted to the country UCDP filed the event under (section 7.1), so the same point can be filed in different regions on either side of a border, and a reload with other polygons can move it. The region is a recorded fact about the location row, not a function of the point. In the loaded data no point is filed in more than one region (0, query in section 7.4), but nothing in the schema forbids it.
- **Precision:** `geo_precision` describes how exact this particular point is. It depends on the whole key, not on the name or the region.

### `incidents`: BCNF, with one derived column to be aware of
- **FDs:** `incident_id → all columns`, and `external_id → incident_id` (UCDP's event id, unique).
- **Both determinants are candidate keys**, so the table is in BCNF.
- `source` currently holds the same value in every row ("UCDP GED 26.1"). That is not an FD between columns, just a column with one value so far.
- **A derived column:** `description` is text the ETL generates from the source record, for example "Government of Russia (Soviet Union) vs Government of Ukraine. Location: Klishchiyivka, …, Donetsk Oblast. UCDP best estimate 4 deaths. …".
  - It repeats the place name and the death count, which are also stored in `locations` and `casualties`.
  - This is not a BCNF violation, because a free-text column has no FD on other columns of this table. It is redundancy across tables: if a casualty figure were corrected, the description would be stale.
  - It is accepted because the description is display text from the source, written once by the ETL and never edited in the app. Reloading with the ETL regenerates it. A stricter design would drop the column and build the sentence in the query.
- `embedding` is unused (NULL) for incidents, and `archived_at` is a per-row state. Neither causes a dependency problem.

### `casualties`: BCNF
- **FD:** `casualty_id → incident_id, killed, injured, civilian_count, military_count, reported_by`
- **One possible extra FD was tested:** whether `(civilian_count, military_count) → killed`, i.e. whether `killed` is just the sum of the other two.
  - In 28,959 rows `killed = civilian_count + military_count`.
  - In **143 rows `killed` is larger**: UCDP also counts deaths whose status is unknown.
  - So `killed` is not derivable, there is no such FD, and the table is in BCNF.
- `injured` is NULL where no source reported it (UCDP reports deaths only).
- **Data versus schema:** today each incident has exactly one casualty row, but the schema keeps the ER document's 1:N relationship. A second source can add its own row with a different `reported_by`.

### `weapons`: BCNF
- **FDs:** `weapon_id → name, category, origin_country, range_km`, and `name → weapon_id, …` (unique).
- Both are candidate keys.
- `category → …` does not hold: 16 weapons share 8 categories, and their ranges and origins differ within a category.

### `incident_weapons`: BCNF
- **FD:** `(incident_id, weapon_id) → quantity`
- `quantity` needs both parts of the key (how many of this weapon in this incident), so there is no partial dependency.
- This is the M:N "involves" relationship from the ER document, resolved into its own table.
- **4NF:**
  - Weapons and casualties are both multi-valued facts about an incident, and they live in separate tables (`incident_weapons`, `casualties`).
  - The same holds for reports (`osint_reports`).
  - So no table mixes two independent multi-valued facts, and there is no multi-valued-dependency (4NF) problem.

### `osint_reports` (replaced): 2NF, not 3NF (see section 5)

### `etl_jobs`: BCNF
- **FD:** `job_id → all columns`
- **One possible extra FD was tested:** whether `rows_read` is `rows_loaded + rows_rejected`.
  - It is for the UCDP loads: 40,434 = 29,102 + 11,332.
  - It is not for the embedding jobs, which read 21,516 headlines and update 36,743 report rows.
  - So it is not an FD.

### `admin_log`: BCNF
- **FD:** `log_id → all columns`
- **It looks as if `user_id → email` should hold.** It is deliberately not treated as one: an audit log records the email **at the time of the action**, and the log must not change if the user's email later does. Over time the same `user_id` can appear with different emails, so the dependency does not hold.

### `query_stats_snapshots`: BCNF
- **FD:** `(taken_at, fn) → calls, total_ms, max_ms`
- Each row is one function's running totals at one snapshot.
- Neither part of the key alone determines the totals.

## 5. The problem found: `osint_reports` was not in 3NF

### 5.1 The dependency

UCDP often cites **one news article for several events**. The ER document models a report as belonging to exactly one incident (N:1), so the loader stores the article once per incident it describes. The embedding is computed from the headline. Measured on the data:

| Check | Result |
|---|---|
| Report rows | 36,743 |
| Distinct articles (source, date, headline) | **22,453** |
| Distinct headlines | **21,516** |
| Headlines that have more than one different embedding | **0**: `title → embedding` holds |
| Articles cited for two or more incidents | **3,868** |
| (article, incident) pairs stored more than once | 124 (126 extra rows) |

**So the dependencies are:**

```
report_id → incident_id, source_name, published_date, title, report_text, url, embedding, archived_at
title     → embedding                      -- the vector is computed from the headline text
```

**Why that fails 3NF:**
- `title` is not a key: 21,516 titles are spread over 36,743 rows.
- `embedding` depends on it, so `report_id → title → embedding` is a **transitive dependency**.
- The table is in 2NF (its key is a single column) but **not in 3NF**, and so not in BCNF.
- The article-level columns (`report_text`, `url`) are likewise repeated for every incident the article describes.

### 5.2 The anomalies it causes

- **Redundancy.** 36,743 vectors are stored and indexed instead of 21,516: 41% of the HNSW index (44 MB) is duplicates.
- **Update anomaly.**
  - Re-embedding must update every copy of a headline.
  - `etl/embed_reports.py` handles this by computing each headline's vector once and updating by `title`.
  - A row updated any other way could hold a different vector from its copies. Nothing in the schema prevents that.
- **Extra work in the queries.** `semantic_search` has to fetch 5× more rows than it returns and group them by article, because the same headline comes back once per incident.

### 5.3 The BCNF decomposition

The article is its own entity, related M:N to incidents, and the headline's vector belongs to the headline:

```
HEADLINES(title PK, embedding)
    title → embedding

ARTICLES(article_id PK, source_name, published_date, title FK → HEADLINES, report_text, url, archived_at)
    article_id → source_name, published_date, title, report_text, url, archived_at
    (source_name, published_date, title) → article_id          -- candidate key

ARTICLE_INCIDENTS(article_id FK, incident_id FK, PRIMARY KEY (article_id, incident_id))
```

**Every determinant in each new table is a candidate key, so all three are in BCNF.**
- **Lossless:** each join uses the key of one side (`title` for HEADLINES, `article_id` for ARTICLES).
- **Dependency-preserving:** `title → embedding` is checked in HEADLINES, and the article FDs in ARTICLES.
- **Fewer rows:** the 36,743 rows become 21,516 headlines, 22,453 articles and 36,617 article–incident links. The 126 duplicate rows disappear, because the primary key forbids them.
- **Smaller index:** the vector index would cover 21,516 headlines instead of 36,743 rows.

`HEADLINES` is kept separate from `ARTICLES` because 61 headlines appear under more than one source, for example syndicated text, while the vector depends on the headline alone.

### 5.4 The change, applied (18 Nov 2026)

**Why it differs from the ER document.** The ER document fixes OSINT_REPORT as N:1 to INCIDENT (`incident_id NOT NULL`). The build first followed it; the M:N nature only became visible once the real UCDP data was loaded. Migration `010_articles_bcnf.sql` applies the decomposition of section 5.3:

- **Copy, then check, then drop.** In one transaction it copies the data, checks every count, and only then drops `osint_reports`; an error rolls everything back. The copy gave exactly the counts predicted in section 5.3:

  | | Before | After |
  |---|---:|---:|
  | Report rows / article–incident links | 36,743 | **36,617** (126 duplicate rows gone) |
  | Articles | (repeated) | **22,453** |
  | Stored vectors (HNSW entries) | 36,743 | **21,516** (one per headline) |

- **Same results.** Semantic search returns the same top results as before (checked on the test queries), now about 9 ms in the database.
- **The loader writes the new tables.** `etl/load_ucdp.py` writes headlines, articles and links directly. A dry run on the original UCDP file produced the same 21,516 / 22,453 / 36,617 rows. `etl/embed_reports.py` embeds `headlines`.
- **Every article still describes at least one incident.** Deleting incidents in the admin console also deletes any article left describing none, and any headline left with no article.
- **The FDs now sit on keys:**
  - `title → embedding` in `headlines` (PK `title`);
  - `article_id → source_name, published_date, title, report_text, url, archived_at`, and `(source_name, published_date, title) → article_id` in `articles` (both keys);
  - `article_incidents` is all key.
- **The 61 headlines that appear under more than one source** are single rows in `headlines`, referenced by several articles.

## 6. Summary

| Table | Highest normal form | Notes |
|---|---|---|
| `countries` | BCNF | three candidate keys: `country_id`, `name`, `iso_a3` (section 7.1) |
| `regions` | BCNF | three candidate keys; the country's attributes moved to `countries` (section 7.1) |
| `conflicts` | BCNF | `conflict_id → name, violence_type` (section 7.2) |
| `locations` | BCNF | after the `regions` split. The ER version was only 2NF (`region → country`) |
| `incidents` | BCNF | `description` is derived display text (cross-table redundancy, accepted); conflict facts moved to `conflicts` (section 7.2) |
| `casualties` | BCNF | `killed ≠ civilian + military` in 143 rows, so there is no hidden FD |
| `weapons` | BCNF | `name` is also a key |
| `incident_weapons` | BCNF | M:N with an attribute. 4NF also holds |
| `headlines` | BCNF | `title → embedding` with `title` as the key (replaces part of `osint_reports`) |
| `articles` | BCNF | two keys: `article_id` and `(source_name, published_date, title)` |
| `article_incidents` | BCNF | all-key M:N table |
| ~~`osint_reports`~~ | 2NF (replaced) | `title → embedding`, and articles repeated per incident; replaced by the three tables above (section 5.4) |
| `etl_jobs` | BCNF | |
| `admin_log` | BCNF | email recorded as it was at the time (audit), not an FD |
| `query_stats_snapshots` | BCNF | |
| `region_shapes`, `country_shapes` | (materialized views) | derived data, rebuilt from `regions` and `locations`; not base facts (section 7.3) |

### How the checks were run

The data checks above are plain SQL. These ran on the old `osint_reports` table, before 010 (the table no longer exists):

```sql
-- title -> embedding: titles with more than one different vector (0 = the FD holds)
select count(*) from (
  select title from osint_reports group by title having count(distinct embedding::text) > 1
) t;

-- articles cited for more than one incident
select count(*) from (
  select title, source_name, published_date from osint_reports
  group by 1, 2, 3 having count(distinct incident_id) > 1
) t;

-- is killed always civilian + military?  (no: 143 rows have more)
select count(*) filter (where killed = civilian_count + military_count) as equal,
       count(*) filter (where killed > civilian_count + military_count) as more
from casualties;

-- is a place name unique on its own?  (no: 160 names occur in 2+ oblasts)
select count(*) from (
  select name from locations group by name having count(distinct region_id) > 1
) t;
```

On the new tables, the same dependencies can be checked like this:

```sql
-- every article describes at least one incident (0 = holds)
select count(*) from articles a
where not exists (select 1 from article_incidents x where x.article_id = a.article_id);

-- no headline without an article, and one vector per headline (title is the key)
select count(*) from headlines h where not exists (select 1 from articles a where a.title = h.title);
```

## 7. The worldwide extension (`011_world.sql`, 3 Dec 2026)

The data now covers conflict events in every country (UCDP GED 2022–2025: 87,100 incidents in 85 countries, 1,657 regions, 507 UCDP conflicts). Two new facts arrived with it, and each got its own table so that every determinant stays a key.

### 7.1 `countries`: split out of `regions`

With one country, `regions.country` was a plain text value. Worldwide, each country also has an ISO code and a continent (used to group the country filter):

```
REGIONS(region_id, name, country, iso_a3, continent, subregion, iso_code, boundary)
  region_id → name, country, iso_code, boundary
  country   → iso_a3, continent, subregion        -- a fact about the country, not the region
```

Keeping them in `regions` would make `region_id → country → continent` a **transitive dependency (not 3NF)**: Mexico's continent would be repeated in all its 32 regions (update anomaly), a country could not be stored before its first region (insertion anomaly), and deleting a country's last region would lose its ISO code (deletion anomaly). So:

```
COUNTRIES(country_id, name, iso_a3, continent, subregion)   CK name, CK iso_a3
REGIONS(region_id, name, country_id → countries, iso_code, boundary)
```

- **Lossless:** `country_id` is the key of `countries`.
- **Dependency-preserving:** `country → …` is checked in `countries`, `region → country` in `regions`.
- **Keys:** `name` and `iso_a3` are both unique, so `countries` is BCNF; `regions` keeps `(name, country_id)` and `iso_code` as candidate keys (the loader drops a region code that is missing or repeated in the source).
- **The migration moved the data in place:** the 27 Ukraine regions got `country_id` = Ukraine, then `regions.country` was dropped.

### 7.2 `conflicts`: split out of `incidents`

UCDP files every event under a conflict (`conflict_new_id`), with a name ("Russia - Ukraine", "Sudan: Government", "Mexico: Sinaloa Cartel - CJNG") and a type of violence (1 state-based, 2 non-state, 3 one-sided). Stored on each incident,

```
incident_id → conflict_id → conflict_name, violence_type
```

would again be transitive. So `conflicts(conflict_id, name, violence_type)` holds them once, and `incidents.conflict_id` is a foreign key. **Checked on the source data:** each of the 507 conflict ids has exactly one name and one type in all 87,100 events (0 inconsistent), so `conflict_id → name, violence_type` holds and `conflict_id` is the key. (103 are state-based, 250 non-state and 154 one-sided.)

The old `incidents.embedding` column (unused since 010 moved the vectors to `headlines`) was dropped at the same time.

### 7.3 Derived data: the two materialized views

`region_shapes` (simplified GeoJSON per region) and `country_shapes` (the union of a country's regions, simplified, and the box around its event locations) are **materialized views**, not tables. They store nothing new: each row is computed from `regions` and `locations` by the view's query, and `etl/load_ucdp.py` refreshes both after every load. They exist for speed (simplifying and merging 1,657 polygons on every map request would be slow), so they are outside the normal-form analysis, in the same way as an index. The base facts stay in BCNF tables.

### 7.4 Checks

```sql
-- countries: no repeated name or ISO code (both enforced as UNIQUE)
select count(*) - count(distinct name), count(*) - count(distinct iso_a3) from countries;   -- 0, 0

-- every incident's conflict exists, and only UCDP incidents lack one
select count(*) from incidents where conflict_id is null;                                   -- 0

-- the same point filed in more than one region (see the locations note in section 4)
select count(*) from (select geom from locations group by geom
                      having count(distinct region_id) > 1) t;                              -- 0
```

The main checks of sections 3–6, re-run on the worldwide data (3 Dec 2026):

| Check | Result |
|---|---|
| `regions`: a region name alone is not a key | 20 names occur in 2+ countries; `(name, country_id)` has 0 duplicates (UNIQUE) |
| `regions.iso_code` | 147 of 1,657 regions have no code in the source (NULL, allowed by the UNIQUE key) |
| `incidents.external_id` (UCDP event id) | 0 duplicates, so it stays a candidate key |
| `casualties`: one row per incident | 87,100 rows, 0 incidents with none or two |
| `casualties`: `killed = civilian_count + military_count`? | 64,622 rows yes, 22,478 more killed (deaths of unknown status), 0 fewer: not an FD, so `killed` is stored, as in section 4 |
| `articles`: `(source_name, published_date, title)` | 0 duplicates (the key) |
| `articles` → `headlines` | 86,211 articles share 80,486 distinct headlines: one vector per headline, as in section 5 |
