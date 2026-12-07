import { useState } from 'react'
import { motion } from 'motion/react'
import type { FolderView } from '../data/types'

const BOARD = "url('/assets/web/route-board.png') 0 190 0 190 fill / 0 26px 0 26px stretch"
const ink = '#4a2a0e'
const linkCls = 'max-w-[28vw] truncate rounded px-1.5 py-0.5 text-[15px] font-bold text-[#4a2a0e] no-underline transition-colors hover:bg-[#6b3c14]/15 hover:text-[#241104] focus-visible:bg-[#6b3c14]/15 focus-visible:text-[#241104] focus-visible:outline-none'
const sep = <span aria-hidden className="select-none px-1 text-[15px] font-bold" style={{ color: '#8a5a2b' }}>›</span>
const stop = (e: { preventDefault(): void }, fn: () => void) => { e.preventDefault(); fn() }

/** Wooden signpost trail, e.g. Desktop › Projects › Assets. Every parent is clickable. */
export function Breadcrumb({ crumbs, onGoTo, subtitle, onPlanet }: { crumbs: FolderView[]; onGoTo: (index: number) => void; subtitle: string; onPlanet?: () => void }) {
  const last = crumbs.length - 1
  const [menu, setMenu] = useState(false)
  // Long trails: keep the first crumb and the last three; the ones between fold into a "…" menu.
  const MAX = 5
  const fold = crumbs.length > MAX
  const hiddenFrom = 1, hiddenTo = fold ? crumbs.length - 3 : 1 // hidden indexes: [hiddenFrom, hiddenTo)
  const hiddenCrumbs = fold ? crumbs.slice(hiddenFrom, hiddenTo) : []
  return (
    <nav aria-label="You are here" className="pointer-events-auto absolute left-4 top-3 z-20 max-w-[calc(100%-2rem)]" onPointerDown={e => e.stopPropagation()}>
      <div className="inline-block max-w-full" style={{ borderImage: BOARD, borderStyle: 'solid', borderWidth: '0 26px', filter: 'drop-shadow(0 6px 6px rgba(74,52,23,0.3))' }}>
        <ol className="flex flex-wrap items-center py-[17px]" style={{ color: ink, rowGap: 4 }}>
          {onPlanet && (
            <li className="flex items-center">
              <a href="#planet" onClick={e => stop(e, onPlanet)} className={linkCls} aria-label="Back to Desktopia">🌍 Desktopia</a>
              {sep}
            </li>
          )}
          {crumbs.map((c, i) => {
            if (fold && i >= hiddenFrom && i < hiddenTo) {
              if (i !== hiddenFrom) return null
              return (
                <li key="fold" className="relative flex items-center">
                  <a href="#more" onClick={e => stop(e, () => setMenu(m => !m))} aria-expanded={menu} aria-label={`Show ${hiddenCrumbs.length} hidden levels`} className={linkCls}>…</a>
                  {sep}
                  {menu && (
                    <ul className="absolute left-0 top-full z-30 mt-2 min-w-[160px] rounded-lg p-1 shadow-xl" style={{ background: '#fbf1d6', border: '2px solid #c9a766' }}>
                      {hiddenCrumbs.map((h, k) => (
                        <li key={h.id}>
                          <a href={`#${h.id}`} onClick={e => stop(e, () => { setMenu(false); onGoTo(hiddenFrom + k) })} className="block truncate rounded px-2 py-1 text-sm font-bold hover:bg-[#00000012]" style={{ color: '#4a3417' }}>{h.name}</a>
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              )
            }
            return (
              <li key={c.id} className="flex items-center">
                {i === last ? (
                  <motion.span
                    key={c.id} aria-current="page"
                    initial={{ y: -6, opacity: 0 }} animate={{ y: 0, opacity: 1 }} transition={{ type: 'spring', stiffness: 320, damping: 22 }}
                    className="max-w-[40vw] truncate px-0.5 text-[15px] font-extrabold" style={{ color: '#2b1706', textShadow: '0 1px 0 rgba(255,236,190,0.8)' }}
                  >
                    {c.name}
                  </motion.span>
                ) : (
                  <a href={`#${c.id}`} onClick={e => stop(e, () => onGoTo(i))} className={linkCls} aria-label={`Go to ${c.name}`}>{c.name}</a>
                )}
                {i < last && sep}
              </li>
            )
          })}
        </ol>
      </div>
      <div className="mt-1 ml-3 inline-block rounded-full bg-white/70 px-2.5 py-0.5 text-xs" style={{ color: '#4a3417' }}>{subtitle}</div>
    </nav>
  )
}
