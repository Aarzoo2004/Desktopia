import { useRef, useState, type ReactNode } from 'react'

/** Lets the sticky note be picked up and moved anywhere on screen (mouse, touch, or arrow keys when focused). */
export function DraggableNote({ children, className }: { children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState({ x: 0, y: 0 })
  const [drag, setDrag] = useState(false)
  const start = useRef<{ px: number; py: number; x: number; y: number } | null>(null)

  /** Keep the whole note on screen: shift (dx, dy) only as far as the window allows. */
  const clamp = (x: number, y: number) => {
    const el = ref.current
    if (!el) return { x, y }
    const r = el.getBoundingClientRect()
    const dx = Math.min(Math.max(x - pos.x, 8 - r.left), window.innerWidth - 8 - r.right)
    const dy = Math.min(Math.max(y - pos.y, 8 - r.top), window.innerHeight - 8 - r.bottom)
    return { x: pos.x + dx, y: pos.y + dy }
  }

  return (
    <div
      ref={ref}
      className={className}
      role="group"
      aria-label="Note. Drag to move, or use the arrow keys."
      tabIndex={0}
      style={{ transform: `translate(${pos.x}px, ${pos.y}px)`, cursor: drag ? 'grabbing' : 'grab', touchAction: 'none', userSelect: 'none' }}
      onPointerDown={e => {
        e.stopPropagation() // never pan the village while moving the note
        if ((e.target as HTMLElement).closest('button, a')) return
        start.current = { px: e.clientX, py: e.clientY, x: pos.x, y: pos.y }
        setDrag(true)
        e.currentTarget.setPointerCapture(e.pointerId)
      }}
      onPointerMove={e => {
        const s = start.current
        if (s) setPos(clamp(s.x + e.clientX - s.px, s.y + e.clientY - s.py))
      }}
      onPointerUp={() => { start.current = null; setDrag(false) }}
      onPointerCancel={() => { start.current = null; setDrag(false) }}
      onKeyDown={e => {
        const step = e.shiftKey ? 48 : 16
        const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key]
        if (!d) return
        e.preventDefault()
        setPos(clamp(pos.x + d[0], pos.y + d[1]))
      }}
    >
      {children}
    </div>
  )
}
