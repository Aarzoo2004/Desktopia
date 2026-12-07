import { useCallback, useMemo, useState } from 'react'
import type { FolderView, FileItem } from '../data/types'

interface Relocation { file: FileItem; origin: string; to: string }
interface OpsState {
  deleted: Record<string, true>
  renamed: Record<string, string>
  relocated: Record<string, Relocation>
}
const EMPTY: OpsState = { deleted: {}, renamed: {}, relocated: {} }

/**
 * SIMULATED file actions (delete, rename, move). They only change what the UI shows;
 * no real file is touched. A real implementation would await the filesystem bridge and
 * update this state only after the bridge reports success.
 */
export function useMockFileOps() {
  const [ops, setOps] = useState<OpsState>(EMPTY)

  /** Files currently located in a folder (including simulated moves), with simulated renames applied. */
  const locatedIn = useCallback((folder: FolderView): FileItem[] => {
    const own = folder.files.filter(f => !ops.relocated[f.id])
    const incoming = Object.values(ops.relocated).filter(r => r.to === folder.id).map(r => r.file)
    return [...own, ...incoming].map(f => ({ ...f, name: ops.renamed[f.id] ?? f.name }))
  }, [ops])

  const visibleFiles = useCallback((folder: FolderView) => locatedIn(folder).filter(f => !ops.deleted[f.id]), [locatedIn, ops.deleted])
  const trashedFiles = useCallback((folder: FolderView) => locatedIn(folder).filter(f => ops.deleted[f.id]), [locatedIn, ops.deleted])

  /** Folder with its file count and size adjusted for simulated moves and deletes. */
  const applyTo = useCallback((folder: FolderView): FolderView => {
    let count = 0, size = 0
    for (const f of folder.files) {
      const r = ops.relocated[f.id]
      if (r && r.to !== folder.id) { count -= 1; size -= f.sizeBytes }
      else if (!r && ops.deleted[f.id]) { count -= 1; size -= f.sizeBytes }
    }
    for (const r of Object.values(ops.relocated)) {
      if (r.to === folder.id && r.origin !== folder.id) {
        if (ops.deleted[r.file.id]) continue
        count += 1; size += r.file.sizeBytes
      }
    }
    if (count === 0 && size === 0) return folder
    return { ...folder, fileCount: Math.max(0, folder.fileCount + count), sizeBytes: Math.max(0, folder.sizeBytes + size) }
  }, [ops])

  return {
    /** Changes whenever any simulated edit happens; use it as a memo dependency. */
    state: ops,
    visibleFiles,
    trashedFiles,
    applyTo,
    deleteFile: useCallback((fileId: string) => setOps(o => ({ ...o, deleted: { ...o.deleted, [fileId]: true } })), []),
    restoreFile: useCallback((fileId: string) => setOps(o => {
      const deleted = { ...o.deleted }
      delete deleted[fileId]
      return { ...o, deleted }
    }), []),
    renameFile: useCallback((fileId: string, name: string) => setOps(o => ({ ...o, renamed: { ...o.renamed, [fileId]: name } })), []),
    /** Simulated move of files (currently in `fromId`) into another folder. */
    moveFiles: useCallback((fromId: string, files: FileItem[], toId: string) => setOps(o => {
      const relocated = { ...o.relocated }
      for (const f of files) {
        const origin = relocated[f.id]?.origin ?? fromId
        if (origin === toId) delete relocated[f.id]
        else relocated[f.id] = { file: f, origin, to: toId }
      }
      return { ...o, relocated }
    }), []),
    /** Files whose name is a simulated preview. */
    renamedIds: useMemo(() => new Set(Object.keys(ops.renamed)), [ops.renamed]),
    reset: useCallback(() => setOps(EMPTY), []),
    isDirty: useMemo(() => Object.keys(ops.relocated).length + Object.keys(ops.deleted).length + Object.keys(ops.renamed).length > 0, [ops]),
  }
}
