import { useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion, useAnimationControls, useReducedMotion } from 'motion/react'
import type { HousePlacement } from '../utils/villageGenerator'
import { HOUSE_SPEC } from '../utils/houseSpecs'
import { TILE_H, depthOf, gridToScreen } from '../utils/iso'
import { daysSince, formatCount, formatSize } from '../utils/format'
import type { FolderView } from '../data/types'
import type { Point } from '../state/useVillageNavigation'
import { AssetImage } from './Placeholders'
import { FolderSignboard } from './FolderSignboard'

const SPRING = { type: 'spring', stiffness: 320, damping: 22 } as const

function activityNote(days: number | undefined): string {
  if (days === undefined) return 'Modification date unknown'
  if (days === 0) return 'Changed today — smoke curls from the chimney'
  if (days <= 7) return `Changed ${days} day${days === 1 ? '' : 's'} ago`
  if (days > 150) return `Untouched for ${Math.round(days / 30)} months — vines are creeping in`
  return `Changed ${days} days ago`
}

const SINGLE_CLICK_DELAY = 260 // wait to see whether a second click makes it a double-click

export interface Arrival { key: number; text: string }

interface HouseNodeProps {
  house: HousePlacement
  zoom: number
  interactive: boolean
  /** single click: peek inside */
  onOpen: (folder: FolderView, origin: Point) => void
  /** double click: enter the folder's own village */
  onEnter: (folder: FolderView, origin: Point) => void
  /** pointer or keyboard focus enters/leaves the house (null = left) */
  onHover?: (folder: FolderView | null) => void
  /** set when the guide delivers something here: the house bounces and a "+N" badge pops up */
  arrival?: Arrival | null
}

export function HouseNode({ house, zoom, interactive, onOpen, onEnter, onHover, arrival }: HouseNodeProps) {
  const [hovered, setHovered] = useState(false)
  const [badge, setBadge] = useState<Arrival | null>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const clickTimer = useRef<number | undefined>(undefined)
  const bounce = useAnimationControls()
  const reduce = useReducedMotion()
  useEffect(() => () => window.clearTimeout(clickTimer.current), [])

  // Arrival feedback: spring bounce + glow + floating badge.
  const arrivalKey = arrival?.key
  useEffect(() => {
    if (!arrival) return
    setBadge(arrival)
    const t = window.setTimeout(() => setBadge(null), 1900)
    if (!reduce) {
      void (async () => {
        await bounce.start({ y: -28, scaleY: 1.05, transition: { type: 'spring', stiffness: 420, damping: 14 } })
        await bounce.start({ y: 0, scaleY: 1, transition: { type: 'spring', stiffness: 320, damping: 11 } })
      })()
    }
    return () => window.clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [arrivalKey])

  const originOf = (): Point => {
    const r = bodyRef.current?.getBoundingClientRect()
    return r ? { x: r.left + r.width / 2, y: r.top + r.height * 0.55 } : { x: window.innerWidth / 2, y: window.innerHeight / 2 }
  }
  const handleClick = () => {
    window.clearTimeout(clickTimer.current)
    const origin = originOf()
    clickTimer.current = window.setTimeout(() => onOpen(house.folder, origin), SINGLE_CLICK_DELAY)
  }
  const handleDoubleClick = () => {
    window.clearTimeout(clickTimer.current)
    onEnter(house.folder, originOf())
  }
  const setHover = (v: boolean) => {
    setHovered(v)
    onHover?.(v ? house.folder : null)
  }

  const { folder, variant, row, col } = house
  const spec = HOUSE_SPEC[variant]
  const { x, y } = gridToScreen(row, col)
  const active = hovered && interactive
  const height = spec.width // sprites are square
  const glowing = active || !!badge

  return (
    <div
      className="absolute"
      style={{ left: x, top: y + TILE_H, width: 0, height: 0, zIndex: active || badge ? 100000 : depthOf(row, col) * 10 }}
    >
      <motion.div className="absolute left-0 top-0" style={{ transformOrigin: '50% 100%' }} animate={bounce}>
        <motion.div
          ref={bodyRef}
          role="button"
          tabIndex={0}
          onClick={handleClick}
          onDoubleClick={handleDoubleClick}
          onKeyDown={e => {
            if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen(house.folder, originOf()) }
            else if (e.key === 'ArrowDown' && e.altKey) { e.preventDefault(); onEnter(house.folder, originOf()) }
          }}
          aria-label={`${folder.name}, ${formatSize(folder.sizeBytes)}, ${formatCount(folder.fileCount)} files. ${spec.label}. ${activityNote(daysSince(folder.modifiedAt))}. Press Enter to look inside${folder.childFolderCount ? ', Alt+Down to enter the neighborhood' : ''}.`}
          className="absolute cursor-pointer outline-none"
          style={{ left: -spec.width / 2, top: -height * spec.base, width: spec.width, height, transformOrigin: '50% 100%' }}
          animate={active && !reduce ? { y: -10, scale: 1.05 } : { y: 0, scale: 1 }}
          transition={reduce ? { duration: 0 } : SPRING}
          onPointerEnter={() => setHover(true)}
          onPointerLeave={() => setHover(false)}
          onFocus={() => setHover(true)}
          onBlur={() => setHover(false)}
        >
          <AssetImage
            file={spec.file}
            kind={variant}
            className="block h-full w-full select-none"
            style={{
              maxWidth: 'none',
              filter: glowing
                ? 'drop-shadow(0 0 14px rgba(255,200,70,0.95)) drop-shadow(0 0 4px rgba(255,170,40,0.9))'
                : 'drop-shadow(0 6px 5px rgba(60,50,20,0.28))',
              transition: 'filter 160ms ease-out',
            }}
          />
        </motion.div>
      </motion.div>

      {/* Signboard on the grass tile beside the house (reuses /assets/folder-signboard.png); acts like the house */}
      <FolderSignboard
        folder={folder}
        spec={spec}
        zoom={zoom}
        hovered={active}
        onClick={handleClick}
        onDoubleClick={handleDoubleClick}
        onHover={interactive ? setHover : undefined}
      />

      {/* Floating "+N" badge on arrival */}
      <AnimatePresence>
        {badge && (
          <motion.div
            key={badge.key}
            className="pointer-events-none absolute"
            style={{ left: 0, top: -height * spec.base - 4, width: 0, height: 0 }}
            initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: reduce ? 0 : -18 }} exit={{ opacity: 0, y: -34 }}
            transition={reduce ? { duration: 0.1 } : SPRING}
          >
            <div
              className="absolute whitespace-nowrap rounded-full px-3 py-1 text-sm font-bold"
              style={{ left: 0, bottom: 0, transform: `translateX(-50%) scale(${1 / zoom})`, transformOrigin: '50% 100%', background: 'linear-gradient(#fff1b8, #ffd966)', border: '2px solid #c99a1e', color: '#5a3a00', boxShadow: '0 0 14px rgba(255,200,70,0.9)' }}
            >
              {badge.text}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}
