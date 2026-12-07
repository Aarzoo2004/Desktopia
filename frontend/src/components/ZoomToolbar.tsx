import type { CSSProperties, ReactNode } from 'react'

const INK = '#e9e4dc'
/** village colours: cream parchment glass with brown ink and a tan edge */
const PARCHMENT = { ink: '#4a3417', bg: 'rgba(251,241,214,0.72)', border: '1px solid rgba(201,167,102,0.95)', shadow: '0 8px 22px rgba(74,52,23,0.28)', tipBg: 'rgba(251,241,214,0.95)', tipBorder: '1px solid rgba(201,167,102,0.95)' }

interface Props {
  onZoomOut: () => void
  onZoomIn: () => void
  onReset: () => void
  /** 'glass' (default, the globe's dark glass) or 'parchment' (the village's cream and brown) */
  tone?: 'glass' | 'parchment'
  /** accessible name of the group */
  label?: string
  /** positioning from the parent (the toolbar itself only draws the pill) */
  style?: CSSProperties
  className?: string
}

function Icon({ children }: { children: ReactNode }) {
  return <svg aria-hidden width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">{children}</svg>
}

function Tool({ label, onClick, children, parchment }: { label: string; onClick: () => void; children: ReactNode; parchment?: boolean }) {
  const ink = parchment ? PARCHMENT.ink : INK
  return (
    <span className="group relative">
      <button
        type="button" onClick={onClick} aria-label={label} title={label}
        className={`grid h-10 w-10 place-items-center rounded-[4px] transition-colors ${parchment ? 'hover:bg-black/10 active:bg-black/15' : 'hover:bg-white/10 active:bg-white/15'} focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-white/80`}
        style={{ color: ink }}
      >
        <Icon>{children}</Icon>
      </button>
      {/* tooltip: a small dark glass label above the button, on hover and keyboard focus */}
      <span
        aria-hidden
        className="pointer-events-none absolute bottom-full left-1/2 mb-2 -translate-x-1/2 whitespace-nowrap rounded-md px-2 py-1 text-[12px] opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100"
        style={{ color: ink, background: parchment ? PARCHMENT.tipBg : 'rgba(18,22,32,0.8)', border: parchment ? PARCHMENT.tipBorder : '1px solid rgba(255,255,255,0.12)', backdropFilter: 'blur(10px)', WebkitBackdropFilter: 'blur(10px)' }}
      >
        {label}
      </span>
    </span>
  )
}

/** A small floating pill: zoom out, zoom in, reset view. Outline icons only; the pill is the only container. */
export function ZoomToolbar({ onZoomOut, onZoomIn, onReset, tone = 'glass', label = 'Globe view controls', style, className = '' }: Props) {
  const parchment = tone === 'parchment'
  return (
    <div
      role="group" aria-label={label}
      className={`flex items-center gap-1 ${className}`}
      style={{
        padding: 4, borderRadius: 6,
        background: parchment ? PARCHMENT.bg : 'rgba(18,22,32,0.55)', backdropFilter: 'blur(20px) saturate(1.1)', WebkitBackdropFilter: 'blur(20px) saturate(1.1)',
        border: parchment ? PARCHMENT.border : '1px solid rgba(255,255,255,0.12)', boxShadow: parchment ? PARCHMENT.shadow : '0 8px 22px rgba(0,0,0,0.35)',
        ...style,
      }}
    >
      <Tool parchment={parchment} label="Zoom out" onClick={onZoomOut}><path d="M5 12h14" /></Tool>
      <Tool parchment={parchment} label="Zoom in" onClick={onZoomIn}><path d="M5 12h14M12 5v14" /></Tool>
      <Tool parchment={parchment} label="Reset view" onClick={onReset}><path d="M3 12a9 9 0 1 0 3-6.7L3 8" /><path d="M3 3v5h5" /></Tool>
    </div>
  )
}
