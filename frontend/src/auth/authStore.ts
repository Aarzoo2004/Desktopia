import { useSyncExternalStore } from 'react'
import type { Session, SupabaseClient } from '@supabase/supabase-js'
import { LIVE_FIXTURES } from '../data/dataSource'
import { getSupabase } from './supabaseClient'

export type AuthState =
  | { status: 'loading' }
  | { status: 'unconfigured' }
  | { status: 'signedOut'; reason?: 'expired' | 'signedOut'; error?: string }
  | { status: 'signedIn'; email: string }

let state: AuthState = { status: 'loading' }
const listeners = new Set<() => void>()
const set = (s: AuthState) => { state = s; listeners.forEach(l => l()) }

export const subscribeAuth = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l) } }
export const getAuth = () => state
export const useAuth = () => useSyncExternalStore(subscribeAuth, getAuth, getAuth)

/** Fixture mode only: lets a test hook make the next sign-in succeed. Ignored otherwise. */
let fixtureOnSignIn: (() => void) | undefined
export const setFixtureSignInHook = (fn: () => void) => { fixtureOnSignIn = fn }

let started = false
let client: SupabaseClient | null = null
const emailOf = (s: Session | null) => s?.user?.email ?? 'signed in'

/** Reads the stored session once and then follows sign-in, silent token refresh and sign-out. Safe to call repeatedly. */
export async function initAuth(): Promise<void> {
  if (started) return
  started = true
  if (LIVE_FIXTURES) { set({ status: 'signedIn', email: 'fixture@example.test' }); return }
  client = getSupabase()
  if (!client) { set({ status: 'unconfigured' }); return }
  const { data } = await client.auth.getSession()
  set(data.session ? { status: 'signedIn', email: emailOf(data.session) } : { status: 'signedOut' })
  client.auth.onAuthStateChange((event, session) => {
    if (session) { set({ status: 'signedIn', email: emailOf(session) }); return }
    // SIGNED_OUT also fires when a refresh token is rejected: from the user's side that is an expired sign-in
    if (event === 'SIGNED_OUT' && state.status === 'signedIn') set({ status: 'signedOut', reason: 'expired' })
  })
}

/** Email + password. The password goes straight to the auth API; it is never stored or logged here. */
export async function signIn(email: string, password: string): Promise<void> {
  if (LIVE_FIXTURES) { fixtureOnSignIn?.(); set({ status: 'signedIn', email: email.trim() || 'fixture@example.test' }); return }
  if (!client) { set({ status: 'unconfigured' }); return }
  const { error } = await client.auth.signInWithPassword({ email: email.trim(), password })
  if (error) set({ status: 'signedOut', error: /invalid login/i.test(error.message) ? 'That email or password was not accepted.' : 'Could not sign in right now. Please try again.' })
  // success: onAuthStateChange moves the state to signedIn
}

export async function signOut(): Promise<void> {
  if (!LIVE_FIXTURES) await client?.auth.signOut()
  set({ status: 'signedOut', reason: 'signedOut' })
}

/** The signed-in user's current access token (refreshed by the Supabase client), or null. Handed only to the chat client; never logged. */
export async function getAccessToken(): Promise<string | null> {
  if (LIVE_FIXTURES) return 'fixture-token'
  const { data } = (await client?.auth.getSession()) ?? { data: { session: null } }
  return data.session?.access_token ?? null
}

/** The backend said "not allowed" (expired or missing token): show the sign-in screen. */
export function markAuthRequired(): void {
  if (state.status === 'signedIn') set({ status: 'signedOut', reason: 'expired' })
}
