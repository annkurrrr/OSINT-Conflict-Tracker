// W1 time slider (FR3): one bar per month shows how many incidents match the
// type / region / weapon filters. Drag the two handles, click a bar, or press
// play to step a window of months through time. Every change sets the same
// date filters as the "Date from" / "Date to" fields, so the map, the
// heatmap and the region counts all follow it.
import { useEffect, useMemo, useRef, useState } from 'react'
import { formatDate, formatNumber } from '../lib/format'

const STEP_MS = 1100 // time each month stays on screen while playing (after its data has loaded)
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

const monthLabel = (ym) => `${MONTHS[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`
const monthsBetween = (a, b) => (Number(b.slice(0, 4)) - Number(a.slice(0, 4))) * 12 + (Number(b.slice(5, 7)) - Number(a.slice(5, 7)))

/** 'YYYY-MM' -> last day of that month as 'YYYY-MM-DD' (UTC). */
function monthEnd(ym) {
  const d = new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0))
  return d.toISOString().slice(0, 10)
}

export default function TimeSlider({ months, from, to, minDate, maxDate, onChange, loading, error }) {
  const last = months.length - 1
  const clampIdx = (i) => Math.min(Math.max(i, 0), Math.max(last, 0))

  // Slider positions of the applied dates (no date = the first / last month).
  const applied = useMemo(() => {
    if (!months.length) return [0, 0]
    const first = months[0].month
    const lo = from ? clampIdx(monthsBetween(first, from.slice(0, 7))) : 0
    const hi = to ? clampIdx(monthsBetween(first, to.slice(0, 7))) : last
    return [Math.min(lo, hi), Math.max(lo, hi)]
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [months, from, to])

  // While a handle is being dragged, `drag` holds the positions on screen.
  const [drag, setDrag] = useState(null)
  const [lo, hi] = drag ?? applied
  const [playing, setPlaying] = useState(false)

  const commit = (a, b) => {
    const [l, h] = [Math.min(a, b), Math.max(a, b)]
    setDrag(null)
    let start = `${months[l].month}-01`
    let end = monthEnd(months[h].month)
    if (minDate && start < minDate) start = minDate
    if (maxDate && end > maxDate) end = maxDate
    if (start !== from || end !== to) onChange(start, end)
  }
  // Read the latest commit from the native listeners below.
  const commitRef = useRef(commit)
  useEffect(() => {
    commitRef.current = commit
  })

  // A range input's native "change" event fires when a drag ends (or on each
  // key press), unlike React's onChange, which fires on every movement.
  const loRef = useRef(null)
  const hiRef = useRef(null)
  useEffect(() => {
    const a = loRef.current
    const b = hiRef.current
    if (!a || !b) return
    const done = () => commitRef.current(Number(a.value), Number(b.value))
    a.addEventListener('change', done)
    b.addEventListener('change', done)
    return () => {
      a.removeEventListener('change', done)
      b.removeEventListener('change', done)
    }
  }, [months.length, error])

  const move = (which) => (e) => {
    setPlaying(false)
    const v = Number(e.target.value)
    // A handle cannot pass the other one.
    setDrag(which === 'lo' ? [Math.min(v, hi), hi] : [lo, Math.max(v, lo)])
  }

  // Play: move the selected window one month forward each step, waiting for
  // the map to finish loading the previous step. It stops at the last month.
  const play = () => {
    if (playing) {
      setPlaying(false)
      return
    }
    const width = hi - lo
    if (hi >= last) {
      // At the end: start again from the first month (one month at a time
      // if the whole range was selected).
      const w = width >= last ? 0 : width
      commit(0, w)
    }
    setPlaying(true)
  }
  useEffect(() => {
    if (!playing || loading) return
    const timer = setTimeout(() => {
      if (applied[1] >= last) {
        setPlaying(false)
        return
      }
      commitRef.current(applied[0] + 1, applied[1] + 1)
    }, STEP_MS)
    return () => clearTimeout(timer)
  }, [playing, loading, applied, last])

  if (error) {
    return <div className="time-slider time-slider-error" role="alert">Time slider unavailable: {error}</div>
  }
  if (!months.length) {
    return <div className="time-slider time-slider-empty muted">Loading the time slider…</div>
  }

  const peak = Math.max(1, ...months.map((m) => m.incidents))
  const selected = months.slice(lo, hi + 1).reduce((n, m) => n + m.incidents, 0)
  const rangeText = drag
    ? `${monthLabel(months[lo].month)} – ${monthLabel(months[hi].month)}`
    : from || to
      ? `${formatDate(from || minDate)} – ${formatDate(to || maxDate)}`
      : 'All dates'

  return (
    <div className="time-slider" aria-label="Time slider">
      <button
        type="button"
        className="play-btn"
        onClick={play}
        aria-label={playing ? 'Pause' : 'Play through the months'}
        title={playing ? 'Pause' : 'Play: step the selected months forward'}
      >
        {playing ? '❚❚' : '▶'}
      </button>
      <div className="ts-main">
        <div className="ts-head">
          <span className="ts-range">{rangeText}</span>
          <span className="muted">
            {hi - lo + 1} month{hi === lo ? '' : 's'} · {formatNumber(selected)} incidents
          </span>
        </div>
        <div className="ts-track">
          <div className="ts-bars" aria-hidden="true">
            {months.map((m, i) => (
              <span
                key={m.month}
                className={`ts-bar${i >= lo && i <= hi ? ' in' : ''}`}
                style={{ height: `${Math.max(4, (m.incidents / peak) * 100)}%` }}
                title={`${monthLabel(m.month)}: ${formatNumber(m.incidents)} incidents`}
                onClick={() => {
                  setPlaying(false)
                  commit(i, i)
                }}
              />
            ))}
          </div>
          <input
            ref={loRef}
            type="range"
            className="ts-handle"
            min={0}
            max={last}
            step={1}
            value={lo}
            onChange={move('lo')}
            aria-label="First month"
            aria-valuetext={monthLabel(months[lo].month)}
          />
          <input
            ref={hiRef}
            type="range"
            className="ts-handle"
            min={0}
            max={last}
            step={1}
            value={hi}
            onChange={move('hi')}
            aria-label="Last month"
            aria-valuetext={monthLabel(months[hi].month)}
          />
        </div>
        <div className="ts-ends" aria-hidden="true">
          <span>{monthLabel(months[0].month)}</span>
          <span>{monthLabel(months[last].month)}</span>
        </div>
      </div>
    </div>
  )
}
