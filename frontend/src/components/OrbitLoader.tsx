import { useEffect, useId, useRef } from 'react'
import { createPortal } from 'react-dom'
import { useReducedMotion } from 'motion/react'
import { cleanPercent, orbitAngle, orbitLayout } from '../utils/orbit'

const MASCOT = '/assets/web/mascot.png'

export type OrbitState =
  | { status: 'idle' }
  | { status: 'running'; /** real progress 0..100; leave out when the operation cannot report it */ percent?: number | null; message: string; detail?: string; onCancel?: () => void }
  | { status: 'done'; message?: string }
  | { status: 'error'; message: string; detail?: string; onRetry?: () => void; onClose: () => void }

const parchment = { background: 'linear-gradient(#fffaf0, #f6e7c2)', border: '2px solid #c9a766', color: '#4a3417', boxShadow: '0 8px 20px rgba(20,30,50,0.35)' }
const btn = { background: 'linear-gradient(#b98652, #96673a)', border: '2px solid #6b4423' }
const btnLight = { background: '#fffaf0', border: '2px solid #c9a766' }
const SPIN = 'orbit-spin 3.2s linear infinite'
const EASE = 'cubic-bezier(.22,.8,.3,1)'

/** The globe, still and in its default view: the ocean and the two drive continents of the planet, drawn small. */
function MiniGlobe({ pct }: { pct: number }) {
  return (
    <div aria-hidden className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-full"
      style={{ width: `${pct}%`, height: `${pct}%`, background: 'radial-gradient(circle at 35% 30%, #a9d4f7 0%, #6aa6e2 55%, #3f78b8 100%)', boxShadow: 'inset -10px -12px 22px rgba(10,30,70,0.45), 0 0 0 2px rgba(255,255,255,0.25), 0 6px 18px rgba(0,0,0,0.4)' }}>
      <svg viewBox="0 0 100 100" className="h-full w-full">
        <path d="M24 22c8-7 20-7 26 0 5 7 1 16 6 23-4 12-6 22-16 24-9-6-17-16-18-26 0-8-2-14 2-21z" fill="#d98ba0" stroke="#f3c9d4" strokeWidth="1.4" />
        <path d="M58 52c9-6 21-3 25 5 3 9-3 19-12 23-10 2-17-6-17-14 0-6 1-10 4-14z" fill="#c9a569" stroke="#ecd9ab" strokeWidth="1.4" />
      </svg>
      <div className="absolute inset-0 rounded-full" style={{ background: 'radial-gradient(circle at 30% 25%, rgba(255,255,255,0.35), transparent 45%)' }} />
    </div>
  )
}

/**
 * Progress loader: the globe stands still in the middle and the mascot circles it. With a real percentage the
 * mascot and the ring follow it exactly (0% at the top, 100% after one full circle). Without one the orbit is
 * indeterminate and only the status message says what is happening; no percentage is shown unless it was reported.
 * While it is up the app underneath stays visible but inert (no clicks, keys or navigation).
 */
export function OrbitLoader({ state }: { state: OrbitState }) {
  const reduce = useReducedMotion()
  const titleId = useId()
  const active = state.status !== 'idle'
  const panelRef = useRef<HTMLDivElement>(null)

  // Lock the app: everything outside the loader becomes inert while it is up.
  useEffect(() => {
    if (!active) return
    const root = document.getElementById('root')
    const before = document.activeElement as HTMLElement | null
    root?.setAttribute('inert', '')
    root?.setAttribute('aria-hidden', 'true')
    return () => {
      root?.removeAttribute('inert')
      root?.removeAttribute('aria-hidden')
      before?.focus?.()
    }
  }, [active])
  // Move keyboard focus into the loader (onto its action button when it has one).
  useEffect(() => {
    if (!active) return
    const el = panelRef.current?.querySelector<HTMLElement>('button') ?? panelRef.current
    el?.focus()
  }, [active, state.status])

  if (state.status === 'idle') return null

  const running = state.status === 'running'
  const pct = running ? cleanPercent(state.percent) : state.status === 'done' ? 100 : null
  const determinate = pct != null
  const D = 300
  const L = orbitLayout(D)
  const angle = determinate ? orbitAngle(pct) : 0
  const spin = running && !determinate && !reduce
  const message = state.status === 'done' ? (state.message ?? 'All done') : state.message
  const move = determinate && !reduce ? `transform 450ms ${EASE}` : undefined
  const mascotPct = (L.mascot / D) * 100

  return createPortal(
    <div className="fixed inset-0 z-[90] grid place-items-center p-3" style={{ background: 'rgba(5,15,30,0.55)', backdropFilter: 'blur(2px)' }}
      onPointerDown={e => e.stopPropagation()} onKeyDown={e => { if (e.key === 'Escape' && state.status === 'error') state.onClose() }}>
      <div ref={panelRef} tabIndex={-1} role={state.status === 'error' ? 'alertdialog' : 'dialog'} aria-modal="true" aria-labelledby={titleId} aria-busy={running}
        className="flex max-h-[94vh] w-[min(380px,94vw)] flex-col items-center overflow-y-auto overflow-x-hidden rounded-2xl p-4 outline-none" style={parchment}>
        {/* stage: a square that scales with the screen; everything inside is laid out in percent of it */}
        <div className="relative aspect-square w-[min(300px,70vw,48vh)] overflow-hidden">
          <svg viewBox={`0 0 ${D} ${D}`} className="absolute inset-0 h-full w-full" aria-hidden>
            <circle cx={D / 2} cy={D / 2} r={L.ring} fill="none" stroke="rgba(74,52,23,0.18)" strokeWidth="5" />
            {determinate && (
              <circle cx={D / 2} cy={D / 2} r={L.ring} fill="none" stroke={state.status === 'done' ? '#4c8c4a' : '#b98652'} strokeWidth="5" strokeLinecap="round"
                pathLength={100} strokeDasharray="100" strokeDashoffset={100 - pct} transform={`rotate(-90 ${D / 2} ${D / 2})`} style={{ transition: reduce ? undefined : `stroke-dashoffset 450ms ${EASE}` }} />
            )}
            {running && !determinate && (
              <g style={spin ? { transformOrigin: '50% 50%', animation: SPIN } : undefined}>
                <circle cx={D / 2} cy={D / 2} r={L.ring} fill="none" stroke="#b98652" strokeWidth="5" strokeLinecap="round" pathLength={100} strokeDasharray="22 78" transform={`rotate(-90 ${D / 2} ${D / 2})`} />
              </g>
            )}
          </svg>
          <MiniGlobe pct={(L.globe / D) * 100} />
          {/* the mascot rides a rotating arm and is counter-rotated so it stays upright; it is always inside the stage */}
          <div aria-hidden className="absolute inset-0" style={{ transform: `rotate(${angle}deg)`, transition: move, ...(spin ? { animation: SPIN } : {}) }}>
            <div className="absolute left-1/2 -translate-x-1/2 overflow-hidden rounded-full"
              style={{ top: `${((D / 2 - L.ring - L.mascot / 2) / D) * 100}%`, width: `${mascotPct}%`, aspectRatio: '1', background: 'radial-gradient(circle at 50% 35%, #fffaf0, #e8d4a8)', boxShadow: '0 0 0 2px #c9a766, 0 3px 8px rgba(0,0,0,0.35)',
                transform: `rotate(${-angle}deg)`, transition: move, ...(spin ? { animation: `${SPIN} reverse` } : {}) }}>
              <img src={MASCOT} alt="" draggable={false} className="select-none object-cover" style={{ width: '128%', height: '128%', marginLeft: '-14%', marginTop: '-4%', objectPosition: '50% 38%' }} />
            </div>
          </div>
        </div>

        <div id={titleId} className="mt-2 text-center text-base font-bold" role={state.status === 'error' ? undefined : 'status'} aria-live="polite">{message}</div>
        {determinate && running && <div className="text-sm font-bold tabular-nums">{Math.round(pct)}%</div>}
        {'detail' in state && state.detail && <div className="mt-0.5 max-w-full break-words text-center text-xs opacity-75">{state.detail}</div>}
        {running && <div className="mt-0.5 text-center text-xs opacity-70">{determinate ? 'The app is paused until this finishes.' : 'This can take a while. The app is paused until it finishes.'}</div>}

        {state.status === 'error' && (
          <div className="mt-3 flex gap-2">
            {state.onRetry && <button onClick={state.onRetry} className="rounded-full px-4 py-1.5 font-bold text-white shadow-md" style={btn}>Retry</button>}
            <button onClick={state.onClose} className="rounded-full px-4 py-1.5 font-bold shadow" style={btnLight}>Close</button>
          </div>
        )}
        {running && state.onCancel && <button onClick={state.onCancel} className="mt-3 rounded-full px-4 py-1.5 text-sm font-bold shadow" style={btnLight}>Cancel</button>}
      </div>
      <style>{'@keyframes orbit-spin{to{transform:rotate(360deg)}}'}</style>
    </div>,
    document.body,
  )
}
