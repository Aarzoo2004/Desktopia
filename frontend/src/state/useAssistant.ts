import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import type { FolderView, FileItem } from '../data/types'
import type { ActorsHandle, BubbleInfo } from '../components/VillageActors'
import type { MascotMood } from '../components/MascotGuide'
import type { useMockFileOps } from './useMockFileOps'
import { duplicateKey, matchesKinds, parseCommand } from '../utils/commandParser'
import { folderFacts, folderSummary } from '../utils/summary'
import { AI_ANSWER_LABEL, chatErrorText, type ChatClient } from '../chat/ChatClient'

export type Phase = 'idle' | 'thinking' | 'moving' | 'delivering' | 'finished' | 'error'
export interface AssistantStatus { phase: Phase; label: string }
export interface Arrival { folderId: string; key: number; text: string }

type Ops = ReturnType<typeof useMockFileOps>
const IDLE: AssistantStatus = { phase: 'idle', label: 'Ready' }
const SIM = 'Simulation: no real files are touched'
const sleep = (ms: number) => new Promise<void>(r => window.setTimeout(r, ms))
const plural = (n: number, word: string) => `${n} ${word}`
/** "3 PDFs" / "1 PDF": drop the trailing s of a plural label when n is 1 */
const nounFor = (n: number, label: string) => `${n} ${n === 1 ? label.replace(/s$/, '') : label}`

interface Args {
  /** folders of the current village, with simulated counts already applied */
  folders: FolderView[]
  current: FolderView
  ops: Ops
  actorsRef: RefObject<ActorsHandle | null>
  /** live mode: typed questions go to this AI client; the simulated organising commands are not used */
  chat?: ChatClient
}

/**
 * The guide's brain. Everything it does is a SIMULATION on mock data: it walks the mascot,
 * sends a parcel, and updates mock state. It never claims a real file moved.
 */
export function useAssistant({ folders, current, ops, actorsRef, chat }: Args) {
  const [status, setStatus] = useState<AssistantStatus>(IDLE)
  const [bubble, setBubble] = useState<BubbleInfo | null>(null)
  const [arrival, setArrival] = useState<Arrival | null>(null)
  const [busy, setBusy] = useState(false)

  // Latest values for use inside long-running async flows.
  const latest = useRef({ folders, current, ops })
  latest.current = { folders, current, ops }
  const runToken = useRef(0)
  const hoverToken = useRef(0)
  const busyRef = useRef(false)
  const hoveredId = useRef<string | null>(null)
  const hoverTimer = useRef<number | undefined>(undefined)
  const hideTimer = useRef<number | undefined>(undefined)
  const arrivalKey = useRef(0)
  const sessionId = useRef<string | undefined>(undefined)
  const live = !!chat

  const setBusyBoth = (b: boolean) => { busyRef.current = b; setBusy(b) }

  const reset = useCallback(() => {
    runToken.current++
    hoverToken.current++
    window.clearTimeout(hoverTimer.current)
    window.clearTimeout(hideTimer.current)
    actorsRef.current?.cancel()
    busyRef.current = false
    setBusy(false)
    setBubble(null)
    setArrival(null)
    setStatus(IDLE)
  }, [actorsRef])

  useEffect(() => () => { window.clearTimeout(hoverTimer.current); window.clearTimeout(hideTimer.current) }, [])

  const stop = useCallback(() => {
    runToken.current++
    actorsRef.current?.cancel()
    busyRef.current = false
    setBusy(false)
    setStatus({ phase: 'idle', label: 'Stopped' })
    setBubble({ text: 'Okay, I stopped. Nothing else will happen.', footer: live ? undefined : SIM })
  }, [actorsRef, live])

  const hover = useCallback((folder: FolderView | null) => {
    window.clearTimeout(hoverTimer.current)
    window.clearTimeout(hideTimer.current)
    hoveredId.current = folder?.id ?? null
    if (busyRef.current) return
    if (!folder) {
      hideTimer.current = window.setTimeout(() => {
        if (busyRef.current) return
        setBubble(null)
        setStatus(IDLE)
      }, 2400)
      return
    }
    hoverTimer.current = window.setTimeout(async () => {
      const actors = actorsRef.current
      if (busyRef.current || !actors) return
      const t = ++hoverToken.current
      setBubble(null)
      setStatus({ phase: 'moving', label: `Walking to ${folder.name}` })
      const arrived = await actors.walkTo(folder.id)
      if (!arrived || t !== hoverToken.current || busyRef.current) return
      if (hoveredId.current !== folder.id) { setStatus(IDLE); return }
      const f = latest.current.folders.find(x => x.id === folder.id) ?? folder
      setStatus({ phase: 'idle', label: `Telling you about ${folder.name}` })
      setBubble(live
        ? { text: folderFacts(f), footer: 'Facts from the index' }
        : { text: folderSummary(f, latest.current.ops.visibleFiles(f)), footer: 'Simulated summary from mock data' })
    }, 140)
  }, [actorsRef, live])

  // The chat panel owns sending; in live mode it mirrors its progress into the guide's speech bubble through these.
  const showThinking = useCallback(() => {
    window.clearTimeout(hoverTimer.current); window.clearTimeout(hideTimer.current); actorsRef.current?.cancel()
    setBusyBoth(true); setArrival(null)
    setStatus({ phase: 'thinking', label: 'Thinking…' })
    setBubble({ text: 'Looking through the index…', footer: AI_ANSWER_LABEL })
  }, [actorsRef])
  const showReply = useCallback((text: string) => {
    setBusyBoth(false); setStatus({ phase: 'finished', label: 'Answered' }); setBubble({ text, footer: AI_ANSWER_LABEL })
  }, [])
  const showError = useCallback((text: string, rateLimited: boolean) => {
    setBusyBoth(false); setStatus({ phase: 'error', label: rateLimited ? 'Resting' : 'Could not answer' }); setBubble({ text })
  }, [])
  const showIdle = useCallback(() => { setBusyBoth(false); setStatus(IDLE); setBubble(null) }, [])

  /** text of the last bubble a simulated run finished with (so the chat panel can show it too) */
  const lastText = useRef<string | null>(null)

  const run = useCallback(async (text: string): Promise<string | null> => {
    lastText.current = null
    await runInner(text)
    return lastText.current
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [actorsRef, chat])

  const runInner = useCallback(async (text: string) => {
    const actors = actorsRef.current
    if (!actors) return
    const token = ++runToken.current
    const alive = () => runToken.current === token
    if (chat) {
      // live: ask the AI. Nothing is simulated; it answers from an index snapshot and cannot change files.
      window.clearTimeout(hoverTimer.current); window.clearTimeout(hideTimer.current); actors.cancel()
      setBusyBoth(true); setArrival(null)
      setStatus({ phase: 'thinking', label: 'Thinking…' })
      setBubble({ text: 'Looking through the index…', footer: AI_ANSWER_LABEL })
      const r = await chat.send(text, sessionId.current).catch(() => null)
      if (!alive()) return
      setBusyBoth(false)
      if (r && r.ok) { sessionId.current = r.sessionId; setStatus({ phase: 'finished', label: 'Answered' }); setBubble({ text: r.output, footer: AI_ANSWER_LABEL }); return }
      const err = r && !r.ok ? r.error : { kind: 'temporarily_unavailable' as const, message: 'The guide did not answer.' }
      setStatus({ phase: 'error', label: err.kind === 'rate_limited' ? 'Resting' : 'Could not answer' })
      setBubble({ text: chatErrorText(err), footer: err.kind === 'temporarily_unavailable' ? 'Send your question again to retry' : undefined })
      return
    }
    window.clearTimeout(hoverTimer.current)
    window.clearTimeout(hideTimer.current)
    actors.cancel()
    setBusyBoth(true)
    setArrival(null)
    setStatus({ phase: 'thinking', label: 'Thinking…' })
    setBubble({ text: 'Hmm, let me think about that…', footer: SIM })
    await sleep(750)
    if (!alive()) return

    const { folders: fs, current: cur, ops: o } = latest.current
    const intent = parseCommand(text, fs)
    const finish = (s: AssistantStatus, b: BubbleInfo) => { lastText.current = b.text; setStatus(s); setBubble(b); setBusyBoth(false) }

    if (intent.type === 'error') {
      finish({ phase: 'error', label: 'Did not understand' }, { text: intent.message })
      return
    }

    if (intent.type === 'summarize') {
      const target = intent.folder
      setStatus({ phase: 'moving', label: target ? `Walking to ${target.name}` : 'Heading to the plaza' })
      setBubble(null)
      if (!(await actors.walkTo(target ? target.id : 'plaza')) || !alive()) return
      const f = target ?? cur
      const files = target ? o.visibleFiles(target) : cur.files
      finish({ phase: 'finished', label: 'Finished (simulated summary)' }, { text: folderSummary(f, files), footer: 'Simulated summary from mock data' })
      return
    }

    if (intent.type === 'duplicates') {
      const seen = new Map<string, Array<{ folder: FolderView; file: FileItem }>>()
      for (const f of fs) for (const file of o.visibleFiles(f)) {
        const k = duplicateKey(file.name)
        seen.set(k, [...(seen.get(k) ?? []), { folder: f, file }])
      }
      const bySource = new Map<string, { folder: FolderView; files: FileItem[] }>()
      let total = 0
      for (const [k, group] of seen) {
        if (group.length < 2) continue
        const keep = group.find(g => g.file.name.toLowerCase() === k) ?? group[0]
        for (const g of group) {
          if (g === keep) continue
          const entry = bySource.get(g.folder.id) ?? { folder: g.folder, files: [] }
          entry.files.push(g.file); bySource.set(g.folder.id, entry); total++
        }
      }
      if (total === 0) {
        finish({ phase: 'finished', label: 'Finished (nothing found)' }, { text: 'No duplicate files here. This village is already tidy!', footer: SIM })
        return
      }
      const names = [...bySource.values()].map(s => s.folder.name).join(', ')
      setStatus({ phase: 'moving', label: `Found ${total} duplicate${total === 1 ? '' : 's'}` })
      setBubble({ text: `Plan (simulated): set aside ${plural(total, total === 1 ? 'duplicate' : 'duplicates')} from ${names} in the trash crates.`, footer: SIM })
      await sleep(1100)
      for (const { folder, files } of bySource.values()) {
        if (!alive()) return
        setStatus({ phase: 'moving', label: `Walking to ${folder.name}` })
        if (!(await actors.walkTo(folder.id)) || !alive()) return
        setStatus({ phase: 'delivering', label: `Carrying ${plural(files.length, 'duplicate')} to the plaza` })
        setBubble({ text: `Picking up ${files.map(f => f.name).join(', ')}…`, footer: SIM })
        await Promise.all([actors.sendParcel(folder.id, 'plaza'), actors.walkTo('plaza')])
        if (!alive()) return
        files.forEach(f => latest.current.ops.deleteFile(f.id))
        setArrival({ folderId: folder.id, key: ++arrivalKey.current, text: `−${files.length} duplicate${files.length === 1 ? '' : 's'}` })
        await sleep(800)
      }
      if (!alive()) return
      finish({ phase: 'finished', label: 'Finished (simulation)' }, {
        text: `Done! Set aside ${total} duplicate${total === 1 ? '' : 's'} in the simulated trash crates. Open a house to restore any. No real files were changed.`,
        footer: SIM,
      })
      return
    }

    // move
    const dest = fs.find(f => f.id === intent.destination.id) ?? intent.destination
    const sources = fs
      .filter(f => f.id !== dest.id)
      .map(f => ({ folder: f, files: o.visibleFiles(f).filter(x => matchesKinds(x.name, intent.kinds)) }))
      .filter(s => s.files.length > 0)
    const total = sources.reduce((n, s) => n + s.files.length, 0)
    if (total === 0) {
      finish({ phase: 'finished', label: 'Finished (nothing to move)' }, { text: `I couldn't find any ${intent.label} outside ${dest.name}.`, footer: SIM })
      return
    }
    setStatus({ phase: 'moving', label: `Planning: ${total} ${intent.label} → ${dest.name}` })
    setBubble({ text: `Plan (simulated): move ${total} ${intent.label} from ${sources.map(s => s.folder.name).join(', ')} into ${dest.name}.`, footer: SIM })
    await sleep(1200)
    for (const { folder, files } of sources) {
      if (!alive()) return
      setStatus({ phase: 'moving', label: `Walking to ${folder.name}` })
      setBubble({ text: `Heading to ${folder.name} to pick up ${nounFor(files.length, intent.label)}…`, footer: SIM })
      if (!(await actors.walkTo(folder.id)) || !alive()) return
      setStatus({ phase: 'delivering', label: `Carrying ${nounFor(files.length, intent.label)} to ${dest.name}` })
      setBubble({ text: `Delivering ${nounFor(files.length, intent.label)} to ${dest.name}…`, footer: SIM })
      await Promise.all([actors.sendParcel(folder.id, dest.id), actors.walkTo(dest.id)])
      if (!alive()) return
      latest.current.ops.moveFiles(folder.id, files, dest.id)
      setArrival({ folderId: dest.id, key: ++arrivalKey.current, text: `+${nounFor(files.length, intent.label)}` })
      await sleep(900)
    }
    if (!alive()) return
    finish({ phase: 'finished', label: 'Finished (simulation)' }, {
      text: `Done! Moved ${total} ${intent.label} into ${dest.name}. This was a simulation, so no real files were moved.`,
      footer: SIM,
    })
  }, [actorsRef, chat])

  const mood: MascotMood =
    status.phase === 'thinking' ? 'thinking'
    : status.phase === 'finished' ? 'happy'
    : status.phase === 'error' ? 'oops'
    : bubble ? 'speaking' : 'idle'

  return { status, bubble, mood, arrival, busy, run, stop, hover, reset, showThinking, showReply, showError, showIdle }
}
