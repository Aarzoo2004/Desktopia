import type { Failure, Job, SettingsApi, SummarizeRow } from './settingsApi'
import { describeFailure } from './settingsErrors'

/** What the progress loader shows. `percent` is only ever a number the backend reported (null = indeterminate). */
export type FlowView =
  | { status: 'idle' }
  | { status: 'running'; phase: 'index' | 'extract' | 'summarize'; percent: number | null; message: string; detail?: string; cancelling?: boolean }
  | { status: 'done'; message: string; detail?: string }
  | { status: 'error'; message: string; detail?: string; retry: boolean; authExpired?: boolean }

export interface FlowDeps {
  api: SettingsApi
  /** resolves after `ms` (or at once when aborted); injectable so tests run instantly */
  sleep: (ms: number, signal: AbortSignal) => Promise<void>
  onView: (v: FlowView) => void
  /** aborting only stops watching: a job already started keeps running on the backend */
  signal: AbortSignal
}

export const HELPER_POLL_MS = 1500
export const SUMMARY_POLL_MS = 4000
/** consecutive failed polls before the flow gives up and shows the error */
const MAX_POLL_FAILURES = 3

export interface FlowControl {
  /** ask the backend to stop the current job; the flow then ends by itself when the job reports it stopped */
  cancel(): Promise<void>
  /** resolves with the final view */
  done: Promise<FlowView>
}

const errView = (f: Failure): FlowView => ({ status: 'error', ...describeFailure(f) })
const clampPct = (n: number | null | undefined) => (typeof n === 'number' && Number.isFinite(n) ? Math.min(100, Math.max(0, n)) : null)

/** Percent of the summarizer run, from real counts only. */
export function summarizePercent(r: Pick<SummarizeRow, 'total' | 'done' | 'failed'>): number | null {
  return r.total > 0 ? clampPct(((r.done + r.failed) / r.total) * 100) : null
}

function countsText(j: Job): string | undefined {
  const c = j.counts
  if (!c) return undefined
  const parts: string[] = []
  if (typeof c.documents === 'number') parts.push(`${c.documents.toLocaleString()} documents`)
  if (c.unreadable) parts.push(`${c.unreadable} unreadable`)
  return parts.length ? parts.join(' · ') : undefined
}

/** Polls the helper's job until it ends. Returns the final job, or a failure. */
async function watchHelperJob(d: FlowDeps, label: string, phase: 'index' | 'extract', mine: (j: Job) => boolean, isCancelling: () => boolean): Promise<{ job: Job } | { failure: Failure } | { stopped: true }> {
  let failures = 0, foreign = 0
  for (;;) {
    if (d.signal.aborted) return { stopped: true }
    const r = await d.api.status()
    if (d.signal.aborted) return { stopped: true }
    if (!r.ok) {
      if (r.error.code === 'unauthorized' || ++failures >= MAX_POLL_FAILURES) return { failure: r.error }
    } else {
      failures = 0
      const j = r.data.job
      if (j && mine(j)) {
        if (j.state === 'running') {
          d.onView({ status: 'running', phase, percent: clampPct(j.percent), message: isCancelling() ? 'Stopping…' : (j.message || label), detail: j.warning || countsText(j) || undefined, cancelling: isCancelling() })
        } else return { job: j }
      } else if (!r.data.running || ++foreign >= MAX_POLL_FAILURES) {
        // the job we started is gone (helper restarted, or another job took its place): nothing to wait for
        return { failure: { code: 'unknown', message: '', status: 0, service: 'helper' } }
      }
    }
    await d.sleep(HELPER_POLL_MS, d.signal)
  }
}

/** Index now: confirm happens in the UI; this starts the helper's index job and follows it. */
export function runIndexing(d: FlowDeps): FlowControl {
  let cancelling = false
  const done = (async (): Promise<FlowView> => {
    const finish = (v: FlowView) => { if (!d.signal.aborted) d.onView(v); return v }
    d.onView({ status: 'running', phase: 'index', percent: null, message: 'Starting the index…' })
    const start = await d.api.indexStart()
    // another index/extract job (maybe started elsewhere) is already running: show its progress instead of an error
    if (!start.ok && start.error.code !== 'already_running') return finish(errView(start.error))
    const out = await watchHelperJob(d, 'Indexing your disks…', 'index', () => true, () => cancelling)
    if ('stopped' in out) return { status: 'idle' }
    if ('failure' in out) return finish(errView(out.failure))
    const j = out.job
    if (j.state === 'done') return finish({ status: 'done', message: 'Indexing finished', detail: j.warning || countsText(j) || undefined })
    if (j.state === 'cancelled') return finish({ status: 'done', message: 'Indexing was stopped', detail: 'Data that was already uploaded stays valid.' })
    return finish({ status: 'error', message: 'Indexing did not finish', detail: j.lastError || 'The helper reported an error.', retry: true })
  })()
  return { done, cancel: async () => { cancelling = true; await d.api.cancel() } }
}

/** Summarize one folder: extract its documents, then run the summarizer and follow its progress. */
export function runSummarize(d: FlowDeps, folder: string): FlowControl {
  let cancelling = false
  let stage: 'extract' | 'summarize' = 'extract'
  const done = (async (): Promise<FlowView> => {
    const finish = (v: FlowView) => { if (!d.signal.aborted) d.onView(v); return v }
    const sameFolder = (j: Job) => j.kind === 'extract' && (j.folder ?? '').toLowerCase() === folder.toLowerCase()

    // 1. read the folder's documents (helper)
    d.onView({ status: 'running', phase: 'extract', percent: null, message: 'Reading the documents…', detail: folder })
    const ex = await d.api.extractStart(folder)
    let watch: (j: Job) => boolean = sameFolder
    if (ex.ok) { const id = ex.data.job.id; watch = j => j.id === id } // (a folder inside a listed one is extracted under the listed folder's name)
    else {
      if (ex.error.code !== 'already_running') return finish(errView(ex.error))
      // a job is running: if it is not ours, do not pretend it is
      const st = await d.api.status()
      if (!st.ok || !st.data.job || !sameFolder(st.data.job)) return finish(errView(ex.error))
    }
    const read = await watchHelperJob(d, 'Reading the documents…', 'extract', watch, () => cancelling)
    if ('stopped' in read) return { status: 'idle' }
    if ('failure' in read) return finish(errView(read.failure))
    if (read.job.state === 'cancelled') return finish({ status: 'done', message: 'Stopped before summarizing', detail: 'Nothing was summarized.' })
    if (read.job.state === 'failed') return finish({ status: 'error', message: 'Could not read the documents', detail: read.job.lastError || 'The helper reported an error.', retry: true })
    if (d.signal.aborted) return { status: 'idle' }

    // 2. summarize (n8n), then follow the Supabase progress row
    stage = 'summarize'
    d.onView({ status: 'running', phase: 'summarize', percent: null, message: 'Starting the summarizer…', detail: folder })
    const sm = await d.api.summarizeStart(folder)
    let jobId: string | null = null
    if (!sm.ok) {
      if (sm.error.code === 'nothing_to_do') return finish({ status: 'done', message: 'Nothing to summarize', detail: 'Every document in that folder already has a summary.' })
      if (sm.error.code !== 'already_running') return finish(errView(sm.error))
      jobId = sm.error.jobId ?? null // attach to the run that is already going
    } else jobId = sm.data.jobId

    let failures = 0, empty = 0
    for (;;) {
      if (d.signal.aborted) return { status: 'idle' }
      await d.sleep(SUMMARY_POLL_MS, d.signal)
      if (d.signal.aborted) return { status: 'idle' }
      const r = await d.api.summarizeStatus()
      if (!r.ok) {
        if (r.error.code === 'unauthorized' || ++failures >= MAX_POLL_FAILURES) return finish(errView(r.error))
        continue
      }
      failures = 0
      const row = r.data
      if (!row || (jobId && row.job_id !== jobId)) { if (++empty >= 5) return finish({ status: 'error', message: 'The summarizer did not report any progress', detail: 'It may not be running. Start it and try again.', retry: true }); continue }
      empty = 0
      const pct = summarizePercent(row)
      const doneCount = row.done + row.failed
      const where = row.total > 0 ? `Document ${Math.min(doneCount + 1, row.total)} of ${row.total}` : undefined
      switch (row.state) {
        case 'running':
        case 'cancelling':
          d.onView({ status: 'running', phase: 'summarize', percent: pct, message: row.state === 'cancelling' || cancelling ? 'Stopping after this document…' : 'Summarizing documents…', detail: [where, row.current_file].filter(Boolean).join(' · ') || undefined, cancelling: row.state === 'cancelling' || cancelling })
          break
        case 'stalled':
          d.onView({ status: 'running', phase: 'summarize', percent: pct, message: 'The summarizer seems to have stopped', detail: 'No update for 10 minutes. You can cancel and start again.' })
          break
        case 'done':
          return finish({ status: 'done', message: 'Summaries are up to date', detail: row.failed ? `${row.failed} of ${row.total} documents could not be summarized.` : `${row.done} documents summarized.` })
        case 'cancelled':
          return finish({ status: 'done', message: 'Summarizing was stopped', detail: `${row.done} of ${row.total} documents were summarized before it stopped.` })
        case 'failed':
          return finish({ status: 'error', message: 'Summarizing did not finish', detail: row.error || 'The summarizer reported an error.', retry: true })
      }
    }
  })()
  return {
    done,
    cancel: async () => {
      cancelling = true
      if (stage === 'extract') await d.api.cancel(); else await d.api.summarizeCancel()
    },
  }
}
