import { useEffect, useRef, type ReactNode } from 'react'
import { initAuth, useAuth } from '../auth/authStore'
import { LoginScreen } from './LoginScreen'

/** Live mode only: shows the sign-in screen until there is a session; sign-out or an expired token brings it back. */
export function AuthGate({ children }: { children: ReactNode }) {
  const auth = useAuth()
  useEffect(() => { void initAuth() }, [])
  // every fresh sign-in remounts the app (new key) so the tree reloads under the new session
  const sessions = useRef(0)
  const was = useRef(false)
  const signedIn = auth.status === 'signedIn'
  if (signedIn && !was.current) sessions.current++
  was.current = signedIn

  if (auth.status === 'loading') {
    return <div className="flex h-full w-full items-center justify-center text-sm font-bold text-white/80" style={{ background: '#05172c' }} role="status">Checking your sign-in…</div>
  }
  if (!signedIn) return <LoginScreen />
  return <div key={sessions.current} className="h-full w-full">{children}</div>
}
