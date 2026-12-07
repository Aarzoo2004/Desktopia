import type { VillageLayout, Cell } from '../utils/villageGenerator'
import { TILE_H, TILE_W, gridToScreen } from '../utils/iso'
import { HOUSE_SPEC, doorOffset } from '../utils/houseSpecs'

const diamond = (c: Cell) => {
  const { x, y } = gridToScreen(c.row, c.col)
  return `${x},${y} ${x + TILE_W / 2},${y + TILE_H / 2} ${x},${y + TILE_H} ${x - TILE_W / 2},${y + TILE_H / 2}`
}

/** Visual check for placement rules. Enabled with ?debug in the URL. */
export function DebugOverlay({ layout }: { layout: VillageLayout }) {
  return (
    <svg className="pointer-events-none absolute left-0 top-0" style={{ overflow: 'visible', zIndex: 300000 }} width="1" height="1" aria-hidden>
      {layout.houses.map(h => {
        const p = gridToScreen(h.row, h.col)
        const o = doorOffset(HOUSE_SPEC[h.variant])
        return (
          <g key={h.folder.id}>
            <polygon points={diamond(h)} fill="rgba(255,0,0,0.12)" stroke="#e11" strokeWidth="2" />
            {h.spur.map(s => <polygon key={`${s.row},${s.col}`} points={diamond(s)} fill="rgba(0,160,255,0.15)" stroke="#06f" strokeWidth="2" />)}
            <polygon points={diamond(h.entrance)} fill="none" stroke="#06f" strokeWidth="3" strokeDasharray="6 4" />
            <circle cx={p.x + o.dx} cy={p.y + TILE_H + o.dy} r="6" fill="#0ff" stroke="#000" strokeWidth="2" />
          </g>
        )
      })}
    </svg>
  )
}
