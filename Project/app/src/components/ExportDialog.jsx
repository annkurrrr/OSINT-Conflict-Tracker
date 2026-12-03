// W5 Export GeoJSON dialog (Analyst, FR12, UC10).
// Shows the active filters and the feature count, lets the analyst choose
// which properties go into each feature, previews the output, and downloads
// one .geojson file (RFC 7946: Point features in WGS 84 / SRID 4326). The
// features are built in PostGIS by export_geojson (006_map_export.sql, 011_world.sql).
import { useEffect, useRef, useState } from 'react'
import { exportPreview, exportFeatures } from '../lib/api'
import { formatNumber } from '../lib/format'
import { useToast } from '../lib/toast'

const PROPERTY_GROUPS = [
  ['fields', 'Incident fields', 'Date, type, tier, source, description, UCDP conflict, place, region, country (name and ISO code), location precision'],
  ['casualties', 'Casualty totals', 'Killed, civilians, combatants (military_count); injured is null when not reported'],
  ['weapons', 'Weapons list', 'Weapon names linked to the incident'],
  ['reports', 'Linked reports', 'Source, date and headline of each report (UCDP gives no article URLs)'],
]
const DEFAULT_INCLUDE = { fields: true, casualties: true, weapons: true, reports: false }
const ATTRIBUTION = 'UCDP Georeferenced Event Dataset (GED) Global 26.1, CC BY 4.0, https://ucdp.uu.se/downloads/'

/** A safe file name that ends in .geojson, or '' if nothing usable is left. */
function cleanFileName(name) {
  const base = name.trim().replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-').replace(/^\.+/, '')
  if (!base || /^\.geojson$/i.test(base)) return ''
  return /\.geojson$/i.test(base) ? base : `${base}.geojson`
}

/** The preview text: the collection with its first feature and a count of the rest. */
function previewText(total, sample) {
  if (!sample.length) return '{ "type": "FeatureCollection", "features": [] }'
  const feature = JSON.stringify(sample[0], null, 2)
    .replace(/\[\s+(-?[\d.e+-]+),\s+(-?[\d.e+-]+)\s+\]/g, '[$1, $2]') // keep [lon, lat] on one line
    .replace(/\n/g, '\n    ')
  const rest = total - 1
  return `{ "type": "FeatureCollection",\n  "features": [\n    ${feature}${rest > 0 ? `,\n    … ${formatNumber(rest)} more feature${rest === 1 ? '' : 's'}` : ''}\n  ] }`
}

const formatMB = (bytes) => (bytes >= 1e6 ? `${(bytes / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1e3))} KB`)

export default function ExportDialog({ scope, filterLines, defaultName, note, onClose }) {
  const [include, setInclude] = useState(DEFAULT_INCLUDE)
  const [preview, setPreview] = useState({ status: 'loading', total: null, sample: [], error: null })
  const [name, setName] = useState(defaultName)
  const [job, setJob] = useState({ status: 'idle' }) // idle | running | done | error
  const toast = useToast()
  const jobRef = useRef(null) // AbortController of the running download
  const closeRef = useRef(null)

  // Preview and count, again whenever the property choice changes.
  useEffect(() => {
    const ctrl = new AbortController()
    setPreview((p) => ({ ...p, status: 'loading', error: null }))
    exportPreview(scope, include, 1, ctrl.signal)
      .then((data) => setPreview({ status: 'ready', total: data.total, sample: data.features, error: null }))
      .catch((err) => {
        if (err.name !== 'AbortError') setPreview({ status: 'error', total: null, sample: [], error: err.message })
      })
    return () => ctrl.abort()
  }, [scope, include])

  // Escape closes (and cancels a running download); focus starts on the close button.
  const close = () => {
    jobRef.current?.abort()
    onClose()
  }
  const closeLatest = useRef(close)
  useEffect(() => {
    closeLatest.current = close
  })
  useEffect(() => {
    closeRef.current?.focus()
    const onKey = (e) => { if (e.key === 'Escape') closeLatest.current() }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      jobRef.current?.abort()
    }
  }, [])

  const fileName = cleanFileName(name)
  const running = job.status === 'running'
  const canDownload = preview.status === 'ready' && preview.total > 0 && Boolean(fileName) && !running

  const toggle = (key) => (e) => {
    setInclude({ ...include, [key]: e.target.checked })
    if (job.status !== 'running') setJob({ status: 'idle' })
  }

  const download = async () => {
    if (!canDownload) return
    const ctrl = new AbortController()
    jobRef.current = ctrl
    setJob({ status: 'running', pagesDone: 0, pages: null, features: 0 })
    try {
      const features = await exportFeatures(scope, include, {
        signal: ctrl.signal,
        onProgress: (p) => setJob({ status: 'running', ...p }),
      })
      const collection = {
        type: 'FeatureCollection',
        // Foreign members (RFC 7946 section 6.1): where the data came from and how it was chosen.
        metadata: {
          source: ATTRIBUTION,
          exported_at: new Date().toISOString(),
          filters: filterLines,
          coordinates: 'WGS 84 (EPSG:4326), [longitude, latitude]',
          features: features.length,
        },
        features,
      }
      const blob = new Blob([JSON.stringify(collection)], { type: 'application/geo+json' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = fileName
      document.body.appendChild(a)
      a.click()
      a.remove()
      setTimeout(() => URL.revokeObjectURL(url), 10000)
      setJob({ status: 'done', features: features.length, bytes: blob.size, fileName })
      toast(`Saved ${fileName}: ${formatNumber(features.length)} features, ${formatMB(blob.size)}.`, { kind: 'success' })
    } catch (err) {
      if (err.name === 'AbortError') setJob({ status: 'idle' })
      else setJob({ status: 'error', error: err.message })
    } finally {
      if (jobRef.current === ctrl) jobRef.current = null
    }
  }

  const cancel = () => {
    if (running) jobRef.current?.abort()
    else close()
  }

  return (
    <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) close() }}>
      <div className="modal modal-export" role="dialog" aria-modal="true" aria-labelledby="export-title">
        <header className="modal-header">
          <div>
            <h2 id="export-title">Export filtered results</h2>
            <p className="modal-sub">GeoJSON is the only export format.</p>
          </div>
          <button ref={closeRef} type="button" className="icon-btn" onClick={close} aria-label="Close">×</button>
        </header>

        <div className="export-body">
          <div className="export-left">
            <h3>Active filters</h3>
            <ul className="filter-lines">
              {filterLines.map((line) => <li key={line}>{line}</li>)}
            </ul>
            {note && <p className="muted small">{note}</p>}
            <p className="feature-count" aria-live="polite">
              {preview.status === 'ready'
                ? <><strong>{formatNumber(preview.total)}</strong> feature{preview.total === 1 ? '' : 's'}</>
                : preview.status === 'error' ? 'Count unavailable' : 'Counting…'}
              <span className="muted"> · Point geometry · SRID 4326</span>
            </p>

            <fieldset className="include">
              <legend>Include properties</legend>
              <label className="check check-fixed">
                <input type="checkbox" checked disabled />
                <span><strong>incident_id</strong> <span className="muted">always included</span></span>
              </label>
              {PROPERTY_GROUPS.map(([key, label, hint]) => (
                <label key={key} className="check">
                  <input type="checkbox" checked={include[key]} onChange={toggle(key)} disabled={running} />
                  <span>{label}<small>{hint}</small></span>
                </label>
              ))}
              {scope.center && <p className="muted small">distance_km (from the centre) is added to each feature.</p>}
            </fieldset>

            <label className="field">
              <span>File name</span>
              <input type="text" value={name} onChange={(e) => setName(e.target.value)} disabled={running} spellCheck={false} />
            </label>
            {!fileName && <p className="field-error" role="alert">Enter a file name.</p>}
          </div>

          <div className="export-right">
            <h3>Preview</h3>
            {preview.status === 'error' ? (
              <p className="modal-status error" role="alert">Could not build the preview: {preview.error}</p>
            ) : (
              <pre className={`geojson-preview${preview.status === 'loading' ? ' loading' : ''}`} tabIndex={0} aria-label="GeoJSON preview">
                {preview.status === 'ready' ? previewText(preview.total, preview.sample) : 'Loading…'}
              </pre>
            )}
            {preview.status === 'ready' && preview.total === 0 && (
              <p className="muted small">No incidents match these filters, so there is nothing to export.</p>
            )}
          </div>
        </div>

        <footer className="modal-footer">
          <p className="export-status" aria-live="polite">
            {running && (
              <>
                Building the file… {job.pages ? `page ${job.pagesDone} of ${job.pages}` : 'starting'}
                {' · '}{formatNumber(job.features)} features
                <progress max={job.pages ?? 1} value={job.pages ? job.pagesDone : 0} />
              </>
            )}
            {job.status === 'done' && (
              <span className="ok">Saved {job.fileName}: {formatNumber(job.features)} features, {formatMB(job.bytes)}.</span>
            )}
            {job.status === 'error' && <span className="field-error">Export failed: {job.error}</span>}
          </p>
          <button type="button" className="btn-secondary" onClick={cancel}>
            {running ? 'Stop' : job.status === 'done' ? 'Close' : 'Cancel'}
          </button>
          <button type="button" className="btn-primary" onClick={download} disabled={!canDownload}>
            {running ? 'Exporting…' : 'Download .geojson'}
          </button>
        </footer>
      </div>
    </div>
  )
}
