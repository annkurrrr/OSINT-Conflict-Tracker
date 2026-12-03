// W3 semantic search (Analyst, FR8, FR9, UC08).
// Type what you are looking for in plain words. The browser turns the text
// into a 384-number vector with all-MiniLM-L6-v2 (the same model that
// embedded the stored headlines), then the database ranks article headlines
// by cosine similarity using pgvector's HNSW index. Results match by MEANING,
// not by exact words. Each result is one news article with the incidents it
// describes; "View incident" opens the W4 detail modal.
import { useEffect, useRef, useState } from 'react'
import { getReportSources, semanticSearch } from '../lib/api'
import { embedText, onModelProgress, preloadModel } from '../lib/embedder'
import { typeColor, formatDate, formatNumber } from '../lib/format'
import ErrorBanner from './ErrorBanner'
import { CountrySelect } from './FilterPanel'

const EXAMPLES = [
  'attack on power stations and energy infrastructure',
  'drone hits apartment building at night',
  'airstrike on a refugee camp',
  'gunmen attack a village and kill farmers',
  'car bomb explodes near a market',
  'clashes between rival drug cartels',
]
const TOP_K_OPTIONS = [10, 20, 50]

const articleSearchUrl = (r) =>
  `https://www.google.com/search?q=${encodeURIComponent(`${r.source_name} ${r.title}`)}`

export default function SemanticSearch({ options, visible, onSelect }) {
  const [query, setQuery] = useState('')
  const [draft, setDraft] = useState({ source: '', from: '', to: '', type: '', country: '', topK: 20 })
  const [sources, setSources] = useState(null) // { sources, embedded_articles, total_articles }
  const [model, setModel] = useState({ status: 'loading', loaded: 0, total: 0, error: null })
  const [result, setResult] = useState(null)
  const [searched, setSearched] = useState(null)
  const [busy, setBusy] = useState(null) // null | 'embedding' | 'searching'
  const [error, setError] = useState(null) // search errors
  const [sourcesError, setSourcesError] = useState(null) // kept apart so a search never hides it
  const [timing, setTiming] = useState(null)
  const requestRef = useRef(0)

  const loadSources = () => {
    setSourcesError(null)
    getReportSources()
      .then(setSources)
      .catch((err) => setSourcesError(`Could not load the source list: ${err.message}`))
  }

  // Load the source list and start loading the model as soon as the page opens.
  useEffect(() => {
    loadSources()
    const stop = onModelProgress(({ loaded, total }) =>
      setModel((m) => (m.status === 'loading' ? { ...m, loaded, total } : m)))
    preloadModel()
      .then(() => setModel({ status: 'ready', loaded: 0, total: 0, error: null }))
      .catch((err) => setModel({ status: 'error', loaded: 0, total: 0, error: err.message }))
    return stop
  }, []) // eslint-disable-line react-hooks/exhaustive-deps -- run once on open

  const set = (field) => (e) => setDraft({ ...draft, [field]: e.target.value })
  const rangeInvalid = Boolean(draft.from && draft.to && draft.from > draft.to)
  const text = query.trim()
  const canSearch = text.length >= 3 && !rangeInvalid && !busy && model.status !== 'error'
  const noEmbeddings = sources && sources.embedded_articles === 0

  const run = async (q = text, filters = draft) => {
    if (q.length < 3 || rangeInvalid) return
    const requestId = ++requestRef.current
    const isCurrent = () => requestId === requestRef.current
    setError(null)
    try {
      setBusy('embedding')
      const t0 = performance.now()
      const vector = await embedText(q)
      if (!isCurrent()) return
      const t1 = performance.now()
      setBusy('searching')
      const data = await semanticSearch(vector, { ...filters, topK: Number(filters.topK) })
      if (!isCurrent()) return
      setResult(data)
      setSearched({ query: q, ...filters })
      setTiming({ embed: Math.round(t1 - t0), search: Math.round(performance.now() - t1) })
      if (model.status !== 'ready') setModel({ status: 'ready', loaded: 0, total: 0, error: null })
    } catch (err) {
      if (isCurrent()) setError(`Search failed: ${err.message}`)
    } finally {
      if (isCurrent()) setBusy(null)
    }
  }

  const submit = (e) => {
    e.preventDefault()
    if (canSearch) run()
  }
  const tryExample = (example) => {
    setQuery(example)
    if (!busy && model.status !== 'error') run(example)
  }

  const results = result?.results ?? []
  const pct = model.total ? Math.round((model.loaded / model.total) * 100) : null

  return (
    <div className="page" hidden={!visible}>
      {error && (
        <ErrorBanner onRetry={canSearch ? () => run() : undefined} retrying={Boolean(busy)}>{error}</ErrorBanner>
      )}
      {sourcesError && <ErrorBanner onRetry={loadSources}>{sourcesError}</ErrorBanner>}
      <main className="workspace">
        <aside className="filters">
          <form onSubmit={submit} noValidate className="semantic-form">
            <h2>Semantic search</h2>

            <label className="field">
              <span>Describe what you are looking for</span>
              <textarea
                rows={3}
                value={query}
                maxLength={300}
                placeholder="e.g. attack on power stations"
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault()
                    if (canSearch) run()
                  }
                }}
              />
            </label>

            <label className="field">
              <span>Source</span>
              <select value={draft.source} onChange={set('source')}>
                <option value="">All sources</option>
                {(sources?.sources ?? []).map((s) => (
                  <option key={s.source_name} value={s.source_name}>
                    {s.source_name} ({formatNumber(s.articles)})
                  </option>
                ))}
              </select>
            </label>

            <label className="field">
              <span>Published from</span>
              <input type="date" value={draft.from} min={options.min_date ?? undefined} max={options.max_date ?? undefined} onChange={set('from')} />
            </label>
            <label className="field">
              <span>Published to</span>
              <input type="date" value={draft.to} min={options.min_date ?? undefined} max={options.max_date ?? undefined} onChange={set('to')} />
            </label>
            {rangeInvalid && <p className="field-error" role="alert">"Published from" must be on or before "Published to".</p>}

            <label className="field">
              <span>Incident type</span>
              <select value={draft.type} onChange={set('type')}>
                <option value="">All types</option>
                {options.event_types.map((t) => (
                  <option key={t} value={t}>{t}</option>
                ))}
              </select>
            </label>

            <CountrySelect
              countries={options.countries}
              value={draft.country}
              onChange={set('country')}
              label="Incident country"
            />

            <label className="field">
              <span>Number of results</span>
              <select value={draft.topK} onChange={set('topK')}>
                {TOP_K_OPTIONS.map((k) => (
                  <option key={k} value={k}>{k}</option>
                ))}
              </select>
            </label>

            <button type="submit" className="btn-primary" disabled={!canSearch}>
              {busy === 'embedding' ? 'Reading query…' : busy === 'searching' ? 'Searching…' : 'Search'}
            </button>
          </form>

          <p className="model-status" aria-live="polite">
            {model.status === 'loading' && (
              <>Loading the language model{pct != null ? ` (${pct}%)` : ''}… The first time takes a few seconds.</>
            )}
            {model.status === 'ready' && <>Model: all-MiniLM-L6-v2 · runs in your browser</>}
            {model.status === 'error' && <span className="field-error">Model failed to load: {model.error}</span>}
          </p>
        </aside>

        <section className="semantic-results" aria-label="Results">
          <header className="semantic-head">
            <div>
              <h2>Results</h2>
              {sources && (
                <p className="muted small">
                  Searching {formatNumber(sources.embedded_articles)} of {formatNumber(sources.total_articles)} articles by the meaning of their headlines
                </p>
              )}
            </div>
            {result && timing && (
              <p className="muted small timing">
                query → vector {formatNumber(timing.embed)} ms · database {formatNumber(timing.search)} ms
              </p>
            )}
          </header>

          {noEmbeddings && (
            <p className="stale-note semantic-warning">
              No headline has an embedding yet. Run <code>etl/embed_reports.py</code> (see README).
            </p>
          )}

          {!result && (
            <div className="semantic-empty">
              <p>Search by meaning, not by exact words. Try one of these:</p>
              <div className="chips">
                {EXAMPLES.map((ex) => (
                  <button key={ex} type="button" className="chip" onClick={() => tryExample(ex)} disabled={Boolean(busy)}>
                    {ex}
                  </button>
                ))}
              </div>
            </div>
          )}

          {result && results.length === 0 && (
            <p className="muted semantic-empty">No articles match these filters. Try removing a filter.</p>
          )}

          {results.length > 0 && (
            <>
              <p className="results-summary semantic-summary">
                Top {results.length} {results.length === 1 ? 'article' : 'articles'} for <strong>“{searched.query}”</strong>
              </p>
              <ol className="sem-list">
                {results.map((r) => (
                  <li key={r.article_id} className="sem-card">
                    <div className="sim" title="Cosine similarity between the query and the headline (1 = same meaning)">
                      <div className="sim-bar"><span style={{ width: `${Math.max(0, Math.min(1, r.similarity)) * 100}%` }} /></div>
                      <span className="sim-val">{Number(r.similarity).toFixed(2)}</span>
                    </div>
                    <p className="sem-title">{r.title}</p>
                    <p className="sem-meta">
                      <strong>{r.source_name}</strong> · {formatDate(r.published_date)}
                      {' · '}
                      <a href={articleSearchUrl(r)} target="_blank" rel="noopener noreferrer"
                         title="UCDP does not publish article links, so this searches the web for the outlet and headline">
                        Find article ↗
                      </a>
                    </p>
                    <ul className="sem-incidents">
                      {r.incidents.slice(0, 3).map((inc) => (
                        <li key={inc.incident_id}>
                          <span className="dot" style={{ background: typeColor(inc.event_type) }} />
                          <span className="sem-inc-text">
                            {inc.event_type} · {inc.location_name}, {inc.region}
                            {inc.country ? `, ${inc.country}` : ''} · {formatDate(inc.event_date)}
                          </span>
                          <button type="button" className="btn-small" onClick={() => onSelect(inc.incident_id)}>
                            View incident
                          </button>
                        </li>
                      ))}
                    </ul>
                    {r.incident_count > 3 && (
                      <p className="muted small">This article is linked to {r.incident_count} incidents; showing the first 3.</p>
                    )}
                  </li>
                ))}
              </ol>
            </>
          )}
        </section>
      </main>
    </div>
  )
}
