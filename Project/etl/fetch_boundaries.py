"""Download the geoBoundaries ADM1 polygons that load_ucdp.py needs (Phase 7).

For every country in etl/countries.py (all countries with UCDP events in
2022-2025, plus the extra territories listed there) this fetches the
geoBoundaries gbOpen ADM1 metadata and its simplified GeoJSON into one folder:

    <out>/<ISO>.geojson     the ADM1 polygons (first-level regions)
    <out>/meta.json         per ISO: name, continent, subregion, licence, source

Source: geoBoundaries (William & Mary geoLab), https://www.geoboundaries.org/
Each file keeps its own open licence (mostly ODbL / CC BY), recorded in meta.json.

Three current files are wrong (checked 3 Dec 2026), so those countries are pinned
to the geoBoundaries v6.0.0 release (July 2023), see PINNED_RELEASE. A file whose
number of distinct region names differs from geoBoundaries' own unit count is
reported with a WARNING: check it before loading.

Usage (from the repo root):
  etl/.venv/bin/python etl/fetch_boundaries.py --out data/boundaries [--only UKR,RUS]
Files already present are kept (delete one to fetch it again).
"""

import argparse
import json
import os
import sys
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed

from countries import ALL_ISO

API = 'https://www.geoboundaries.org/api/{release}/gbOpen/{iso}/ADM1/'

# Countries whose current gbOpen ADM1 file is wrong, found by comparing the
# region of every UCDP event with UCDP's own label and by checking the files:
PINNED_RELEASE = {
    'ETH': ('v6.0.0', '6 features for 11 regions: "Somali" has the outline of Afar and '
                      '"Oromia" covers the Somali region; Afar, Gambela, SNNPR missing'),
    'MMR': ('v6.0.0', '12 features for 14 states and regions: Chin is inside "Saigang", '
                      'Kayah and most of Kayin inside "Bago"'),
    'TZA': ('v6.0.0', '"Mtwara" and "Dodoma" include large inland parts of Mwanza, '
                      'Shinyanga and Geita'),
}
HEADERS = {'User-Agent': 'osint-conflict-tracker-etl/1.0'}


def get(url, attempts=4):
    for i in range(attempts):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=HEADERS), timeout=120) as resp:
                return resp.read()
        except Exception as exc:  # network errors: wait and retry
            if i == attempts - 1:
                raise
            print(f'  retry {i + 1} after {exc}', file=sys.stderr)
            time.sleep(3 * (i + 1))


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument('--out', required=True, help='folder for the GeoJSON files and meta.json')
    p.add_argument('--only', help='comma-separated ISO codes (default: every country in countries.py)')
    p.add_argument('--parallel', type=int, default=8, help='downloads at the same time (default 8)')
    args = p.parse_args()

    os.makedirs(args.out, exist_ok=True)
    meta_path = os.path.join(args.out, 'meta.json')
    meta = json.load(open(meta_path, encoding='utf-8')) if os.path.exists(meta_path) else {}
    wanted = args.only.split(',') if args.only else ALL_ISO
    release = lambda iso: PINNED_RELEASE.get(iso, ('current',))[0]
    todo = [iso for iso in wanted
            if not (os.path.exists(os.path.join(args.out, f'{iso}.geojson')) and iso in meta
                    and meta[iso].get('release', 'current') == release(iso))]
    failed = []

    def fetch(iso):
        info = json.loads(get(API.format(release=release(iso), iso=iso)))
        data = get(info['simplifiedGeometryGeoJSON'])
        json.loads(data)  # must parse before it is saved
        return iso, info, data

    # The server is slow per connection, so several files are fetched at once.
    with ThreadPoolExecutor(max_workers=args.parallel) as pool:
        futures = {pool.submit(fetch, iso): iso for iso in todo}
        for fut in as_completed(futures):
            iso = futures[fut]
            try:
                iso, info, data = fut.result()
            except Exception as exc:
                print(f'{iso}: FAILED ({exc})', file=sys.stderr)
                failed.append(iso)
                continue
            with open(os.path.join(args.out, f'{iso}.geojson'), 'wb') as fh:
                fh.write(data)
            meta[iso] = {
                'name': info.get('boundaryName'),
                'continent': info.get('Continent'),
                'subregion': info.get('UNSDG-subregion'),
                'license': info.get('boundaryLicense'),
                'source': info.get('boundarySource'),
                'year': info.get('boundaryYearRepresented'),
                'units': info.get('admUnitCount'),
                'release': release(iso),
            }
            names = {f['properties'].get('shapeName') for f in json.loads(data)['features']}
            if str(len(names)) != str(info.get('admUnitCount')):
                print(f'{iso}: WARNING {len(names)} region names in the file, geoBoundaries says '
                      f'{info.get("admUnitCount")} units. Check the file before loading.', file=sys.stderr)
            with open(meta_path, 'w', encoding='utf-8') as fh:
                json.dump(meta, fh, indent=1, sort_keys=True)
            pinned = f' (release {release(iso)}: {PINNED_RELEASE[iso][1]})' if iso in PINNED_RELEASE else ''
            print(f'{iso}: {meta[iso]["units"]} regions, {len(data) // 1024} KB{pinned}', flush=True)
    if failed:
        sys.exit(f'Failed: {", ".join(failed)} (run again to retry)')
    print(f'{len(wanted)} countries in {args.out}')


if __name__ == '__main__':
    main()
