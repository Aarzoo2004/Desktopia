import { ZoomToolbar } from './ZoomToolbar'
import type { Ref } from 'react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { motion, useReducedMotion } from 'motion/react'
import type { FolderView } from '../data/types'
import { generateVillage } from '../utils/villageGenerator'
import { TILE_H, TILE_IMG, depthOf, gridToScreen, worldBounds } from '../utils/iso'
import { HouseNode } from './HouseNode'
import type { Point } from '../state/useVillageNavigation'
import { AssetImage, Placeholder } from './Placeholders'
import { DebugOverlay } from './DebugOverlay'
import { VillageActors, type ActorsHandle, type BubbleInfo } from './VillageActors'
import type { MascotMood } from './MascotGuide'

interface Camera { x: number; y: number; zoom: number }
const MIN_ZOOM = 0.3
const MAX_ZOOM = 2.5
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

const TREE_W = 120
const TREE_BASE = 0.9 // visible bottom of the tree inside its square source image (1846/2048)

// Decorative props share the bottom-center anchor rule. width in px, base = visible bottom inside the square source.
const PROP_SPEC = {
  fountain: { width: 170, base: 0.9, lift: 18 },
  flowers: { width: 80, base: 0.9, lift: 22 },
  bench: { width: 90, base: 0.8, lift: 24 },
  mascot: { width: 120, base: 0.855, lift: 14 },
} as const

const DEBUG = typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('debug')


interface IsometricMapProps {
  folders: FolderView[]
  onOpenHouse: (folder: FolderView, origin: Point) => void
  onEnterHouse: (folder: FolderView, origin: Point) => void
  /** guide integration */
  onHoverHouse?: (folder: FolderView | null) => void
  actorsRef?: Ref<ActorsHandle>
  bubble?: BubbleInfo | null
  mood?: MascotMood
  /** a delivery just landed on this house (bounce + badge) */
  arrival?: { folderId: string; key: number; text: string } | null
  /** drawn as a feature of the globe: transparent, no controls, ignores the pointer (the globe keeps every gesture) */
  embedded?: boolean
}

export function IsometricMap({ folders, onOpenHouse, onEnterHouse, onHoverHouse, actorsRef, bubble = null, mood = 'idle', arrival = null, embedded = false }: IsometricMapProps) {
  const layout = useMemo(() => generateVillage(folders), [folders])
  const ref = useRef<HTMLDivElement>(null)
  const [cam, setCam] = useState<Camera>({ x: 0, y: 0, zoom: 1 })
  const [dragging, setDragging] = useState(false)
  const [animateCam, setAnimateCam] = useState(false)
  const drag = useRef<{ id: number; sx: number; sy: number; cx: number; cy: number; moved: boolean } | null>(null)
  const reduce = useReducedMotion()

  const fit = useCallback((): Camera => {
    const el = ref.current
    const vw = el?.clientWidth ?? 1200
    const bottomReserve = embedded ? 0 : 150 // room for the chat bar
    const vh = (el?.clientHeight ?? 800) - bottomReserve
    const b = worldBounds(layout.size)
    const w = b.maxX - b.minX, h = b.maxY - b.minY
    const zoom = clamp(Math.min(vw / w, vh / h) * 0.92, MIN_ZOOM, 1.2)
    return { zoom, x: vw / 2 - ((b.minX + b.maxX) / 2) * zoom, y: vh / 2 + 20 - ((b.minY + b.maxY) / 2) * zoom }
  }, [layout.size, embedded])

  useLayoutEffect(() => { setCam(fit()) }, [fit])

  const reset = () => {
    setAnimateCam(!reduce)
    setCam(fit())
  }

  // Wheel zoom around the cursor (native listener so we can preventDefault).
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const rect = el.getBoundingClientRect()
      const px = e.clientX - rect.left, py = e.clientY - rect.top
      setAnimateCam(false)
      setCam(c => {
        const zoom = clamp(c.zoom * Math.exp(-e.deltaY * 0.0015), MIN_ZOOM, MAX_ZOOM)
        const k = zoom / c.zoom
        return { zoom, x: px - (px - c.x) * k, y: py - (py - c.y) * k }
      })
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])

  const zoomBy = (factor: number) => {
    const el = ref.current
    if (!el) return
    const px = el.clientWidth / 2, py = el.clientHeight / 2
    setAnimateCam(!reduce)
    setCam(c => {
      const zoom = clamp(c.zoom * factor, MIN_ZOOM, MAX_ZOOM)
      const k = zoom / c.zoom
      return { zoom, x: px - (px - c.x) * k, y: py - (py - c.y) * k }
    })
  }

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return
    drag.current = { id: e.pointerId, sx: e.clientX, sy: e.clientY, cx: cam.x, cy: cam.y, moved: false }
  }
  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current
    if (!d || d.id !== e.pointerId) return
    const dx = e.clientX - d.sx, dy = e.clientY - d.sy
    if (!d.moved && Math.hypot(dx, dy) > 4) {
      d.moved = true
      ref.current?.setPointerCapture(e.pointerId)
      setDragging(true)
      setAnimateCam(false)
    }
    if (d.moved) setCam(c => ({ ...c, x: d.cx + dx, y: d.cy + dy }))
  }
  const endDrag = (e: React.PointerEvent) => {
    if (drag.current?.id !== e.pointerId) return
    drag.current = null
    setDragging(false)
  }

  const ground = useMemo(
    () => layout.tiles.slice().sort((a, b) => depthOf(a.row, a.col) - depthOf(b.row, b.col)),
    [layout],
  )

  // Everything standing on the ground, sorted back-to-front by row + col (z-index mirrors it).
  const objects = useMemo(() => {
    const items: Array<{ z: number; tie: number; node: React.ReactNode }> = []
    for (const h of layout.houses) {
      items.push({
        z: depthOf(h.row, h.col), tie: 1,
        node: <HouseNode key={h.folder.id} house={h} zoom={cam.zoom} interactive={!dragging} onOpen={onOpenHouse} onEnter={onEnterHouse} onHover={onHoverHouse} arrival={arrival && arrival.folderId === h.folder.id ? arrival : null} />,
      })
    }
    for (const t of layout.trees) {
      const { x, y } = gridToScreen(t.row, t.col)
      const w = TREE_W * t.scale
      items.push({
        z: depthOf(t.row, t.col), tie: 0,
        node: (
          <div
            key={t.id}
            className="pointer-events-none absolute"
            style={{ left: x, top: y + TILE_H - 18, zIndex: depthOf(t.row, t.col) * 10 }}
          >
            <AssetImage
              file="tree-prop.png" kind="tree" className="absolute block select-none"
              style={{
                width: w, height: w, left: -w / 2, top: -w * TREE_BASE, maxWidth: 'none',
                transform: t.flip ? 'scaleX(-1)' : undefined, filter: 'drop-shadow(0 4px 3px rgba(40,60,20,0.3))',
              }}
            />
          </div>
        ),
      })
    }
    for (const p of layout.props) {
      const { x, y } = gridToScreen(p.row, p.col)
      const spec = PROP_SPEC[p.kind]
      const w = spec.width * p.scale
      const style = {
        width: w, height: w, left: -w / 2, top: -w * spec.base, maxWidth: 'none', transform: p.flip ? 'scaleX(-1)' : undefined,
        filter: 'drop-shadow(0 4px 3px rgba(40,60,20,0.3))',
      } as const
      items.push({
        z: depthOf(p.row, p.col), tie: 0.5,
        node: (
          <div key={p.id} className="pointer-events-none absolute" style={{ left: x, top: y + TILE_H - spec.lift, zIndex: depthOf(p.row, p.col) * 10 }}>
            <Placeholder kind={p.kind} className="absolute block select-none" style={style} />
          </div>
        ),
      })
    }
    return items.sort((a, b) => a.z - b.z || a.tie - b.tie).map(i => i.node)
  }, [layout, cam.zoom, dragging, onOpenHouse, onEnterHouse, onHoverHouse, arrival])

  return (
    <div
      ref={ref}
      className="relative h-full w-full select-none overflow-hidden"
      style={embedded ? { pointerEvents: 'none' } : {
        touchAction: 'none',
        cursor: dragging ? 'grabbing' : 'grab',
        background:
          'radial-gradient(ellipse 60% 40% at 20% 12%, rgba(255,255,255,0.85), transparent 70%),' +
          'radial-gradient(ellipse 50% 30% at 78% 8%, rgba(255,255,255,0.7), transparent 70%),' +
          'linear-gradient(#bfe3f7 0%, #d8f0f2 35%, #dff2c8 62%, #c6e8a4 100%)',
      }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
    >
      <motion.div
        className="absolute left-0 top-0"
        style={{ transformOrigin: '0 0' }}
        initial={false}
        animate={{ x: cam.x, y: cam.y, scale: cam.zoom }}
        transition={animateCam ? { type: 'spring', stiffness: 220, damping: 28 } : { duration: 0 }}
      >
        {/* Ground layer: diamonds anchored at their top-center, painted back-to-front */}
        <div className="absolute left-0 top-0">
          {ground.map(t => {
            const { x, y } = gridToScreen(t.row, t.col)
            return (
              <AssetImage
                key={`${t.row}-${t.col}`}
                file={t.kind === 'road' ? 'tile-road.png' : 'tile-grass.png'}
                kind={t.kind}
                className="pointer-events-none absolute block select-none"
                style={{ left: x - TILE_IMG.w / 2, top: y - TILE_IMG.topOffset, width: TILE_IMG.w, height: TILE_IMG.h, maxWidth: 'none' }}
              />
            )
          })}
        </div>
        <div className="absolute left-0 top-0" style={{ isolation: 'isolate' }}>
          {objects}
          {DEBUG && <DebugOverlay layout={layout} />}
          <VillageActors layout={layout} zoom={cam.zoom} mood={mood} bubble={bubble} handleRef={actorsRef} />
        </div>
      </motion.div>

      {!embedded && <ZoomToolbar tone="parchment" label="Village view controls" className="absolute bottom-4 left-1/2 z-20 -translate-x-1/2" onZoomOut={() => zoomBy(1 / 1.25)} onZoomIn={() => zoomBy(1.25)} onReset={reset} />}
    </div>
  )
}
