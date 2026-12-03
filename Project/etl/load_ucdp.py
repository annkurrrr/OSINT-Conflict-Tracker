"""Load REAL conflict data into the Supabase database (ETL, first source).

Sources (both open, no account needed):
  * UCDP Georeferenced Event Dataset (GED) 26.1, Uppsala Conflict Data Program, CC BY 4.0
    https://ucdp.uu.se/downloads/ged/ged261-csv.zip
  * geoBoundaries ADM1 polygons (first-level regions) of every country with
    events, fetched by etl/fetch_boundaries.py (licence per country in meta.json)
    https://www.geoboundaries.org/

What it does, in ONE transaction (a failure changes nothing):
  1. Removes all existing rows (including the synthetic demo seed). Headline
     vectors already computed are kept for headlines that are loaded again,
     so etl/embed_reports.py only has to embed new headlines.
  2. Loads the countries and their region polygons.
  3. Loads the events of every country in the chosen date window, keeping only
     events that are well located (UCDP where_prec <= 3) and well dated
     (date_prec <= 3), with their UCDP conflict.
  4. Assigns each location to a region with a SPATIAL JOIN: a region of the
     event's own country (or of a territory UCDP records under it, see
     etl/countries.py) whose polygon covers the point, else the nearest such
     region within 30 km, else any loaded region that covers the point.
     The incident's country is the country of that region.
  5. Adds casualties (UCDP deaths), the source articles, and weapon links
     where a headline names a known weapon. Articles are stored once each
     (headlines -> articles -> article_incidents, see 010_articles_bcnf.sql):
     UCDP often cites the same article for several events.
  6. Refreshes the map shapes (region_shapes, country_shapes) and writes one
     row to etl_jobs.

Usage (from the repo root):
  etl/.venv/bin/python etl/fetch_boundaries.py --out data/boundaries
  export DATABASE_URL='postgresql://postgres:<password>@db.<ref>.supabase.co:5432/postgres'
  etl/.venv/bin/python etl/load_ucdp.py --ged path/to/ged261-csv.zip \
      --boundaries-dir data/boundaries [--countries UKR,RUS] [--dry-run]
"""

import argparse
import csv
import io
import json
import os
import re
import sys
import zipfile
from datetime import date

import psycopg2
from psycopg2.extras import execute_values

from countries import ISO_NAME, UCDP_ISO

SOURCE_LABEL = 'UCDP GED 26.1'

# Regions skipped in a country's file because another country's file has them
# and UCDP records their events there: Crimea and Sevastopol are in the
# Ukraine file (UCDP codes events there as Ukraine).
SKIP_REGIONS = {'RUS': re.compile(r'crimea|sevastopol|krym', re.I)}

# geoBoundaries spellings -> spellings used in the app (per country).
REGION_NAME_FIXES = {
    'UKR': {
        'Odessa Oblast': 'Odesa Oblast',
        'Zaporizhia Oblast': 'Zaporizhzhia Oblast',
        'Kyiv': 'Kyiv City',
        'Sevastopol': 'Sevastopol City',
    },
}

# Event type from words in the source headlines, checked in this order.
# UCDP has no attack-type field, so this is an inference and the incident
# description says so.
TYPE_RULES = [
    ('Missile strike', re.compile(r'\b(missiles?|iskander|kalibr|kinzhal|kh-\d+|ballistic|cruise)\b')),
    ('Drone strike', re.compile(r'\b(drones?|uavs?|shaheds?|geran|lancet|kamikaze|bayraktars?|tb2)\b')),
    # Bombs that are not dropped from the air: IEDs, car / suicide bombs, mines.
    # Checked before Airstrike, whose bare "bomb(ing)" words would take them.
    ('Explosive attack', re.compile(
        r'\b(ieds?|improvised explosives?|explosive devices?|roadside bombs?|car[- ]bomb\w*'
        r'|suicide (?:bomb\w*|attacks?|blasts?|vests?)|bomb (?:attacks?|blasts?|explosions?)'
        r'|land ?mines?|mine (?:blasts?|explosions?)|(?:twin|truck|motorcycle) bomb\w*|grenade attacks?)\b')),
    ('Airstrike', re.compile(r'\b(air ?strikes?|air raids?|aerial bombs?|guided bombs?|glide bombs?|kabs?|bombing|bombed|bombs?)\b')),
    ('Shelling', re.compile(r'\b(shell|shells|shelling|shelled|artillery|mortars?|rockets?|mlrs|grad|smerch|uragan|howitzers?|himars)\b')),
]

# Weapon reference data: approximate public specifications (not from UCDP).
# A weapon is linked to an incident only when a headline names it, and the
# quantity is left NULL because the sources do not give one.
WEAPONS = [
    ('Shahed-136 / Geran-2', 'Loitering munition', 'Iran', 2000, r'shaheds?|geran'),
    ('Lancet', 'Loitering munition', 'Russia', 40, r'lancet'),
    ('Kh-101', 'Cruise missile', 'Russia', 2800, r'kh-101'),
    ('Kalibr', 'Cruise missile', 'Russia', 1500, r'kalibr'),
    ('Iskander-M', 'Ballistic missile', 'Russia', 500, r'iskander'),
    ('Kinzhal', 'Air-launched ballistic missile', 'Russia', 2000, r'kinzhal'),
    ('Kh-22', 'Cruise missile', 'Soviet Union', 600, r'kh-22'),
    ('S-300', 'Surface-to-air missile', 'Soviet Union', 150, r's-300'),
    ('KAB guided bomb', 'Guided glide bomb', 'Russia', 60, r'kabs?|guided (?:aerial )?bombs?|glide bombs?'),
    ('BM-21 Grad', 'Multiple rocket launcher', 'Soviet Union', 40, r'grad'),
    ('BM-30 Smerch', 'Multiple rocket launcher', 'Soviet Union', 90, r'smerch'),
    ('BM-27 Uragan', 'Multiple rocket launcher', 'Soviet Union', 35, r'uragan'),
    ('TOS-1', 'Thermobaric rocket launcher', 'Soviet Union', 6, r'tos-1'),
    ('HIMARS', 'Multiple rocket launcher', 'United States', 80, r'himars'),
    ('ATACMS', 'Ballistic missile', 'United States', 300, r'atacms'),
    ('Storm Shadow', 'Cruise missile', 'United Kingdom / France', 250, r'storm shadow'),
    ('Bayraktar TB2', 'Unmanned combat aerial vehicle', 'Turkey', 150, r'bayraktars?|tb2'),
]
WEAPON_PATTERNS = [(name, re.compile(r'\b(?:' + pat + r')\b')) for name, _c, _o, _r, pat in WEAPONS]

MAX_REPORTS_PER_EVENT = 5


def parse_args():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument('--ged', required=True, help='UCDP GED csv zip (ged261-csv.zip)')
    p.add_argument('--boundaries-dir', required=True,
                   help='folder written by etl/fetch_boundaries.py (<ISO>.geojson files and meta.json)')
    p.add_argument('--countries', help='load only these countries: comma-separated ISO codes of the UCDP '
                                       'country (default: every country)')
    p.add_argument('--date-from', default='2022-01-01')
    p.add_argument('--date-to', default='2025-12-31')
    p.add_argument('--max-where-prec', type=int, default=3, help='1 exact, 2 within 25 km, 3 district (default 3)')
    p.add_argument('--max-date-prec', type=int, default=3, help='1 exact day, 2 within days, 3 within a week (default 3)')
    p.add_argument('--dry-run', action='store_true', help='do everything, then roll back')
    return p.parse_args()


def to_int(value):
    return int(value) if value not in (None, '') else 0


# "Rocket attack/strike" in Ukrainian reporting (from "raketnyi udar") almost
# always means a missile strike: 'rocket attack on Chernihiv/Kyiv/Odesa'.
# Rockets fired by multiple-launch systems name the system and stay Shelling.
# Elsewhere (Gaza, Lebanon, Iraq) a rocket attack is unguided rocket fire,
# so the rule applies to events of conflicts involving Ukraine only.
ROCKET_ATTACK = re.compile(r'\brocket (?:attacks?|strikes?)\b')
MLRS = re.compile(r'\b(?:mlrs|grad|smerch|uragan|tornado|himars|vilkha|multiple rocket|rocket launchers?)\b')


def classify(headlines, type_of_violence, ukraine_war=False):
    """Each headline of the event votes for the first type it matches; most votes wins.

    Ties go to the type listed first in TYPE_RULES. With no keyword at all, fall
    back to UCDP's own category (3 = one-sided violence against civilians).
    In the Russia-Ukraine war a "rocket attack/strike" with no launcher named
    votes Missile strike.
    """
    votes = {}
    for headline in headlines.lower().split(';'):
        if ukraine_war and ROCKET_ATTACK.search(headline) and not MLRS.search(headline):
            votes['Missile strike'] = votes.get('Missile strike', 0) + 1
            continue
        for event_type, pattern in TYPE_RULES:
            if pattern.search(headline):
                votes[event_type] = votes.get(event_type, 0) + 1
                break
    if votes:
        order = [t for t, _p in TYPE_RULES]
        return max(votes, key=lambda t: (votes[t], -order.index(t)))
    return 'Violence against civilians' if type_of_violence == '3' else 'Battle'


def tier(event_clarity, n_sources):
    # A = confirmed by 2+ sources, B = one reliable source, C = low clarity / unconfirmed.
    if event_clarity != '1':
        return 'C'
    return 'A' if n_sources >= 2 else 'B'


def parse_reports(source_article):
    """'"Office,2024-01-02,Headline";"Office2,..."' -> [(office, date|None, headline)]."""
    out = []
    # A few records outside Ukraine have line breaks inside a field; they
    # are only layout, so they become spaces.
    source_article = re.sub(r'[\r\n]+', ' ', source_article)
    for item in next(csv.reader([source_article], delimiter=';', quotechar='"'), []):
        parts = item.split(',', 2)
        if len(parts) < 3 or not parts[2].strip():
            continue
        office, raw_date, headline = (s.strip() for s in parts)
        try:
            published = date.fromisoformat(raw_date[:10])
        except ValueError:
            published = None
        out.append((office[:200] or 'Unknown source', published, headline[:500]))
        if len(out) == MAX_REPORTS_PER_EVENT:
            break
    return out


def read_events(args, ucdp_codes):
    """Events of the given UCDP countries (all when ucdp_codes is None) in the window.

    Returns (csv name, rows read, rows kept, rejected counts, [(row, date)]).
    """
    csv.field_size_limit(10_000_000)
    z = zipfile.ZipFile(args.ged)
    name = next(i.filename for i in z.infolist() if i.filename.lower().endswith('.csv'))
    d_from, d_to = date.fromisoformat(args.date_from), date.fromisoformat(args.date_to)
    read = kept = 0
    rejected = {'outside date window': 0, 'imprecise location': 0, 'imprecise date': 0,
                'country not in etl/countries.py': 0}
    unknown = {}
    events = []
    with z.open(name) as fh:
        for r in csv.DictReader(io.TextIOWrapper(fh, encoding='utf-8', newline='')):
            code = int(r['country_id'])
            if ucdp_codes is not None and code not in ucdp_codes:
                continue
            read += 1
            event_date = date.fromisoformat(r['date_start'][:10])
            if not d_from <= event_date <= d_to:
                rejected['outside date window'] += 1
                continue
            if int(r['where_prec']) > args.max_where_prec:
                rejected['imprecise location'] += 1
                continue
            if int(r['date_prec']) > args.max_date_prec:
                rejected['imprecise date'] += 1
                continue
            if code not in UCDP_ISO:
                rejected['country not in etl/countries.py'] += 1
                unknown[r['country']] = unknown.get(r['country'], 0) + 1
                continue
            kept += 1
            events.append((r, event_date))
    if unknown:
        print(f'WARNING: events skipped, country missing from etl/countries.py: {unknown}')
    return name, read, kept, rejected, events


def read_boundaries(folder, isos):
    """{iso: [(region name, iso_code, geometry json)]} plus geoBoundaries metadata."""
    with open(os.path.join(folder, 'meta.json'), encoding='utf-8') as fh:
        meta = json.load(fh)
    missing = [iso for iso in isos if iso not in meta or not os.path.exists(os.path.join(folder, f'{iso}.geojson'))]
    if missing:
        sys.exit(f'No boundaries for {", ".join(missing)} in {folder}: run etl/fetch_boundaries.py first.')
    regions = {}
    for iso in isos:
        with open(os.path.join(folder, f'{iso}.geojson'), encoding='utf-8') as fh:
            features = json.load(fh)['features']
        merged = {}      # name -> [iso_code, [polygons]]: a name listed twice is one region in parts
        for f in features:
            name = (f['properties'].get('shapeName') or '').strip()
            if not name or (iso in SKIP_REGIONS and SKIP_REGIONS[iso].search(name)):
                continue
            name = REGION_NAME_FIXES.get(iso, {}).get(name, name)
            g = f['geometry']
            polys = [g['coordinates']] if g['type'] == 'Polygon' else g['coordinates']
            code = (f['properties'].get('shapeISO') or '').strip() or None
            entry = merged.setdefault(name, [code, []])
            if entry[0] != code:
                entry[0] = None
            entry[1].extend(polys)
        regions[iso] = [(name, code, json.dumps({'type': 'MultiPolygon', 'coordinates': polys}))
                        for name, (code, polys) in merged.items()]
    # A region code must be unique: drop codes that are missing or repeated.
    seen = {}
    for rows in regions.values():
        for _n, code, _g in rows:
            if code:
                seen[code] = seen.get(code, 0) + 1
    for iso, rows in regions.items():
        regions[iso] = [(n, code if code and seen[code] == 1 else None, g) for n, code, g in rows]
    return regions, meta


def build_description(r):
    where = r['where_description'].strip() or r['where_coordinates']
    best, low, high = to_int(r['best']), to_int(r['low']), to_int(r['high'])
    deaths = f'UCDP best estimate {best} death{"s" if best != 1 else ""}'
    if low != best or (high and high != best):
        deaths += f' (low {low}, high {high})'
    return (f"{r['side_a']} vs {r['side_b']}. Location: {where}. {deaths}. "
            f"Event type inferred from source headlines.")


def main():
    args = parse_args()
    dsn = os.environ.get('DATABASE_URL')
    if not dsn:
        sys.exit('Set DATABASE_URL first (Supabase -> Connect -> Direct connection).')

    ucdp_codes = None
    if args.countries:
        wanted = {c.strip().upper() for c in args.countries.split(',') if c.strip()}
        ucdp_codes = {code for code, isos in UCDP_ISO.items() if isos[0] in wanted}
        if len(ucdp_codes) != len(wanted):
            sys.exit(f'--countries: unknown ISO code in {sorted(wanted)} (see etl/countries.py)')
    csv_name, read, kept, rejected, events = read_events(args, ucdp_codes)
    codes_seen = sorted({int(r['country_id']) for r, _d in events})
    isos = sorted({iso for code in codes_seen for iso in UCDP_ISO[code]})
    boundaries, meta = read_boundaries(args.boundaries_dir, isos)
    print(f'UCDP {csv_name}: {read} events read, {kept} kept in {len(codes_seen)} UCDP countries, '
          f'rejected {rejected}')
    print(f'boundaries: {len(isos)} countries, {sum(len(v) for v in boundaries.values())} regions')

    conn = psycopg2.connect(dsn, connect_timeout=20)
    started = None
    try:
        with conn.cursor() as cur:
            cur.execute('set search_path = public, extensions')
            cur.execute("set statement_timeout = '30min'")
            cur.execute('select now()')
            started = cur.fetchone()[0]
            # Keep the vectors of headlines that already have one (step 5 puts
            # them back), then empty every table.
            cur.execute('create temp table kept_embeddings on commit drop as '
                        'select title, embedding from headlines where embedding is not null')
            cur.execute('select count(*) from kept_embeddings')
            n_kept_vectors = cur.fetchone()[0]
            cur.execute('drop index if exists headlines_embedding_hnsw')
            cur.execute('truncate article_incidents, articles, headlines, incident_weapons, casualties, '
                        'incidents, conflicts, weapons, locations, regions, countries restart identity cascade')

            # 1. Countries, then their regions with polygons.
            country_ids = dict(execute_values(
                cur, 'insert into countries (name, iso_a3, continent, subregion) values %s '
                     'returning iso_a3, country_id',
                [(ISO_NAME[iso], iso, meta[iso].get('continent') or 'Unknown', meta[iso].get('subregion'))
                 for iso in isos], fetch=True))
            region_rows = [(name, country_ids[iso], code, geom)
                           for iso in isos for name, code, geom in boundaries[iso]]
            execute_values(cur,
                           'insert into regions (name, country_id, iso_code, boundary) values %s',
                           region_rows,
                           template="(%s, %s, %s, "
                                    "ST_Multi(ST_CollectionExtract(ST_MakeValid("
                                    "ST_SetSRID(ST_GeomFromGeoJSON(%s), 4326)), 3))::geography)",
                           page_size=50)

            # 2. Weapons reference list and the UCDP conflicts.
            weapon_ids = dict(execute_values(
                cur, 'insert into weapons (name, category, origin_country, range_km) values %s '
                     'returning name, weapon_id',
                [w[:4] for w in WEAPONS], fetch=True))
            conflicts = {}
            for r, _d in events:
                cid = int(r['conflict_new_id'])
                conflicts.setdefault(cid, (r['conflict_name'].strip()[:300], int(r['type_of_violence'])))
            execute_values(cur, 'insert into conflicts (conflict_id, name, violence_type) values %s',
                           [(cid, n, t) for cid, (n, t) in sorted(conflicts.items())], page_size=1000)

            # 3. Locations, with the region found by a spatial join.
            loc_input = {}         # (name, lat, lon) -> (best precision, candidate ISO codes)
            for r, _d in events:
                key = (r['where_coordinates'][:200], float(r['latitude']), float(r['longitude']))
                prec = int(r['where_prec'])
                old = loc_input.get(key)
                loc_input[key] = (min(prec, old[0]) if old else prec,
                                  old[1] if old else UCDP_ISO[int(r['country_id'])])
            loc_rows = execute_values(cur, """
                insert into locations (name, region_id, geom, geo_precision)
                select v.name, reg.region_id, v.g, v.prec
                  from (select t.n as name, t.prec, t.isos,
                               ST_SetSRID(ST_MakePoint(t.lon, t.lat), 4326)::geography as g
                          from (values %s) as t(n, lat, lon, prec, isos)) v
                  cross join lateral (
                    select coalesce(
                      (select r.region_id from regions r join countries c on c.country_id = r.country_id
                        where c.iso_a3 = any (v.isos) and ST_Covers(r.boundary, v.g)
                        order by ST_Area(r.boundary) limit 1),
                      (select r.region_id from regions r join countries c on c.country_id = r.country_id
                        where c.iso_a3 = any (v.isos) and ST_DWithin(r.boundary, v.g, 30000)
                        order by ST_Distance(r.boundary, v.g) limit 1),
                      (select r.region_id from regions r
                        where ST_Covers(r.boundary, v.g)
                        order by ST_Area(r.boundary) limit 1)) as region_id) reg
                 where reg.region_id is not null
                returning location_id, name, ST_Y(geom::geometry), ST_X(geom::geometry)""",
                [(n, lat, lon, prec, list(cands)) for (n, lat, lon), (prec, cands) in loc_input.items()],
                template='(%s, %s::float8, %s::float8, %s::smallint, %s::text[])', fetch=True, page_size=500)
            loc_ids = {(name, lat, lon): lid for lid, name, lat, lon in loc_rows}
            print(f'locations: {len(loc_ids)} placed in a region, '
                  f'{len(loc_input) - len(loc_ids)} outside every region (> 30 km away)')
            # Keep the countries where an event happened (all their regions).
            cur.execute('delete from regions r where not exists ('
                        '  select 1 from locations l join regions x on x.region_id = l.region_id'
                        '   where x.country_id = r.country_id)')
            cur.execute('delete from countries c where not exists '
                        '(select 1 from regions r where r.country_id = c.country_id)')
            cur.execute('select count(*), (select count(*) from regions) from countries')
            n_countries, n_regions = cur.fetchone()
            print(f'countries: {n_countries}, regions: {n_regions}')

            # 4. Incidents.
            inc_rows, outside = [], 0
            by_iso = {}
            for r, event_date in events:
                key = (r['where_coordinates'][:200], float(r['latitude']), float(r['longitude']))
                lid = loc_ids.get(key)
                if lid is None:
                    outside += 1
                    continue
                ukraine_war = 'Ukraine' in r['conflict_name']
                inc_rows.append((lid, event_date,
                                 classify(r['source_headline'], r['type_of_violence'], ukraine_war),
                                 build_description(r), SOURCE_LABEL,
                                 tier(r['event_clarity'], to_int(r['number_of_sources'])), r['id'],
                                 int(r['conflict_new_id'])))
            inc_ids = dict((ext, iid) for iid, ext in execute_values(
                cur, 'insert into incidents (location_id, event_date, event_type, description, source, '
                     'verification_tier, external_id, conflict_id) values %s returning incident_id, external_id',
                inc_rows, fetch=True, page_size=1000))
            rejected['location outside every region'] = outside
            print(f'incidents: {len(inc_ids)}')

            # 5. Casualties, reports and weapon links.
            cas_rows, rep_rows, link_rows = [], [], []
            for r, _d in events:
                iid = inc_ids.get(r['id'])
                if iid is None:
                    continue
                cas_rows.append((iid, to_int(r['best']), None, to_int(r['deaths_civilians']),
                                 to_int(r['deaths_a']) + to_int(r['deaths_b']), f'{SOURCE_LABEL} (best estimate)'))
                for office, published, headline in parse_reports(r['source_article']):
                    rep_rows.append((iid, office, published, headline))
                text = r['source_headline'].lower()
                for wname, pattern in WEAPON_PATTERNS:
                    if pattern.search(text):
                        link_rows.append((iid, weapon_ids[wname]))
            execute_values(cur, 'insert into casualties (incident_id, killed, injured, civilian_count, '
                                'military_count, reported_by) values %s', cas_rows, page_size=2000)
            # Each headline once, each article (source, date, headline) once, then
            # one link per (article, incident). A NULL date is a value of its own
            # in the article key (UNIQUE NULLS NOT DISTINCT), so it is keyed the same here.
            titles = sorted({title for _iid, _office, _published, title in rep_rows})
            execute_values(cur, 'insert into headlines (title) values %s',
                           [(t,) for t in titles], page_size=2000)
            cur.execute('update headlines h set embedding = k.embedding '
                        'from kept_embeddings k where k.title = h.title')
            reused = cur.rowcount
            article_keys = sorted({(office, published, title) for _iid, office, published, title in rep_rows},
                                  key=lambda k: (k[0], k[1] or date.min, k[2]))
            article_ids = {}
            for aid, office, published, title in execute_values(
                    cur, 'insert into articles (source_name, published_date, title) values %s '
                         'returning article_id, source_name, published_date, title',
                    article_keys, fetch=True, page_size=2000):
                article_ids[(office, published, title)] = aid
            links = sorted({(article_ids[(office, published, title)], iid)
                            for iid, office, published, title in rep_rows})
            execute_values(cur, 'insert into article_incidents (article_id, incident_id) values %s',
                           links, page_size=2000)
            execute_values(cur, 'insert into incident_weapons (incident_id, weapon_id) values %s '
                                'on conflict do nothing', link_rows, page_size=2000)
            print(f'casualties: {len(cas_rows)}, report mentions: {len(rep_rows)} -> headlines: {len(titles)} '
                  f'({reused} reuse a stored vector of {n_kept_vectors}), articles: {len(article_ids)}, '
                  f'article links: {len(links)}, weapon links: {len(link_rows)}')

            # 6. Vector index (over the reused vectors; embed_reports.py rebuilds
            #    it after adding the rest) and the ready-to-draw map shapes.
            cur.execute('set local max_parallel_maintenance_workers = 0')
            cur.execute("set local maintenance_work_mem = '96MB'")
            cur.execute('create index headlines_embedding_hnsw on headlines '
                        'using hnsw (embedding halfvec_cosine_ops)')
            cur.execute('refresh materialized view region_shapes')
            cur.execute('refresh materialized view country_shapes')

            cur.execute('select c.iso_a3, count(*) from incidents i join locations l using (location_id) '
                        'join regions r using (region_id) join countries c using (country_id) '
                        'group by 1 order by 2 desc')
            by_iso = cur.fetchall()
            notes = (f'{SOURCE_LABEL}, {len(by_iso)} countries, {args.date_from}..{args.date_to}, '
                     f'where_prec<={args.max_where_prec}, '
                     f'date_prec<={args.max_date_prec}. Rejected: '
                     + ', '.join(f'{k} {v}' for k, v in rejected.items())
                     + '. Kept: ' + ', '.join(f'{c} {n}' for c, n in by_iso))
            cur.execute("insert into etl_jobs (source, file_name, started_at, finished_at, rows_read, rows_loaded, "
                        "rows_rejected, status, notes) values (%s, %s, %s, now(), %s, %s, %s, 'done', %s)",
                        (SOURCE_LABEL, csv_name, started, read, len(inc_ids), read - len(inc_ids), notes))

            cur.execute('select event_type, count(*) from incidents group by 1 order by 2 desc')
            print('event types:', cur.fetchall())
            print('incidents per country:', by_iso)

        if args.dry_run:
            conn.rollback()
            print('DRY RUN: rolled back, nothing changed.')
        else:
            conn.commit()
            conn.autocommit = True
            # VACUUM marks the new pages all-visible, so the map functions can
            # read the covering indexes alone (012_world_perf.sql); it also
            # refreshes the planner statistics. It cannot run in a transaction.
            with conn.cursor() as cur:
                for table in ('countries', 'regions', 'locations', 'conflicts', 'incidents', 'casualties',
                              'weapons', 'incident_weapons', 'headlines', 'articles', 'article_incidents'):
                    cur.execute(f'vacuum (analyze) public.{table}')
            print('Committed.')
    except Exception as exc:
        conn.rollback()
        conn.autocommit = True
        with conn.cursor() as cur:
            cur.execute("insert into etl_jobs (source, file_name, started_at, finished_at, status, notes) "
                        "values (%s, %s, coalesce(%s, now()), now(), 'failed', %s)",
                        (SOURCE_LABEL, csv_name, started, str(exc)[:1000]))
        raise
    finally:
        conn.close()


if __name__ == '__main__':
    main()
