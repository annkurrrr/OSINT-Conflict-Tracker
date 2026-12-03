"""Countries: UCDP country codes -> ISO 3166-1 alpha-3 codes and display names.

UCDP identifies a country by its Gleditsch & Ward number (GED column
country_id). geoBoundaries publishes one ADM1 file per ISO alpha-3 code.

UCDP_ISO maps a UCDP country to the boundary sets in which its events can
lie. The first code is the country itself; an extra code covers territory
that UCDP records under that country but geoBoundaries publishes separately:
  * Israel (666): events in Gaza and the West Bank -> Palestine (PSE).
(UCDP's Morocco events in Western Sahara fall in the Moroccan file's own
Laayoune-Sakia El Hamra region; geoBoundaries has no separate ADM1 file for
Western Sahara.) The loader puts each event in a region of these sets (see
load_ucdp.py), and the incident's country is the country of that region.

Covers every country with events in UCDP GED 26.1, 2022-2025. An event in a
country missing here is reported and skipped (add the country, then rerun).
"""

UCDP_ISO = {
    2: ['USA'], 41: ['HTI'], 51: ['JAM'], 70: ['MEX'], 90: ['GTM'], 91: ['HND'], 92: ['SLV'],
    94: ['CRI'], 100: ['COL'], 101: ['VEN'], 130: ['ECU'], 135: ['PER'], 140: ['BRA'],
    145: ['BOL'], 160: ['ARG'],
    211: ['BEL'], 220: ['FRA'], 230: ['ESP'], 260: ['DEU'], 290: ['POL'],
    365: ['RUS'], 369: ['UKR'], 371: ['ARM'], 372: ['GEO'], 373: ['AZE'],
    420: ['GMB'], 432: ['MLI'], 434: ['BEN'], 435: ['MRT'], 436: ['NER'], 439: ['BFA'],
    450: ['LBR'], 452: ['GHA'], 461: ['TGO'], 471: ['CMR'], 475: ['NGA'], 482: ['CAF'],
    483: ['TCD'], 484: ['COG'], 490: ['COD'], 500: ['UGA'], 501: ['KEN'], 510: ['TZA'],
    516: ['BDI'], 517: ['RWA'], 520: ['SOM'], 530: ['ETH'], 531: ['ERI'], 540: ['AGO'],
    541: ['MOZ'], 560: ['ZAF'], 572: ['SWZ'],
    600: ['MAR'], 615: ['DZA'], 616: ['TUN'], 620: ['LBY'], 625: ['SDN'], 626: ['SSD'],
    630: ['IRN'], 640: ['TUR'], 645: ['IRQ'], 651: ['EGY'], 652: ['SYR'], 660: ['LBN'],
    663: ['JOR'], 666: ['ISR', 'PSE'], 670: ['SAU'], 678: ['YEM'], 694: ['QAT'], 696: ['ARE'],
    700: ['AFG'], 702: ['TJK'], 703: ['KGZ'], 710: ['CHN'], 750: ['IND'], 770: ['PAK'],
    771: ['BGD'], 775: ['MMR'], 790: ['NPL'], 800: ['THA'], 811: ['KHM'], 840: ['PHL'],
    850: ['IDN'], 910: ['PNG'],
}

# Short English names shown in the app (geoBoundaries names are sometimes
# long official forms, e.g. "Russian Federation").
ISO_NAME = {
    'AFG': 'Afghanistan', 'AGO': 'Angola', 'ARE': 'United Arab Emirates', 'ARG': 'Argentina',
    'ARM': 'Armenia', 'AZE': 'Azerbaijan', 'BDI': 'Burundi', 'BEL': 'Belgium', 'BEN': 'Benin',
    'BFA': 'Burkina Faso', 'BGD': 'Bangladesh', 'BOL': 'Bolivia', 'BRA': 'Brazil',
    'CAF': 'Central African Republic', 'CHN': 'China', 'CMR': 'Cameroon', 'COD': 'DR Congo',
    'COG': 'Republic of the Congo', 'COL': 'Colombia', 'CRI': 'Costa Rica', 'DEU': 'Germany',
    'DZA': 'Algeria', 'ECU': 'Ecuador', 'EGY': 'Egypt', 'ERI': 'Eritrea', 'ESP': 'Spain', 'ETH': 'Ethiopia', 'FRA': 'France', 'GEO': 'Georgia', 'GHA': 'Ghana',
    'GMB': 'Gambia', 'GTM': 'Guatemala', 'HND': 'Honduras', 'HTI': 'Haiti', 'IDN': 'Indonesia',
    'IND': 'India', 'IRN': 'Iran', 'IRQ': 'Iraq', 'ISR': 'Israel', 'JAM': 'Jamaica', 'JOR': 'Jordan',
    'KEN': 'Kenya', 'KGZ': 'Kyrgyzstan', 'KHM': 'Cambodia', 'LBN': 'Lebanon', 'LBR': 'Liberia',
    'LBY': 'Libya', 'MAR': 'Morocco', 'MEX': 'Mexico', 'MLI': 'Mali', 'MMR': 'Myanmar',
    'MOZ': 'Mozambique', 'MRT': 'Mauritania', 'NER': 'Niger',
    'NGA': 'Nigeria', 'NPL': 'Nepal', 'PAK': 'Pakistan', 'PER': 'Peru', 'PHL': 'Philippines',
    'PNG': 'Papua New Guinea', 'POL': 'Poland', 'PSE': 'Palestine', 'QAT': 'Qatar', 'RUS': 'Russia',
    'RWA': 'Rwanda', 'SAU': 'Saudi Arabia', 'SDN': 'Sudan', 'SLV': 'El Salvador', 'SOM': 'Somalia',
    'SSD': 'South Sudan', 'SWZ': 'Eswatini', 'SYR': 'Syria', 'TCD': 'Chad', 'TGO': 'Togo',
    'THA': 'Thailand', 'TJK': 'Tajikistan', 'TUN': 'Tunisia', 'TUR': 'Turkey', 'TZA': 'Tanzania',
    'UGA': 'Uganda', 'UKR': 'Ukraine', 'USA': 'United States', 'VEN': 'Venezuela', 'YEM': 'Yemen',
    'ZAF': 'South Africa',
}

ALL_ISO = sorted({iso for codes in UCDP_ISO.values() for iso in codes})
assert set(ALL_ISO) <= set(ISO_NAME), sorted(set(ALL_ISO) - set(ISO_NAME))
