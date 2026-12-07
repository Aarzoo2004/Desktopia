/** Deterministic star data for the planet's sky. Pure (no three.js), so it is easy to test. */

export interface StarLayerSpec {
  /** distance of the layer's sphere from the globe's centre (world units; the globe is 100 across the radius) */
  radius: number
  count: number
  /** point size range in CSS px */
  size: [number, number]
  /** brightness range, 0..1 */
  brightness: [number, number]
  /** fraction of the camera's orbit the layer follows (1 = static on screen, 0 = turns exactly with the globe) */
  follow: number
  /** half-angle (degrees) of the cap around the camera's far side that holds stars; the camera only ever sees a cone of the sky, so stars outside it would be wasted */
  cap: number
  /** share of stars that are "bright" (larger, brighter, soft glow) */
  brightShare: number
}

/** far -> near. About 1450 points in three draw calls; nearer layers shift more when the camera moves. */
export const STAR_LAYERS: StarLayerSpec[] = [
  { radius: 3200, count: 1000, size: [1.5, 2.5], brightness: [0.35, 0.75], follow: 0.93, cap: 62, brightShare: 0.02 },
  { radius: 1700, count: 330, size: [1.8, 3.0], brightness: [0.4, 0.85], follow: 0.85, cap: 66, brightShare: 0.05 },
  { radius: 950, count: 120, size: [2.0, 3.4], brightness: [0.35, 0.8], follow: 0.74, cap: 75, brightShare: 0.1 },
]

export interface StarData {
  count: number
  /** xyz, on a sphere of `radius` */
  positions: Float32Array
  sizes: Float32Array
  brightness: Float32Array
  /** rgb 0..1 */
  colors: Float32Array
  phases: Float32Array
  /** twinkle angular speed, rad/s (slow) */
  speeds: Float32Array
}

/** small, fast, seedable PRNG */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** a few tints: warm white, neutral white, cool blue-white */
const TINTS: Array<[number, number, number]> = [
  [1.0, 0.93, 0.82],
  [1.0, 1.0, 1.0],
  [0.8, 0.88, 1.0],
  [0.7, 0.82, 1.0],
]

export function generateStars(spec: StarLayerSpec, seed: number): StarData {
  const rnd = mulberry32(seed)
  const n = spec.count
  const d: StarData = {
    count: n,
    positions: new Float32Array(n * 3), sizes: new Float32Array(n), brightness: new Float32Array(n),
    colors: new Float32Array(n * 3), phases: new Float32Array(n), speeds: new Float32Array(n),
  }
  for (let i = 0; i < n; i++) {
    // uniform over the cap around -z (the sky behind the globe): cos(angle from -z) is uniform in [cos(cap), 1]
    const c = Math.cos((spec.cap * Math.PI) / 180)
    const cz = c + rnd() * (1 - c)
    const t = rnd() * Math.PI * 2
    const r = Math.sqrt(1 - cz * cz)
    d.positions[i * 3] = r * Math.cos(t) * spec.radius
    d.positions[i * 3 + 1] = r * Math.sin(t) * spec.radius
    d.positions[i * 3 + 2] = -cz * spec.radius
    const bright = rnd() < spec.brightShare
    const k = rnd() * rnd() // most stars are faint, a few are stronger
    const [s0, s1] = spec.size, [b0, b1] = spec.brightness
    d.sizes[i] = bright ? s1 * (1.6 + rnd() * 0.7) : s0 + (s1 - s0) * k
    d.brightness[i] = bright ? Math.min(1, b1 + 0.15 + rnd() * 0.1) : b0 + (b1 - b0) * k
    const tint = TINTS[Math.floor(rnd() * TINTS.length)]
    d.colors.set(tint, i * 3)
    d.phases[i] = rnd() * Math.PI * 2
    d.speeds[i] = 0.25 + rnd() * 0.7
  }
  return d
}
