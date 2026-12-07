import { useState } from 'react'
import { signIn, useAuth } from '../auth/authStore'

const parchment = { background: 'linear-gradient(#fffaf0, #f6e7c2)', border: '2px solid #c9a766', color: '#4a3417', boxShadow: '0 8px 20px rgba(20,30,50,0.35)' }
const field = { background: '#fffdf6', border: '2px solid #c9a766' }

/** Sign-in for live mode. The password goes straight to the auth API; it is never stored, logged or shown. */
export function LoginScreen() {
  const auth = useAuth()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const unconfigured = auth.status === 'unconfigured'
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (busy || !email.trim() || !password) return
    setBusy(true)
    try { await signIn(email, password) } finally { setBusy(false); setPassword('') }
  }
  return (
    <div className="flex h-full w-full items-center justify-center p-4" style={{ background: 'radial-gradient(ellipse at 50% 42%, #1f7597 0%, #0d3c5c 52%, #05172c 100%)' }}>
      <form onSubmit={submit} className="w-[min(380px,92vw)] rounded-2xl p-5 text-sm" style={parchment} aria-labelledby="signin-title">
        <div id="signin-title" className="text-base font-bold">Sign in to Desktopia</div>
        <p className="mt-1 text-xs opacity-80">This opens your own file index. It is read-only: nothing here can change your files.</p>
        {auth.status === 'signedOut' && auth.reason === 'expired' && (
          <div role="alert" className="mt-3 rounded-lg px-2 py-1.5 text-xs font-semibold" style={{ background: '#00000012' }}>Your sign-in has ended. Please sign in again.</div>
        )}
        {auth.status === 'signedOut' && auth.error && <div role="alert" className="mt-3 rounded-lg px-2 py-1.5 text-xs font-semibold" style={{ background: '#c2504a22' }}>{auth.error}</div>}
        {unconfigured && (
          <div role="alert" className="mt-3 rounded-lg px-2 py-1.5 text-xs font-semibold" style={{ background: '#c2504a22' }}>
            Live mode is not configured: the project address and public key are missing from .env.local (see .env.example).
          </div>
        )}
        <label className="mt-3 block text-xs font-bold">Email
          <input type="email" autoComplete="username" required value={email} onChange={e => setEmail(e.target.value)} disabled={unconfigured}
            className="mt-0.5 w-full rounded-md px-2 py-1.5 text-sm font-normal outline-none focus-visible:ring-2 focus-visible:ring-[#e08a1e]" style={field} />
        </label>
        <label className="mt-2 block text-xs font-bold">Password
          <input type="password" autoComplete="current-password" required value={password} onChange={e => setPassword(e.target.value)} disabled={unconfigured}
            className="mt-0.5 w-full rounded-md px-2 py-1.5 text-sm font-normal outline-none focus-visible:ring-2 focus-visible:ring-[#e08a1e]" style={field} />
        </label>
        <button type="submit" disabled={busy || unconfigured || !email.trim() || !password}
          className="mt-4 w-full rounded-full px-4 py-2 text-sm font-bold text-white shadow-md disabled:opacity-50" style={{ background: 'linear-gradient(#b98652, #96673a)', border: '2px solid #6b4423' }}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
      </form>
    </div>
  )
}
