import { useEffect, useState } from 'react'
import type { TreeState } from '../state/useExplorerTree'

const parchment = { background: 'linear-gradient(#fffaf0, #f6e7c2)', border: '2px solid #c9a766', color: '#4a3417', boxShadow: '0 8px 20px rgba(20,30,50,0.35)' }

/**
 * Shown until the data has loaded. Loading is a skeleton; a failure shows the service's message
 * with a Retry button, and counts down when the service says how long to wait (rate limit).
 */
export function LoadGate({ state, onRetry }: { state: Exclude<TreeState, { status: 'ready' }>; onRetry: () => void }) {
  const wait = state.status === 'error' ? state.error.retryAfterSeconds : undefined
  const [left, setLeft] = useState(wait ?? 0)
  useEffect(() => {
    setLeft(wait ?? 0)
    if (!wait) return
    const t = window.setInterval(() => setLeft(l => Math.max(0, l - 1)), 1000)
    return () => window.clearInterval(t)
  }, [wait, state])

  return (
    <div className="flex h-full w-full items-center justify-center p-4" style={{ background: 'radial-gradient(ellipse at 50% 42%, #1f7597 0%, #0d3c5c 52%, #05172c 100%)' }}>
      <div className="w-[min(420px,92vw)] rounded-2xl p-5 text-sm" style={parchment} role={state.status === 'error' ? 'alert' : 'status'} aria-live="polite">
        {state.status === 'loading' ? (
          <>
            <div className="text-base font-bold">Loading Desktopia…</div>
            <div className="mt-3 space-y-2" aria-hidden>
              {[88, 64, 76].map((w, i) => <div key={i} className="h-3 animate-pulse rounded-full" style={{ width: `${w}%`, background: 'rgba(120,90,40,0.25)' }} />)}
            </div>
          </>
        ) : (
          <>
            <div className="text-base font-bold">{state.error.code === 'rate_limited' ? 'Slow down a moment' : state.error.code === 'empty' ? 'Nothing indexed yet' : 'Could not load the data'}</div>
            <p className="mt-1">{state.error.message}</p>
            {state.error.code !== 'empty' && <div className="mt-1 text-xs opacity-70">Error code: {state.error.code}{wait ? ` · try again in ${left}s` : ''}</div>}
            <button
              onClick={onRetry}
              disabled={left > 0}
              className="mt-3 rounded-full px-4 py-1.5 font-bold text-white shadow-md disabled:opacity-50"
              style={{ background: 'linear-gradient(#b98652, #96673a)', border: '2px solid #6b4423' }}
            >
              {left > 0 ? `Retry in ${left}s` : 'Retry'}
            </button>
          </>
        )}
      </div>
    </div>
  )
}
