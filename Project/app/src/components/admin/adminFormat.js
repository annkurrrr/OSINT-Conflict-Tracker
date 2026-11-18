// Small formatters for the admin console (local time, since admins act now).
const dateTime = new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
const hourFmt = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' })

/** ISO timestamp -> '16 Nov 2026, 15:19' (local time). */
export function formatDateTime(iso) {
  if (!iso) return '-'
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? iso : dateTime.format(d)
}

/** ISO timestamp -> '15:00' (local time). */
export const formatHour = (iso) => hourFmt.format(new Date(iso))

/** Time between two timestamps as '1 min 18 s' / '0.4 s'. */
export function formatDuration(start, end) {
  if (!start || !end) return '-'
  const s = (new Date(end) - new Date(start)) / 1000
  if (!(s >= 0)) return '-'
  if (s < 10) return `${s.toFixed(1)} s`
  if (s < 60) return `${Math.round(s)} s`
  const m = Math.floor(s / 60)
  return `${m} min ${Math.round(s - m * 60)} s`
}

/** Milliseconds as '42 ms' / '1.2 s'. */
export function formatMs(ms) {
  if (ms == null) return '-'
  if (ms === 0) return '0 ms'
  if (ms >= 1000) return `${(ms / 1000).toFixed(1)} s`
  return `${ms >= 10 ? Math.round(ms) : Number(ms).toFixed(1)} ms`
}
