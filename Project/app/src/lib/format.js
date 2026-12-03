// Colours for each incident type (marker, legend and modal header).
export const TYPE_COLORS = {
  Battle: '#3f8f5a',
  Shelling: '#d1495b',
  'Drone strike': '#2f7fbf',
  'Missile strike': '#e07a3f',
  Airstrike: '#7b4fd0',
  'Violence against civilians': '#8a5a00',
  'Explosive attack': '#222222',
}
export const FALLBACK_COLOR = '#6b7280'

export const typeColor = (type) => TYPE_COLORS[type] ?? FALLBACK_COLOR

// Verification tiers as defined in PLAN.md (fix #5), derived from UCDP's
// event clarity and number of sources.
export const TIER_LABELS = {
  A: 'Confirmed by 2+ sources',
  B: 'One source',
  C: 'Low clarity',
}

// UCDP where_prec values kept by the ETL.
export const PRECISION_LABELS = {
  1: 'exact location',
  2: 'within about 25 km',
  3: 'district level',
}

// Choropleth classes for the Regions layer (incidents per country in the
// world view, per region inside a country). One hue, light to dark.
export const REGION_BINS = [
  { min: 5000, color: '#450a0a', label: '5,000+' },
  { min: 1000, color: '#7f1d1d', label: '1,000 – 4,999' },
  { min: 200, color: '#b91c1c', label: '200 – 999' },
  { min: 50, color: '#ef4444', label: '50 – 199' },
  { min: 10, color: '#fca5a5', label: '10 – 49' },
  { min: 1, color: '#fee2e2', label: '1 – 9' },
  { min: 0, color: '#f3f4f6', label: 'None' },
]
export const regionColor = (n) => (REGION_BINS.find((b) => n >= b.min) ?? REGION_BINS.at(-1)).color

const dateFormatter = new Intl.DateTimeFormat('en-GB', {
  day: '2-digit',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
})

/** 'YYYY-MM-DD' -> '12 Aug 2026'. Parsed as UTC so the day never shifts. */
export function formatDate(isoDate) {
  if (!isoDate) return '-'
  const d = new Date(`${isoDate}T00:00:00Z`)
  return Number.isNaN(d.getTime()) ? isoDate : dateFormatter.format(d)
}

/** 'YYYY-MM-DD' minus n days, as 'YYYY-MM-DD' (UTC, no time-zone drift). */
export function shiftDate(isoDate, days) {
  const d = new Date(`${isoDate}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

export const formatNumber = (n) => new Intl.NumberFormat('en-GB').format(n ?? 0)

export const formatCoord = (lat, lon) => `${lat.toFixed(4)}, ${lon.toFixed(4)}`

/** Today's local date as 'YYYY-MM-DD' (for default file names). */
export const todayISO = () => new Date().toLocaleDateString('en-CA')

/**
 * Plain-language lines for the W5 "Active filters" list (also saved in the
 * exported file). `scope` is the map filters or a radius search.
 */
export function describeFilters(scope, options) {
  const lines = []
  if (scope.center) {
    const where = scope.center.label ? `${scope.center.label} (${formatCoord(scope.center.lat, scope.center.lon)})` : formatCoord(scope.center.lat, scope.center.lon)
    lines.push(`Radius ${scope.km} km around ${where}`)
  }
  if (scope.from || scope.to) lines.push(`Date: ${formatDate(scope.from || options.min_date)} to ${formatDate(scope.to || options.max_date)}`)
  else lines.push('Date: all dates')
  lines.push(`Incident type: ${scope.type || 'all types'}`)
  if (!scope.center) {
    const country = options.countries?.find((c) => String(c.country_id) === String(scope.country))
    lines.push(`Country: ${country ? country.name : 'all countries'}`)
    const region = options.regions.find((r) => String(r.region_id) === String(scope.region))
    lines.push(`Region: ${region ? region.name : 'all regions'}`)
  }
  if (scope.weapon) {
    const weapon = options.weapons.find((w) => String(w.weapon_id) === String(scope.weapon))
    lines.push(`Weapon: ${weapon ? weapon.name : `#${scope.weapon}`}`)
  }
  return lines
}
