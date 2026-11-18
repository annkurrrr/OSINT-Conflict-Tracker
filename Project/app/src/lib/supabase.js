import { createClient } from '@supabase/supabase-js'

const url = import.meta.env.VITE_SUPABASE_URL
const key = import.meta.env.VITE_SUPABASE_ANON_KEY

const isPlaceholder = (value) => !value || value.includes('your-')

// True when .env is missing or still has the example values.
export const configMissing = isPlaceholder(url) || isPlaceholder(key)

export const supabase = configMissing
  ? null
  // The session is kept (browser storage) so an admin stays signed in across
  // reloads. Viewers and analysts never sign in and use the public key only.
  : createClient(url, key, { auth: { persistSession: true, autoRefreshToken: true } })
