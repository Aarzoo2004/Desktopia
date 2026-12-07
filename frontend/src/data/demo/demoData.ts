import type { Built, FxDrive, FxFile, FxFolder } from '../live/fixtures'

/** Demo mode's data: demo/demo-index.json, a FICTIONAL PC. It is bundled as its own lazy chunk and read only in demo mode. */
export interface DemoJson {
  meta: { demo: boolean; notice?: string; machine?: string; owner?: string; indexed_at?: string }
  drives: Array<{
    drive: string; root_path: string; label: string | null; file_system: string | null; capacity_bytes: number | null; free_bytes: number | null
    indexed_at: string; scan_status: string | null; files_listed: number | null; folders_listed: number | null; indexed_bytes: number | null
    excluded_files: number | null; excluded_bytes: number | null
  }>
  folders: Array<{ drive: string; path: string; name: string; parent_path: string | null; bytes: number; files: number }>
  files: Array<{
    drive: string; path: string; name: string; ext: string; size_bytes: number; modified: string; created: string | null; accessed: string | null
    content_status: string | null; content_summary: string | null; content_tags: string[] | null
  }>
}

export const DEMO_NOTICE_FALLBACK = 'Demo data. Every drive, folder, file, name and number is generated and fictional; nothing comes from a real PC.'

let loading: Promise<DemoJson> | null = null
let loaded: DemoJson | null = null
let tables: Built | null = null

/** Loads the JSON once (a separate chunk: never fetched unless demo mode is on). */
export function loadDemoJson(): Promise<DemoJson> {
  loading ??= import('../../../../demo/demo-index.json').then(m => {
    loaded = (m.default ?? m) as unknown as DemoJson
    return loaded
  })
  return loading
}

/** The badge text from the data itself (`meta.notice`), or the standard sentence while it has not loaded. */
export const demoNotice = (): string => loaded?.meta.notice || DEMO_NOTICE_FALLBACK
export const demoLoaded = (): DemoJson | null => loaded

const root = (path: string) => (/^[A-Za-z]:$/.test(path) ? `${path}\\` : path)

/** The demo data as the fixture transport's tables. Child/file counts are computed by the transport from the paths. */
export function demoTables(j: DemoJson): Built {
  if (tables) return tables
  const drives: FxDrive[] = j.drives.map(d => ({
    drive: d.drive, label: d.label, capacity: d.capacity_bytes, free: d.free_bytes, indexed_at: d.indexed_at,
    info: { label: d.label, file_system: d.file_system, capacity_bytes: d.capacity_bytes, free_bytes: d.free_bytes, scan_status: d.scan_status, files_listed: d.files_listed, folders_listed: d.folders_listed, indexed_bytes: d.indexed_bytes, excluded_files: d.excluded_files, excluded_bytes: d.excluded_bytes },
  }))
  const folders: FxFolder[] = j.folders.map(f => ({ path: root(f.path), name: f.parent_path === null ? `${f.path}\\` : f.name, bytes: f.bytes, files: f.files }))
  const files: FxFile[] = j.files.map(f => ({ path: f.path, name: f.name, ext: f.ext, size_bytes: f.size_bytes, modified: f.modified, created: f.created, accessed: f.accessed }))
  const content: Built['content'] = new Map()
  for (const f of j.files) {
    if (!f.content_status) continue
    const status = f.content_status as 'done' | 'pending' | 'skipped' | 'failed'
    content.set(f.path.toLowerCase(), { status, summary: f.content_summary ?? undefined, tags: f.content_tags ?? undefined })
  }
  tables = { drives, folders, files, content }
  return tables
}
