"""Generate seed/seed.sql: SYNTHETIC demo data for the Phase 0 demo.

City names and coordinates are real; every incident, casualty figure and
report is made up for the demo. Sources carry a "(sample)" suffix and report
URLs point at example.org, so nothing can be mistaken for real data.
Real data arrives with the Python ETL in Phase 2.

Usage:  python3 seed/generate_seed.py      (rewrites seed/seed.sql)
The random seed is fixed, so the output is the same every run.
"""

import random
from datetime import date, timedelta
from pathlib import Path

RNG = random.Random(20261116)
N_INCIDENTS = 160
DATE_FROM = date(2024, 1, 1)
DATE_TO = date(2026, 9, 30)

# (name, iso_a3, continent, subregion)
COUNTRIES = [("Ukraine", "UKR", "Europe", "Eastern Europe")]

# (region, country)
REGIONS = [
    ("Kyiv City", "Ukraine"),
    ("Kharkiv Oblast", "Ukraine"),
    ("Odesa Oblast", "Ukraine"),
    ("Dnipropetrovsk Oblast", "Ukraine"),
    ("Zaporizhzhia Oblast", "Ukraine"),
    ("Mykolaiv Oblast", "Ukraine"),
    ("Kherson Oblast", "Ukraine"),
    ("Lviv Oblast", "Ukraine"),
    ("Sumy Oblast", "Ukraine"),
    ("Chernihiv Oblast", "Ukraine"),
    ("Donetsk Oblast", "Ukraine"),
    ("Poltava Oblast", "Ukraine"),
    ("Zhytomyr Oblast", "Ukraine"),
    ("Vinnytsia Oblast", "Ukraine"),
]

# (name, region, lat, lon, zone)  zone: "front" = near the front line, "rear" = far from it
LOCATIONS = [
    ("Kyiv", "Kyiv City", 50.4501, 30.5234, "rear"),
    ("Kharkiv", "Kharkiv Oblast", 49.9935, 36.2304, "near"),
    ("Chuhuiv", "Kharkiv Oblast", 49.8356, 36.6880, "near"),
    ("Izium", "Kharkiv Oblast", 49.2122, 37.2569, "front"),
    ("Kupiansk", "Kharkiv Oblast", 49.7106, 37.6159, "front"),
    ("Odesa", "Odesa Oblast", 46.4825, 30.7233, "rear"),
    ("Dnipro", "Dnipropetrovsk Oblast", 48.4647, 35.0462, "near"),
    ("Kryvyi Rih", "Dnipropetrovsk Oblast", 47.9105, 33.3918, "near"),
    ("Nikopol", "Dnipropetrovsk Oblast", 47.5712, 34.3964, "front"),
    ("Zaporizhzhia", "Zaporizhzhia Oblast", 47.8388, 35.1396, "near"),
    ("Huliaipole", "Zaporizhzhia Oblast", 47.6625, 36.2603, "front"),
    ("Mykolaiv", "Mykolaiv Oblast", 46.9750, 31.9946, "near"),
    ("Kherson", "Kherson Oblast", 46.6354, 32.6169, "front"),
    ("Lviv", "Lviv Oblast", 49.8397, 24.0297, "rear"),
    ("Sumy", "Sumy Oblast", 50.9077, 34.7981, "near"),
    ("Chernihiv", "Chernihiv Oblast", 51.4982, 31.2893, "rear"),
    ("Kramatorsk", "Donetsk Oblast", 48.7389, 37.5848, "front"),
    ("Sloviansk", "Donetsk Oblast", 48.8524, 37.6065, "front"),
    ("Kostiantynivka", "Donetsk Oblast", 48.5277, 37.7069, "front"),
    ("Pokrovsk", "Donetsk Oblast", 48.2826, 37.1758, "front"),
    ("Bakhmut", "Donetsk Oblast", 48.5947, 38.0002, "front"),
    ("Avdiivka", "Donetsk Oblast", 48.1396, 37.7497, "front"),
    ("Poltava", "Poltava Oblast", 49.5883, 34.5514, "rear"),
    ("Zhytomyr", "Zhytomyr Oblast", 50.2547, 28.6587, "rear"),
    ("Vinnytsia", "Vinnytsia Oblast", 49.2331, 28.4682, "rear"),
]

# (name, category, origin_country, range_km). Approximate public figures; demo only.
WEAPONS = [
    ("Shahed-136", "Loitering munition", "Iran", 2000),
    ("Lancet", "Loitering munition", "Russia", 40),
    ("Kh-101", "Cruise missile", "Russia", 2800),
    ("Kalibr 3M-14", "Cruise missile", "Russia", 1500),
    ("Iskander-M", "Ballistic missile", "Russia", 500),
    ("Kh-22", "Cruise missile", "Russia", 600),
    ("S-300 (surface attack)", "Surface-to-air missile", "Russia", 150),
    ("KAB-500 with UMPK", "Guided glide bomb", "Russia", 60),
    ("BM-21 Grad", "Multiple rocket launcher", "Soviet Union", 40),
    ("2S19 Msta-S", "Self-propelled howitzer", "Soviet Union", 29),
]

# Which incident types happen in which zone, with weights.
TYPES_BY_ZONE = {
    "rear": [("Missile strike", 6), ("Drone strike", 5)],
    "near": [("Missile strike", 4), ("Drone strike", 4), ("Airstrike", 3), ("Shelling", 2)],
    "front": [("Shelling", 5), ("Battle", 4), ("Airstrike", 3), ("Drone strike", 3), ("Missile strike", 1)],
}

WEAPONS_BY_TYPE = {
    "Missile strike": ["Kh-101", "Kalibr 3M-14", "Iskander-M", "Kh-22", "S-300 (surface attack)"],
    "Drone strike": ["Shahed-136", "Lancet"],
    "Airstrike": ["KAB-500 with UMPK"],
    "Shelling": ["BM-21 Grad", "2S19 Msta-S"],
    "Battle": ["2S19 Msta-S", "BM-21 Grad", "Lancet"],
}

TARGETS = ["an energy facility", "a residential area", "rail infrastructure", "an industrial site",
           "a port area", "a logistics depot", "a substation", "the city centre", "a highway bridge"]

INCIDENT_SOURCES = ["ACLED (sample)", "Kaggle missile dataset (sample)", "ISW (sample)"]
REPORT_SOURCES = ["ISW (sample)", "Local news (sample)", "Regional administration (sample)"]


def q(value):
    """SQL literal for str / int / float / date / None."""
    if value is None:
        return "null"
    if isinstance(value, (int, float)):
        return str(value)
    if isinstance(value, date):
        return f"'{value.isoformat()}'"
    return "'" + str(value).replace("'", "''") + "'"


def weighted(pairs):
    names, weights = zip(*pairs)
    return RNG.choices(names, weights=weights, k=1)[0]


def split_people(total, military_share):
    military = round(total * military_share)
    return total - military, military


def casualty_rows(event_type, zone):
    """Return a list of (killed, injured, civilian, military, reported_by).

    Each row satisfies killed + injured == civilian + military, and when an
    incident has two rows they cover different people (civilian vs military),
    so summing them is valid.
    """
    if event_type == "Battle":
        killed, injured = RNG.randint(0, 9), RNG.randint(0, 18)
        civ, mil = split_people(killed + injured, RNG.uniform(0.8, 1.0))
    else:
        scale = 1 if zone == "rear" else 2
        killed = RNG.choices([0, 1, 2, 3, 5, 8, 12], weights=[30, 20, 15, 12, 10, 8, 5])[0]
        injured = RNG.randint(0, 6) * scale + (killed * RNG.randint(1, 3))
        civ, mil = split_people(killed + injured, RNG.uniform(0.0, 0.3))

    # About 20% of incidents with both civilian and military casualties are
    # reported separately by two bodies.
    if civ > 0 and mil > 0 and RNG.random() < 0.2:
        civ_killed = round(killed * civ / (civ + mil))
        civ_injured = civ - civ_killed
        mil_killed = killed - civ_killed
        mil_injured = mil - mil_killed
        if civ_injured >= 0 and mil_injured >= 0:
            return [
                (civ_killed, civ_injured, civ, 0, "Regional administration (sample)"),
                (mil_killed, mil_injured, 0, mil, "General Staff (sample)"),
            ]
    reporter = RNG.choice(["Ministry of Health (sample)", "Regional administration (sample)", "ACLED (sample)"])
    return [(killed, injured, civ, mil, reporter)]


def main():
    out = [
        "-- =====================================================================",
        "-- seed.sql: SYNTHETIC demo data (generated by seed/generate_seed.py)",
        "-- Real city names and coordinates; every incident, casualty figure and",
        "-- report is made up for the demo. Re-running this file replaces all data.",
        "-- OFFLINE FALLBACK ONLY: replaces the real UCDP data with 160 synthetic incidents.\n-- Run after the files in supabase/migrations (001-012).",
        "-- =====================================================================",
        "set search_path = public, extensions;",
        "",
        "begin;",
        "truncate article_incidents, articles, headlines, incident_weapons, casualties, incidents, conflicts,",
        "  weapons, locations, regions, countries restart identity cascade;",
        "",
    ]

    # One country (011_world.sql): every synthetic region is in Ukraine.
    country_id = {}
    out.append("insert into countries (country_id, name, iso_a3, continent, subregion) values")
    rows = []
    for i, (name, iso, continent, subregion) in enumerate(COUNTRIES, start=1):
        country_id[name] = i
        rows.append(f"  ({i}, {q(name)}, {q(iso)}, {q(continent)}, {q(subregion)})")
    out.append(",\n".join(rows) + ";\n")

    region_id = {}
    out.append("insert into regions (region_id, name, country_id) values")
    rows = []
    for i, (name, country) in enumerate(REGIONS, start=1):
        region_id[name] = i
        rows.append(f"  ({i}, {q(name)}, {country_id[country]})")
    out.append(",\n".join(rows) + ";\n")

    out.append("insert into locations (location_id, name, region_id, geom) values")
    rows = []
    for i, (name, region, lat, lon, _zone) in enumerate(LOCATIONS, start=1):
        rows.append(f"  ({i}, {q(name)}, {region_id[region]}, "
                    f"ST_SetSRID(ST_MakePoint({lon}, {lat}), 4326)::geography)")
    out.append(",\n".join(rows) + ";\n")

    weapon_id = {}
    out.append("insert into weapons (weapon_id, name, category, origin_country, range_km) values")
    rows = []
    for i, (name, category, origin, rng_km) in enumerate(WEAPONS, start=1):
        weapon_id[name] = i
        rows.append(f"  ({i}, {q(name)}, {q(category)}, {q(origin)}, {rng_km})")
    out.append(",\n".join(rows) + ";\n")

    span_days = (DATE_TO - DATE_FROM).days
    incidents, casualties, links, reports = [], [], [], []
    report_id = 0
    # Articles are stored once each (010_articles_bcnf.sql): the same
    # (source, date, headline) generated for two incidents is one article
    # linked to both.
    article_of = {}       # (source, date, title) -> article_id
    headlines = []        # titles, first-seen order
    article_links = []    # (article_id, incident_id)
    for inc_id in range(1, N_INCIDENTS + 1):
        loc_idx = RNG.randrange(len(LOCATIONS))
        loc_name, _region, _lat, _lon, zone = LOCATIONS[loc_idx]
        event_type = weighted(TYPES_BY_ZONE[zone])
        event_date = DATE_FROM + timedelta(days=RNG.randint(0, span_days))
        tier = RNG.choices(["A", "B", "C"], weights=[45, 35, 20])[0]
        source = RNG.choice(INCIDENT_SOURCES)
        target = RNG.choice(TARGETS)

        if event_type == "Battle":
            description = (f"Sample record: ground clashes reported on the outskirts of {loc_name}. "
                           f"Artillery and drones were used by both sides.")
        else:
            description = (f"Sample record: {event_type.lower()} on {target} in {loc_name}. "
                           f"Emergency services responded at the site.")
        incidents.append(f"  ({inc_id}, {loc_idx + 1}, {q(event_date)}, {q(event_type)}, "
                         f"{q(description)}, {q(source)}, {q(tier)})")

        for killed, injured, civ, mil, reporter in casualty_rows(event_type, zone):
            casualties.append(f"  ({inc_id}, {killed}, {injured}, {civ}, {mil}, {q(reporter)})")

        pool = WEAPONS_BY_TYPE[event_type]
        for weapon in RNG.sample(pool, k=min(len(pool), RNG.choice([1, 1, 2]))):
            if event_type in ("Shelling", "Battle"):
                qty = RNG.randint(4, 40)
            elif weapon in ("Shahed-136", "Lancet"):
                qty = RNG.randint(1, 25)
            else:
                qty = RNG.randint(1, 6)
            links.append(f"  ({inc_id}, {weapon_id[weapon]}, {qty})")

        for _ in range(RNG.choice([1, 1, 2])):
            report_id += 1
            src = RNG.choice(REPORT_SOURCES)
            published = event_date + timedelta(days=RNG.randint(0, 3))
            title = f"{event_type} reported in {loc_name}"
            text = (f"Sample report. {src.replace(' (sample)', '')} describes a {event_type.lower()} "
                    f"in {loc_name} on {event_date.strftime('%d %b %Y')} affecting {target}.")
            url = f"https://example.org/sample-reports/{report_id}"
            key = (src, published, title)
            if key not in article_of:
                article_of[key] = len(article_of) + 1
                if title not in headlines:
                    headlines.append(title)
                reports.append(f"  ({article_of[key]}, {q(src)}, {q(published)}, {q(title)}, "
                               f"{q(text)}, {q(url)})")
            if (article_of[key], inc_id) not in article_links:
                article_links.append((article_of[key], inc_id))

    out.append("insert into incidents (incident_id, location_id, event_date, event_type, description, "
               "source, verification_tier) values")
    out.append(",\n".join(incidents) + ";\n")
    out.append("insert into casualties (incident_id, killed, injured, civilian_count, military_count, "
               "reported_by) values")
    out.append(",\n".join(casualties) + ";\n")
    out.append("insert into incident_weapons (incident_id, weapon_id, quantity) values")
    out.append(",\n".join(links) + ";\n")
    out.append("insert into headlines (title) values")
    out.append(",\n".join(f"  ({q(t)})" for t in headlines) + ";\n")
    out.append("insert into articles (article_id, source_name, published_date, title, report_text, url) values")
    out.append(",\n".join(reports) + ";\n")
    out.append("insert into article_incidents (article_id, incident_id) values")
    out.append(",\n".join(f"  ({a}, {i})" for a, i in article_links) + ";\n")

    # Move the identity sequences past the explicit ids used above.
    for table, col in [("countries", "country_id"), ("regions", "region_id"), ("locations", "location_id"),
                       ("weapons", "weapon_id"),
                       ("incidents", "incident_id"), ("casualties", "casualty_id"),
                       ("articles", "article_id")]:
        out.append(f"select setval(pg_get_serial_sequence('{table}', '{col}'), "
                   f"(select coalesce(max({col}), 1) from {table}));")
    # The synthetic regions have no polygons, so the map shapes are empty.
    out.append("refresh materialized view region_shapes;")
    out.append("refresh materialized view country_shapes;")
    out.append("\ncommit;\n")

    path = Path(__file__).with_name("seed.sql")
    path.write_text("\n".join(out), encoding="utf-8")
    print(f"wrote {path}: {len(REGIONS)} regions, {len(LOCATIONS)} locations, {len(WEAPONS)} weapons, "
          f"{len(incidents)} incidents, {len(casualties)} casualty rows, {len(links)} weapon links, "
          f"{len(reports)} reports")


if __name__ == "__main__":
    main()
