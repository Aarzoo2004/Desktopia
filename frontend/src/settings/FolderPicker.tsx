import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import type { FolderView, TreeIndex } from '../data/types'
import { formatBytes } from '../data/mockStorageProvider'
import { folderBlockReason, matchesQuery } from './folderRules'

const noSubscribe = () => () => {}
const MAX_VISITED = 4000
const MAX_RESULTS = 60

/** Loaded folders matching the query, biggest first. Only walks what the index has already loaded. */
export function searchLoadedFolders(index: TreeIndex, query: string): FolderView[] {
  const out: FolderView[] = []
  let visited = 0
  const stack = [...index.getChildren(index.getRoot().id)]
  while (stack.length && visited < MAX_VISITED) {
    const f = stack.pop() as FolderView
    visited++
    if (matchesQuery(f, query)) out.push(f)
    for (const c of index.getChildren(f.id)) stack.push(c)
  }
  return out.sort((a, b) => b.sizeBytes - a.sizeBytes).slice(0, MAX_RESULTS)
}

/**
 * Choose a folder from the index (nothing outside it can be picked): browse drive by drive with sizes, or search the
 * folders that are loaded. Whole drives and system folders are listed but cannot be chosen.
 */
export function FolderPicker({ index, selectedId, onSelect }: { index: TreeIndex; selectedId: string | null; onSelect: (f: FolderView | null) => void }) {
  const snap = index.lazy?.version ?? (() => 0)
  useSyncExternalStore(index.lazy?.subscribe ?? noSubscribe, snap, snap)
  const root = index.getRoot()
  const [cursor, setCursor] = useState(root.id)
  const [query, setQuery] = useState('')
  useEffect(() => { void index.lazy?.ensureChildren(cursor) }, [index, cursor])

  const searching = query.trim().length > 0
  const rows = useMemo(
    () => (searching ? searchLoadedFolders(index, query) : [...index.getChildren(cursor)].sort((a, b) => b.sizeBytes - a.sizeBytes)),
    // the lazy version bump re-renders this component; getChildren is read fresh each render, so no memo on it
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [searching, query, cursor, index, index.lazy?.version()],
  )
  const load = index.lazy?.state(cursor)
  const trail = (index.getPath(cursor) ?? [root.id]).map(id => index.getFolder(id)).filter((f): f is FolderView => !!f)

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="px-4 pt-3">
        <label className="sr-only" htmlFor="folder-search">Search folders</label>
        <input id="folder-search" type="search" value={query} onChange={e => setQuery(e.target.value)} placeholder="Search folders by name or path"
          className="w-full px-3 py-2 text-base text-white placeholder-white/45 outline-none focus-visible:ring-2 focus-visible:ring-white/70" style={{ background: 'rgba(255,255,255,0.09)', border: '1px solid rgba(255,255,255,0.15)' }} />
      </div>
      {searching ? (
        <div className="px-4 pt-2 text-xs text-white/60">{rows.length ? `${rows.length} ${rows.length === 1 ? 'folder' : 'folders'} found among those already loaded. Browse to load more.` : 'No loaded folder matches. Browse to load more folders.'}</div>
      ) : (
        <nav aria-label="Folder path" className="flex flex-wrap items-center gap-x-1 px-4 pt-2 text-sm text-white/70">
          <button type="button" onClick={() => setCursor(root.id)} className="underline-offset-2 hover:text-white hover:underline">All drives</button>
          {trail.filter(f => f.id !== root.id).map(f => (
            <span key={f.id} className="flex items-center gap-1">
              <span aria-hidden>›</span>
              <button type="button" onClick={() => setCursor(f.id)} className="underline-offset-2 hover:text-white hover:underline">{f.name}</button>
            </span>
          ))}
        </nav>
      )}
      <ul role="listbox" aria-label="Folders in the index" className="mt-2 min-h-[120px] flex-1 list-none overflow-y-auto px-4 pb-2" style={{ scrollbarWidth: 'thin', scrollbarColor: 'rgba(255,255,255,0.3) transparent' }}>
        {rows.map(f => {
          const block = folderBlockReason(f)
          const selected = f.id === selectedId
          return (
            <li key={f.id} role="option" aria-selected={selected} aria-disabled={!!block} className="flex items-stretch gap-1 border-b border-white/10">
              <button type="button" disabled={!!block} onClick={() => onSelect(selected ? null : f)}
                className="flex min-w-0 flex-1 items-center gap-3 px-2 py-2 text-left hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:bg-transparent"
                style={selected ? { background: 'rgba(104,72,44,0.6)' } : undefined} title={block ?? f.path}
                aria-label={`${f.name}, ${formatBytes(f.sizeBytes)}${block ? `. ${block}` : ''}`}>
                <span aria-hidden className="grid h-4 w-4 shrink-0 place-items-center rounded-full border border-white/60">{selected && <span className="h-2 w-2 rounded-full bg-white" />}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-base">{f.name}</span>
                  <span className="block truncate text-xs text-white/55">{block ?? f.path}</span>
                </span>
                <span className="shrink-0 text-sm tabular-nums text-white/80">{formatBytes(f.sizeBytes)}</span>
              </button>
              {(f.childFolderCount ?? 0) > 0 && (
                <button type="button" onClick={() => { setQuery(''); setCursor(f.id) }} aria-label={`Open ${f.name}`} title={`Open ${f.name}`} className="w-9 shrink-0 text-lg text-white/80 hover:bg-white/10">›</button>
              )}
            </li>
          )
        })}
        {!searching && load?.children === 'loading' && <li className="animate-pulse px-2 py-3 text-sm text-white/70" role="status">Loading folders…</li>}
        {!searching && load?.children === 'error' && (
          <li className="px-2 py-3 text-sm" role="alert">Could not load these folders. <button type="button" onClick={() => { void index.lazy?.ensureChildren(cursor) }} className="ml-1 px-2 py-0.5 font-bold hover:bg-white/15" style={{ background: 'rgba(255,255,255,0.09)' }}>Retry</button></li>
        )}
        {!searching && load?.children === 'done' && rows.length === 0 && <li className="px-2 py-3 text-sm text-white/70">No sub-folders listed here.</li>}
        {!searching && load?.childrenMore && load.children !== 'loading' && (
          <li className="py-2"><button type="button" onClick={() => { void index.lazy?.moreChildren(cursor) }} className="px-3 py-1.5 text-sm hover:bg-white/15" style={{ background: 'rgba(255,255,255,0.09)' }}>Show more folders</button></li>
        )}
      </ul>
    </div>
  )
}
