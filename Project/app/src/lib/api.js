// Thin wrappers around the Postgres functions in supabase/migrations (003-012).
import { supabase } from './supabase'

// 57014 = the statement ran past its time limit (3 s for public queries).
// That happens mostly on the first query after the database was idle, when its
// data must be read back from disk; the failed attempt has loaded it, so a
// second try is fast. A timed-out statement is rolled back completely, so
// trying again is safe for every function, including the admin ones.
const TIMEOUT = '57014'

export async function call(fn, args, signal) {
  for (let attempt = 1; ; attempt++) {
    let query = supabase.rpc(fn, args)
    if (signal) query = query.abortSignal(signal)
    const { data, error } = await query
    if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError')
    if (!error) return data
    if (error.code === TIMEOUT && attempt < 2) continue
    // PGRST202 = function not found: the SQL files have not been run yet.
    const hint = error.code === 'PGRST202'
      ? ' Run the files in supabase/migrations (001 to 012, in order) in the Supabase SQL Editor.'
      : ''
    throw new Error(`${error.message}${hint}`)
  }
}

/**
 * { event_types, countries: [{country_id, name, iso_a3, continent, incidents, bbox}],
 *   regions: [{region_id, name, country_id, incidents}], weapons, min_date, max_date }
 */
export function getFilterOptions() {
  return call('get_filter_options')
}

const toId = (v) => (v ? Number(v) : null)

const filterArgs = ({ from, to, type, weapon }) => ({
  p_date_from: from || null,
  p_date_to: to || null,
  p_event_type: type || null,
  p_weapon_id: toId(weapon), // Analyst filter (FR4); '' or undefined = all weapons
})

/**
 * Incidents for the map. Empty filter values mean "no filter".
 * get_map_incidents (012_world_perf.sql) sends each incident as a small array
 * and each location once; this turns them back into objects:
 * [{ incident_id, event_date, event_type, verification_tier, location_name, lat, lon }]
 */
export async function getIncidents(filters) {
  const data = await call('get_map_incidents', {
    ...filterArgs(filters),
    p_region_id: toId(filters.region),
    p_country_id: toId(filters.country),
  })
  const places = new Map((data?.locations ?? []).map(([id, name, lat, lon]) => [id, { name, lat, lon }]))
  return (data?.incidents ?? []).map(([incident_id, event_date, event_type, verification_tier, locationId]) => {
    const place = places.get(locationId)
    return { incident_id, event_date, event_type, verification_tier, location_name: place.name, lat: place.lat, lon: place.lon }
  })
}

/**
 * Choropleth shapes with incident and death counts: one feature per country
 * (level 'country') when no country is chosen, else one per region of that
 * country (level 'region').
 */
export async function getRegionStats(filters) {
  return (await call('get_region_stats', { ...filterArgs(filters), p_country_id: toId(filters.country) }))
    ?? { type: 'FeatureCollection', level: 'country', features: [] }
}

/**
 * W2 radius search (FR5): incidents within `km` of `center`, nearest first.
 * Returns { center, km, total, returned, incidents: [{..., region, distance_km}] }.
 */
export async function radiusSearch({ center, km, ...filters }, maxRows = 2000) {
  return call('radius_search', {
    p_lat: center.lat,
    p_lon: center.lon,
    p_km: km,
    ...filterArgs(filters),
    p_max_rows: maxRows,
  })
}

/** W3 source filter values: { sources: [{source_name, articles}], embedded_articles, total_articles }. */
export function getReportSources() {
  return call('get_report_sources')
}

/**
 * W3 semantic search (FR8, FR9): reports whose headline is closest in meaning
 * to `vector` (384 numbers from embedText). Returns { results: [...] }, most
 * similar first, each with similarity = 1 - cosine distance.
 */
export async function semanticSearch(vector, { topK = 20, source, from, to, type, country } = {}) {
  return call('semantic_search', {
    // pgvector's text form "[x,y,...]" is accepted for a vector argument.
    p_query: `[${vector.join(',')}]`,
    p_top_k: topK,
    p_source: source || null,
    p_date_from: from || null,
    p_date_to: to || null,
    p_event_type: type || null,
    p_country_id: toId(country),
  })
}

/**
 * Time slider bars (FR3): incidents per month for the type / country /
 * region / weapon filters (the dates are what the slider picks).
 * [{ month: 'YYYY-MM', incidents }]
 */
export async function getMonthlyCounts({ type, country, region, weapon }) {
  const rows = await call('get_monthly_counts', {
    p_event_type: type || null,
    p_region_id: toId(region),
    p_weapon_id: toId(weapon),
    p_country_id: toId(country),
  })
  return rows ?? []
}

/**
 * Arguments for export_geojson. `scope` is either the map filters
 * ({ from, to, type, country, region, weapon }) or a radius search
 * ({ center: {lat, lon}, km, from, to, type, weapon }).
 * `include` is the W5 property choice: { fields, casualties, weapons, reports }.
 */
function exportArgs(scope, include) {
  return {
    ...filterArgs(scope),
    p_region_id: scope.center ? null : toId(scope.region),
    p_country_id: scope.center ? null : toId(scope.country),
    p_lat: scope.center ? scope.center.lat : null,
    p_lon: scope.center ? scope.center.lon : null,
    p_km: scope.center ? scope.km : null,
    p_incident_fields: include.fields,
    p_casualties: include.casualties,
    p_weapons: include.weapons,
    p_reports: include.reports,
  }
}

/** W5 preview: the feature count and the first `n` features. */
export function exportPreview(scope, include, n = 2, signal) {
  return call('export_geojson', { ...exportArgs(scope, include), p_after_id: null, p_limit: n }, signal)
}

export const EXPORT_PAGE_SIZE = 2000
const EXPORT_PARALLEL = 4

/**
 * W5 download (FR12): every matching feature, fetched in pages of
 * EXPORT_PAGE_SIZE (a public query may run for at most 3 seconds).
 * The first page lists where every later page starts, so the rest are
 * fetched EXPORT_PARALLEL at a time. Returns the features in incident_id order.
 * onProgress({ pages, pagesDone, features }) is called after each page.
 */
export async function exportFeatures(scope, include, { signal, onProgress } = {}) {
  const args = exportArgs(scope, include)
  const fetchPage = (afterId) =>
    call('export_geojson', { ...args, p_after_id: afterId, p_limit: EXPORT_PAGE_SIZE }, signal)

  const first = await fetchPage(null)
  const starts = first.page_after_ids ?? []
  const pages = new Array(starts.length + 1)
  pages[0] = first.features
  let pagesDone = 1
  let featureCount = first.features.length
  onProgress?.({ pages: pages.length, pagesDone, features: featureCount })

  let next = 0
  let failed = false // after one page fails, the other workers stop taking new pages
  const worker = async () => {
    while (next < starts.length && !failed) {
      const i = next++
      const page = await fetchPage(starts[i]).catch((err) => {
        failed = true
        throw err
      })
      pages[i + 1] = page.features
      pagesDone++
      featureCount += page.features.length
      onProgress?.({ pages: pages.length, pagesDone, features: featureCount })
    }
  }
  await Promise.all(Array.from({ length: Math.min(EXPORT_PARALLEL, starts.length) }, worker))

  // Pages are disjoint id ranges; drop any repeat in case data changed between pages.
  const seen = new Set()
  return pages.flat().filter((f) => !seen.has(f.id) && seen.add(f.id))
}

/** Full detail for one incident (W4 modal), or null if it does not exist. */
export function getIncidentDetail(incidentId) {
  return call('get_incident_detail', { p_incident_id: incidentId })
}
