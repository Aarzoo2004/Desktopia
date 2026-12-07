import { useEffect, useState } from 'react'
import { OrbitLoader, type OrbitState } from './OrbitLoader'

/**
 * Development preview of the orbit loader, opened with ?loader=progress | indeterminate | error | done on the dev server.
 * It only simulates an operation so the loader can be looked at and tested; the real operations will drive OrbitLoader themselves.
 */
export function OrbitLoaderDemo({ mode }: { mode: string }) {
  const [state, setState] = useState<OrbitState>({ status: 'idle' })
  const [run, setRun] = useState(0)

  useEffect(() => {
    let p = 0
    let t: number | undefined
    if (mode === 'indeterminate') {
      setState({ status: 'running', message: 'Scanning your disk…', detail: 'No percentage is available for this step' })
    } else if (mode === 'error') {
      setState({ status: 'error', message: 'Could not finish', detail: 'The helper is not running on this PC.', onRetry: () => setRun(r => r + 1), onClose: () => setState({ status: 'idle' }) })
    } else if (mode === 'done') {
      setState({ status: 'done', message: 'Indexing finished' })
      t = window.setTimeout(() => setState({ status: 'idle' }), 1200)
    } else {
      setState({ status: 'running', percent: 0, message: 'Summarizing documents…', detail: 'Documents/Reports' })
      t = window.setInterval(() => {
        p += 5
        if (p >= 100) {
          window.clearInterval(t)
          setState({ status: 'done', message: 'Summaries are up to date' })
          t = window.setTimeout(() => setState({ status: 'idle' }), 1200)
        } else setState({ status: 'running', percent: p, message: 'Summarizing documents…', detail: `Document ${p / 5} of 20` })
      }, 700)
    }
    return () => { if (t) { window.clearInterval(t); window.clearTimeout(t) } }
  }, [mode, run])

  return <OrbitLoader state={state} />
}
