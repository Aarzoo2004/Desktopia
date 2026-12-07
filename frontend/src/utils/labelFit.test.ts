import { SHOW_LEGEND } from '../config/ui'
import { describe, expect, it, vi } from 'vitest'

vi.setConfig({ testTimeout: 120000 })
import { LiveExplorerService } from '../data/live/LiveExplorerService'
import { LazyTree } from '../data/live/LazyTree'
import { createFixtureTransport } from '../data/live/fixtures'
import { getStorageTree } from '../data/mockStorageProvider'
import { overlaps, projectToScreen, reservedLeft, stackWidth, type Rect } from './globeFrame'
import { angleDegBetween, buildGlobeLayout, OPENING_CAMERA, rimScale, visibleRegions, type GlobeLayout, type GlobeRegion } from './globeLayout'
import { textWidthEm, textBlockWidthEm, shorten, boxHeightEm, twoLineSplits } from './labelFit'

const D2R = Math.PI / 180
type Pt = [number, number]

/** azimuthal equal-area projection centred on (lat0, lon0): x east, y north, unit sphere */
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
/** the label's text box as four corners in the plane centred on the label itself */
function corners(r: GlobeRegion, lat0 = r.label.lat, lon0 = r.label.lng): Pt[] {
  const l = r.label
  const hw = (l.widthDeg / 2) * D2R, hh = (l.heightDeg / 2) * D2R, a = l.angleDeg * D2R
  const c = forward(l.lng, l.lat, lat0, lon0)
  return ([[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]] as Pt[]).map(([s, t]) => [c[0] + s * Math.cos(a) - t * Math.sin(a), c[1] + s * Math.sin(a) + t * Math.cos(a)])
}
const sat = (a: Pt[], b: Pt[]) => {
  // separating axis test for two convex quads: true when they overlap
  for (const poly of [a, b]) for (let i = 0; i < 4; i++) {
    const [x1, y1] = poly[i], [x2, y2] = poly[(i + 1) % 4]
    const nx = y1 - y2, ny = x2 - x1
    const proj = (q: Pt[]) => { const v = q.map(([x, y]) => x * nx + y * ny); return [Math.min(...v), Math.max(...v)] }
    const [a0, a1] = proj(a), [b0, b1] = proj(b)
    if (a1 < b0 || b1 < a0) return false
  }
  return true
}

async function build(mode: 'ok' | 'big', depth: number): Promise<GlobeLayout> {
  const tree = await LazyTree.create(new LiveExplorerService(createFixtureTransport({ mode }), { retryDelayMs: 0 }), { prefetch: false })
  await tree.lazy!.prefetchTo(depth)
  return buildGlobeLayout(getStorageTree(tree))
}

/** every sample of the box (corners, edges and the middle) lies inside the region's outline (the largest piece) */
function boxInside(r: GlobeRegion): boolean {
  const ring = r.ring.map(([lon, lat]) => forward(lon, lat, r.label.lat, r.label.lng))
  const hw = (r.label.widthDeg / 2) * D2R, hh = (r.label.heightDeg / 2) * D2R, a = r.label.angleDeg * D2R
  for (let i = 0; i <= 12; i++) for (let j = 0; j <= 4; j++) {
    const s = -hw + (2 * hw * i) / 12, t = -hh + (2 * hh * j) / 4
    if (!inRing(s * Math.cos(a) - t * Math.sin(a), s * Math.sin(a) + t * Math.cos(a), ring)) return false
  }
  return true
}

describe('label fitting: names stay inside their own territory', () => {
  it('text width comes from real glyph advances and names are shortened with an ellipsis', () => {
    expect(textWidthEm('iii')).toBeLessThan(textWidthEm('WWW') / 2)
    expect(textWidthEm('Documents')).toBeGreaterThan(textWidthEm('Docs'))
    const s = shorten('Application Support Files', 6)
    expect(s.endsWith('…')).toBe(true)
    expect(textWidthEm(s)).toBeLessThanOrEqual(6)
    expect(shorten('Pics', 6)).toBe('Pics')
  })

  for (const [mode, depth] of [['ok', 3], ['big', 3], ['big', 5]] as const) {
    it(`${mode} fixture, ${depth} levels: every label box is inside its region, and none overlap, at levels 1..5`, async () => {
      const layout = await build(mode, depth)
      const labelled = layout.regions.filter(r => r.label.sizeDeg > 0)
      expect(labelled.length).toBeGreaterThan(10)
      const outside: string[] = []
      for (const r of labelled) {
        // the box has the text's real width (the fitter's, which the canvas never exceeds) and the glyph box height
        expect(r.label.widthDeg).toBeCloseTo(r.label.sizeDeg * textBlockWidthEm(r.label.text), 6)
        expect(r.label.heightDeg).toBeCloseTo(r.label.sizeDeg * boxHeightEm(r.label.text.split('\n').length), 6)
        if (!boxInside(r)) outside.push(`${r.id} "${r.label.text}" ${r.label.sizeDeg.toFixed(3)}°`)
      }
      expect(outside, outside.join('\n')).toEqual([])
      // the box centre is in the region and no label has a rotation past what stays readable
      for (const r of labelled) expect(Math.abs(r.label.angleDeg)).toBeLessThanOrEqual(65.0001)

      for (let level = 1; level <= 5; level++) {
        const shown = visibleRegions(layout, level).filter(r => r.label.sizeDeg > 0)
        const clash: string[] = []
        for (let i = 0; i < shown.length; i++) {
          const a = shown[i], ca = corners(a)
          for (let j = i + 1; j < shown.length; j++) {
            const b = shown[j]
            // far apart on the sphere: cannot touch (the biggest box is far below 60 degrees)
            const d = Math.hypot(...forward(b.label.lng, b.label.lat, a.label.lat, a.label.lng))
            if (d > 1.1) continue
            if (sat(ca, corners(b, a.label.lat, a.label.lng))) clash.push(`${a.id} x ${b.id}`)
          }
        }
        expect(clash, `level ${level}`).toEqual([])
      }
    })
  }

  it('drive names sit on their land (inside the continent) and clear of the free-space label', async () => {
    const layout = await build('ok', 2)
    const drives = layout.regions.filter(r => r.kind === 'drive')
    expect(drives.length).toBeGreaterThan(1)
    for (const d of drives) {
      expect(d.label.sizeDeg, d.name).toBeGreaterThan(0)
      expect(boxInside(d), d.name).toBe(true)
      const free = layout.regions.find(r => r.kind === 'free' && r.parentId === d.id)
      if (free && free.label.sizeDeg > 0) expect(sat(corners(d), corners(free, d.label.lat, d.label.lng)), d.name).toBe(false)
    }
  })

  it('a region too small for any readable text gets size 0 (never drawn) instead of overflowing', async () => {
    const layout = await build('big', 3)
    const tiny = layout.regions.filter(r => r.kind === 'folder' && r.inscribedDeg < 0.02)
    for (const r of tiny) expect(r.label.sizeDeg === 0 || boxInside(r)).toBe(true)
  })

  it('a big region keeps its full name (shrink or two lines before any ellipsis); a split is at a space or a camel-case boundary', () => {
    const GiB = 1024 ** 3
    const kid = (name: string, gib: number) => ({ id: `c:/${name}`, parentId: 'c:', name, kind: 'folder' as const, usedBytes: gib * GiB, fileCount: 10, category: 'general' as const, childFolderCount: 0, children: [] })
    const drive = { id: 'c:', parentId: 'pc', name: 'OS (C:)', kind: 'drive' as const, capacityBytes: 512 * GiB, freeBytes: 200 * GiB, usedBytes: 312 * GiB, fileCount: 100, category: 'general' as const, childFolderCount: 4, children: [kid('WindowsApps', 60), kid('Microsoft Office', 50), kid('Common Files', 40), kid('MySQL', 30), kid('MongoDB', 25), kid('WizTree', 20), kid('PostgreSQL', 20), kid('Tiny', 0.001)] }
    const layout = buildGlobeLayout({ id: 'pc', parentId: null, name: 'pc', kind: 'folder', usedBytes: 0, fileCount: 0, category: 'general', childFolderCount: 1, children: [drive] })
    for (const name of ['WindowsApps', 'Microsoft Office', 'Common Files', 'MySQL', 'MongoDB', 'WizTree', 'PostgreSQL']) {
      const r = layout.regions.find(x => x.name === name)!
      expect(r.label.text.includes('…'), name).toBe(false)
      expect(r.label.text.split('\n').join('').replace(/\s/g, ''), name).toBe(name.replace(/\s/g, ''))
      // no break is invented inside a short single word (WindowsApps, MySQL, MongoDB, WizTree, PostgreSQL stay whole)
      if (!name.includes(' ')) expect(r.label.text, name).toBe(name)
      expect(r.label.sizeDeg, name).toBeGreaterThan(0.16)
      expect(boxInside(r), name).toBe(true)
    }
    expect(twoLineSplits('Microsoft Office')[0]).toBe('Microsoft\nOffice')
    expect(twoLineSplits('WindowsApps')[0]).toBe('Windows\nApps')
    expect(twoLineSplits('word')).toEqual([])
    // a name is only ever shortened when the full name could not reach a readable size
    for (const r of layout.regions) if (r.label.text.endsWith('…')) expect(r.label.sizeDeg).toBeGreaterThanOrEqual(0.16)
  })

  it('live-like two drives (OS (C:) + New Volume (D:)): every drive name is whole, on the visible hemisphere and readable at the opening camera', () => {
    const GiB = 1024 ** 3
    const mk = (id: string, name: string, cap: number, used: number) => ({ id, parentId: 'pc', name, kind: 'drive' as const, capacityBytes: cap, freeBytes: cap - used, usedBytes: used, fileCount: 10, category: 'general' as const, childFolderCount: 1, children: [] })
    const alt = OPENING_CAMERA.altitude
    const horizon = Math.acos(1 / (1 + alt)) / D2R
    const pxPerDeg = 700 / (53.4 * alt) // a 700 px tall window
    for (const [uc, ud] of [[263.5, 83.8], [250, 150], [250, 20], [100, 5], [290, 190], [250, 0.5]]) {
      const layout = buildGlobeLayout({ id: 'pc', parentId: null, name: 'pc', kind: 'folder', usedBytes: 0, fileCount: 0, category: 'general', childFolderCount: 2, children: [mk('c:', 'OS (C:)', 294599856128, uc * GiB), mk('d:', 'New Volume (D:)', 214747312128, ud * GiB)] })
      for (const r of layout.regions.filter(x => x.kind === 'drive')) {
        const l = r.label, tag = `${r.name} used ${uc}/${ud}`
        expect(l.text.replace('\n', ' '), tag).toBe(r.name)
        expect(boxInside(r), tag).toBe(true)
        // (a drive that is almost all free space has only a sliver of land to write on: readability is asserted for real splits)
        if (ud >= 20) expect(l.sizeDeg * pxPerDeg, tag).toBeGreaterThanOrEqual(10)
        // every corner of the box: angle from the view centre stays well inside the horizon
        const a = l.angleDeg * D2R
        for (const [s, t] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
          const dx = (s * l.widthDeg) / 2, dy = (t * l.heightDeg) / 2
          const east = dx * Math.cos(a) - dy * Math.sin(a), north = dx * Math.sin(a) + dy * Math.cos(a)
          const dist = Math.hypot(east, north) * D2R, bearing = Math.atan2(east, north)
          const la0 = l.lat * D2R
          const lat = Math.asin(Math.sin(la0) * Math.cos(dist) + Math.cos(la0) * Math.sin(dist) * Math.cos(bearing))
          const lng = l.lng * D2R + Math.atan2(Math.sin(bearing) * Math.sin(dist) * Math.cos(la0), Math.cos(dist) - Math.sin(la0) * Math.sin(lat))
          const ang = angleDegBetween(OPENING_CAMERA.lat, OPENING_CAMERA.lng, lat / D2R, lng / D2R)
          expect(ang, `${tag} corner`).toBeLessThan(horizon - 5)
          expect(ang, `${tag} corner (face-on enough)`).toBeLessThan(48)
        }
        expect(rimScale(l, alt, OPENING_CAMERA), tag).toBe(1)
        // the whole continent faces the viewer on first load, not only its name
        const far = Math.max(...r.pieces.flat().map(([lon, lat]) => angleDegBetween(OPENING_CAMERA.lat, OPENING_CAMERA.lng, lat, lon)))
        expect(far, `${tag} continent`).toBeLessThanOrEqual(horizon - 10)
      }
    }
  })

  it('the left stack never covers a drive name or the planet: the globe is centred right of the stack (1200x700, 1000x650, 800x560)', () => {
    const GiB = 1024 ** 3
    const mk = (id: string, name: string, cap: number, used: number) => ({ id, parentId: 'pc', name, kind: 'drive' as const, capacityBytes: cap, freeBytes: cap - used, usedBytes: used, fileCount: 10, category: 'general' as const, childFolderCount: 1, children: [] })
    const layout = buildGlobeLayout({ id: 'pc', parentId: null, name: 'pc', kind: 'folder', usedBytes: 0, fileCount: 0, category: 'general', childFolderCount: 2, children: [mk('c:', 'OS (C:)', 294599856128, 263.5 * GiB), mk('d:', 'New Volume (D:)', 214747312128, 83.8 * GiB)] })
    for (const [W, H] of [[1200, 700], [1000, 650], [800, 560]]) {
      const reserve = reservedLeft(W), sw = stackWidth(W)
      expect(sw, `${W}`).toBeGreaterThan(0)
      const areaW = W - reserve, areaH = H
      // the stack: legend (about 120 px, only when SHOW_LEGEND) + gap + info card (up to 44% of the height, at least 150 px), centred vertically
      const stackH = (SHOW_LEGEND ? 120 + 12 : 0) + Math.min(0.44 * H, 260)
      const stack: Rect = { x0: 16, y0: H / 2 - stackH / 2, x1: 16 + sw, y1: H / 2 + stackH / 2 }
      // the planet disc itself stays right of the stack, and is not shrunk below a sensible size
      const radiusPx = (Math.tan(Math.asin(1 / (1 + OPENING_CAMERA.altitude))) / Math.tan(25 * D2R)) * (areaH / 2)
      expect(reserve + areaW / 2 - radiusPx, `${W}x${H} planet left edge`).toBeGreaterThanOrEqual(stack.x1)
      expect(radiusPx, `${W}x${H} planet radius`).toBeGreaterThan(180)
      for (const r of layout.regions.filter(x => x.kind === 'drive')) {
        const l = r.label, a = l.angleDeg * D2R
        const pts: Array<[number, number]> = []
        for (const [s, t] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
          const dx = (s * l.widthDeg) / 2, dy = (t * l.heightDeg) / 2
          const east = dx * Math.cos(a) - dy * Math.sin(a), north = dx * Math.sin(a) + dy * Math.cos(a)
          const dist = Math.hypot(east, north) * D2R, bearing = Math.atan2(east, north), la0 = l.lat * D2R
          const lat = Math.asin(Math.sin(la0) * Math.cos(dist) + Math.cos(la0) * Math.sin(dist) * Math.cos(bearing))
          const lng = l.lng * D2R + Math.atan2(Math.sin(bearing) * Math.sin(dist) * Math.cos(la0), Math.cos(dist) - Math.sin(la0) * Math.sin(lat))
          const p = projectToScreen(lat / D2R, lng / D2R, OPENING_CAMERA, OPENING_CAMERA.altitude, areaW, areaH)
          expect(p, `${r.name} corner visible at ${W}x${H}`).not.toBeNull()
          pts.push([reserve + p![0], p![1]])
        }
        const box: Rect = { x0: Math.min(...pts.map(q => q[0])), x1: Math.max(...pts.map(q => q[0])), y0: Math.min(...pts.map(q => q[1])), y1: Math.max(...pts.map(q => q[1])) }
        expect(overlaps(box, stack), `${r.name} vs stack at ${W}x${H}`).toBe(false)
        // and the name lies inside the visible area
        expect(box.x0, `${r.name} ${W}`).toBeGreaterThan(reserve)
        expect(box.x1, `${r.name} ${W}`).toBeLessThan(W)
        expect(box.y0).toBeGreaterThan(0)
        expect(box.y1).toBeLessThan(H)
      }
    }
  })
})
