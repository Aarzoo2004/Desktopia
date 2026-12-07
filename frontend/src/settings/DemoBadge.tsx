import { useState } from 'react'
import { demoNotice } from '../data/demo/demoData'
import { glassBoard } from './GlassDialog'

/** "Demo data" pill (always visible while demo mode is on); hover, focus or tap shows the full notice from the data's own meta. */
export function DemoBadge() {
  const [open, setOpen] = useState(false)
  return (
    <div className="absolute bottom-[68px] left-4 z-30 sm:bottom-4 sm:left-[68px]" onPointerEnter={e => { if (e.pointerType === 'mouse') setOpen(true) }} onPointerLeave={e => { if (e.pointerType === 'mouse') setOpen(false) }}>
      {open && <div role="note" className="absolute bottom-full left-0 mb-2 px-3 py-2 text-xs leading-snug" style={{ ...glassBoard, width: 'min(260px, calc(100vw - 2rem))' }}>{demoNotice()}</div>}
      <button type="button" aria-expanded={open} aria-label={`Demo data. ${demoNotice()}`} onClick={() => setOpen(o => !o)} onBlur={() => setOpen(false)}
        className="px-3 py-1.5 text-xs font-semibold uppercase tracking-wide text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-white/80"
        style={{ background: 'rgba(104,72,44,0.85)', border: '1px solid rgba(255,255,255,0.18)', backdropFilter: 'blur(10px)', WebkitBackdropFilter: 'blur(10px)' }}>
        Demo data
      </button>
    </div>
  )
}
