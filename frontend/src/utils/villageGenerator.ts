import type { FolderCategory, FolderView } from '../data/types'
import { HOUSE_SPEC, entranceOf, facingOf, houseRectFor, signRectFor, type Facing, type HouseSpec } from './houseSpecs'
import { TILE_H, gridToScreen } from './iso'

export type HouseVariant = 'cottage' | 'library' | 'studio' | 'workshop' | 'manor'
export type TileKind = 'grass' | 'road'
export interface Cell { row: number; col: number }

export interface Tile { row: number; col: number; kind: TileKind }
export interface HousePlacement {
  folder: FolderView
  variant: HouseVariant
  /** the (grass) tile under the house's foundation */
  row: number
  col: number
  /** which way the door faces, derived from the sprite's door anchor */
  facing: Facing
  /** tile in front of the door where the path starts */
  entrance: Cell
  /** cobblestone spur tiles from the entrance to the main road (empty if the entrance is already on a road) */
  spur: Cell[]
}
export interface TreePlacement { id: string; row: number; col: number; scale: number; flip: boolean }
export type PropKind = 'fountain' | 'flowers' | 'bench' | 'mascot'
export interface PropPlacement { id: string; kind: PropKind; row: number; col: number; scale: number; flip: boolean }
export interface VillageLayout {
  props: PropPlacement[]
  size: number
  /** every tile; road tiles include the main road AND the door spurs */
  tiles: Tile[]
  houses: HousePlacement[]
  trees: TreePlacement[]
}

export const MANOR_THRESHOLD_BYTES = 20 * 1024 ** 3
export const COTTAGE_THRESHOLD_BYTES = 60 * 1024 ** 2

/** House variant from folder type and size (very large wins, tiny folders are cottages). */
export function chooseVariant(f: Pick<FolderView, 'sizeBytes' | 'category'>): HouseVariant {
  if (f.sizeBytes >= MANOR_THRESHOLD_BYTES) return 'manor'
  if (f.sizeBytes < COTTAGE_THRESHOLD_BYTES) return 'cottage'
  const byCategory: Record<FolderCategory, HouseVariant> = {
    document: 'library', media: 'studio', code: 'workshop', archive: 'manor', general: 'cottage',
  }
  return byCategory[f.category]
}

// Small deterministic PRNG so the same folders always give the same village.
function hashString(s: string): number {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) }
  return h >>> 0
}
function mulberry32(seed: number) {
  let a = seed
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const key = (r: number, c: number) => `${r},${c}`

/** Island grows in steps of 2 tiles as the folder count rises; 9x9 for up to 4 folders, 11x11 up to 10. */
export function gridSizeFor(count: number): number {
  if (count <= 4) return 9
  return 11 + 2 * Math.floor(Math.max(0, count - 1) / 10)
}

/** Central plaza (radius 1) plus four arms that sway sideways, like the concept art. */
function buildRoads(size: number): Set<string> {
  const c = (size - 1) / 2
  const road = new Set<string>()
  const add = (r: number, col: number) => { if (r >= 0 && col >= 0 && r < size && col < size) road.add(key(r, col)) }
  for (let r = c - 1; r <= c + 1; r++) for (let col = c - 1; col <= c + 1; col++) add(r, col)
  const arms: Array<{ dr: number; dc: number; sway: number }> = [
    { dr: 0, dc: 1, sway: 1 }, { dr: 1, dc: 0, sway: -1 }, { dr: 0, dc: -1, sway: -1 }, { dr: -1, dc: 0, sway: 1 },
  ]
  for (const { dr, dc, sway } of arms) {
    for (let k = 2; k <= c; k++) {
      const off = k >= 4 ? sway : 0
      const pr = dc === 0 ? 1 : 0 // perpendicular axis
      const pc = dc === 0 ? 0 : 1
      add(c + dr * k + pr * off, c + dc * k + pc * off)
      if (k === 3) add(c + dr * k + pr * sway, c + dc * k + pc * sway) // connector so the bend stays edge-connected
    }
  }
  return road
}

const DIRS4: Array<[number, number]> = [[1, 0], [0, 1], [-1, 0], [0, -1]]
const RING8: Array<[number, number]> = [[-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, -1], [1, 0], [1, 1]]
/** tiles up-screen of a house that its roof and walls hide */
const SHADOW: Array<[number, number]> = [[-1, -1], [-2, -2], [-1, 0], [0, -1], [-2, -1], [-1, -2]]

/** The three tiles along the door's wall, in front of the house. */
function frontCells(r: number, c: number, facing: Facing): Cell[] {
  return facing === 'row+'
    ? [{ row: r + 1, col: c - 1 }, { row: r + 1, col: c }, { row: r + 1, col: c + 1 }]
    : [{ row: r - 1, col: c + 1 }, { row: r, col: c + 1 }, { row: r + 1, col: c + 1 }]
}

type Rect = { x0: number; x1: number; y0: number; y1: number }
const hit = (a: Rect, b: Rect) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1
/** The house tile's bottom vertex in world space: where the sprite (and its signboard) are anchored. */
const baseOf = (r: number, c: number) => { const p = gridToScreen(r, c); return { x: p.x, y: p.y + TILE_H } }
/** Grid cells whose centre lies under a house's signboard (the sign stands on the grass tile at (r, c+1)). */
function signCellsOf(r: number, c: number, spec: HouseSpec): Cell[] {
  const b = baseOf(r, c)
  const rect = signRectFor(spec, b.x, b.y)
  const out: Cell[] = []
  for (let rr = r - 4; rr <= r + 3; rr++) for (let cc = c - 2; cc <= c + 5; cc++) {
    const p = gridToScreen(rr, cc)
    const cx = p.x, cy = p.y + TILE_H / 2
    if (cx >= rect.x0 && cx <= rect.x1 && cy >= rect.y0 && cy <= rect.y1) out.push({ row: rr, col: cc })
  }
  if (!out.some(o => o.row === r && o.col === c + 1)) out.push({ row: r, col: c + 1 })
  return out
}

interface Pass { gap: number; maxSpur: number }
const PASSES: Pass[] = [{ gap: 2, maxSpur: 3 }, { gap: 1, maxSpur: 3 }, { gap: 1, maxSpur: 5 }, { gap: 0, maxSpur: 7 }]

/**
 * Layout rules enforced for every folder:
 *  - a house always stands on a grass tile that is never a road tile;
 *  - the tiles beside and behind it (and in front, for wide sprites) are never road, so the
 *    sprite does not look like it stands on the road;
 *  - a cobblestone spur connects the tile in front of the door (derived from the sprite's door
 *    anchor) to the main road, and it never passes under or behind another house;
 *  - trees and props never sit on, or directly in front of, a spur.
 */
export function generateVillage(folders: FolderView[]): VillageLayout {
  const it = generateVillageSteps(folders)
  for (;;) { const r = it.next(); if (r.done) return r.value }
}

/**
 * The same layout, as a generator that yields after each house plot is searched (and after each retry on a bigger island),
 * so a caller can run it in short slices between frames instead of blocking the page for a big folder.
 */
export function* generateVillageSteps(folders: FolderView[]): Generator<void, VillageLayout, void> {
  // Never drop a house or bend a rule: if the island is too small for every folder to get a valid
  // plot, grow it by two tiles and try again.
  let size = gridSizeFor(folders.length)
  let layout = yield* layoutAtSize(folders, size)
  for (let i = 0; i < 6 && layout.houses.length < folders.length; i++) {
    size += 2
    layout = yield* layoutAtSize(folders, size)
  }
  if (layout.houses.length < folders.length) console.warn('[villageGenerator] could not place every folder')
  return layout
}

function* layoutAtSize(folders: FolderView[], size: number): Generator<void, VillageLayout, void> {
  const mid = (size - 1) / 2
  const mainRoad = buildRoads(size)
  const spurSet = new Set<string>()
  const isRoad = (r: number, c: number) => mainRoad.has(key(r, c)) || spurSet.has(key(r, c))
  const inBounds = (r: number, c: number) => r >= 0 && c >= 0 && r < size && c < size
  const cheb = (r: number, c: number) => Math.max(Math.abs(r - mid), Math.abs(c - mid))
  const fountain = key(mid, mid)

  const houseTiles = new Set<string>()
  const protectedCells = new Set<string>() // house tile + side/back ring (+ front row for wide sprites)
  const frontRows = new Set<string>() // front tiles of placed houses: a spur may cross them, another house may not stand on them
  const shadowCells = new Set<string>()
  const signCellKeys = new Set<string>() // grass under every placed signboard: no road, no trees
  const placedHouseRects: Rect[] = []
  const placedSignRects: Rect[] = []
  const signAll: Cell[] = []

  const cands: Array<{ r: number; c: number; ang: number; rad: number }> = []
  for (let r = 1; r < size - 1; r++) {
    for (let c = 1; c < size - 1; c++) {
      if (mainRoad.has(key(r, c)) || cheb(r, c) < 2) continue
      cands.push({ r, c, ang: Math.atan2(r - mid, c - mid), rad: cheb(r, c) })
    }
  }

  /** Shortest 4-connected grass route from `ent` to any road tile; [] if `ent` already is road. */
  function findSpur(ent: Cell, blocked: (r: number, c: number) => boolean, maxLen: number): Cell[] | null {
    if (isRoad(ent.row, ent.col)) return []
    if (!inBounds(ent.row, ent.col) || blocked(ent.row, ent.col)) return null
    const seen = new Set([key(ent.row, ent.col)])
    let frontier: Cell[][] = [[ent]]
    while (frontier.length) {
      const next: Cell[][] = []
      for (const path of frontier) {
        const cur = path[path.length - 1]
        for (const [dr, dc] of DIRS4) if (isRoad(cur.row + dr, cur.col + dc)) return path
        if (path.length >= maxLen) continue
        for (const [dr, dc] of DIRS4) {
          const nr = cur.row + dr, nc = cur.col + dc
          const k = key(nr, nc)
          if (!inBounds(nr, nc) || seen.has(k) || blocked(nr, nc)) continue
          seen.add(k)
          next.push([...path, { row: nr, col: nc }])
        }
      }
      frontier = next
    }
    return null
  }

  const n = folders.length
  const wantRad = mid - 2
  const houses: HousePlacement[] = []
  // Biggest folders choose their plots first so wide manors get room.
  const order = [...folders].sort((a, b) => b.sizeBytes - a.sizeBytes)

  folderLoop: for (let i = 0; i < order.length; i++) {
    yield
    const folder = order[i]
    const variant = chooseVariant(folder)
    const spec = HOUSE_SPEC[variant]
    const facing = facingOf(spec)
    const target = -Math.PI * 0.75 + (2 * Math.PI * i) / n

    for (const pass of PASSES) {
      let best: { r: number; c: number; ent: Cell; spur: Cell[]; score: number; sCells: Cell[]; hRect: Rect; sRect: Rect } | null = null
      for (const cd of cands) {
        const { r, c } = cd
        const tk = key(r, c)
        if (protectedCells.has(tk) || frontRows.has(tk) || houseTiles.has(tk) || spurSet.has(tk) || signCellKeys.has(tk)) continue
        if (RING8.some(([dr, dc]) => houseTiles.has(key(r + dr, c + dc)))) continue
        // keep spacing between house tiles
        let crowded = false
        for (let dr = -pass.gap; dr <= pass.gap && !crowded; dr++) for (let dc = -pass.gap; dc <= pass.gap; dc++) if (houseTiles.has(key(r + dr, c + dc))) { crowded = true; break }
        if (crowded) continue

        const ent = entranceOf(spec, r, c)
        if (!inBounds(ent.row, ent.col) || houseTiles.has(key(ent.row, ent.col)) || protectedCells.has(key(ent.row, ent.col))) continue

        // ring around the foundation must be grass; the front row is exempt unless the sprite is wide
        const front = new Set(frontCells(r, c, facing).map(f => key(f.row, f.col)))
        let ringOk = true
        for (const [dr, dc] of RING8) {
          const rr = r + dr, cc = c + dc
          const k = key(rr, cc)
          if (!isRoad(rr, cc)) continue
          const isEntrance = rr === ent.row && cc === ent.col
          if (isEntrance) continue
          if (front.has(k) && !spec.strictRing) continue
          ringOk = false; break
        }
        if (!ringOk) continue
        // this house's roof must not hide an existing spur
        if (SHADOW.some(([dr, dc]) => spurSet.has(key(r + dr, c + dc)))) continue

        // signboard: its tiles must be grass, and it must not cover or be covered by another house or sign
        const sCells = signCellsOf(r, c, spec)
        if (sCells.some(sc => isRoad(sc.row, sc.col) || key(sc.row, sc.col) === fountain || key(sc.row, sc.col) === key(ent.row, ent.col))) continue
        if (!inBounds(r, c + 1)) continue
        const bse = baseOf(r, c)
        const sRect = signRectFor(spec, bse.x, bse.y)
        const hRect = houseRectFor(spec, bse.x, bse.y)
        if (placedHouseRects.some(hr => hit(sRect, hr)) || placedSignRects.some(sr => hit(hRect, sr) || hit(sRect, sr))) continue
        const ownSign = new Set(sCells.map(sc => key(sc.row, sc.col)))

        const ownRing = new Set<string>([tk, ...RING8.map(([dr, dc]) => key(r + dr, c + dc))])
        ownRing.delete(key(ent.row, ent.col))
        // the spur may run along the door wall (a front walkway) unless the sprite is wide
        if (!spec.strictRing) for (const f of front) ownRing.delete(f)
        const blocked = (rr: number, cc: number) => {
          const k = key(rr, cc)
          return k === fountain || houseTiles.has(k) || protectedCells.has(k) || shadowCells.has(k) || ownRing.has(k) || ownSign.has(k)
        }
        const spur = findSpur(ent, blocked, pass.maxSpur)
        if (!spur) continue

        let da = Math.abs(cd.ang - target) % (2 * Math.PI)
        if (da > Math.PI) da = 2 * Math.PI - da
        const score = da + 0.35 * Math.abs(cd.rad - wantRad) + 0.2 * spur.length
        if (!best || score < best.score) best = { r, c, ent, spur, score, sCells, hRect, sRect }
      }
      if (!best) continue

      houseTiles.add(key(best.r, best.c))
      protectedCells.add(key(best.r, best.c))
      const frontKeys = new Set(frontCells(best.r, best.c, facing).map(f => key(f.row, f.col)))
      for (const [dr, dc] of RING8) {
        const k = key(best.r + dr, best.c + dc)
        if (best.r + dr === best.ent.row && best.c + dc === best.ent.col) continue
        if (frontKeys.has(k) && !spec.strictRing) { frontRows.add(k); continue }
        protectedCells.add(k)
      }
      frontKeys.forEach(k => { if (!spec.strictRing) frontRows.add(k) })
      for (const [dr, dc] of SHADOW) shadowCells.add(key(best.r + dr, best.c + dc))
      for (const s of best.spur) spurSet.add(key(s.row, s.col))
      for (const sc of best.sCells) { shadowCells.add(key(sc.row, sc.col)); signCellKeys.add(key(sc.row, sc.col)); signAll.push(sc) }
      placedHouseRects.push(best.hRect); placedSignRects.push(best.sRect)
      houses.push({ folder, variant, row: best.r, col: best.c, facing, entrance: best.ent, spur: best.spur })
      continue folderLoop
    }
    // No valid plot at this island size: leave the house out; generateVillage retries on a bigger island.
  }

  // Tiles kept clear of trees and props: house tiles, the sign area, the doorway and the route to it.
  const reserved = new Set<string>([...houseTiles, fountain, ...signCellKeys])
  for (const sc of signAll) { reserved.add(key(sc.row + 1, sc.col)); reserved.add(key(sc.row, sc.col + 1)); reserved.add(key(sc.row + 1, sc.col + 1)) }
  for (const h of houses) {
    reserved.add(key(h.row + 1, h.col)); reserved.add(key(h.row, h.col + 1)); reserved.add(key(h.row + 1, h.col + 1))
    for (const s of [h.entrance, ...h.spur]) {
      reserved.add(key(s.row, s.col))
      // canopies hide what lies up-screen of them, so also keep the tiles just in front of the path clear
      reserved.add(key(s.row + 1, s.col)); reserved.add(key(s.row, s.col + 1)); reserved.add(key(s.row + 1, s.col + 1))
    }
  }

  const rand = mulberry32(hashString(folders.map(f => f.id).join('|')))
  const props: PropPlacement[] = [{ id: 'fountain', kind: 'fountain', row: mid, col: mid, scale: 1, flip: false }]
  const trees: TreePlacement[] = []
  const tiles: Tile[] = []
  let benches = 0
  const nearRoad = (r: number, c: number, d: number) => {
    for (let dr = -d; dr <= d; dr++) for (let dc = -d; dc <= d; dc++) if (isRoad(r + dr, c + dc)) return true
    return false
  }
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      const k = key(r, c)
      const kind: TileKind = isRoad(r, c) ? 'road' : 'grass'
      tiles.push({ row: r, col: c, kind })
      if (kind !== 'grass' || reserved.has(k)) continue
      const ring = cheb(r, c)
      // Dense trees toward the island's edge and corners, sparse near the plaza.
      const corner = Math.abs(r - mid) >= mid - 1 && Math.abs(c - mid) >= mid - 1
      const p = corner ? 0.7 : ring >= mid ? 0.45 : ring >= 3 ? 0.22 : 0.04
      const roll = rand()
      if (roll < p) {
        trees.push({ id: `tree-${r}-${c}`, row: r, col: c, scale: 0.85 + rand() * 0.35, flip: rand() < 0.5 })
      } else if (ring <= 3 && nearRoad(r, c, 1) && rand() < 0.2) {
        if (benches < 1 && ring === 2) { benches++; props.push({ id: `bench-${r}-${c}`, kind: 'bench', row: r, col: c, scale: 1, flip: r < mid }) }
        else props.push({ id: `flowers-${r}-${c}`, kind: 'flowers', row: r, col: c, scale: 0.9 + rand() * 0.3, flip: rand() < 0.5 })
      }
    }
  }
  return { size, tiles, houses, trees, props }
}
