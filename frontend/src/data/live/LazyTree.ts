import type { Drive, ExplorerService, FileItem, Folder, Meta, Result } from '../explorerService'
import { ExplorerError, PC_ID, driveBytes } from '../loadTree'
import type { FolderCategory, FolderLoadState, FolderView, LazyControls, TreeIndex } from '../types'
import { FOLDER_CATEGORY_OF, dominantCategory } from '../../utils/folderCategory'
import { perfAdd } from '../../utils/perf'
import { ancestorPaths, depthOfPath, driveIdOf, folderCategoryFromName, type GlobeStart, idOfPath, lastSegment, parentPathOf } from './rpcMap'

const CHILD_PAGE = 100 // the backend caps p_limit at 100
const FILE_PAGE = 50
const PARALLEL = 8
const PREFETCH_BUDGET = 120 // folder listings fetched in the background for the planet, in total
const PREFETCH_LEVEL_FANOUT = 40 // at most this many folders per level
const PREFETCH_START_DEPTH = 2 // regions down to this depth are fetched right after the first screen; deeper ones when the camera nears them
const GLOBE_START_DEPTH = 2 // levels of folders the one-call first screen asks for
const EMIT_QUIET_MS = 120 // background responses reach the UI in batches this far apart

/** ids of real folders look like paths ("c:\users"); the planet also has ids that are not folders (free space) */
const PATH_ID = /^[a-z]:[\\/]/i

type Err = { code: string; message: string; retryAfterSeconds?: number }
interface Slot {
  children: FolderLoadState['children']; files: FolderLoadState['files']
  childCursor?: string; fileCursor?: string
  error?: Err
}

function unwrap<T>(r: Result<T>): T {
  if (!r.ok) throw new ExplorerError(r.error.code, r.error.message, r.error.retryAfterSeconds)
  return r.data
}
const toErr = (e: unknown): Err => e instanceof ExplorerError ? { code: e.code, message: e.message, retryAfterSeconds: e.retryAfterSeconds } : { code: 'unknown', message: 'Something went wrong while loading.' }

function limiter(n: number) {
  let active = 0
  const waiting: Array<() => void> = []
  return async <T>(fn: () => Promise<T>): Promise<T> => {
    if (active >= n) await new Promise<void>(r => waiting.push(r))
    active++
    try { return await fn() } finally { active--; waiting.shift()?.() }
  }
}

/**
 * A tree that fills in as the user moves around (live mode). The first load reads the drives, their root folders
 * and the first level of folders; everything deeper (sub-folders, files) is fetched on demand, one page at a time.
 * Reads are synchronous like any TreeIndex; `lazy` says what has been fetched and fetches more.
 * Read-only: nothing here can change a file.
 */
export class LazyTree implements TreeIndex, LazyControls {
  drives: Drive[] = []
  meta: Meta
  indexedAt?: string
  lazy: LazyControls = this

  private views = new Map<string, FolderView>()
  private parent = new Map<string, string>()
  private kids = new Map<string, string[]>()
  private slots = new Map<string, Slot>()
  private inflight = new Map<string, Promise<void>>()
  private listeners = new Set<() => void>()
  private ver = 0
  private limit = limiter(PARALLEL)
  private pc!: FolderView
  private background = new Set<string>() // ids whose load was started by the prefetch (their notifications are batched)
  private reloading = new Map<string, Promise<unknown>>() // a refresh re-reading a folder: loads of that folder wait for it
  private paused = false
  private resumeWaiters: Array<() => void> = []
  private prefetched = 0
  private prefetchedIds = new Set<string>()
  private flushTimer?: ReturnType<typeof setTimeout>

  private constructor(private service: ExplorerService, meta: Meta) { this.meta = meta }

  // ------------------------------------------------------------ creation
  /** Drives + root folders + first level. Throws ExplorerError (the UI shows it with Retry). */
  static async create(service: ExplorerService, opts: { prefetch?: boolean } = {}): Promise<LazyTree> {
    // One call for the whole first screen when the backend offers it; any failure falls back to the individual calls.
    const start = await (service as ExplorerService & { globeStart?: (depth?: number) => Promise<Result<GlobeStart>> }).globeStart?.(GLOBE_START_DEPTH)
    if (start?.ok) {
      const t = new LazyTree(service, start.meta)
      t.applyGlobeStart(start.data, GLOBE_START_DEPTH)
      if (opts.prefetch !== false) void t.prefetchTo(PREFETCH_START_DEPTH)
      return t
    }
    const drivesRes = await service.listDrives()
    const t = new LazyTree(service, drivesRes.meta)
    t.drives = unwrap(drivesRes)
    // each drive's root row and its first page of folders are independent: ask for both at once
    await Promise.all(t.drives.map(async d => {
      const [root] = await Promise.all([
        t.limit(() => service.getFolder(d.rootFolderId)).then(unwrap),
        t.dedupe(`c:${d.rootFolderId}`, () => t.loadChildren(d.rootFolderId)),
      ])
      t.putRoot(root, d)
    }))
    t.rebuildPc()
    // the planet shows nested regions: keep filling the biggest folders level by level in the background
    // (the first screen does not wait), within a budget of requests
    if (opts.prefetch !== false) void t.prefetchTo(PREFETCH_START_DEPTH)
    return t
  }

  /** Fill the tree from api_globe_start's table: drives, root folders, and `depth` levels of folders already listed. */
  private applyGlobeStart(g: GlobeStart, depth: number): void {
    this.drives = g.drives
    g.roots.forEach((root, i) => this.putRoot(root, g.drives[i]))
    const byParent = new Map<string, Folder[]>()
    for (const f of g.folders) {
      this.put(f)
      if (f.parentId) { this.parent.set(f.id, f.parentId); const l = byParent.get(f.parentId); if (l) l.push(f); else byParent.set(f.parentId, [f]) }
    }
    for (const [pid, list] of byParent) {
      const s = this.slot(pid)
      const total = g.siblingTotals.get(pid) ?? list.length
      this.kids.set(pid, list.map(f => f.id))
      // complete only when every sibling came back; a parent the table cut (per-parent or total row cap) stays 'idle', so
      // on-demand loading fetches its first page as usual (rows already here are kept and not duplicated)
      s.childCursor = undefined
      if (list.length >= total) s.children = 'done'
    }
    // a root or folder that the table covered but that has no row below it simply has no indexed sub-folders
    for (const r of g.roots) { const s = this.slot(r.id); if (s.children === 'idle' && (r.childFolderCount ?? 0) === 0) s.children = 'done' }
    for (const f of g.folders) if (depth > 0 && (f.childFolderCount ?? 0) === 0) this.slot(f.id).children = 'done'
    this.rebuildPc()
    for (const pid of [...byParent.keys()].sort((a, b) => (this.views.get(b)?.depth ?? 0) - (this.views.get(a)?.depth ?? 0))) this.derive(pid) // deepest first: a parent's colour follows its children's
    // regions down to the table's depth are in: the background prefetch has nothing left to do for them
    for (const f of g.folders) if ((this.kids.get(f.id)?.length ?? 0) > 0) this.prefetchedIds.add(f.id)
    perfAdd('lazy.globeStart.rows', g.drives.length + g.folders.length)
  }

  // ------------------------------------------------------------ TreeIndex (synchronous reads)
  getRoot = () => this.pc
  getFolder = (id: string) => this.views.get(id)
  getChildren = (id: string): FolderView[] => (this.kids.get(id) ?? []).map(c => this.views.get(c)).filter((v): v is FolderView => !!v)
  getPath = (id: string): string[] | undefined => {
    if (id === PC_ID) return [PC_ID]
    const out: string[] = []
    for (let cur: string | undefined = id; cur; cur = this.parent.get(cur)) {
      out.unshift(cur)
      if (cur === PC_ID) return out
      if (!this.views.has(cur)) return undefined
    }
    return undefined
  }

  // ------------------------------------------------------------ LazyControls
  version = () => this.ver
  subscribe = (l: () => void) => { this.listeners.add(l); return () => { this.listeners.delete(l) } }
  state = (id: string): FolderLoadState => {
    const s = this.slots.get(id), f = this.views.get(id)
    const loadedKids = this.kids.get(id)?.length ?? 0
    const cc = f?.childFolderCount ?? 0, fc = f?.directFileCount ?? 0
    return {
      // a folder with nothing to fetch is done, whatever its slot says (the slot may only have been created, never loaded)
      children: s && s.children !== 'idle' ? s.children : cc === 0 ? 'done' : 'idle',
      childrenLoaded: loadedKids, childrenTotal: Math.max(cc, loadedKids),
      files: s && s.files !== 'idle' ? s.files : fc === 0 ? 'done' : 'idle',
      filesLoaded: f?.files.length ?? 0, filesTotal: Math.max(fc, f?.files.length ?? 0),
      childrenMore: s?.children === 'done' ? !!s.childCursor : loadedKids < Math.max(cc, loadedKids),
      filesMore: s?.files === 'done' ? !!s.fileCursor : (f?.files.length ?? 0) < Math.max(fc, f?.files.length ?? 0),
      error: s?.error,
    }
  }

  ensureChildren(id: string): Promise<void> {
    if (id === PC_ID) return Promise.resolve() // the drives are the root's children; they come from listDrives, never from a folder listing
    const s = this.slot(id), f = this.views.get(id)
    // a folder not known yet (opened from a link or a search): learn it and its ancestors first
    if (!f && PATH_ID.test(id)) return this.dedupe(`learn:${id}`, () => this.learn(id, s, 'children', () => this.ensureChildren(id)))
    if (!f || (f.childFolderCount ?? 0) === 0) { s.children = 'done'; return Promise.resolve() }
    if (s.children === 'done') return Promise.resolve() // first page is in; more pages come from moreChildren
    return this.dedupe(`c:${id}`, () => this.loadChildren(id))
  }
  /** Learn an unknown folder (and its ancestors), then continue; a failure is kept on the folder, never thrown into a click handler. */
  private async learn(id: string, s: Slot, which: 'children' | 'files', next: () => Promise<void>): Promise<void> {
    try { await this.ensureFolder(id); if (this.views.has(id)) await next() }
    catch (e) { s[which] = 'error'; s.error = toErr(e); this.emit() }
  }
  moreChildren(id: string): Promise<void> {
    const s = this.slot(id)
    if (s.children !== 'done') return this.ensureChildren(id)
    if (!s.childCursor) return Promise.resolve()
    return this.dedupe(`c:${id}`, () => this.loadChildren(id))
  }
  ensureFiles(id: string): Promise<void> {
    const s = this.slot(id), f = this.views.get(id)
    if (!f && PATH_ID.test(id)) return this.dedupe(`learn:${id}`, () => this.learn(id, s, 'files', () => this.ensureFiles(id)))
    if (!f || (f.directFileCount ?? 0) === 0) { s.files = 'done'; return Promise.resolve() }
    if (s.files === 'done') return Promise.resolve()
    return this.dedupe(`f:${id}`, () => this.loadFiles(id))
  }
  moreFiles(id: string): Promise<void> {
    const s = this.slot(id)
    if (s.files !== 'done') return this.ensureFiles(id)
    if (!s.fileCursor) return Promise.resolve()
    return this.dedupe(`f:${id}`, () => this.loadFiles(id))
  }

  /** Makes a folder known (and every ancestor), e.g. the folder of a search result. Folders without an index row are described from their files. */
  async ensureFolder(id: string): Promise<void> {
    if (this.views.has(id) && this.getPath(id)) return
    for (const path of ancestorPaths(id)) {
      const aid = idOfPath(path)
      if (this.views.has(aid)) continue
      const r = await this.limit(() => this.service.getFolder(aid))
      if (r.ok) this.put(r.data)
      else if (r.error.code === 'not_found') this.put(this.placeholder(path)) // under 1 MB and no files of its own: no row, still a place on the path
      else throw new ExplorerError(r.error.code, r.error.message, r.error.retryAfterSeconds)
    }
    this.emit()
  }

  pinFile(file: FileItem): void {
    const f = this.views.get(file.folderId)
    if (!f || f.files.some(x => x.id === file.id)) return
    this.views.set(f.id, { ...f, files: [file, ...f.files] })
    this.emit()
  }

  // ------------------------------------------------------------ loading
  private slot(id: string): Slot {
    let s = this.slots.get(id)
    if (!s) { s = { children: 'idle', files: 'idle' }; this.slots.set(id, s) }
    return s
  }
  private dedupe(key: string, work: () => Promise<void>): Promise<void> {
    const running = this.inflight.get(key)
    if (running) return running
    const p = work().finally(() => { this.inflight.delete(key) })
    this.inflight.set(key, p)
    return p
  }

  private async loadChildren(id: string): Promise<void> {
    const s = this.slot(id)
    const quiet = this.background.has(id)
    s.children = 'loading'; s.error = undefined; this.emit(quiet)
    try {
      await this.reloading.get(id) // a refresh is re-reading this folder: wait, so the two never overwrite each other
      const r = await this.limit(() => this.service.listChildFolders(id, { limit: CHILD_PAGE, sort: 'size', ...(s.childCursor ? { cursor: s.childCursor } : {}) }))
      const rows = unwrap(r)
      const ids = this.kids.get(id) ?? []
      for (const f of rows) {
        this.put(f)
        this.parent.set(f.id, id)
        if (!ids.includes(f.id)) ids.push(f.id)
      }
      this.kids.set(id, ids)
      s.childCursor = r.ok ? r.meta.nextCursor : undefined
      s.children = 'done' // the first page is in; `childCursor` says whether more pages exist (loaded on request)
      this.derive(id)
    } catch (e) {
      s.children = 'error'; s.error = toErr(e)
    }
    this.background.delete(id)
    this.emit(quiet)
  }

  private async loadFiles(id: string): Promise<void> {
    const s = this.slot(id)
    s.files = 'loading'; s.error = undefined; this.emit()
    try {
      await this.reloading.get(id)
      const r = await this.limit(() => this.service.listFiles(id, { limit: FILE_PAGE, ...(s.fileCursor ? { cursor: s.fileCursor } : {}) }))
      const rows: FileItem[] = unwrap(r)
      const f = this.views.get(id)
      if (f) {
        const seen = new Set(f.files.map(x => x.id))
        this.views.set(id, { ...f, files: [...f.files, ...rows.filter(x => !seen.has(x.id))] })
      }
      s.fileCursor = r.ok ? r.meta.nextCursor : undefined
      s.files = 'done'
      this.derive(id)
    } catch (e) {
      s.files = 'error'; s.error = toErr(e)
    }
    this.emit()
  }

  /** Resolves at once, or once background work may continue (the user stopped rotating / zooming). */
  private gate(): Promise<void> {
    return this.paused ? new Promise<void>(r => this.resumeWaiters.push(r)) : Promise.resolve()
  }
  pauseBackground = (paused: boolean): void => {
    this.paused = paused
    if (!paused) { const w = this.resumeWaiters; this.resumeWaiters = []; w.forEach(r => r()) }
  }

  /**
   * Breadth-first, biggest folders first, so the planet's regions get their sub-regions without the user asking.
   * Fetches the sub-folders needed to draw regions down to `depth`; folders already fetched or requested are skipped,
   * the total over the session is capped, and the work yields while the user moves the camera.
   */
  async prefetchTo(depth: number): Promise<void> {
    let frontier = this.drives.map(d => d.rootFolderId)
    for (let level = 0; level < depth - 1 && this.prefetched < PREFETCH_BUDGET; level++) {
      const candidates = frontier.flatMap(id => this.getChildren(id)).filter(f => (f.childFolderCount ?? 0) > 0)
        .sort((a, b) => b.sizeBytes - a.sizeBytes).slice(0, PREFETCH_LEVEL_FANOUT)
      if (!candidates.length) return
      const todo = candidates.filter(f => !this.prefetchedIds.has(f.id) && this.slot(f.id).children === 'idle').slice(0, PREFETCH_BUDGET - this.prefetched)
      todo.forEach(f => { this.prefetchedIds.add(f.id); this.background.add(f.id) })
      this.prefetched += todo.length
      perfAdd('prefetch.listings', todo.length)
      await Promise.all(todo.map(async f => { await this.gate(); await this.ensureChildren(f.id) }))
      frontier = candidates.map(f => f.id)
    }
  }

  private refreshing?: Promise<boolean>
  /**
   * Re-read what changed in the index. Cheap check first (the drives' index dates and totals); only when they
   * differ (or `force`) are the folders and files already loaded re-fetched, in place, so the user keeps their place.
   * Resolves true when something changed. Rejects with ExplorerError when the drives cannot be read.
   */
  refresh(force = false): Promise<boolean> {
    if (!this.refreshing) this.refreshing = this.doRefresh(force).finally(() => { this.refreshing = undefined })
    return this.refreshing
  }
  private async doRefresh(force: boolean): Promise<boolean> {
    const r = await this.service.listDrives()
    const fresh = unwrap(r)
    const sig = (ds: Drive[]) => JSON.stringify(ds.map(d => [d.id, d.indexedAt, d.fileCount, d.indexedBytes, d.totalBytes, d.freeBytes, d.label, d.coverage?.excludedBytes ?? 0, d.coverage?.excludedFiles ?? 0]))
    if (!force && sig(fresh) === sig(this.drives)) return false
    const known = new Set(this.drives.map(d => d.id))
    this.drives = fresh
    this.meta = r.meta
    for (const d of fresh) {
      const root = await this.limit(() => this.service.getFolder(d.rootFolderId))
      if (root.ok) this.putRoot(root.data, d)
      if (!known.has(d.id)) void this.ensureChildren(d.rootFolderId)
    }
    const live = new Set(fresh.map(d => d.rootFolderId))
    for (const id of [...this.views.keys()]) { const v = this.views.get(id)!; if (v.drive && !live.has(id)) this.views.delete(id) }
    this.rebuildPc()
    const ids = [...this.slots.entries()].filter(([id, sl]) => this.views.has(id) && (sl.children === 'done' || sl.files === 'done')).map(([id]) => id)
    await Promise.all(ids.map(id => this.reloadExclusive(id)))
    // the drives' totals changed (that is why we are here), so views must refresh even if no listing differed
    this.emit()
    return true
  }

  /** reload(), but a load of the same folder already in flight finishes first, and new loads wait until it is done */
  private async reloadExclusive(id: string): Promise<boolean> {
    const run = async () => {
      await Promise.all([this.inflight.get(`c:${id}`), this.inflight.get(`f:${id}`)].map(p => p?.catch(() => undefined)))
      return this.reload(id).catch(() => false)
    }
    const p = run()
    this.reloading.set(id, p)
    try { return await p } finally { if (this.reloading.get(id) === p) this.reloading.delete(id) }
  }

  /** Re-fetch one loaded folder: its own row, as many sub-folder and file pages as were loaded. Errors keep the old data. */
  private async reload(id: string): Promise<boolean> {
    const f0 = this.views.get(id)
    if (!f0 || id === PC_ID) return false
    let changed = false
    if (!f0.drive) {
      const r = await this.limit(() => this.service.getFolder(id))
      if (r.ok) {
        if (r.data.sizeBytes !== f0.sizeBytes || r.data.fileCount !== f0.fileCount || r.data.childFolderCount !== f0.childFolderCount || r.data.directFileCount !== f0.directFileCount) changed = true
        this.put(r.data)
      }
    }
    const s = this.slot(id)
    if (s.children === 'done') {
      const want = Math.max(1, this.kids.get(id)?.length ?? 0)
      const ids: string[] = []
      let cursor: string | undefined
      do {
        const r = await this.limit(() => this.service.listChildFolders(id, { limit: CHILD_PAGE, sort: 'size', ...(cursor ? { cursor } : {}) }))
        if (!r.ok) return changed
        for (const k of r.data) { this.put(k); this.parent.set(k.id, id); ids.push(k.id) }
        cursor = r.meta.nextCursor
      } while (cursor && ids.length < want)
      s.childCursor = cursor
      if (JSON.stringify(ids) !== JSON.stringify(this.kids.get(id) ?? [])) changed = true
      this.kids.set(id, ids)
    }
    if (s.files === 'done') {
      const cur = this.views.get(id)
      const want = Math.max(1, cur?.files.length ?? 0)
      const files: FileItem[] = []
      let cursor: string | undefined
      do {
        const r = await this.limit(() => this.service.listFiles(id, { limit: FILE_PAGE, ...(cursor ? { cursor } : {}) }))
        if (!r.ok) return changed
        files.push(...r.data)
        cursor = r.meta.nextCursor
      } while (cursor && files.length < want)
      s.fileCursor = cursor
      const key = (l: FileItem[]) => l.map(x => `${x.id}|${x.sizeBytes}|${x.modifiedAt}`).join(';')
      const v = this.views.get(id)
      if (v && key(v.files) !== key(files)) { changed = true; this.views.set(id, { ...v, files }) }
    }
    this.derive(id)
    return changed
  }

  // ------------------------------------------------------------ views
  private base(f: Folder): FolderView {
    const old = this.views.get(f.id)
    return { ...f, category: old?.category ?? folderCategoryFromName(f.name), files: old?.files ?? [], drive: old?.drive, smallerItemsBytes: old?.smallerItemsBytes }
  }
  private put(f: Folder): void {
    const v = this.base(f)
    if (v.drive) { this.views.set(f.id, { ...v, ...this.rootFacts(f, v.drive) }); return } // a refreshed root keeps the drive's label and totals
    this.views.set(f.id, v)
    if (f.parentId) this.parent.set(f.id, f.parentId)
  }
  /** A drive's root folder stands for the drive: it takes the drive's label and totals. */
  private rootFacts(f: Folder, drive: Drive): Partial<FolderView> {
    const label = drive.label ? `${drive.label} (${drive.letter}:)` : `${drive.letter}:\\`
    return { name: label, parentId: PC_ID, depth: 0, sizeBytes: driveBytes(drive, f), fileCount: drive.fileCount, drive }
  }
  private putRoot(f: Folder, d: Drive): void {
    this.views.set(f.id, { ...this.base(f), category: 'general', ...this.rootFacts(f, d) })
    this.parent.set(f.id, PC_ID)
  }
  private placeholder(path: string): Folder {
    return { id: idOfPath(path), kind: 'folder', driveId: driveIdOf(path), parentId: parentPathOf(path) ? idOfPath(parentPathOf(path)!) : null, name: lastSegment(path), path, depth: depthOfPath(path), sizeBytes: 0, fileCount: 0, directFileCount: 0, listedFileCount: 0, listingComplete: true, childFolderCount: 0 }
  }
  private rebuildPc(): void {
    const roots = this.drives.map(d => d.rootFolderId)
    this.kids.set(PC_ID, roots)
    this.pc = {
      id: PC_ID, kind: 'folder', driveId: '', parentId: null, name: 'This PC', path: '', depth: -1,
      sizeBytes: this.drives.reduce((n, d) => n + driveBytes(d, this.views.get(d.rootFolderId)), 0), fileCount: this.drives.reduce((n, d) => n + d.fileCount, 0),
      directFileCount: 0, listedFileCount: 0, listingComplete: true, childFolderCount: this.drives.length, category: 'general', files: [],
    }
    this.views.set(PC_ID, this.pc)
    const dates = this.drives.map(d => d.indexedAt).filter((x): x is string => !!x).sort()
    this.indexedAt = dates[dates.length - 1]
  }

  /** Recompute the derived bits of a folder (and its parent's colour) after its sub-folders or files changed. */
  private derive(id: string): void {
    const f = this.views.get(id)
    if (!f || id === PC_ID) return
    const kids = this.getChildren(id)
    const s = this.slots.get(id)
    // colour category: most bytes among the files loaded so far and the (already coloured) sub-folders; the name's hint until then
    const bytes: Partial<Record<FolderCategory, number>> = {}
    for (const x of f.files) { const c = FOLDER_CATEGORY_OF[x.category]; bytes[c] = (bytes[c] ?? 0) + x.sizeBytes }
    for (const k of kids) if (k.category !== 'general') bytes[k.category] = (bytes[k.category] ?? 0) + k.sizeBytes
    const category = f.drive ? 'general' : (Object.keys(bytes).length ? dominantCategory(bytes) : folderCategoryFromName(f.name))
    // the "smaller items" gap, once every sub-folder is loaded: what no listed sub-folder accounts for
    const allKids = !f.drive && !!s && s.children === 'done' && !s.childCursor
    const gap = allKids ? Math.max(0, f.sizeBytes - kids.reduce((n, k) => n + k.sizeBytes, 0)) : undefined
    this.views.set(id, { ...f, category: f.drive ? f.category : category, smallerItemsBytes: gap })
    const p = this.parent.get(id)
    if (p && p !== PC_ID && this.views.has(p)) {
      // the parent's colour follows its sub-folders; only re-derive when it has no files of its own that decide it
      const pv = this.views.get(p)!
      if (!pv.files.length && !pv.drive) {
        const pk = this.getChildren(p), pb: Partial<Record<FolderCategory, number>> = {}
        for (const k of pk) if (k.category !== 'general') pb[k.category] = (pb[k.category] ?? 0) + k.sizeBytes
        if (Object.keys(pb).length) this.views.set(p, { ...pv, category: dominantCategory(pb) })
      }
    }
  }

  /** Tell the UI something changed. Background (prefetch) changes are batched so a burst of responses re-renders once. */
  private emit(soon = false): void {
    if (soon) {
      if (this.flushTimer === undefined) this.flushTimer = setTimeout(() => { this.flushTimer = undefined; this.flush() }, EMIT_QUIET_MS)
      return
    }
    if (this.flushTimer !== undefined) { clearTimeout(this.flushTimer); this.flushTimer = undefined }
    this.flush()
  }
  private flush(): void {
    this.ver++
    perfAdd('lazy.notify', this.listeners.size)
    this.listeners.forEach(l => l())
  }
}
