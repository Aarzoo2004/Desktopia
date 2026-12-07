import type { Drive, ErrorCode, ExplorerService, FileItem, Folder, Result } from './explorerService'
import type { FolderCategory, FolderView, TreeIndex } from './types'
import { buildCrumbs, crumbsToPath } from './trail'
import { FOLDER_CATEGORY_OF, dominantCategory } from '../utils/folderCategory'

export class ExplorerError extends Error {
  code: ErrorCode
  retryAfterSeconds?: number
  constructor(code: ErrorCode, message: string, retryAfterSeconds?: number) {
    super(message)
    this.code = code
    this.retryAfterSeconds = retryAfterSeconds
  }
}

export const PC_ID = 'pc'

function unwrap<T>(r: Result<T>): T {
  if (!r.ok) throw new ExplorerError(r.error.code, r.error.message, r.error.retryAfterSeconds)
  return r.data
}

/** Every page of a paged list (the service says `nextCursor` while more exist). */
async function allPages<T>(fetch: (cursor?: string) => Promise<Result<T[]>>): Promise<T[]> {
  const out: T[] = []
  let cursor: string | undefined
  for (let i = 0; i < 200; i++) {
    const r = await fetch(cursor)
    out.push(...unwrap(r))
    if (!r.ok || !r.meta.nextCursor) break
    cursor = r.meta.nextCursor
  }
  return out
}

/** At most `n` service calls in flight at once. */
function limiter(n: number) {
  let active = 0
  const waiting: Array<() => void> = []
  return async <T>(fn: () => Promise<T>): Promise<T> => {
    if (active >= n) await new Promise<void>(r => waiting.push(r))
    active++
    try { return await fn() } finally { active--; waiting.shift()?.() }
  }
}

/** Bytes a drive holds: used space when the service knows it, otherwise what the index covers. */
export function driveBytes(d: Drive, root?: Folder): number {
  return d.usedBytes ?? d.indexedBytes ?? root?.sizeBytes ?? 0
}

type Bytes = Partial<Record<FolderCategory, number>>

/**
 * Reads the whole folder tree (and the listed files of each folder) through ExplorerService and
 * returns a synchronous in-memory index for the village, interior and planet views.
 * Throws ExplorerError when the service reports an error, so the UI can show it with a Retry.
 */
export async function loadTree(service: ExplorerService): Promise<TreeIndex> {
  const drivesRes = await service.listDrives()
  const drives: Drive[] = unwrap(drivesRes)

  // folders and their listed files. Each folder's children and files are requested as soon as the
  // folder is known (no waiting for a whole level), with a cap on parallel calls.
  const limit = limiter(16)
  const folders = new Map<string, Folder>()
  const kids = new Map<string, string[]>()
  const files = new Map<string, FileItem[]>()
  const driveOfRoot = new Map<string, Drive>()

  const visit = async (f: Folder): Promise<void> => {
    folders.set(f.id, f)
    const wantKids = (f.childFolderCount ?? 1) > 0
    const wantFiles = (f.listedFileCount ?? f.directFileCount ?? 0) > 0 // a subset of the folder's files when listingComplete is false
    const [children] = await Promise.all([
      wantKids ? allPages(cursor => limit(() => service.listChildFolders(f.id, cursor ? { cursor } : undefined))) : Promise.resolve([] as Folder[]),
      wantFiles ? allPages(cursor => limit(() => service.listFiles(f.id, cursor ? { cursor } : undefined))).then(list => { files.set(f.id, list) }) : Promise.resolve(),
    ])
    kids.set(f.id, children.map(c => c.id))
    await Promise.all(children.map(visit))
  }
  await Promise.all(drives.map(async d => {
    const root = unwrap(await limit(() => service.getFolder(d.rootFolderId)))
    driveOfRoot.set(root.id, d)
    await visit(root)
  }))

  // folder colour category: the category with the most listed bytes in the folder's subtree
  const own = new Map<string, Bytes>()
  for (const [id, list] of files) {
    const b: Bytes = {}
    for (const f of list) { const c = FOLDER_CATEGORY_OF[f.category]; b[c] = (b[c] ?? 0) + f.sizeBytes }
    own.set(id, b)
  }
  const subtree = new Map<string, Bytes>()
  const total = (id: string): Bytes => {
    const cached = subtree.get(id)
    if (cached) return cached
    const sum: Bytes = { ...(own.get(id) ?? {}) }
    for (const k of kids.get(id) ?? []) for (const [c, v] of Object.entries(total(k))) sum[c as FolderCategory] = (sum[c as FolderCategory] ?? 0) + (v ?? 0)
    subtree.set(id, sum)
    return sum
  }

  // views
  const views = new Map<string, FolderView>()
  const parent = new Map<string, string>()
  const children = new Map<string, string[]>()
  for (const f of folders.values()) {
    const drive = driveOfRoot.get(f.id)
    const base: FolderView = { ...f, category: dominantCategory(total(f.id)), files: files.get(f.id) ?? [] }
    views.set(f.id, drive
      // a drive's root folder stands for the drive: it takes the drive's label and totals
      // (capacity facts are optional: without them the drive is as big as what was indexed)
      ? { ...base, name: drive.label ?? f.name, parentId: PC_ID, depth: 0, sizeBytes: driveBytes(drive, f), fileCount: drive.fileCount, drive }
      : base)
    if (f.parentId) parent.set(f.id, f.parentId)
    children.set(f.id, kids.get(f.id) ?? [])
  }
  const rootIds = drives.map(d => d.rootFolderId)
  rootIds.forEach(id => parent.set(id, PC_ID))
  children.set(PC_ID, rootIds)
  const pc: FolderView = {
    id: PC_ID, kind: 'folder', driveId: '', parentId: null, name: 'This PC', path: '', depth: -1,
    sizeBytes: drives.reduce((s, d) => s + driveBytes(d, folders.get(d.rootFolderId)), 0), fileCount: drives.reduce((s, d) => s + d.fileCount, 0),
    directFileCount: 0, listedFileCount: 0, listingComplete: true, childFolderCount: drives.length,
    category: 'general', files: [],
  }
  views.set(PC_ID, pc)

  const dates = drives.map(d => d.indexedAt).filter((x): x is string => !!x).sort()
  return {
    getRoot: () => pc,
    getFolder: id => views.get(id),
    getChildren: id => (children.get(id) ?? []).map(c => views.get(c)).filter((v): v is FolderView => !!v),
    getPath: id => {
      if (id === PC_ID) return [PC_ID]
      if (!views.has(id)) return undefined
      return crumbsToPath(buildCrumbs(id, x => views.get(x), x => parent.get(x)), PC_ID, driveId => drives.find(d => d.id === driveId)?.rootFolderId)
    },
    drives,
    meta: drivesRes.meta,
    indexedAt: dates[dates.length - 1],
  }
}
