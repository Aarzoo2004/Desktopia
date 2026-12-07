import type { FolderView } from '../data/types'

/** Windows folders the backend refuses (docs/settings-backend-contract.md: folder_not_allowed). Checked here only to explain it early. */
const SYSTEM_NAMES = new Set(['windows', 'program files', 'program files (x86)', 'programdata', 'appdata', '$recycle.bin', 'recycler'])

/** Why this folder cannot be chosen for a summary, or null when it can. The backend still has the last word. */
export function folderBlockReason(f: Pick<FolderView, 'path' | 'parentId' | 'systemProtected' | 'excludedFromIndex'>): string | null {
  const p = f.path.replace(/\//g, '\\')
  if (f.parentId === null || /^[A-Za-z]:\\?$/.test(p)) return 'A whole drive is too big to summarize. Open it and choose a folder.'
  if (p.startsWith('\\\\')) return 'Network folders are not allowed.'
  if (f.systemProtected || p.split('\\').some(s => SYSTEM_NAMES.has(s.toLowerCase()))) return 'System folders are off limits.'
  return null
}

/** Case-insensitive match of every word in `query` against the name or path. Empty query matches everything. */
export function matchesQuery(f: Pick<FolderView, 'name' | 'path'>, query: string): boolean {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return true
  const hay = `${f.name}\n${f.path}`.toLowerCase()
  return words.every(w => hay.includes(w))
}
