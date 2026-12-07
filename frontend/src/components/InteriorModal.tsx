import { useEffect, useMemo, useRef, useState } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import type { FolderView, FileItem } from '../data/types'
import type { Point } from '../state/useVillageNavigation'
import { chooseVariant, type HouseVariant } from '../utils/villageGenerator'
import { KIND_LABEL, fileKind } from '../utils/fileKind'
import { formatCount, formatSize } from '../utils/format'
import { contentsWording } from '../utils/folderWording'
import { FileObjectArt, FilePreview } from './FileObject'
import { explorer } from '../data/explorerProvider'
import { CapabilityButton } from './CapabilityButton'
import { ConfirmSimulation } from './ConfirmSimulation'
import { ErrorNotice } from './ErrorNotice'
import { FileDetails } from './FileDetails'
import { IS_LIVE } from '../data/dataSource'
import type { FolderLoadState } from '../data/types'

const SPRING = { type: 'spring', stiffness: 320, damping: 22 } as const

const ROOF: Record<HouseVariant, [string, string]> = {
  cottage: ['#d4795a', '#b0583c'], library: ['#6a8fba', '#4a6d95'], studio: ['#b283c9', '#8a5da6'],
  workshop: ['#7fa05a', '#5d7d3e'], manor: ['#9c4a4a', '#7a3434'],
}
const ROOM_NAME: Record<HouseVariant, string> = {
  cottage: 'Cottage', library: 'Library', studio: 'Studio', workshop: 'Workshop', manor: 'Manor',
}

const wood = 'linear-gradient(#c8935a, #a9763f)'
const parchment = { background: 'linear-gradient(#fbf1d6, #f1e0b4)', border: '2px solid #c9a766', color: '#4a3417' }

interface Props {
  folder: FolderView
  origin: Point
  files: FileItem[]
  trashed: FileItem[]
  canEnter: boolean
  onClose: () => void
  onEnter: () => void
  onRename: (fileId: string, name: string) => void
  onDelete: (fileId: string) => void
  onRestore: (fileId: string) => void
  /** File to select on open (from a search result). */
  initialFileId?: string
  /** Ids whose name is a simulated preview. */
  previewIds?: ReadonlySet<string>
  /** live mode: the folder's files arrive page by page */
  paging?: { load: FolderLoadState; onMore: () => void }
}

export function InteriorModal({ folder, origin, files, trashed, canEnter, onClose, onEnter, onRename, onDelete, onRestore, initialFileId, previewIds, paging }: Props) {
  const reduce = useReducedMotion()
  const variant = chooseVariant(folder)
  const [roofA, roofB] = ROOF[variant]
  const [selectedId, setSelectedId] = useState<string | null>(initialFileId && files.some(f => f.id === initialFileId) ? initialFileId : files[0]?.id ?? null)
  const [renaming, setRenaming] = useState(false)
  const [draft, setDraft] = useState('')
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<{ error: { code: string; message: string; retryAfterSeconds?: number }; retry: () => void } | null>(null)
  const [note, setNote] = useState<{ text: string; undo?: string } | null>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  // files that arrive after the room opens (live paging): select the requested one, else the first
  const autoPicked = useRef(selectedId !== null)
  useEffect(() => {
    if (autoPicked.current || files.length === 0) return
    autoPicked.current = true
    setSelectedId(initialFileId && files.some(f => f.id === initialFileId) ? initialFileId : files[0].id)
  }, [files, initialFileId])

  // Panel scales out from the clicked house's screen position.
  const from = useMemo(() => ({
    x: origin.x - window.innerWidth / 2, y: origin.y - window.innerHeight / 2,
  }), [origin])

  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null
    closeRef.current?.focus()
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !renaming && !confirmDelete) onClose() }
    window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('keydown', onKey); prev?.focus?.() }
  }, [onClose, renaming, confirmDelete])

  // The index lists only some files of some folders: say how many of the folder's own files are on the shelves.
  const direct = folder.directFileCount ?? files.length
  const hidden = paging ? 0 : Math.max(0, direct - files.length - trashed.length) // simulated deletes are not "unlisted"; paged files are not hidden, just not loaded yet
  const listingNote = paging
    ? (paging.load.files === 'error' && files.length === 0 ? 'files could not be loaded' : paging.load.files === 'idle' || (paging.load.files === 'loading' && files.length === 0) ? 'loading files…' : paging.load.filesTotal === 0 ? 'no files listed directly here' : `showing ${formatCount(files.length)} of ${formatCount(paging.load.filesTotal)} files here`)
    : direct === 0 && files.length === 0 ? 'no files listed directly here'
    : hidden > 0 || folder.listingComplete === false ? `showing ${formatCount(files.length)} of ${formatCount(direct)} files here`
    : `${formatCount(files.length)} file${files.length === 1 ? '' : 's'} here`
  const filesPending = !!paging && (paging.load.files === 'loading' || paging.load.files === 'idle')
  const wording = contentsWording(folder, files.length, filesPending)
  const selected = files.find(f => f.id === selectedId) ?? null
  const rows = useMemo(() => {
    const out: FileItem[][] = []
    for (let i = 0; i < files.length; i += 3) out.push(files.slice(i, i + 3))
    return out.length ? out : [[]]
  }, [files])

  const startRename = () => { if (selected) { setDraft(selected.name); setRenaming(true) } }
  /** Every action goes through the service. Nothing is applied until the service answers; failures show a Retry. */
  const act = async (req: Parameters<typeof explorer.performAction>[0], onOk: (message: string) => void) => {
    setBusy(true); setFailure(null)
    const r = await explorer.performAction(req).catch(() => null)
    setBusy(false)
    if (!r) { setFailure({ error: { code: 'unknown', message: 'Something went wrong.' }, retry: () => void act(req, onOk) }); return }
    if (!r.ok) { setFailure({ error: r.error, retry: () => void act(req, onOk) }); return }
    if (r.data.status !== 'simulated') { setNote({ text: r.data.message }); return }
    onOk(r.data.message)
  }
  const commitRename = () => {
    const name = draft.trim()
    setRenaming(false)
    if (!selected || !name || name === selected.name) return
    const id = selected.id, old = selected.name
    void act({ action: 'rename', fileId: id, newName: name }, msg => {
      onRename(id, name)
      setNote({ text: `${msg} "${old}" now shows as "${name}" (preview).` })
    })
  }
  const doDelete = () => {
    if (!selected) return
    const id = selected.id, name = selected.name
    const idx = files.findIndex(f => f.id === id)
    const next = files[idx + 1] ?? files[idx - 1]
    void act({ action: 'delete', fileId: id }, msg => {
      setConfirmDelete(false)
      onDelete(id)
      setSelectedId(next?.id ?? null)
      setNote({ text: `${msg} "${name}" moved to the trash crate (preview).`, undo: id })
    })
  }

  const panelAnim = reduce
    ? { initial: { opacity: 0 }, animate: { opacity: 1 }, exit: { opacity: 0 } }
    : {
        initial: { opacity: 0, scale: 0.12, x: from.x, y: from.y },
        animate: { opacity: 1, scale: 1, x: 0, y: 0 },
        exit: { opacity: 0, scale: 0.12, x: from.x, y: from.y },
      }

  return (
    <motion.div
      className="fixed inset-0 z-50 flex items-center justify-center p-3"
      style={{ background: 'rgba(60,45,20,0.35)', backdropFilter: 'blur(2px)' }}
      initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
      onPointerDown={e => { if (e.target === e.currentTarget) onClose() }}
    >
      <motion.div
        role="dialog" aria-modal="true" aria-label={`Inside ${folder.name}`}
        className="flex max-h-[94vh] w-[min(980px,96vw)] flex-col overflow-hidden rounded-3xl"
        style={{ background: '#e9d3a8', border: '6px solid #8c5f31', boxShadow: '0 24px 60px rgba(50,30,10,0.5)' }}
        {...panelAnim}
        transition={reduce ? { duration: 0.15 } : SPRING}
      >
        {/* Roof */}
        <div className="relative flex items-center justify-between px-5 py-3" style={{ background: `linear-gradient(${roofA}, ${roofB})`, borderBottom: '4px solid #00000026' }}>
          <div>
            <div className="text-lg font-bold leading-5" style={{ color: '#fff7e6', textShadow: '0 2px 0 #00000040' }}>{folder.name}</div>
            <div className="text-xs" style={{ color: '#fff2d8' }}>
              {ROOM_NAME[variant]} · {formatSize(folder.sizeBytes)} · {IS_LIVE ? `${wording.inside} · ${wording.direct}` : `${formatCount(folder.fileCount)} files in all · ${listingNote}`}
            </div>
          </div>
          <button ref={closeRef} onClick={onClose} aria-label="Close" className="h-9 w-9 rounded-full text-lg font-bold shadow-md" style={parchment}>✕</button>
        </div>

        <div className="grid min-h-0 flex-1 grid-cols-1 overflow-y-auto md:grid-cols-[1fr_300px]">
          {/* Dollhouse room */}
          <div className="relative p-4" style={{ background: 'repeating-linear-gradient(90deg, #f6e8c6 0 28px, #f0dfb7 28px 56px)' }}>
            {(hidden > 0 || folder.excludedFromIndex || folder.systemProtected) && (
              <div className="mb-3 rounded-xl px-3 py-2 text-xs" style={parchment} role="note">
                {folder.systemProtected ? 'System folder: ' : folder.excludedFromIndex ? 'Not listed in the index: ' : ''}
                {hidden > 0
                  ? `${formatCount(hidden)} of the ${formatCount(direct)} files directly inside are counted in the size but not listed one by one.`
                  : 'its files are counted in the size but not listed one by one.'}
              </div>
            )}
            {(paging?.load.files === 'loading' || paging?.load.files === 'idle') && files.length === 0 && <div className="mb-3 animate-pulse text-sm font-semibold" style={{ color: '#6b4d24' }} role="status">Loading files…</div>}
            {paging?.load.files === 'error' && (
              <div className="mb-3 rounded-xl px-3 py-2 text-xs" style={parchment} role="alert">
                Could not load files: {paging.load.error?.message}
                <button onClick={paging.onMore} className="ml-2 rounded-full px-2 py-0.5 font-bold" style={{ background: '#00000014' }}>Retry</button>
              </div>
            )}
            {files.length === 0 && paging?.load.files !== 'loading' && paging?.load.files !== 'idle' && paging?.load.files !== 'error' && (IS_LIVE
              ? wording.body && <div className="mb-3 text-sm font-semibold" style={{ color: '#6b4d24' }} role="status">{wording.body}</div>
              : <div className="mb-3 text-sm font-semibold" style={{ color: '#6b4d24' }}>No files here{(folder.childFolderCount ?? 0) > 0 ? ` · ${folder.childFolderCount} sub-folder${folder.childFolderCount === 1 ? '' : 's'} to explore` : ''}</div>)}
            <div className="space-y-5">
              {rows.map((row, ri) => (
                <div key={ri}>
                  <div className="flex min-h-[116px] items-end justify-around gap-2 px-2">
                    <AnimatePresence mode="popLayout">
                      {row.map((f, i) => {
                        const active = f.id === selectedId
                        return (
                          <motion.button
                            key={f.id} layout={!reduce}
                            initial={reduce ? false : { y: -30, opacity: 0 }}
                            animate={{ y: active && !reduce ? -8 : 0, opacity: 1, scale: active ? 1.08 : 1 }}
                            exit={reduce ? { opacity: 0 } : { y: 70, opacity: 0, rotate: 14 }}
                            whileHover={reduce ? undefined : { y: -6 }}
                            transition={reduce ? { duration: 0 } : { ...SPRING, delay: ri * 0.05 + i * 0.04 }}
                            onClick={() => { setSelectedId(f.id); setRenaming(false) }}
                            aria-pressed={active}
                            aria-label={`${f.name}, ${KIND_LABEL[fileKind(f.name)]}, ${formatSize(f.sizeBytes)}`}
                            className="flex w-[30%] max-w-[150px] flex-col items-center rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-[#e08a1e]"
                            style={{ filter: active ? 'drop-shadow(0 0 12px rgba(255,190,60,0.95))' : undefined, ...(previewIds?.has(f.id) ? { opacity: 0.7, outline: '2px dashed #8c5f31', outlineOffset: 2 } : {}) }}
                          >
                            <FileObjectArt name={f.name} className="h-24 w-24" />
                            <span className="-mt-1 w-full truncate text-center text-[11px] font-semibold" style={{ color: '#5a3a1c' }}>{f.name}</span>
                            {previewIds?.has(f.id) && <span className="text-[9px] font-bold uppercase tracking-wide" style={{ color: '#8c5f31' }}>preview</span>}
                          </motion.button>
                        )
                      })}
                    </AnimatePresence>
                    {row.length === 0 && (!IS_LIVE || wording.trulyEmpty) && <div className="pb-6 text-sm italic" style={{ color: '#7a5a2c' }}>This shelf is empty.</div>}
                  </div>
                  <div className="h-3 rounded-sm" style={{ background: wood, boxShadow: '0 4px 0 #7d5430, 0 8px 10px rgba(0,0,0,0.25)' }} />
                </div>
              ))}
            </div>

            {paging && files.length < paging.load.filesTotal && paging.load.filesMore && paging.load.files !== 'error' && (
              <div className="mt-4 flex justify-center">
                <button onClick={paging.onMore} disabled={paging.load.files === 'loading'} className="rounded-full px-4 py-1.5 text-sm font-bold shadow disabled:opacity-60" style={parchment}>
                  {paging.load.files === 'loading' ? 'Loading…' : `Show more files (${formatCount(files.length)} of ${formatCount(paging.load.filesTotal)} shown)`}
                </button>
              </div>
            )}

            {/* Trash crate (simulated): never shown in live mode */}
            {!IS_LIVE && <div className="mt-6 flex items-center gap-3 rounded-xl p-2" style={{ background: '#00000012' }}>
              <div className="relative h-12 w-14 shrink-0">
                <FileObjectArt name="crate.zip" className="h-14 w-14" />
                {trashed.length > 0 && <span className="absolute -right-1 -top-1 rounded-full bg-[#c2504a] px-1.5 text-[11px] font-bold text-white">{trashed.length}</span>}
              </div>
              <div className="min-w-0 flex-1 text-xs" style={{ color: '#5a3a1c' }}>
                <div className="font-bold">Simulated trash crate</div>
                {trashed.length === 0
                  ? <div className="opacity-80">Deleted items would wait here. Real files are never touched.</div>
                  : (
                    <ul className="space-y-0.5">
                      {trashed.map(t => (
                        <li key={t.id} className="flex items-center justify-between gap-2">
                          <span className="truncate">{t.name}</span>
                          <button onClick={() => { onRestore(t.id); setSelectedId(t.id); setNote({ text: `Simulated: "${t.name}" put back on the shelf.` }) }} className="shrink-0 rounded-full px-2 py-0.5 font-bold" style={parchment}>Restore</button>
                        </li>
                      ))}
                    </ul>
                  )}
              </div>
            </div>}
          </div>

          {/* Selected file panel */}
          <div className="flex flex-col gap-3 p-4" style={{ background: 'linear-gradient(#e9d3a8, #dcc08c)', borderLeft: '4px solid #a9763f' }}>
            {selected ? (
              <>
                <div>
                  {renaming ? (
                    <input
                      autoFocus value={draft} onChange={e => setDraft(e.target.value)} onBlur={commitRename}
                      onKeyDown={e => { if (e.key === 'Enter') commitRename(); if (e.key === 'Escape') { e.stopPropagation(); setRenaming(false) } }}
                      aria-label="New file name" className="w-full rounded-md px-2 py-1 text-sm font-bold outline-none" style={parchment}
                    />
                  ) : <div className="break-words text-sm font-bold" style={{ color: '#4a3417' }}>{selected.name}</div>}
                  <div className="text-xs" style={{ color: '#6b4d24' }}>{KIND_LABEL[fileKind(selected.name)]} · {formatSize(selected.sizeBytes)}</div>
                </div>
                <FilePreview name={selected.name} />
                <FileDetails key={selected.id} file={selected} previewName={previewIds?.has(selected.id)} />
                {!IS_LIVE && <div className="grid grid-cols-2 gap-2">
                  <CapabilityButton cap="rename" onClick={startRename} disabled={busy}>Rename</CapabilityButton>
                  <CapabilityButton cap="delete" onClick={() => setConfirmDelete(true)} disabled={busy} isDanger>Delete</CapabilityButton>
                  <CapabilityButton cap="open" onClick={() => {}}>Open</CapabilityButton>
                  <CapabilityButton cap="reveal" onClick={() => {}}>Show in folder</CapabilityButton>
                </div>}
                {failure && !confirmDelete && <div className="rounded-xl p-2" style={parchment}><ErrorNotice error={failure.error} onRetry={failure.retry} compact /></div>}
              </>
            ) : (
              <div className="rounded-xl p-3 text-sm" style={parchment}>No file selected. Pick an object on a shelf to preview it.</div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center gap-3 px-4 py-3" style={{ background: wood, borderTop: '4px solid #7d5430' }}>
          <div className="min-w-0 flex-1 text-xs" style={{ color: '#fff4dc' }} aria-live="polite">
            {note ? (
              <span>{note.text}{note.undo && <button className="ml-2 rounded-full px-2 py-0.5 font-bold" style={parchment} onClick={() => { onRestore(note.undo!); setSelectedId(note.undo!); setNote({ text: 'Simulated: delete undone.' }) }}>Undo</button>}</span>
            ) : IS_LIVE ? 'Read-only: this tool never changes your files.' : 'Simulation mode: actions here only change what you see.'}
          </div>
          <button
            onClick={onEnter} disabled={!canEnter}
            title={canEnter ? undefined : IS_LIVE ? wording.noNeighborhoodHint : 'This folder has no sub-folders'}
            className="rounded-full px-5 py-2 text-sm font-bold shadow-md disabled:opacity-50"
            style={parchment}
          >
            {canEnter ? 'Enter Neighborhood →' : IS_LIVE ? 'No indexed sub-folders' : 'No sub-folders'}
          </button>
        </div>
      </motion.div>
      {confirmDelete && selected && (
        <ConfirmSimulation
          title="Simulate delete"
          body={`This previews moving "${selected.name}" to the trash crate.`}
          busy={busy}
          onConfirm={doDelete}
          onCancel={() => { setConfirmDelete(false); setFailure(null) }}
        >
          {failure && <div className="mt-2 rounded-lg p-2" style={{ background: '#00000012' }}><ErrorNotice error={failure.error} onRetry={failure.retry} compact /></div>}
        </ConfirmSimulation>
      )}
    </motion.div>
  )
}
