// W8 Query performance metrics (Admin; FR14, UC04). Everything comes from
// PostgreSQL's own statistics (pg_stat_statements, pg_stat_user_indexes),
// not from application tables: admin_metrics() in 007_admin.sql.
// Snapshots every 5 minutes (pg_cron) give the 24-hour tiles and the hourly chart.
import { useCallback, useEffect, useState } from 'react'
import { getAdminMetrics } from '../../lib/admin'
import { formatNumber } from '../../lib/format'
import { formatDateTime, formatHour, formatMs } from './adminFormat'
import ErrorBanner from '../ErrorBanner'

const RADIUS_TARGET_MS = 100 // project objective: radius query under 100 ms

// What each API function does, for the slowest-queries table.
const FN_LABELS = {
  get_map_incidents: 'Map incidents (W1)',
  get_incidents: 'Incident list (API)',
  get_region_stats: 'Region choropleth (W1)',
  get_filter_options: 'Filter values (W1)',
  get_incident_detail: 'Incident detail (W4)',
  get_monthly_counts: 'Time slider bars (W1)',
  radius_search: 'Radius search, ST_DWithin (W2)',
  semantic_search: 'Semantic search, <=> HNSW (W3)',
  get_report_sources: 'Report sources (W3)',
  export_geojson: 'GeoJSON export page (W5)',
}

export default function MetricsPanel({ hidden }) {
  const [data, setData] = useState(null)
  const [error, setError] = useState(null)
  const [loading, setLoading] = useState(true)

  const load = useCallback(() => {
    setLoading(true)
    getAdminMetrics()
      .then((d) => {
        setData(d)
        setError(null)
      })
      .catch((err) => setError(err.message))
      .finally(() => setLoading(false))
  }, [])
  useEffect(() => {
    if (!hidden) load()
  }, [hidden, load])

  const t = data?.tiles
  const since = data && (new Date(data.now) - new Date(data.window_start) >= 23.5 * 3600 * 1000
    ? 'Last 24 hours'
    : `Since ${formatDateTime(data.window_start)} (first snapshot)`)

  return (
    <section className="admin-section" hidden={hidden} aria-labelledby="metrics-title">
      <header className="admin-head">
        <h2 id="metrics-title">Query performance</h2>
        <button type="button" className="btn-secondary btn-compact" onClick={load} disabled={loading}>
          {loading ? 'Loading…' : 'Refresh'}
        </button>
      </header>
      {error && <ErrorBanner inline onRetry={load} retrying={loading}>Could not load: {error}</ErrorBanner>}

      {data && (
        <>
          <p className="muted small window-note">{since} · database time only (the network adds more in the browser)</p>
          <div className="stat-tiles">
            <StatTile
              value={formatMs(t.radius_ms)}
              label="Avg radius query"
              sub={t.radius_calls ? `${formatNumber(t.radius_calls)} calls · target < ${RADIUS_TARGET_MS} ms` : 'No radius searches in this window'}
              state={t.radius_ms == null ? null : t.radius_ms < RADIUS_TARGET_MS ? 'good' : 'bad'}
            />
            <StatTile
              value={formatMs(t.semantic_ms)}
              label="Avg semantic query"
              sub={t.semantic_calls ? `${formatNumber(t.semantic_calls)} calls` : 'No semantic searches in this window'}
            />
            <StatTile value={formatNumber(t.queries)} label="Queries run" sub="Calls to the app's database functions" />
            <StatTile
              value={t.gist_hit_pct == null ? '-' : `${t.gist_hit_pct}%`}
              label="GiST index hits"
              sub="Spatial index pages found in memory"
            />
          </div>

          <h3>Query time by hour</h3>
          <HourlyChart hours={data.hourly} />

          <h3>Slowest queries</h3>
          <div className="table-wrap">
            <table className="admin-table">
              <thead>
                <tr><th>Query</th><th>Used for</th><th className="num">Calls</th><th className="num">Mean</th><th className="num">Max</th></tr>
              </thead>
              <tbody>
                {data.slowest.map((s) => (
                  <tr key={s.fn}>
                    <td><code>select {s.fn}(…)</code></td>
                    <td>{FN_LABELS[s.fn] ?? (s.fn.startsWith('admin_') ? 'Admin console' : '-')}</td>
                    <td className="num">{formatNumber(s.calls)}</td>
                    <td className="num">{formatMs(s.mean_ms)}</td>
                    <td className="num">{formatMs(s.max_ms)}</td>
                  </tr>
                ))}
                {data.slowest.length === 0 && <tr><td colSpan={5} className="muted">No calls recorded yet.</td></tr>}
              </tbody>
            </table>
          </div>
          <p className="muted small">
            Read from <code>pg_stat_statements</code> (calls by the app's roles since the statistics were reset on{' '}
            {formatDateTime(data.stats_reset)}), not from application tables.
          </p>

          <h3>Spatial and vector indexes</h3>
          <div className="table-wrap">
            <table className="admin-table">
              <thead>
                <tr><th>Index</th><th>Table</th><th>Type</th><th className="num">Scans</th><th className="num">Size</th><th className="num">Cache hits</th></tr>
              </thead>
              <tbody>
                {data.indexes.map((i) => (
                  <tr key={i.name}>
                    <td><code>{i.name}</code></td>
                    <td>{i.table}</td>
                    <td>{i.method === 'gist' ? 'GiST (PostGIS)' : 'HNSW (pgvector)'}</td>
                    <td className="num">{formatNumber(i.scans)}</td>
                    <td className="num">{i.size_kb >= 1024 ? `${(i.size_kb / 1024).toFixed(1)} MB` : `${formatNumber(i.size_kb)} KB`}</td>
                    <td className="num">{i.hit_pct == null ? '-' : `${i.hit_pct}%`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="muted small">From <code>pg_stat_user_indexes</code> and <code>pg_statio_user_indexes</code>, since the statistics were last reset.</p>
        </>
      )}
    </section>
  )
}

function StatTile({ value, label, sub, state }) {
  return (
    <div className={`stat-tile${state ? ` stat-${state}` : ''}`}>
      <span className="stat-value">{value}</span>
      <span className="stat-label">{label}</span>
      {sub && <span className="stat-sub">{state === 'good' ? '✓ ' : state === 'bad' ? '! ' : ''}{sub}</span>}
    </div>
  )
}

// One bar per hour: mean database time of the app's queries in that hour.
// The peak hour is drawn darker. Hover (or focus) a bar for its numbers.
function HourlyChart({ hours }) {
  const [hover, setHover] = useState(null)
  const values = hours.map((h) => h.mean_ms ?? 0)
  const peak = Math.max(...values)
  const peakIdx = peak > 0 ? values.indexOf(peak) : -1
  const top = niceMax(peak)
  const W = 720
  const H = 200
  const pad = { l: 44, r: 8, t: 12, b: 24 }
  const iw = W - pad.l - pad.r
  const ih = H - pad.t - pad.b
  const slot = iw / hours.length
  const bw = Math.max(2, slot - 2) // 2px surface gap between bars
  const y = (v) => pad.t + ih - (v / top) * ih
  const ticks = [0, top / 2, top]
  const active = hover != null ? hours[hover] : null
  const anyData = hours.some((h) => h.calls > 0)

  return (
    <div className="hourly">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Mean query time per hour, last 24 hours" className="hourly-svg">
        {ticks.map((v) => (
          <g key={v}>
            <line x1={pad.l} x2={W - pad.r} y1={y(v)} y2={y(v)} className="grid" />
            <text x={pad.l - 6} y={y(v) + 4} textAnchor="end" className="axis">{formatMs(v)}</text>
          </g>
        ))}
        {hours.map((h, i) => {
          const v = h.mean_ms ?? 0
          const x = pad.l + i * slot + (slot - bw) / 2
          const barH = Math.max(0, y(0) - y(v))
          return (
            <g key={h.hour}>
              {v > 0 && (
                <path
                  d={roundedTop(x, y(v), bw, barH, Math.min(4, bw / 2, barH))}
                  className={`bar${i === peakIdx ? ' peak' : ''}${hover === i ? ' hover' : ''}`}
                />
              )}
              {/* hit target: the whole column, bigger than the bar */}
              <rect
                x={pad.l + i * slot}
                y={pad.t}
                width={slot}
                height={ih}
                className="hit"
                tabIndex={0}
                aria-label={`${formatHour(h.hour)}: ${h.calls ? `${formatMs(h.mean_ms)} mean, ${h.calls} calls` : 'no calls'}`}
                onMouseEnter={() => setHover(i)}
                onMouseLeave={() => setHover(null)}
                onFocus={() => setHover(i)}
                onBlur={() => setHover(null)}
              />
              {i % 3 === 0 && (
                <text x={pad.l + i * slot + slot / 2} y={H - 6} textAnchor="middle" className="axis">{formatHour(h.hour)}</text>
              )}
            </g>
          )
        })}
        <line x1={pad.l} x2={W - pad.r} y1={y(0)} y2={y(0)} className="baseline" />
      </svg>
      <p className="hourly-readout" aria-live="polite">
        {active
          ? <>{formatHour(active.hour)}–{formatHour(new Date(new Date(active.hour).getTime() + 3600e3).toISOString())}: {active.calls
              ? <><strong>{formatMs(active.mean_ms)}</strong> mean over {formatNumber(active.calls)} calls</>
              : 'no calls'}</>
          : anyData
            ? <>Peak hour {formatHour(hours[peakIdx].hour)}: <strong>{formatMs(peak)}</strong> mean. Hover a bar for its numbers.</>
            : 'No calls in the last 24 hours yet. Snapshots are taken every 5 minutes, so new activity shows up within one.'}
      </p>
      <details className="table-view">
        <summary>Show as a table</summary>
        <table className="admin-table">
          <thead><tr><th>Hour</th><th className="num">Calls</th><th className="num">Mean</th></tr></thead>
          <tbody>
            {hours.map((h) => (
              <tr key={h.hour}><td>{formatHour(h.hour)}</td><td className="num">{formatNumber(h.calls)}</td><td className="num">{formatMs(h.mean_ms)}</td></tr>
            ))}
          </tbody>
        </table>
      </details>
    </div>
  )
}

/** A round axis maximum: 1, 2 or 5 times a power of ten, at least the peak. */
function niceMax(v) {
  if (!(v > 0)) return 10
  const p = 10 ** Math.floor(Math.log10(v))
  return [1, 2, 5, 10].map((m) => m * p).find((m) => m >= v)
}

/** Bar path with rounded top corners and a square base on the baseline. */
function roundedTop(x, yTop, w, h, r) {
  if (h <= 0) return ''
  return `M${x},${yTop + h} V${yTop + r} Q${x},${yTop} ${x + r},${yTop} H${x + w - r} Q${x + w},${yTop} ${x + w},${yTop + r} V${yTop + h} Z`
}
