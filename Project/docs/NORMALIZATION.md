# Normalisation: 1NF to BCNF

This document checks every table in the live database against 1NF, 2NF, 3NF and BCNF.
- **Dependencies were tested against the data.** Where a functional dependency (FD) might hold, it was checked with SQL on the real data (29,102 incidents, 36,743 report rows) on 17 Nov 2026, not only assumed.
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
| `regions` | region_id, name, country, iso_code, boundary | PK region_id · CK (name, country) · CK iso_code |
| `locations` | location_id, name, region_id **FK**, geom, geo_precision | PK location_id · CK (name, region_id) |
| `incidents` | incident_id, location_id **FK**, event_date, event_type, description, source, verification_tier, embedding, archived_at, external_id | PK incident_id · CK external_id |
| `casualties` | casualty_id, incident_id **FK**, killed, injured, civilian_count, military_count, reported_by | PK casualty_id |
| `weapons` | weapon_id, name, category, origin_country, range_km | PK weapon_id · CK name |
| `incident_weapons` | incident_id **FK**, weapon_id **FK**, quantity | PK (incident_id, weapon_id) |
| `headlines` | title, embedding | PK title |
| `articles` | article_id, source_name, published_date, title **FK**, report_text, url, archived_at | PK article_id · CK (source_name, published_date, title) |
| `article_incidents` | article_id **FK**, incident_id **FK** | PK (article_id, incident_id) |
| `etl_jobs` | job_id, source, file_name, started_at, finished_at, rows_read, rows_loaded, rows_rejected, status, notes | PK job_id |
| `admin_log` | log_id, at, user_id, email, action, table_name, requested, changed, details | PK log_id |
| `query_stats_snapshots` | taken_at, fn, calls, total_ms, max_ms | PK (taken_at, fn) |

`regions` to `incident_weapons` come from the ER document, with `regions` split out of LOCATION. `headlines`, `articles` and `article_incidents` replace the ER document's OSINT_REPORT (section 5). `etl_jobs`, `admin_log` and `query_stats_snapshots` support the ETL (Phase 2) and the admin console (Phase 5).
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
- **FDs:** `location_id → name, region_id, geom, geo_precision`, and `(name, region_id) → location_id, …`
- **Checked on the data:** 160 place names occur in two or more oblasts (for example several villages with the same name). So `name` alone is **not** a key, while `(name, region_id)` is, and is enforced.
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
| `regions` | BCNF | three candidate keys |
| `locations` | BCNF | after the `regions` split. The ER version was only 2NF (`region → country`) |
| `incidents` | BCNF | `description` is derived display text (cross-table redundancy, accepted) |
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
