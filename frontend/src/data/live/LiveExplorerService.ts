import type {
  Capabilities, ContentHit, ContentSearchQuery, Crumb, Drive, DriveCoverage, ErrorCode, ExplorerService, FileActionRequest, FileActionResult,
  FileContent, FileItem, FileMatch, FindFilesQuery, Folder, Meta, Page, Result, SpaceUsageQuery, SpaceUsageRow, UnusedQuery, UnusedRow,
} from '../explorerService'
import {
  DEFAULT_PAGE, KIND_WORD, MAX_PAGE, RPC, args, categoryOfExt, classifyError, cleanExt, depthOfPath, driveIdOf, idOfPath, isMatchExact,
  lastSegment, mapCleanup, mapContentMatchedIn, mapCoverage, mapDrive, mapFile, mapFileDetail, mapGlobeStart, mapFolder, mapPathOnlyFile, parentPathOf,
  type ContentRow, type CoverageRow, type CrumbRow, type GlobeStart, type GlobeStartRow, type DriveRow, type FileDetailRow, type FileRow, type FindRow, type FolderRow,
  type RawRpcError, type RpcName, type UnusedRow as UnusedRpcRow, type UsageRow,
} from './rpcMap'
import { perfAdd, perfTime } from '../../utils/perf'

// ---------------------------------------------------------------- transport (the only thing that touches the network)
export interface RpcResponse { data: unknown; error: RawRpcError | null; status?: number }
/** Calls one backend function. The real one wraps supabase-js; tests and the fixture mode pass their own. */
export type RpcTransport = (fn: RpcName, params: Record<string, unknown>) => Promise<RpcResponse>

export interface LiveOptions {
  /** called when the backend says the user is not signed in / not allowed, so the app can show the sign-in screen */
  onAuthRequired?: () => void
  /** one automatic retry after a timeout or a cold start (reads only). 0 disables it. */
  retryDelayMs?: number
  now?: () => Date
}

class Fail extends Error {
  constructor(public code: ErrorCode, message: string, public retryAfterSeconds?: number) { super(message) }
}

const AUTH_MESSAGE = 'Your sign-in has ended. Please sign in again.'
const RETRY_AFTER_DEFAULT = 30
const clampLimit = (n: number | undefined, dflt: number) => Math.max(1, Math.min(MAX_PAGE, Math.floor(n ?? dflt)))

const CAPABILITIES: Capabilities = {
  browse: 'available', fileDetails: 'available', findFiles: 'available', spaceUsage: 'available',
  unusedSuggestions: 'available', contentSearch: 'available', summaries: 'available',
  requestSummary: 'unsupported', open: 'unsupported', reveal: 'unsupported',
  rename: 'unsupported', move: 'unsupported', delete: 'unsupported', reindex: 'unsupported',
}

/**
 * ExplorerService over the Supabase `api_*` functions. Read-only: it has no way to change a file.
 * Paging: the contract's opaque `cursor` carries the OFFSET (a decimal string); `nextCursor` is set while
 * `offset + rows < total_count`.
 */
export class LiveExplorerService implements ExplorerService {
  constructor(private rpc: RpcTransport, private opts: LiveOptions = {}) {}

  // ------------------------------------------------------------ plumbing
  private meta(extra: Partial<Meta> = {}): Meta {
    return { source: 'live', simulated: false, generatedAt: (this.opts.now?.() ?? new Date()).toISOString(), ...extra }
  }

  private async call<T>(fn: RpcName, params: Record<string, unknown>, attempt = 0, optional = false): Promise<T[]> {
    let res: RpcResponse
    const t0 = performance.now()
    try { res = await this.rpc(fn, params) } catch (e) { res = { data: null, error: { message: e instanceof Error ? e.message : String(e), status: 0 } } }
    perfAdd(`rpc.wait.${fn}`, performance.now() - t0)
    if (!res.error) {
      const rows = Array.isArray(res.data) ? (res.data as T[]) : res.data == null ? [] : [res.data as T]
      if (import.meta.env.DEV) { perfAdd(`rpc.rows.${fn}`, rows.length); perfAdd(`rpc.bytes.${fn}`, JSON.stringify(res.data ?? null).length) }
      return rows
    }
    const err = { ...res.error, status: res.error.status ?? res.status }
    const c = classifyError(err)
    if (optional) throw new Fail(c.kind === 'auth' ? 'unknown' : c.kind, c.message) // a nice-to-have call: no retry, no sign-in prompt of its own
    if (c.kind === 'temporarily_unavailable' && attempt === 0 && (this.opts.retryDelayMs ?? 1200) > 0) {
      await new Promise(r => setTimeout(r, this.opts.retryDelayMs ?? 1200))
      return this.call<T>(fn, params, 1)
    }
    if (c.kind === 'auth') { this.opts.onAuthRequired?.(); throw new Fail('unknown', AUTH_MESSAGE) }
    if (c.kind === 'rate_limited') throw new Fail('rate_limited', c.message, RETRY_AFTER_DEFAULT)
    throw new Fail(c.kind, c.message)
  }

  private async run<T>(work: () => Promise<{ data: T; meta?: Partial<Meta> }>): Promise<Result<T>> {
    try {
      const { data, meta } = await work()
      return { ok: true, data, meta: this.meta(meta) }
    } catch (e) {
      if (e instanceof Fail) return { ok: false, error: { code: e.code, message: e.message, ...(e.retryAfterSeconds ? { retryAfterSeconds: e.retryAfterSeconds } : {}) }, meta: this.meta() }
      return { ok: false, error: { code: 'unknown', message: 'Something went wrong.' }, meta: this.meta() }
    }
  }

  private pageMeta(offset: number, got: number, total: number | undefined): Partial<Meta> {
    const next = total !== undefined && offset + got < total && got > 0 ? offset + got : undefined
    return next === undefined ? {} : { truncated: true, nextCursor: String(next) }
  }
  private offsetOf(page?: Page): number {
    const n = Number(page?.cursor)
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0
  }

  // ------------------------------------------------------------ contract
  getCapabilities() { return this.run(async () => ({ data: { ...CAPABILITIES } })) }

  listDrives(): Promise<Result<Drive[]>> {
    return this.run(async () => {
      // what the scan skipped on purpose: a nice-to-have, so any failure just means no note (never an error).
      // Asked at the same time as the drives (it does not depend on them), so the first screen waits for one round trip, not two.
      const covRows = this.call<CoverageRow>(RPC.driveCoverage, args.driveCoverage(), 0, true).catch(() => null)
      const rowsD = await this.call<DriveRow>(RPC.listDrives, args.listDrives())
      const drives = perfTime('map.listDrives', () => rowsD.map(mapDrive))
      let cov = new Map<string, DriveCoverage>()
      const cr = await covRows
      if (cr) cov = mapCoverage(cr)
      return { data: drives.map(d => (cov.has(d.id) ? { ...d, coverage: cov.get(d.id) } : d)) }
    })
  }

  /**
   * One call for the planet's first screen: the drives (with coverage), their root folders and the first `depth`
   * levels of folders. Optional by design (no retry, no sign-in prompt of its own): when it is unavailable the caller
   * falls back to the individual calls, which handle errors in the usual way.
   */
  globeStart(depth = 2): Promise<Result<GlobeStart>> {
    return this.run(async () => {
      const rows = await this.call<GlobeStartRow>(RPC.globeStart, args.globeStart(depth), 0, true)
      const g = perfTime('map.globeStart', () => mapGlobeStart(rows))
      if (!g.drives.length) throw new Fail('not_found', 'No drives in the index.')
      return { data: g }
    })
  }

  getFolder(folderId: string): Promise<Result<Folder>> {
    return this.run(async () => {
      const rows = await this.call<FolderRow>(RPC.getFolder, args.getFolder(folderId))
      if (!rows.length) throw new Fail('not_found', 'That folder is not in the index.') // no folder row and no files
      return { data: mapFolder(rows[0]) }
    })
  }

  listChildFolders(folderId: string, page?: Page): Promise<Result<Folder[]>> {
    return this.run(async () => {
      const offset = this.offsetOf(page), limit = clampLimit(page?.limit, DEFAULT_PAGE)
      const sort = page?.sort === 'name' ? 'name' : 'size'
      const rows = await this.call<FolderRow>(RPC.listChildFolders, args.listChildFolders(folderId, limit, offset, sort))
      return { data: perfTime('map.listChildFolders', () => rows.map(mapFolder)), meta: this.pageMeta(offset, rows.length, rows[0]?.total_count ?? undefined) }
    })
  }

  listFiles(folderId: string, page?: Page): Promise<Result<FileItem[]>> {
    return this.run(async () => {
      const offset = this.offsetOf(page), limit = clampLimit(page?.limit, DEFAULT_PAGE)
      const rows = await this.call<FileRow>(RPC.listFiles, args.listFiles(folderId, limit, offset, page?.sort ?? 'name', !!page?.descending))
      return { data: rows.map(mapFile), meta: this.pageMeta(offset, rows.length, rows[0]?.total_count ?? undefined) }
    })
  }

  getFile(fileId: string): Promise<Result<FileItem>> {
    return this.run(async () => {
      const rows = await this.call<FileDetailRow>(RPC.getFile, args.getFile(fileId))
      if (!rows.length) throw new Fail('not_found', 'That file is not in the index.')
      return { data: mapFileDetail(rows[0]) }
    })
  }

  getBreadcrumb(nodeId: string): Promise<Result<Crumb[]>> {
    return this.run(async () => {
      const rows = await this.call<CrumbRow>(RPC.getBreadcrumb, args.getBreadcrumb(nodeId))
      const crumbs: Crumb[] = rows.sort((a, b) => a.depth - b.depth).map(r =>
        r.kind === 'drive' ? { id: driveIdOf(r.name), name: r.name, kind: 'drive' } : { id: idOfPath(r.path), name: r.name, kind: 'folder' })
      return { data: crumbs }
    })
  }

  findFiles(q: FindFilesQuery): Promise<Result<FileMatch[]>> {
    return this.run(async () => {
      const rows = await this.call<FindRow>(RPC.findFiles, args.findFiles({
        name: q.name, kind: q.kind ? KIND_WORD[q.kind] : undefined, ext: q.ext, folder: q.folderId,
        dateField: q.dateField, from: q.from, to: q.to, limit: q.limit ?? 20,
      }))
      return { data: rows.map(r => ({ file: mapPathOnlyFile(r), match: isMatchExact(r.match) ? 'exact' : 'similar' }) as FileMatch) }
    })
  }

  spaceUsage(q: SpaceUsageQuery): Promise<Result<SpaceUsageRow[]>> {
    return this.run(async () => {
      const rows = await this.call<UsageRow>(RPC.spaceUsage, args.spaceUsage({
        what: q.what, folder: q.folderId, kind: q.kind ? KIND_WORD[q.kind] : undefined, minMb: q.minMb, limit: q.limit ?? 10,
      }))
      const out: SpaceUsageRow[] = rows.map(r => {
        if (q.what === 'files') return { what: 'files', file: mapPathOnlyFile({ path: r.label, size_bytes: r.size_bytes, modified: r.modified }) }
        if (q.what === 'folders') {
          const path = r.label
          return {
            what: 'folders',
            folder: {
              id: idOfPath(path), kind: 'folder', driveId: driveIdOf(path), parentId: parentPathOf(path) ? idOfPath(parentPathOf(path)!) : null,
              name: lastSegment(path), path, depth: depthOfPath(path), sizeBytes: r.size_bytes ?? 0, fileCount: r.files ?? 0,
            } as Folder,
          }
        }
        const ext = r.label === '(no extension)' ? '' : cleanExt(r.label)
        return { what: 'types', ext, category: categoryOfExt(ext), fileCount: r.files ?? 0, totalBytes: r.size_bytes ?? 0 }
      })
      return { data: out }
    })
  }

  unusedFiles(q: UnusedQuery): Promise<Result<UnusedRow[]>> {
    return this.run(async () => {
      const rows = await this.call<UnusedRpcRow>(RPC.unusedFiles, args.unusedFiles({
        days: q.days, basis: q.basis, folder: q.folderId, kind: q.kind ? KIND_WORD[q.kind] : undefined, minMb: q.minMb, category: q.category, limit: q.limit ?? 20,
      }))
      return {
        data: rows.map(r => {
          const hint = mapCleanup(r)
          return { file: { ...mapPathOnlyFile(r), cleanup: hint }, daysUnused: r.days_unused ?? 0, hint }
        }),
      }
    })
  }

  searchContents(q: ContentSearchQuery): Promise<Result<ContentHit[]>> {
    return this.run(async () => {
      const rows = await this.call<ContentRow>(RPC.searchContents, args.searchContents({
        query: q.query, folder: q.folderId, kind: q.kind ? KIND_WORD[q.kind] : undefined, limit: Math.min(q.limit ?? 10, 20),
      }))
      return {
        data: rows.map(r => {
          const file = mapFile({ drive: r.path.slice(0, 2), path: r.path, name: r.name, ext: null, size_bytes: null, modified: r.modified })
          const status = r.status === 'done' || r.status === 'pending' || r.status === 'skipped' || r.status === 'failed' ? r.status : undefined
          if (status) file.content = { status, ...(r.summary ? { summary: r.summary } : {}), ...(r.tags?.length ? { tags: r.tags } : {}) }
          return { file, ...(r.snippet ? { snippet: r.snippet } : {}), matchedIn: mapContentMatchedIn(r.match) } as ContentHit
        }),
      }
    })
  }

  getSummary(fileId: string): Promise<Result<FileContent>> {
    return this.run(async () => {
      const rows = await this.call<FileDetailRow>(RPC.getFile, args.getFile(fileId))
      if (!rows.length) throw new Fail('not_found', 'That file is not in the index.')
      return { data: mapFileDetail(rows[0]).content ?? { status: 'skipped', reason: 'Not in a folder chosen for content search.' } }
    })
  }

  /** Nothing can be changed from here: every action is reported as unsupported and no file is touched. */
  performAction(req: FileActionRequest): Promise<Result<FileActionResult>> {
    return this.run(async () => ({
      data: { status: 'unsupported', message: `"${req.action}" is not available: this tool only reads your index. No files were changed.`, realFilesChanged: false } as FileActionResult,
    }))
  }

  /** "Index updated <date>": the newest finish time across drives. */
  async indexedAt(): Promise<string | undefined> {
    const r = await this.listDrives()
    if (!r.ok) return undefined
    return r.data.map(d => d.indexedAt).filter((x): x is string => !!x).sort().pop()
  }
}
