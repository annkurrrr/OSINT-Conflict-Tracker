"""Load REAL conflict data into the Supabase database (Phase 2 ETL, first source).

Sources (both open, no account needed):
  * UCDP Georeferenced Event Dataset (GED) 26.1, Uppsala Conflict Data Program, CC BY 4.0
    https://ucdp.uu.se/downloads/ged/ged261-csv.zip
  * geoBoundaries Ukraine ADM1 (oblast polygons), from OpenStreetMap, ODbL 1.0
    https://www.geoboundaries.org/api/current/gbOpen/UKR/ADM1/

What it does, in ONE transaction (a failure changes nothing):
  1. Removes all existing rows (including the synthetic demo seed).
  2. Loads the 27 region polygons into regions.boundary.
  3. Loads Ukraine events in the chosen date window, keeping only events that
     are well located (UCDP where_prec <= 3) and well dated (date_prec <= 3).
     With --extra-boundaries it also loads the same war's events in other
     countries (UCDP records strikes in Russia and one in Poland under the
     "Russia - Ukraine" conflict), with those countries' region polygons.
  4. Assigns each location to a region with a SPATIAL JOIN: the region of the
     event's own country whose polygon covers the point, else the nearest
     region of that country within 30 km.
  5. Adds casualties (UCDP deaths), the source articles, and weapon links
     where a headline names a known weapon. Articles are stored once each
     (headlines -> articles -> article_incidents, see 010_articles_bcnf.sql):
     UCDP often cites the same article for several events.
  6. Writes one row to etl_jobs.

Usage (from the repo root):
  export DATABASE_URL='postgresql://postgres:<password>@db.<ref>.supabase.co:5432/postgres'
  etl/.venv/bin/python etl/load_ucdp.py --ged path/to/ged261-csv.zip \
      --boundaries path/to/geoBoundaries-UKR-ADM1_simplified.geojson \
      [--extra-boundaries Russia=path/to/RUS-ADM1.geojson --extra-boundaries Poland=path/to/POL-ADM1.geojson] \
      [--dry-run]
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

SOURCE_LABEL = 'UCDP GED 26.1'

# UCDP country name -> the name stored in regions.country.
UCDP_COUNTRY = {'Ukraine': 'Ukraine', 'Russia (Soviet Union)': 'Russia', 'Poland': 'Poland'}
# Polygons never loaded for a country other than Ukraine: UCDP records events
# in Crimea under Ukraine, and the Ukraine file already has these regions.
SKIP_EXTRA_REGIONS = re.compile(r'crimea|sevastopol', re.I)

# geoBoundaries spellings -> spellings used in the app.
REGION_NAME_FIXES = {
    'Odessa Oblast': 'Odesa Oblast',
    'Zaporizhia Oblast': 'Zaporizhzhia Oblast',
    'Kyiv': 'Kyiv City',
    'Sevastopol': 'Sevastopol City',
}

# Event type from words in the source headlines, checked in this order.
# UCDP has no attack-type field, so this is an inference and the incident
# description says so.
TYPE_RULES = [
    ('Missile strike', re.compile(r'\b(missiles?|iskander|kalibr|kinzhal|kh-\d+|ballistic|cruise)\b')),
    ('Drone strike', re.compile(r'\b(drones?|uavs?|shaheds?|geran|lancet|kamikaze)\b')),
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
]
WEAPON_PATTERNS = [(name, re.compile(r'\b(?:' + pat + r')\b')) for name, _c, _o, _r, pat in WEAPONS]

MAX_REPORTS_PER_EVENT = 5


def parse_args():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument('--ged', required=True, help='UCDP GED csv zip (ged261-csv.zip)')
    p.add_argument('--boundaries', required=True, help='geoBoundaries UKR ADM1 GeoJSON')
    p.add_argument('--extra-boundaries', action='append', default=[], metavar='COUNTRY=FILE',
                   help='also load this war\'s events in another country, with its geoBoundaries ADM1 '
                        'GeoJSON, e.g. Russia=RUS-ADM1.geojson (repeatable). Countries: '
                        + ', '.join(c for c in UCDP_COUNTRY.values() if c != 'Ukraine'))
    p.add_argument('--date-from', default='2022-02-24', help='first event date (default: start of the full-scale invasion)')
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
ROCKET_ATTACK = re.compile(r'\brocket (?:attacks?|strikes?)\b')
MLRS = re.compile(r'\b(?:mlrs|grad|smerch|uragan|tornado|himars|vilkha|multiple rocket|rocket launchers?)\b')


def classify(headlines, type_of_violence):
    """Each headline of the event votes for the first type it matches; most votes wins.

    Ties go to the type listed first in TYPE_RULES. With no keyword at all, fall
    back to UCDP's own category (3 = one-sided violence against civilians).
    A "rocket attack/strike" with no launcher named votes Missile strike.
    """
    votes = {}
    for headline in headlines.lower().split(';'):
        if ROCKET_ATTACK.search(headline) and not MLRS.search(headline):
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


def extra_countries(args):
    """--extra-boundaries values -> {country: path}."""
    out = {}
    for item in args.extra_boundaries:
        country, sep, path = item.partition('=')
        if not sep or country not in UCDP_COUNTRY.values() or country == 'Ukraine':
            sys.exit(f'--extra-boundaries expects COUNTRY=FILE with COUNTRY one of '
                     f'{", ".join(c for c in UCDP_COUNTRY.values() if c != "Ukraine")}; got {item!r}')
        out[country] = path
    return out


def read_events(args, countries=('Ukraine',)):
    """Events of the chosen countries; outside Ukraine only those of a conflict with Ukraine.

    Each kept row gets '_country' (the name used in regions.country).
    """
    csv.field_size_limit(10_000_000)
    z = zipfile.ZipFile(args.ged)
    name = next(i.filename for i in z.infolist() if i.filename.lower().endswith('.csv'))
    d_from, d_to = date.fromisoformat(args.date_from), date.fromisoformat(args.date_to)
    read = kept = 0
    rejected = {'outside date window': 0, 'imprecise location': 0, 'imprecise date': 0}
    events = []
    with z.open(name) as fh:
        for r in csv.DictReader(io.TextIOWrapper(fh, encoding='utf-8', newline='')):
            country = UCDP_COUNTRY.get(r['country'])
            if country not in countries:
                continue
            if country != 'Ukraine' and 'Ukraine' not in r['conflict_name']:
                continue
            r['_country'] = country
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
            kept += 1
            events.append((r, event_date))
    return name, read, kept, rejected, events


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

    extras = extra_countries(args)
    boundary_files = [('Ukraine', args.boundaries)] + sorted(extras.items())
    features = []          # (country, feature)
    for country, path in boundary_files:
        with open(path, encoding='utf-8') as fh:
            for f in json.load(fh)['features']:
                if country != 'Ukraine' and SKIP_EXTRA_REGIONS.search(f['properties']['shapeName']):
                    continue
                features.append((country, f))
    countries = tuple(c for c, _p in boundary_files)
    csv_name, read, kept, rejected, events = read_events(args, countries)
    by_country = {}
    for r, _d in events:
        by_country[r['_country']] = by_country.get(r['_country'], 0) + 1
    print(f'UCDP {csv_name}: {read} events read ({", ".join(countries)}), {kept} kept {by_country}, '
          f'rejected {rejected}')

    conn = psycopg2.connect(dsn, connect_timeout=20)
    started = None
    try:
        with conn.cursor() as cur:
            cur.execute('set search_path = public, extensions')
            cur.execute('select now()')
            started = cur.fetchone()[0]
            cur.execute('truncate article_incidents, articles, headlines, incident_weapons, casualties, '
                        'incidents, weapons, locations, regions restart identity cascade')

            # 1. Regions with their polygons (all of Ukraine's; for other
            #    countries only those that receive an event, see step 3).
            region_rows = [(REGION_NAME_FIXES.get(f['properties']['shapeName'], f['properties']['shapeName']),
                            country, f['properties']['shapeISO'] or None, json.dumps(f['geometry']))
                           for country, f in features]
            execute_values(cur,
                           'insert into regions (name, country, iso_code, boundary) values %s',
                           region_rows,
                           template="(%s, %s, %s, "
                                    "ST_Multi(ST_SetSRID(ST_GeomFromGeoJSON(%s), 4326))::geography)")

            # 2. Weapons reference list.
            weapon_ids = dict(execute_values(
                cur, 'insert into weapons (name, category, origin_country, range_km) values %s '
                     'returning name, weapon_id',
                [w[:4] for w in WEAPONS], fetch=True))

            # 3. Locations, with the region found by a spatial join.
            loc_input = {}         # (name, lat, lon) -> (best precision, country)
            for r, _d in events:
                key = (r['where_coordinates'][:200], float(r['latitude']), float(r['longitude']))
                prec = int(r['where_prec'])
                old = loc_input.get(key)
                loc_input[key] = (min(prec, old[0]) if old else prec, old[1] if old else r['_country'])
            loc_rows = execute_values(cur, """
                insert into locations (name, region_id, geom, geo_precision)
                select v.name, reg.region_id, v.g, v.prec
                  from (select t.n as name, t.prec, t.country,
                               ST_SetSRID(ST_MakePoint(t.lon, t.lat), 4326)::geography as g
                          from (values %s) as t(n, lat, lon, prec, country)) v
                  cross join lateral (
                    select coalesce(
                      (select r.region_id from regions r
                        where r.country = v.country and ST_Covers(r.boundary, v.g)
                        order by ST_Area(r.boundary) limit 1),
                      (select r.region_id from regions r
                        where r.country = v.country and ST_DWithin(r.boundary, v.g, 30000)
                        order by ST_Distance(r.boundary, v.g) limit 1)) as region_id) reg
                 where reg.region_id is not null
                returning location_id, name, ST_Y(geom::geometry), ST_X(geom::geometry)""",
                [(n, lat, lon, prec, country) for (n, lat, lon), (prec, country) in loc_input.items()],
                template='(%s, %s::float8, %s::float8, %s::smallint, %s)', fetch=True, page_size=500)
            loc_ids = {(name, lat, lon): lid for lid, name, lat, lon in loc_rows}
            print(f'locations: {len(loc_ids)} placed in a region, '
                  f'{len(loc_input) - len(loc_ids)} outside every region (> 30 km away)')
            # Keep other countries' regions only where an event happened.
            cur.execute("delete from regions r where r.country <> 'Ukraine' "
                        "and not exists (select 1 from locations l where l.region_id = r.region_id)")
            cur.execute('select country, count(*) from regions group by 1 order by 2 desc')
            print('regions:', cur.fetchall())

            # 4. Incidents.
            inc_rows, outside = [], 0
            for r, event_date in events:
                key = (r['where_coordinates'][:200], float(r['latitude']), float(r['longitude']))
                lid = loc_ids.get(key)
                if lid is None:
                    outside += 1
                    continue
                inc_rows.append((lid, event_date, classify(r['source_headline'], r['type_of_violence']),
                                 build_description(r), SOURCE_LABEL,
                                 tier(r['event_clarity'], to_int(r['number_of_sources'])), r['id']))
            inc_ids = dict((ext, iid) for iid, ext in execute_values(
                cur, 'insert into incidents (location_id, event_date, event_type, description, source, '
                     'verification_tier, external_id) values %s returning incident_id, external_id',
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
            print(f'casualties: {len(cas_rows)}, report mentions: {len(rep_rows)} -> headlines: {len(titles)}, '
                  f'articles: {len(article_ids)}, article links: {len(links)}, weapon links: {len(link_rows)}')

            notes = (f'{SOURCE_LABEL}, {"+".join(countries)}, {args.date_from}..{args.date_to}, '
                     f'where_prec<={args.max_where_prec}, '
                     f'date_prec<={args.max_date_prec}. Rejected: '
                     + ', '.join(f'{k} {v}' for k, v in rejected.items())
                     + '. Kept: ' + ', '.join(f'{c} {n}' for c, n in sorted(by_country.items())))
            cur.execute("insert into etl_jobs (source, file_name, started_at, finished_at, rows_read, rows_loaded, "
                        "rows_rejected, status, notes) values (%s, %s, %s, now(), %s, %s, %s, 'done', %s)",
                        (SOURCE_LABEL, csv_name, started, read, len(inc_ids), read - len(inc_ids), notes))

            cur.execute('select event_type, count(*) from incidents group by 1 order by 2 desc')
            print('event types:', cur.fetchall())

        if args.dry_run:
            conn.rollback()
            print('DRY RUN: rolled back, nothing changed.')
        else:
            conn.commit()
            conn.autocommit = True
            with conn.cursor() as cur:
                cur.execute('analyze')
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
