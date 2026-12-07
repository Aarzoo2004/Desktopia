import { useEffect, useId, useRef, useState } from 'react'
import '@fontsource/barlow-semi-condensed/400.css'
import '@fontsource/barlow-semi-condensed/500.css'
import '@fontsource/barlow-semi-condensed/600.css'
import '@fontsource/barlow-semi-condensed/700.css'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { AI_ANSWER_LABEL, MAX_MESSAGE_CHARS, type ChatClient, type ChatError } from '../chat/ChatClient'
import { renderMarkdown } from '../chat/markdown'
import { useChatSession } from '../chat/useChatSession'
import type { ChatMode } from '../chat/chatProvider'

const SPRING = { type: 'spring', stiffness: 320, damping: 22 } as const
const MASCOT = '/assets/web/mascot.png'
const FONT = '"Barlow Semi Condensed", "Roboto Condensed", "Arial Narrow", system-ui, sans-serif'
const TITLE = '#f1ece4'
const TEXT = '#e9e4dc'
const MUTED = 'rgba(233,228,220,0.62)'
const LINE = 'rgba(255,255,255,0.1)'

const STATUS: Record<ChatMode, string> = {
  mock: 'Sample answers · simulation, no real files change',
  live: 'Live · read-only index',
  not_connected: 'Not connected yet',
}

const SUGGESTIONS: Record<ChatMode, string[]> = {
  mock: ['Summarize this folder', 'Clean up duplicates', 'Move all PDFs to Library'],
  live: ['What takes the most space?', 'Find my biggest videos', 'What have I not used in a year?'],
  not_connected: [],
}

const DEMO_SUGGESTIONS = ['Which drives do I have?', 'What are my biggest files?', 'Do I have old installers?', 'Delete my installers']

interface Props {
  client: ChatClient
  mode: ChatMode
  /** answers come from a local dev stand-in, not the real service */
  fixture?: boolean
  /** demo mode: canned answers about a fictional PC */
  demo?: boolean
  /** px from the top where the panel starts (below the planet's index board); default leaves room for the village controls */
  top?: number
  /** the guide in the village mirrors the conversation in its speech bubble */
  hooks?: { onThinking?: () => void; onReply?: (t: string) => void; onError?: (t: string, k: ChatError['kind']) => void; onIdle?: () => void }
}

/** The existing eggplant mascot, cropped to a circle with a soft light ring. */
function Avatar({ size }: { size: number }) {
  return (
    <span aria-hidden className="relative grid shrink-0 place-items-center overflow-hidden rounded-full" style={{ width: size, height: size, background: 'radial-gradient(circle at 50% 35%, rgba(255,255,255,0.32), rgba(150,170,210,0.22))', boxShadow: '0 0 0 2px rgba(255,255,255,0.3), 0 2px 6px rgba(0,0,0,0.35)' }}>
      <img src={MASCOT} alt="" draggable={false} className="select-none object-cover" style={{ width: '128%', height: '128%', objectPosition: '50% 38%' }} />
    </span>
  )
}

/**
 * Floating chat, laid out like the reference: a frosted-glass panel at the top-right (it blurs the globe behind it) and a
 * round launcher at the bottom-right. Only the panel and the launcher take pointer events.
 */
export function ChatOverlay({ client, mode, fixture, demo, hooks, top = 72 }: Props) {
  const reduce = useReducedMotion()
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const { messages, busy, send, retry, cancel, clear } = useChatSession(client, hooks)
  const inputRef = useRef<HTMLInputElement>(null)
  const launcherRef = useRef<HTMLButtonElement>(null)
  const logRef = useRef<HTMLDivElement>(null)
  const titleId = useId()
  const connected = mode !== 'not_connected'

  useEffect(() => { if (open) inputRef.current?.focus() }, [open])
  useEffect(() => {
    const el = logRef.current
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: reduce ? 'auto' : 'smooth' })
  }, [messages, busy, open, reduce])
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); launcherRef.current?.focus() } }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  const submit = (value: string) => {
    if (!connected || busy) return
    if (send(value)) setText('')
  }
  const close = () => { setOpen(false); launcherRef.current?.focus() }

  return (
    <>
      <AnimatePresence>
        {open && (
          <motion.section
            role="dialog" aria-modal="false" aria-labelledby={titleId}
            className="absolute z-40 flex flex-col overflow-hidden"
            style={{
              right: '2.5%', top, width: 'min(380px, calc(100% - 2rem))',
              height: `min(860px, calc(100% - ${top + 80}px))`,
              borderRadius: 0, fontFamily: FONT, color: TEXT,
              background: 'rgba(24,30,46,0.6)',
              backdropFilter: 'blur(22px) saturate(1.1)', WebkitBackdropFilter: 'blur(22px) saturate(1.1)',
              border: '1px solid rgba(255,255,255,0.12)',
              boxShadow: '0 18px 48px rgba(0,0,0,0.38), inset 0 1px 0 rgba(255,255,255,0.06)',
            }}
            initial={reduce ? { opacity: 0 } : { opacity: 0, y: 16, scale: 0.97 }}
            animate={reduce ? { opacity: 1 } : { opacity: 1, y: 0, scale: 1 }}
            exit={reduce ? { opacity: 0 } : { opacity: 0, y: 10, scale: 0.98 }}
            transition={reduce ? { duration: 0.12 } : SPRING}
            onPointerDown={e => e.stopPropagation()}
            onWheel={e => e.stopPropagation()}
          >
            <header className="flex shrink-0 items-center justify-between px-5" style={{ height: 62, borderBottom: `1px solid ${LINE}` }}>
              <h2 id={titleId} className="text-[24px] font-bold leading-none" style={{ color: TITLE }}>Storage Assistant</h2>
              <button type="button" onClick={close} aria-label="Close assistant" className="grid h-9 w-9 place-items-center hover:bg-white/20 focus-visible:outline focus-visible:outline-2 focus-visible:outline-white/70" style={{ background: 'rgba(255,255,255,0.1)', color: TITLE }}>
                <svg aria-hidden width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"><path d="M2 2l10 10M12 2 2 12" /></svg>
              </button>
            </header>

            <div ref={logRef} role="log" aria-live="polite" aria-relevant="additions" className="flex min-h-0 flex-1 flex-col gap-7 overflow-y-auto px-5 pb-3 pt-5 text-[17px] leading-[1.42]" style={{ scrollbarWidth: 'thin', scrollbarColor: 'rgba(255,255,255,0.25) transparent' }}>
              {messages.length === 0 && (
                <Msg who="Mario" avatar>
                  {connected
                    ? 'Hi! I can answer questions about your folders and files. I only read an index snapshot, so I can never change anything.'
                    : 'The chat is not connected yet. Your files and the globe work as usual; answers will appear here once the chat is connected.'}
                </Msg>
              )}
              {messages.length === 0 && connected && (demo ? DEMO_SUGGESTIONS : SUGGESTIONS[mode]).length > 0 && (
                <div className="flex flex-wrap gap-2 pl-[46px]">
                  {(demo ? DEMO_SUGGESTIONS : SUGGESTIONS[mode]).map(s => (
                    <button key={s} type="button" disabled={busy} onClick={() => submit(s)} className="px-3 py-1 text-[14px] font-medium disabled:opacity-50" style={{ background: 'rgba(255,255,255,0.08)', border: '1px solid rgba(255,255,255,0.25)', color: TEXT }}>{s}</button>
                  ))}
                </div>
              )}
              {messages.map(m => m.role === 'user' ? (
                <Msg key={m.id} who="User">{m.text}</Msg>
              ) : m.role === 'assistant' ? (
                <Msg key={m.id} who="Mario" avatar>{renderMarkdown(m.text)}</Msg>
              ) : (
                <Msg key={m.id} who="Mario" avatar>
                  <span>{m.text}</span>
                  {m.retryText && <RetryButton disabled={busy} after={m.retryAfterSeconds} onClick={() => retry(m.retryText!)} />}
                </Msg>
              ))}
              {busy && (
                <Msg who="Mario" avatar>
                  <span role="status" className="flex items-center gap-2" style={{ color: MUTED }}>
                    <span aria-hidden className="flex gap-1">{[0, 1, 2].map(i => <span key={i} className="h-1.5 w-1.5 rounded-full bg-current motion-safe:animate-bounce" style={{ animationDelay: `${i * 120}ms` }} />)}</span>
                    Thinking…
                    <button type="button" onClick={cancel} className="ml-1 px-3 py-0.5 text-[14px] font-medium" style={{ background: 'rgba(255,255,255,0.1)', border: '1px solid rgba(255,255,255,0.3)', color: TEXT }}>Stop</button>
                  </span>
                </Msg>
              )}
            </div>

            <form onSubmit={e => { e.preventDefault(); submit(text) }} className="shrink-0 px-5 pt-1" style={{ opacity: connected ? 1 : 0.55 }}>
              <div className="flex items-center pl-4 pr-2" style={{ height: 50, background: 'rgba(255,255,255,0.08)', border: '1.5px solid rgba(255,255,255,0.35)' }}>
                <input
                  ref={inputRef} value={text} onChange={e => setText(e.target.value)}
                  disabled={!connected} aria-label="Ask Mario about your files" placeholder={connected ? 'Ask Mario…' : 'Chat is not connected yet'}
                  maxLength={MAX_MESSAGE_CHARS} autoComplete="off"
                  className="min-w-0 flex-1 bg-transparent text-[18px] outline-none placeholder:text-[rgba(233,228,220,0.55)]"
                  style={{ color: TITLE, fontFamily: FONT }}
                />
                <button type="submit" disabled={!connected || busy || !text.trim()} aria-label="Send message" className="grid h-9 w-9 shrink-0 place-items-center disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-white/70" style={{ color: 'rgba(233,228,220,0.75)' }}>
                  <svg aria-hidden width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round"><path d="M21 3 3 10.5l6.5 2.5L12 20z" /><path d="M21 3 9.5 13" /></svg>
                </button>
              </div>
            </form>
            {text.length >= MAX_MESSAGE_CHARS - 200 && (
              <p role="status" className="shrink-0 px-6 pt-1 text-right text-[12px]" style={{ color: text.length >= MAX_MESSAGE_CHARS ? '#f3b4a8' : MUTED }}>{text.length} / {MAX_MESSAGE_CHARS}{text.length >= MAX_MESSAGE_CHARS ? ' · limit reached' : ''}</p>
            )}
            <p className="flex shrink-0 items-center justify-between gap-2 px-6 pb-3 pt-2 text-[12px] leading-tight" style={{ color: MUTED }}>
              <span>{demo ? 'Demo · canned answers about a fictional PC' : fixture ? 'Live · dev stand-in' : STATUS[mode]}{mode === 'live' && !demo ? ` · ${AI_ANSWER_LABEL}` : ''}</span>
              {messages.length > 0 && <button type="button" onClick={clear} className="shrink-0 underline decoration-white/30 underline-offset-2 hover:text-white">New chat</button>}
            </p>
          </motion.section>
        )}
      </AnimatePresence>

      <motion.button
        ref={launcherRef} type="button"
        aria-label={open ? 'Close Storage Assistant' : 'Open Storage Assistant'} aria-expanded={open}
        onClick={() => setOpen(o => !o)}
        onPointerDown={e => e.stopPropagation()}
        whileHover={reduce ? undefined : { y: -3, scale: 1.05 }} whileTap={reduce ? undefined : { scale: 0.96 }} transition={SPRING}
        className="absolute z-40 grid place-items-center overflow-hidden rounded-full focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/80"
        style={{
          right: '2.5%', bottom: '3.5%', width: 48, height: 48,
          background: 'radial-gradient(circle at 50% 30%, rgba(190,225,255,0.55), rgba(70,110,170,0.5))',
          border: '2px solid rgba(190,225,255,0.7)', boxShadow: '0 8px 22px rgba(0,0,0,0.4), 0 0 18px rgba(120,190,255,0.35)',
        }}
      >
        <img src={MASCOT} alt="" draggable={false} className="select-none object-cover" style={{ width: '122%', height: '122%', objectPosition: '50% 38%' }} />
        {busy && !open && <span aria-hidden className="absolute right-0 top-0 h-3 w-3 rounded-full border-2 border-white/80 bg-[#e0a21e] motion-safe:animate-pulse" />}
      </motion.button>
    </>
  )
}

/** One message: bold speaker label, then the text. No bubble. Assistant messages carry the round avatar; the user's text lines up with theirs. */
function Msg({ who, avatar, children }: { who: 'Mario' | 'User'; avatar?: boolean; children: React.ReactNode }) {
  return (
    <div className="flex items-start gap-3">
      {avatar ? <Avatar size={34} /> : <span aria-hidden className="w-[34px] shrink-0" />}
      <div className="min-w-0 flex-1">
        <div className="text-[19px] font-bold leading-tight" style={{ color: TITLE }}>{who}</div>
        <div className="break-words" style={{ color: TEXT, whiteSpace: typeof children === 'string' ? 'pre-wrap' : undefined }}>{children}</div>
      </div>
    </div>
  )
}

/** Retry as a small pill. After a "busy" or rate-limit answer it counts down the seconds the server asked for. */
function RetryButton({ onClick, disabled, after }: { onClick: () => void; disabled: boolean; after?: number }) {
  const [left, setLeft] = useState(after ?? 0)
  useEffect(() => {
    if (left <= 0) return
    const t = window.setTimeout(() => setLeft(l => l - 1), 1000)
    return () => window.clearTimeout(t)
  }, [left])
  const waiting = left > 0
  return (
    <button type="button" disabled={disabled || waiting} onClick={onClick} className="mt-2 block px-4 py-1 text-[14px] font-semibold disabled:opacity-60" style={{ background: 'rgba(255,255,255,0.1)', border: '1px solid rgba(255,255,255,0.35)', color: TITLE }}>
      {waiting ? `Retry in ${left}s` : 'Retry'}
    </button>
  )
}
