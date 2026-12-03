// Top bar from the wireframes: brand, Map / Search / Admin tabs and the
// Interface switch. Viewer sees the map only; Analyst adds the Search tab
// (W2, W3), the weapon filter and export; Admin has the analyst tools plus
// the Admin tab (W6-W8, Phase 5), which asks for an admin sign-in.
export default function TopBar({ mode, onModeChange, tab, onTabChange }) {
  const analyst = mode === 'analyst' || mode === 'admin'
  const tabButton = (id, label, enabled, why) => (
    <button
      type="button"
      className={`tab${tab === id ? ' active' : ''}`}
      aria-current={tab === id ? 'page' : undefined}
      disabled={!enabled}
      title={enabled ? undefined : why}
      onClick={() => onTabChange(id)}
    >
      {label}
    </button>
  )

  return (
    <header className="topbar">
      <div className="brand">
        <span className="brand-mark" aria-hidden="true" />
        <span className="brand-name">OSINT Conflict Tracker</span>
        <span
          className="data-badge"
          title="Real conflict events worldwide from the UCDP Georeferenced Event Dataset 26.1 (Uppsala University), 1 Jan 2022 – 31 Dec 2025"
        >
          Data: UCDP GED 26.1
        </span>
      </div>

      <nav className="tabs" aria-label="Sections">
        {tabButton('map', 'Map', true)}
        {tabButton('search', 'Search', analyst, 'Switch the Interface to Analyst to use Search')}
        {tabButton('admin', 'Admin', mode === 'admin', 'Switch the Interface to Admin to use the admin console')}
      </nav>

      <label className="interface-switch">
        <span>Interface:</span>
        <select value={mode} onChange={(e) => onModeChange(e.target.value)} aria-label="Interface">
          <option value="viewer">Viewer</option>
          <option value="analyst">Analyst</option>
          <option value="admin">Admin</option>
        </select>
      </label>
    </header>
  )
}
