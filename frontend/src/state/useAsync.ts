import { useCallback, useEffect, useRef, useState } from 'react'
import type { Meta, Result } from '../data/explorerService'

export type AsyncState<T> =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ok'; data: T; meta: Meta }
  | { status: 'error'; error: { code: string; message: string; retryAfterSeconds?: number } }

/** Runs a service call (re-run when `key` changes, or on `retry`). `null` key = do nothing. Late answers are ignored. */
export function useAsync<T>(call: () => Promise<Result<T>>, key: string | null) {
  const [state, setState] = useState<AsyncState<T>>({ status: 'idle' })
  const [attempt, setAttempt] = useState(0)
  const callRef = useRef(call)
  callRef.current = call

  useEffect(() => {
    if (key === null) { setState({ status: 'idle' }); return }
    let stale = false
    setState({ status: 'loading' })
    callRef.current().then(
      r => { if (!stale) setState(r.ok ? { status: 'ok', data: r.data, meta: r.meta } : { status: 'error', error: r.error }) },
      () => { if (!stale) setState({ status: 'error', error: { code: 'unknown', message: 'Something went wrong.' } }) },
    )
    return () => { stale = true }
  }, [key, attempt])

  const retry = useCallback(() => setAttempt(a => a + 1), [])
  return { state, retry }
}
