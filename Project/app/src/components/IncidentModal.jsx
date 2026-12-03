// W4 incident detail modal (FR6, FR7, FR11, UC09): one incident with its
// location, casualties, weapons and linked OSINT reports.
import { useEffect, useRef, useState } from 'react'
import { MapContainer, Marker } from 'react-leaflet'
import L from 'leaflet'
import BaseTiles from './BaseTiles'
import { getIncidentDetail } from '../lib/api'
import { TIER_LABELS, PRECISION_LABELS, typeColor, formatDate, formatNumber, formatCoord } from '../lib/format'

// UCDP type_of_violence of the incident's conflict (conflicts.violence_type).
const VIOLENCE_TYPES = {
  1: 'State-based conflict (a government is one side)',
  2: 'Non-state conflict (armed groups fighting each other)',
  3: 'One-sided violence (an armed group or government against civilians)',
}

function miniIcon(type) {
  return L.divIcon({
    className: 'incident-marker',
    html: `<span style="background:${typeColor(type)}"></span>`,
    iconSize: [18, 18],
    iconAnchor: [9, 9],
  })
}

export default function IncidentModal({ incidentId, onClose }) {
  const [state, setState] = useState({ status: 'loading', data: null, error: null })
  const [attempt, setAttempt] = useState(0) // bumped by Retry
  const closeRef = useRef(null)

  useEffect(() => {
    let cancelled = false
    setState({ status: 'loading', data: null, error: null })
    getIncidentDetail(incidentId)
      .then((data) => {
        if (!cancelled) setState({ status: data ? 'ready' : 'missing', data, error: null })
      })
      .catch((err) => {
        if (!cancelled) setState({ status: 'error', data: null, error: err.message })
      })
    return () => { cancelled = true }
  }, [incidentId, attempt])

  // Escape closes the modal; focus starts on the close button.
  useEffect(() => {
    closeRef.current?.focus()
    const onKey = (e) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const d = state.data

  return (
    <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="incident-title">
        <header className="modal-header">
          <div>
            <h2 id="incident-title">
              {d ? (
                <>
                  <span className="type-dot" style={{ background: typeColor(d.event_type) }} />
                  {d.event_type} · #{d.incident_id}
                </>
              ) : `Incident #${incidentId}`}
            </h2>
            {d && (
              <p className="modal-sub">
                {formatDate(d.event_date)} · {d.location.name}, {d.location.region}, {d.location.country}
                {' · '}Source: {d.source}
              </p>
            )}
          </div>
          <div className="modal-header-right">
            {d && (
              <span className={`tier tier-${d.verification_tier}`} title={TIER_LABELS[d.verification_tier]}>
                Tier {d.verification_tier} · {TIER_LABELS[d.verification_tier]}
              </span>
            )}
            <button ref={closeRef} type="button" className="icon-btn" onClick={onClose} aria-label="Close">
              ×
            </button>
          </div>
        </header>

        {state.status === 'loading' && <p className="modal-status">Loading incident…</p>}
        {state.status === 'missing' && <p className="modal-status">This incident no longer exists.</p>}
        {state.status === 'error' && (
          <p className="modal-status error" role="alert">
            Could not load the incident: {state.error}{' '}
            <button type="button" className="btn-retry" onClick={() => setAttempt((n) => n + 1)}>Retry</button>
          </p>
        )}

        {state.status === 'ready' && (
          <div className="modal-body">
            <section className="modal-left">
              <MapContainer
                key={d.incident_id}
                center={[d.location.lat, d.location.lon]}
                zoom={11}
                className="mini-map"
                dragging={false}
                zoomControl={false}
                scrollWheelZoom={false}
                doubleClickZoom={false}
                touchZoom={false}
                boxZoom={false}
                keyboard={false}
              >
                <BaseTiles />
                <Marker position={[d.location.lat, d.location.lon]} icon={miniIcon(d.event_type)} />
              </MapContainer>
              <p className="coords">
                {formatCoord(d.location.lat, d.location.lon)} <span className="muted">(SRID 4326)</span>
              </p>
              {PRECISION_LABELS[d.location.geo_precision] && (
                <p className="coords muted">Precision: {PRECISION_LABELS[d.location.geo_precision]}</p>
              )}
              {d.external_id && (
                <p className="coords muted">UCDP event ID: {d.external_id}</p>
              )}

              {d.conflict && (
                <>
                  <h3>Conflict</h3>
                  <p className="description">
                    {d.conflict.name}
                    <span className="muted"> · {VIOLENCE_TYPES[d.conflict.violence_type] ?? 'UCDP conflict'}</span>
                  </p>
                </>
              )}

              <h3>Description</h3>
              <p className="description">{d.description || <span className="muted">No description.</span>}</p>
            </section>

            <section className="modal-right">
              <h3>Casualties</h3>
              {d.casualties.length === 0 ? (
                <p className="muted">No casualty records.</p>
              ) : (
                <>
                  <div className="tiles">
                    <Tile value={d.casualty_totals.killed} label="Killed" />
                    <Tile value={d.casualty_totals.injured} label="Injured" />
                    <Tile value={d.casualty_totals.civilian_count} label="Civilians killed" />
                    <Tile value={d.casualty_totals.military_count} label="Combatants killed" />
                  </div>
                  <p className="muted small">
                    {d.casualties.length === 1
                      ? `Reported by: ${d.casualties[0].reported_by ?? 'unknown'}`
                      : `Totals of ${d.casualties.length} records: ${d.casualties
                          .map((c) => `${c.reported_by ?? 'unknown'} (${c.killed} killed${c.injured == null ? '' : `, ${c.injured} injured`})`)
                          .join('; ')}`}
                    {unknownStatus(d.casualty_totals) > 0 &&
                      ` · ${unknownStatus(d.casualty_totals)} of the killed are of unknown status.`}
                    {d.casualty_totals.injured == null && ' · Injuries are not reported by this source.'}
                  </p>
                </>
              )}

              <h3>Weapons used</h3>
              {d.weapons.length === 0 ? (
                <p className="muted">No weapon is named in the sources.</p>
              ) : (
                <table className="weapons">
                  <thead>
                    <tr>
                      <th>Weapon</th>
                      <th>Category</th>
                      <th>Origin</th>
                      <th className="num">Range (km)</th>
                      <th className="num">Qty</th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.weapons.map((w) => (
                      <tr key={w.weapon_id}>
                        <td>{w.name}</td>
                        <td>{w.category}</td>
                        <td>{w.origin_country ?? '-'}</td>
                        <td className="num">{w.range_km != null ? formatNumber(w.range_km) : '-'}</td>
                        <td className="num">{w.quantity ?? <span className="muted" title="Not reported">n/r</span>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </section>

            <section className="modal-reports">
              <h3>Linked OSINT reports ({d.reports.length})</h3>
              {d.reports.length === 0 ? (
                <p className="muted">No linked reports.</p>
              ) : (
                <ul className="reports">
                  {d.reports.map((r) => (
                    <li key={r.article_id}>
                      <span>
                        <strong>{r.source_name}</strong> · {r.title}
                        <span className="muted"> · {formatDate(r.published_date)}</span>
                        {r.incident_count > 1 && (
                          <span className="muted" title="UCDP cites this article for several events; it is stored once and linked to each">
                            {' '}· also cited for {r.incident_count - 1} other incident{r.incident_count === 2 ? '' : 's'}
                          </span>
                        )}
                      </span>
                      {r.url ? (
                        <a href={r.url} target="_blank" rel="noopener noreferrer">Open ↗</a>
                      ) : (
                        <a
                          href={articleSearchUrl(r)}
                          target="_blank"
                          rel="noopener noreferrer"
                          title="UCDP does not publish article links, so this searches the web for the outlet and headline"
                        >
                          Find article ↗
                        </a>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        )}
      </div>
    </div>
  )
}

// UCDP lists each source as outlet + date + headline, without a URL, so we
// link to a web search for that outlet and headline instead of guessing a URL.
const articleSearchUrl = (r) =>
  `https://www.google.com/search?q=${encodeURIComponent(`${r.source_name} ${r.title}`)}`

// Deaths that the source did not split into civilian or combatant.
const unknownStatus = (t) => Math.max(0, t.killed - t.civilian_count - t.military_count)

// A NULL value means the source did not report it, which is not the same as 0.
function Tile({ value, label }) {
  return (
    <div className={`tile${value == null ? ' tile-na' : ''}`}>
      <span className="tile-value">{value == null ? 'n/r' : formatNumber(value)}</span>
      <span className="tile-label">{value == null ? `${label} (not reported)` : label}</span>
    </div>
  )
}
