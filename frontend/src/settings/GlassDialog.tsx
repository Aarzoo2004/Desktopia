import { useEffect, useId, useRef, type CSSProperties, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

/** The look of the planet's INDEX board: smoked glass, sharp corners, a worn brown rim along the top edge. */
export const glassBoard: CSSProperties = {
  background: 'rgba(8,10,14,0.5)', backdropFilter: 'blur(20px) saturate(1.1)', WebkitBackdropFilter: 'blur(20px) saturate(1.1)',
  border: '1px solid rgba(255,255,255,0.12)', borderRadius: 0, color: '#fff',
  boxShadow: '0 12px 30px rgba(0,0,0,0.45), inset 0 3px 0 rgba(104,72,44,0.85), inset 0 0 0 1px rgba(104,72,44,0.35)',
  fontFamily: "'Barlow Semi Condensed', system-ui, sans-serif",
}

/** A dialog in the middle of the screen in the INDEX board's glass. Escape closes it; focus moves into it and comes back. */
export function GlassDialog({ title, onClose, children, width = 520 }: { title: string; onClose: () => void; children: ReactNode; width?: number }) {
  const id = useId()
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null
    const first = ref.current?.querySelector<HTMLElement>('[data-autofocus], input, a[href], button')
    ;(first ?? ref.current)?.focus()
    return () => before?.focus?.()
  }, [])
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') { e.stopPropagation(); onClose(); return }
    if (e.key !== 'Tab') return
    // keep Tab inside the dialog
    const els = [...(ref.current?.querySelectorAll<HTMLElement>('button:not([disabled]), a[href], input, [tabindex="0"]') ?? [])]
    if (!els.length) return
    const first = els[0], last = els[els.length - 1]
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus() }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus() }
  }
  return createPortal(
    <div className="fixed inset-0 z-[80] grid place-items-center p-3" style={{ background: 'rgba(5,15,30,0.45)' }} onPointerDown={e => { if (e.target === e.currentTarget) onClose() }}>
      <div ref={ref} role="dialog" aria-modal="true" aria-labelledby={id} tabIndex={-1} onKeyDown={onKeyDown}
        className="flex max-h-[min(640px,94vh)] flex-col outline-none" style={{ ...glassBoard, width: `min(${width}px, 94vw)` }}>
        <h2 id={id} className="m-0 px-4 pb-3 pt-5 text-xl font-semibold leading-tight text-white">{title}</h2>
        <div className="border-t border-white/15" />
        {children}
      </div>
    </div>,
    document.body,
  )
}

/** Primary / secondary buttons in the board's style (the same as the planet card's). */
export function GlassButton({ children, onClick, primary, disabled, autoFocus }: { children: ReactNode; onClick: () => void; primary?: boolean; disabled?: boolean; autoFocus?: boolean }) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} data-autofocus={autoFocus ? '' : undefined}
      className="px-4 py-2.5 text-base text-white hover:bg-white/15 focus-visible:outline focus-visible:outline-2 focus-visible:outline-white/80 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent"
      style={{ background: primary ? 'rgba(104,72,44,0.85)' : 'rgba(255,255,255,0.09)' }}>
      {children}
    </button>
  )
}
