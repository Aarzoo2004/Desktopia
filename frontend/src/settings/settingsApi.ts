/**
 * The Settings menu's only door to the outside: the local helper (indexing, extraction), the summarizer webhook (n8n)
 * and two Supabase functions (summarizer progress and cancel). See docs/settings-backend-contract.md.
 *
 * Nothing here holds a secret: every call carries the signed-in user's own access token, which comes from the
 * existing session. The transports can be replaced (tests, dev simulation), so no test ever touches real data.
 */

export type Service = 'helper' | 'summarizer' | 'supabase'

export interface Failure {
  /** the backend's error code (`already_running`, `folder_not_extracted`, ...) or `network` / `timeout` / `bad_response` */
  code: string
  message: string
  status: number
  service: Service
  jobId?: string
}
export type Res<T> = { ok: true; data: T } | { ok: false; error: Failure }

export interface Job {
  id: string
  kind: 'index' | 'extract'
  state: 'running' | 'done' | 'failed' | 'cancelled'
  phase?: string
  /** 0..100, an estimate that only goes up; absent when the helper has none */
  percent?: number | null
  message?: string
  warning?: string | null
  folder?: string | null
  drives?: string[] | null
  counts?: { documents?: number; withText?: number; skipped?: number; unreadable?: number; stored?: number; removed?: number } | null
  lastError?: string | null
}

export interface SummarizeRow {
  job_id: string
  folder: string
  state: 'running' | 'cancelling' | 'done' | 'failed' | 'cancelled' | 'stalled'
  total: number
  done: number
  failed: number
  current_file?: string | null
  error?: string | null
}

export interface SettingsApi {
  /** false when the helper cannot be reached */
  health(): Promise<boolean>
  indexStart(): Promise<Res<{ job: Job }>>
  extractStart(folder: string): Promise<Res<{ job: Job; note?: string }>>
  status(): Promise<Res<{ running: boolean; job: Job | null }>>
  cancel(): Promise<Res<{ wasRunning: boolean }>>
  summarizeStart(folder: string): Promise<Res<{ jobId: string; total: number }>>
  summarizeStatus(): Promise<Res<SummarizeRow | null>>
  summarizeCancel(): Promise<Res<{ wasRunning: boolean }>>
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null
const TIMEOUT_MS = 15_000

export interface RealApiOptions {
  helperUrl: string
  summarizerUrl: string
  getToken: () => Promise<string | null>
  /** Supabase RPC (the existing transport); returns the function's JSON */
  rpc: (fn: 'api_summarize_status' | 'api_summarize_cancel') => Promise<{ data: unknown; error: { message: string; status?: number; code?: string } | null }>
  fetchImpl?: typeof fetch
}

/** The real thing. Every failure becomes a `Failure` with a stable code; nothing throws. */
export function createRealApi(o: RealApiOptions): SettingsApi {
  const f = (...a: Parameters<typeof fetch>) => (o.fetchImpl ?? fetch)(...a)

  async function call<T>(service: Service, url: string, init: { method: 'GET' | 'POST'; body?: unknown; auth: boolean }, pick: (b: Record<string, unknown>) => T | null): Promise<Res<T>> {
    const headers: Record<string, string> = {}
    if (init.body !== undefined) headers['Content-Type'] = 'application/json'
    if (init.auth) {
      let token: string | null = null
      try { token = await o.getToken() } catch { token = null }
      if (!token) return { ok: false, error: { code: 'unauthorized', message: 'Not signed in.', status: 401, service } }
      headers.Authorization = `Bearer ${token}`
    }
    const ctrl = new AbortController()
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; ctrl.abort() }, TIMEOUT_MS)
    try {
      const res = await f(url, { method: init.method, headers, body: init.body !== undefined ? JSON.stringify(init.body) : undefined, signal: ctrl.signal })
      let body: unknown = null
      try { body = await res.json() } catch { body = null }
      if (isObj(body) && body.ok === false && isObj(body.error)) {
        const e = body.error
        return { ok: false, error: { code: typeof e.code === 'string' ? e.code : 'unknown', message: typeof e.message === 'string' ? e.message : '', status: res.status, service, ...(typeof e.jobId === 'string' ? { jobId: e.jobId } : {}) } }
      }
      if (!res.ok) return { ok: false, error: { code: res.status === 401 ? 'unauthorized' : res.status === 503 ? 'unavailable' : 'unknown', message: '', status: res.status, service } }
      const picked = isObj(body) && body.ok === true ? pick(body) : null
      return picked ? { ok: true, data: picked } : { ok: false, error: { code: 'bad_response', message: 'The answer could not be read.', status: res.status, service } }
    } catch {
      return { ok: false, error: { code: timedOut ? 'timeout' : 'network', message: '', status: 0, service } }
    } finally {
      clearTimeout(timer)
    }
  }

  const job = (b: Record<string, unknown>) => (isObj(b.job) ? (b.job as unknown as Job) : null)
  const H = o.helperUrl.replace(/\/+$/, '')

  async function rpc<T>(fn: 'api_summarize_status' | 'api_summarize_cancel', pick: (d: unknown) => T | undefined): Promise<Res<T>> {
    const { data, error } = await o.rpc(fn)
    if (error) {
      const status = error.status ?? 0
      return { ok: false, error: { code: status === 401 || /jwt|not signed/i.test(error.message) ? 'unauthorized' : status === 403 ? 'not_allowed' : status === 0 ? 'network' : 'unavailable', message: '', status, service: 'supabase' } }
    }
    const v = pick(data)
    return v === undefined ? { ok: false, error: { code: 'bad_response', message: 'The answer could not be read.', status: 200, service: 'supabase' } } : { ok: true, data: v }
  }

  return {
    async health() {
      const r = await call('helper', `${H}/health`, { method: 'GET', auth: false }, b => (b.service === 'explorer-helper' ? { up: true } : null))
      return r.ok
    },
    indexStart: () => call('helper', `${H}/index/start`, { method: 'POST', body: {}, auth: true }, b => { const j = job(b); return j ? { job: j } : null }),
    extractStart: folder => call('helper', `${H}/extract/start`, { method: 'POST', body: { folder }, auth: true }, b => { const j = job(b); return j ? { job: j, ...(typeof b.note === 'string' ? { note: b.note } : {}) } : null }),
    status: () => call('helper', `${H}/status`, { method: 'GET', auth: true }, b => (typeof b.running === 'boolean' ? { running: b.running, job: job(b) } : null)),
    cancel: () => call('helper', `${H}/cancel`, { method: 'POST', body: {}, auth: true }, b => ({ wasRunning: b.wasRunning === true })),
    summarizeStart: folder => call('summarizer', o.summarizerUrl, { method: 'POST', body: { folder }, auth: true }, b => (typeof b.jobId === 'string' ? { jobId: b.jobId, total: typeof b.total === 'number' ? b.total : 0 } : null)),
    summarizeStatus: () => rpc('api_summarize_status', d => {
      const row = Array.isArray(d) ? d[0] : d
      if (row == null) return null
      return isObj(row) && typeof row.job_id === 'string' && typeof row.state === 'string' ? (row as unknown as SummarizeRow) : undefined
    }),
    summarizeCancel: () => rpc('api_summarize_cancel', d => {
      const row = Array.isArray(d) ? d[0] : d
      return isObj(row) ? { wasRunning: row.was_running === true } : undefined
    }),
  }
}
