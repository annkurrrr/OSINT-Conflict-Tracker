// W7 Manage records (Admin; FR13, UC03): find records by table, cut-off date,
// tier and status, tick them (or select every match), then archive, restore
// or delete. Archive hides rows from the map, the searches and the export;
// restore brings them back; delete removes them for good, with their
// casualty and weapon-link rows and their article links (an article left with
// no incident goes too). A confirm dialog always comes first
// and shows exactly what will change (a dry run in the database).
import { useCallback, useEffect, useRef, useState } from 'react'
import { findRecords, findRecordIds, changeRecords, getAdminOverview } from '../../lib/admin'
import { TIER_LABELS, formatDate, formatNumber } from '../../lib/format'
import { formatDateTime } from './adminFormat'
import ErrorBanner from '../ErrorBanner'
import { useToast } from '../../lib/toast'

const PAGE = 50
const EMPTY = { table: 'incidents', olderThan: '2023-01-01', tier: '', country: '', status: 'active' }
const NOUN = { incidents: ['incident', 'incidents'], articles: ['article', 'articles'] }
const noun = (table, n) => NOUN[table][n === 1 ? 0 : 1]

export default function RecordsPanel({ hidden, onDataChanged, countries = [] }) {
  const [draft, setDraft] = useState(EMPTY)
  const [query, setQuery] = useState(null) // the criteria of the shown results
  const [page, setPage] = useState(0)
  const [result, setResult] = useState(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(null)
  const [selected, setSelected] = useState(() => new Set())
  const [selecting, setSelecting] = useState(false)
  const [dialog, setDialog] = useState(null) // { action }
  const [log, setLog] = useState([])
  const requestRef = useRef(0)
  const toast = useToast()

  const loadLog = useCallback(() => {
    getAdminOverview().then((d) => setLog(d.log)).catch(() => {})
  }, [])
  useEffect(loadLog, [loadLog])

  const load = useCallback((q, p) => {
    const id = ++requestRef.current
    setLoading(true)
    setError(null)
    findRecords(q, p * PAGE, PAGE)
      .then((r) => {
        if (id === requestRef.current) setResult(r)
      })
      .catch((err) => {
        if (id === requestRef.current) setError(err.message)
      })
      .finally(() => {
        if (id === requestRef.current) setLoading(false)
      })
  }, [])

  const find = (e) => {
    e.preventDefault()
    const incidents = draft.table === 'incidents'
    const q = { ...draft, tier: incidents ? draft.tier : '', country: incidents ? draft.country : '' }
    setQuery(q)
    setPage(0)
    setSelected(new Set())
    load(q, 0)
  }
  const goPage = (p) => {
    setPage(p)
    load(query, p)
  }

  const rows = result?.rows ?? []
  const pages = result ? Math.max(1, Math.ceil(result.total / PAGE)) : 1
  const pageIds = rows.map((r) => r.id)
  const allOnPage = pageIds.length > 0 && pageIds.every((id) => selected.has(id))

  const toggle = (id) => {
    const next = new Set(selected)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    setSelected(next)
  }
  const togglePage = () => {
    const next = new Set(selected)
    pageIds.forEach((id) => (allOnPage ? next.delete(id) : next.add(id)))
    setSelected(next)
  }
  const selectAll = async () => {
    setSelecting(true)
    setError(null)
    try {
      const r = await findRecordIds(query)
      setSelected(new Set(r.ids))
    } catch (err) {
      setError(`Could not select every match: ${err.message}`)
    } finally {
      setSelecting(false)
    }
  }

  // Called when the confirm dialog closes after a change (summary = what changed).
  const done = (summary) => {
    if (summary) toast(summary, { kind: summary.startsWith('Stopped') ? 'error' : 'success' })
    setDialog(null)
    setSelected(new Set())
    load(query, page)
    loadLog()
    onDataChanged?.()
  }

  const table = query?.table ?? draft.table
  const n = selected.size

  return (
    <section className="admin-section" hidden={hidden} aria-labelledby="records-title">
      <header className="admin-head">
        <h2 id="records-title">Manage records</h2>
      </header>

      <form className="admin-card criteria" onSubmit={find}>
        <label className="field">
          <span>Table</span>
          <select value={draft.table} onChange={(e) => setDraft({ ...draft, table: e.target.value })}>
            <option value="incidents">Incidents</option>
            <option value="articles">Articles (OSINT reports)</option>
          </select>
        </label>
        <label className="field">
          <span>Older than</span>
          <input type="date" value={draft.olderThan} onChange={(e) => setDraft({ ...draft, olderThan: e.target.value })} />
        </label>
        <label className="field">
          <span>Verification tier</span>
          <select value={draft.table === 'incidents' ? draft.tier : ''} disabled={draft.table !== 'incidents'}
            onChange={(e) => setDraft({ ...draft, tier: e.target.value })}>
            <option value="">Any</option>
            {Object.entries(TIER_LABELS).map(([t, label]) => <option key={t} value={t}>{t} · {label}</option>)}
          </select>
        </label>
        <label className="field">
          <span>Country</span>
          <select value={draft.table === 'incidents' ? draft.country : ''} disabled={draft.table !== 'incidents'}
            onChange={(e) => setDraft({ ...draft, country: e.target.value })}>
            <option value="">Any</option>
            {[...countries].sort((a, b) => a.name.localeCompare(b.name)).map((c) => (
              <option key={c.country_id} value={String(c.country_id)}>{c.name}</option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Status</span>
          <select value={draft.status} onChange={(e) => setDraft({ ...draft, status: e.target.value })}>
            <option value="active">Active (on the map)</option>
            <option value="archived">Archived</option>
            <option value="all">All</option>
          </select>
        </label>
        <button type="submit" className="btn-primary" disabled={loading}>{loading ? 'Finding…' : 'Find'}</button>
      </form>
      <p className="muted small">
        "Older than" uses the event date for incidents and the publication date for articles. Leave it empty for all dates.
      </p>

      {error && (
        <ErrorBanner inline onRetry={query ? () => load(query, page) : undefined} retrying={loading}>{error}</ErrorBanner>
      )}

      {result && query && (
        <>
          <div className="records-bar">
            <p>
              <strong>{formatNumber(result.total)}</strong> {noun(query.table, result.total)} match
            </p>
            {result.total > 0 && n < result.total && (
              <button type="button" className="btn-link" onClick={selectAll} disabled={selecting}>
                {selecting ? 'Selecting…' : `Select all ${formatNumber(result.total)} matching`}
              </button>
            )}
            {n > 0 && <button type="button" className="btn-link" onClick={() => setSelected(new Set())}>Clear selection</button>}
          </div>

          <div className="table-wrap">
            <table className="admin-table records">
              <thead>
                {query.table === 'incidents' ? (
                  <tr>
                    <th className="check-col">
                      <input type="checkbox" checked={allOnPage} onChange={togglePage} disabled={!rows.length} aria-label="Select this page" />
                    </th>
                    <th className="num">ID</th><th>Date</th><th>Type</th><th>Location</th><th>Tier</th><th className="num">Articles</th><th>Status</th>
                  </tr>
                ) : (
                  <tr>
                    <th className="check-col">
                      <input type="checkbox" checked={allOnPage} onChange={togglePage} disabled={!rows.length} aria-label="Select this page" />
                    </th>
                    <th className="num">ID</th><th>Published</th><th>Source</th><th>Headline</th><th className="num">Incidents</th><th>Status</th>
                  </tr>
                )}
              </thead>
              <tbody className={loading ? 'loading' : ''}>
                {rows.map((r) => (
                  <tr key={r.id} className={selected.has(r.id) ? 'selected' : ''}>
                    <td className="check-col">
                      <input type="checkbox" checked={selected.has(r.id)} onChange={() => toggle(r.id)} aria-label={`Select ${r.id}`} />
                    </td>
                    <td className="num">{r.id}</td>
                    <td>{formatDate(r.date)}</td>
                    {query.table === 'incidents' ? (
                      <>
                        <td>{r.type}</td>
                        <td>{r.location}<span className="muted">, {r.region}, {r.country}</span></td>
                        <td><span className={`tier-mini tier-${r.tier}`} title={TIER_LABELS[r.tier]}>{r.tier}</span></td>
                        <td className="num">{r.reports}</td>
                      </>
                    ) : (
                      <>
                        <td>{r.source}</td>
                        <td className="headline">{r.title}</td>
                        <td className="num">
                          {r.incidents}
                          {r.incidents > 0 && r.incidents_visible === 0 && (
                            <span className="muted" title="Every incident it describes is archived, so the article is hidden too"> (all archived)</span>
                          )}
                        </td>
                      </>
                    )}
                    <td>
                      {r.archived_at
                        ? <span className="status status-archived" title={`Archived ${formatDateTime(r.archived_at)}`}>Archived</span>
                        : <span className="status status-active">Active</span>}
                    </td>
                  </tr>
                ))}
                {rows.length === 0 && (
                  <tr><td colSpan={8} className="muted">No {noun(query.table, 2)} match these criteria.</td></tr>
                )}
              </tbody>
            </table>
          </div>

          {result.total > PAGE && (
            <nav className="pager" aria-label="Pages">
              <button type="button" className="btn-small" onClick={() => goPage(page - 1)} disabled={page === 0 || loading}>‹ Previous</button>
              <span>Page {page + 1} of {formatNumber(pages)}</span>
              <button type="button" className="btn-small" onClick={() => goPage(page + 1)} disabled={page + 1 >= pages || loading}>Next ›</button>
            </nav>
          )}

          <div className="action-bar">
            <span><strong>{formatNumber(n)}</strong> selected</span>
            <button type="button" className="btn-secondary btn-compact" disabled={!n} onClick={() => setDialog({ action: 'archive' })}>Archive</button>
            <button type="button" className="btn-secondary btn-compact" disabled={!n} onClick={() => setDialog({ action: 'restore' })}>Restore</button>
            <button type="button" className="btn-danger btn-compact" disabled={!n} onClick={() => setDialog({ action: 'delete' })}>Delete</button>
          </div>
          <p className="muted small">
            Archive keeps rows off the map, searches and exports; Restore brings them back. Delete removes{' '}
            {query.table === 'incidents' ? 'the incidents with their casualty and weapon-link rows and article links (an article left describing no incident is removed too)' : 'the articles and their incident links'} for good.
            A confirm dialog opens first.
          </p>
        </>
      )}

      <h3>Recent changes</h3>
      {log.length ? (
        <div className="table-wrap">
          <table className="admin-table">
            <thead><tr><th>When</th><th>Who</th><th>Action</th><th>Table</th><th className="num">Changed</th></tr></thead>
            <tbody>
              {log.map((l, i) => (
                <tr key={`${l.at}-${i}`}>
                  <td>{formatDateTime(l.at)}</td>
                  <td>{l.email ?? '-'}</td>
                  <td>{l.action}</td>
                  <td>{l.table_name ?? '-'}</td>
                  <td className="num">{l.changed == null ? '-' : formatNumber(l.changed)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <p className="muted small">No changes made from the console yet.</p>}

      {dialog && (
        <ConfirmChange
          table={table}
          action={dialog.action}
          selectedIds={selected}
          onCancel={() => setDialog(null)}
          onDone={done}
        />
      )}
    </section>
  )
}

const VERB = { archive: 'Archive', restore: 'Restore', delete: 'Delete' }

// Confirm dialog: a dry run first (nothing changes) to show exactly what the
// action will do, then the real change in parts with a progress bar.
function ConfirmChange({ table, action, selectedIds, onCancel, onDone }) {
  const [ids] = useState(() => [...selectedIds]) // fixed when the dialog opens
  const [plan, setPlan] = useState(null)
  const [planError, setPlanError] = useState(null)
  const [typed, setTyped] = useState('')
  const [run, setRun] = useState({ status: 'idle' }) // idle | running | done | error
  const closeRef = useRef(null)

  useEffect(() => {
    let cancelled = false
    changeRecords(table, action, ids, { dryRun: true })
      .then((p) => { if (!cancelled) setPlan(p) })
      .catch((err) => { if (!cancelled) setPlanError(err.message) })
    return () => { cancelled = true }
  }, [table, action, ids])

  const running = run.status === 'running'
  const finished = run.status === 'done' || run.status === 'error'
  const summary = () => {
    const verb = action === 'delete' ? 'deleted' : action === 'archive' ? 'archived' : 'restored'
    if (run.status === 'done') return `${formatNumber(run.result.changed)} ${noun(table, run.result.changed)} ${verb}.`
    if (run.status === 'error') return `Stopped: ${run.error}`
    return null
  }
  const close = () => (finished ? onDone(summary()) : onCancel())
  // Escape closes, except while a change is running.
  const closeLatest = useRef(close)
  const runningRef = useRef(running)
  useEffect(() => {
    closeLatest.current = close
    runningRef.current = running
  })
  useEffect(() => {
    closeRef.current?.focus()
    const onKey = (e) => { if (e.key === 'Escape' && !runningRef.current) closeLatest.current() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const needsTyping = action === 'delete'
  const canRun = plan && plan.changed > 0 && !running && !finished && (!needsTyping || typed === 'DELETE')

  const go = async () => {
    setRun({ status: 'running', done: 0, total: ids.length })
    try {
      const r = await changeRecords(table, action, ids, {
        onProgress: (p) => setRun({ status: 'running', ...p }),
      })
      setRun({ status: 'done', result: r })
    } catch (err) {
      setRun({ status: 'error', error: err.message, partial: err.partial })
    }
  }

  const n = ids.length
  return (
    <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget && !running) close() }}>
      <div className="modal modal-confirm" role="alertdialog" aria-modal="true" aria-labelledby="confirm-title">
        <header className="modal-header">
          <h2 id="confirm-title">{VERB[action]} {formatNumber(n)} {noun(table, n)}?</h2>
          <button ref={closeRef} type="button" className="icon-btn" onClick={close} disabled={running} aria-label="Close">×</button>
        </header>
        <div className="confirm-body">
          {!plan && !planError && <p className="muted">Checking what will change…</p>}
          {planError && <p className="field-error" role="alert">Could not check: {planError}</p>}
          {plan && !finished && (
            <>
              {action === 'archive' && (
                <p>
                  <strong>{formatNumber(plan.changed)}</strong> {noun(table, plan.changed)} will be archived
                  {plan.changed < plan.found && <> ({formatNumber(plan.found - plan.changed)} already archived)</>}. They
                  disappear from {table === 'incidents' ? 'the map, the searches and the export' : 'the semantic search, the incident details and the export'}.
                  Nothing is deleted: <em>Restore</em> brings them back.
                </p>
              )}
              {action === 'restore' && (
                <p>
                  <strong>{formatNumber(plan.changed)}</strong> {noun(table, plan.changed)} will be restored
                  {plan.changed < plan.found && <> ({formatNumber(plan.found - plan.changed)} are not archived)</>} and
                  appear on the map and in the searches again.
                </p>
              )}
              {action === 'delete' && (
                <>
                  <p className="danger-text">
                    This permanently deletes <strong>{formatNumber(plan.changed)}</strong> {noun(table, plan.changed)}
                    {table === 'incidents' ? (
                      <> and their linked rows: <strong>{formatNumber(plan.casualties)}</strong> casualty rows,{' '}
                        <strong>{formatNumber(plan.weapon_links)}</strong> weapon links and{' '}
                        <strong>{formatNumber(plan.article_links)}</strong> article links
                        {plan.articles > 0 && <>, plus <strong>{formatNumber(plan.articles)}</strong> articles that describe no other incident</>}</>
                    ) : (
                      <> and their <strong>{formatNumber(plan.article_links)}</strong> incident links</>
                    )}. It cannot be undone; re-running the ETL is the only way back.
                  </p>
                  <label className="field">
                    <span>Type DELETE to confirm</span>
                    <input type="text" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" spellCheck={false} disabled={running} />
                  </label>
                </>
              )}
              {plan.changed === 0 && <p className="muted">Nothing to change for this selection.</p>}
              {plan.found < n && <p className="muted small">{formatNumber(n - plan.found)} of the selected rows no longer exist.</p>}
            </>
          )}
          {running && (
            <p className="progress-line" aria-live="polite">
              Working… {formatNumber(run.done)} of {formatNumber(run.total)}
              <progress max={run.total} value={run.done} />
            </p>
          )}
          {run.status === 'done' && (
            <p className="ok" role="status">
              Done: {formatNumber(run.result.changed)} {noun(table, run.result.changed)} {action === 'delete' ? 'deleted' : action === 'archive' ? 'archived' : 'restored'}
              {action === 'delete' && table === 'incidents' && <> ({formatNumber(run.result.casualties)} casualty rows, {formatNumber(run.result.weapon_links)} weapon links, {formatNumber(run.result.article_links)} article links, {formatNumber(run.result.articles)} articles)</>}.
            </p>
          )}
          {run.status === 'error' && (
            <p className="field-error" role="alert">
              Stopped: {run.error}
              {run.partial && run.partial.processed > 0 && <> The first {formatNumber(run.partial.processed)} were already {action === 'delete' ? 'deleted' : action === 'archive' ? 'archived' : 'restored'} ({formatNumber(run.partial.changed)} changed).</>}
            </p>
          )}
        </div>
        <footer className="modal-footer">
          <span className="export-status" />
          {finished ? (
            <button type="button" className="btn-primary" onClick={() => onDone(summary())}>Close</button>
          ) : (
            <>
              <button type="button" className="btn-secondary" onClick={onCancel} disabled={running}>Cancel</button>
              <button type="button" className={action === 'delete' ? 'btn-danger' : 'btn-primary'} onClick={go} disabled={!canRun}>
                {running ? 'Working…' : `${VERB[action]} ${formatNumber(plan?.changed ?? n)}`}
              </button>
            </>
          )}
        </footer>
      </div>
    </div>
  )
}
