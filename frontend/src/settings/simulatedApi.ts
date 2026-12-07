import type { Job, Res, SettingsApi, SummarizeRow } from './settingsApi'

/**
 * A stand-in for the helper, the summarizer and their progress feed, used in sample mode and the dev fixtures so the
 * whole Settings flow can be reviewed without touching anything real. Time is injectable for tests.
 * `?settings=down` (helper and summarizer unreachable) and `?settings=busy` (another job running) force those cases.
 */
export function createSimulatedApi(opts: { mode?: string | null; now?: () => number; indexMs?: number; extractMs?: number; docMs?: number; docs?: number } = {}): SettingsApi {
  const now = opts.now ?? (() => Date.now())
  const indexMs = opts.indexMs ?? 7000, extractMs = opts.extractMs ?? 3500, docMs = opts.docMs ?? 700, docs = opts.docs ?? 8
  const down = opts.mode === 'down'
  let job: (Job & { startedMs: number; endsMs: number }) | null = null
  let sum: { id: string; folder: string; startedMs: number; cancelledAt?: number } | null = null
  let seq = 0

  const ok = <T,>(data: T): Res<T> => ({ ok: true, data })
  const netErr = (service: 'helper' | 'summarizer'): Res<never> => ({ ok: false, error: { code: 'network', message: '', status: 0, service } })
  const view = (): Job | null => {
    if (!job) return null
    const t = now(), frac = Math.min(1, (t - job.startedMs) / (job.endsMs - job.startedMs))
    const finished = job.state === 'cancelled' || frac >= 1
    const { startedMs: _s, endsMs: _e, ...pub } = job
    void _s; void _e
    return { ...pub, state: job.state === 'cancelled' ? 'cancelled' : finished ? 'done' : 'running', percent: Math.round((finished && job.state !== 'cancelled' ? 1 : frac) * 100), message: finished ? 'Done' : job.kind === 'index' ? (frac < 0.5 ? 'Scanning the disk…' : 'Uploading the index…') : 'Reading documents…' }
  }
  const running = () => view()?.state === 'running'
  const summarizeRow = (): SummarizeRow | null => {
    if (!sum) return null
    const t = (sum.cancelledAt ?? now()) - sum.startedMs
    const done = Math.min(docs, Math.floor(t / docMs))
    const state: SummarizeRow['state'] = sum.cancelledAt !== undefined ? 'cancelled' : done >= docs ? 'done' : 'running'
    return { job_id: sum.id, folder: sum.folder, state, total: docs, done, failed: 0, current_file: state === 'running' ? `Report ${done + 1}.docx` : null }
  }

  return {
    async health() { return !down },
    async indexStart() {
      if (down) return netErr('helper')
      if (opts.mode === 'busy' || running()) return { ok: false, error: { code: 'already_running', message: '', status: 409, service: 'helper', jobId: job?.id ?? 'sim-busy' } }
      job = { id: `sim-${++seq}`, kind: 'index', state: 'running', drives: ['C:', 'D:'], startedMs: now(), endsMs: now() + indexMs }
      return ok({ job: view() as Job })
    },
    async extractStart(folder) {
      if (down) return netErr('helper')
      if (running()) return { ok: false, error: { code: 'already_running', message: '', status: 409, service: 'helper', jobId: job?.id } }
      job = { id: `sim-${++seq}`, kind: 'extract', state: 'running', folder, startedMs: now(), endsMs: now() + extractMs }
      return ok({ job: view() as Job })
    },
    async status() {
      if (down) return netErr('helper')
      return ok({ running: running(), job: view() })
    },
    async cancel() {
      if (down) return netErr('helper')
      const was = running()
      if (job && was) job.state = 'cancelled'
      return ok({ wasRunning: was })
    },
    async summarizeStart(folder) {
      if (down) return netErr('summarizer')
      if (summarizeRow()?.state === 'running') return { ok: false, error: { code: 'already_running', message: '', status: 409, service: 'summarizer', jobId: sum?.id } }
      sum = { id: `sim-sum-${++seq}`, folder, startedMs: now() }
      return ok({ jobId: sum.id, total: docs })
    },
    async summarizeStatus() { return ok(summarizeRow()) },
    async summarizeCancel() {
      const was = summarizeRow()?.state === 'running'
      if (sum && was) sum.cancelledAt = now()
      return ok({ wasRunning: was })
    },
  }
}
