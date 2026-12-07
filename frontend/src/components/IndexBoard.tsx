import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import '@fontsource/share-tech-mono/400.css'
import type { Drive } from '../data/explorerService'
import { BOARD_HEADINGS, boardLayout, boardRows } from '../utils/indexBoard'

interface Props {
  drives: Drive[]
  /** mock data: the board says so */
  sample?: boolean
  /** narrow screens: drop the DATE column */
  compact?: boolean
  /** narrow screens: sit below the location title in the top-left corner instead of beside it */
  lowered?: boolean
  /** how many drive rows to show before "+N more" */
  maxRows?: number
  /** reports the board's bottom edge (px from the top of the planet view), 0 when it is gone */
  onBottom?: (px: number) => void
}

/** `text` as one flap tile per character, then one blank tile and `fill` tiles up to `width` tiles. Purely visual. */
function Flaps({ text, width, fill = ' ', dim }: { text: string; width: number; fill?: string; dim?: boolean }) {
  const cls = dim ? 'flap flap-dim' : 'flap'
  const tiles = Array.from({ length: width }, (_, i) => (i < text.length ? text[i] : i === text.length && fill !== ' ' ? ' ' : fill))
  return <span aria-hidden className="flap-row">{tiles.map((c, i) => <span key={i} className={cls}>{c}</span>)}</span>
}

/**
 * A value with dotted leader tiles. left: "TEXT ....." plus one blank tile (the leader runs on to the next column);
 * right: "....." then TEXT flush with the column's right edge. Always `width` tiles.
 */
function LeaderCell({ text, width, align = 'left' }: { text: string; width: number; align?: 'left' | 'right' }) {
  const chars = [...text]
  const dots = Math.max(0, width - chars.length - (align === 'left' ? 1 : 0))
  const dotTiles = Array.from({ length: dots }, (_, i) => <span key={`d${i}`} className="flap">.</span>)
  const textTiles = chars.map((c, i) => <span key={`t${i}`} className="flap">{c}</span>)
  return (
    <span aria-hidden className="flap-row">
      {align === 'left' ? <>{textTiles}{dotTiles}<span className="flap" /></> : <>{dotTiles}{textTiles}</>}
    </span>
  )
}

/**
 * The planet's information board, styled as a split-flap departure board: smoked glass with a hint of black, sharp
 * corners, every character on its own flap tile, dotted leaders between the drive name and the next column.
 * The tiles are decoration (aria-hidden); a real <table> with plain text carries the meaning for screen readers.
 */
export function IndexBoard({ drives: given, sample, compact, lowered, maxRows = 3, onBottom }: Props) {
  // dev only: a browser check can swap in worst-case drives with window.dispatchEvent(new CustomEvent('index-board-test', { detail: drives }))
  const [override, setOverride] = useState<Drive[] | null>(null)
  useEffect(() => {
    if (!import.meta.env.DEV) return
    const on = (e: Event) => setOverride((e as CustomEvent<Drive[] | null>).detail)
    window.addEventListener('index-board-test', on)
    return () => window.removeEventListener('index-board-test', on)
  }, [])
  const drives = override ?? given
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => { const t = window.setInterval(() => setNow(Date.now()), 60_000); return () => window.clearInterval(t) }, [])
  const { rows, more } = useMemo(() => boardRows(drives, drives.length > maxRows ? maxRows - 1 : maxRows, now), [drives, maxRows, now])
  const caps = useMemo(() => rows.map(r => ({ ...r, name: r.name.toUpperCase(), ago: r.ago.toUpperCase(), date: r.date.toUpperCase() })), [rows])
  const { cols, total } = useMemo(() => boardLayout(caps, !!compact), [caps, compact])
  const ref = useRef<HTMLElement>(null)
  useEffect(() => {
    const el = ref.current
    if (!el || !onBottom) return
    const report = () => onBottom(Math.ceil(el.getBoundingClientRect().bottom - (el.offsetParent?.getBoundingClientRect().top ?? 0)))
    const ro = new ResizeObserver(report)
    ro.observe(el)
    report()
    return () => { ro.disconnect(); onBottom(0) }
  }, [onBottom, lowered]) // the bottom edge also moves when the board is lowered (its size does not change then)
  if (rows.length === 0) return null

  const title = `INDEX${sample ? ' · SAMPLE' : ''}`
  const style: CSSProperties = {
    top: lowered ? 56 : 16,
    width: compact ? 'min(340px, calc(100% - 2rem))' : 'min(520px, calc(100% - 2rem))', boxSizing: 'border-box',
    borderRadius: 0, padding: '16px',
    background: 'rgba(8,10,14,0.5)', backdropFilter: 'blur(20px) saturate(1.1)', WebkitBackdropFilter: 'blur(20px) saturate(1.1)',
    border: '1px solid rgba(255,255,255,0.12)',
    // a worn, warm-brown rim along the top edge (like the reference's wooden edge) and a faint one around the sides
    boxShadow: '0 12px 30px rgba(0,0,0,0.45), inset 0 3px 0 rgba(104,72,44,0.85), inset 0 0 0 1px rgba(104,72,44,0.35)',
  }
  const rowGap = 'calc(var(--tile) * 0.95)'
  const cell = (i: number): CSSProperties => ({ padding: 0, paddingTop: i === 0 ? 'calc(var(--tile) * 0.6)' : rowGap, textAlign: 'left', fontWeight: 'normal' })
  const head: CSSProperties = { padding: 0, textAlign: 'left', fontWeight: 'normal' }
  return (
    <section ref={ref} aria-label="Index: when each drive was last indexed" className="pointer-events-none absolute right-4 z-20 select-none"  style={style}>
      {/* this box is the container the tile size is measured against, so the section's own padding is excluded */}
      <div style={{ containerType: 'inline-size' }}>
        <div style={{ ['--tile' as string]: `calc(100cqw / ${total})` }}>
          <h2 className="m-0 font-normal">
            <span className="sr-only">{title}</span>
            <Flaps text={title} width={total} fill="." />
          </h2>
          <table className="border-collapse" style={{ marginTop: rowGap, tableLayout: 'fixed', width: `calc(var(--tile) * ${total})` }}>
            <caption className="sr-only">Drives and when each was last indexed</caption>
            <colgroup>{cols.map((c, i) => <col key={i} style={{ width: `calc(var(--tile) * ${c})` }} />)}</colgroup>
            <thead>
              <tr>
                <th scope="col" style={head}><span className="sr-only">Drive</span><Flaps dim text={BOARD_HEADINGS.drive} width={cols[0]} /></th>
                <th scope="col" style={head}><span className="sr-only">Last indexed</span><Flaps dim text={BOARD_HEADINGS.ago} width={cols[1]} /></th>
                {!compact && <th scope="col" style={head}><span className="sr-only">Date</span><Flaps dim text={BOARD_HEADINGS.date} width={cols[2]} /></th>}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={r.id}>
                  <td style={cell(i)} title={r.name}><span className="sr-only">{r.name}</span><LeaderCell text={caps[i].name} width={cols[0]} /></td>
                  <td style={cell(i)}><span className="sr-only">{r.ago}</span><LeaderCell text={caps[i].ago} width={cols[1]} /></td>
                  {!compact && <td style={cell(i)}><span className="sr-only">{r.date}</span><LeaderCell align="right" text={caps[i].date} width={cols[2]} /></td>}
                </tr>
              ))}
            </tbody>
          </table>
          {more > 0 && <div style={{ marginTop: rowGap }}><span className="sr-only">{`${more} more drives not shown`}</span><Flaps dim text={`+${more} MORE`} width={total} /></div>}
        </div>
      </div>
    </section>
  )
}
