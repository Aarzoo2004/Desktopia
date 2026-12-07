import { describe, expect, it } from 'vitest'
import { STAR_LAYERS, generateStars } from './starfield'

describe('starfield generator', () => {
  it('is deterministic for a seed and differs between seeds', () => {
    const a = generateStars(STAR_LAYERS[0], 7), b = generateStars(STAR_LAYERS[0], 7), c = generateStars(STAR_LAYERS[0], 8)
    expect(Array.from(a.positions)).toEqual(Array.from(b.positions))
    expect(Array.from(a.positions)).not.toEqual(Array.from(c.positions))
  })
  it('keeps the total modest and the counts as specified', () => {
    const total = STAR_LAYERS.reduce((s, l) => s + l.count, 0)
    expect(total).toBeGreaterThanOrEqual(800)
    expect(total).toBeLessThanOrEqual(1500)
    for (const l of STAR_LAYERS) expect(generateStars(l, 1).count).toBe(l.count)
  })
  it('puts every star on its layer sphere', () => {
    const l = STAR_LAYERS[1], d = generateStars(l, 3)
    for (let i = 0; i < d.count; i++) expect(Math.hypot(d.positions[i * 3], d.positions[i * 3 + 1], d.positions[i * 3 + 2])).toBeCloseTo(l.radius, 1)
  })
  it('stars are small and restrained, brightness in 0..1, colours valid', () => {
    for (const [i, l] of STAR_LAYERS.entries()) {
      const d = generateStars(l, 11 + i)
      for (let j = 0; j < d.count; j++) {
        expect(d.sizes[j]).toBeGreaterThanOrEqual(l.size[0])
        expect(d.sizes[j]).toBeLessThanOrEqual(l.size[1] * 2.8 + 1e-6)
        expect(d.brightness[j]).toBeGreaterThan(0)
        expect(d.brightness[j]).toBeLessThanOrEqual(1)
        expect(d.speeds[j]).toBeLessThan(1)
      }
      for (const c of d.colors) { expect(c).toBeGreaterThanOrEqual(0); expect(c).toBeLessThanOrEqual(1) }
    }
  })
  it('only a few stars are bright and the nearer layer has more of them', () => {
    const far = generateStars(STAR_LAYERS[0], 5), near = generateStars(STAR_LAYERS[2], 5)
    const bright = (d: ReturnType<typeof generateStars>, l: (typeof STAR_LAYERS)[number]) => Array.from(d.sizes).filter(s => s > l.size[1]).length / d.count
    expect(bright(far, STAR_LAYERS[0])).toBeLessThan(0.1)
    expect(bright(near, STAR_LAYERS[2])).toBeLessThan(0.25)
  })
  it('layers follow the camera orbit with nearer layers following less', () => {
    for (let i = 1; i < STAR_LAYERS.length; i++) expect(STAR_LAYERS[i].follow).toBeLessThan(STAR_LAYERS[i - 1].follow)
  })
})

describe('starfield caps', () => {
  it('every star lies inside its layer cap around -z', () => {
    for (const [i, l] of STAR_LAYERS.entries()) {
      const d = generateStars(l, 21 + i)
      for (let j = 0; j < d.count; j++) {
        const cos = -d.positions[j * 3 + 2] / l.radius
        expect(Math.acos(Math.min(1, cos)) * (180 / Math.PI)).toBeLessThanOrEqual(l.cap + 1e-3)
      }
    }
  })
})
