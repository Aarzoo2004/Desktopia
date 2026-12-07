import { useEffect, useRef, useState } from 'react'
import type { TreeIndex } from '../data/types'
import { glassBoard } from './GlassDialog'
import { IndexDialog } from './IndexDialog'
import { SummarizerDialog } from './SummarizerDialog'
import { DEMO, DEMO_ONLY, setDemoFlag } from '../data/dataSource'

type Dialog = null | 'index' | 'summarizer'

function Row({ title, hint, onClick, disabled, children }: { title: string; hint: string; onClick?: () => void; disabled?: boolean; children?: React.ReactNode }) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} className="disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:bg-transparent flex w-full items-center gap-3 px-3 py-2.5 text-left text-base text-white hover:bg-white/15 focus-visible:outline focus-visible:outline-2 focus-visible:outline-white/80" style={{ background: 'rgba(255,255,255,0.09)' }}>
      <span className="min-w-0 flex-1"><span className="block">{title}</span><span className="block text-xs text-white/60">{hint}</span></span>
      {children}
    </button>
  )
}

/**
 * Bottom-left Settings: a small gear that opens (hover, keyboard focus or tap) a panel with Indexing, Summarizer and a
 * Demo mode switch. Indexing and Summarizer only open download/manual-run dialogs (nothing runs or calls n8n from the browser).
 */
export function SettingsMenu({ index: _index }: { index?: TreeIndex }) {
  const [open, setOpen] = useState(false)
  const [dialog, setDialog] = useState<Dialog>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const closeTimer = useRef<number | undefined>(undefined)
  const lastPointer = useRef<string>('mouse')

  const show = () => { window.clearTimeout(closeTimer.current); setOpen(true) }
  const hideSoon = () => { window.clearTimeout(closeTimer.current); closeTimer.current = window.setTimeout(() => setOpen(false), 250) }
  useEffect(() => () => window.clearTimeout(closeTimer.current), [])
  // tap elsewhere closes it (touch has no hover to leave)
  useEffect(() => {
    if (!open) return
    const away = (e: PointerEvent) => { if (!rootRef.current?.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('pointerdown', away)
    return () => document.removeEventListener('pointerdown', away)
  }, [open])

  const choose = (d: Dialog) => { setOpen(false); setDialog(d) }

  return (
    <>
      <div ref={rootRef} className="absolute bottom-4 left-4 z-30"
        onPointerEnter={e => { if (e.pointerType === 'mouse') show() }} onPointerLeave={e => { if (e.pointerType === 'mouse') hideSoon() }}
        onFocus={show} onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) hideSoon() }}
        onKeyDown={e => { if (e.key === 'Escape' && open) { setOpen(false); rootRef.current?.querySelector<HTMLElement>('button')?.focus() } }}>
        {open && (
          <div role="group" aria-label="Settings" id="settings-panel" className={`absolute bottom-full left-0 mb-2 text-sm ${DEMO ? 'max-sm:mb-12' : ''}`} style={{ ...glassBoard, width: 'min(300px, calc(100vw - 2rem))' }}>
            <div className="px-4 pb-3 pt-4 text-xl font-semibold leading-tight text-white">Settings</div>
            <div className="border-t border-white/15" />
            <div className="flex flex-col gap-2 px-4 pb-4 pt-3">
              <Row title="Indexing" hint="Download the script and run it on your PC" onClick={() => choose('index')} />
              <Row title="Summarizer" hint="Download the guide and pre-written scripts" onClick={() => choose('summarizer')} />
              <button type="button" role="switch" aria-checked={DEMO} disabled={DEMO_ONLY} onClick={() => setDemoFlag(!DEMO)}
                className="flex w-full items-center gap-3 px-3 py-2.5 text-left text-base text-white hover:bg-white/15 focus-visible:outline focus-visible:outline-2 focus-visible:outline-white/80 disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:bg-transparent" style={{ background: 'rgba(255,255,255,0.09)' }}>
                <span className="min-w-0 flex-1"><span className="block">Demo mode</span><span className="block text-xs text-white/60">{DEMO_ONLY ? 'Showing a fictional PC (locked in hosted demo)' : DEMO ? 'Showing a fictional PC. Switch off to return to your own data' : 'Browse a fictional PC instead of your own data'}</span></span>
                <span aria-hidden className="relative h-5 w-9 shrink-0 rounded-full transition-colors" style={{ background: DEMO ? '#7cc07a' : 'rgba(255,255,255,0.25)' }}>
                  <span className="absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all" style={{ left: DEMO ? 18 : 2 }} />
                </span>
                <span className="sr-only">{DEMO ? 'On' : 'Off'}</span>
              </button>
              {DEMO && !DEMO_ONLY && <div className="text-[11px] text-white/55">Switching demo mode on or off reloads the app.</div>}
            </div>
          </div>
        )}
        <button type="button" aria-label="Settings" aria-haspopup="true" aria-expanded={open} aria-controls="settings-panel"
          onPointerDown={e => { lastPointer.current = e.pointerType }}
          onClick={() => { if (open && lastPointer.current !== 'mouse') setOpen(false); else show() }}
          className="grid h-11 w-11 place-items-center rounded-full transition-transform hover:scale-105 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/80"
          style={{ background: 'rgba(8,10,14,0.45)', backdropFilter: 'blur(10px)', WebkitBackdropFilter: 'blur(10px)', border: '1px solid rgba(255,255,255,0.18)', boxShadow: '0 4px 12px rgba(0,0,0,0.4)' }}>
          <img src="/assets/web/settings.png" alt="" draggable={false} className="h-8 w-8 select-none object-contain" />
        </button>
      </div>

      {dialog === 'index' && <IndexDialog onClose={() => setDialog(null)} />}
      {dialog === 'summarizer' && <SummarizerDialog onClose={() => setDialog(null)} />}
    </>
  )
}
