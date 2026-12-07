import { useEffect, useImperativeHandle, useMemo, useRef, useState, type Ref } from 'react'
import { AnimatePresence, animate, motion, useMotionValue, useReducedMotion, useTransform } from 'motion/react'
import type { VillageLayout } from '../utils/villageGenerator'
import { TILE_H, gridToScreen } from '../utils/iso'
import { roadCellsOf, roadPath, type Cell } from '../utils/roadNav'
import { HOUSE_SPEC, doorOffset } from '../utils/houseSpecs'
import { MASCOT_BASE, MASCOT_W, MascotGuide, type MascotMood } from './MascotGuide'

const SPRING = { type: 'spring', stiffness: 320, damping: 22 } as const
const STEP_S = 0.17 // seconds per tile

/** Imperative controls the assistant uses to move the characters around the village. */
export interface ActorsHandle {
  /** Walk the mascot along the road to the spot in front of a house ('plaza' = village centre). Resolves false if interrupted. */
  walkTo(target: string): Promise<boolean>
  /** Send the glowing parcel from one house to another ('plaza' as destination = the fountain). */
  sendParcel(fromId: string, toId: string): Promise<boolean>
  cancel(): void
}

export interface BubbleInfo { text: string; footer?: string }

interface Props {
  layout: VillageLayout
  zoom: number
  mood: MascotMood
  bubble: BubbleInfo | null
  handleRef?: Ref<ActorsHandle>
}

const sleep = (ms: number) => new Promise<void>(r => window.setTimeout(r, ms))
const cellPos = (c: Cell) => { const p = gridToScreen(c.row, c.col); return { x: p.x, y: p.y + TILE_H * 0.6 } }
const depthOfY = (y: number) => Math.round((y - TILE_H * 0.6) / (TILE_H / 2))

export function VillageActors({ layout, zoom, mood, bubble, handleRef }: Props) {
  const reduce = useReducedMotion()
  const step = reduce ? 0.001 : STEP_S

  const roads = useMemo(() => roadCellsOf(layout), [layout])
  const mid = (layout.size - 1) / 2
  const plaza: Cell = useMemo(() => ({ row: mid + 1, col: mid }), [mid])
  const fountain: Cell = useMemo(() => ({ row: mid, col: mid }), [mid])

  const start = cellPos(plaza)
  const mx = useMotionValue(start.x)
  const my = useMotionValue(start.y)
  const facing = useMotionValue(1)
  const mz = useTransform(my, y => depthOfY(y) * 10 + 4)
  const bubbleZ = 200000
  const curCell = useRef<Cell>(plaza)
  const walkToken = useRef(0)
  const parcelToken = useRef(0)
  const [walking, setWalking] = useState(false)

  const px = useMotionValue(0)
  const py = useMotionValue(0)
  const lift = useMotionValue(0)
  const pscale = useMotionValue(0)
  const pyTotal = useTransform([py, lift], ([a, b]: number[]) => a + b)
  const pz = useTransform(py, y => depthOfY(y) * 10 + 6)
  const [parcelVisible, setParcelVisible] = useState(false)

  useImperativeHandle(handleRef, () => {
    // Characters go to the tile in front of a house's door; the road graph includes the door spurs.
    const entranceOf = (id: string): Cell | null => layout.houses.find(x => x.folder.id === id)?.entrance ?? null
    // The doorstep itself, from the sprite's door anchor (bottom vertex of the house tile + offset).
    const doorPoint = (id: string) => {
      const h = layout.houses.find(x => x.folder.id === id)!
      const p = gridToScreen(h.row, h.col)
      const o = doorOffset(HOUSE_SPEC[h.variant])
      return { x: p.x + o.dx, y: p.y + TILE_H + o.dy }
    }

    return {
      async walkTo(target) {
        const token = ++walkToken.current
        const hc = target === 'plaza' ? null : entranceOf(target)
        if (target !== 'plaza' && !hc) return false
        const dest = hc ?? plaza
        const path = roadPath(roads, curCell.current, dest)
        if (path.length > 1) setWalking(true)
        for (let i = 1; i < path.length; i++) {
          if (token !== walkToken.current) return false
          const p = cellPos(path[i])
          const dx = p.x - mx.get()
          if (Math.abs(dx) > 1) facing.set(dx > 0 ? -1 : 1)
          animate(mx, p.x, { duration: step, ease: 'linear' })
          animate(my, p.y, { duration: step, ease: 'linear' })
          await sleep(step * 1000 + 10)
          curCell.current = path[i]
        }
        if (token !== walkToken.current) return false
        setWalking(false)
        return true
      },

      async sendParcel(fromId, toId) {
        const token = ++parcelToken.current
        const a = entranceOf(fromId)
        const b = toId === 'plaza' ? fountain : entranceOf(toId)
        if (!a || !b) return false
        const points = [doorPoint(fromId), ...roadPath(roads, a, b).map(cellPos), ...(toId === 'plaza' ? [] : [doorPoint(toId)])]
        px.set(points[0].x); py.set(points[0].y); lift.set(0)
        setParcelVisible(true)
        animate(pscale, [0, 1], reduce ? { duration: 0.01 } : SPRING)
        await sleep(reduce ? 20 : 260)
        for (let i = 1; i < points.length; i++) {
          if (token !== parcelToken.current) return false
          animate(px, points[i].x, { duration: step, ease: 'linear' })
          animate(py, points[i].y, { duration: step, ease: 'linear' })
          if (!reduce) animate(lift, [0, -14, 0], { duration: step, ease: 'easeOut' })
          await sleep(step * 1000 + 10)
        }
        if (token !== parcelToken.current) return false
        animate(pscale, 0, { duration: reduce ? 0.01 : 0.22 })
        await sleep(reduce ? 20 : 240)
        if (token === parcelToken.current) setParcelVisible(false)
        return true
      },

      cancel() {
        walkToken.current++
        parcelToken.current++
        setWalking(false)
        setParcelVisible(false)
      },
    }
  }, [layout, roads, plaza, fountain, mx, my, px, py, lift, pscale, facing, step, reduce])

  useEffect(() => () => { walkToken.current++; parcelToken.current++ }, [])

  return (
    <>
      <MascotGuide x={mx} y={my} zIndex={mz} facing={facing} walking={walking} mood={mood} />

      {/* Glowing parcel travelling along the road */}
      {parcelVisible && (
        <motion.div className="pointer-events-none absolute left-0 top-0" style={{ x: px, y: pyTotal, zIndex: pz, width: 0, height: 0 }} aria-hidden>
          <div className="absolute rounded-full" style={{ left: -16, top: -4, width: 32, height: 9, background: 'rgba(40,60,20,0.25)', filter: 'blur(2px)' }} />
          <motion.div className="absolute" style={{ left: -24, top: -52, width: 48, height: 48, scale: pscale, transformOrigin: '50% 100%' }}>
            <motion.div
              className="h-full w-full"
              animate={reduce ? undefined : { rotate: [-6, 6, -6] }}
              transition={{ duration: 0.5, repeat: Infinity, ease: 'easeInOut' }}
              style={{ filter: 'drop-shadow(0 0 10px rgba(255,205,70,0.95)) drop-shadow(0 0 4px rgba(255,180,40,0.9))' }}
            >
              <ParcelArt />
            </motion.div>
            {!reduce && [0, 1, 2].map(i => (
              <motion.span
                key={i} className="absolute text-[12px]" style={{ left: 2 + i * 16, top: -4, color: '#ffe48a', textShadow: '0 0 6px #ffb82e' }}
                animate={{ y: [0, -14], opacity: [1, 0], scale: [0.6, 1.1] }}
                transition={{ duration: 0.8, repeat: Infinity, delay: i * 0.25 }}
              >✦</motion.span>
            ))}
          </motion.div>
        </motion.div>
      )}

      {/* Speech bubble, counter-scaled so it stays readable at any zoom */}
      <motion.div className="pointer-events-none absolute left-0 top-0" style={{ x: mx, y: my, zIndex: bubbleZ, width: 0, height: 0 }}>
        <div className="absolute" style={{ left: 0, top: -MASCOT_W * (MASCOT_BASE - 0.145) - 8, width: 0, height: 0 }}>
          <AnimatePresence mode="wait">
            {bubble && (
              <motion.div
                key={bubble.text}
                role="status"
                initial={reduce ? { opacity: 0 } : { opacity: 0, y: 10, scale: 0.85 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, transition: { duration: 0.12 } }}
                transition={reduce ? { duration: 0.12 } : SPRING}
                className="absolute w-[250px] rounded-2xl px-3 py-2 text-left text-xs"
                style={{
                  left: -125, bottom: 0, transformOrigin: '50% 100%', scale: 1 / zoom,
                  background: 'linear-gradient(#fffaf0, #f6e7c2)', border: '2px solid #c9a766', color: '#4a3417',
                  boxShadow: '0 8px 20px rgba(80,55,20,0.35)',
                }}
              >
                <div>{bubble.text}</div>
                {bubble.footer && <div className="mt-1 text-[10px] italic opacity-70">{bubble.footer}</div>}
                <span aria-hidden className="absolute left-1/2 h-3 w-3 -translate-x-1/2 rotate-45" style={{ bottom: -7, background: '#f6e7c2', borderRight: '2px solid #c9a766', borderBottom: '2px solid #c9a766' }} />
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </motion.div>
    </>
  )
}

function ParcelArt() {
  return (
    <svg viewBox="0 0 48 48" className="h-full w-full">
      <rect x="6" y="20" width="36" height="24" rx="4" fill="#e8628f" stroke="#a63a63" strokeWidth="2" />
      <rect x="6" y="14" width="36" height="9" rx="3" fill="#f58db0" stroke="#a63a63" strokeWidth="2" />
      <rect x="21" y="14" width="6" height="30" fill="#ffd54a" />
      <path d="M24 14 q-14 -12 -14 -2 q0 6 14 2z" fill="#ffd54a" stroke="#c99a1e" strokeWidth="1.5" />
      <path d="M24 14 q14 -12 14 -2 q0 6 -14 2z" fill="#ffd54a" stroke="#c99a1e" strokeWidth="1.5" />
    </svg>
  )
}
