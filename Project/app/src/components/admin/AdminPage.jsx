// Admin console (Phase 5): W6 ETL + embedding model, W7 manage records,
// W8 query metrics. The page asks for a Supabase Auth sign-in first. Only an
// account whose app_metadata.role is 'admin' gets the console, and the
// database checks that role again on every admin call.
import { useState } from 'react'
import { useSession, isAdminSession, signIn, signOut } from '../../lib/admin'
import { useToast } from '../../lib/toast'
import EtlPanel from './EtlPanel'
import RecordsPanel from './RecordsPanel'
import MetricsPanel from './MetricsPanel'

const SECTIONS = [
  ['etl', 'ETL & embeddings', 'W6 · FR1, FR8 · UC01, UC02'],
  ['records', 'Manage records', 'W7 · FR13 · UC03'],
  ['metrics', 'Query metrics', 'W8 · FR14 · UC04'],
]

export default function AdminPage({ visible, onDataChanged, countries }) {
  const session = useSession()
  const toast = useToast()
  const [section, setSection] = useState('etl')
  const leave = () =>
    signOut()
      .then(() => toast('Signed out.', { kind: 'info' }))
      .catch((err) => toast(`Could not sign out: ${err.message}`, { kind: 'error' }))
  const [opened, setOpened] = useState({ etl: true })

  const open = (id) => {
    setSection(id)
    setOpened((o) => ({ ...o, [id]: true }))
  }

  let body
  if (session === undefined) {
    body = <p className="admin-status muted">Checking sign-in…</p>
  } else if (!session) {
    body = <SignIn />
  } else if (!isAdminSession(session)) {
    body = (
      <div className="admin-card admin-narrow">
        <h2>Not an admin account</h2>
        <p>
          You are signed in as <strong>{session.user.email}</strong>, but this account does not have the admin
          role. The database grants it in SQL (see <code>supabase/migrations/007_admin.sql</code>). After it is
          granted, sign out and sign in again.
        </p>
        <button type="button" className="btn-secondary" onClick={leave}>Sign out</button>
      </div>
    )
  } else {
    body = (
      <div className="admin-layout">
        <nav className="admin-nav" aria-label="Admin sections">
          <p className="admin-nav-title">Admin</p>
          {SECTIONS.map(([id, label, hint]) => (
            <button
              key={id}
              type="button"
              className={section === id ? 'active' : ''}
              aria-current={section === id ? 'page' : undefined}
              onClick={() => open(id)}
            >
              {label}
              <small>{hint}</small>
            </button>
          ))}
          <div className="admin-user">
            <span title={session.user.email}>{session.user.email}</span>
            <button type="button" className="btn-link" onClick={leave}>Sign out</button>
          </div>
        </nav>
        <div className="admin-main">
          {opened.etl && <EtlPanel hidden={section !== 'etl'} />}
          {opened.records && <RecordsPanel hidden={section !== 'records'} onDataChanged={onDataChanged} countries={countries} />}
          {opened.metrics && <MetricsPanel hidden={section !== 'metrics'} />}
        </div>
      </div>
    )
  }

  return (
    <div className="page admin-page" hidden={!visible}>
      {body}
    </div>
  )
}

function SignIn() {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const toast = useToast()

  const submit = async (e) => {
    e.preventDefault()
    if (!email || !password) return
    setBusy(true)
    setError(null)
    try {
      await signIn(email.trim(), password)
      toast(`Signed in as ${email.trim()}.`, { kind: 'success' })
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="admin-card admin-narrow sign-in" onSubmit={submit}>
      <h2>Admin sign-in</h2>
      <p className="muted small">
        The admin console changes data, so it needs an admin account (Supabase Auth). Viewers and analysts do not
        sign in.
      </p>
      <label className="field">
        <span>Email</span>
        <input type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required />
      </label>
      <label className="field">
        <span>Password</span>
        <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
      </label>
      {error && <p className="field-error" role="alert">{error}</p>}
      <button type="submit" className="btn-primary" disabled={busy || !email || !password}>
        {busy ? 'Signing in…' : 'Sign in'}
      </button>
    </form>
  )
}
