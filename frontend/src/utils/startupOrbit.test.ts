import { describe, expect, it } from 'vitest'
import { DOODLE_HALF, LAP_SECONDS, VIEW_H, VIEW_W, orbitPoint, startAngles, tilted } from './startupOrbit'

describe('startup orbit geometry', () => {
  it('keeps every doodle fully inside the picture at every angle', () => {
    for (let d = 0; d < 360; d += 3) {
      const p = orbitPoint(d)
      const t = tilted(p)
      const half = DOODLE_HALF * p.scale
      expect(Math.abs(t.x) + half).toBeLessThan(VIEW_W / 2)
      expect(Math.abs(t.y) + half).toBeLessThan(VIEW_H / 2)
    }
  })
  it('the near side is in front and bigger, the far side behind and smaller', () => {
    expect(orbitPoint(90).depth).toBeGreaterThan(0.99)
    expect(orbitPoint(270).depth).toBeLessThan(-0.99)
    expect(orbitPoint(90).scale).toBeGreaterThan(orbitPoint(270).scale)
  })
  it('spreads the doodles around the whole orbit, in order', () => {
    const a = startAngles(8)
    expect(a).toHaveLength(8)
    for (let i = 1; i < a.length; i++) expect(a[i]).toBeGreaterThan(a[i - 1])
    expect(a[7]).toBeLessThan(360)
    for (let i = 1; i < a.length; i++) expect(a[i] - a[i - 1]).toBeGreaterThan(28)
  })
  it('moves slowly: a lap takes over a minute', () => {
    expect(LAP_SECONDS).toBeGreaterThanOrEqual(60)
  })
})
