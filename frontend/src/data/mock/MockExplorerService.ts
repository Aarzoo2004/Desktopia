import type {
  Capabilities, ContentHit, ContentSearchQuery, Crumb, Drive, ErrorCode, FileActionRequest, FileActionResult, FileCategory,
  FileContent, FileItem, FileMatch, FindFilesQuery, Folder, Meta, Page, Result, SpaceUsageQuery, SpaceUsageRow, UnusedQuery,
  UnusedRow, ExplorerService,
} from '../explorerService'
import raw from './mock-data.json'

/**
 * MockExplorerService: implements the ExplorerService contract over the synthetic dataset.
 * It is the ONLY file that reads mock-data.json. The dataset is never mutated: simulated actions
 * only return a preview, with `realFilesChanged: false`.
 *
 * `?simulate=slow|failure|ratelimit|empty` forces those states so each design can be reviewed.
 */
interface Dataset { drives: Drive[]; folders: Folder[]; files: FileItem[] }
const DATA = raw as unknown as Dataset

/** `?capacity=off`: drives come without label, totalBytes, usedBytes and freeBytes, like the live data today. */
export function readCapacityOff(): boolean {
  try { return new URLSearchParams(window.location.search).get('capacity') === 'off' } catch { return false }
}

export type Simulate = 'slow' | 'failure' | 'ratelimit' | 'empty' | null
export function readSimulate(): Simulate {
  try {
    const v = new URLSearchParams(window.location.search).get('simulate')
    return v === 'slow' || v === 'failure' || v === 'ratelimit' || v === 'empty' ? v : null
  } catch { return null }
}

type Fail = { code: ErrorCode; message: string; retryAfterSeconds?: number }
type Outcome<T> = { data: T; truncated?: boolean; nextCursor?: string } | { fail: Fail }

const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
const tokens = (s: string) => norm(s).split(/[^a-z0-9]+/).filter(Boolean)
function editDistance(a: string, b: string): number {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...new Array<number>(b.length).fill(0)])
  for (let j = 1; j <= b.length; j++) dp[0][j] = j
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
  }
  return dp[a.length][b.length]
}

function stripCapacity<D extends object>(d: D): D {
  const { label: _l, totalBytes: _t, usedBytes: _u, freeBytes: _f, ...rest } = d as Record<string, unknown>
  return rest as D
}

export class MockExplorerService implements ExplorerService {
  private drives = new Map(DATA.drives.map(d => [d.id, readCapacityOff() ? stripCapacity(d) : d]))
  private folders = new Map(DATA.folders.map(f => [f.id, f]))
  private files = new Map(DATA.files.map(f => [f.id, f]))
  private filesByFolder = new Map<string, FileItem[]>()
  private childrenOf = new Map<string, Folder[]>()

  constructor(private simulate: Simulate = readSimulate()) {
    for (const f of DATA.files) (this.filesByFolder.get(f.folderId) ?? this.filesByFolder.set(f.folderId, []).get(f.folderId)!).push(f)
    for (const f of DATA.folders) if (f.parentId) (this.childrenOf.get(f.parentId) ?? this.childrenOf.set(f.parentId, []).get(f.parentId)!).push(f)
  }

  // ------------------------------------------------------------------ envelope
  private meta(extra?: Partial<Meta>): Meta {
    return { source: 'mock', simulated: true, generatedAt: new Date().toISOString(), ...extra }
  }
  private async run<T>(fn: () => Outcome<T>): Promise<Result<T>> {
    // artificial latency so loading states are real (120-360 ms; slower with ?simulate=slow)
    const delay = this.simulate === 'slow' ? 2800 + Math.random() * 1800 : 120 + Math.random() * 240
    await new Promise(r => setTimeout(r, delay))
    if (this.simulate === 'failure') {
      return { ok: false, error: { code: 'temporarily_unavailable', message: 'The sample service is not responding (simulated failure).' }, meta: this.meta() }
    }
    if (this.simulate === 'ratelimit') {
      return { ok: false, error: { code: 'rate_limited', message: 'Too many requests (simulated rate limit).', retryAfterSeconds: 8 }, meta: this.meta() }
    }
    const out = fn()
    if ('fail' in out) return { ok: false, error: out.fail, meta: this.meta() }
    return { ok: true, data: out.data, meta: this.meta({ truncated: out.truncated, nextCursor: out.nextCursor }) }
  }
  private notFound(what: string, id: string): { fail: Fail } {
    return { fail: { code: 'not_found', message: `No ${what} with id "${id}" in the sample data.` } }
  }
  /** `?simulate=empty`: every folder looks empty (no files, no sub-folders) */
  private shape(f: Folder): Folder {
    if (this.simulate !== 'empty') return f
    return { ...f, fileCount: 0, directFileCount: 0, listedFileCount: 0, childFolderCount: 0, sizeBytes: 0, listingComplete: true }
  }
  private page<T>(rows: T[], page: Page | undefined, key: (t: T, k: NonNullable<Page['sort']>) => string | number): Outcome<T[]> {
    let out = rows
    if (page?.sort) {
      const k = page.sort
      out = [...rows].sort((a, b) => {
        const x = key(a, k), y = key(b, k)
        const c = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y))
        return page.descending ? -c : c
      })
    }
    const start = page?.cursor ? Number(page.cursor) || 0 : 0
    const end = page?.limit ? start + page.limit : out.length
    const more = end < out.length
    return { data: out.slice(start, end), truncated: more || undefined, nextCursor: more ? String(end) : undefined }
  }
  private inFolder(file: FileItem, folderId: string): boolean {
    for (let f = this.folders.get(file.folderId); f; f = f.parentId ? this.folders.get(f.parentId) : undefined) if (f.id === folderId) return true
    return false
  }

  // ------------------------------------------------------------------ capabilities
  getCapabilities(): Promise<Result<Capabilities>> {
    return this.run(() => ({
      data: {
        browse: 'available', fileDetails: 'available', findFiles: 'available', spaceUsage: 'available',
        unusedSuggestions: 'available', contentSearch: 'available', summaries: 'available',
        requestSummary: 'simulated', open: 'unconfirmed', reveal: 'unconfirmed',
        rename: 'simulated', move: 'simulated', delete: 'simulated', reindex: 'unconfirmed',
      } satisfies Capabilities,
    }))
  }

  // ------------------------------------------------------------------ browsing
  listDrives(): Promise<Result<Drive[]>> {
    return this.run(() => ({ data: [...this.drives.values()] as Drive[] }))
  }
  getFolder(folderId: string): Promise<Result<Folder>> {
    return this.run(() => { const f = this.folders.get(folderId); return f ? { data: this.shape(f) } : this.notFound('folder', folderId) })
  }
  listChildFolders(folderId: string, page?: Page): Promise<Result<Folder[]>> {
    return this.run(() => {
      if (!this.folders.has(folderId)) return this.notFound('folder', folderId)
      if (this.simulate === 'empty') return { data: [] }
      const kids = [...(this.childrenOf.get(folderId) ?? [])].sort((a, b) => (a.display?.order ?? 0) - (b.display?.order ?? 0))
      return this.page(kids, page, (f, k) => (k === 'name' ? f.name : k === 'size' ? f.sizeBytes : f.modifiedAt ?? ''))
    })
  }
  listFiles(folderId: string, page?: Page): Promise<Result<FileItem[]>> {
    return this.run(() => {
      const folder = this.folders.get(folderId)
      if (!folder) return this.notFound('folder', folderId)
      if (this.simulate === 'empty') return { data: [] }
      const out = this.page(this.filesByFolder.get(folderId) ?? [], page, (f, k) => (k === 'name' ? f.name : k === 'size' ? f.sizeBytes : f.modifiedAt))
      if ('fail' in out) return out
      // the index lists only some files of some folders: say so, so the UI can show "showing X of Y"
      return { ...out, truncated: out.truncated || folder.listingComplete === false || undefined }
    })
  }
  getFile(fileId: string): Promise<Result<FileItem>> {
    return this.run(() => { const f = this.files.get(fileId); return f ? { data: f } : this.notFound('file', fileId) })
  }
  getBreadcrumb(nodeId: string): Promise<Result<Crumb[]>> {
    return this.run(() => {
      const file = this.files.get(nodeId)
      const folder = this.folders.get(file ? file.folderId : nodeId)
      const drive = this.drives.get(nodeId) ?? (folder ? this.drives.get(folder.driveId) : undefined)
      if (!drive) return this.notFound('drive, folder or file', nodeId)
      const crumbs: Crumb[] = [{ id: drive.id, name: drive.label ?? this.folders.get(drive.rootFolderId)?.name ?? drive.letter, kind: 'drive' }]
      const chain: Folder[] = []
      for (let f = folder; f; f = f.parentId ? this.folders.get(f.parentId) : undefined) chain.unshift(f)
      // the drive's own root folder is represented by the drive crumb
      for (const f of chain) if (f.parentId !== null) crumbs.push({ id: f.id, name: f.name, kind: 'folder' })
      return { data: crumbs }
    })
  }

  // ------------------------------------------------------------------ search (read-only)
  findFiles(q: FindFilesQuery): Promise<Result<FileMatch[]>> {
    return this.run<FileMatch[]>(() => {
      if (this.simulate === 'empty') return { data: [] }
      const want = q.name ? tokens(q.name) : []
      const out: FileMatch[] = []
      for (const file of DATA.files) {
        if (q.kind && file.category !== q.kind) continue
        if (q.ext && norm(file.ext) !== norm(q.ext.replace(/^\./, ''))) continue
        if (q.folderId && !this.inFolder(file, q.folderId)) continue
        if (q.from || q.to) {
          const iso = q.dateField === 'created' ? file.createdAt : q.dateField === 'accessed' ? file.accessedAt : file.modifiedAt
          if (!iso) continue // a missing date can never match a date range
          if (q.from && iso < q.from) continue
          if (q.to && iso > q.to) continue
        }
        let match: FileMatch['match'] = 'exact'
        if (want.length) {
          const have = tokens(file.name), joined = norm(file.name)
          const exact = want.every(w => joined.includes(w))
          const similar = want.every(w => have.some(h => editDistance(w, h) <= (w.length > 4 ? 2 : 1)))
          if (exact) match = 'exact'
          else if (similar) match = 'similar'
          else continue
        }
        out.push({ file, match })
      }
      out.sort((a, b) => (a.match === b.match ? 0 : a.match === 'exact' ? -1 : 1))
      const limit = q.limit ?? 50
      return { data: out.slice(0, limit), truncated: out.length > limit || undefined }
    })
  }

  spaceUsage(q: SpaceUsageQuery): Promise<Result<SpaceUsageRow[]>> {
    return this.run<SpaceUsageRow[]>(() => {
      if (this.simulate === 'empty') return { data: [] }
      const limit = q.limit ?? 10
      const minBytes = (q.minMb ?? 0) * 1024 * 1024
      const files = DATA.files.filter(f => (!q.kind || f.category === q.kind) && (!q.folderId || this.inFolder(f, q.folderId)) && f.sizeBytes >= minBytes)
      if (q.what === 'files') {
        const rows = files.sort((a, b) => b.sizeBytes - a.sizeBytes)
        return { data: rows.slice(0, limit).map(file => ({ what: 'files' as const, file })), truncated: rows.length > limit || undefined }
      }
      if (q.what === 'folders') {
        const rows = DATA.folders
          .filter(f => f.parentId !== null && (!q.folderId || (f.id !== q.folderId && this.isInside(f, q.folderId))))
          .sort((a, b) => b.sizeBytes - a.sizeBytes)
        return { data: rows.slice(0, limit).map(folder => ({ what: 'folders' as const, folder })), truncated: rows.length > limit || undefined }
      }
      // by type: totals of LISTED files only (the mock cannot know the bytes of unlisted ones)
      const byExt = new Map<string, { ext: string; category: FileCategory; fileCount: number; totalBytes: number }>()
      for (const f of files) {
        const row = byExt.get(f.ext) ?? { ext: f.ext, category: f.category, fileCount: 0, totalBytes: 0 }
        row.fileCount++; row.totalBytes += f.sizeBytes
        byExt.set(f.ext, row)
      }
      const rows = [...byExt.values()].sort((a, b) => b.totalBytes - a.totalBytes)
      return { data: rows.slice(0, limit).map(r => ({ what: 'types' as const, ...r })), truncated: rows.length > limit || undefined }
    })
  }
  private isInside(folder: Folder, ancestorId: string): boolean {
    for (let f = folder.parentId ? this.folders.get(folder.parentId) : undefined; f; f = f.parentId ? this.folders.get(f.parentId) : undefined) if (f.id === ancestorId) return true
    return false
  }

  unusedFiles(q: UnusedQuery): Promise<Result<UnusedRow[]>> {
    return this.run<UnusedRow[]>(() => {
      if (this.simulate === 'empty') return { data: [] }
      const now = Date.now()
      const days = (iso?: string | null) => (iso ? Math.floor((now - Date.parse(iso)) / 86_400_000) : undefined)
      const rows: UnusedRow[] = []
      for (const file of DATA.files) {
        if (!file.cleanup) continue
        if (q.kind && file.category !== q.kind) continue
        if (q.category && file.cleanup.category !== q.category) continue
        if (q.folderId && !this.inFolder(file, q.folderId)) continue
        if (q.minMb && file.sizeBytes < q.minMb * 1024 * 1024) continue
        const m = days(file.modifiedAt), a = days(file.accessedAt)
        const unused = q.basis === 'accessed' ? (a ?? m) : q.basis === 'both' ? Math.min(m ?? Infinity, a ?? Infinity) : m
        if (unused === undefined || !Number.isFinite(unused)) continue
        if (q.days && unused < q.days) continue
        rows.push({ file, daysUnused: unused, hint: file.cleanup })
      }
      rows.sort((a, b) => b.file.sizeBytes - a.file.sizeBytes)
      const limit = q.limit ?? 20
      return { data: rows.slice(0, limit), truncated: rows.length > limit || undefined }
    })
  }

  searchContents(q: ContentSearchQuery): Promise<Result<ContentHit[]>> {
    return this.run<ContentHit[]>(() => {
      if (!q.query.trim()) return { fail: { code: 'invalid_input', message: 'Type something to search for.' } }
      if (this.simulate === 'empty') return { data: [] }
      const want = tokens(q.query)
      const hits: ContentHit[] = []
      for (const file of DATA.files) {
        if (q.kind && file.category !== q.kind) continue
        if (q.folderId && !this.inFolder(file, q.folderId)) continue
        const name = norm(file.name), tags = (file.content?.tags ?? []).map(norm), summary = norm(file.content?.summary ?? '')
        let matchedIn: ContentHit['matchedIn'] | null = null
        if (want.every(w => tags.some(t => t.includes(w)))) matchedIn = 'tags'
        else if (want.every(w => summary.includes(w))) matchedIn = 'summary'
        else if (want.every(w => name.includes(w))) matchedIn = 'name'
        if (!matchedIn) continue
        const text = file.content?.summary
        const at = text ? norm(text).indexOf(want[0]) : -1
        const snippet = text ? (at > 40 ? '…' : '') + text.slice(Math.max(0, at - 40), at + 100) + (text.length > at + 100 ? '…' : '') : undefined
        hits.push({ file, snippet, matchedIn })
      }
      const limit = q.limit ?? 20
      return { data: hits.slice(0, limit), truncated: hits.length > limit || undefined }
    })
  }

  getSummary(fileId: string): Promise<Result<FileContent>> {
    return this.run(() => {
      const file = this.files.get(fileId)
      if (!file) return this.notFound('file', fileId)
      if (!file.content) return { fail: { code: 'unsupported', message: 'Summaries exist only for folders chosen for content search.' } }
      return { data: file.content }
    })
  }

  // ------------------------------------------------------------------ actions (previews only)
  performAction(req: FileActionRequest): Promise<Result<FileActionResult>> {
    return this.run(() => {
      const file = this.files.get(req.fileId)
      if (!file) return this.notFound('file', req.fileId)
      const none = (status: FileActionResult['status'], message: string, preview?: FileActionResult['preview']): Outcome<FileActionResult> =>
        ({ data: { status, message, realFilesChanged: false, preview } })
      switch (req.action) {
        case 'open': case 'reveal':
          return none('unsupported', 'Not available: this tool only reads your files.')
        case 'rename':
          if (!req.newName?.trim()) return { fail: { code: 'invalid_input', message: 'A new name is required.' } }
          return none('simulated', 'Simulated. No file on your PC was changed.', { fileId: file.id, newName: req.newName.trim() })
        case 'move':
          if (!req.targetFolderId || !this.folders.has(req.targetFolderId)) return this.notFound('folder', req.targetFolderId ?? '')
          return none('simulated', 'Simulated. No file on your PC was changed.', { fileId: file.id, newFolderId: req.targetFolderId })
        case 'delete':
          return none('simulated', 'Simulated. No file on your PC was changed.', { fileId: file.id, removed: true })
      }
    })
  }
}
