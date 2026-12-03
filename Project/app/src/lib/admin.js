// Admin console (Phase 5): sign-in and the admin functions in
// supabase/migrations/007_admin.sql. The database checks the admin role on
// every call; the checks here only decide what to show.
import { useEffect, useState } from 'react'
import { supabase } from './supabase'
import { call } from './api'

/** The current Supabase Auth session: undefined while loading, then a session or null. */
export function useSession() {
  const [session, setSession] = useState(undefined)
  useEffect(() => {
    let active = true
    supabase.auth.getSession().then(({ data }) => {
      if (active) setSession(data.session ?? null)
    })
    const { data } = supabase.auth.onAuthStateChange((_event, next) => setSession(next ?? null))
    return () => {
      active = false
      data.subscription.unsubscribe()
    }
  }, [])
  return session
}

/** True when the signed-in account has app_metadata.role = 'admin' (set in SQL only). */
export const isAdminSession = (session) => session?.user?.app_metadata?.role === 'admin'

export async function signIn(email, password) {
  const { error } = await supabase.auth.signInWithPassword({ email, password })
  if (error) throw new Error(error.message)
}

export async function signOut() {
  const { error } = await supabase.auth.signOut()
  if (error) throw new Error(error.message)
}

/** W6: job history, table counts, embedding status, recent console changes. */
export const getAdminOverview = () => call('admin_overview', {})
export const requestEmbeddings = () => call('admin_request_embeddings', {})
export const cancelEmbeddings = () => call('admin_cancel_embeddings', {})

/** W7: one page of matching records ({ total, rows }). */
export function findRecords({ table, olderThan, tier, country, status }, offset, limit) {
  return call('admin_find_records', {
    p_table: table,
    p_older_than: olderThan || null,
    p_tier: table === 'incidents' ? tier || null : null,
    p_status: status,
    p_offset: offset,
    p_limit: limit,
    p_ids_only: false,
    p_country_id: table === 'incidents' && country ? Number(country) : null,
  })
}

/** W7: the ids of every matching record ({ total, ids }). */
export function findRecordIds({ table, olderThan, tier, country, status }) {
  return call('admin_find_records', {
    p_table: table,
    p_older_than: olderThan || null,
    p_tier: table === 'incidents' ? tier || null : null,
    p_status: status,
    p_offset: 0,
    p_limit: 1,
    p_ids_only: true,
    p_country_id: table === 'incidents' && country ? Number(country) : null,
  })
}

// Rows per call (a signed-in request may run for 8 seconds).
export const CHUNK = { incidents: 1000, articles: 1000 }

/**
 * W7: archive, restore or delete `ids` in parts of CHUNK[table] rows. Each part
 * is one transaction. With dryRun nothing changes (one call) and the totals
 * say what would happen. onProgress({ done, total }) is called after each part.
 * Returns the summed { found, changed, casualties, weapon_links, article_links, articles }.
 */
export async function changeRecords(table, action, ids, { dryRun = false, onProgress } = {}) {
  // A dry run only counts, so the database takes up to 100,000 ids at once.
  const size = dryRun ? 100000 : CHUNK[table]
  const sum = { found: 0, changed: 0, casualties: 0, weapon_links: 0, article_links: 0, articles: 0 }
  for (let i = 0; i < ids.length; i += size) {
    const part = ids.slice(i, i + size)
    let r
    try {
      r = await call('admin_change_records', { p_table: table, p_action: action, p_ids: part, p_dry_run: dryRun })
    } catch (err) {
      err.partial = { ...sum, processed: i }
      throw err
    }
    for (const k of Object.keys(sum)) sum[k] += r[k] ?? 0
    onProgress?.({ done: Math.min(i + size, ids.length), total: ids.length })
  }
  return sum
}

/** W8: tiles, hourly chart, slowest functions and index statistics. */
export const getAdminMetrics = () => call('admin_metrics', {})
