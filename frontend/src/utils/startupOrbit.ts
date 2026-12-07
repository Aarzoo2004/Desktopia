/** Geometry for the startup loader's tilted orbit. Pure, so it can be tested without a DOM. */

export const VIEW_W = 1000
export const VIEW_H = 620
export const RX = 305
export const RY = 79
/** the whole orbit is turned so it runs diagonally */
export const TILT_DEG = -24.5
export const PLANET_R = 165
/** the planet picture is drawn at this scale around the planet centre; its ring centre sits a few units off */
export const ART_SCALE = 1.05
export const ART_SIZE = 700
export const PLANET_CX = 346
export const PLANET_CY = 347
export const RING_OFFSET = { x: 4, y: 3 }
/** half the largest doodle size (they are drawn about 60 x 52 and may grow a little when near the viewer) */
export const DOODLE_HALF = 40

export interface OrbitPoint {
  /** position inside the tilted orbit group (before the tilt is applied) */
  x: number
  y: number
  /** -1 (far side, behind the planet) .. 1 (near side, in front of it) */
  depth: number
  scale: number
}

/** A point on the ellipse at angle `deg`. Angles grow clockwise on screen; y > 0 is the near side. */
export function orbitPoint(deg: number): OrbitPoint {
  const a = (deg * Math.PI) / 180
  const depth = Math.sin(a)
  return { x: RX * Math.cos(a), y: RY * Math.sin(a), depth, scale: 0.9 + 0.18 * depth }
}

/** Where a point of the tilted orbit lands in the picture (relative to the centre). */
export function tilted(p: { x: number; y: number }) {
  const t = (TILT_DEG * Math.PI) / 180
  return { x: p.x * Math.cos(t) - p.y * Math.sin(t), y: p.x * Math.sin(t) + p.y * Math.cos(t) }
}

/** Starting angles: evenly spread with a small fixed jitter so the spacing looks hand-placed, not mechanical. */
export function startAngles(n: number): number[] {
  const jitter = [3, -4, 4, -3, 2, -4, 3, -2]
  return Array.from({ length: n }, (_, i) => (360 / n) * i + jitter[i % jitter.length])
}

/** Seconds for one full lap: slow and calm. */
export const LAP_SECONDS = 80
