import { describe, expect, it, vi } from 'vitest'
import { createRealApi, type Failure, type Job, type Res, type SettingsApi, type SummarizeRow } from './settingsApi'
import { describeFailure } from './settingsErrors'
import { folderBlockReason, matchesQuery } from './folderRules'
import { runIndexing, runSummarize, summarizePercent, type FlowView } from './settingsFlow'
import { createSimulatedApi } from './simulatedApi'

const fail = (code: string, service: Failure['service'] = 'helper', extra: Partial<Failure> = {}): Res<never> => ({ ok: false, error: { code, message: '', status: 0, service, ...extra } })
const ok = <T,>(data: T): Res<T> => ({ ok: true, data })

describe('describeFailure', () => {
  it('says plainly that the helper / summarizer is not running, with the start command', () => {
    const h = describeFailure({ code: 'network', message: '', status: 0, service: 'helper' })
    expect(h.message).toBe('The helper is not running')
    expect(h.detail).toContain('Start-ExplorerHelper.ps1')
    expect(h.retry).toBe(true)
    expect(describeFailure({ code: 'timeout', message: '', status: 0, service: 'summarizer' }).detail).toContain('Start-LocalN8n.ps1')
  })
  it('maps every contract code to a plain message (never the raw code)', () => {
    for (const code of ['unauthorized', 'forbidden_origin', 'forbidden_host', 'not_allowed', 'folder_not_allowed', 'folder_not_found', 'already_running', 'folder_not_indexed', 'folder_overlaps', 'folder_not_extracted', 'nothing_to_do', 'bad_request', 'unavailable', 'bad_response', 'whatever']) {
      const d = describeFailure({ code, message: 'RAW SERVER TEXT', status: 400, service: 'helper' })
      expect(d.message.length).toBeGreaterThan(5)
      expect(d.message).not.toContain(code)
      expect(`${d.message}${d.detail}`).not.toContain('RAW SERVER TEXT')
    }
  })
  it('offers Retry only where a second try can help, and flags an ended sign-in', () => {
    expect(describeFailure({ code: 'unavailable', message: '', status: 503, service: 'supabase' }).retry).toBe(true)
    expect(describeFailure({ code: 'folder_overlaps', message: '', status: 409, service: 'helper' }).retry).toBe(false)
    expect(describeFailure({ code: 'unauthorized', message: '', status: 401, service: 'helper' })).toMatchObject({ authExpired: true, retry: false })
  })
})

describe('folder rules', () => {
  const f = (path: string, parentId: string | null = 'p', extra = {}) => ({ path, parentId, ...extra })
  it('blocks drive roots, system folders and network paths; allows ordinary folders', () => {
    expect(folderBlockReason(f('C:\\', null))).toMatch(/drive/i)
    expect(folderBlockReason(f('D:', null))).toMatch(/drive/i)
    expect(folderBlockReason(f('C:\\Windows\\System32'))).toMatch(/system/i)
    expect(folderBlockReason(f('C:\\Program Files (x86)\\App'))).toMatch(/system/i)
    expect(folderBlockReason(f('C:\\Users\\me\\AppData\\Local'))).toMatch(/system/i)
    expect(folderBlockReason(f('C:\\x', 'p', { systemProtected: true }))).toMatch(/system/i)
    expect(folderBlockReason(f('\\\\server\\share\\docs'))).toMatch(/network/i)
    expect(folderBlockReason(f('C:\\Users\\me\\Documents\\Work'))).toBeNull()
  })
  it('matches every word against name or path, ignoring case', () => {
    expect(matchesQuery({ name: 'Work', path: 'C:\\Users\\me\\Documents\\Work' }, 'docum WORK')).toBe(true)
    expect(matchesQuery({ name: 'Work', path: 'C:\\Users\\me\\Documents\\Work' }, 'photos')).toBe(false)
    expect(matchesQuery({ name: 'a', path: 'b' }, '  ')).toBe(true)
  })
})

describe('real api transport (mocked fetch, no network)', () => {
  const make = (fetchImpl: typeof fetch, token: string | null = 'tok') => createRealApi({ helperUrl: 'http://127.0.0.1:5680/', summarizerUrl: 'http://localhost:5678/webhook/explorer-summarize', getToken: async () => token, rpc: async () => ({ data: null, error: null }), fetchImpl })
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

  it('sends the signed-in token and the folder, never anything else', async () => {
    const f = vi.fn(async () => json(202, { ok: true, job: { id: 'j1', kind: 'extract', state: 'running' } })) as unknown as typeof fetch
    const r = await make(f).extractStart('C:\\Docs')
    expect(r.ok).toBe(true)
    const [url, init] = (f as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit]
    expect(url).toBe('http://127.0.0.1:5680/extract/start')
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer tok')
    expect(JSON.parse(String(init.body))).toEqual({ folder: 'C:\\Docs' })
  })
  it('does not call out when signed out, and health needs no token', async () => {
    const f = vi.fn(async () => json(200, { ok: true, service: 'explorer-helper' })) as unknown as typeof fetch
    const api = make(f, null)
    const r = await api.indexStart()
    expect(r.ok === false && r.error.code).toBe('unauthorized')
    expect(f).not.toHaveBeenCalled()
    expect(await api.health()).toBe(true)
    const [, init] = (f as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit]
    expect((init.headers as Record<string, string>).Authorization).toBeUndefined()
  })
  it('keeps the backend error code and jobId; a dead service is "network"', async () => {
    const a = await make((async () => json(409, { ok: false, error: { code: 'already_running', message: 'x', jobId: 'J9' } })) as typeof fetch).summarizeStart('C:\\Docs')
    expect(a.ok === false && a.error).toMatchObject({ code: 'already_running', jobId: 'J9', service: 'summarizer', status: 409 })
    const b = await make((async () => { throw new TypeError('Failed to fetch') }) as typeof fetch).status()
    expect(b.ok === false && b.error).toMatchObject({ code: 'network', service: 'helper' })
    expect(await make((async () => { throw new TypeError('x') }) as typeof fetch).health()).toBe(false)
  })
  it('rejects a malformed answer instead of guessing', async () => {
    const r = await make((async () => json(200, { ok: true })) as typeof fetch).status()
    expect(r.ok === false && r.error.code).toBe('bad_response')
  })
  it('reads the Supabase progress row (array or single) and maps its errors', async () => {
    const row = { job_id: 'a', folder: 'C:\\D', state: 'running', total: 4, done: 1, failed: 0 }
    const api = (data: unknown, error: { message: string; status?: number } | null = null) => createRealApi({ helperUrl: 'http://h', summarizerUrl: 'http://s', getToken: async () => 't', rpc: async () => ({ data, error }) })
    expect((await api([row]).summarizeStatus())).toEqual({ ok: true, data: row })
    expect((await api(null).summarizeStatus())).toEqual({ ok: true, data: null })
    expect((await api(null, { message: 'JWT expired', status: 401 }).summarizeStatus())).toMatchObject({ ok: false, error: { code: 'unauthorized' } })
    expect((await api([{ ok: true, was_running: true }]).summarizeCancel())).toEqual({ ok: true, data: { wasRunning: true } })
  })
})

// ------------------------------------------------------------------ the flow (state machine), on a fake clock

function harness(api: SettingsApi, clock?: { t: number }) {
  const views: FlowView[] = []
  const ac = new AbortController()
  const sleep = async (ms: number) => { if (clock) clock.t += ms; await new Promise(r => setTimeout(r, 0)) }
  return { views, ac, deps: { api, sleep, signal: ac.signal, onView: (v: FlowView) => views.push(v) } }
}
const job = (over: Partial<Job> = {}): Job => ({ id: 'j', kind: 'index', state: 'running', percent: 10, message: 'Scanning', ...over })

describe('indexing flow', () => {
  it('runs start -> progress -> done on the simulated helper, reporting only real percentages', async () => {
    const clock = { t: 0 }
    const api = createSimulatedApi({ now: () => clock.t, indexMs: 6000 })
    const h = harness(api, clock)
    const final = await runIndexing(h.deps).done
    expect(final).toMatchObject({ status: 'done', message: 'Indexing finished' })
    const running = h.views.filter((v): v is Extract<FlowView, { status: 'running' }> => v.status === 'running')
    expect(running[0].percent).toBeNull() // before the helper reports anything: indeterminate
    const pcts = running.map(v => v.percent).filter((p): p is number => p !== null)
    expect(pcts.length).toBeGreaterThan(1)
    expect(pcts).toEqual([...pcts].sort((a, b) => a - b))
  })
  it('shows "The helper is not running" with Retry when the helper is down', async () => {
    const h = harness(createSimulatedApi({ mode: 'down' }))
    expect(await runIndexing(h.deps).done).toMatchObject({ status: 'error', message: 'The helper is not running', retry: true })
  })
  it('attaches to a job that is already running instead of failing (409 already_running)', async () => {
    const calls = { n: 0 }
    const api = { ...createSimulatedApi(), indexStart: async () => fail('already_running', 'helper', { jobId: 'x' }), status: async () => { calls.n++; return ok({ running: calls.n < 3, job: job({ state: calls.n < 3 ? 'running' : 'done' }) }) } } as unknown as SettingsApi
    expect(await runIndexing(harness(api).deps).done).toMatchObject({ status: 'done' })
  })
  it('ends in an error carrying the helper\'s own message when the job fails', async () => {
    const api = { ...createSimulatedApi(), indexStart: async () => ok({ job: job() }), status: async () => ok({ running: false, job: job({ state: 'failed', lastError: 'disk scan crashed' }) }) } as unknown as SettingsApi
    expect(await runIndexing(harness(api).deps).done).toMatchObject({ status: 'error', detail: 'disk scan crashed', retry: true })
  })
  it('gives up after repeated poll failures, but not after a single hiccup', async () => {
    let n = 0
    const flaky = { ...createSimulatedApi(), indexStart: async () => ok({ job: job() }), status: async () => (++n === 2 ? fail('network') : ok({ running: n < 4, job: job({ state: n < 4 ? 'running' : 'done' }) })) } as unknown as SettingsApi
    expect((await runIndexing(harness(flaky).deps).done).status).toBe('done')
    const dead = { ...createSimulatedApi(), indexStart: async () => ok({ job: job() }), status: async () => fail('network') } as unknown as SettingsApi
    expect(await runIndexing(harness(dead).deps).done).toMatchObject({ status: 'error', message: 'The helper is not running' })
  })
  it('cancel asks the helper to stop and the flow ends as "stopped", not as an error', async () => {
    const clock = { t: 0 }
    const api = createSimulatedApi({ now: () => clock.t })
    const cancel = vi.spyOn(api, 'cancel')
    const h = harness(api, clock)
    const run = runIndexing(h.deps)
    await Promise.resolve()
    await run.cancel()
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(await run.done).toMatchObject({ status: 'done', message: 'Indexing was stopped' })
  })
  it('aborting the watcher stops polling without cancelling the job', async () => {
    const clock = { t: 0 }
    const api = createSimulatedApi({ now: () => clock.t })
    const cancel = vi.spyOn(api, 'cancel')
    const h = harness(api, clock)
    const run = runIndexing(h.deps)
    h.ac.abort()
    expect(await run.done).toEqual({ status: 'idle' })
    expect(cancel).not.toHaveBeenCalled()
  })
})

describe('summarizer flow', () => {
  const folder = 'C:\\Users\\me\\Documents\\Work'
  it('extracts, then summarizes, reporting done/total as the percentage', async () => {
    const clock = { t: 0 }
    const api = createSimulatedApi({ now: () => clock.t, docs: 4, docMs: 4000 })
    const h = harness(api, clock)
    const final = await runSummarize(h.deps, folder).done
    expect(final).toMatchObject({ status: 'done', message: 'Summaries are up to date' })
    const phases = h.views.flatMap(v => (v.status === 'running' ? [v.phase] : []))
    expect(phases.indexOf('summarize')).toBeGreaterThan(phases.indexOf('extract'))
    const sums = h.views.filter((v): v is Extract<FlowView, { status: 'running' }> => v.status === 'running' && v.phase === 'summarize' && v.percent !== null)
    expect(sums.map(v => v.percent)).toContain(25)
    expect(sums.some(v => v.detail?.includes('of 4'))).toBe(true)
  })
  const base = (over: Partial<SettingsApi>): SettingsApi => ({
    ...createSimulatedApi(),
    extractStart: async () => ok({ job: job({ id: 'e1', kind: 'extract', state: 'done', folder }) }),
    status: async () => ok({ running: false, job: job({ id: 'e1', kind: 'extract', state: 'done', folder }) }),
    ...over,
  })
  it('turns a start refusal into a plain message with no Retry when retrying cannot help', async () => {
    for (const [code, text, retry] of [['folder_overlaps', 'contains a folder that is already set up', false], ['folder_not_allowed', 'cannot be summarized', false], ['folder_not_indexed', 'not in the index', false], ['not_allowed', 'not allowed', false]] as const) {
      const api = base({ extractStart: async () => fail(code) })
      const v = await runSummarize(harness(api).deps, folder).done
      expect(v).toMatchObject({ status: 'error', retry })
      expect(v.status === 'error' && v.message).toContain(text)
    }
  })
  it('nothing_to_do is a friendly "done", not an error', async () => {
    const api = base({ summarizeStart: async () => fail('nothing_to_do', 'summarizer') })
    expect(await runSummarize(harness(api).deps, folder).done).toMatchObject({ status: 'done', message: 'Nothing to summarize' })
  })
  it('folder_not_extracted from the summarizer is an error with Retry', async () => {
    const api = base({ summarizeStart: async () => fail('folder_not_extracted', 'summarizer') })
    expect(await runSummarize(harness(api).deps, folder).done).toMatchObject({ status: 'error', retry: true })
  })
  it('a folder inside an already listed one is followed by job id (the helper re-extracts the listed folder)', async () => {
    const api = base({
      extractStart: async () => ok({ job: job({ id: 'e7', kind: 'extract', folder: 'C:\\Users\\me\\Documents' }), note: 'inside a listed folder' }),
      status: async () => ok({ running: false, job: job({ id: 'e7', kind: 'extract', state: 'done', folder: 'C:\\Users\\me\\Documents' }) }),
      summarizeStart: async () => ok({ jobId: 's1', total: 2 }),
      summarizeStatus: async () => ok({ job_id: 's1', folder, state: 'done', total: 2, done: 2, failed: 0 } as SummarizeRow),
    })
    expect(await runSummarize(harness(api).deps, folder).done).toMatchObject({ status: 'done' })
  })
  it('does not pretend a different running job is ours', async () => {
    const api = base({
      extractStart: async () => fail('already_running'),
      status: async () => ok({ running: true, job: job({ kind: 'index', state: 'running' }) }),
    })
    expect(await runSummarize(harness(api).deps, folder).done).toMatchObject({ status: 'error', message: 'Another job is already running' })
  })
  it('shows a stalled summarizer as a warning with Cancel still available, never as done', async () => {
    let n = 0
    const api = base({
      summarizeStart: async () => ok({ jobId: 's1', total: 5 }),
      summarizeStatus: async () => ok({ job_id: 's1', folder, state: ++n < 2 ? 'stalled' : 'failed', total: 5, done: 1, failed: 0, error: 'Groq unavailable' } as SummarizeRow),
    })
    const h = harness(api)
    const final = await runSummarize(h.deps, folder).done
    expect(h.views.some(v => v.status === 'running' && v.message.includes('seems to have stopped'))).toBe(true)
    expect(final).toMatchObject({ status: 'error', detail: 'Groq unavailable' })
  })
  it('cancel during the summarizing step calls api_summarize_cancel; during extraction it calls the helper', async () => {
    const clock = { t: 0 }
    const api = createSimulatedApi({ now: () => clock.t, docs: 6, docMs: 5000 })
    const helperCancel = vi.spyOn(api, 'cancel'), sumCancel = vi.spyOn(api, 'summarizeCancel')
    const h = harness(api, clock)
    const run = runSummarize(h.deps, folder)
    await run.cancel() // still reading documents
    expect(helperCancel).toHaveBeenCalled()
    expect(await run.done).toMatchObject({ status: 'done', message: 'Stopped before summarizing' })

    let cancelled = false
    const api2 = base({
      summarizeStart: async () => ok({ jobId: 's1', total: 6 }),
      summarizeStatus: async () => ok({ job_id: 's1', folder, state: cancelled ? 'cancelled' : 'running', total: 6, done: 2, failed: 0 } as SummarizeRow),
      summarizeCancel: async () => { cancelled = true; return ok({ wasRunning: true }) },
    })
    const sumCancel2 = vi.spyOn(api2, 'summarizeCancel')
    const h2 = harness(api2)
    const run2 = runSummarize(h2.deps, folder)
    for (let i = 0; i < 40 && !h2.views.some(v => v.status === 'running' && v.phase === 'summarize' && v.percent !== null); i++) await new Promise(r => setTimeout(r, 0))
    await run2.cancel()
    expect(sumCancel2).toHaveBeenCalled()
    expect(await run2.done).toMatchObject({ status: 'done', message: 'Summarizing was stopped' })
    expect(sumCancel).not.toHaveBeenCalled()
  })
  it('summarizePercent uses real counts only', () => {
    expect(summarizePercent({ total: 8, done: 3, failed: 1 })).toBe(50)
    expect(summarizePercent({ total: 0, done: 0, failed: 0 })).toBeNull()
    expect(summarizePercent({ total: 2, done: 9, failed: 0 })).toBe(100)
  })
})
