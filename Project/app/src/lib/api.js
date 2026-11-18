// Thin wrappers around the Postgres functions in supabase/migrations (003-006).
import { supabase } from './supabase'

export async function call(fn, args, signal) {
  let query = supabase.rpc(fn, args)
  if (signal) query = query.abortSignal(signal)
  const { data, error } = await query
  if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError')
  if (error) {
    // PGRST202 = function not found: the SQL files have not been run yet.
    const hint = error.code === 'PGRST202'
      ? ' Run the files in supabase/migrations (001 to 010, in order) in the Supabase SQL Editor.'
      : ''
    throw new Error(`${error.message}${hint}`)
  }
  return data
}

/** { event_types, regions: [{region_id, name}], min_date, max_date } */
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

/** Incidents for the map. Empty filter values mean "no filter". */
export async function getIncidents(filters) {
  const rows = await call('get_incidents', {
    ...filterArgs(filters),
    p_region_id: toId(filters.region),
  })
  return rows ?? []
}

/** GeoJSON FeatureCollection of oblasts with incident and death counts. */
export async function getRegionStats(filters) {
  return (await call('get_region_stats', filterArgs(filters))) ?? { type: 'FeatureCollection', features: [] }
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
export async function semanticSearch(vector, { topK = 20, source, from, to, type } = {}) {
  return call('semantic_search', {
    // pgvector's text form "[x,y,...]" is accepted for a vector argument.
    p_query: `[${vector.join(',')}]`,
    p_top_k: topK,
    p_source: source || null,
    p_date_from: from || null,
    p_date_to: to || null,
    p_event_type: type || null,
  })
}

/**
 * Time slider bars (FR3): incidents per month for the type / region / weapon
 * filters (the dates are what the slider picks). [{ month: 'YYYY-MM', incidents }]
 */
export async function getMonthlyCounts({ type, region, weapon }) {
  const rows = await call('get_monthly_counts', {
    p_event_type: type || null,
    p_region_id: toId(region),
    p_weapon_id: toId(weapon),
  })
  return rows ?? []
}

/**
 * Arguments for export_geojson. `scope` is either the map filters
 * ({ from, to, type, region, weapon }) or a radius search
 * ({ center: {lat, lon}, km, from, to, type, weapon }).
 * `include` is the W5 property choice: { fields, casualties, weapons, reports }.
 */
function exportArgs(scope, include) {
  return {
    ...filterArgs(scope),
    p_region_id: toId(scope.region),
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
