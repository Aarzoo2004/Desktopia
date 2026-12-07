import { describe, expect, it } from 'vitest'
import { cleanPercent, orbitAngle, orbitLayout } from './orbit'

describe('orbit loader helpers', () => {
  it('never invents a percentage', () => {
    expect(cleanPercent(null)).toBeNull()
    expect(cleanPercent(undefined)).toBeNull()
    expect(cleanPercent(NaN)).toBeNull()
    expect(cleanPercent(Infinity)).toBeNull()
  })
  it('clamps real percentages to 0..100', () => {
    expect(cleanPercent(-5)).toBe(0)
    expect(cleanPercent(42)).toBe(42)
    expect(cleanPercent(180)).toBe(100)
  })
  it('0% starts the orbit and 100% completes one full circle', () => {
    expect(orbitAngle(0)).toBe(0)
    expect(orbitAngle(25)).toBe(90)
    expect(orbitAngle(100)).toBe(360)
    expect(orbitAngle(250)).toBe(360)
  })
  it('keeps the whole mascot inside the stage and clear of the globe', () => {
    for (const d of [160, 240, 340, 520]) {
      const l = orbitLayout(d)
      expect(l.ring + l.mascot / 2).toBeLessThan(d / 2)
      expect(l.gap).toBeGreaterThan(0)
    }
  })
})
