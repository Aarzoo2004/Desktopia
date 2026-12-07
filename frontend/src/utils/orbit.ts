/** Geometry and state helpers for the orbit loader. Pure, so they can be tested without a DOM. */

/** Progress as a number from 0 to 100, or null when no reliable percentage exists (never invented). */
export function cleanPercent(p: number | null | undefined): number | null {
  if (p == null || !Number.isFinite(p)) return null
  return Math.min(100, Math.max(0, p))
}

/** Angle in degrees clockwise from the top: 0% starts the orbit, 100% is one full circle. */
export function orbitAngle(percent: number): number {
  return (Math.min(100, Math.max(0, percent)) / 100) * 360
}

/**
 * Sizes for a square stage of side `d`: the globe in the middle, the orbit ring around it, the mascot on the ring.
 * The whole mascot always fits inside the stage: ring radius + mascot radius + margin <= d / 2.
 */
export function orbitLayout(d: number) {
  const mascot = d * 0.18
  const ring = d * 0.5 - mascot / 2 - d * 0.03
  const globe = d * 0.5
  return { mascot, ring, globe, gap: ring - mascot / 2 - globe / 2 }
}
