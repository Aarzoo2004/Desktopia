import { useCallback, useMemo, useState } from 'react'
import type { FolderView, TreeIndex } from '../data/types'

export interface Point { x: number; y: number }
export interface TransitionInfo { dir: 'in' | 'out'; origin: Point | null }

/**
 * Navigation state: a stack of folder ids from the root to the current village.
 * It only reads the loaded TreeIndex (built from ExplorerService), so it works the same for mock and real data.
 */
export function useVillageNavigation(provider: TreeIndex, version = 0) {
  const [path, setPath] = useState<string[]>(() => [provider.getRoot().id])
  const [transition, setTransition] = useState<TransitionInfo>({ dir: 'in', origin: null })

  const crumbs = useMemo(
    () => path.map(id => provider.getFolder(id)).filter((f): f is FolderView => !!f),
    [path, provider, version],
  )
  const current = crumbs[crumbs.length - 1]
  const children = useMemo(() => provider.getChildren(current.id), [provider, current.id, version])

  /** Move into a child folder's own village. `origin` is the screen point the transition grows from. */
  const enter = useCallback((id: string, origin: Point | null) => {
    if (!provider.getFolder(id)) return
    setTransition({ dir: 'in', origin })
    setPath(p => [...p, id])
  }, [provider])

  /** Jump to any ancestor village (index into crumbs). */
  const goTo = useCallback((index: number) => {
    setTransition({ dir: 'out', origin: null })
    setPath(p => (index >= 0 && index < p.length - 1 ? p.slice(0, index + 1) : p))
  }, [])

  /** Open the village of any folder directly (e.g. chosen on the planet): path = its ancestors + itself. */
  const jumpTo = useCallback((id: string) => {
    const next = provider.getPath(id)
    if (!next) return
    setTransition({ dir: 'in', origin: null })
    setPath(next)
  }, [provider])

  const up = useCallback(() => goTo(path.length - 2), [goTo, path.length])

  return { crumbs, current, children, transition, enter, goTo, jumpTo, up, canGoUp: path.length > 1 }
}
