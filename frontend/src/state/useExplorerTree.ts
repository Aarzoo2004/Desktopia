import { useCallback, useEffect, useRef, useState } from 'react'
import type { ExplorerService } from '../data/explorerService'
import { IS_LIVE } from '../data/dataSource'
import { ExplorerError, loadTree } from '../data/loadTree'
import { LazyTree } from '../data/live/LazyTree'
import type { TreeIndex } from '../data/types'

export type TreeState =
  | { status: 'loading' }
  | { status: 'error'; error: { code: string; message: string; retryAfterSeconds?: number } }
  | { status: 'ready'; index: TreeIndex }

/** Loads the folder tree through the ExplorerService (async), with loading and error states and a retry. */
export function useExplorerTree(service: ExplorerService) {
  const [state, setState] = useState<TreeState>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  // one load per attempt: React StrictMode (dev) runs the effect twice, which must not read the index twice
  const loads = useRef(new Map<string, Promise<TreeIndex>>())

  useEffect(() => {
    let cancelled = false
    setState({ status: 'loading' })
    // live: only the drives and the first level are read up front; the rest is fetched as the user moves (see LazyTree)
    const key = `${attempt}`
    let load = loads.current.get(key)
    if (!load) { load = IS_LIVE ? LazyTree.create(service) : loadTree(service); loads.current.set(key, load) }
    load.then(
      index => {
        if (cancelled) return
        // a reachable backend with no indexed drive yet: say so, instead of showing an empty planet
        if (index.getChildren(index.getRoot().id).length === 0) setState({ status: 'error', error: { code: 'empty', message: 'No drives have been indexed yet. Run the indexer on your computer, then try again.' } })
        else setState({ status: 'ready', index })
      },
      (e: unknown) => {
        if (cancelled) return
        const err = e instanceof ExplorerError ? e : null
        setState({ status: 'error', error: { code: err?.code ?? 'unknown', message: err?.message ?? 'Something went wrong while loading.', retryAfterSeconds: err?.retryAfterSeconds } })
      },
    )
    return () => { cancelled = true }
  }, [service, attempt])

  const retry = useCallback(() => setAttempt(a => a + 1), [])
  return { state, retry }
}
