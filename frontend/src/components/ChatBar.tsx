import { useState } from 'react'
import { motion, useReducedMotion } from 'motion/react'
import type { AssistantStatus, Phase } from '../state/useAssistant'

const SPRING = { type: 'spring', stiffness: 320, damping: 22 } as const
const parchment = { background: 'linear-gradient(#fbf1d6, #f1e0b4)', border: '2px solid #c9a766', color: '#4a3417' }

const DOT: Record<Phase, { color: string; icon: string }> = {
  idle: { color: '#8aa66a', icon: '●' },
  thinking: { color: '#e0a21e', icon: '…' },
  moving: { color: '#4f8fd0', icon: '➜' },
  delivering: { color: '#e0891e', icon: '✦' },
  finished: { color: '#4f9a5b', icon: '✓' },
  error: { color: '#c2504a', icon: '!' },
}

const SUGGESTIONS = ['Move all PDFs to Library', 'Clean up duplicates', 'Summarize this folder']
const LIVE_SUGGESTIONS = ['What takes the most space?', 'Find my biggest videos', 'What have I not used in a year?']

interface Props {
  status: AssistantStatus
  busy: boolean
  onSubmit: (text: string) => void
  onStop: () => void
  /** live mode: questions to an AI that reads an index snapshot; it cannot move or delete anything */
  live?: boolean
}

/** Floating storybook chat bar. Commands are interpreted as mock organization requests. */
export function ChatBar({ status, busy, onSubmit, onStop, live }: Props) {
  const [text, setText] = useState('')
  const reduce = useReducedMotion()
  const dot = DOT[status.phase]
  const submit = (value: string) => {
    const v = value.trim()
    if (!v) return
    onSubmit(v)
    setText('')
  }

  return (
    <motion.div
      className="absolute bottom-4 left-1/2 z-30 w-[min(660px,calc(100%-2rem))] -translate-x-1/2"
      initial={reduce ? false : { y: 40, opacity: 0 }} animate={{ y: 0, opacity: 1 }} transition={SPRING}
      onPointerDown={e => e.stopPropagation()}
    >
      <div className="mb-1.5 flex flex-wrap items-center gap-2 px-1">
        <div
          role="status" aria-live="polite"
          className="flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-bold shadow-md"
          style={parchment}
        >
          <span aria-hidden className={status.phase === 'thinking' || status.phase === 'delivering' ? 'motion-safe:animate-pulse' : ''} style={{ color: dot.color }}>{dot.icon}</span>
          <span>Guide: {status.label}</span>
        </div>
        <span className="rounded-full bg-white/70 px-2 py-0.5 text-[11px]" style={{ color: '#4a3417' }}>{live ? 'Read-only · answers from an index snapshot' : 'Simulation mode · no real files change'}</span>
        <div className="ml-auto hidden gap-1.5 sm:flex">
          {(live ? LIVE_SUGGESTIONS : SUGGESTIONS).map(s => (
            <button key={s} onClick={() => submit(s)} className="rounded-full px-2.5 py-0.5 text-[11px] font-semibold shadow" style={parchment}>{s}</button>
          ))}
        </div>
      </div>
      <form
        onSubmit={e => { e.preventDefault(); submit(text) }}
        className="flex items-center gap-2 rounded-2xl p-2"
        style={{ background: 'linear-gradient(#c8935a, #a9763f)', border: '3px solid #7d5430', boxShadow: '0 6px 0 #6b4423, 0 12px 20px rgba(0,0,0,0.25)' }}
      >
        <input
          value={text} onChange={e => setText(e.target.value)}
          aria-label={live ? 'Ask the guide about your files' : 'Tell the guide what to organize'}
          placeholder={live ? 'Ask the guide: "What takes the most space?"' : 'Ask the guide: "Move all PDFs to Library"'}
          className="min-w-0 flex-1 rounded-xl px-3 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-[#e08a1e]"
          style={{ ...parchment, boxShadow: 'inset 0 2px 4px rgba(120,90,40,0.25)' }}
        />
        {busy && (
          <button type="button" onClick={onStop} className="rounded-xl px-3 py-2 text-sm font-bold" style={{ background: 'linear-gradient(#e8a094, #cf7466)', border: '2px solid #a4473a', color: '#4d1710' }}>
            Stop
          </button>
        )}
        <button type="submit" disabled={!text.trim()} className="rounded-xl px-4 py-2 text-sm font-bold disabled:opacity-50" style={parchment}>
          Send
        </button>
      </form>
      <div className="mt-1.5 text-center">
        <span className="rounded-full bg-white/60 px-2.5 py-0.5 text-[11px]" style={{ color: '#4a3417' }}>
          Drag to pan · scroll to zoom · hover a house to meet the guide · click to peek inside · double-click to enter
        </span>
      </div>
    </motion.div>
  )
}
