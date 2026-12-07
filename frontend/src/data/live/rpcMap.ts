/**
 * THE ONE FILE that knows the backend's RPC names, argument names and column names.
 * Everything else in the app sees only the ExplorerService contract. When the backend changes a name or
 * a column, this is the only file to touch.
 *
 * Backend facts this file encodes (see docs/explorer-tools-plan.md and supabase/06-browse.sql):
 *  - every call is `POST /rest/v1/rpc/<name>` with the signed-in user's access token; rows are snake_case
 *  - ids are folder/file PATHS (case-insensitive, either slash accepted). The UI treats them as opaque.
 *  - only folders of 1 MB or more have a row, so children can add up to less than their parent
 *  - paging is OFFSET based (p_limit is capped at 100) and every paged row carries `total_count`
 *  - ext has no dot and is '' when the file has none
 */
import type {
  CleanupHint, Drive, DriveCoverage, FileCategory, FileContent, FileItem, Folder, SummaryStatus,
} from '../explorerService'

// ---------------------------------------------------------------- RPC names
export const RPC = {
  listDrives: 'api_list_drives',
  getFolder: 'api_get_folder',
  listChildFolders: 'api_list_child_folders',
  listFiles: 'api_list_files',
  getFile: 'api_get_file',
  getBreadcrumb: 'api_get_breadcrumb',
  findFiles: 'api_find_files',
  spaceUsage: 'api_space_usage',
  unusedFiles: 'api_unused_files',
  indexInfo: 'api_index_info',
  searchContents: 'api_search_contents',
  contentInfo: 'api_content_info',
  driveCoverage: 'api_drive_coverage',
  globeStart: 'api_globe_start',
} as const
export type RpcName = (typeof RPC)[keyof typeof RPC]

// ---------------------------------------------------------------- row shapes (columns the adapter reads)
type Ts = string | null // timestamptz, ISO 8601
export interface DriveRow {
  drive: string; root_path: string; indexed_at: Ts; files_listed: number | null; folders_listed: number | null
  indexed_bytes: number | null; scan_status: string | null
  label?: string | null; file_system?: string | null; capacity_bytes?: number | null; free_bytes?: number | null // null until the backend stores them
}
export interface CoverageRow {
  drive: string; files_listed: number | null; folders_listed: number | null
  excluded_files: number | null; excluded_bytes: number | null
  indexed_bytes: number | null // LISTED bytes only; scanned total = indexed_bytes + excluded_bytes
}
export interface FolderRow {
  drive: string; path: string; name: string | null; parent_path: string | null; bytes: number | null; files: number | null
  child_folder_count: number | null; direct_file_count: number | null; indexed_at: Ts; in_index: boolean | null
  total_count?: number | null // only api_list_child_folders
}
/** api_globe_start: one flat table, drives first (level 0, carrying the root folder's numbers), then folders by level */
export interface GlobeStartRow {
  kind: 'drive' | 'folder'; level: number; drive: string; path: string; name: string | null; parent_path: string | null
  bytes: number | null; files: number | null; child_folder_count: number | null; direct_file_count: number | null
  indexed_at: Ts; in_index: boolean | null
  total_count: number | null // siblings under the same parent; null on a drive row
  // drive rows only
  root_path?: string | null; scan_status?: string | null; label?: string | null; file_system?: string | null
  capacity_bytes?: number | null; free_bytes?: number | null; files_listed?: number | null; folders_listed?: number | null
  indexed_bytes?: number | null; listed_bytes?: number | null; excluded_files?: number | null; excluded_bytes?: number | null
}
export interface FileRow {
  drive: string; path: string; name: string | null; ext: string | null; size_bytes: number | null
  modified: Ts; created?: Ts; accessed?: Ts
  total_count?: number | null // only api_list_files
}
export interface FileDetailRow extends FileRow {
  parent_path: string | null; indexed_at: Ts
  content_status: string | null; content_summary: string | null; content_tags: string[] | null
  content_words: number | null; content_error: string | null; content_summarized_at: Ts
}
export interface CrumbRow { depth: number; kind: 'drive' | 'folder'; name: string; path: string }
export interface FindRow { path: string; size_bytes: number | null; size: string | null; modified: Ts; created: Ts; accessed: Ts; drive: string; match: string | null }
export interface UsageRow { what: string; label: string; size_bytes: number | null; size: string | null; files: number | null; modified: Ts }
export interface UnusedRow {
  path: string; size_bytes: number | null; size: string | null; modified: Ts; accessed: Ts; days_unused: number | null
  drive: string; category: string | null; risk: string | null; reason: string | null
}
export interface ContentRow { path: string; name: string | null; modified: Ts; summary: string | null; tags: string[] | null; snippet: string | null; status: string | null; match: string | null }
export interface IndexInfoRow { drive: string; indexed_at: Ts; scan_status: string | null }

// ---------------------------------------------------------------- argument builders (names are the backend's p_* parameters)
export const MAX_PAGE = 100
export const DEFAULT_PAGE = 50

export const args = {
  listDrives: () => ({}),
  driveCoverage: () => ({}),
  getFolder: (id: string) => ({ p_path: id }),
  listChildFolders: (id: string, limit: number, offset: number, sort: 'size' | 'name') =>
    ({ p_parent: id, p_limit: limit, p_offset: offset, p_sort: sort }),
  listFiles: (id: string, limit: number, offset: number, sort: 'name' | 'size' | 'modified', desc: boolean) =>
    ({ p_folder: id, p_limit: limit, p_offset: offset, p_sort: sort, p_desc: desc }),
  getFile: (id: string) => ({ p_path: id }),
  getBreadcrumb: (id: string) => ({ p_path: id }),
  findFiles: (q: { name?: string; kind?: string; ext?: string; folder?: string; dateField?: string; from?: string; to?: string; limit: number }) => ({
    p_name: q.name ?? null, p_kind: q.kind ?? null, p_ext: q.ext ?? null, p_folder: q.folder ?? null,
    p_date_field: q.dateField ?? 'modified', p_from: q.from ?? null, p_to: q.to ?? null, p_limit: q.limit,
  }),
  spaceUsage: (q: { what: string; folder?: string; kind?: string; minMb?: number; limit: number }) =>
    ({ p_what: q.what, p_folder: q.folder ?? null, p_kind: q.kind ?? null, p_min_mb: q.minMb ?? 0, p_limit: q.limit }),
  unusedFiles: (q: { days?: number; basis?: string; folder?: string; kind?: string; minMb?: number; category?: string; limit: number }) => ({
    p_days: q.days ?? 365, p_basis: q.basis ?? 'both', p_folder: q.folder ?? null, p_kind: q.kind ?? null,
    p_min_mb: q.minMb ?? 0, p_limit: q.limit, p_category: q.category ?? null,
  }),
  searchContents: (q: { query: string; folder?: string; kind?: string; limit: number }) =>
    ({ p_query: q.query, p_folder: q.folder ?? null, p_kind: q.kind ?? null, p_limit: q.limit }),
  indexInfo: () => ({}),
  globeStart: (depth: number) => ({ p_depth: Math.max(1, Math.min(3, Math.floor(depth))) }),
}

// ---------------------------------------------------------------- paths and ids
/** Backslashes, no doubled or trailing slash; a drive root keeps its backslash ("C:\"). */
export function normPath(p: string): string {
  let s = p.trim().replace(/\//g, '\\').replace(/\\{2,}/g, '\\')
  if (/^[A-Za-z]:$/.test(s)) return `${s}\\`
  if (s.length > 3 && s.endsWith('\\')) s = s.slice(0, -1)
  return s
}
/** The id of a folder or file: its normalised path, lower-cased (the backend compares paths case-insensitively). */
export const idOfPath = (p: string): string => normPath(p).toLowerCase()
export const driveIdOf = (driveOrPath: string): string => driveOrPath.trim().slice(0, 2).toLowerCase()
export const isDriveRootPath = (p: string): boolean => /^[A-Za-z]:\\$/.test(normPath(p))
export function parentPathOf(p: string): string | null {
  const n = normPath(p)
  if (isDriveRootPath(n)) return null
  const i = n.lastIndexOf('\\')
  return i <= 2 ? n.slice(0, 3) : n.slice(0, i)
}
export const lastSegment = (p: string): string => {
  const n = normPath(p)
  return isDriveRootPath(n) ? n.slice(0, 2) : n.slice(n.lastIndexOf('\\') + 1)
}
export const depthOfPath = (p: string): number => {
  const n = normPath(p)
  return isDriveRootPath(n) ? 0 : n.split('\\').length - 1
}
/** Ids of every ancestor of a path, from the drive root down to (and including) the path itself. */
export function ancestorPaths(p: string): string[] {
  const n = normPath(p)
  const out: string[] = []
  for (let cur: string | null = n; cur; cur = parentPathOf(cur)) out.unshift(cur)
  return out
}

const num = (v: number | string | null | undefined): number => {
  const n = typeof v === 'string' ? Number(v) : v
  return typeof n === 'number' && Number.isFinite(n) ? n : 0
}

// ---------------------------------------------------------------- derived file facts (extension -> category / mime)
const EXT_GROUPS: Array<[FileCategory, string[]]> = [
  ['document', ['doc', 'docx', 'odt', 'rtf', 'txt', 'md', 'pdf', 'xls', 'xlsx', 'ods', 'ppt', 'pptx', 'odp', 'epub', 'mobi', 'azw3', 'pages', 'tex']],
  ['image', ['jpg', 'jpeg', 'png', 'gif', 'bmp', 'webp', 'heic', 'tif', 'tiff', 'svg', 'ico', 'raw', 'psd']],
  ['video', ['mp4', 'mkv', 'avi', 'mov', 'wmv', 'webm', 'flv', 'm4v']],
  ['audio', ['mp3', 'wav', 'flac', 'aac', 'm4a', 'ogg', 'wma']],
  ['archive', ['zip', 'rar', '7z', 'tar', 'gz', 'tgz', 'bz2', 'xz', 'iso', 'vhd', 'vhdx', 'img']],
  ['installer', ['exe', 'msi', 'msix', 'appx']],
  ['code', ['py', 'js', 'ts', 'tsx', 'jsx', 'java', 'cs', 'cpp', 'c', 'h', 'go', 'rs', 'rb', 'php', 'html', 'css', 'sh', 'ps1', 'sql', 'json', 'xml', 'yml', 'yaml']],
  ['data', ['csv', 'db', 'sqlite', 'parquet', 'log', 'dat', 'bak']],
]
const CATEGORY_OF_EXT = new Map<string, FileCategory>(EXT_GROUPS.flatMap(([c, exts]) => exts.map(e => [e, c] as const)))
const MIME: Record<string, string> = {
  pdf: 'application/pdf', txt: 'text/plain', md: 'text/markdown', csv: 'text/csv', json: 'application/json', html: 'text/html',
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml',
  mp4: 'video/mp4', mkv: 'video/x-matroska', mov: 'video/quicktime', mp3: 'audio/mpeg', wav: 'audio/wav', flac: 'audio/flac',
  zip: 'application/zip', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
}
export const cleanExt = (ext: string | null | undefined, name?: string): string => {
  const e = (ext ?? '').trim().replace(/^\./, '').toLowerCase()
  if (e || !name) return e
  const i = name.lastIndexOf('.')
  return i > 0 && i < name.length - 1 ? name.slice(i + 1).toLowerCase() : '' // "Makefile" and ".gitignore" have none
}
export const categoryOfExt = (ext: string): FileCategory => CATEGORY_OF_EXT.get(ext) ?? 'other'
export const mimeOfExt = (ext: string): string => MIME[ext] ?? 'application/octet-stream'

/** The backend's `kind` words for each contract category ('other' has no backend equivalent: no filter is sent). */
export const KIND_WORD: Partial<Record<FileCategory, string>> = {
  document: 'documents', image: 'images', video: 'videos', audio: 'audio', archive: 'archives', installer: 'installers', code: 'code', data: 'spreadsheets',
}

// ---------------------------------------------------------------- row -> contract entities
export function mapDrive(r: DriveRow): Drive {
  const letter = r.drive.trim().replace(/[:\\/]/g, '').toUpperCase()
  const total = r.capacity_bytes ?? undefined, free = r.free_bytes ?? undefined
  return {
    id: driveIdOf(r.drive), kind: 'drive', letter,
    rootFolderId: idOfPath(r.root_path || `${letter}:\\`),
    label: r.label || undefined,
    totalBytes: total ?? undefined, freeBytes: free ?? undefined,
    usedBytes: total !== undefined && free !== undefined ? Math.max(0, total - free) : undefined,
    fileCount: num(r.files_listed),
    indexedBytes: r.indexed_bytes ?? undefined,
    indexedAt: r.indexed_at ?? undefined,
  }
}

/** drive id -> coverage, for the rows that carry usable numbers */
export function mapCoverage(rows: CoverageRow[]): Map<string, DriveCoverage> {
  const out = new Map<string, DriveCoverage>()
  for (const r of rows) {
    if (!r || typeof r.drive !== 'string') continue
    out.set(driveIdOf(r.drive), {
      filesListed: num(r.files_listed), foldersListed: num(r.folders_listed),
      excludedFiles: num(r.excluded_files), excludedBytes: num(r.excluded_bytes), listedBytes: num(r.indexed_bytes),
    })
  }
  return out
}

/** What api_globe_start gives the planet: drives (with coverage), their root folders, and the first levels of folders. */
export interface GlobeStart {
  drives: Drive[]
  roots: Folder[]
  folders: Folder[]
  /** parent id -> how many sub-folders it has in the index (a parent with fewer rows here is only partly shown) */
  siblingTotals: Map<string, number>
}
export function mapGlobeStart(rows: GlobeStartRow[]): GlobeStart {
  const drives: Drive[] = [], roots: Folder[] = [], folders: Folder[] = [], siblingTotals = new Map<string, number>()
  for (const r of rows) {
    if (!r) continue
    // a drive without a root folder row still appears (path and numbers are null): it keeps its place on the planet
    if (r.kind !== 'drive' && typeof r.path !== 'string') continue
    if (r.kind === 'drive') {
      if (typeof r.path !== 'string' && typeof r.root_path !== 'string') continue
      const d = mapDrive({
        drive: r.drive, root_path: r.root_path || r.path || `${r.drive}\\`, indexed_at: r.indexed_at, files_listed: r.files_listed ?? r.files, folders_listed: r.folders_listed ?? null,
        indexed_bytes: r.indexed_bytes ?? r.bytes, scan_status: r.scan_status ?? null, label: r.label, file_system: r.file_system, capacity_bytes: r.capacity_bytes, free_bytes: r.free_bytes,
      })
      if (r.excluded_bytes != null || r.excluded_files != null) {
        d.coverage = { filesListed: num(r.files_listed), foldersListed: num(r.folders_listed), excludedFiles: num(r.excluded_files), excludedBytes: num(r.excluded_bytes), listedBytes: num(r.listed_bytes) }
      }
      drives.push(d)
      roots.push(mapFolder({ drive: r.drive, path: r.root_path || r.path || `${r.drive}\\`, name: r.name, parent_path: null, bytes: r.bytes, files: r.files, child_folder_count: r.child_folder_count, direct_file_count: r.direct_file_count, indexed_at: r.indexed_at, in_index: r.in_index }))
    } else {
      const f = mapFolder(r)
      folders.push(f)
      if (f.parentId && r.total_count != null) siblingTotals.set(f.parentId, r.total_count)
    }
  }
  return { drives, roots, folders, siblingTotals }
}

export function mapFolder(r: FolderRow): Folder {
  const path = normPath(r.path)
  const direct = num(r.direct_file_count)
  return {
    id: idOfPath(path), kind: 'folder', driveId: driveIdOf(r.drive || path),
    parentId: isDriveRootPath(path) ? null : idOfPath(r.parent_path || parentPathOf(path) || path),
    name: r.name || lastSegment(path), path, depth: depthOfPath(path),
    sizeBytes: num(r.bytes), fileCount: num(r.files),
    directFileCount: direct,
    // every direct file can be listed (paged), so the listing is complete; how many are loaded is the lazy loader's business
    listedFileCount: direct, listingComplete: true,
    childFolderCount: num(r.child_folder_count),
    // modifiedAt: the backend has no folder timestamp. Left unset on purpose.
  }
}

export function mapFile(r: FileRow): FileItem {
  const path = normPath(r.path)
  const name = r.name || lastSegment(path)
  const ext = cleanExt(r.ext, name)
  return {
    id: idOfPath(path), kind: 'file', driveId: driveIdOf(r.drive || path), folderId: idOfPath(parentPathOf(path) ?? path),
    name, ext, path, sizeBytes: num(r.size_bytes), category: categoryOfExt(ext),
    modifiedAt: r.modified ?? '', createdAt: r.created ?? null, accessedAt: r.accessed ?? null,
    accessedIsApproximate: true, // Windows "last accessed" is only a hint
    mimeType: mimeOfExt(ext),
  }
}

const SUMMARY_STATUS = new Set<SummaryStatus>(['pending', 'done', 'skipped', 'failed'])
export function mapFileDetail(r: FileDetailRow): FileItem {
  const f = mapFile(r)
  const st = r.content_status as SummaryStatus | null
  if (st && SUMMARY_STATUS.has(st)) {
    const content: FileContent = { status: st }
    if (r.content_summary) content.summary = r.content_summary
    if (r.content_tags?.length) content.tags = r.content_tags
    if (r.content_words != null) content.words = r.content_words
    if (r.content_error) content.reason = r.content_error
    f.content = content
  }
  return f
}

/** A file found by a search that returns only path/size/dates (no name or ext column). */
export const mapPathOnlyFile = (r: { path: string; size_bytes: number | null; modified: Ts; created?: Ts; accessed?: Ts; drive?: string }): FileItem =>
  mapFile({ drive: r.drive ?? r.path.slice(0, 2), path: r.path, name: null, ext: null, size_bytes: r.size_bytes, modified: r.modified, created: r.created, accessed: r.accessed })

const CLEANUP_CATEGORY = new Set<CleanupHint['category']>(['installer', 'archive', 'temp_cache', 'download', 'app_data', 'old_file'])
export function mapCleanup(r: UnusedRow): CleanupHint {
  return {
    category: CLEANUP_CATEGORY.has(r.category as CleanupHint['category']) ? (r.category as CleanupHint['category']) : 'old_file',
    risk: r.risk === 'low' || r.risk === 'high' ? r.risk : 'medium',
    reason: r.reason ?? '',
  }
}

export const isMatchExact = (m: string | null) => !/similar|typo|fuzzy|close/i.test(m ?? '')
export function mapContentMatchedIn(m: string | null): 'name' | 'tags' | 'summary' | 'text' {
  const s = (m ?? '').toLowerCase()
  return s.includes('name') ? 'name' : s.includes('tag') ? 'tags' : s.includes('summar') ? 'summary' : 'text'
}

// ---------------------------------------------------------------- derived folder colour category (name hints)
/** Until a folder's own files are loaded, its house style is guessed from its name. Replaced by the file mix once known. */
export function folderCategoryFromName(name: string): 'document' | 'media' | 'code' | 'archive' | 'general' {
  const n = name.toLowerCase()
  if (/^(documents?|docs|papers|books|reports|notes|desktop)$/.test(n)) return 'document'
  if (/^(pictures?|photos?|images?|videos?|movies|music|media|camera roll|screenshots|recordings)$/.test(n)) return 'media'
  if (/^(src|source|projects?|repos?|code|dev|development|node_modules|\.git|git|workspace|visual studio.*|python.*)$/.test(n)) return 'code'
  if (/^(downloads?|archives?|backups?|installers?|setup)$/.test(n)) return 'archive'
  return 'general'
}

// ---------------------------------------------------------------- error mapping
export type ErrorKind = 'auth' | 'not_found' | 'invalid_input' | 'rate_limited' | 'temporarily_unavailable' | 'unknown'
export interface RawRpcError { message?: string; code?: string; status?: number; hint?: string | null; details?: string | null }
/** Postgres / PostgREST / network error -> the contract's error codes (auth gets its own kind so the app can ask to sign in). */
export function classifyError(e: RawRpcError): { kind: ErrorKind; message: string } {
  const msg = (e.message ?? '').trim()
  const status = e.status ?? 0
  if (e.code === '42501' || status === 401 || status === 403 || /not allowed|jwt expired|invalid jwt|jwt/i.test(msg)) {
    return { kind: 'auth', message: 'Your sign-in has ended. Please sign in again.' }
  }
  if (status === 429 || /rate limit|too many/i.test(msg)) return { kind: 'rate_limited', message: 'Too many requests right now. Please wait a moment.' }
  if (e.code === '57014' || /statement timeout|canceling statement/i.test(msg)) {
    return { kind: 'temporarily_unavailable', message: 'The index took too long to answer. Please try again.' }
  }
  if (status === 0 || status >= 500 || /failed to fetch|networkerror|network request failed|load failed|aborted|timeout/i.test(msg)) {
    return { kind: 'temporarily_unavailable', message: 'The index is not answering right now (it may be waking up). Please try again.' }
  }
  if (e.code === 'P0001' || (e.code ?? '').startsWith('22') || status === 400) {
    return { kind: 'invalid_input', message: msg || 'That request was not valid.' }
  }
  return { kind: 'unknown', message: msg || 'Something went wrong.' }
}
