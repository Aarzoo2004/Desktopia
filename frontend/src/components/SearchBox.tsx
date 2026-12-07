import { useEffect, useRef, useState } from 'react'
import { explorer } from '../data/explorerProvider'
import type { ContentHit, FileItem, FileMatch, Result } from '../data/explorerService'
import { formatDate, formatSize } from '../utils/format'
import { useCapability } from '../state/useCapabilities'
import { ErrorNotice } from './ErrorNotice'

interface Row { file: FileItem; why: string; snippet?: string }
type State =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'error'; error: { code: string; message: string; retryAfterSeconds?: number } }
  | { status: 'ok'; rows: Row[] }

const parchment = { background: 'linear-gradient(#fbf1d6, #f1e0b4)', border: '2px solid #c9a766', color: '#4a3417' }

/** Name search (findFiles) plus content search (searchContents) in one box. Picking a result opens its folder. */
export function SearchBox({ onPick }: { onPick: (file: FileItem) => void }) {
  const byName = useCapability('findFiles')
  const byContent = useCapability('contentSearch')
  const [text, setText] = useState('')
  const [submitted, setSubmitted] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [state, setState] = useState<State>({ status: 'idle' })
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const q = submitted.trim()
    if (!q) { setState({ status: 'idle' }); return }
    let stale = false
    setState({ status: 'loading' })
    const nameP: Promise<Result<FileMatch[]> | null> = byName === 'available' || byName === 'simulated'
      ? explorer.findFiles({ name: q, limit: 20 }) : Promise.resolve(null)
    const contentP: Promise<Result<ContentHit[]> | null> = byContent === 'available' || byContent === 'simulated'
      ? explorer.searchContents({ query: q, limit: 20 }) : Promise.resolve(null)
    Promise.all([nameP, contentP]).then(([n, c]) => {
      if (stale) return
      const failed = [n, c].find(r => r && !r.ok)
      if (failed && !failed.ok) { setState({ status: 'error', error: failed.error }); return }
      const rows = new Map<string, Row>()
      if (n && n.ok) for (const m of n.data) rows.set(m.file.id, { file: m.file, why: m.match === 'exact' ? 'name match' : 'similar name' })
      if (c && c.ok) for (const h of c.data) {
        const prev = rows.get(h.file.id)
        const why = h.matchedIn === 'name' ? 'name match' : `matched in ${h.matchedIn}`
        rows.set(h.file.id, { file: h.file, why: prev && prev.why !== why ? `${prev.why} · ${why}` : why, snippet: h.snippet })
      }
      setState({ status: 'ok', rows: [...rows.values()] })
    }, () => { if (!stale) setState({ status: 'error', error: { code: 'unknown', message: 'Something went wrong.' } }) })
    return () => { stale = true }
  }, [submitted, attempt, byName, byContent])

  useEffect(() => {
    const onDown = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false) }
    window.addEventListener('pointerdown', onDown)
    return () => window.removeEventListener('pointerdown', onDown)
  }, [])

  return (
    <div ref={box} className="relative min-w-[180px] max-w-[420px] flex-1" onPointerDown={e => e.stopPropagation()}>
      <form role="search" onSubmit={e => { e.preventDefault(); setSubmitted(text); setOpen(true) }}>
        <input
          value={text} onChange={e => setText(e.target.value)} onFocus={() => state.status !== 'idle' && setOpen(true)}
          onKeyDown={e => { if (e.key === 'Escape') setOpen(false) }}
          placeholder="Search files by name or content…" aria-label="Search files"
          className="w-full rounded-full px-3 py-0.5 text-xs font-semibold outline-none" style={parchment}
        />
      </form>
      {open && state.status !== 'idle' && (
        <div className="absolute left-0 top-full z-50 mt-1 max-h-[60vh] w-[min(440px,92vw)] overflow-y-auto rounded-xl p-2 shadow-2xl" style={parchment} aria-live="polite">
          {state.status === 'loading' && (
            <div className="animate-pulse space-y-2 p-1" aria-busy="true" aria-label="Searching">
              {[90, 70, 80].map((w, i) => <div key={i} className="h-8 rounded-lg bg-[#c9a766]/45" style={{ width: `${w}%` }} />)}
            </div>
          )}
          {state.status === 'error' && <ErrorNotice error={state.error} onRetry={() => setAttempt(a => a + 1)} compact />}
          {state.status === 'ok' && state.rows.length === 0 && <div className="p-2 text-xs font-semibold">No matches for “{submitted.trim()}”.</div>}
          {state.status === 'ok' && state.rows.length > 0 && (
            <ul className="space-y-1">
              {state.rows.map(r => (
                <li key={r.file.id}>
                  <button
                    onClick={() => { setOpen(false); onPick(r.file) }}
                    className="w-full rounded-lg px-2 py-1 text-left text-xs hover:bg-[#00000012] focus-visible:bg-[#00000012] focus-visible:outline-none"
                  >
                    <div className="truncate font-bold">{r.file.name}</div>
                    <div className="truncate opacity-75">{r.file.path}</div>
                    <div className="opacity-75">{formatSize(r.file.sizeBytes)} · {formatDate(r.file.modifiedAt)} · {r.why}</div>
                    {r.snippet && <div className="mt-0.5 italic">“{r.snippet}”</div>}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  )
}
