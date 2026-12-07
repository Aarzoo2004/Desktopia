import { useEffect, useRef, useState } from 'react'
import type { StorageNode } from '../data/mockStorageProvider'
import { buildGlobeLayout, buildGlobeLayoutSteps, type GlobeLayout } from './globeLayout'
import { perfAdd, perfTime } from './perf'

const SLICE_MS = 10 // longest stretch of layout work between two chances for the page to breathe (a single folder's partition can exceed it)

type Idle = (cb: () => void) => void
const later: Idle = cb => {
  const w = window as unknown as { requestIdleCallback?: (cb: () => void, o: { timeout: number }) => void }
  if (w.requestIdleCallback) w.requestIdleCallback(cb, { timeout: 250 })
  else window.setTimeout(cb, 0)
}

/**
 * The planet's layout, in two steps so the first planet appears fast:
 *  1. the first time: drives and their own folders only (cheap), built at once;
 *  2. the full layout, built in short slices between frames, swapped in when ready.
 * Shapes are cached per folder, so step 2 reuses step 1 and equals a one-go build. When the tree changes later
 * the old layout stays on screen until the new full one is ready (no flicker back to a coarse planet).
 */
export function useStagedLayout(root: StorageNode): GlobeLayout {
  const [layout, setLayout] = useState<GlobeLayout>(() => perfTime('layout.stage1', () => buildGlobeLayout(root, { maxDepth: 1 })))
  const latest = useRef(root)
  latest.current = root
  useEffect(() => {
    let cancelled = false
    const it = buildGlobeLayoutSteps(root)
    const slice = () => {
      if (cancelled) return
      const t0 = performance.now()
      for (;;) {
        const r = it.next()
        if (r.done) { perfAdd('layout.full.ready', performance.now()); setLayout(r.value); return }
        if (performance.now() - t0 > SLICE_MS) break
      }
      perfAdd('layout.slice', performance.now() - t0)
      later(slice)
    }
    later(slice)
    return () => { cancelled = true }
  }, [root])
  return layout
}
