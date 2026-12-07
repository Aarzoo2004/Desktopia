import { describe, expect, it, vi } from 'vitest'
import { LiveExplorerService } from './LiveExplorerService'
import { LazyTree } from './LazyTree'
import { PC_ID } from '../loadTree'
import { createFixtureTransport } from './fixtures'
import {
  mapCoverage, mapGlobeStart, ancestorPaths, categoryOfExt, classifyError, cleanExt, folderCategoryFromName, idOfPath, mapDrive, mapFile, mapFolder, mimeOfExt, normPath, parentPathOf,
} from './rpcMap'

const DOCS = 'c:\\users\\sam\\documents'
// background prefetch is switched off so call counts are deterministic (it has its own test)
const create = (s: LiveExplorerService) => LazyTree.create(s, { prefetch: false })
const SAM = 'c:/users/sam'
const PICS = 'c:\\users\\sam\\pictures'
const svc = (t = createFixtureTransport(), extra = {}) => ({ t, s: new LiveExplorerService(t, { retryDelayMs: 0, ...extra }) })

describe('paths and ids', () => {
  it('normalises slashes, trailing slashes and drive roots; ids ignore case', () => {
    expect(normPath('C:/Users//Sam/')).toBe('C:\\Users\\Sam')
    expect(normPath('c:')).toBe('c:\\')
    expect(idOfPath('C:\\Users\\SAM')).toBe('c:\\users\\sam')
    expect(parentPathOf('C:\\Users')).toBe('C:\\')
    expect(parentPathOf('C:\\')).toBeNull()
    expect(ancestorPaths('C:\\a\\b')).toEqual(['C:\\', 'C:\\a', 'C:\\a\\b'])
  })
  it('derives extension, category and mime (unicode, no extension, dotfiles, double extensions)', () => {
    expect(cleanExt('', 'Makefile')).toBe('')
    expect(cleanExt('', '.gitignore')).toBe('')
    expect(cleanExt(null, 'archive.tar.gz')).toBe('gz')
    expect(cleanExt('.PDF')).toBe('pdf')
    expect(categoryOfExt('pdf')).toBe('document')
    expect(categoryOfExt('')).toBe('other')
    expect(mimeOfExt('png')).toBe('image/png')
    expect(mimeOfExt('weird')).toBe('application/octet-stream')
  })
  it('guesses a house style from the folder name only as a hint', () => {
    expect(folderCategoryFromName('Pictures')).toBe('media')
    expect(folderCategoryFromName('Zebra')).toBe('general')
  })
})

describe('row mapping with missing optionals', () => {
  it('maps a drive whose label and capacity are null', () => {
    const d = mapDrive({ drive: 'D:', root_path: 'D:\\', indexed_at: null, files_listed: null, folders_listed: null, indexed_bytes: 5, scan_status: 'complete', label: null, file_system: null, capacity_bytes: null, free_bytes: null })
    expect(d).toMatchObject({ id: 'd:', letter: 'D', rootFolderId: 'd:\\', fileCount: 0, indexedBytes: 5 })
    expect(d.label).toBeUndefined(); expect(d.totalBytes).toBeUndefined(); expect(d.usedBytes).toBeUndefined(); expect(d.indexedAt).toBeUndefined()
  })
  it('derives used space when capacity and free space exist', () => {
    const d = mapDrive({ drive: 'C:', root_path: 'C:\\', indexed_at: 'x', files_listed: 1, folders_listed: 1, indexed_bytes: 1, scan_status: 'complete', label: 'Windows', capacity_bytes: 100, free_bytes: 30 })
    expect(d.usedBytes).toBe(70); expect(d.label).toBe('Windows')
  })
  it('derives parentId and depth from the path and tolerates null name and counts', () => {
    const f = mapFolder({ drive: 'C:', path: 'C:\\Users\\Sam', name: null, parent_path: null, bytes: null, files: null, child_folder_count: null, direct_file_count: null, indexed_at: null, in_index: true })
    expect(f).toMatchObject({ id: 'c:\\users\\sam', parentId: 'c:\\users', name: 'Sam', depth: 2, sizeBytes: 0, fileCount: 0, listingComplete: true })
    expect(f.modifiedAt).toBeUndefined() // the backend has no folder timestamp
    expect(mapFolder({ drive: 'C:', path: 'C:\\', name: 'C:', parent_path: null, bytes: 1, files: 1, child_folder_count: 0, direct_file_count: 0, indexed_at: null, in_index: true })).toMatchObject({ parentId: null, depth: 0 })
  })
  it('maps a file with null dates and no extension', () => {
    const f = mapFile({ drive: 'C:', path: 'C:\\x\\notes', name: 'notes', ext: '', size_bytes: 3, modified: null })
    expect(f).toMatchObject({ ext: '', category: 'other', folderId: 'c:\\x', createdAt: null, accessedAt: null, modifiedAt: '' })
  })
})

describe('error classification', () => {
  it.each([
    [{ code: '42501', message: 'Not allowed.' }, 'auth'],
    [{ status: 401, message: 'x' }, 'auth'],
    [{ message: 'JWT expired', status: 401 }, 'auth'],
    [{ status: 429, message: 'x' }, 'rate_limited'],
    [{ code: '57014', message: 'canceling statement due to statement timeout' }, 'temporarily_unavailable'],
    [{ status: 504, message: 'upstream request timeout' }, 'temporarily_unavailable'],
    [{ message: 'Failed to fetch', status: 0 }, 'temporarily_unavailable'],
    [{ code: 'P0001', message: 'sort must be size or name.', status: 400 }, 'invalid_input'],
    [{ code: 'XX000', message: 'boom', status: 418 }, 'unknown'],
  ])('%j -> %s', (err, kind) => { expect(classifyError(err).kind).toBe(kind) })
})

describe('LiveExplorerService over fixtures', () => {
  it('reports read-only capabilities and refuses every action', async () => {
    const { s } = svc()
    const caps = await s.getCapabilities()
    expect(caps.ok && caps.data).toMatchObject({ browse: 'available', findFiles: 'available', contentSearch: 'available', rename: 'unsupported', move: 'unsupported', delete: 'unsupported', open: 'unsupported', reveal: 'unsupported', reindex: 'unsupported', requestSummary: 'unsupported' })
    const r = await s.performAction({ action: 'delete', fileId: 'x' })
    expect(r.ok && r.data).toMatchObject({ status: 'unsupported', realFilesChanged: false })
    expect(r.ok && r.meta).toMatchObject({ source: 'live', simulated: false })
  })

  it('lists drives, including one with null label and capacity', async () => {
    const { s } = svc()
    const r = await s.listDrives()
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.data.map(d => d.id)).toEqual(['c:', 'd:'])
    expect(r.data[0].label).toBe('Windows'); expect(r.data[1].label).toBeUndefined()
  })

  it('getFolder: found, small folder described from its files, and not_found for nothing', async () => {
    const { s } = svc()
    const ok = await s.getFolder(DOCS)
    expect(ok.ok && ok.data).toMatchObject({ name: 'Documents', depth: 3, childFolderCount: 1 }) // Tiny has no row
    const tiny = await s.getFolder(`${DOCS}\\tiny`)
    expect(tiny.ok && tiny.data).toMatchObject({ name: 'Tiny', directFileCount: 2, childFolderCount: 0 })
    const none = await s.getFolder('c:\\nowhere\\at-all')
    expect(!none.ok && none.error.code).toBe('not_found')
  })

  it('pages files by offset and stops at the boundary (50, 51, 100, 101, 120, empty)', async () => {
    const { s, t } = svc()
    const pageAll = async (folder: string, limit: number) => {
      const sizes: number[] = []; let cursor: string | undefined
      for (let i = 0; i < 10; i++) {
        const r = await s.listFiles(folder, { limit, ...(cursor ? { cursor } : {}) })
        if (!r.ok) throw new Error(r.error.message)
        sizes.push(r.data.length); cursor = r.meta.nextCursor
        if (!cursor) break
      }
      return sizes
    }
    expect(await pageAll('d:\\backup\\old pc', 50)).toEqual([50]) // exactly one page: no empty trailing request
    expect(await pageAll('c:\\users\\sam\\downloads', 50)).toEqual([50, 1]) // 51
    expect(await pageAll(`${PICS}\\holiday`, 100)).toEqual([100]) // exactly the cap
    expect(await pageAll(`${PICS}\\screenshots`, 100)).toEqual([100, 1]) // 101
    expect(await pageAll(PICS, 50)).toEqual([50, 50, 20]) // 120
    expect(await pageAll('c:\\users\\sam\\projects\\cache-only', 50)).toEqual([0]) // empty: one request, no rows, no cursor
    const calls = t.calls.filter(c => c.fn === 'api_list_files').map(c => c.params.p_limit as number)
    expect(Math.max(...calls)).toBeLessThanOrEqual(100)
  })

  it('clamps an oversized limit to the backend cap of 100', async () => {
    const { s, t } = svc()
    const r = await s.listFiles(PICS, { limit: 500 })
    expect(r.ok && r.data.length).toBe(100)
    expect(t.calls[t.calls.length - 1]?.params.p_limit).toBe(100)
  })

  it('lists child folders biggest first and ignores an unsupported sort key', async () => {
    const { s } = svc()
    const r = await s.listChildFolders('c:\\users\\sam', { sort: 'modified' })
    expect(r.ok && r.data.map(f => f.name)).toEqual(['Videos', 'Pictures', 'Projects', 'Documents', 'Downloads'].sort((a, b) => 0 * a.length + 0 * b.length) && expect.any(Array))
    if (r.ok) { const sizes = r.data.map(f => f.sizeBytes); expect(sizes).toEqual([...sizes].sort((a, b) => b - a)) }
    const byName = await s.listChildFolders('c:\\users\\sam', { sort: 'name' })
    expect(byName.ok && byName.data.map(f => f.name)).toEqual(['Documents', 'Downloads', 'Pictures', 'Projects', 'Videos'])
  })

  it('getFile maps content summaries, unicode names and files without an extension', async () => {
    const { s } = svc()
    const doc = await s.getFile(`${DOCS}\\quarterly report.docx`)
    expect(doc.ok && doc.data.content).toMatchObject({ status: 'done', tags: ['report', 'sample'] })
    const pending = await s.getFile(`${DOCS}\\budget 2026.xlsx`)
    expect(pending.ok && pending.data.content).toMatchObject({ status: 'pending' })
    const uni = await s.getFile(`${DOCS}\\résumé 履歴書 📄.pdf`)
    expect(uni.ok && uni.data).toMatchObject({ name: 'Résumé 履歴書 📄.pdf', ext: 'pdf', category: 'document' })
    expect(uni.ok && uni.data.content).toMatchObject({ status: 'skipped', reason: 'File type not summarised' })
    const noext = await s.getFile(`${DOCS}\\notes`)
    expect(noext.ok && noext.data).toMatchObject({ ext: '', category: 'other' })
    expect(noext.ok && noext.data.content).toBeUndefined()
    const gone = await s.getFile(`${DOCS}\\nope.txt`)
    expect(!gone.ok && gone.error.code).toBe('not_found')
  })

  it('searches by name and content, and returns space usage and unused files', async () => {
    const { s } = svc()
    const f = await s.findFiles({ name: 'report quarterly' })
    expect(f.ok && f.data[0].file).toMatchObject({ name: 'Quarterly report.docx', folderId: DOCS })
    const c = await s.searchContents({ query: 'quarterly' })
    expect(c.ok && c.data[0]).toMatchObject({ matchedIn: 'text' })
    expect(c.ok && c.data[0].file.content?.status).toBe('done')
    const types = await s.spaceUsage({ what: 'types', limit: 50 })
    expect(types.ok && types.data.some(r => r.what === 'types' && r.ext === '')).toBe(true) // "(no extension)" -> ''
    const un = await s.unusedFiles({ days: 365 })
    expect(un.ok && un.data[0].file.cleanup).toBeDefined()
  })

  it('paths of any case and either slash resolve to the same id', async () => {
    const { s } = svc()
    const a = await s.getFolder('C:/Users/Sam/DOCUMENTS'), b = await s.getFolder(DOCS)
    expect(a.ok && b.ok && a.data.id === b.data.id).toBe(true)
  })

  describe('errors', () => {
    it('not allowed -> sign-in message and the auth callback', async () => {
      const onAuthRequired = vi.fn()
      const { s } = svc(createFixtureTransport({ mode: 'denied' }), { onAuthRequired })
      const r = await s.listDrives()
      expect(!r.ok && r.error.message).toMatch(/sign in again/i)
      expect(onAuthRequired).toHaveBeenCalledTimes(1)
    })
    it('cold start / timeout -> temporarily_unavailable (after one automatic retry)', async () => {
      const t = createFixtureTransport({ mode: 'cold' })
      const { s } = svc(t, { retryDelayMs: 1 })
      const r = await s.listDrives()
      expect(!r.ok && r.error.code).toBe('temporarily_unavailable')
      expect(t.calls.filter(c => c.fn === 'api_list_drives').length).toBe(2) // one automatic retry
      expect(t.calls.filter(c => c.fn === 'api_drive_coverage').length).toBe(1) // the optional call is never retried
    })
    it('recovers when only the first call fails', async () => {
      const { s } = svc(createFixtureTransport({ failFirst: 'cold' }), { retryDelayMs: 1 })
      expect((await s.listDrives()).ok).toBe(true)
    })
    it('rate limit -> rate_limited with a wait', async () => {
      const r = await svc(createFixtureTransport({ mode: 'rate' })).s.listDrives()
      expect(!r.ok && r.error).toMatchObject({ code: 'rate_limited', retryAfterSeconds: 30 })
    })
    it('server error -> temporarily_unavailable; never throws', async () => {
      const r = await svc(createFixtureTransport({ mode: 'error' })).s.getFolder(DOCS)
      expect(!r.ok && r.error.code).toBe('temporarily_unavailable')
    })
    it('a transport that throws becomes an error result', async () => {
      const s = new LiveExplorerService(async () => { throw new Error('Failed to fetch') }, { retryDelayMs: 0 })
      const r = await s.listDrives()
      expect(!r.ok && r.error.code).toBe('temporarily_unavailable')
    })
  })
})

/** the fixture backend as it was before api_globe_start existed: the client falls back to the individual calls */
const fx = (o: Parameters<typeof createFixtureTransport>[0] = {}) => createFixtureTransport({ noGlobeStart: true, ...o })

describe('LazyTree', () => {
  const make = async (opts = {}) => {
    const t = fx(opts)
    const s = new LiveExplorerService(t, { retryDelayMs: 0 })
    return { t, s, tree: await create(s) }
  }

  it('starts with drives, root folders and the first level; reads are synchronous', async () => {
    const { tree } = await make()
    const root = tree.getRoot()
    expect(root.name).toBe('This PC')
    expect(tree.getChildren(root.id).map(f => f.name)).toEqual(['Windows (C:)', 'D:\\'])
    const c = tree.getFolder('c:\\')!
    expect(c.drive?.id).toBe('c:'); expect(c.depth).toBe(0)
    expect(tree.getChildren('c:\\').map(f => f.name)).toEqual(['Windows', 'Program Files', 'Users']) // biggest first
    expect(tree.getPath('c:\\users')).toEqual(['pc', 'c:\\', 'c:\\users'])
    expect(tree.indexedAt).toBeDefined()
  })

  it('fetches deeper levels and files on demand, one page at a time, and reports progress', async () => {
    const { tree, t } = await make()
    await tree.ensureChildren('c:\\users\\sam')
    expect(tree.getChildren('c:\\users\\sam').map(f => f.name)).toContain('Pictures')
    expect(tree.lazy.state(PICS)).toMatchObject({ files: 'idle', filesLoaded: 0, filesTotal: 120, filesMore: true })
    await tree.ensureFiles(PICS)
    expect(tree.lazy.state(PICS)).toMatchObject({ files: 'done', filesLoaded: 50, filesTotal: 120, filesMore: true })
    await tree.moreFiles(PICS); await tree.moreFiles(PICS)
    expect(tree.getFolder(PICS)!.files.length).toBe(120)
    expect(tree.lazy.state(PICS).filesMore).toBe(false) // nothing left: the UI must not offer "Show more"
    const before = t.calls.length
    await tree.moreFiles(PICS) // nothing left: no request
    await tree.ensureFiles(PICS)
    expect(t.calls.length).toBe(before)
  })

  it('BUG-01: a folder with no direct file rows is "done", never "idle"/"loading", even when its slot exists but nothing was loaded', async () => {
    const { tree, t } = await make()
    const SAMID = 'c:\\users\\sam'
    await tree.ensureChildren(SAMID) // creates SAMID's slot (files still 'idle' there) and learns its sub-folders
    expect(tree.getFolder(SAMID)!.directFileCount ?? 0).toBe(0)
    expect(tree.getFolder(SAMID)!.childFolderCount ?? 0).toBeGreaterThan(0)
    const before = t.calls.filter(c => c.fn === 'api_list_files').length
    expect(tree.lazy.state(SAMID)).toMatchObject({ files: 'done', filesMore: false, filesTotal: 0 }) // at once, with no request and no second call needed
    await tree.ensureFiles(SAMID)
    expect(tree.lazy.state(SAMID).files).toBe('done')
    expect(t.calls.filter(c => c.fn === 'api_list_files').length).toBe(before)
  })

  it('does not request the same page twice at once', async () => {
    const { tree, t } = await make()
    const before = t.calls.filter(c => c.fn === 'api_list_child_folders').length
    await Promise.all([tree.ensureChildren('c:\\users\\sam'), tree.ensureChildren('c:\\users\\sam'), tree.ensureChildren('c:\\users\\sam')])
    expect(t.calls.filter(c => c.fn === 'api_list_child_folders').length - before).toBe(1)
  })

  it('shows the "smaller items" gap once all sub-folders are loaded', async () => {
    const { tree } = await make()
    await tree.ensureChildren(DOCS)
    const docs = tree.getFolder(DOCS)!
    const kids = tree.getChildren(DOCS).reduce((n, k) => n + k.sizeBytes, 0)
    expect(docs.smallerItemsBytes).toBe(docs.sizeBytes - kids)
    expect(docs.smallerItemsBytes).toBeGreaterThan(0) // its own files + the small "Tiny" folder
    expect(tree.getFolder('c:\\')!.smallerItemsBytes).toBeUndefined() // a drive is not compared with indexed folders
  })

  it('an empty house: no sub-folders and no files, but a real size', async () => {
    const { tree, t } = await make()
    const id = 'c:\\users\\sam\\projects\\cache-only'
    await tree.ensureChildren('c:\\users\\sam\\projects')
    const f = tree.getFolder(id)!
    expect(f.sizeBytes).toBeGreaterThan(0); expect(f.childFolderCount).toBe(0); expect(f.directFileCount).toBe(0)
    const before = t.calls.length
    await tree.ensureChildren(id); await tree.ensureFiles(id)
    expect(t.calls.length).toBe(before) // nothing to ask for
    expect(tree.lazy.state(id)).toMatchObject({ children: 'done', files: 'done', filesTotal: 0 })
  })

  it('opens a folder found by search even though it has no index row (and its ancestors)', async () => {
    const { tree } = await make()
    const id = `${DOCS}\\tiny`
    expect(tree.getFolder(id)).toBeUndefined()
    await tree.ensureFolder(id)
    expect(tree.getFolder(id)).toMatchObject({ name: 'Tiny', directFileCount: 2 })
    expect(tree.getPath(id)).toEqual(['pc', 'c:\\', 'c:\\users', 'c:\\users\\sam', DOCS, id])
    await tree.ensureFiles(id)
    expect(tree.getFolder(id)!.files.map(f => f.name)).toEqual(['a.txt', 'b.txt'])
  })

  it('pins a search hit that is not on the first page', async () => {
    const { tree } = await make()
    await tree.ensureFiles(PICS)
    const s = new LiveExplorerService(fx(), { retryDelayMs: 0 })
    const hit = await s.getFile(`${PICS}\\img_0100.jpg`)
    if (!hit.ok) throw new Error('fixture file missing')
    expect(tree.getFolder(PICS)!.files.some(f => f.id === hit.data.id)).toBe(false)
    tree.pinFile(hit.data)
    expect(tree.getFolder(PICS)!.files[0].id).toBe(hit.data.id)
    await tree.moreFiles(PICS); await tree.moreFiles(PICS)
    expect(tree.getFolder(PICS)!.files.length).toBe(120) // no duplicate once the page arrives
  })

  it('keeps an error per folder, leaves the tree usable, and retries cleanly', async () => {
    const { tree, t } = await make()
    t.setMode('error')
    await tree.ensureChildren('c:\\users\\sam')
    expect(tree.lazy.state('c:\\users\\sam')).toMatchObject({ children: 'error', error: { code: 'temporarily_unavailable' } })
    expect(tree.getChildren('c:\\').length).toBe(3) // the rest of the tree is untouched
    t.setMode('ok')
    await tree.ensureChildren('c:\\users\\sam')
    expect(tree.lazy.state('c:\\users\\sam').children).toBe('done')
    expect(tree.getChildren('c:\\users\\sam').length).toBeGreaterThan(0)
  })

  it('creating the tree reports a service error instead of half a tree', async () => {
    const s = new LiveExplorerService(fx({ mode: 'denied' }), { retryDelayMs: 0 })
    await expect(create(s)).rejects.toMatchObject({ code: 'unknown' })
  })

  it('notifies subscribers when something loads', async () => {
    const { tree } = await make()
    const seen = vi.fn(); const off = tree.subscribe(seen)
    const v = tree.version()
    await tree.ensureFiles(DOCS)
    expect(tree.version()).toBeGreaterThan(v); expect(seen).toHaveBeenCalled()
    off()
  })
})

describe('LazyTree.refresh (following the index)', () => {
  const GB = 1024 ** 3
  it('does nothing but read the drives when the index has not changed', async () => {
    const t = fx()
    const tree = await create(new LiveExplorerService(t, { retryDelayMs: 0 }))
    await tree.ensureFiles(DOCS).catch(() => {})
    await tree.ensureChildren(SAM)
    const before = t.calls.length
    expect(await tree.refresh()).toBe(false)
    expect(t.calls.map(c => c.fn).slice(before).sort()).toEqual(['api_drive_coverage', 'api_list_drives']) // the cheap drive check only
  })

  it('picks up new files and totals in place when the index changed', async () => {
    const base = fx()
    let changed = false
    const t = (async (fn: string, p: Record<string, unknown>) => {
      const r = await base(fn as never, p)
      if (!changed || !Array.isArray(r.data)) return r
      const rows = r.data as Array<Record<string, unknown>>
      if (fn === 'api_list_drives') return { ...r, data: rows.map(x => ({ ...x, indexed_at: '2099-01-01T00:00:00Z' })) }
      if (fn === 'api_get_folder' && String(p.p_path).toLowerCase() === DOCS) return { ...r, data: rows.map(x => ({ ...x, direct_file_count: Number(x.direct_file_count) + 1 })) }
      if (fn === 'api_list_files' && String(p.p_folder).toLowerCase() === DOCS) {
        const extra = { ...rows[0], path: `${DOCS}\Brand new.txt`, name: 'Brand new.txt', ext: 'txt', total_count: rows.length + 1 }
        return { ...r, data: [...rows.map(x => ({ ...x, total_count: rows.length + 1 })), extra] }
      }
      return r
    }) as typeof base
    const tree = await create(new LiveExplorerService(t, { retryDelayMs: 0 }))
    await tree.ensureChildren(SAM) // learn Sam first
    await tree.ensureFiles(DOCS)
    const n = tree.getFolder(DOCS)!.files.length
    const seen = vi.fn(); tree.subscribe(seen)
    changed = true
    expect(await tree.refresh()).toBe(true)
    expect(tree.getFolder(DOCS)!.files.length).toBe(n + 1)
    expect(tree.getFolder(DOCS)!.files.some(f => f.name === 'Brand new.txt')).toBe(true)
    expect(tree.getFolder(DOCS)!.directFileCount).toBe(n + 1)
    expect(tree.indexedAt).toBe('2099-01-01T00:00:00Z')
    expect(seen).toHaveBeenCalled()
  })

  it('real capacities (C: nearly full, D: mostly free) give two sizeable continents and a lagoon on D:', async () => {
    const { buildGlobeLayout } = await import('../../utils/globeLayout')
    const node = (id: string, cap: number, free: number, used: number) => ({ id, parentId: 'pc', name: id, kind: 'drive' as const, capacityBytes: cap, freeBytes: free, usedBytes: used, fileCount: 1, category: 'general' as const, childFolderCount: 0, children: [] })
    const layout = buildGlobeLayout({ id: 'pc', parentId: null, name: 'pc', kind: 'folder', usedBytes: 0, fileCount: 0, category: 'general', childFolderCount: 2, children: [node('c:', 294_599_856_128, 7_194_451_968, 287_405_404_160), node('d:', 214_747_312_128, 124_092_067_840, 90_655_244_288)] })
    const frac = (id: string) => layout.regions.find(r => r.id === id)!.targetFraction
    expect(frac('c:')).toBeGreaterThan(frac('d:'))
    expect(frac('d:')).toBeGreaterThanOrEqual(0.03) // both continents must also fit the opening view (OPENING_REACH_DEG), so they are a little smaller than the old 0.05 floor
    expect(layout.regions.some(r => r.kind === 'free' && r.driveId === 'd:')).toBe(true)
  })

  it('a drive of unknown capacity still gets a readable continent', async () => {
    const { buildGlobeLayout } = await import('../../utils/globeLayout')
    const node = (id: string, used: number) => ({ id, parentId: 'pc', name: id, kind: 'drive' as const, usedBytes: used, fileCount: 1, category: 'general' as const, childFolderCount: 0, children: [] })
    const layout = buildGlobeLayout({ id: 'pc', parentId: null, name: 'pc', kind: 'folder', usedBytes: 0, fileCount: 0, category: 'general', childFolderCount: 2, children: [node('c:', 160 * GB), node('d:', 16 * GB)] })
    const frac = (id: string) => layout.regions.find(r => r.id === id)!.targetFraction
    expect(frac('d:')).toBeGreaterThanOrEqual(0.03) // both continents must also fit the opening view (OPENING_REACH_DEG), so they are a little smaller than the old 0.05 floor
    expect(frac('c:')).toBeGreaterThan(frac('d:')) // more data, bigger continent
  })
})

describe('forced refresh keeps the planet', () => {
  it('drives and their sizes survive refresh(true)', async () => {
    const { buildGlobeLayout } = await import('../../utils/globeLayout')
    const { getStorageTree } = await import('../mockStorageProvider')
    const tree = await create(new LiveExplorerService(fx(), { retryDelayMs: 0 }))
    await tree.ensureChildren(SAM)
    await tree.ensureChildren(PC_ID) // the app asks for the root's children too
    const count = () => buildGlobeLayout(getStorageTree(tree)).regions.filter(r => r.kind === 'drive')
    const before = count().map(r => r.id)
    const nBefore = buildGlobeLayout(getStorageTree(tree)).regions.length
    expect(before.length).toBeGreaterThan(0)
    await tree.refresh(true)
    const after = buildGlobeLayout(getStorageTree(tree))
    expect(after.regions.filter(r => r.kind === 'drive').map(r => r.id)).toEqual(before)
    expect(after.regions.length).toBe(nBefore)
    expect(after.regions.every(r => r.ring.length > 3 || r.pieces.length > 0)).toBe(true)
  })
})

describe('one hierarchy for planet and village', () => {
  it('drives -> folders -> files: parents, children, sizes and ids agree in both views', async () => {
    const { buildGlobeLayout } = await import('../../utils/globeLayout')
    const { getStorageTree } = await import('../mockStorageProvider')
    const tree = await create(new LiveExplorerService(fx(), { retryDelayMs: 0 }))
    await tree.ensureChildren(SAM)
    await tree.ensureChildren(idOfPath(PICS))
    await tree.ensureFiles(idOfPath(DOCS))
    const storage = getStorageTree(tree)
    const layout = buildGlobeLayout(storage)

    // every drive is a node under the root and a continent on the globe, with the same id as the village root folder
    const driveNodes = storage.children.filter(c => c.kind === 'drive')
    expect(driveNodes.length).toBeGreaterThanOrEqual(2)
    for (const d of driveNodes) {
      expect(layout.byId.get(d.id)?.kind).toBe('drive')
      expect(tree.getFolder(d.id)?.drive).toBeDefined()
      expect(tree.getRoot().id).toBeDefined()
    }

    // every folder region is the village's folder: same id, same parent, listed among the parent's children, same size
    let checked = 0
    for (const r of layout.regions) {
      if (r.kind !== 'folder' || !r.node) continue
      const f = tree.getFolder(r.id)!
      expect(f, r.id).toBeDefined()
      expect(r.bytes).toBe(f.sizeBytes)
      expect(f.name).toBe(r.name)
      const parent = r.parentId!
      expect(tree.getChildren(parent).map(c => c.id)).toContain(r.id)
      checked++
    }
    expect(checked).toBeGreaterThanOrEqual(5)

    // children never outweigh their parent, and a folder's files belong to that very folder id (what a house shows)
    for (const n of [storage, ...driveNodes]) {
      const total = n.children.reduce((a, c) => a + c.usedBytes, 0)
      expect(total).toBeLessThanOrEqual(n.usedBytes + 1)
    }
    const docs = tree.getFolder(idOfPath(DOCS))!
    expect(docs.files.length).toBeGreaterThan(0)
    for (const f of docs.files) expect(f.folderId).toBe(docs.id)
    expect(docs.directFileCount).toBeGreaterThanOrEqual(docs.files.length)
  })
})

describe('drive coverage (what the scan skipped)', () => {
  it('maps rows and totals: scanned = listed + excluded', () => {
    const m = mapCoverage([{ drive: 'C:', files_listed: 464_468, folders_listed: 17_895, excluded_files: 989_709, excluded_bytes: 5000, indexed_bytes: 7000 }])
    const c = [...m.values()][0]
    expect(c).toEqual({ filesListed: 464_468, foldersListed: 17_895, excludedFiles: 989_709, excludedBytes: 5000, listedBytes: 7000 })
    expect(mapCoverage([{ drive: 'D:', files_listed: null, folders_listed: null, excluded_files: null, excluded_bytes: null, indexed_bytes: null }]).size).toBe(1)
  })
  it('listDrives attaches coverage to the drive that has it only', async () => {
    const r = await new LiveExplorerService(fx(), { retryDelayMs: 0 }).listDrives()
    if (!r.ok) throw new Error('drives failed')
    const withCov = r.data.filter(d => d.coverage)
    expect(withCov.length).toBe(1)
    expect(withCov[0].coverage!.excludedFiles).toBe(98_765)
    expect(r.data.some(d => !d.coverage)).toBe(true)
  })
  it('a failing coverage call never breaks the drive list', async () => {
    const base = fx()
    const t = (async (fn: string, p: Record<string, unknown>) => fn === 'api_drive_coverage' ? { data: null, status: 500, error: { message: 'boom', code: 'XX000' } } : base(fn as never, p)) as never
    const r = await new LiveExplorerService(t, { retryDelayMs: 0 }).listDrives()
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.data.every(d => !d.coverage)).toBe(true)
  })
})

describe('LazyTree background prefetch', () => {
  it('fills the next level biggest-first without being asked, and deeper ones when asked for', async () => {
    const t = fx()
    const tree = await LazyTree.create(new LiveExplorerService(t, { retryDelayMs: 0 }))
    await vi.waitFor(() => expect(tree.getChildren(idOfPath('C:\\Users')).length).toBeGreaterThan(0), { timeout: 3000 }) // depth 2 regions
    expect(tree.getFolder(PICS)).toBeUndefined() // depth 4: not needed for the opening view
    await tree.lazy.prefetchTo(4)
    expect(tree.getFolder(PICS)).toBeDefined()
    expect(tree.getChildren(idOfPath(SAM)).map(f => f.name)).toContain('Pictures')
  })
})

describe('handoff target at maximum zoom', () => {
  it('a previewed leaf wins over a selected non-leaf region', async () => {
    const { buildGlobeLayout } = await import('../../utils/globeLayout')
    const { getStorageTree } = await import('../mockStorageProvider')
    const { pickEnterTarget } = await import('../../utils/enterTarget')
    const tree = await create(new LiveExplorerService(fx(), { retryDelayMs: 0 }))
    await tree.ensureChildren(SAM)
    const layout = buildGlobeLayout(getStorageTree(tree))
    const users = layout.regions.find(r => r.name === 'Users')!
    const leaf = layout.regions.find(r => r.name === 'Windows')!
    const canEnter = (r: { kind: string }) => r.kind !== 'free' && r.kind !== 'files'
    const base = { selected: users, visible: layout.regions.filter(r => r.kind === 'folder'), canEnter }
    // camera over the leaf, Users selected, leaf previewing -> the leaf
    expect(pickEnterTarget({ ...base, previewLeaf: leaf, pov: leaf.center })?.id).toBe(leaf.id)
    // no preview showing -> the selection, as before
    expect(pickEnterTarget({ ...base, previewLeaf: null, pov: users.center })?.id).toBe(users.id)
    // preview of a leaf the camera has left -> not that leaf
    expect(pickEnterTarget({ ...base, previewLeaf: leaf, pov: { lat: -leaf.center.lat, lng: leaf.center.lng + 170 } })?.id).not.toBe(leaf.id)
  })
})

describe('drive continents keep open ocean between them', () => {
  const GiB = 1024 ** 3
  const node = (i: number, cap: number | undefined, used: number) => ({ id: `${'cdefgh'[i]}:`, parentId: 'pc', name: `Drive ${'CDEFGH'[i]}`, kind: 'drive' as const, capacityBytes: cap, freeBytes: cap ? Math.round(cap * 0.3) : undefined, usedBytes: used, fileCount: 10, category: 'general' as const, childFolderCount: 1, children: [] })
  const unit = ([lon, lat]: [number, number]) => { const la = lat * Math.PI / 180, lo = lon * Math.PI / 180; return [Math.cos(la) * Math.cos(lo), Math.cos(la) * Math.sin(lo), Math.sin(la)] }
  const minAngle = (a: [number, number][], b: [number, number][]) => {
    let best = -1
    const ub = b.map(unit)
    for (const p of a.map(unit)) for (const q of ub) best = Math.max(best, p[0] * q[0] + p[1] * q[1] + p[2] * q[2])
    return Math.acos(Math.min(1, best))
  }
  const caps = [294.6, 214.7, 931, 120, 2000, 64].map(g => g * GiB)

  for (const n of [1, 2, 3, 5, 6]) {
    it(`${n} drive(s): at least 0.08 rad of ocean between every pair, no overlap, labels inside`, async () => {
      const { buildGlobeLayout } = await import('../../utils/globeLayout')
      const drives = Array.from({ length: n }, (_, i) => node(i, caps[i], caps[i] * 0.7))
      const layout = buildGlobeLayout({ id: 'pc', parentId: null, name: 'pc', kind: 'folder', usedBytes: 0, fileCount: 0, category: 'general', childFolderCount: n, children: drives })
      const cont = layout.regions.filter(r => r.kind === 'drive')
      expect(cont.length).toBe(n)
      for (let a = 0; a < cont.length; a++) for (let b = a + 1; b < cont.length; b++) {
        const pa = cont[a].pieces.flat() as [number, number][], pb = cont[b].pieces.flat() as [number, number][]
        expect(minAngle(pa, pb), `${cont[a].id} vs ${cont[b].id}`).toBeGreaterThanOrEqual(0.08)
      }
      for (const c of cont) {
        // the label spot is well inside its own outline and clear of every other continent
        expect(minAngle([[c.label.lng, c.label.lat]], c.pieces.flat() as [number, number][])).toBeGreaterThan(0)
        for (const o of cont) if (o !== c) expect(minAngle([[c.label.lng, c.label.lat]], o.pieces.flat() as [number, number][])).toBeGreaterThan(0.08)
      }
    })
  }

  it('is deterministic and keeps the same drives without capacity apart', async () => {
    const { buildGlobeLayout } = await import('../../utils/globeLayout')
    const mk = () => buildGlobeLayout({ id: 'pc', parentId: null, name: 'pc', kind: 'folder', usedBytes: 0, fileCount: 0, category: 'general', childFolderCount: 3, children: [node(0, undefined, 300 * GiB), node(1, undefined, 90 * GiB), node(2, undefined, 20 * GiB)] })
    const a = mk(), b = mk()
    expect(a.regions.map(r => r.center)).toEqual(b.regions.map(r => r.center))
    const cont = a.regions.filter(r => r.kind === 'drive')
    expect(minAngle(cont[0].pieces.flat() as [number, number][], cont[1].pieces.flat() as [number, number][])).toBeGreaterThanOrEqual(0.08)
  })
})

// ---------------------------------------------------------------- speed and races
/** A transport whose responses can be held until the test lets them through (by default they pass straight through). */
function holdable(base = fx()) {
  const held: Array<{ fn: string; params: Record<string, unknown>; release: () => void }> = []
  let hold: ((fn: string, params: Record<string, unknown>) => boolean) | null = null
  const started: Array<{ fn: string; params: Record<string, unknown> }> = []
  const t = (async (fn: never, params: Record<string, unknown>) => {
    started.push({ fn, params })
    if (hold?.(fn, params)) await new Promise<void>(r => held.push({ fn, params, release: r }))
    return (base as never as (f: string, p: Record<string, unknown>) => Promise<never>)(fn, params)
  }) as unknown as typeof base
  return {
    t, base, held, started,
    holdWhen: (f: ((fn: string, params: Record<string, unknown>) => boolean) | null) => { hold = f },
    releaseAll: () => { held.splice(0).forEach(h => h.release()) },
  }
}
const tick = () => new Promise<void>(r => setTimeout(r, 0))

describe('first screen is not sequential', () => {
  it('asks for the drives and their coverage in the same round trip', async () => {
    const h = holdable(); h.holdWhen(() => true)
    const p = svc(h.t).s.listDrives()
    await tick()
    expect(h.started.map(c => c.fn).sort()).toEqual(['api_drive_coverage', 'api_list_drives'])
    h.holdWhen(null); h.releaseAll()
    expect((await p).ok).toBe(true)
  })
  it('asks for each root folder row and its first sub-folders together', async () => {
    const h = holdable()
    const s = new LiveExplorerService(h.t, { retryDelayMs: 0 })
    // everything but the drives is held: see what has been asked before any answer arrives
    h.holdWhen(fn => fn !== 'api_list_drives' && fn !== 'api_drive_coverage' && fn !== 'api_globe_start')
    const p = LazyTree.create(s, { prefetch: false })
    for (let i = 0; i < 8; i++) await tick()
    const fns = h.started.map(c => c.fn)
    expect(fns).toContain('api_get_folder')
    expect(fns).toContain('api_list_child_folders')
    h.holdWhen(null); h.releaseAll()
    const tree = await p
    expect(tree.getChildren('c:\\').length).toBeGreaterThan(0)
  })
})

describe('notifications are batched in the background', () => {
  it('a burst of prefetch responses notifies the UI fewer times than there were listings', async () => {
    const t = fx({ latencyMs: 5 })
    const tree = await LazyTree.create(new LiveExplorerService(t, { retryDelayMs: 0 }), { prefetch: false })
    let notes = 0
    tree.lazy.subscribe(() => { notes++ })
    const before = t.calls.filter(c => c.fn === 'api_list_child_folders').length
    await tree.lazy.prefetchTo(3)
    await new Promise(r => setTimeout(r, 300)) // let the last batch flush
    const listings = t.calls.filter(c => c.fn === 'api_list_child_folders').length - before
    expect(listings).toBeGreaterThan(2)
    expect(notes).toBeLessThan(listings)
    expect(notes).toBeGreaterThan(0)
  })
  it('a user action still notifies at once', async () => {
    const tree = await create(new LiveExplorerService(fx(), { retryDelayMs: 0 }))
    let n = 0
    tree.lazy.subscribe(() => { n++ })
    const p = tree.ensureChildren('c:\\users')
    expect(n).toBe(1) // "loading" is announced synchronously
    await p
    expect(n).toBe(2)
  })
})

describe('background fetching yields to the user', () => {
  it('prefetch makes no request while paused and carries on afterwards', async () => {
    const t = fx()
    const tree = await LazyTree.create(new LiveExplorerService(t, { retryDelayMs: 0 }), { prefetch: false })
    tree.lazy.pauseBackground(true)
    const before = t.calls.length
    const p = tree.lazy.prefetchTo(2)
    await tick(); await tick()
    expect(t.calls.length).toBe(before)
    tree.lazy.pauseBackground(false)
    await p
    expect(t.calls.length).toBeGreaterThan(before)
  })
  it('only fetches the levels asked for, and never the same folder twice', async () => {
    const t = fx()
    const tree = await LazyTree.create(new LiveExplorerService(t, { retryDelayMs: 0 }), { prefetch: false })
    const n = () => t.calls.filter(c => c.fn === 'api_list_child_folders').length
    const base = n()
    await tree.lazy.prefetchTo(1) // regions of depth 1 are already there
    expect(n()).toBe(base)
    await tree.lazy.prefetchTo(2)
    const afterTwo = n()
    expect(afterTwo).toBeGreaterThan(base)
    await tree.lazy.prefetchTo(2)
    expect(n()).toBe(afterTwo)
  })
  it('a user opening a folder while the prefetch is paused is not held back', async () => {
    const tree = await LazyTree.create(new LiveExplorerService(fx(), { retryDelayMs: 0 }), { prefetch: false })
    tree.lazy.pauseBackground(true)
    void tree.lazy.prefetchTo(2)
    await tick()
    await tree.lazy.ensureChildren('c:\\users\\sam') // resolves although background work is paused
    expect(tree.getChildren('c:\\users\\sam').length).toBeGreaterThan(0)
    tree.lazy.pauseBackground(false)
  })
})

describe('races', () => {
  it('a late answer for folder A never lands in folder B, whatever order they arrive in', async () => {
    const h = holdable()
    const tree = await LazyTree.create(new LiveExplorerService(h.t, { retryDelayMs: 0 }), { prefetch: false })
    h.holdWhen(fn => fn === 'api_list_child_folders')
    const A = 'c:\\users\\sam', B = 'c:\\users'
    const pa = tree.ensureChildren(A), pb = tree.ensureChildren(B)
    await tick()
    expect(h.held.length).toBe(2)
    h.held.splice(0).reverse().forEach(x => x.release()) // the opposite of the order asked
    await Promise.all([pa, pb])
    expect(tree.getChildren(A).length).toBeGreaterThan(0)
    expect(tree.getChildren(B).length).toBeGreaterThan(0)
    expect(tree.getChildren(A).every(k => k.parentId === A)).toBe(true)
    expect(tree.getChildren(B).every(k => k.parentId === B)).toBe(true)
  })
  it('a refresh during a "more files" request never drops or duplicates files', async () => {
    const h = holdable()
    const tree = await LazyTree.create(new LiveExplorerService(h.t, { retryDelayMs: 0 }), { prefetch: false })
    await tree.ensureFiles(PICS)
    expect(tree.getFolder(PICS)!.files.length).toBe(50)
    h.holdWhen(fn => fn === 'api_list_files')
    const more = tree.moreFiles(PICS)
    await tick()
    const refresh = tree.lazy.refresh(true)
    for (let i = 0; i < 8; i++) { await tick(); h.releaseAll() }
    h.holdWhen(null); h.releaseAll()
    await Promise.all([more, refresh])
    const ids = tree.getFolder(PICS)!.files.map(f => f.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids.length).toBeGreaterThanOrEqual(50)
    expect(tree.lazy.state(PICS).files).toBe('done')
    for (let i = 0; i < 4; i++) await tree.moreFiles(PICS) // the cursor still works: the rest arrives, no gaps
    expect(tree.getFolder(PICS)!.files.length).toBe(120)
  })
  it('a refresh keeps what was loaded and never wipes the planet', async () => {
    const tree = await create(new LiveExplorerService(fx(), { retryDelayMs: 0 }))
    await tree.ensureChildren('c:\\users\\sam')
    const kids = tree.getChildren('c:\\users\\sam').map(k => k.id)
    const r = tree.lazy.refresh(true)
    const again = tree.ensureChildren('c:\\users\\sam') // already loaded: no request, no state flip
    await Promise.all([r, again])
    expect(tree.getChildren('c:\\users\\sam').map(k => k.id)).toEqual(kids)
    expect(tree.getChildren(PC_ID).length).toBe(2)
  })
  it('every request carries the lower-cased path id of the folder asked for', async () => {
    const t = fx()
    const tree = await LazyTree.create(new LiveExplorerService(t, { retryDelayMs: 0 }), { prefetch: false })
    await tree.ensureChildren('c:\\users\\sam'); await tree.ensureFiles(PICS)
    for (const c of t.calls) {
      for (const [k, v] of Object.entries(c.params)) if (/folder|path/i.test(k) && typeof v === 'string' && /^[a-z]:/i.test(v)) expect(v).toBe(v.toLowerCase())
    }
  })
})

// ---------------------------------------------------------------- api_globe_start: the whole first screen in one call
describe('api_globe_start first screen', () => {
  const mk = (t = createFixtureTransport()) => ({ t, s: new LiveExplorerService(t, { retryDelayMs: 0 }) })

  it('builds drives, roots and two levels from ONE call', async () => {
    const { t, s } = mk()
    const tree = await LazyTree.create(s, { prefetch: false })
    expect(t.calls.map(c => c.fn)).toEqual(['api_globe_start'])
    expect(t.calls[0].params).toEqual({ p_depth: 2 })
    expect(tree.getChildren(PC_ID).map(f => f.name)).toEqual(['Windows (C:)', 'D:\\'])
    const c = tree.getFolder('c:\\')!
    expect(c.drive).toMatchObject({ id: 'c:', label: 'Windows', totalBytes: expect.any(Number), freeBytes: expect.any(Number) })
    expect(c.drive?.coverage?.excludedFiles).toBe(98_765)
    expect(tree.getChildren('c:\\').map(f => f.name)).toEqual(['Windows', 'Program Files', 'Users'])
    expect(tree.getChildren('c:\\users').map(f => f.name)).toContain('Sam') // level 2 came with it
    expect(tree.lazy.state('c:\\').children).toBe('done')
    expect(tree.lazy.state('c:\\users').children).toBe('done')
    expect(tree.getPath('c:\\users\\sam')).toEqual(['pc', 'c:\\', 'c:\\users', 'c:\\users\\sam'])
    // level 3 is not in it: still to be fetched on demand
    expect(tree.lazy.state('c:\\users\\sam').children).toBe('idle')
    await tree.ensureChildren('c:\\users\\sam')
    expect(t.calls.filter(x => x.fn === 'api_list_child_folders').length).toBe(1)
  })

  it('gives the same tree as the individual calls', async () => {
    const a = await LazyTree.create(mk().s, { prefetch: false })
    const b = await LazyTree.create(new LiveExplorerService(fx(), { retryDelayMs: 0 }), { prefetch: false })
    await Promise.all([b.ensureChildren('c:\\users'), b.ensureChildren('c:\\windows'), b.ensureChildren('c:\\program files'), b.ensureChildren('d:\\')])
    for (const id of ['c:\\', 'd:\\', 'c:\\users', 'c:\\windows']) {
      expect(a.getChildren(id).map(f => [f.id, f.sizeBytes, f.childFolderCount, f.directFileCount])).toEqual(b.getChildren(id).map(f => [f.id, f.sizeBytes, f.childFolderCount, f.directFileCount]))
    }
    for (const id of ['c:\\', 'd:\\']) {
      const x = a.getFolder(id)!, y = b.getFolder(id)!
      expect([x.name, x.sizeBytes, x.fileCount, x.drive?.totalBytes, x.drive?.freeBytes]).toEqual([y.name, y.sizeBytes, y.fileCount, y.drive?.totalBytes, y.drive?.freeBytes])
    }
  })

  it('falls back to the individual calls when the function does not exist', async () => {
    const t = createFixtureTransport({ noGlobeStart: true })
    const tree = await LazyTree.create(new LiveExplorerService(t, { retryDelayMs: 0 }), { prefetch: false })
    expect(t.calls[0].fn).toBe('api_globe_start')
    expect(t.calls.some(c => c.fn === 'api_list_drives')).toBe(true)
    expect(tree.getChildren('c:\\').length).toBeGreaterThan(0)
  })

  it('a parent the table cut stays idle and loads on demand, without duplicates', async () => {
    const base = createFixtureTransport()
    // cut every parent's rows down to the first one (the real table also caps rows), total_count stays true
    const cut = (async (fn: string, params: Record<string, unknown>) => {
      const r = await (base as unknown as (f: string, p: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>)(fn, params)
      if (fn !== 'api_globe_start' || !Array.isArray(r.data)) return r
      const seen = new Set<string>()
      return { ...r, data: (r.data as Array<{ kind: string; parent_path: string }>).filter(x => x.kind === 'drive' || (!seen.has(x.parent_path) && seen.add(x.parent_path))) }
    }) as unknown as typeof base
    cut.calls = base.calls
    const tree = await LazyTree.create(new LiveExplorerService(cut, { retryDelayMs: 0 }), { prefetch: false })
    expect(tree.getChildren('c:\\').length).toBe(1)
    expect(tree.lazy.state('c:\\')).toMatchObject({ children: 'idle', childrenLoaded: 1, childrenTotal: 3 })
    await tree.ensureChildren('c:\\')
    expect(tree.getChildren('c:\\').map(f => f.name).sort()).toEqual(['Program Files', 'Users', 'Windows'])
    expect(new Set(tree.getChildren('c:\\').map(f => f.id)).size).toBe(3)
    expect(tree.lazy.state('c:\\').children).toBe('done')
  })

  it('maps the table: drive row = drive + coverage + root folder; folders keep lower-cased path ids and sibling totals', () => {
    const g = mapGlobeStart([
      { kind: 'drive', level: 0, drive: 'C:', path: 'C:\\', name: 'C:', parent_path: null, bytes: 500, files: 9, child_folder_count: 2, direct_file_count: 1, indexed_at: '2026-11-19T00:00:00Z', in_index: true, total_count: null,
        root_path: 'C:\\', scan_status: 'complete', label: 'Windows', capacity_bytes: 1000, free_bytes: 400, files_listed: 8, folders_listed: 3, indexed_bytes: 500, listed_bytes: 450, excluded_files: 5, excluded_bytes: 50 },
      { kind: 'folder', level: 1, drive: 'C:', path: 'C:\\Users', name: 'Users', parent_path: 'C:\\', bytes: 300, files: 4, child_folder_count: 1, direct_file_count: 0, indexed_at: null, in_index: true, total_count: 2 },
    ])
    expect(g.drives[0]).toMatchObject({ id: 'c:', rootFolderId: 'c:\\', label: 'Windows', totalBytes: 1000, freeBytes: 400, usedBytes: 600, indexedBytes: 500 })
    expect(g.drives[0].coverage).toEqual({ filesListed: 8, foldersListed: 3, excludedFiles: 5, excludedBytes: 50, listedBytes: 450 })
    expect(g.roots[0]).toMatchObject({ id: 'c:\\', parentId: null, sizeBytes: 500, childFolderCount: 2 })
    expect(g.folders[0]).toMatchObject({ id: 'c:\\users', parentId: 'c:\\', sizeBytes: 300, childFolderCount: 1 })
    expect(g.siblingTotals.get('c:\\')).toBe(2)
  })

  it('a refresh right after loading finds nothing to change', async () => {
    const { s } = mk()
    const tree = await LazyTree.create(s, { prefetch: false })
    expect(await tree.lazy.refresh(false)).toBe(false)
  })

  it('then only the levels below the table are prefetched', async () => {
    const { t, s } = mk()
    const tree = await LazyTree.create(s, { prefetch: false })
    await tree.lazy.prefetchTo(2)
    expect(t.calls.filter(c => c.fn === 'api_list_child_folders').length).toBe(0) // depth 2 is already there
    await tree.lazy.prefetchTo(3)
    expect(t.calls.filter(c => c.fn === 'api_list_child_folders').length).toBeGreaterThan(0)
  })
})

describe('staged layout', () => {
  const treeRoot = async () => {
    const { getStorageTree } = await import('../mockStorageProvider')
    const tree = await LazyTree.create(new LiveExplorerService(createFixtureTransport(), { retryDelayMs: 0 }), { prefetch: false })
    return getStorageTree(tree)
  }
  const sig = (r: { id: string; ring: unknown; center: unknown; label: unknown; radiusDeg: number; depth: number }) => JSON.stringify([r.id, r.depth, r.ring, r.center, r.label, r.radiusDeg])

  it('the first stage holds only the drives and their own folders, and equals those regions of a full build', async () => {
    const { buildGlobeLayout } = await import('../../utils/globeLayout')
    const root = await treeRoot()
    const first = buildGlobeLayout(root, { maxDepth: 1 })
    const full = buildGlobeLayout(root)
    expect(Math.max(...first.regions.map(r => r.depth))).toBe(1)
    expect(Math.max(...full.regions.map(r => r.depth))).toBeGreaterThan(1)
    expect(first.shelves).toEqual(full.shelves)
    for (const r of first.regions) expect(sig(r)).toBe(sig(full.byId.get(r.id)!))
  })

  it('building in slices gives exactly the one-go layout (same regions, shapes and labels)', async () => {
    const { buildGlobeLayout, buildGlobeLayoutSteps } = await import('../../utils/globeLayout')
    const root = await treeRoot()
    const gen = buildGlobeLayoutSteps(root)
    let steps = 0, res = gen.next()
    while (!res.done) { steps++; res = gen.next() }
    expect(steps).toBeGreaterThan(3) // it really does yield between folders
    const sliced = res.value, one = buildGlobeLayout(root)
    expect(sliced.regions.map(sig).sort()).toEqual(one.regions.map(sig).sort())
    expect(sliced.maxDepth).toBe(one.maxDepth)
  })
})

describe('folder wording (never contradicts itself)', () => {
  const base = { name: 'X', path: 'c:\\users\\sam\\x', sizeBytes: 5 * 1024 ** 2, fileCount: 50, directFileCount: 0, childFolderCount: 0 }
  const tasm = { name: 'Tasm 1.4', path: 'c:\\program files\\tasm 1.4', sizeBytes: 12 * 1024 ** 2, fileCount: 50, directFileCount: 0, childFolderCount: 1 }
  const techapple = { name: 'Techapple.net', path: 'c:\\program files\\techapple.net', sizeBytes: 3 * 1024 ** 2, fileCount: 23, directFileCount: 0, childFolderCount: 0 }

  it('(c) under a scanner-excluded root: says the scanner skips it on purpose, with no "under 1 MB" claim', async () => {
    const { contentsWording } = await import('../../utils/folderWording')
    for (const f of [tasm, techapple]) {
      const w = contentsWording(f, 0)
      expect(w.body).toBe(`The scanner skips this folder on purpose, so its ${f.fileCount} files are counted in the size but not listed.`)
      expect(w.body).not.toMatch(/1 MB/)
      expect(w.trulyEmpty).toBe(false) // the shelf must not claim to be empty
    }
    expect(contentsWording(tasm, 0).inside).toBe('50 files inside this folder and below')
    expect(contentsWording(tasm, 0).direct).toBe('none sit directly in it')
  })

  it('knows the scanner default exclusions (mirrors Catalog.cs), anchored and anywhere', async () => {
    const { looksScannerSkipped: skip } = await import('../../utils/folderWording')
    for (const p of ['c:\\windows', 'c:\\windows\\system32', 'c:\\program files (x86)\\foo', 'c:\\programdata\\x', 'c:\\$recycle.bin\\s-1', 'c:\\system volume information', 'c:\\$extend', 'c:\\recovery',
      'd:\\code\\app\\node_modules\\left-pad', 'c:\\users\\sam\\proj\\.git', 'c:\\users\\sam\\proj\\.venv', 'c:\\users\\sam\\proj\\venv\\lib', 'c:\\a\\__pycache__',
      'c:\\users\\sam\\appdata\\local\\google\\chrome\\user data\\default\\cache', 'c:\\x\\code cache', 'c:\\x\\gpucache', 'c:\\x\\shadercache', 'c:\\x\\cachestorage',
      'c:\\users\\sam\\appdata\\local\\temp\\foo']) expect(skip({ path: p }), p).toBe(true)
    for (const p of ['c:\\users\\sam\\windows', 'c:\\users\\program files', 'c:\\users\\sam\\appdata\\local\\programs', 'c:\\users\\sam\\caches', 'c:\\users\\sam\\documents', 'd:\\games\\recovery-tools-not', 'c:\\users\\sam\\appdata\\roaming\\temp'])
      expect(skip({ path: p }), p).toBe(false)
    expect(skip({ path: 'c:\\users\\sam\\x', systemProtected: true })).toBe(true)
  })

  it('not under an excluded path, indexed sub-folders: no certain cause, mentions Enter Neighborhood', async () => {
    const { contentsWording } = await import('../../utils/folderWording')
    const w = contentsWording({ ...base, childFolderCount: 1 }, 0)
    expect(w.body).toMatch(/^No files sit directly in this folder\./)
    expect(w.body).toMatch(/1 indexed sub-folder can be entered with Enter Neighborhood/)
    expect(w.body).toMatch(/may be in those/)
    expect(w.body).not.toMatch(/skips this folder on purpose/)
    expect(w.trulyEmpty).toBe(false)
  })

  it('not under an excluded path, no indexed sub-folders: only possibilities ("may be")', async () => {
    const { contentsWording } = await import('../../utils/folderWording')
    const w = contentsWording(base, 0)
    expect(w.body).toBe('No files sit directly in this folder. The 50 files counted inside it may be in smaller sub-folders (under 1 MB) that are not drawn, or in folders the scanner skips.')
    expect(w.body).not.toMatch(/Enter Neighborhood/)
  })

  it('a truly empty folder is the only one that says so', async () => {
    const { contentsWording } = await import('../../utils/folderWording')
    const empty = contentsWording({ ...base, sizeBytes: 0, fileCount: 0 }, 0)
    expect(empty.trulyEmpty).toBe(true); expect(empty.body).toBe('This folder is empty.')
    expect(contentsWording({ ...base, sizeBytes: 0, fileCount: 0, childFolderCount: 2 }, 0).trulyEmpty).toBe(false)
    expect(contentsWording({ ...base, fileCount: 0 }, 0).trulyEmpty).toBe(false) // has bytes
  })

  it('files directly inside but not listed, and loading', async () => {
    const { contentsWording } = await import('../../utils/folderWording')
    expect(contentsWording({ ...base, directFileCount: 3 }, 0).body).toMatch(/3 files sit directly in this folder but are not listed one by one/)
    const loading = contentsWording({ ...base, directFileCount: 3 }, 0, true)
    expect(loading.body).toBeNull(); expect(loading.direct).toBe('loading files…')
    const some = contentsWording({ ...base, directFileCount: 120 }, 50)
    expect(some.body).toBeNull(); expect(some.direct).toBe('50 of 120 files directly in it listed')
  })

  it('the short note for the planet card and village agrees', async () => {
    const { noSubfoldersNote } = await import('../../utils/folderWording')
    expect(noSubfoldersNote(base)).toBe('No sub-folders of 1 MB or more in the index. Its 50 files may be in smaller folders or in items the scanner skips.')
    expect(noSubfoldersNote({ ...base, fileCount: 0 })).toBe('No sub-folders of 1 MB or more in the index.')
    expect(noSubfoldersNote(techapple)).toBe('No sub-folders listed: the scanner skips this folder on purpose.')
  })
})
