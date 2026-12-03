import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import TopBar from './components/TopBar'
import FilterPanel from './components/FilterPanel'
import MapView from './components/MapView'
import TimeSlider from './components/TimeSlider'
import ExportDialog from './components/ExportDialog'
import SearchPage from './components/SearchPage'
import IncidentModal from './components/IncidentModal'
import AdminPage from './components/admin/AdminPage'
import ToastProvider from './components/Toasts'
import ErrorBanner from './components/ErrorBanner'
import { configMissing } from './lib/supabase'
import { getFilterOptions, getIncidents, getRegionStats, getMonthlyCounts } from './lib/api'
import { shiftDate, todayISO, describeFilters } from './lib/format'

const EMPTY_OPTIONS = { event_types: [], countries: [], regions: [], weapons: [], min_date: null, max_date: null }
const EMPTY_FILTERS = { from: '', to: '', type: '', country: '', region: '', weapon: '' }
const FILTER_KEYS = Object.keys(EMPTY_FILTERS)

export default function App() {
  if (configMissing) return <SetupNotice />
  return (
    <ToastProvider>
      <Shell />
    </ToastProvider>
  )
}

/** Default view: the whole world, most recent 12 months of data (all four years have ~87k incidents). */
function defaultFilters(o) {
  if (!o.max_date) return EMPTY_FILTERS
  const yearBefore = shiftDate(o.max_date, -364)
  const from = o.min_date && yearBefore < o.min_date ? o.min_date : yearBefore
  return { ...EMPTY_FILTERS, from, to: o.max_date }
}

// Loads the filter options once and switches between the Map (W1) and the
// Analyst Search page (W2 radius, W3 semantic). Both pages stay mounted, so each keeps its
// filters, results and map position when you switch tabs.
function Shell() {
  const [options, setOptions] = useState(null)
  const [optionsError, setOptionsError] = useState(null)
  const [mode, setMode] = useState('viewer')
  const [tab, setTab] = useState('map')
  const [searchOpened, setSearchOpened] = useState(false)
  const [adminOpened, setAdminOpened] = useState(false)
  const [selectedId, setSelectedId] = useState(null)
  // Bumped when the admin console archives, restores or deletes records, so
  // the map and the filter values reload.
  const [dataVersion, setDataVersion] = useState(0)
  const [optionsAttempt, setOptionsAttempt] = useState(0)

  useEffect(() => {
    getFilterOptions()
      .then((opts) => {
        setOptions({ ...EMPTY_OPTIONS, ...(opts ?? {}) })
        setOptionsError(null)
      })
      .catch((err) => setOptionsError(`Could not load filter options: ${err.message}`))
  }, [dataVersion, optionsAttempt])

  const defaults = useMemo(() => (options ? defaultFilters(options) : null), [options])

  // Admin has every analyst tool too.
  const analyst = mode === 'analyst' || mode === 'admin'
  const changeMode = (next) => {
    setMode(next)
    if (next === 'viewer' || (next === 'analyst' && tab === 'admin')) setTab('map')
  }
  const changeTab = (next) => {
    setTab(next)
    if (next === 'search') setSearchOpened(true)
    if (next === 'admin') setAdminOpened(true)
  }
  const closeModal = useCallback(() => setSelectedId(null), [])
  const dataChanged = useCallback(() => setDataVersion((v) => v + 1), [])

  return (
    <div className="app">
      <TopBar mode={mode} onModeChange={changeMode} tab={tab} onTabChange={changeTab} />
      {optionsError && (
        <ErrorBanner onRetry={() => setOptionsAttempt((n) => n + 1)}>{optionsError}</ErrorBanner>
      )}
      <MapHome
        options={options ?? EMPTY_OPTIONS}
        defaults={defaults}
        analyst={analyst}
        visible={tab === 'map'}
        onSelect={setSelectedId}
        optionsFailed={Boolean(optionsError)}
        dataVersion={dataVersion}
      />
      {searchOpened && analyst && (
        <SearchPage
          options={options ?? EMPTY_OPTIONS}
          defaults={defaults}
          visible={tab === 'search'}
          onSelect={setSelectedId}
        />
      )}
      {adminOpened && mode === 'admin' && (
        <AdminPage visible={tab === 'admin'} onDataChanged={dataChanged} countries={options?.countries ?? []} />
      )}
      {selectedId != null && <IncidentModal incidentId={selectedId} onClose={closeModal} />}
    </div>
  )
}

function MapHome({ options, defaults, analyst, visible, onSelect, optionsFailed, dataVersion }) {
  const [draft, setDraft] = useState(EMPTY_FILTERS)
  const [applied, setApplied] = useState(null)
  const [incidents, setIncidents] = useState([])
  const [regions, setRegions] = useState(null)
  const [layer, setLayer] = useState('clusters')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [months, setMonths] = useState([])
  const [monthsError, setMonthsError] = useState(null)
  const [exportOpen, setExportOpen] = useState(false)
  const [attempt, setAttempt] = useState(0) // bumped by Retry
  const requestRef = useRef(0)
  const monthsRequestRef = useRef(0)

  // 1. Start from the default filters once the options have loaded.
  const [initialised, setInitialised] = useState(false)
  if (defaults && !initialised) {
    setInitialised(true)
    setDraft(defaults)
    setApplied(defaults)
  }

  // The weapon filter is an Analyst tool: in Viewer mode it is ignored.
  const effective = useMemo(
    () => (applied && !analyst && applied.weapon ? { ...applied, weapon: '' } : applied),
    [applied, analyst],
  )

  // 2. Load incidents and region statistics whenever the effective filters
  //    change. Older responses that arrive late are ignored.
  useEffect(() => {
    if (!effective) return
    const requestId = ++requestRef.current
    const current = () => requestId === requestRef.current
    setLoading(true)
    setError(null)
    Promise.allSettled([getIncidents(effective), getRegionStats(effective)]).then(([inc, reg]) => {
      if (!current()) return
      const problems = []
      if (inc.status === 'fulfilled') {
        setIncidents(inc.value)
      } else {
        setIncidents([])
        problems.push(`Could not load incidents: ${inc.reason.message}`)
      }
      if (reg.status === 'fulfilled') {
        setRegions(reg.value)
      } else {
        problems.push(`Could not load regions: ${reg.reason.message}`)
      }
      setError(problems.length ? problems.join(' · ') : null)
      setLoading(false)
    })
  }, [effective, dataVersion, attempt])

  // 3. Time slider bars: incidents per month for the type / region / weapon
  //    filters. They do not depend on the dates, so they are not reloaded
  //    when the slider moves.
  const barType = effective?.type ?? ''
  const barCountry = effective?.country ?? ''
  const barRegion = effective?.region ?? ''
  const barWeapon = effective?.weapon ?? ''
  useEffect(() => {
    if (!effective) return
    const requestId = ++monthsRequestRef.current
    getMonthlyCounts({ type: barType, country: barCountry, region: barRegion, weapon: barWeapon })
      .then((rows) => {
        if (requestId !== monthsRequestRef.current) return
        setMonths(rows)
        setMonthsError(null)
      })
      .catch((err) => {
        if (requestId === monthsRequestRef.current) setMonthsError(err.message)
      })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [Boolean(effective), barType, barCountry, barRegion, barWeapon, dataVersion, attempt])

  // The slider sets the same date filters as the date fields, at once.
  const setDates = useCallback((from, to) => {
    setDraft((d) => ({ ...d, from, to }))
    setApplied((a) => ({ ...(a ?? EMPTY_FILTERS), from, to }))
  }, [])

  // Export is an Analyst tool: close the dialog when leaving Analyst mode.
  if (exportOpen && !analyst) setExportOpen(false)
  const exportLines = useMemo(() => (effective ? describeFilters(effective, options) : []), [effective, options])
  const draftDiffers = Boolean(applied) && FILTER_KEYS.some((k) => (draft[k] ?? '') !== (applied[k] ?? ''))

  const apply = () => setApplied({ ...draft })
  const reset = () => {
    if (!defaults) return
    setDraft(defaults)
    setApplied({ ...defaults })
  }
  // Clicking a shape on the Regions layer filters to it, keeping the other
  // applied filters. A country (world view) opens that country's regions;
  // a region shows its incident markers.
  const appliedRef = useRef(applied)
  useEffect(() => {
    appliedRef.current = applied
  }, [applied])
  const showShape = useCallback(({ level, id, countryId }) => {
    const current = appliedRef.current ?? EMPTY_FILTERS
    const next = level === 'country'
      ? { ...current, country: String(id), region: '' }
      : { ...current, country: String(countryId), region: String(id) }
    setDraft(next)
    setApplied(next)
    if (level === 'region') setLayer('clusters')
  }, [])

  return (
    <div className="page" hidden={!visible}>
      {error && (
        <ErrorBanner onRetry={() => setAttempt((n) => n + 1)} retrying={loading}>{error}</ErrorBanner>
      )}
      <main className="workspace">
        <FilterPanel
          options={options}
          draft={draft}
          onDraftChange={setDraft}
          onApply={apply}
          onReset={reset}
          loading={loading && !optionsFailed}
          count={incidents.length}
          layer={layer}
          onLayerChange={setLayer}
          analyst={analyst}
          onExport={() => setExportOpen(true)}
        />
        <div className="map-column">
          <MapView
            incidents={incidents}
            regions={regions}
            layer={layer}
            countries={options.countries}
            selectedCountryId={applied?.country || null}
            selectedRegionId={applied?.region || null}
            onSelect={onSelect}
            onShapeClick={showShape}
            visible={visible}
          >
            {loading && !optionsFailed && <div className="map-status" role="status">Loading incidents…</div>}
            {!loading && !error && applied && incidents.length === 0 && (
              <div className="map-empty" role="status">
                <strong>No incidents match these filters.</strong>
                <span>Try a wider date range, another incident type or another country.</span>
                <button type="button" className="btn-small" onClick={reset}>Reset filters</button>
              </div>
            )}
          </MapView>
          <TimeSlider
            months={months}
            from={applied?.from ?? ''}
            to={applied?.to ?? ''}
            minDate={options.min_date}
            maxDate={options.max_date}
            onChange={setDates}
            loading={loading}
            error={monthsError}
          />
        </div>
      </main>
      {exportOpen && analyst && effective && (
        <ExportDialog
          scope={effective}
          filterLines={exportLines}
          defaultName={`incidents_${todayISO()}.geojson`}
          note={draftDiffers ? 'Uses the applied filters. Press "Apply filters" first to export your latest changes.' : null}
          onClose={() => setExportOpen(false)}
        />
      )}
    </div>
  )
}

function SetupNotice() {
  return (
    <div className="setup">
      <h1>Supabase is not configured</h1>
      <p>
        Copy <code>app/.env.example</code> to <code>app/.env</code>, fill in your project URL and anon
        (publishable) key from <em>Supabase → Project Settings → API</em>, then restart{' '}
        <code>npm run dev</code>.
      </p>
    </div>
  )
}
