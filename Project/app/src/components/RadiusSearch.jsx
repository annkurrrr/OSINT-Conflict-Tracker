// W2 radius search (Analyst, FR5, UC07).
// Pick a centre (click the map or choose a city), set a radius of 1-100 km,
// optionally filter by date / type / weapon, then Search. The database
// answers with ST_DWithin on the GiST-indexed geography column and returns
// the incidents nearest first. Clicking a result opens the W4 detail modal.
// "Export GeoJSON" opens W5 for every incident in the searched circle (FR12).
import { useEffect, useMemo, useRef, useState } from 'react'
import { MapContainer, Circle, CircleMarker, useMap, useMapEvents } from 'react-leaflet'
import L from 'leaflet'
import BaseTiles from './BaseTiles'
import { ClusterLayer, InvalidateOnShow, WORLD_CENTER, WORLD_ZOOM, MIN_ZOOM, MAX_ZOOM } from './MapView'
import { WeaponSelect } from './FilterPanel'
import ExportDialog from './ExportDialog'
import ErrorBanner from './ErrorBanner'
import { radiusSearch } from '../lib/api'
import { TIER_LABELS, typeColor, formatDate, formatNumber, formatCoord, todayISO, describeFilters } from '../lib/format'

// Quick picks: cities in or near the conflicts with the most events in the
// data, grouped by country (approximate coordinates of each city centre).
const CITIES = [
  ['Afghanistan', 'Kabul', 34.5553, 69.2075],
  ['Brazil', 'Rio de Janeiro', -22.9068, -43.1729],
  ['Burkina Faso', 'Ouagadougou', 12.3714, -1.5197],
  ['Colombia', 'Popayán', 2.4448, -76.6147],
  ['DR Congo', 'Goma', -1.6585, 29.2205],
  ['Ecuador', 'Guayaquil', -2.1709, -79.9224],
  ['Haiti', 'Port-au-Prince', 18.5944, -72.3074],
  ['India', 'Imphal', 24.817, 93.9368],
  ['Iraq', 'Baghdad', 33.3152, 44.3661],
  ['Lebanon', 'Beirut', 33.8938, 35.5018],
  ['Mali', 'Bamako', 12.6392, -8.0029],
  ['Mexico', 'Culiacán', 24.8091, -107.394],
  ['Mexico', 'Mexico City', 19.4326, -99.1332],
  ['Myanmar', 'Mandalay', 21.9588, 96.0891],
  ['Nigeria', 'Maiduguri', 11.8311, 13.151],
  ['Pakistan', 'Peshawar', 34.0151, 71.5249],
  ['Pakistan', 'Quetta', 30.1798, 66.975],
  ['Palestine', 'Gaza City', 31.5017, 34.4668],
  ['Palestine', 'Khan Younis', 31.3462, 34.3063],
  ['Somalia', 'Mogadishu', 2.0469, 45.3182],
  ['Sudan', 'Khartoum', 15.5007, 32.5599],
  ['Sudan', 'El Fasher', 13.6279, 25.3494],
  ['Syria', 'Aleppo', 36.2021, 37.1343],
  ['Syria', 'Damascus', 33.5138, 36.2765],
  ['Ukraine', 'Kyiv', 50.4501, 30.5234],
  ['Ukraine', 'Kharkiv', 49.9935, 36.2304],
  ['Ukraine', 'Odesa', 46.4825, 30.7233],
  ['Ukraine', 'Zaporizhzhia', 47.8388, 35.1396],
  ['Ukraine', 'Kherson', 46.6354, 32.6169],
  ['Ukraine', 'Donetsk', 48.0159, 37.8028],
  ['Ukraine', 'Pokrovsk', 48.282, 37.176],
  ['Yemen', "Sana'a", 15.3694, 44.191],
]
const cityKey = ([country, name]) => `${name}|${country}`
const CITY_GROUPS = [...new Set(CITIES.map(([country]) => country))].map((country) => [
  country,
  CITIES.filter((c) => c[0] === country),
])
const MIN_KM = 1
const MAX_KM = 100
const LIST_LIMIT = 300 // rows drawn in the list; the map shows every returned incident

const round5 = (n) => Math.round(n * 1e5) / 1e5

function PickCentre({ onPick }) {
  useMapEvents({
    click: (e) => {
      const p = e.latlng.wrap() // keep longitude in -180..180 after panning across the date line
      onPick({ lat: round5(p.lat), lon: round5(p.lng) })
    },
  })
  return null
}

// Zoom to the searched circle whenever a new search result arrives.
function FitToCircle({ searched }) {
  const map = useMap()
  useEffect(() => {
    if (!searched) return
    const bounds = L.latLng(searched.center.lat, searched.center.lon).toBounds(searched.km * 2000)
    map.flyToBounds(bounds, { padding: [24, 24], duration: 0.6 })
  }, [map, searched])
  return null
}

export default function RadiusSearch({ options, defaults, visible, onSelect }) {
  const [center, setCenter] = useState(null)
  const [km, setKm] = useState(20)
  const [draft, setDraft] = useState({ from: '', to: '', type: '', weapon: '' })
  const [initialised, setInitialised] = useState(false)
  const [result, setResult] = useState(null)
  const [searched, setSearched] = useState(null) // the parameters of `result`
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(null)
  const [elapsed, setElapsed] = useState(null)
  const [exportOpen, setExportOpen] = useState(false)
  const requestRef = useRef(0)

  // Start from the same default dates as the map (most recent 12 months).
  if (defaults && !initialised) {
    setInitialised(true)
    setDraft({ from: defaults.from, to: defaults.to, type: '', weapon: '' })
  }

  const set = (field) => (e) => setDraft({ ...draft, [field]: e.target.value })
  const rangeInvalid = Boolean(draft.from && draft.to && draft.from > draft.to)
  const kmValid = Number.isFinite(km) && km >= MIN_KM && km <= MAX_KM
  const canSearch = Boolean(center) && kmValid && !rangeInvalid && !loading

  const pickCity = (e) => {
    const city = CITIES.find((c) => cityKey(c) === e.target.value)
    if (city) setCenter({ lat: city[2], lon: city[3], label: `${city[1]}, ${city[0]}` })
  }

  const runSearch = (e) => {
    e?.preventDefault()
    if (!canSearch) return
    const params = { center, km, ...draft }
    const requestId = ++requestRef.current
    const t0 = performance.now()
    setLoading(true)
    setError(null)
    radiusSearch(params)
      .then((data) => {
        if (requestId !== requestRef.current) return
        setResult(data)
        setSearched(params)
        setElapsed(Math.round(performance.now() - t0))
      })
      .catch((err) => {
        if (requestId !== requestRef.current) return
        setError(`Search failed: ${err.message}`)
      })
      .finally(() => {
        if (requestId === requestRef.current) setLoading(false)
      })
  }

  const clear = () => {
    requestRef.current++
    setCenter(null)
    setResult(null)
    setSearched(null)
    setError(null)
    setLoading(false)
  }

  // True when the centre or radius on screen differs from the last search.
  const changed = Boolean(searched) && (
    !center || center.lat !== searched.center.lat || center.lon !== searched.center.lon || km !== searched.km
  )
  const incidents = useMemo(() => result?.incidents ?? [], [result])
  const exportLines = useMemo(() => (searched ? describeFilters(searched, options) : []), [searched, options])
  const typeName = searched?.type || 'incidents'

  return (
    <div className="page" hidden={!visible}>
      {error && (
        <ErrorBanner onRetry={canSearch ? () => runSearch() : undefined} retrying={loading}>{error}</ErrorBanner>
      )}
      <main className="workspace">
        <aside className="filters">
          <form onSubmit={runSearch} noValidate className="radius-form">
            <h2>Radius search</h2>

            <div className="field">
              <span>Centre</span>
              <p className={`centre-readout${center ? '' : ' empty'}`} aria-live="polite">
                {center
                  ? <>{center.label ? `${center.label} · ` : ''}{formatCoord(center.lat, center.lon)}</>
                  : 'Click the map, or pick a city below'}
              </p>
              <select value="" onChange={pickCity} aria-label="Pick a city as the centre">
                <option value="">Pick a city…</option>
                {CITY_GROUPS.map(([country, cities]) => (
                  <optgroup key={country} label={country}>
                    {cities.map((c) => (
                      <option key={cityKey(c)} value={cityKey(c)}>{c[1]}</option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </div>

            <label className="field">
              <span>
                Radius <output className="km-value">{kmValid ? `${km} km` : '-'}</output>
              </span>
              <input
                type="range"
                min={MIN_KM}
                max={MAX_KM}
                step={1}
                value={kmValid ? km : 20}
                onChange={(e) => setKm(Number(e.target.value))}
                aria-valuetext={`${km} kilometres`}
              />
              <span className="range-ends" aria-hidden="true"><span>{MIN_KM} km</span><span>{MAX_KM} km</span></span>
            </label>

            <label className="field">
              <span>Date from</span>
              <input type="date" value={draft.from} min={options.min_date ?? undefined} max={options.max_date ?? undefined} onChange={set('from')} />
            </label>
            <label className="field">
              <span>Date to</span>
              <input type="date" value={draft.to} min={options.min_date ?? undefined} max={options.max_date ?? undefined} onChange={set('to')} />
            </label>
            {rangeInvalid && <p className="field-error" role="alert">"Date from" must be on or before "Date to".</p>}

            <label className="field">
              <span>Incident type</span>
              <select value={draft.type} onChange={set('type')}>
                <option value="">All types</option>
                {options.event_types.map((t) => (
                  <option key={t} value={t}>{t}</option>
                ))}
              </select>
            </label>

            <WeaponSelect weapons={options.weapons} value={draft.weapon} onChange={set('weapon')} />

            <button type="submit" className="btn-primary" disabled={!canSearch}>
              {loading ? 'Searching…' : 'Search'}
            </button>
            <button type="button" className="btn-link" onClick={clear} disabled={!center && !result}>
              Clear
            </button>
            <button
              type="button"
              className="btn-secondary"
              onClick={() => setExportOpen(true)}
              disabled={!result || result.total === 0 || loading}
              title={result ? 'Download every incident in the searched circle' : 'Run a search first'}
            >
              Export GeoJSON
            </button>
          </form>
        </aside>

        <div className="map-wrap">
          <MapContainer center={WORLD_CENTER} zoom={WORLD_ZOOM} minZoom={MIN_ZOOM} maxZoom={MAX_ZOOM} className="map pick-cursor" worldCopyJump>
            <BaseTiles maxZoom={MAX_ZOOM} />
            <PickCentre onPick={setCenter} />
            {searched && (
              <Circle
                center={[searched.center.lat, searched.center.lon]}
                radius={searched.km * 1000}
                pathOptions={{ color: '#1f2a3c', weight: 2, fillColor: '#2f7fbf', fillOpacity: 0.08 }}
                interactive={false}
              />
            )}
            {center && (changed || !searched) && kmValid && (
              <Circle
                center={[center.lat, center.lon]}
                radius={km * 1000}
                pathOptions={{ color: '#1f2a3c', weight: 2, dashArray: '6 6', fill: false }}
                interactive={false}
              />
            )}
            {center && (
              <CircleMarker
                center={[center.lat, center.lon]}
                radius={6}
                pathOptions={{ color: '#fff', weight: 2, fillColor: '#1f2a3c', fillOpacity: 1 }}
                interactive={false}
              />
            )}
            <ClusterLayer incidents={incidents} onSelect={onSelect} />
            <FitToCircle searched={searched} />
            <InvalidateOnShow visible={visible} />
          </MapContainer>
          {!center && (
            <div className="map-hint" role="status">Click anywhere on the map to set the search centre.</div>
          )}
          {loading && <div className="map-status" role="status">Searching…</div>}
        </div>

        <section className="results" aria-label="Results">
          <header className="results-head">
            <h2>Results</h2>
            {result && (
              <p className="results-summary">
                <strong>{formatNumber(result.total)}</strong> {result.total === 1 ? 'incident' : 'incidents'} within{' '}
                {searched.km} km{elapsed != null && <span className="muted"> · {formatNumber(elapsed)} ms</span>}
              </p>
            )}
            {result && result.returned < result.total && (
              <p className="muted small">The map shows the nearest {formatNumber(result.returned)}.</p>
            )}
            {changed && <p className="stale-note">Centre or radius changed. Press Search to update.</p>}
          </header>

          {!result && !loading && (
            <p className="muted results-empty">
              Set a centre and radius, then press <strong>Search</strong>. Results are sorted by distance from the centre.
            </p>
          )}
          {loading && !result && <p className="muted results-empty">Searching…</p>}
          {result && result.total === 0 && (
            <p className="muted results-empty">
              No {typeName === 'incidents' ? 'incidents' : `"${typeName}" incidents`} in this circle for these filters.
              Try a larger radius or wider dates.
            </p>
          )}

          {incidents.length > 0 && (
            <ol className="result-list">
              {incidents.slice(0, LIST_LIMIT).map((r) => (
                <li key={r.incident_id}>
                  <button type="button" onClick={() => onSelect(r.incident_id)}>
                    <span className="result-km">{Number(r.distance_km).toFixed(1)} km</span>
                    <span className="result-main">
                      <span className="result-type">
                        <span className="dot" style={{ background: typeColor(r.event_type) }} />
                        {r.event_type}
                      </span>
                      <span className="result-place">{r.location_name}, {r.region}{r.country ? `, ${r.country}` : ''}</span>
                    </span>
                    <span className="result-meta">
                      {formatDate(r.event_date)}
                      <span className={`tier-mini tier-${r.verification_tier}`} title={TIER_LABELS[r.verification_tier]}>
                        {r.verification_tier}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ol>
          )}
          {incidents.length > LIST_LIMIT && (
            <p className="muted small results-more">
              Listing the nearest {LIST_LIMIT}. All {formatNumber(incidents.length)} are on the map.
            </p>
          )}
        </section>
      </main>
      {exportOpen && searched && (
        <ExportDialog
          scope={searched}
          filterLines={exportLines}
          defaultName={`incidents_radius_${searched.km}km_${todayISO()}.geojson`}
          note={changed ? 'Exports the last search, not the centre or radius changed since.' : null}
          onClose={() => setExportOpen(false)}
        />
      )}
    </div>
  )
}
