import { useEffect, useRef } from 'react'

const parchment = { background: 'linear-gradient(#fbf1d6, #f1e0b4)', border: '2px solid #c9a766', color: '#4a3417' }

/** Confirmation for a simulated action. Says plainly it is a preview; the button reads "Preview only". */
export function ConfirmSimulation({ title, body, busy, onConfirm, onCancel, children }: {
  children?: React.ReactNode; title: string; body: string; busy?: boolean; onConfirm: () => void; onCancel: () => void
}) {
  const cancelRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    cancelRef.current?.focus()
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onCancel() } }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onCancel])
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center p-4" style={{ background: 'rgba(40,28,10,0.45)' }} onPointerDown={e => { e.stopPropagation(); if (e.target === e.currentTarget) onCancel() }}>
      <div role="alertdialog" aria-modal="true" aria-label={title} className="w-[min(420px,94vw)] rounded-2xl p-4 shadow-2xl" style={{ ...parchment, border: '4px dashed #a9763f' }}>
        <div className="text-base font-extrabold">{title}</div>
        <p className="mt-1 text-sm">{body}</p>
        <p className="mt-1 text-xs italic">Simulation: nothing on your PC will change.</p>
        {children}
        <div className="mt-3 flex justify-end gap-2">
          <button ref={cancelRef} onClick={onCancel} className="rounded-full px-4 py-1.5 text-sm font-bold" style={parchment}>Cancel</button>
          <button
            onClick={onConfirm} disabled={busy}
            className="rounded-full px-4 py-1.5 text-sm font-bold disabled:opacity-60"
            style={{ background: 'linear-gradient(#e8a094, #cf7466)', border: '2px solid #a4473a', color: '#4d1710' }}
          >
            {busy ? 'Working…' : 'Preview only'}
          </button>
        </div>
      </div>
    </div>
  )
}
