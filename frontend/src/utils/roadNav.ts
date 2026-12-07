import type { VillageLayout } from './villageGenerator'

export interface Cell { row: number; col: number }

const key = (c: Cell) => `${c.row},${c.col}`

export function roadCellsOf(layout: VillageLayout): Cell[] {
  return layout.tiles.filter(t => t.kind === 'road').map(t => ({ row: t.row, col: t.col }))
}

/** Road tile closest to a house, preferring the one in front of it (larger row + col). */
export function nearestRoadCell(roads: Cell[], target: Cell): Cell {
  let best = roads[0]
  let bestScore = Infinity
  for (const r of roads) {
    const dr = r.row - target.row, dc = r.col - target.col
    const score = Math.abs(dr) + Math.abs(dc) - 0.01 * (dr + dc)
    if (score < bestScore) { bestScore = score; best = r }
  }
  return best
}

/** Shortest road-only route (4-neighbour BFS), inclusive of both ends. */
export function roadPath(roads: Cell[], from: Cell, to: Cell): Cell[] {
  const set = new Set(roads.map(key))
  const start = set.has(key(from)) ? from : nearestRoadCell(roads, from)
  const prev = new Map<string, Cell | null>([[key(start), null]])
  const queue: Cell[] = [start]
  while (queue.length) {
    const cur = queue.shift()!
    if (cur.row === to.row && cur.col === to.col) break
    for (const [dr, dc] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const n = { row: cur.row + dr, col: cur.col + dc }
      if (set.has(key(n)) && !prev.has(key(n))) { prev.set(key(n), cur); queue.push(n) }
    }
  }
  if (!prev.has(key(to))) return [start]
  const out: Cell[] = []
  for (let c: Cell | null = to; c; c = prev.get(key(c)) ?? null) out.push(c)
  return out.reverse()
}
