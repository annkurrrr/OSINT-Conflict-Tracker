// W6 ETL ingestion & embedding model (Admin; FR1, FR8; UC01, UC02).
// Loading data and computing embeddings run in Python with the database
// password, so they are command-line steps: the console shows their history
// (etl_jobs), the table sizes and the embedding status, and can queue a
// "Regenerate embeddings" request for the next embed_reports.py run.
import { useCallback, useEffect, useState } from 'react'
import { getAdminOverview, requestEmbeddings, cancelEmbeddings } from '../../lib/admin'
import { formatNumber } from '../../lib/format'
import { formatDateTime, formatDuration } from './adminFormat'
import ErrorBanner from '../ErrorBanner'
import { useToast } from '../../lib/toast'

const UCDP_CMD = 'etl/.venv/bin/python etl/fetch_boundaries.py --out data/boundaries\netl/.venv/bin/python etl/load_ucdp.py --ged ged261-csv.zip --boundaries-dir data/boundaries'
const EMBED_CMD = 'etl/.venv/bin/python etl/embed_reports.py --model-dir app/public/models/Xenova/all-MiniLM-L6-v2 --all'

export default function EtlPanel({ hidden }) {
  const [data, setData] = useState(null)
  const [error, setError] = useState(null)
  const [loading, setLoading] = useState(true)
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState(null)
  const toast = useToast()

  const load = useCallback(() => {
    setLoading(true)
    getAdminOverview()
      .then((d) => {
        setData(d)
        setError(null)
      })
      .catch((err) => setError(err.message))
      .finally(() => setLoading(false))
  }, [])
  // Load when shown, and again each time the section is shown (another
  // section may have changed the data).
  useEffect(() => {
    if (!hidden) load()
  }, [hidden, load])

  const act = (fn, done) => async () => {
    setBusy(true)
    setActionError(null)
    try {
      await fn()
      setConfirming(false)
      toast(done, { kind: 'success' })
      load()
    } catch (err) {
      setActionError(err.message)
    } finally {
      setBusy(false)
    }
  }

  const ucdp = data?.jobs.find((j) => j.source.startsWith('UCDP') && j.status === 'done')
  const emb = data?.embeddings
  const c = data?.counts

  return (
    <section className="admin-section" hidden={hidden} aria-labelledby="etl-title">
      <header className="admin-head">
        <h2 id="etl-title">ETL ingestion & embedding model</h2>
        <button type="button" className="btn-secondary btn-compact" onClick={load} disabled={loading}>
          {loading ? 'Loading…' : 'Refresh'}
        </button>
      </header>
      {error && <ErrorBanner inline onRetry={load} retrying={loading}>Could not load: {error}</ErrorBanner>}

      {data && (
        <>
          <h3>Data sources</h3>
          <div className="source-cards">
            <article className="admin-card source-card">
              <header>
                <strong>UCDP GED 26.1</strong>
                <span className="status status-done">Loaded</span>
              </header>
              <p className="muted small">Conflict events worldwide (2022–2025) with coordinates, deaths, UCDP conflict and source headlines (CC BY 4.0). Region polygons: geoBoundaries.</p>
              {ucdp ? (
                <p className="small">
                  Last run {formatDateTime(ucdp.finished_at ?? ucdp.started_at)}: {formatNumber(ucdp.rows_loaded)} loaded,{' '}
                  {formatNumber(ucdp.rows_rejected)} rejected by cleaning (of {formatNumber(ucdp.rows_read)} read).
                </p>
              ) : <p className="small muted">No completed run yet.</p>}
              <p className="small">Run from the repo root (needs <code>DATABASE_URL</code>; add <code>--dry-run</code> to check first):</p>
              <pre className="cmd">{UCDP_CMD}</pre>
            </article>
            <article className="admin-card source-card muted-card">
              <header>
                <strong>ACLED · Kaggle · ISW</strong>
                <span className="status status-none">No loader</span>
              </header>
              <p className="small">
                The requirements name these sources. Their loaders are not built (PLAN.md, Phase 2): UCDP GED is the
                open, citable event source this project uses instead.
              </p>
            </article>
          </div>
          <p className="muted small">
            Loading runs on the command line because it needs the database password, which never goes into the
            browser. Every run is recorded below.
          </p>

          <h3>Rows in the database</h3>
          <div className="count-tiles">
            {[
              ['Incidents', c.incidents, c.incidents_archived],
              ['Articles (OSINT reports)', c.articles, c.articles_archived],
              ['Article–incident links', c.article_links],
              ['Casualty rows', c.casualties],
              ['Locations', c.locations],
              ['Regions', c.regions],
              ['Countries', c.countries],
              ['Conflicts (UCDP)', c.conflicts],
              ['Weapons', c.weapons],
            ].map(([label, n, archived]) => (
              <div key={label} className="count-tile">
                <span className="count-value">{formatNumber(n)}</span>
                <span className="count-label">{label}</span>
                {archived != null && <span className="count-sub">{formatNumber(archived)} archived</span>}
              </div>
            ))}
          </div>

          <h3>Embedding model</h3>
          <div className="admin-card embed-card">
            <label className="field embed-model">
              <span>Model</span>
              <select value="all-MiniLM-L6-v2" disabled={busy} onChange={() => {}}>
                <option value="all-MiniLM-L6-v2">all-MiniLM-L6-v2 ({emb.dimensions}-dim)</option>
              </select>
              <small className="field-hint">
                The vector column is fixed at {emb.dimensions} numbers, so only {emb.dimensions}-dimension models fit (PLAN.md fix 4).
              </small>
            </label>
            <div className="embed-status">
              <p>
                <strong>{formatNumber(emb.embedded)}</strong> of {formatNumber(emb.total)} headlines have an embedding.
                {emb.last_run && <> Last run {formatDateTime(emb.last_run)}.</>}
              </p>
              {emb.queued ? (
                <div className="queued" role="status">
                  <p>
                    <span className="status status-queued">Queued</span> Regeneration requested{' '}
                    {formatDateTime(emb.queued.requested_at)}. The model runs in Python, so it starts when this
                    command is run (it marks the request done):
                  </p>
                  <pre className="cmd">{EMBED_CMD}</pre>
                  <button type="button" className="btn-link" onClick={act(cancelEmbeddings, 'Regeneration request cancelled.')} disabled={busy}>
                    Cancel request
                  </button>
                </div>
              ) : confirming ? (
                <div className="confirm-inline" role="group" aria-label="Confirm regeneration">
                  <p>
                    Queue a full regeneration? It re-embeds every headline (about 1–2 minutes) and rebuilds the
                    HNSW index the next time <code>embed_reports.py</code> runs.
                  </p>
                  <button type="button" className="btn-primary btn-compact" onClick={act(requestEmbeddings, 'Regeneration queued. It runs with the next embed_reports.py run.')} disabled={busy}>
                    {busy ? 'Queuing…' : 'Queue regeneration'}
                  </button>
                  <button type="button" className="btn-link" onClick={() => setConfirming(false)} disabled={busy}>Cancel</button>
                </div>
              ) : (
                <button type="button" className="btn-secondary btn-compact" onClick={() => setConfirming(true)}>
                  Regenerate embeddings
                </button>
              )}
              {actionError && <p className="field-error" role="alert">{actionError}</p>}
            </div>
          </div>

          <h3>Job history</h3>
          <div className="table-wrap">
            <table className="admin-table">
              <thead>
                <tr>
                  <th>Job</th><th>Source</th><th>Started</th><th>Took</th>
                  <th className="num">Rows read</th><th className="num">Loaded</th><th className="num">Rejected</th><th>Status</th>
                </tr>
              </thead>
              <tbody>
                {data.jobs.map((j) => (
                  <tr key={j.job_id} title={j.notes ?? undefined}>
                    <td className="num">{j.job_id}</td>
                    <td>{j.source}</td>
                    <td>{formatDateTime(j.started_at)}</td>
                    <td>{j.status === 'queued' ? '-' : formatDuration(j.started_at, j.finished_at)}</td>
                    <td className="num">{j.rows_read == null ? '-' : formatNumber(j.rows_read)}</td>
                    <td className="num">{j.rows_loaded == null ? '-' : formatNumber(j.rows_loaded)}</td>
                    <td className="num">{j.rows_rejected == null ? '-' : formatNumber(j.rows_rejected)}</td>
                    <td><span className={`status status-${j.status}`}>{j.status}</span></td>
                  </tr>
                ))}
                {data.jobs.length === 0 && (
                  <tr><td colSpan={8} className="muted">No ETL runs recorded.</td></tr>
                )}
              </tbody>
            </table>
          </div>
          <p className="muted small">Hover a row for its notes. "Rejected" counts rows the cleaning step dropped (outside the date window, imprecise location or date); the notes give the breakdown.</p>
        </>
      )}
    </section>
  )
}
