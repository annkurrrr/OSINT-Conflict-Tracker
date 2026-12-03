// W1 filter panel: date range, incident type, country and region (Viewer filters, FR3/FR4),
// the weapon filter and the GeoJSON export button in Analyst mode (FR4, FR12), plus the map layer switch. Filter edits stay in a draft until
// "Apply filters" is pressed; the layer switch takes effect at once.
export default function FilterPanel({
  options,
  draft,
  onDraftChange,
  onApply,
  onReset,
  loading,
  count,
  layer,
  onLayerChange,
  analyst = false,
  onExport,
}) {
  const rangeInvalid = Boolean(draft.from && draft.to && draft.from > draft.to)
  const set = (field) => (e) => onDraftChange({ ...draft, [field]: e.target.value })

  const submit = (e) => {
    e.preventDefault()
    if (!rangeInvalid) onApply()
  }

  return (
    <aside className="filters">
      <form onSubmit={submit} noValidate>
        <h2>Filters</h2>

        <label className="field">
          <span>Date from</span>
          <input
            type="date"
            value={draft.from}
            min={options.min_date ?? undefined}
            max={options.max_date ?? undefined}
            onChange={set('from')}
          />
        </label>

        <label className="field">
          <span>Date to</span>
          <input
            type="date"
            value={draft.to}
            min={options.min_date ?? undefined}
            max={options.max_date ?? undefined}
            onChange={set('to')}
          />
        </label>

        {rangeInvalid && (
          <p className="field-error" role="alert">"Date from" must be on or before "Date to".</p>
        )}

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
          onChange={(e) => onDraftChange({ ...draft, country: e.target.value, region: '' })}
        />

        <label className="field">
          <span>Region</span>
          <select value={draft.region} onChange={set('region')} disabled={!draft.country}>
            <option value="">{draft.country ? 'All regions' : 'Choose a country first'}</option>
            {regionsOf(options.regions, draft.country).map((r) => (
              <option key={r.region_id} value={String(r.region_id)}>{r.name}</option>
            ))}
          </select>
        </label>

        {analyst && <WeaponSelect weapons={options.weapons} value={draft.weapon} onChange={set('weapon')} />}

        <button type="submit" className="btn-primary" disabled={loading || rangeInvalid}>
          {loading ? 'Loading…' : 'Apply filters'}
        </button>
        <button type="button" className="btn-link" onClick={onReset} disabled={loading}>
          Reset
        </button>
      </form>

      <div className="field layer-field">
        <span>Map layer</span>
        <div className="segmented" role="radiogroup" aria-label="Map layer">
          {[['clusters', 'Clusters'], ['heatmap', 'Heatmap'], ['regions', 'Regions']].map(([value, label]) => (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={layer === value}
              className={layer === value ? 'active' : ''}
              onClick={() => onLayerChange(value)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {analyst && (
        <button type="button" className="btn-secondary export-btn" onClick={onExport} disabled={loading || count === 0}>
          Export GeoJSON
        </button>
      )}

      <p className="count" aria-live="polite">
        {loading ? 'Loading incidents…' : `${count.toLocaleString('en-GB')} incident${count === 1 ? '' : 's'} shown`}
      </p>
    </aside>
  )
}

/** The regions of one country (with incidents), by name. */
function regionsOf(regions, countryId) {
  if (!countryId) return []
  return regions.filter((r) => String(r.country_id) === String(countryId))
}

/** Countries grouped by continent (geoBoundaries / UN regions), by name: [[continent, [country, ...]], ...]. */
export function continentGroups(countries = []) {
  const groups = new Map()
  for (const c of countries) {
    const k = c.continent || 'Other'
    if (!groups.has(k)) groups.set(k, [])
    groups.get(k).push(c)
  }
  for (const list of groups.values()) list.sort((a, b) => a.name.localeCompare(b.name))
  return [...groups].sort(([a], [b]) => a.localeCompare(b))
}

/** Country filter: every country with visible incidents, grouped by continent, with its incident count. */
export function CountrySelect({ countries = [], value, onChange, label = 'Country' }) {
  return (
    <label className="field">
      <span>{label}</span>
      <select value={value ?? ''} onChange={onChange}>
        <option value="">All countries ({countries.length})</option>
        {continentGroups(countries).map(([continent, list]) => (
          <optgroup key={continent} label={continent}>
            {list.map((c) => (
              <option key={c.country_id} value={String(c.country_id)}>
                {c.name} ({c.incidents.toLocaleString('en-GB')})
              </option>
            ))}
          </optgroup>
        ))}
      </select>
    </label>
  )
}

/** Analyst weapon filter (FR4). Lists only weapons linked to at least one incident. */
export function WeaponSelect({ weapons = [], value, onChange }) {
  return (
    <label className="field">
      <span>Weapon <em className="field-tag">Analyst</em></span>
      <select value={value} onChange={onChange}>
        <option value="">All weapons</option>
        {weapons.map((w) => (
          <option key={w.weapon_id} value={String(w.weapon_id)}>
            {w.name} ({w.incidents})
          </option>
        ))}
      </select>
      <small className="field-hint">Only incidents whose source headlines name the weapon.</small>
    </label>
  )
}
