import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { OrbitState } from '../components/OrbitLoader'
import { markAuthRequired } from '../auth/authStore'
import type { SettingsApi } from './settingsApi'
import { runIndexing, runSummarize, type FlowControl, type FlowView } from './settingsFlow'

const sleep = (ms: number, signal: AbortSignal) => new Promise<void>(resolve => {
  if (signal.aborted) { resolve(); return }
  const t = window.setTimeout(resolve, ms)
  signal.addEventListener('abort', () => { window.clearTimeout(t); resolve() }, { once: true })
})

export type Job = { kind: 'index' } | { kind: 'summarize'; folder: string }

/** Runs one Settings job at a time and exposes it as the OrbitLoader's state. Leaving the page only stops watching. */
export function useSettingsRunner(api: SettingsApi): { orbit: OrbitState; busy: boolean; start: (job: Job) => void } {
  const [view, setView] = useState<FlowView>({ status: 'idle' })
  const run = useRef<{ control: FlowControl; abort: AbortController; job: Job } | null>(null)
  const dismissTimer = useRef<number | undefined>(undefined)

  const stop = useCallback(() => { run.current?.abort.abort(); run.current = null }, [])
  useEffect(() => () => { stop(); window.clearTimeout(dismissTimer.current) }, [stop])

  const start = useCallback((job: Job) => {
    stop()
    window.clearTimeout(dismissTimer.current)
    const abort = new AbortController()
    const deps = { api, sleep, signal: abort.signal, onView: (v: FlowView) => { if (!abort.signal.aborted) setView(v) } }
    const control = job.kind === 'index' ? runIndexing(deps) : runSummarize(deps, job.folder)
    run.current = { control, abort, job }
    void control.done.then(final => {
      if (abort.signal.aborted) return
      if (final.status === 'error' && final.authExpired) markAuthRequired()
      if (final.status === 'done') dismissTimer.current = window.setTimeout(() => setView(v => (v.status === 'done' ? { status: 'idle' } : v)), 2200)
    })
  }, [api, stop])

  const orbit = useMemo<OrbitState>(() => {
    const close = () => { stop(); setView({ status: 'idle' }) }
    switch (view.status) {
      case 'idle': return { status: 'idle' }
      case 'running': return {
        status: 'running', percent: view.percent, message: view.message, detail: view.detail,
        onCancel: view.cancelling ? undefined : () => { void run.current?.control.cancel() },
      }
      case 'done': return { status: 'done', message: view.detail ? `${view.message}. ${view.detail}` : view.message }
      case 'error': return {
        status: 'error', message: view.message, detail: view.detail, onClose: close,
        onRetry: view.retry && run.current ? () => { const j = run.current?.job; if (j) start(j) } : undefined,
      }
    }
  }, [view, stop, start])

  return { orbit, busy: view.status !== 'idle', start }
}
