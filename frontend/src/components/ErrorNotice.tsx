import { useEffect, useState } from 'react'

/** A service error with its message, a Retry button, and a countdown when the service says how long to wait. */
export function ErrorNotice({ error, onRetry, compact }: { error: { code: string; message: string; retryAfterSeconds?: number }; onRetry: () => void; compact?: boolean }) {
  const wait = error.retryAfterSeconds
  const [left, setLeft] = useState(wait ?? 0)
  useEffect(() => {
    setLeft(wait ?? 0)
    if (!wait) return
    const t = window.setInterval(() => setLeft(l => Math.max(0, l - 1)), 1000)
    return () => window.clearInterval(t)
  }, [wait, error])
  return (
    <div role="alert" className={compact ? 'text-xs' : 'text-sm'}>
      <div className="font-bold">{error.code === 'rate_limited' ? 'Slow down a moment' : 'That did not work'}</div>
      <div>{error.message}</div>
      <div className="opacity-70">Error code: {error.code}{wait ? ` · try again in ${left}s` : ''}</div>
      <button
        onClick={onRetry} disabled={left > 0}
        className="mt-1.5 rounded-full px-3 py-1 text-xs font-bold text-white shadow disabled:opacity-50"
        style={{ background: 'linear-gradient(#b98652, #96673a)', border: '2px solid #6b4423' }}
      >
        {left > 0 ? `Retry in ${left}s` : 'Retry'}
      </button>
    </div>
  )
}
