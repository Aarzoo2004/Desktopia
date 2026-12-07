import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import type { RpcTransport } from '../data/live/LiveExplorerService'

let client: SupabaseClient | null | undefined

/** The browser client, built from the public URL + anon key in .env.local. null when they are not configured. */
export function getSupabase(): SupabaseClient | null {
  if (client !== undefined) return client
  const url = import.meta.env.VITE_SUPABASE_URL, key = import.meta.env.VITE_SUPABASE_ANON_KEY
  client = url && key ? createClient(url, key, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false } }) : null
  return client
}

const TIMEOUT_MS = 25_000

/** RpcTransport over supabase-js: `POST /rest/v1/rpc/<name>` with the signed-in user's access token. */
export const supabaseTransport: RpcTransport = async (fn, params) => {
  const sb = getSupabase()
  if (!sb) return { data: null, error: { message: 'Not configured', status: 0 } }
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS)
  try {
    const { data, error, status } = await sb.rpc(fn, params).abortSignal(ctrl.signal)
    return { data, status, error: error ? { message: error.message, code: error.code, hint: error.hint, details: error.details, status } : null }
  } catch (e) {
    return { data: null, error: { message: e instanceof Error && e.name === 'AbortError' ? 'timeout' : e instanceof Error ? e.message : 'network error', status: 0 } }
  } finally {
    clearTimeout(timer)
  }
}
