import { perfAdd, perfTime } from './perf'
import { boxHeightEm, clearanceField, fitBox, shorten, textBlockWidthEm, textWidthEm, twoLineSplits } from './labelFit'

/** the smallest font size (degrees of arc) that is readable (about 9 px) at the closest zoom: names are shrunk to this before they are shortened */
const MIN_READABLE_DEG = 0.16
/** a drive's name lies within this many degrees of the opening view's centre, where text is still close to face-on */
const DRIVE_LABEL_REACH_DEG = 44
import { IS_LIVE } from '../data/dataSource'
import * as pcNs from 'polygon-clipping'
import { formatBytes, type StorageNode } from '../data/mockStorageProvider'
import type { FolderCategory } from '../data/types'

/**
 * Planet layout: turns the storage tree into organic, continent-shaped territories on a sphere.
 *
 * How the geometry is built (all deterministic: same data, same planet)
 *  1. Every drive gets a continent. Its outline is a star-shaped "blob" (a radial function with
 *     several harmonics, so it has bays and peninsulas) drawn in a Lambert azimuthal EQUAL-AREA
 *     plane centred on the drive. In that plane a planar area equals the spherical area.
 *  2. A drive's contents are split with an area-weighted power diagram (a weighted Voronoi
 *     diagram): one cell per folder, one for the drive's free space, one for "loose files" that
 *     sit directly in a folder. Seeds are Lloyd-relaxed so cells stay compact, and cell weights
 *     are adjusted until every cell's area matches its byte share. Cells are clipped to the parent
 *     region with exact polygon clipping, so children tile their parent with no gaps or overlaps.
 *     The same step is repeated inside every folder that has sub-folders.
 *  3. One smooth, multi-octave noise WARP is applied to every vertex of every region (after the
 *     edges are densified). It turns straight power-diagram borders and the smooth blob into
 *     wiggly coastlines and borders. Because it is a single continuous map applied to shared
 *     vertices, nesting and shared borders survive; and the area of each warped cell is what the
 *     area-weighting measures, so the warp does not break the size encoding.
 *  4. Rings are projected back to lon/lat for the globe renderer.
 *
 * Size encoding and its limits: a drive's area follows its CAPACITY (0.055 of the sphere per TiB),
 * and each region's area follows its byte share of its parent. A folder smaller than MIN_SHARE of
 * its parent is drawn at MIN_SHARE so it stays visible and selectable; the others shrink slightly
 * to pay for it. `measureLayout` reports the measured error of every region.
 */

// the package ships a default export object; some toolchains only expose it as `default`
const pc = ((pcNs as unknown as { default?: typeof pcNs }).default ?? pcNs) as typeof pcNs
type Multi = pcNs.MultiPolygon

export type RegionKind = 'drive' | 'folder' | 'free' | 'files'
export type LonLat = [number, number]

export interface GlobeRegion {
  id: string
  parentId: string | null
  /** the drive this region belongs to */
  driveId: string
  name: string
  kind: RegionKind
  /** 0 = drive (and its free space), 1 = top-level folder, ... */
  depth: number
  /** sibling order, used to vary colours */
  index: number
  category: FolderCategory
  /** bytes this region stands for (free space: the drive's free bytes, files: loose files) */
  bytes: number
  node: StorageNode | null
  /** the largest piece of the outline (clockwise, closed) */
  ring: LonLat[]
  /** every piece of the region (almost always exactly one) */
  pieces: LonLat[][]
  /** an interior point (pole of inaccessibility) for labels and camera focus */
  center: { lat: number; lng: number }
  /** angular radius (degrees) of the smallest circle around `center` that holds the region */
  radiusDeg: number
  /** radius (degrees) of the largest circle around `center` that fits inside the region */
  inscribedDeg: number
  /** area the layout produced, as a fraction of the whole sphere (4π sr) */
  areaFraction: number
  /** area this region would have if it were exactly proportional to its bytes */
  idealFraction: number
  /** area the solver aimed for (equals ideal unless the minimum-size floor applied) */
  targetFraction: number
  /** true when the region was enlarged to the minimum drawable size */
  floored: boolean
  /**
   * In-region name: the text, the largest text height (degrees of arc) at which it fits entirely
   * inside the region, and its rotation (degrees clockwise from the parallel) chosen to fit best.
   */
  label: RegionLabel
}

/**
 * The name printed on a region. `text` is what is drawn (shortened with an ellipsis when the full name does not
 * fit), `sizeDeg` the font size in degrees of arc (0 = nothing fits: never drawn), `angleDeg` the text direction
 * counter-clockwise from east, (lat, lng) the centre of the text box, and widthDeg/heightDeg that box's size in
 * degrees of arc, margin not included. The box is guaranteed to lie inside the region's largest piece.
 */
export interface RegionLabel {
  text: string
  sizeDeg: number
  rotationDeg: number
  angleDeg: number
  lat: number
  lng: number
  widthDeg: number
  heightDeg: number
}

export interface GlobeLayout {
  regions: GlobeRegion[]
  byId: Map<string, GlobeRegion>
  maxDepth: number
  /** shallow-water rim drawn under each continent */
  shelves: Array<{ id: string; driveId: string; ring: LonLat[] }>
}

type Pt = [number, number]
const D2R = Math.PI / 180
const TAU = Math.PI * 2
const TIB = 1024 ** 4
/** sphere fraction per TiB of drive capacity (a 2 TiB drive covers 11% of the planet) */
const FRACTION_PER_TIB = 0.055
const MAX_DRIVE_FRACTION = 0.1
/** smallest continent (share of the sphere): keeps any drive readable and selectable */
const MIN_UNKNOWN_DRIVE_FRACTION = 0.05
/** smallest share of its parent a region is drawn at */
const MIN_SHARE = 0.018
/** the globe's opening view (kept in step with HOME_VIEW in GlobeView) */
const HOME_LAT = 2, HOME_LNG = 2

const wrapLon = (l: number) => ((((l + 180) % 360) + 360) % 360) - 180

/** inverse Lambert azimuthal equal-area (unit sphere, plane radius up to 2) */
function inverse(x: number, y: number, lat0: number, lon0: number): LonLat {
  const rho = Math.hypot(x, y)
  if (rho < 1e-12) return [lon0, lat0]
  const c = 2 * Math.asin(Math.min(1, rho / 2))
  const sc = Math.sin(c), cc = Math.cos(c)
  const p0 = lat0 * D2R
  const lat = Math.asin(Math.max(-1, Math.min(1, cc * Math.sin(p0) + (y * sc * Math.cos(p0)) / rho)))
  const lon = lon0 * D2R + Math.atan2(x * sc, rho * Math.cos(p0) * cc - y * Math.sin(p0) * sc)
  return [wrapLon(lon / D2R), lat / D2R]
}

/** forward Lambert azimuthal equal-area (inverse of `inverse`) */
function forward(lon: number, lat: number, lat0: number, lon0: number): Pt {
  const p = lat * D2R, p0 = lat0 * D2R, dl = (lon - lon0) * D2R
  const k = Math.sqrt(2 / (1 + Math.sin(p0) * Math.sin(p) + Math.cos(p0) * Math.cos(p) * Math.cos(dl)))
  return [k * Math.cos(p) * Math.sin(dl), k * (Math.cos(p0) * Math.sin(p) - Math.sin(p0) * Math.cos(p) * Math.cos(dl))]
}
const inRing = (x: number, y: number, ring: Pt[]) => {
  let ins = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j]
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) ins = !ins
  }
  return ins
}
/**
 * Largest text height (degrees) at which `text` lies fully inside `ring` (warped plane), and the
 * rotation that allows it. Text is a rectangle centred on `p`; it fits when a grid of points over
 * the rectangle all fall inside the region.
 */
function fitLabel(text: string, ring: Pt[], holes: Pt[][], lat0: number, lon0: number, maxDeg: number, withinOpeningDeg?: number): RegionLabel {
  if (withinOpeningDeg !== undefined) {
    // the name must lie within this many degrees of the point the camera faces on opening, so it is not flattened by the rim;
    // when the continent has no such part at all, fall back to the whole outline
    const near = fitLabelIn(text, ring, holes, lat0, lon0, maxDeg, withinOpeningDeg)
    if (near.sizeDeg > 0) return near
  }
  return fitLabelIn(text, ring, holes, lat0, lon0, maxDeg)
}
function fitLabelIn(text: string, ring: Pt[], holes: Pt[][], lat0: number, lon0: number, maxDeg: number, withinOpeningDeg?: number): RegionLabel {
  return perfTime('layout.fitLabel', () => {
    const reach = withinOpeningDeg === undefined ? undefined : (x: number, y: number) => {
      const [lon, lat] = inverse(x, y, lat0, lon0)
      return angleDegBetween(OPENING_CAMERA.lat, OPENING_CAMERA.lng, lat, lon) <= withinOpeningDeg
    }
    const field = clearanceField(ring, holes ?? []) // (a region always has a holes list; the default only protects against a half-built polygon)
    // "angle from east" at a point of the plane: the plane is a projection, so east differs from place to place
    const axes = (cx: number, cy: number, ang: number): Pt => {
      const [lon, lat] = inverse(cx, cy, lat0, lon0)
      const e = 0.3
      const q = forward(lon + (Math.cos(ang) * e) / Math.max(0.2, Math.cos(lat * D2R)), lat + Math.sin(ang) * e, lat0, lon0)
      const len = Math.hypot(q[0] - cx, q[1] - cy) || 1
      return [(q[0] - cx) / len, (q[1] - cy) / len]
    }
    const maxSize = maxDeg * D2R
    const fit = (t: string) => {
      const lines = t.split('\n').length
      return { t, fit: fitBox(field, textBlockWidthEm(t), maxSize, axes, boxHeightEm(lines), withinOpeningDeg === undefined ? undefined : [0, 15, -15, 30, -30], reach) }
    }
    // Shrink first, truncate last: the full name on one line at whatever size fits (it only needs to reach what is readable
    // at the closest zoom); two lines when that is clearly larger; an ellipsis only when even that is below the readable size.
    let chosen = fit(text)
    // A break at a space needs a clear gain. A name without spaces (WindowsApps, MySQL, MongoDB) is never broken unless it is
    // a very long word and breaking it gains a lot: a short product name is shrunk instead, so no break is ever invented.
    const hasSpace = text.includes(' ')
    if (hasSpace || text.length > 12) {
      const need = hasSpace ? 1.25 : 1.6
      for (const t of twoLineSplits(text).slice(0, 2)) {
        const two = fit(t)
        if (two.fit.size > chosen.fit.size * need) chosen = two
      }
    }
    if (chosen.fit.size < MIN_READABLE_DEG * D2R) {
      const fullEm = textWidthEm(text)
      for (const frac of [0.75, 0.55, 0.4]) {
        const t = shorten(text, fullEm * frac)
        if (!t) continue
        const cur = fit(t)
        if (cur.fit.size >= MIN_READABLE_DEG * D2R) { chosen = cur; break }
      }
    }
    const f = chosen.fit
    if (f.size <= 0) return { text: chosen.t, sizeDeg: 0, rotationDeg: 0, angleDeg: 0, lat: 0, lng: 0, widthDeg: 0, heightDeg: 0 }
    const [lng, lat] = inverse(f.cx, f.cy, lat0, lon0)
    const sizeDeg = f.size / D2R
    return { text: chosen.t, sizeDeg, rotationDeg: -(f.angle / D2R), angleDeg: f.angle / D2R, lat, lng, widthDeg: sizeDeg * textBlockWidthEm(chosen.t), heightDeg: sizeDeg * boxHeightEm(chosen.t.split('\n').length) }
  })
}

const unit = ([lon, lat]: LonLat): [number, number, number] => {
  const la = lat * D2R, lo = lon * D2R
  return [Math.cos(la) * Math.cos(lo), Math.cos(la) * Math.sin(lo), Math.sin(la)]
}
const angleBetween = (a: [number, number, number], b: [number, number, number]) =>
  Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2])))

/** signed spherical area (steradians) of a ring, by a triangle fan of geodesic triangles */
export function sphericalAreaSr(ring: LonLat[]): number {
  const v = ring.map(unit)
  const a = v[0]
  let sum = 0
  for (let i = 1; i < v.length - 1; i++) {
    const b = v[i], c = v[i + 1]
    const triple = a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0])
    const dot = (x: number[], y: number[]) => x[0] * y[0] + x[1] * y[1] + x[2] * y[2]
    sum += 2 * Math.atan2(triple, 1 + dot(a, b) + dot(b, c) + dot(c, a))
  }
  return sum
}

// ---------------------------------------------------------------------------------------------
// deterministic noise
// ---------------------------------------------------------------------------------------------
function mulberry(seed: number) {
  let a = seed | 0
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const hashStr = (s: string) => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0 }

function lattice(ix: number, iy: number, s: number): number {
  let h = Math.imul(ix | 0, 374761393) ^ Math.imul(iy | 0, 668265263) ^ Math.imul(s | 0, 1274126177)
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  h ^= h >>> 16
  return ((h >>> 0) / 4294967295) * 2 - 1
}
/** smooth value noise in [-1, 1] */
function noise(x: number, y: number, s: number): number {
  const x0 = Math.floor(x), y0 = Math.floor(y)
  const fx = x - x0, fy = y - y0
  const u = fx * fx * fx * (fx * (fx * 6 - 15) + 10), v = fy * fy * fy * (fy * (fy * 6 - 15) + 10)
  const a = lattice(x0, y0, s), b = lattice(x0 + 1, y0, s), c = lattice(x0, y0 + 1, s), d = lattice(x0 + 1, y0 + 1, s)
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v
}

type Warp = (x: number, y: number) => Pt
/** smooth, multi-octave displacement field; its gradient stays below ~0.7 so it never folds the plane */
function makeWarp(seed: number, k: number): Warp {
  // The last two octaves are fine enough to bend the edges of small nested regions (a few percent of a continent wide);
  // the warp is one continuous map of the plane, so regions sharing an edge keep sharing it (no gaps, no overlaps).
  const oct: Array<[number, number]> = [[2.1 / k, 0.055 * k], [4.7 / k, 0.02 * k], [10.5 / k, 0.009 * k], [19 / k, 0.0085 * k], [37 / k, 0.0042 * k], [71 / k, 0.0018 * k]]
  return (x, y) => {
    let dx = 0, dy = 0
    for (let o = 0; o < oct.length; o++) {
      const [f, a] = oct[o]
      dx += a * noise(x * f + o * 7.31, y * f + o * 3.17, seed + o)
      dy += a * noise(x * f + o * 5.13 + 40.5, y * f + o * 9.77 + 12.3, seed + o + 11)
    }
    return [x + dx, y + dy]
  }
}

// ---------------------------------------------------------------------------------------------
// planar polygon helpers
// ---------------------------------------------------------------------------------------------
function densify(ring: Pt[], step: number): Pt[] {
  const out: Pt[] = []
  const n = ring.length
  for (let i = 0; i < n; i++) {
    const a = ring[i], b = ring[(i + 1) % n]
    const m = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / step))
    for (let j = 0; j < m; j++) out.push([a[0] + ((b[0] - a[0]) * j) / m, a[1] + ((b[1] - a[1]) * j) / m])
  }
  return out
}
const openRing = (r: Pt[]): Pt[] => {
  const a = r[0], b = r[r.length - 1]
  return a[0] === b[0] && a[1] === b[1] ? r.slice(0, -1) : r
}
const shoelace = (r: Pt[]) => {
  let s = 0
  for (let i = 0; i < r.length; i++) { const [x1, y1] = r[i], [x2, y2] = r[(i + 1) % r.length]; s += x1 * y2 - x2 * y1 }
  return s / 2
}
/** area of a (multi)polygon after the warp, outer rings minus holes */
function warpedArea(multi: Multi, warp: Warp): number {
  let total = 0
  for (const poly of multi) poly.forEach((ring, i) => {
    const a = Math.abs(shoelace(densify(openRing(ring as Pt[]), 0.02).map(([x, y]) => warp(x, y))))
    total += i === 0 ? a : -a
  })
  return total
}
function inMulti(x: number, y: number, multi: Multi): boolean {
  let inside = false
  for (const poly of multi) for (const ring of poly) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i], [xj, yj] = ring[j]
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside
    }
  }
  return inside
}
/** keep the part of a convex polygon where a*x + b*y <= c */
function clipHalf(poly: Pt[], a: number, b: number, c: number): Pt[] {
  const out: Pt[] = []
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i], q = poly[(i + 1) % poly.length]
    const dp = a * p[0] + b * p[1] - c, dq = a * q[0] + b * q[1] - c
    if (dp <= 0) out.push(p)
    if ((dp < 0 && dq > 0) || (dp > 0 && dq < 0)) {
      const t = dp / (dp - dq)
      out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t])
    }
  }
  return out
}

/** star-shaped organic outline: a radial function with harmonics 1..11 (bays, peninsulas, lobes) */
function makeBlob(R: number, seed: number): Pt[] {
  const rnd = mulberry(seed)
  const amp = [0, 0.09, 0.17, 0.14, 0.1, 0.075, 0.055, 0.04, 0.03, 0.025, 0.02, 0.015]
  const phase = amp.map(() => rnd() * TAU)
  const gain = amp.map(() => 0.6 + 0.8 * rnd())
  const stretch = 0.88 + 0.3 * rnd(), tilt = rnd() * Math.PI
  const N = 260
  const pts: Pt[] = []
  for (let i = 0; i < N; i++) {
    const th = (TAU * i) / N
    let s = 1
    for (let k = 1; k < amp.length; k++) s += amp[k] * gain[k] * Math.cos(k * th + phase[k])
    s = Math.max(0.45, s)
    let x = R * s * Math.cos(th), y = R * s * Math.sin(th)
    // gentle elongation so continents are not all roundish
    const ct = Math.cos(tilt), st = Math.sin(tilt)
    const u = x * ct + y * st, v = -x * st + y * ct
    x = (u * stretch) * ct - (v / stretch) * st
    y = (u * stretch) * st + (v / stretch) * ct
    pts.push([x, y])
  }
  return pts
}

// ---------------------------------------------------------------------------------------------
// area-weighted partition of a planar domain (power diagram, Lloyd-relaxed)
// ---------------------------------------------------------------------------------------------
interface Item { key: string; share: number; fixed?: boolean }

/**
 * The weighted partition is by far the costliest step (a Lloyd-relaxed power diagram per folder). The planet is
 * rebuilt whenever the live tree learns something, but a folder's partition only depends on its own shape, its
 * children's shares and the warp, so identical inputs reuse the earlier answer: a rebuild after new data costs only
 * the folders that actually changed. Results are treated as immutable by every caller.
 */
const partitionCache = new Map<string, Map<string, { geom: Multi; share: number }>>()
const PARTITION_CACHE_MAX = 4000
function partitionKey(domain: Multi, items: Item[], warp: Warp, seed: number, fixedAngle?: number): string {
  let h1 = 2166136261, h2 = 5381
  const mix = (v: number) => { const q = Math.round(v * 1e9) | 0; h1 = Math.imul(h1 ^ q, 16777619); h2 = (Math.imul(h2, 33) ^ q) | 0 }
  for (const poly of domain) { mix(poly.length); for (const ring of poly) { mix(ring.length); for (const p of ring) { mix(p[0]); mix(p[1]) } } }
  for (const probe of [[0.113, 0.207], [-0.31, 0.42], [0.55, -0.08]]) { const w = warp(probe[0], probe[1]); mix(w[0]); mix(w[1]) }
  return `${seed}|${fixedAngle ?? ''}|${h1 >>> 0}.${h2 >>> 0}|${items.map(i => `${i.key}:${i.share.toPrecision(12)}${i.fixed ? 'f' : ''}`).join(',')}`
}
function* partition(domain: Multi, items: Item[], warp: Warp, seed: number, fixedAngle?: number): Generator<void, Map<string, { geom: Multi; share: number }>, void> {
  const key = partitionKey(domain, items, warp, seed, fixedAngle)
  const hit = partitionCache.get(key)
  if (hit) { perfAdd('layout.partition.cached'); partitionCache.delete(key); partitionCache.set(key, hit); return hit }
  const t0 = performance.now()
  const out = yield* partitionImpl(domain, items, warp, seed, fixedAngle)
  perfAdd('layout.partition', performance.now() - t0) // wall time, including the pauses between slices
  partitionCache.set(key, out)
  if (partitionCache.size > PARTITION_CACHE_MAX) partitionCache.delete(partitionCache.keys().next().value as string)
  return out
}
/** A generator: it yields between chunks of work, so the caller can run it in short slices (see useStagedLayout). */
function* partitionImpl(domain: Multi, items: Item[], warp: Warp, seed: number, fixedAngle?: number): Generator<void, Map<string, { geom: Multi; share: number }>, void> {
  const n = items.length
  const out = new Map<string, { geom: Multi; share: number }>()
  if (n === 1) { out.set(items[0].key, { geom: domain, share: 1 }); return out }
  const rnd = mulberry(seed)

  // regular sample grid over the domain; each sample carries the warped area it stands for
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
  for (const poly of domain) for (const p of poly[0]) { x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]); x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]) }
  const h = Math.sqrt(((x1 - x0) * (y1 - y0) * 0.65) / 14000)
  const sx: number[] = [], sy: number[] = [], sw: number[] = []
  const e = 0.0015
  for (let y = y0 + h / 2; y < y1; y += h) for (let x = x0 + h / 2; x < x1; x += h) {
    if (!inMulti(x, y, domain)) continue
    const [ax, ay] = warp(x + e, y), [bx, by] = warp(x - e, y), [cx, cy] = warp(x, y + e), [dx, dy] = warp(x, y - e)
    const jxx = (ax - bx) / (2 * e), jyx = (ay - by) / (2 * e), jxy = (cx - dx) / (2 * e), jyy = (cy - dy) / (2 * e)
    sx.push(x); sy.push(y); sw.push(h * h * (jxx * jyy - jxy * jyx))
  }
  const m = sx.length
  let total = 0, mx = 0, my = 0
  for (let i = 0; i < m; i++) { total += sw[i]; mx += sx[i]; my += sy[i] }
  mx /= m; my /= m

  // minimum drawable size, then renormalise
  const share = items.map(i => i.share)
  for (let pass = 0; pass < 4; pass++) {
    let fixedMass = 0, freeMass = 0
    share.forEach(s => { if (s <= MIN_SHARE) fixedMass += MIN_SHARE; else freeMass += s })
    const k = (1 - fixedMass) / freeMass
    for (let i = 0; i < n; i++) share[i] = share[i] <= MIN_SHARE ? MIN_SHARE : share[i] * k
  }
  const target = share.map(s => s * total)

  // initial seeds: the free-space seed sits toward the coast, the others by farthest-point sampling
  const S: Pt[] = new Array(n)
  const fixedIdx = items.findIndex(i => i.fixed)
  if (fixedIdx >= 0) {
    const rndAng = rnd() * TAU
    const ang = fixedAngle ?? rndAng, dx = Math.cos(ang), dy = Math.sin(ang)
    let best = 0, bestV = -Infinity
    for (let i = 0; i < m; i++) { const v = (sx[i] - mx) * dx + (sy[i] - my) * dy; if (v > bestV) { bestV = v; best = i } }
    S[fixedIdx] = [mx + (sx[best] - mx) * 0.7, my + (sy[best] - my) * 0.7]
  }
  const placed: Pt[] = fixedIdx >= 0 ? [S[fixedIdx]] : []
  const stride = Math.max(1, Math.floor(m / 400))
  const order = items.map((_, i) => i).filter(i => i !== fixedIdx).sort((a, b) => share[b] - share[a])
  for (const idx of order) {
    let best = 0, bestD = -1
    for (let i = Math.floor(rnd() * stride); i < m; i += stride) {
      let dmin = Infinity
      for (const p of placed) dmin = Math.min(dmin, (sx[i] - p[0]) ** 2 + (sy[i] - p[1]) ** 2)
      if (placed.length === 0) dmin = (sx[i] - mx) ** 2 + (sy[i] - my) ** 2
      if (dmin > bestD) { bestD = dmin; best = i }
    }
    S[idx] = [sx[best], sy[best]]
    placed.push(S[idx])
  }

  const wgt = new Float64Array(n)
  const area = new Float64Array(n), cxs = new Float64Array(n), cys = new Float64Array(n), cnt = new Float64Array(n)
  const SX = new Float64Array(n), SY = new Float64Array(n) // the seeds as flat arrays: the assignment loop below is the hot loop
  const SXa = Float64Array.from(sx), SYa = Float64Array.from(sy), SWa = Float64Array.from(sw)
  for (let it = 0; it < 140; it++) {
    if (it % 6 === 5) yield // the relaxation is the long part: a pause every few iterations
    area.fill(0); cxs.fill(0); cys.fill(0); cnt.fill(0)
    for (let j = 0; j < n; j++) { SX[j] = S[j][0]; SY[j] = S[j][1] }
    // the first iterations only settle the seeds roughly: a third of the samples is enough for that
    const step = it < 40 ? 3 : 1
    for (let i = 0; i < m; i += step) {
      const px = SXa[i], py = SYa[i]
      let best = 0, bestV = Infinity
      for (let j = 0; j < n; j++) {
        const dx = px - SX[j], dy = py - SY[j]
        const v = dx * dx + dy * dy - wgt[j]
        if (v < bestV) { bestV = v; best = j }
      }
      area[best] += SWa[i]; cxs[best] += px; cys[best] += py; cnt[best]++
    }
    if (step > 1) for (let j = 0; j < n; j++) { area[j] *= step } // areas stand for every sample, not just the third that was visited
    let err = 0
    for (let j = 0; j < n; j++) err = Math.max(err, Math.abs(area[j] - target[j]) / target[j])
    if (it >= 40 && err < 0.004) break
    if (it < 40) for (let j = 0; j < n; j++) if (j !== fixedIdx && cnt[j] > 0) { S[j] = [S[j][0] + 0.5 * (cxs[j] / cnt[j] - S[j][0]), S[j][1] + 0.5 * (cys[j] / cnt[j] - S[j][1])] }
    let mean = 0
    for (let j = 0; j < n; j++) { wgt[j] += 0.45 * (target[j] - area[j]); mean += wgt[j] }
    mean /= n
    for (let j = 0; j < n; j++) wgt[j] -= mean
  }

  // exact polygons (convex power cell ∩ domain), refined against the exact warped areas
  const bb: Pt[] = [[x0 - 1, y0 - 1], [x1 + 1, y0 - 1], [x1 + 1, y1 + 1], [x0 - 1, y1 + 1]]
  function* cells(): Generator<void, Multi[], void> {
    const res: Multi[] = []
    for (let i = 0; i < n; i++) {
      yield // one power cell (a clip against every other seed and an intersection with the domain) per step
      let cell = bb
      for (let j = 0; j < n && cell.length; j++) {
        if (j === i) continue
        const a = 2 * (S[j][0] - S[i][0]), b = 2 * (S[j][1] - S[i][1])
        const c = S[j][0] ** 2 + S[j][1] ** 2 - S[i][0] ** 2 - S[i][1] ** 2 + wgt[i] - wgt[j]
        cell = clipHalf(cell, a, b, c)
      }
      let r: Multi = []
      if (cell.length >= 3) {
        try { r = pc.intersection([cell.concat([cell[0]])], domain) } catch { r = [] }
      }
      res.push(r)
    }
    return res
  }
  const exactTotal = warpedArea(domain, warp)
  let polys = yield* cells()
  for (let r = 0; r < 4; r++) {
    let err = 0
    const ar = polys.map(p => warpedArea(p, warp))
    for (let j = 0; j < n; j++) err = Math.max(err, Math.abs(ar[j] - share[j] * exactTotal) / (share[j] * exactTotal))
    if (err < 0.004) break
    let mean = 0
    for (let j = 0; j < n; j++) { wgt[j] += 0.45 * (share[j] * exactTotal - ar[j]); mean += wgt[j] }
    mean /= n
    for (let j = 0; j < n; j++) wgt[j] -= mean
    polys = yield* cells()
  }
  // A cell that came out empty (its weight was driven below its neighbours') gets a small square at its seed. That square
  // is cut out of the other cells, so it is a notch/hole in a neighbour instead of a second region lying on top of it.
  const squares: number[] = []
  polys.forEach((g, i) => {
    if (g.length) return
    const [px, py] = S[i]
    polys[i] = [[[[px - 0.003, py - 0.003], [px + 0.003, py - 0.003], [px + 0.003, py + 0.003], [px - 0.003, py + 0.003], [px - 0.003, py - 0.003]]]]
    squares.push(i)
  })
  if (squares.length) {
    for (let j = 0; j < n; j++) {
      if (squares.includes(j)) continue
      for (const q of squares) { try { const d = pc.difference(polys[j], polys[q]); if (d.length) polys[j] = d } catch { /* keep the cell whole */ } }
    }
  }
  items.forEach((it, i) => out.set(it.key, { geom: polys[i], share: share[i] }))
  return out
}

// ---------------------------------------------------------------------------------------------
// drive continents: size, outline and a spot on the sphere with open ocean between neighbours
// ---------------------------------------------------------------------------------------------
/** open water kept between two continents, edge to edge, as an angle in radians (0.10 of the sphere's radius) */
export const DRIVE_GAP_RAD = 0.1
/** all continents together never cover more than this share of the sphere, however many drives there are */
const TOTAL_DRIVE_FRACTION = 0.42
const OPENING_VIEW = { lat: 4, lng: 2 }

function driveFractionOf(drive: StorageNode, drives: StorageNode[]): number {
  const capacity = drive.capacityBytes ?? drive.usedBytes
  const hasCapacity = !!drive.capacityBytes
  // Real drives are a few hundred GiB, so the TiB scale alone would make every continent a speck. Every drive gets a
  // readable floor and grows with the square root of its size relative to the biggest drive (area ~ size, softened).
  const maxSize = Math.max(1, ...drives.map(d => d.capacityBytes ?? d.usedBytes))
  const scaled = MIN_UNKNOWN_DRIVE_FRACTION + (MAX_DRIVE_FRACTION - MIN_UNKNOWN_DRIVE_FRACTION) * Math.sqrt(Math.min(1, capacity / maxSize))
  return hasCapacity ? Math.max(scaled, Math.min(MAX_DRIVE_FRACTION, (capacity / TIB) * FRACTION_PER_TIB)) : scaled
}

interface DriveShape { fraction: number; seed: number; warp: Warp; blob: Pt[] }
/** the continent's outline in the plane around its own centre: warped area is exactly `fraction` of the sphere */
function driveShape(fraction: number, di: number): DriveShape {
  const seed = 1000 + di * 77
  const R0 = 2 * Math.sin(Math.acos(1 - 2 * fraction) / 2)
  const warp = makeWarp(seed, Math.max(0.6, Math.min(1.3, R0 / 0.6)))
  const targetArea = 4 * Math.PI * fraction
  let R = R0
  let blob = makeBlob(R, seed)
  for (let i = 0; i < 8; i++) {
    blob = makeBlob(R, seed)
    const a = Math.abs(shoelace(densify(blob, 0.02).map(([x, y]) => warp(x, y))))
    R *= Math.sqrt(targetArea / a)
  }
  blob = makeBlob(R, seed)
  return { fraction, seed, warp, blob }
}

/** centres for n continents: one in the middle of the opening view, or a ring (a ring around a middle one from five up) of the given angular radius */
function ringSpots(n: number, ringDeg: number): Array<{ lat: number; lon: number }> {
  const at = (bearingDeg: number, distDeg: number) => {
    if (distDeg === 0) return { lat: OPENING_VIEW.lat, lon: OPENING_VIEW.lng }
    const b = bearingDeg * D2R, d = distDeg * D2R, p0 = OPENING_VIEW.lat * D2R
    const lat = Math.asin(Math.sin(p0) * Math.cos(d) + Math.cos(p0) * Math.sin(d) * Math.cos(b))
    const lon = OPENING_VIEW.lng * D2R + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(p0), Math.cos(d) - Math.sin(p0) * Math.sin(lat))
    return { lat: lat / D2R, lon: wrapLon(lon / D2R) }
  }
  if (n === 1) return [at(0, 0)]
  const withMiddle = n >= 5
  const m = withMiddle ? n - 1 : n
  const out: Array<{ lat: number; lon: number }> = withMiddle ? [at(0, 0)] : []
  for (let k = 0; k < m; k++) out.push(at(300 + (k * 360) / m, ringDeg))
  return out
}

/** where each drive's continent goes and how big it is; neighbours are at least DRIVE_GAP_RAD of open water apart */
type DrivePlan = Array<DriveShape & { spot: { lat: number; lon: number } }>
let lastPlan: { key: string; plan: DrivePlan } | null = null
function planDrives(drives: StorageNode[]): DrivePlan {
  const n = drives.length
  if (!n) return []
  const base = drives.map(d => driveFractionOf(d, drives))
  // the planet is rebuilt whenever the data settles; the continents only move when a drive's share changes
  const key = drives.map((d, i) => `${d.id}:${base[i].toFixed(4)}`).join('|')
  if (lastPlan?.key === key) return lastPlan.plan
  const plan = placeDrives(base)
  lastPlan = { key, plan }
  return plan
}
function placeDrives(base: number[]): DrivePlan {
  const n = base.length
  let scale = Math.min(1, TOTAL_DRIVE_FRACTION / base.reduce((a, b) => a + b, 0))
  let last: DrivePlan = []
  for (let attempt = 0; attempt < 40; attempt++) {
    const shapes = base.map((f, i) => driveShape(Math.max(0.004, f * scale), i))
    // the outline of each continent as points in its own plane (coarse is enough: the gap is several degrees)
    const outlines = shapes.map(sh => densify(sh.blob, 0.05).map(([x, y]) => sh.warp(x, y)))
    if (n === 1) return [{ ...shapes[0], spot: ringSpots(1, 0)[0] }]
    for (let ringDeg = 24; ringDeg <= 74; ringDeg += 2) {
      const spots = ringSpots(n, ringDeg)
      last = shapes.map((sh, i) => ({ ...sh, spot: spots[i] }))
      if (outlinesClear(outlines, spots) && withinOpeningReach(outlines, spots)) return last
    }
    scale *= 0.92
  }
  return last
}

/**
 * With two or more drives, every continent must lie (all of its outline) within OPENING_REACH_DEG of the opening view's
 * centre, so each one faces the viewer when the planet first appears instead of curving away over the rim. The shapes
 * shrink together (their sizes stay proportional to one another) until that holds.
 */
const OPENING_REACH_DEG = 58
function withinOpeningReach(outlines: Pt[][], spots: Array<{ lat: number; lon: number }>): boolean {
  if (outlines.length < 2) return true
  const c = unit([OPENING_VIEW.lng, OPENING_VIEW.lat])
  const need = Math.cos(OPENING_REACH_DEG * D2R)
  return outlines.every((o, i) => o.every(([x, y]) => { const p = unit(inverse(x, y, spots[i].lat, spots[i].lon)); return p[0] * c[0] + p[1] * c[1] + p[2] * c[2] >= need }))
}

/** true when no two continents touch, overlap or sit inside one another, and open water of DRIVE_GAP_RAD lies between all pairs */
function outlinesClear(outlines: Pt[][], spots: Array<{ lat: number; lon: number }>): boolean {
  const pts = outlines.map((o, i) => o.map(([x, y]) => unit(inverse(x, y, spots[i].lat, spots[i].lon))))
  const need = Math.cos(DRIVE_GAP_RAD)
  for (let a = 0; a < pts.length; a++) for (let b = a + 1; b < pts.length; b++) {
    for (const p of pts[a]) for (const q of pts[b]) if (p[0] * q[0] + p[1] * q[1] + p[2] * q[2] > need) return false
    // one outline lying wholly inside the other has no close boundary points: check the centres too
    const ca = forward(spots[a].lon, spots[a].lat, spots[b].lat, spots[b].lon)
    if (inRing(ca[0], ca[1], outlines[b])) return false
    const cb = forward(spots[b].lon, spots[b].lat, spots[a].lat, spots[a].lon)
    if (inRing(cb[0], cb[1], outlines[a])) return false
  }
  return true
}


// ---------------------------------------------------------------------------------------------
// building the planet
// ---------------------------------------------------------------------------------------------
export interface LayoutOptions {
  /** build only regions down to this depth (1 = the drives' own folders). Omit for everything. */
  maxDepth?: number
}

/** The whole build in one go (tests, the mock tree, and the quick first stage). */
export function buildGlobeLayout(root: StorageNode, opts: LayoutOptions = {}): GlobeLayout {
  const it = buildGlobeLayoutSteps(root, opts)
  for (;;) { const r = it.next(); if (r.done) return r.value }
}

/**
 * The same build as a generator: it yields after every folder's partition, so a caller can run it in slices and
 * let the page breathe between them. Partition results are cached by content, so the shapes are identical to a
 * one-go build whatever way it is stepped, and a deeper build after a shallow one reuses all the shallow work.
 */
export function* buildGlobeLayoutSteps(root: StorageNode, opts: LayoutOptions = {}): Generator<void, GlobeLayout, void> {
  const maxDepth = opts.maxDepth ?? Infinity
  const regions: GlobeRegion[] = []
  const shelves: GlobeLayout['shelves'] = []
  const drives = root.children.filter(c => c.kind === 'drive' && (c.capacityBytes || c.usedBytes))

  const plan = perfTime('layout.planDrives', () => planDrives(drives))

  for (const [di, drive] of drives.entries()) {
    // continent size: capacity when known, otherwise what is used/indexed (then there is no free-space lagoon)
    const capacity = drive.capacityBytes ?? drive.usedBytes
    const hasCapacity = !!drive.capacityBytes
    const { spot, fraction: driveFraction, seed, warp, blob } = plan[di]

    const driveDomain: Multi = [[blob.concat([blob[0]])]]

    const project = (multi: Multi) => {
      const planar: Pt[][] = []
      const holes: Pt[][][] = []
      const pieces: LonLat[][] = []
      for (const poly of multi) {
        const dense = densify(openRing(poly[0] as Pt[]), 0.012).map(([x, y]) => warp(x, y))
        planar.push(dense)
        // other regions can sit entirely inside this one (a hole): the name must stay clear of them too
        holes.push(poly.slice(1).map(h => densify(openRing(h as Pt[]), 0.012).map(([x, y]) => warp(x, y))))
        let ring = dense.map(([x, y]) => inverse(x, y, spot.lat, spot.lon))
        // the globe renderer (d3-geo based) wants exterior rings clockwise in lon/lat
        let sh = 0
        for (let i = 0; i < ring.length; i++) { const [a, b] = ring[i], [c, d] = ring[(i + 1) % ring.length]; sh += a * d - c * b }
        if (sh > 0) ring = [...ring].reverse()
        pieces.push([...ring, ring[0]])
      }
      return { planar, pieces, holes }
    }

    /** pole of inaccessibility of the largest piece: the label spot and the camera focus */
    const labelPoint = (planar: Pt[]) => {
      let ax = Infinity, ay = Infinity, bx = -Infinity, by = -Infinity
      for (const p of planar) { ax = Math.min(ax, p[0]); ay = Math.min(ay, p[1]); bx = Math.max(bx, p[0]); by = Math.max(by, p[1]) }
      const inside = (x: number, y: number) => {
        let ins = false
        for (let i = 0, j = planar.length - 1; i < planar.length; j = i++) {
          const [xi, yi] = planar[i], [xj, yj] = planar[j]
          if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) ins = !ins
        }
        return ins
      }
      const clearance = (x: number, y: number) => {
        let d = Infinity
        for (let i = 0, j = planar.length - 1; i < planar.length; j = i++) {
          const [px, py] = planar[j], [qx, qy] = planar[i]
          const vx = qx - px, vy = qy - py
          const t = Math.max(0, Math.min(1, ((x - px) * vx + (y - py) * vy) / (vx * vx + vy * vy || 1)))
          d = Math.min(d, Math.hypot(x - (px + vx * t), y - (py + vy * t)))
        }
        return d
      }
      let best: Pt = [(ax + bx) / 2, (ay + by) / 2], bestD = -1
      const scan = (cx: number, cy: number, hw: number, hh: number, steps: number) => {
        for (let i = 0; i <= steps; i++) for (let j = 0; j <= steps; j++) {
          const x = cx - hw + (2 * hw * i) / steps, y = cy - hh + (2 * hh * j) / steps
          if (!inside(x, y)) continue
          const d = clearance(x, y)
          if (d > bestD) { bestD = d; best = [x, y] }
        }
      }
      scan((ax + bx) / 2, (ay + by) / 2, (bx - ax) / 2, (by - ay) / 2, 22)
      const step = Math.max(bx - ax, by - ay) / 22
      scan(best[0], best[1], step, step, 10)
      return { point: best, inscribed: Math.max(0, bestD) }
    }

    const labelGeo = new Map<string, { text: string }>()
    const makeRegion = (
      node: StorageNode | null, id: string, parentId: string | null, name: string, kind: RegionKind, depth: number, index: number,
      bytes: number, category: FolderCategory, multi: Multi, ideal: number, targetFrac: number, floored: boolean,
    ): GlobeRegion => {
      const { planar, pieces, holes } = project(multi)
      let big = 0
      planar.forEach((p, i) => { if (Math.abs(shoelace(p)) > Math.abs(shoelace(planar[big]))) big = i })
      const lp = labelPoint(planar[big])
      const [clng, clat] = inverse(lp.point[0], lp.point[1], spot.lat, spot.lon)
      const cu = unit([clng, clat])
      let radius = 0
      for (const piece of pieces) for (const p of piece) radius = Math.max(radius, angleBetween(cu, unit(p)))
      const text = kind === 'free' ? `Free ${formatBytes(bytes)}` : kind === 'files' ? (name.startsWith('Not indexed') ? 'Not indexed' : 'Loose files') : name
      const label = fitLabel(text, planar[big], holes[big], spot.lat, spot.lon, kind === 'drive' ? 4.5 : 3, kind === 'drive' ? DRIVE_LABEL_REACH_DEG : undefined)
      labelGeo.set(id, { text })
      const region: GlobeRegion = {
        id, parentId, driveId: drive.id, name, kind, depth, index, category, bytes, node,
        ring: pieces[big], pieces, center: { lat: clat, lng: clng }, radiusDeg: radius / D2R, inscribedDeg: lp.inscribed / D2R,
        areaFraction: planar.reduce((s, p) => s + Math.abs(shoelace(p)), 0) / (4 * Math.PI),
        idealFraction: ideal, targetFraction: targetFrac, floored,
        label: label.sizeDeg > 0 ? label : { ...label, lat: clat, lng: clng },
      }
      regions.push(region)
      return region
    }

    // drive continent
    makeRegion(drive, drive.id, null, drive.name, 'drive', 0, di, drive.usedBytes, drive.category, driveDomain, driveFraction, driveFraction, false)
    // shallow-water shelf: the outline pushed outward about its centre, drawn under the land
    {
      const cx = blob.reduce((s, p) => s + p[0], 0) / blob.length, cy = blob.reduce((s, p) => s + p[1], 0) / blob.length
      const big = blob.map(([x, y]): Pt => [cx + (x - cx) * 1.07, cy + (y - cy) * 1.07])
      const { pieces } = project([[big.concat([big[0]])]])
      shelves.push({ id: `${drive.id}:shelf`, driveId: drive.id, ring: pieces[0] })
    }

    // contents: sub-folders, loose files and (for drives) free space, each sized by its bytes
    let freeGeom: Multi | null = null
    function* subdivide(node: StorageNode, domain: Multi, depth: number, total: number, parentIdeal: number, parentTarget: number, parentFloored: boolean): Generator<void, void, void> {
      const kids = [...node.children].sort((a, b) => b.usedBytes - a.usedBytes)
      const childSum = kids.reduce((s, k) => s + k.usedBytes, 0)
      const loose = Math.max(0, node.usedBytes - childSum)
      const items: Item[] = kids.map(k => ({ key: k.id, share: k.usedBytes / total }))
      if (loose / total > 0.004) items.push({ key: `${node.id}:files`, share: loose / total })
      if (node.kind === 'drive' && hasCapacity && (drive.freeBytes ?? 0) > 0) items.push({ key: `${node.id}:free`, share: (drive.freeBytes ?? 0) / total, fixed: true })
      if (!items.length) return
      const sum = items.reduce((s, i) => s + i.share, 0)
      items.forEach(i => { i.share /= sum })
      // the free-space lagoon goes on the side facing away from the opening camera, so the drive's land
      // (where its name is printed) faces the viewer
      const away = node.kind === 'drive' ? (() => { const q = forward(HOME_LNG, HOME_LAT, spot.lat, spot.lon); return Math.atan2(-q[1], -q[0]) })() : undefined
      const parts = yield* partition(domain, items, warp, seed * 131 + hashStr(node.id), away)
      yield
      const deeper: Array<() => Generator<void, void, void>> = []
      for (const [idx, it] of items.entries()) {
        const { geom, share: target } = parts.get(it.key)!
        const ideal = parentIdeal * it.share
        const floored = it.share < MIN_SHARE || parentFloored
        if (it.key === `${node.id}:free`) {
          if (node.kind === 'drive') freeGeom = geom
          makeRegion(null, it.key, node.id, `Free space on ${node.name}`, 'free', 0, idx, drive.freeBytes ?? 0, 'general', geom, ideal, target * parentTarget, floored)
        } else if (it.key === `${node.id}:files`) {
          makeRegion(null, it.key, node.id, (node.kind === 'drive' && (node.notIndexedBytes ?? 0) > 0 ? `Not indexed and loose files on ${node.name}` : IS_LIVE ? `Smaller items in ${node.name}` : `Loose files in ${node.name}`), 'files', depth, idx, loose, node.category, geom, ideal, target * parentTarget, floored)
        } else {
          const kid = kids.find(k => k.id === it.key)!
          makeRegion(kid, kid.id, node.id, kid.name, 'folder', depth, idx, kid.usedBytes, kid.category, geom, ideal, target * parentTarget, floored)
          if (kid.children.length && depth + 1 <= maxDepth) deeper.push(() => subdivide(kid, geom, depth + 1, Math.max(kid.usedBytes, kid.children.reduce((s, c) => s + c.usedBytes, 0)), ideal, target * parentTarget, floored))
        }
        yield // each region's label fit is its own step (the caller slices by time), so a folder with dozens of children never blocks for one long stretch
      }
      for (const go of deeper) yield* go()
    }
    yield* subdivide(drive, driveDomain, 1, capacity, driveFraction, driveFraction, false)

    // The drive's name belongs on its LAND, not on the lagoon: the label is fitted inside the continent
    // with the free-space region cut out (largest remaining piece, at its pole of inaccessibility).
    const dr = regions.find(r => r.id === drive.id)!
    const dg = labelGeo.get(drive.id)!
    let land: Multi = driveDomain
    if (freeGeom) { try { const d = pc.difference(driveDomain, freeGeom); if (d.length) land = d } catch { /* keep the whole continent */ } }
    if (land !== driveDomain) {
      const { planar, holes } = project(land)
      let big = 0
      planar.forEach((q, i) => { if (Math.abs(shoelace(q)) > Math.abs(shoelace(planar[big]))) big = i })
      const fit = fitLabel(dg.text, planar[big], holes[big], spot.lat, spot.lon, 4.5, DRIVE_LABEL_REACH_DEG)
      if (fit.sizeDeg > 0) dr.label = fit
    }
  }

  const byId = new Map(regions.map(r => [r.id, r]))
  return { regions, byId, maxDepth: Math.max(1, ...regions.map(r => r.depth)), shelves }
}

/**
 * Geometry check. For every region: measured spherical area, the area it would have if exactly
 * proportional to bytes ("ideal"), and the area the solver aimed for. `solverErrPct` is how close
 * the geometry got to its target; `idealErrPct` includes the minimum-size floor (see MIN_SHARE).
 */
export function measureLayout(layout: GlobeLayout) {
  let worstSolver = 0, worstIdeal = 0, worstIdealUnfloored = 0
  const rows: Array<{ id: string; idealPct: number; targetPct: number; measuredPct: number; solverErrPct: number; idealErrPct: number; floored: boolean }> = []
  for (const r of layout.regions) {
    const measured = r.pieces.reduce((s, p) => s + Math.abs(sphericalAreaSr(p)), 0) / (4 * Math.PI)
    const solver = Math.abs(measured - r.targetFraction) / Math.max(r.targetFraction, 1e-12)
    const ideal = r.idealFraction > 0 ? Math.abs(measured - r.idealFraction) / r.idealFraction : 0 // empty folders: ideal area is zero
    worstSolver = Math.max(worstSolver, solver)
    worstIdeal = Math.max(worstIdeal, ideal)
    if (!r.floored) worstIdealUnfloored = Math.max(worstIdealUnfloored, ideal)
    rows.push({ id: r.id, idealPct: r.idealFraction * 100, targetPct: r.targetFraction * 100, measuredPct: measured * 100, solverErrPct: solver * 100, idealErrPct: ideal * 100, floored: r.floored })
  }
  return { worstSolverErrPct: worstSolver * 100, worstIdealErrPct: worstIdeal * 100, worstIdealUnflooredErrPct: worstIdealUnfloored * 100, rows }
}

/**
 * The regions drawn at a detail level (1..5): top-level folders always, deeper ones as the camera approaches, plus
 * the children of anything in `chain` (the selected region and its ancestors). A region whose sub-regions show is
 * not drawn itself, so the returned regions never overlap one another. Free space is always drawn.
 */
export function visibleRegions(layout: GlobeLayout, level: number, chain: ReadonlySet<string> = new Set()): GlobeRegion[] {
  const shown = layout.regions.filter(r => r.kind !== 'drive' && (r.kind === 'free' || r.depth <= level || (r.parentId !== null && chain.has(r.parentId))))
  const hasKids = new Set(shown.filter(r => r.kind !== 'free' && r.parentId).map(r => r.parentId as string))
  return shown.filter(r => !hasKids.has(r.id))
}

/** the camera the planet opens with (GlobeView starts here and returns here on "Planet" / Reset view) */
export const OPENING_CAMERA = { lat: 6, lng: 2, altitude: 1.75 }
/** labels further than this many degrees from the point the camera faces are not drawn (they would be foreshortened) */
export const RIM_DEG = 56
/** great-circle angle between two points, degrees */
export function angleDegBetween(la1: number, lo1: number, la2: number, lo2: number): number {
  const a = la1 * D2R, b = la2 * D2R, d = (lo2 - lo1) * D2R
  return Math.acos(Math.max(-1, Math.min(1, Math.sin(a) * Math.sin(b) + Math.cos(a) * Math.cos(b) * Math.cos(d)))) / D2R
}
/**
 * How much of its fitted size a label can be drawn at without crossing the planet's horizon (shrinking keeps the box
 * centred in its region): 1 when the whole box faces the camera, less near the rim, 0 when the centre is behind it.
 * The far corner of the box must stay RIM_MARGIN_DEG inside the horizon.
 */
export function rimScale(label: Pick<RegionLabel, 'lat' | 'lng' | 'widthDeg' | 'heightDeg'>, alt: number, view: { lat: number; lng: number }): number {
  const horizon = Math.acos(1 / (1 + alt)) / D2R
  const limit = Math.min(RIM_DEG, horizon - 5)
  const half = Math.hypot(label.widthDeg, label.heightDeg) / 2
  return Math.max(0, Math.min(1, (limit - angleDegBetween(view.lat, view.lng, label.lat, label.lng)) / Math.max(half, 1e-6)))
}
