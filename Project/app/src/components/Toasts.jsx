// Toasts: brief confirmations ("File saved", "2 incidents archived") in the
// corner of the screen, read out by screen readers, gone after a few
// seconds. Errors that block a screen use <ErrorBanner> instead, which stays
// until it is fixed and has a Retry button. Also shows a notice while the
// browser is offline.
import { useCallback, useEffect, useRef, useState } from 'react'
import { ToastContext } from '../lib/toast'

const DURATION = { success: 5000, info: 5000, error: 9000 }
const ICON = { success: '✓', info: 'i', error: '!' }

export default function ToastProvider({ children }) {
  const [toasts, setToasts] = useState([])
  const timers = useRef(new Map())
  const counter = useRef(0)

  const dismiss = useCallback((id) => {
    clearTimeout(timers.current.get(id))
    timers.current.delete(id)
    setToasts((list) => list.filter((t) => t.id !== id))
  }, [])

  // toast(message, { kind, id, sticky }). The same id replaces an earlier toast.
  const toast = useCallback((message, { kind = 'info', id, sticky = false } = {}) => {
    const key = id ?? `t${++counter.current}`
    clearTimeout(timers.current.get(key))
    setToasts((list) => [...list.filter((t) => t.id !== key), { id: key, message, kind }].slice(-4))
    if (!sticky) timers.current.set(key, setTimeout(() => dismiss(key), DURATION[kind] ?? 5000))
    return key
  }, [dismiss])

  // Offline notice: stays until the connection is back.
  useEffect(() => {
    const offline = () => toast("You're offline. The map and searches can't reach the database until the connection is back.", { kind: 'error', id: 'offline', sticky: true })
    const online = () => {
      dismiss('offline')
      toast('Back online.', { kind: 'success', id: 'online' })
    }
    window.addEventListener('offline', offline)
    window.addEventListener('online', online)
    if (navigator.onLine === false) offline()
    return () => {
      window.removeEventListener('offline', offline)
      window.removeEventListener('online', online)
    }
  }, [toast, dismiss])

  useEffect(() => {
    const map = timers.current
    return () => map.forEach((t) => clearTimeout(t))
  }, [])

  return (
    <ToastContext.Provider value={toast}>
      {children}
      <div className="toasts" aria-live="polite" aria-relevant="additions">
        {toasts.map((t) => (
          <div key={t.id} className={`toast toast-${t.kind}`} role={t.kind === 'error' ? 'alert' : 'status'}>
            <span className="toast-icon" aria-hidden="true">{ICON[t.kind]}</span>
            <span className="toast-text">{t.message}</span>
            <button type="button" className="toast-close" onClick={() => dismiss(t.id)} aria-label="Dismiss">×</button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  )
}
