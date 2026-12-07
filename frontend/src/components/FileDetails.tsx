import { useState } from 'react'
import { explorer } from '../data/explorerProvider'
import type { FileContent, FileItem } from '../data/types'
import { useAsync } from '../state/useAsync'
import { useCapability } from '../state/useCapabilities'
import { formatDate, formatSize } from '../utils/format'
import { ErrorNotice } from './ErrorNotice'

const parchment = { background: 'linear-gradient(#fbf1d6, #f1e0b4)', border: '2px solid #c9a766', color: '#4a3417' }

function Skeleton() {
  return (
    <div className="animate-pulse space-y-2" aria-busy="true" aria-label="Loading file details">
      {[70, 55, 80, 60, 45].map((w, i) => <div key={i} className="h-3 rounded-full bg-[#c9a766]/50" style={{ width: `${w}%` }} />)}
    </div>
  )
}

/** The file's details, fetched with explorer.getFile: skeleton while loading, an error with Retry when it fails. */
export function FileDetails({ file, previewName }: { file: FileItem; previewName?: boolean }) {
  const { state, retry } = useAsync(() => explorer.getFile(file.id), file.id)
  // a quick summary request (simulated): nothing is read, and it is labelled as such
  const [asked, setAsked] = useState<Record<string, 'thinking' | 'done'>>({})
  const requestSummary = useCapability('requestSummary')

  if (state.status === 'loading' || state.status === 'idle') return <Skeleton />
  if (state.status === 'error') return <div className="rounded-xl p-2" style={parchment}><ErrorNotice error={state.error} onRetry={retry} compact /></div>

  const f = state.data
  const rows: Array<[string, string]> = [
    ['Path', f.path],
    ['Size', formatSize(f.sizeBytes)],
    ['Category', f.category],
    ['Modified', formatDate(f.modifiedAt)],
    ['Created', formatDate(f.createdAt)],
    ['Last opened', f.accessedAt ? `${formatDate(f.accessedAt)}${f.accessedIsApproximate ? ' (approximate)' : ''}` : `Unknown${f.accessedIsApproximate ? ' (approximate)' : ''}`],
  ]
  return (
    <div className="space-y-2 text-xs" style={{ color: '#4a3417' }}>
      {previewName && <div className="rounded-lg px-2 py-1 italic" style={{ background: '#00000012' }}>The name shown is a preview. The real file is still called "{f.name}".</div>}
      <dl className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-1">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="font-bold">{k}</dt>
            <dd className="break-all">{v}</dd>
          </div>
        ))}
      </dl>
      <SummarySection
        content={f.content}
        outsideContentFolders={f.content === undefined}
        asked={asked[f.id]}
        canRequest={requestSummary === 'simulated' || requestSummary === 'available'}
        onRequest={() => {
          setAsked(a => ({ ...a, [f.id]: 'thinking' }))
          window.setTimeout(() => setAsked(a => ({ ...a, [f.id]: 'done' })), 700)
        }}
      />
    </div>
  )
}

function SummarySection({ content, outsideContentFolders, asked, canRequest, onRequest }: {
  content?: FileContent; outsideContentFolders: boolean; asked?: 'thinking' | 'done'; canRequest: boolean; onRequest: () => void
}) {
  let body: React.ReactNode
  if (outsideContentFolders) {
    body = <span>No summary: summaries exist only for folders chosen for content search.</span>
  } else if (content!.status === 'done') {
    body = (
      <>
        <div>{content!.summary}</div>
        {!!content!.tags?.length && (
          <div className="mt-1 flex flex-wrap gap-1">
            {content!.tags!.map(t => <span key={t} className="rounded-full px-1.5 py-0.5 text-[10px] font-semibold" style={{ background: '#00000014' }}>{t}</span>)}
          </div>
        )}
      </>
    )
  } else if (content!.status === 'pending') {
    body = <span>Waiting for a summary.</span>
  } else if (content!.status === 'skipped') {
    body = <span>Skipped{content!.reason ? `: ${content!.reason}` : '.'}</span>
  } else {
    body = (
      <>
        <div>Summary failed{content!.reason ? `: ${content!.reason}` : '.'}</div>
        {asked === 'done'
          ? <div className="mt-1 italic">Simulated retry: it would be queued again. Nothing was read or changed.</div>
          : canRequest && (
            <button
              onClick={onRequest} disabled={!canRequest || asked === 'thinking'}
              className="mt-1 rounded-full px-2.5 py-0.5 font-bold disabled:opacity-50" style={parchment}
              title="Preview only: nothing is really retried"
            >
              {asked === 'thinking' ? 'Retrying…' : 'Retry (simulated)'}
            </button>
          )}
      </>
    )
  }
  return (
    <div aria-live="polite" className="rounded-xl p-2" style={parchment}>
      <div className="mb-0.5 font-bold">Summary</div>
      {body}
    </div>
  )
}
