import { useEffect, useId, useMemo, useRef } from 'react'
import { createPortal } from 'react-dom'
import { useReducedMotion } from 'motion/react'
import '@fontsource/fredoka/600.css'
import '@fontsource/fredoka/700.css'
import { cleanPercent } from '../utils/orbit'
import { ART_SCALE, ART_SIZE, LAP_SECONDS, PLANET_CX, PLANET_CY, PLANET_R, RING_OFFSET, TILT_DEG, VIEW_H, VIEW_W, orbitPoint, startAngles } from '../utils/startupOrbit'

const INK = '#2a2547'
const KINDS = ['folder', 'doc', 'image', 'folder', 'image', 'doc', 'folder', 'image'] as const
type Kind = (typeof KINDS)[number]

/** Hand-drawn doodles: simple SVG, about 60 x 52, centred on (0, 0). */
function Doodle({ kind }: { kind: Kind }) {
  const line = { stroke: INK, strokeWidth: 3, strokeLinejoin: 'round' as const, strokeLinecap: 'round' as const }
  if (kind === 'folder') {
    return (
      <g {...line}>
        <path d="M-28 -16 L-28 22 Q-28 25 -25 25 L25 25 Q28 25 28 22 L28 -12 Q28 -15 25 -15 L2 -15 L-4 -22 L-25 -22 Q-28 -22 -28 -19 Z" fill="#f7c35f" />
        <path d="M-28 -8 L28 -8" fill="none" strokeWidth="2" opacity="0.55" />
        <path d="M18 16 l5 -3" fill="none" strokeWidth="2" />
      </g>
    )
  }
  if (kind === 'doc') {
    return (
      <g {...line}>
        <path d="M-20 -26 L10 -26 L22 -14 L22 24 Q22 26 20 26 L-20 26 Q-22 26 -22 24 L-22 -24 Q-22 -26 -20 -26 Z" fill="#fbf1d6" />
        <path d="M10 -26 L10 -15 L22 -14" fill="#efe0b8" />
        <path d="M-14 -14 q4 -4 8 0 t8 0" fill="none" strokeWidth="2" />
        <path d="M-14 -3 H14 M-14 7 H12 M-14 16 H6" fill="none" strokeWidth="2.2" />
      </g>
    )
  }
  return (
    <g {...line}>
      <rect x="-27" y="-24" width="54" height="48" rx="4" fill="#fbf1d6" />
      <rect x="-21" y="-18" width="42" height="33" rx="2" fill="#7cc4e6" strokeWidth="2" />
      <path d="M-21 15 L-8 -2 L2 8 L9 1 L21 15 Z" fill="#6fae5a" strokeWidth="2" />
      <circle cx="10" cy="-9" r="4.5" fill="#f7c35f" strokeWidth="2" />
    </g>
  )
}

const STARS = Array.from({ length: 46 }, (_, i) => {
  const r = (n: number) => { const x = Math.sin(i * 12.9898 + n * 78.233) * 43758.5453; return x - Math.floor(x) }
  return { x: r(1) * VIEW_W, y: r(2) * VIEW_H, s: 0.8 + r(3) * 1.8, sparkle: i % 7 === 0 }
})

/**
 * Full-screen startup loader: the planet stands still in the middle with its message; small hand-drawn files, folders
 * and pictures drift slowly along a tilted, gently 3-D orbit (behind the planet on the far side, in front on the near side).
 * `percent` is shown only when the operation reports a real one. While it is up the app underneath is inert, and when
 * `leaving` turns true it fades away.
 */
export function StartupLoader({ percent, leaving = false }: { percent?: number | null; leaving?: boolean }) {
  const reduce = useReducedMotion()
  const titleId = useId()
  const pct = cleanPercent(percent)
  const items = useMemo(() => startAngles(KINDS.length).map((a, i) => ({ a, kind: KINDS[i], sway: i * 1.7 })), [])
  const backRef = useRef<SVGGElement>(null)
  const frontRef = useRef<SVGGElement>(null)
  const nodes = useRef<Array<SVGGElement | null>>([])

  // Lock the app while the loader is up (it renders nothing interactive of its own).
  useEffect(() => {
    const root = document.getElementById('root')
    root?.setAttribute('inert', '')
    return () => root?.removeAttribute('inert')
  }, [])

  // Slow drift. One animation frame loop, writing transforms directly (no React renders), paused when the tab is hidden.
  useEffect(() => {
    let raf = 0
    let last = 0
    const t0 = performance.now()
    const draw = (now: number) => {
      const secs = reduce ? 0 : (now - t0) / 1000
      items.forEach((it, i) => {
        const el = nodes.current[i]
        if (!el) return
        const p = orbitPoint(it.a + (secs / LAP_SECONDS) * 360)
        const bob = reduce ? 0 : Math.sin(secs * 0.9 + it.sway) * 2.5
        const rot = reduce ? 0 : Math.sin(secs * 0.6 + it.sway) * 5
        el.setAttribute('transform', `translate(${p.x.toFixed(1)} ${(p.y + bob).toFixed(1)}) rotate(${(rot - TILT_DEG).toFixed(1)}) scale(${p.scale.toFixed(3)})`)
        const layer = p.depth < 0 ? backRef.current : frontRef.current
        if (layer && el.parentNode !== layer) layer.appendChild(el)
      })
    }
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop)
      if (now - last < 33) return // about 30 frames a second is plenty for slow drift
      last = now
      draw(now)
    }
    draw(performance.now())
    if (!reduce) raf = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(raf)
  }, [items, reduce])

  return createPortal(
    <div className="fixed inset-0 z-[100] grid place-items-center overflow-hidden"
      style={{ background: 'radial-gradient(ellipse at 50% 45%, #272a5c 0%, #1b1d45 55%, #12132f 100%)', opacity: leaving ? 0 : 1, transition: reduce ? undefined : 'opacity 600ms ease', pointerEvents: 'auto' }}
      role="status" aria-live="polite" aria-busy={!leaving} aria-labelledby={titleId}
      onPointerDown={e => e.stopPropagation()}>
      <span id={titleId} className="sr-only">Planet is loading{pct != null ? `, ${Math.round(pct)} percent` : ''}</span>
      <svg viewBox={`0 0 ${VIEW_W} ${VIEW_H}`} className="block h-auto w-[min(66vw,100vh)] max-h-[66vh]" aria-hidden>
        <defs>
          {/* the planet picture is used twice: its ring outside the planet disc goes under the far doodles, the disc itself over them */}
          <clipPath id="pl-disc"><circle r={PLANET_R + 1} /></clipPath>
          <clipPath id="pl-outside" clipRule="evenodd">
            <path clipRule="evenodd" d={`M-500 -400H500V400H-500Z M0 ${-(PLANET_R - 1)} a${PLANET_R - 1} ${PLANET_R - 1} 0 1 0 0 ${2 * (PLANET_R - 1)} a${PLANET_R - 1} ${PLANET_R - 1} 0 1 0 0 ${-2 * (PLANET_R - 1)} Z`} />
          </clipPath>
        </defs>
        {STARS.map((s, i) => s.sparkle
          ? <path key={i} transform={`translate(${s.x.toFixed(0)} ${s.y.toFixed(0)}) scale(${s.s})`} d="M0 -7 Q1 -1 7 0 Q1 1 0 7 Q-1 1 -7 0 Q-1 -1 0 -7 Z" fill="#e8d9a6" opacity="0.8" />
          : <circle key={i} cx={s.x} cy={s.y} r={s.s * 0.8} fill="#cfd3f2" opacity="0.55" />)}

        <g transform={`translate(${VIEW_W / 2} ${VIEW_H / 2})`}>
          {/* the ring outside the planet disc, then the doodles on the far side of the orbit */}
          <g clipPath="url(#pl-outside)">
          <image href="/assets/web/planet.png" x={-PLANET_CX * ART_SCALE} y={-PLANET_CY * ART_SCALE} width={ART_SIZE * ART_SCALE} height={ART_SIZE * ART_SCALE} />
          </g>
          <g transform={`translate(${RING_OFFSET.x} ${RING_OFFSET.y}) rotate(${TILT_DEG})`}><g ref={backRef} /></g>

          {/* the planet disc (with the near part of the ring across it): still, centred */}
          <g clipPath="url(#pl-disc)">
          <image href="/assets/web/planet.png" x={-PLANET_CX * ART_SCALE} y={-PLANET_CY * ART_SCALE} width={ART_SIZE * ART_SCALE} height={ART_SIZE * ART_SCALE} />
          </g>
          {/* the message sits above the whole planet, in a soft bubbly font */}
          <g style={{ fontFamily: "Fredoka, 'Trebuchet MS', ui-rounded, system-ui, sans-serif" }} fontSize="58" fontWeight="700" textAnchor="middle" strokeLinejoin="round">
            <text y="-212" transform="translate(0 4)" fill="#7a2c10" stroke="#7a2c10" strokeWidth="14" opacity="0.5">Planet is loading…</text>
            <text y="-212" fill="#ffe3b8" stroke="#d2561f" strokeWidth="10" paintOrder="stroke">Planet is loading…</text>
          </g>
          {pct != null && <text textAnchor="middle" y="-20" fontSize="40" fontWeight="700" fill="#fff0d2" stroke="#b4431c" strokeWidth="7" paintOrder="stroke" strokeLinejoin="round" style={{ fontFamily: "Fredoka, 'Trebuchet MS', ui-rounded, system-ui, sans-serif" }}>{Math.round(pct)}%</text>}

          {/* the doodles on the near side of the orbit: in front of the planet */}
          <g transform={`translate(${RING_OFFSET.x} ${RING_OFFSET.y}) rotate(${TILT_DEG})`}><g ref={frontRef} /></g>
        </g>

        {/* doodle shapes live outside the layers until the first frame places them */}
        {items.map((it, i) => (
          <g key={i} ref={el => { nodes.current[i] = el }}>
            <Doodle kind={it.kind} />
          </g>
        ))}
      </svg>
    </div>,
    document.body,
  )
}
