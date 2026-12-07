/**
 * SYNTHETIC backend fixtures: an in-memory stand-in for the `api_*` functions, producing rows in the backend's
 * snake_case shape. Used by the unit tests and by the dev-only fixture-live mode (VITE_LIVE_FIXTURES=1).
 * Nothing here is real data and nothing here talks to a network.
 *
 * It mimics the documented behaviour: only folders of 1 MB or more have a row, paging is offset based with
 * `total_count`, p_limit is capped at 100, getFolder returns no rows for a path with neither a folder row nor
 * files, and a stranger gets error 42501 "Not allowed.".
 */
import type { RpcResponse, RpcTransport } from './LiveExplorerService'
import { MAX_PAGE, idOfPath, normPath, parentPathOf, type RpcName } from './rpcMap'

const MB = 1024 * 1024
const BASE = Date.UTC(2026, 10, 20) // fixed "now" for the data: 2026-11-20
const iso = (daysAgo: number) => new Date(BASE - daysAgo * 86_400_000).toISOString()

export interface FxFile { path: string; name: string; ext: string; size_bytes: number; modified: string; created: string | null; accessed: string | null }
export interface FxFolder { path: string; name: string; bytes: number; files: number }
export interface FxDrive {
  drive: string; label: string | null; capacity: number | null; free: number | null; indexed_at: string
  /** the drive's own columns (api_list_drives / api_drive_coverage), when the data brings them (the demo index does) */
  info?: { label: string | null; file_system: string | null; capacity_bytes: number | null; free_bytes: number | null; scan_status: string | null; files_listed: number | null; folders_listed: number | null; indexed_bytes: number | null; excluded_files: number | null; excluded_bytes: number | null }
}

interface Spec {
  name: string
  files?: Array<[name: string, mb: number, daysAgo?: number]>
  gen?: { count: number; prefix: string; ext: string; mb: number } // many files at once (paging cases)
  hiddenMb?: number // size that is counted but not listed (excluded folders, noise)
  hiddenFiles?: number
  kids?: Spec[]
  /** synthetic content summaries by file name */
  content?: Record<string, { status: 'done' | 'pending' | 'skipped' | 'failed'; summary?: string; tags?: string[]; error?: string }>
}

const TREE: Record<string, Spec[]> = {
  'C:': [
    { name: 'Users', kids: [{ name: 'Sam', kids: [
      { name: 'Documents',
        files: [['Quarterly report.docx', 2.4, 12], ['budget 2026.xlsx', 1.1, 40], ['Résumé 履歴書 📄.pdf', 0.6, 300], ['notes', 0.01, 5], ['Makefile', 0.02, 70], ['.gitignore', 0.001, 200], ['archive.tar.gz', 18, 400]],
        content: {
          'Quarterly report.docx': { status: 'done', summary: 'A sample quarterly report with made-up figures.', tags: ['report', 'sample'] },
          'budget 2026.xlsx': { status: 'pending' },
          'Résumé 履歴書 📄.pdf': { status: 'skipped', error: 'File type not summarised' },
        },
        kids: [
          { name: 'Taxes', files: [['return-2024.pdf', 1.8, 500], ['receipt-01.jpg', 1.2, 450], ['receipt-02.jpg', 1.3, 449]] },
          { name: 'Tiny', files: [['a.txt', 0.05, 3], ['b.txt', 0.04, 2]] }, // under 1 MB: no folder row
        ] },
      { name: 'Downloads', gen: { count: 51, prefix: 'download-', ext: 'zip', mb: 3 } }, // 51 files: just over one page
      { name: 'Pictures', gen: { count: 120, prefix: 'IMG_', ext: 'jpg', mb: 2.5 },
        kids: [
          { name: 'Holiday', gen: { count: 100, prefix: 'HOL_', ext: 'png', mb: 1.2 } }, // exactly the p_limit cap
          { name: 'Screenshots', gen: { count: 101, prefix: 'shot-', ext: 'png', mb: 0.6 } },
        ] },
      { name: 'Videos', files: [['wedding.mp4', 1400, 200], ['trip.mkv', 900, 120], ['clip.mov', 220, 30]] },
      { name: 'Projects', kids: [
        { name: 'app', files: [['package.json', 0.01, 2], ['README.md', 0.02, 2]], kids: [{ name: 'src', files: [['main.ts', 1.2, 1], ['index.html', 1.1, 1], ['styles.css', 1.05, 1]] }], hiddenMb: 480, hiddenFiles: 9000 },
        { name: 'cache-only', hiddenMb: 64, hiddenFiles: 800 }, // no listed files, no sub-folders: an "empty" house with real size
      ] },
    ] }] },
    { name: 'Windows', hiddenMb: 21_000, hiddenFiles: 200_000 },
    { name: 'Program Files', hiddenMb: 9_000, hiddenFiles: 60_000 },
  ],
  'D:': [
    { name: 'Backup', kids: [{ name: 'Old PC', gen: { count: 50, prefix: 'backup-', ext: 'bak', mb: 12 } }], files: [['restore-notes.txt', 1.5, 800]] },
    { name: 'Games', hiddenMb: 40_000, hiddenFiles: 90_000 },
  ],
}

// ---------------------------------------------------------------- build the tables
export interface Built { drives: FxDrive[]; folders: FxFolder[]; files: FxFile[]; content: Map<string, NonNullable<Spec['content']>[string]> }
let built: Built | null = null
let builtBig: Built | null = null

/** dev-only: ~1,700 extra folders (30 groups x 18 folders x 2 sub-folders) to profile the planet with a heavy layout */
function bigSpecs(): Spec[] {
  let seed = 7
  const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff }
  return Array.from({ length: 30 }, (_, g) => ({
    name: `Group${String(g).padStart(2, '0')}`,
    kids: Array.from({ length: 18 }, (_, k) => ({
      name: `Folder${String(k).padStart(2, '0')}`, hiddenMb: 3 + Math.round(rnd() * 120), hiddenFiles: 20 + Math.round(rnd() * 900),
      kids: Array.from({ length: 2 }, (_, j) => ({ name: `Part${j}`, hiddenMb: 2 + Math.round(rnd() * 60), hiddenFiles: 5 + Math.round(rnd() * 300) })),
    })),
  }))
}

export function buildFixtureTables(big = false): Built {
  if (big ? builtBig : built) return (big ? builtBig : built)!
  const folders: FxFolder[] = [], files: FxFile[] = [], content = new Map<string, NonNullable<Spec['content']>[string]>()
  const drives: FxDrive[] = []
  const walk = (parentPath: string, s: Spec): { bytes: number; files: number } => {
    const path = `${parentPath}\\${s.name}`
    let bytes = Math.round((s.hiddenMb ?? 0) * MB), count = s.hiddenFiles ?? 0
    const add = (name: string, mb: number, daysAgo: number) => {
      const ext = name.includes('.') && !name.startsWith('.') ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : name.startsWith('.') ? '' : ''
      const size = Math.max(1, Math.round(mb * MB))
      files.push({ path: `${path}\\${name}`, name, ext, size_bytes: size, modified: iso(daysAgo), created: daysAgo > 100 ? null : iso(daysAgo + 3), accessed: daysAgo > 60 ? iso(daysAgo - 1) : null })
      bytes += size; count += 1
    }
    for (const [n, mb, d] of s.files ?? []) add(n, mb, d ?? 10)
    if (s.gen) for (let i = 1; i <= s.gen.count; i++) add(`${s.gen.prefix}${String(i).padStart(4, '0')}.${s.gen.ext}`, s.gen.mb, (i * 7) % 400)
    for (const [n, c] of Object.entries(s.content ?? {})) content.set(`${path}\\${n}`.toLowerCase(), c)
    for (const k of s.kids ?? []) { const t = walk(path, k); bytes += t.bytes; count += t.files }
    if (bytes >= MB) folders.push({ path, name: s.name, bytes, files: count }) // folders under 1 MB get no row
    return { bytes, files: count }
  }
  const tree: Record<string, Spec[]> = big ? { ...TREE, 'C:': [...TREE['C:'], ...bigSpecs()] } : TREE
  for (const [drive, specs] of Object.entries(tree)) {
    let bytes = 0, count = 0
    for (const s of specs) { const t = walk(drive, s); bytes += t.bytes; count += t.files }
    folders.push({ path: `${drive}\\`, name: `${drive}\\`, bytes, files: count })
    // C: has a label and capacity; D: is "old style" (null optionals) to cover the missing-optionals case
    drives.push(drive === 'C:'
      ? { drive, label: 'Windows', capacity: 512 * 1024 * MB, free: 180 * 1024 * MB, indexed_at: iso(1) }
      : { drive, label: null, capacity: null, free: null, indexed_at: iso(2) })
  }
  const out = { drives, folders, files, content }
  if (big) builtBig = out; else built = out
  return out
}

// ---------------------------------------------------------------- the transport
export type FixtureMode = 'big' | 'ok' | 'slow' | 'error' | 'cold' | 'rate' | 'auth' | 'denied' | 'empty'
export interface FixtureOptions {
  mode?: FixtureMode
  latencyMs?: number
  /** the very first call fails (cold start / expired token) and later ones succeed */
  failFirst?: 'cold' | 'auth'
  /** the backend predates api_globe_start: the call fails like an unknown function and the client falls back */
  noGlobeStart?: boolean
  /** answer from these tables instead of the built-in synthetic ones (the demo data source passes its own) */
  tables?: Built
}

const ok = (data: unknown): RpcResponse => ({ data, error: null, status: 200 })
const fail = (message: string, code: string | undefined, status: number): RpcResponse => ({ data: null, error: { message, code, status }, status })

const keyOf = (p: string) => normPath(p).toLowerCase().replace(/\\$/, '')
const folderKey = (path: string) => keyOf(parentPathOf(path) ?? '')

export type FixtureTransport = RpcTransport & { calls: Array<{ fn: string; params: Record<string, unknown> }>; setMode(m: FixtureMode): void }

export function createFixtureTransport(options: FixtureOptions = {}): FixtureTransport {
  const big = options.mode === 'big'
  const t = options.tables ?? buildFixtureTables(big)
  const calls: Array<{ fn: string; params: Record<string, unknown> }> = []
  let first = options.failFirst
  let mode: FixtureMode = options.mode === 'big' ? 'ok' : options.mode ?? 'ok'

  const page = <R>(rows: R[], p: Record<string, unknown>): Array<R & { total_count: number }> => {
    const limit = Math.max(1, Math.min(MAX_PAGE, Number(p.p_limit ?? 50))), offset = Math.max(0, Number(p.p_offset ?? 0))
    return rows.slice(offset, offset + limit).map(r => ({ ...r, total_count: rows.length }))
  }
  const folderRow = (f: FxFolder) => {
    const key = keyOf(f.path)
    return {
      drive: f.path.slice(0, 2), path: f.path, name: f.name, parent_path: parentPathOf(f.path), bytes: f.bytes, files: f.files,
      child_folder_count: t.folders.filter(c => folderKey(c.path) === key).length,
      direct_file_count: t.files.filter(x => folderKey(x.path) === key).length,
      indexed_at: iso(1), in_index: true,
    }
  }
  const fileRow = (f: FxFile) => ({ drive: f.path.slice(0, 2), path: f.path, name: f.name, ext: f.ext, size_bytes: f.size_bytes, modified: f.modified, created: f.created, accessed: f.accessed })

  const handle = (fn: RpcName, p: Record<string, unknown>): RpcResponse => {
    switch (fn) {
      case 'api_list_drives':
        return ok(t.drives.map(d => {
          const root = t.folders.find(f => keyOf(f.path) === d.drive.toLowerCase())!
          if (d.info) return { drive: d.drive, root_path: `${d.drive}\\`, indexed_at: d.indexed_at, ...d.info }
          return { drive: d.drive, root_path: `${d.drive}\\`, indexed_at: d.indexed_at, files_listed: root.files, folders_listed: t.folders.filter(f => f.path.startsWith(d.drive)).length, indexed_bytes: root.bytes, scan_status: 'complete', label: d.label, file_system: d.label ? 'NTFS' : null, capacity_bytes: d.capacity, free_bytes: d.free }
        }))
      case 'api_drive_coverage':
        // C: skips system folders and caches; D: has nothing excluded (and no row would also be fine)
        if (t.drives.some(d => d.info)) return ok(t.drives.filter(d => d.info).map(d => ({ drive: d.drive, files_listed: d.info!.files_listed, folders_listed: d.info!.folders_listed, excluded_files: d.info!.excluded_files, excluded_bytes: d.info!.excluded_bytes, indexed_bytes: Math.max(0, (d.info!.indexed_bytes ?? 0) - (d.info!.excluded_bytes ?? 0)) })))
        return ok(t.drives.filter(d => d.drive.toUpperCase().startsWith('C')).map(d => {
          const root = t.folders.find(f => keyOf(f.path) === d.drive.toLowerCase())!
          const excludedBytes = 36 * 1024 ** 3
          return { drive: d.drive, files_listed: root.files, folders_listed: t.folders.filter(f => f.path.startsWith(d.drive)).length, excluded_files: 98_765, excluded_bytes: excludedBytes, indexed_bytes: Math.max(0, root.bytes - excludedBytes) }
        }))
      case 'api_globe_start': {
        if (options.noGlobeStart) return fail('Could not find the function public.api_globe_start', 'PGRST202', 404)
        const depth = Math.max(1, Math.min(3, Number(p.p_depth ?? 2)))
        const out: unknown[] = []
        const frontier: string[] = []
        for (const d of t.drives) {
          const root = t.folders.find(f => keyOf(f.path) === d.drive.toLowerCase())!
          const fr = folderRow(root)
          out.push({
            ...fr, indexed_at: d.indexed_at, kind: 'drive', level: 0, drive: d.drive, path: `${d.drive}\\`, name: d.drive, parent_path: null, total_count: null, root_path: `${d.drive}\\`, scan_status: 'complete',
            label: d.label, file_system: d.label ? 'NTFS' : null, capacity_bytes: d.capacity, free_bytes: d.free,
            files_listed: root.files, folders_listed: t.folders.filter(f => f.path.startsWith(d.drive)).length, indexed_bytes: root.bytes, listed_bytes: Math.max(0, root.bytes - (d.drive.toUpperCase().startsWith('C') ? 36 * 1024 ** 3 : 0)),
            excluded_files: d.drive.toUpperCase().startsWith('C') ? 98_765 : 0, excluded_bytes: d.drive.toUpperCase().startsWith('C') ? 36 * 1024 ** 3 : 0,
            ...(d.info ? { ...d.info, listed_bytes: Math.max(0, (d.info.indexed_bytes ?? 0) - (d.info.excluded_bytes ?? 0)) } : {}),
          })
          frontier.push(keyOf(root.path))
        }
        let level = frontier
        for (let lv = 1; lv <= depth && out.length < 800; lv++) {
          const next: string[] = []
          const rows: Array<{ f: FxFolder; total: number }> = []
          for (const key of level) {
            const kids = t.folders.filter(f => folderKey(f.path) === key).sort((a, b) => b.bytes - a.bytes || a.path.localeCompare(b.path))
            kids.slice(0, 100).forEach(f => rows.push({ f, total: kids.length }))
          }
          rows.sort((a, b) => b.f.bytes - a.f.bytes)
          for (const { f, total } of rows) { if (out.length >= 800) break; out.push({ ...folderRow(f), kind: 'folder', level: lv, total_count: total }); next.push(keyOf(f.path)) }
          level = next
        }
        return ok(out)
      }
      case 'api_get_folder': {
        const key = keyOf(String(p.p_path))
        const row = t.folders.find(f => keyOf(f.path) === key)
        if (row) return ok([folderRow(row)])
        const direct = t.files.filter(f => folderKey(f.path) === key)
        if (!direct.length) return ok([]) // no folder row and no files: zero rows
        const path = direct[0].path.slice(0, direct[0].path.lastIndexOf('\\'))
        return ok([{ drive: path.slice(0, 2), path, name: path.slice(path.lastIndexOf('\\') + 1), parent_path: parentPathOf(path), bytes: direct.reduce((s, f) => s + f.size_bytes, 0), files: direct.length, child_folder_count: 0, direct_file_count: direct.length, indexed_at: iso(1), in_index: false }])
      }
      case 'api_list_child_folders': {
        const sort = String(p.p_sort ?? 'size')
        if (sort !== 'size' && sort !== 'name') return fail('sort must be size or name.', 'P0001', 400)
        const key = keyOf(String(p.p_parent))
        const kids = t.folders.filter(f => folderKey(f.path) === key).sort((a, b) => sort === 'size' ? b.bytes - a.bytes || a.path.localeCompare(b.path) : a.name.toLowerCase().localeCompare(b.name.toLowerCase()))
        return ok(page(kids.map(folderRow), p))
      }
      case 'api_list_files': {
        const sort = String(p.p_sort ?? 'name')
        if (!['name', 'size', 'modified'].includes(sort)) return fail('sort must be name, size or modified.', 'P0001', 400)
        const key = keyOf(String(p.p_folder)), dir = p.p_desc ? -1 : 1
        const list = t.files.filter(f => folderKey(f.path) === key).sort((a, b) =>
          dir * (sort === 'size' ? a.size_bytes - b.size_bytes : sort === 'modified' ? a.modified.localeCompare(b.modified) : a.name.toLowerCase().localeCompare(b.name.toLowerCase())) || a.path.localeCompare(b.path))
        return ok(page(list.map(fileRow), p))
      }
      case 'api_get_file': {
        const path = normPath(String(p.p_path)), f = t.files.find(x => keyOf(x.path) === keyOf(path))
        if (!f) return ok([])
        const c = t.content.get(f.path.toLowerCase())
        return ok([{ ...fileRow(f), parent_path: parentPathOf(f.path), indexed_at: iso(1), content_status: c?.status ?? null, content_summary: c?.summary ?? null, content_tags: c?.tags ?? null, content_words: c?.summary ? 420 : null, content_error: c?.error ?? null, content_summarized_at: c ? iso(2) : null }])
      }
      case 'api_get_breadcrumb': {
        const n = normPath(String(p.p_path))
        if (!/^[A-Za-z]:/.test(n)) return fail('api_get_breadcrumb needs a path that starts with a drive letter, for example C:\\Users.', 'P0001', 400)
        const parts = n.split('\\').filter(Boolean)
        return ok(parts.map((seg, i) => ({ depth: i, kind: i === 0 ? 'drive' : 'folder', name: seg, path: i === 0 ? `${seg}\\` : parts.slice(0, i + 1).join('\\') })))
      }
      case 'api_find_files': {
        const words = String(p.p_name ?? '').toLowerCase().split(/\W+/).filter(Boolean)
        const rows = t.files.filter(f => words.every(w => f.name.toLowerCase().includes(w)))
          .slice(0, Number(p.p_limit ?? 20)).map(f => ({ path: f.path, size_bytes: f.size_bytes, size: '', modified: f.modified, created: f.created, accessed: f.accessed, drive: f.path.slice(0, 2), match: 'exact' }))
        return ok(rows)
      }
      case 'api_space_usage': {
        const what = String(p.p_what ?? 'files'), limit = Number(p.p_limit ?? 10)
        if (what === 'folders') return ok([...t.folders].sort((a, b) => b.bytes - a.bytes).slice(0, limit).map(f => ({ what: 'folder', label: f.path, size_bytes: f.bytes, size: '', files: f.files, modified: null })))
        if (what === 'types') {
          const by = new Map<string, { b: number; n: number }>()
          for (const f of t.files) { const e = by.get(f.ext) ?? { b: 0, n: 0 }; e.b += f.size_bytes; e.n++; by.set(f.ext, e) }
          return ok([...by].sort((a, b) => b[1].b - a[1].b).slice(0, limit).map(([ext, v]) => ({ what: 'type', label: ext === '' ? '(no extension)' : ext, size_bytes: v.b, size: '', files: v.n, modified: null })))
        }
        return ok([...t.files].sort((a, b) => b.size_bytes - a.size_bytes).slice(0, limit).map(f => ({ what: 'file', label: f.path, size_bytes: f.size_bytes, size: '', files: null, modified: f.modified })))
      }
      case 'api_unused_files':
        return ok([...t.files].sort((a, b) => a.modified.localeCompare(b.modified)).slice(0, Number(p.p_limit ?? 20)).map(f => ({ path: f.path, size_bytes: f.size_bytes, size: '', modified: f.modified, accessed: f.accessed, days_unused: Math.round((BASE - Date.parse(f.modified)) / 86_400_000), drive: f.path.slice(0, 2), category: 'old_file', risk: 'medium', reason: 'Not used for a long time.', matching_files: 0, matching_size: '' })))
      case 'api_search_contents': {
        const q = String(p.p_query ?? '').toLowerCase()
        const hits = [...t.content].filter(([, c]) => c.status === 'done' && (c.summary ?? '').toLowerCase().includes(q)).map(([path, c]) => {
          const f = t.files.find(x => x.path.toLowerCase() === path)!
          return { path: f.path, name: f.name, modified: f.modified, summary: c.summary, tags: c.tags ?? null, snippet: c.summary, status: c.status, match: 'all words' }
        })
        return ok(hits)
      }
      case 'api_index_info':
        return ok(t.drives.map(d => ({ drive: d.drive, indexed_at: d.indexed_at, scan_status: 'complete' })))
      case 'api_content_info':
        return ok([])
      default:
        return fail('unknown function', '42883', 404)
    }
  }

  const transport = (async (fn: RpcName, params: Record<string, unknown>): Promise<RpcResponse> => {
    calls.push({ fn, params })
    if (options.latencyMs || mode === 'slow') await new Promise(r => setTimeout(r, mode === 'slow' ? 2500 : options.latencyMs))
    if (first) {
      const f = first; first = undefined
      return f === 'auth' ? fail('Not allowed.', '42501', 403) : fail('Failed to fetch', undefined, 0)
    }
    if (mode === 'denied' || mode === 'auth') return fail('Not allowed.', '42501', 403)
    if (mode === 'error') return fail('Unexpected failure in the fixture.', 'XX000', 500)
    if (mode === 'cold') return fail('upstream request timeout', undefined, 504)
    if (mode === 'rate') return fail('Too many requests', undefined, 429)
    if (mode === 'empty' && fn !== 'api_list_drives') return ok([])
    return handle(fn, params)
  }) as FixtureTransport
  transport.calls = calls
  transport.setMode = m => { mode = m }
  return transport
}

export { idOfPath as fixtureId }
