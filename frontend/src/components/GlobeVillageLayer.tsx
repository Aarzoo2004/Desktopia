import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react'
import * as THREE from 'three'
import type { GlobeMethods } from 'react-globe.gl'
import type { FolderView, TreeIndex } from '../data/types'
import type { GlobeRegion } from '../utils/globeLayout'
import { HOUSE_SPEC } from '../utils/houseSpecs'
import { generateVillageSteps, type VillageLayout } from '../utils/villageGenerator'
import { perfAdd } from '../utils/perf'

const D2R = Math.PI / 180
/** camera altitude where the preview starts to fade in, and where it is fully revealed */
const HINT_ALT = 0.85, FULL_ALT = 0.25
/** the preview is built below ENTER_ALT and dropped again above EXIT_ALT (a gap, so it never flickers at the edge) */
const ENTER_ALT = 0.9, EXIT_ALT = 0.98
/** terrain plinth: top face and bottom edge, as globe altitude (fraction of the radius) */
const A_TOP = 0.06, A_BOT = 0.02
const RAYS = 96, RINGS = 6
const TREE_BASE = 0.9
/** the village art is flat, so each piece is a card leaning back from the viewer's side of the ground (fixed in the local frame) */
const LEAN = 42 * D2R
const CARD_STRETCH = 1.25

/**
 * One texture per art file for the whole session. The village art repeats (dozens of trees and houses, but only a handful of
 * distinct files), and every Texture is its own image decode and GPU upload: one per card made the first frame of the
 * preview cost seconds. Globe.GL disposes what it removes, so `dispose` is neutralised here: these few textures stay.
 */
const textureCache = new Map<string, THREE.Texture>()
function artTexture(file: string): THREE.Texture {
  let t = textureCache.get(file)
  if (!t) {
    t = new THREE.TextureLoader().load(`/assets/web/${file}`)
    t.colorSpace = THREE.SRGBColorSpace
    t.anisotropy = 4
    t.dispose = () => {}
    textureCache.set(file, t)
  }
  return t
}

/**
 * The first frame that draws the preview would otherwise pay for everything at once: compiling its shaders and uploading
 * every texture to the GPU. Do that ahead of time instead, one texture per idle slice (and the shaders asynchronously),
 * while the preview is still hidden and the camera is far away.
 */
function prewarm(g: GlobeMethods, dio: Diorama) {
  const idle = (cb: () => void) => {
    const w = window as unknown as { requestIdleCallback?: (cb: () => void, o: { timeout: number }) => void }
    if (w.requestIdleCallback) w.requestIdleCallback(cb, { timeout: 400 }); else window.setTimeout(cb, 16)
  }
  const rd = g.renderer() as THREE.WebGLRenderer
  const textures = [...textureCache.values(), dio.label instanceof THREE.MeshBasicMaterial ? dio.label.map : null].filter((t): t is THREE.Texture => !!t)
  let waits = 0
  const step = () => {
    const t = textures.shift()
    if (!t) {
      try { void (rd as unknown as { compileAsync?: (s: THREE.Object3D, c: THREE.Camera) => Promise<unknown> }).compileAsync?.(dio.group, g.camera()) } catch { /* the first draw compiles instead */ }
      return
    }
    if (!t.image) { if (++waits < 200) { textures.push(t); window.setTimeout(step, 50) } return } // still downloading
    const t0 = performance.now()
    try { rd.initTexture(t) } catch { /* uploaded at first draw instead */ }
    perfAdd('preview.texture', performance.now() - t0)
    idle(step)
  }
  idle(step)
}

/**
 * The village plan for a folder's children is the expensive part of the preview (it can take over a second for a crowded
 * folder), so it is made ahead of time in short idle slices, as soon as the leaf is selected, and kept by content.
 */
const villageCache = new Map<string, VillageLayout>()
const villageKey = (folders: FolderView[]) => folders.map(f => `${f.id}:${f.sizeBytes}:${f.category}`).join('|')
const SLICE_MS = 8

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))
const smooth = (a: number, b: number, v: number) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t) }
const wrapLng = (d: number) => ((d + 540) % 360) - 180

interface Diorama {
  regionId: string
  group: THREE.Group
  /** scaled about the anchor point (the region's centre, on the surface) */
  root: THREE.Group
  /** local height of the terrain top at the anchor, so shrinking the diorama keeps it standing on its plinth */
  topZ: number
  ground: THREE.Material[]
  cards: THREE.Material[]
  label: THREE.Material
  blur: { value: number }
}

/** Data item handed to Globe.GL's 3D objects layer. */
interface PreviewDatum { id: string; lat: number; lng: number; region: GlobeRegion }

/**
 * The leaf folder's village as ONE Three.js group in Globe.GL's built-in 3D objects layer (objectsData with
 * objectFacesSurface): the layer puts the group on the surface at the region's lat/lng and turns its local frame
 * (x east, y north, z up) to the globe, so the village rides the planet. Inside that frame:
 *  - a terrain patch whose outline is the folder region's own outline, projected onto the sphere;
 *  - road tiles, the fountain (real geometry) and the village's own art as flat cards.
 * The art (public/assets/*.png) is flat transparent PNG, so the cards are a 2.5D diorama, not volumetric
 * buildings. Cards are fixed in the local frame (leaning back from the south), never billboarded.
 */
function buildDiorama(g: GlobeMethods, r: GlobeRegion, layout: VillageLayout): Diorama {
  const lat0 = r.center.lat, lng0 = r.center.lng
  const cl = Math.max(0.05, Math.cos(lat0 * D2R))
  const R = g.getGlobeRadius()
  const unitsPerDeg = (R * Math.PI) / 180

  // the transform the objects layer applies to this group: translate to the surface point, then Euler(-lat, lng, 0, 'YXZ')
  const p0c = g.getCoords(lat0, lng0, 0)
  const p0 = new THREE.Vector3(p0c.x, p0c.y, p0c.z)
  const q0 = new THREE.Quaternion().setFromEuler(new THREE.Euler(-lat0 * D2R, lng0 * D2R, 0, 'YXZ'))
  const inv = new THREE.Matrix4().compose(p0, q0, new THREE.Vector3(1, 1, 1)).invert()
  const qInv = q0.clone().invert()

  /** a point (offsets in degrees east/north of the anchor, altitude as a fraction of the radius) in the group's local frame */
  const local = (x: number, y: number, alt: number) => {
    const c = g.getCoords(lat0 + y, lng0 + x / cl, alt)
    return new THREE.Vector3(c.x, c.y, c.z).applyMatrix4(inv)
  }
  /** the surface normal at that offset, in the local frame */
  const normalAt = (x: number, y: number) => {
    const c = g.getCoords(lat0 + y, lng0 + x / cl, 0)
    return new THREE.Vector3(c.x, c.y, c.z).normalize().applyQuaternion(qInv)
  }

  const poly = r.ring.map(([lng, lat]) => ({ x: wrapLng(lng - lng0) * cl, y: lat - lat0 }))
  if (poly.length > 2 && poly[0].x === poly[poly.length - 1].x && poly[0].y === poly[poly.length - 1].y) poly.pop()

  // distance from the anchor to the region's outline along a direction (regions are star-shaped around their anchor)
  const hit = (dx: number, dy: number) => {
    let best = Infinity
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i], b = poly[(i + 1) % poly.length]
      const ex = b.x - a.x, ey = b.y - a.y
      const den = dx * ey - dy * ex
      if (Math.abs(den) < 1e-12) continue
      const t = (a.x * ey - a.y * ex) / den
      const u = (a.x * dy - a.y * dx) / den
      if (t > 1e-9 && u >= 0 && u <= 1 && t < best) best = t
    }
    return Number.isFinite(best) ? best : r.inscribedDeg
  }
  const inside = (x: number, y: number, k: number) => { const d = Math.hypot(x, y); return d < 1e-9 || d < k * hit(x / d, y / d) }

  const ground: THREE.Material[] = []
  const cards: THREE.Material[] = []
  const group = new THREE.Group()
  const root = new THREE.Group()
  group.add(root)
  const blur = { value: 0 }

  // ---- terrain: a polar fan whose outer ring follows the region outline
  const bound: number[] = []
  for (let j = 0; j < RAYS; j++) { const a = (j / RAYS) * 2 * Math.PI; bound.push(0.985 * hit(Math.cos(a), Math.sin(a))) }
  const pos: number[] = [], col: number[] = [], idx: number[] = []
  const grassIn = new THREE.Color('#8fcf62'), grassOut = new THREE.Color('#68a548')
  const push = (v: THREE.Vector3, c: THREE.Color) => { pos.push(v.x, v.y, v.z); col.push(c.r, c.g, c.b) }
  push(local(0, 0, A_TOP), grassIn)
  for (let i = 1; i <= RINGS; i++) for (let j = 0; j < RAYS; j++) {
    const a = (j / RAYS) * 2 * Math.PI, s = (i / RINGS) * bound[j]
    const c = grassIn.clone().lerp(grassOut, Math.pow(i / RINGS, 1.6))
    c.offsetHSL(0, 0, 0.03 * Math.sin(j * 1.7 + i * 2.3))
    push(local(Math.cos(a) * s, Math.sin(a) * s, A_TOP), c)
  }
  const vi = (i: number, j: number) => 1 + (i - 1) * RAYS + (j % RAYS)
  for (let j = 0; j < RAYS; j++) idx.push(0, vi(1, j), vi(1, j + 1))
  for (let i = 1; i < RINGS; i++) for (let j = 0; j < RAYS; j++) idx.push(vi(i, j), vi(i + 1, j), vi(i + 1, j + 1), vi(i, j), vi(i + 1, j + 1), vi(i, j + 1))
  const sk0 = pos.length / 3
  const edgeTop = new THREE.Color('#a47c4e'), edgeBot = new THREE.Color('#6d4f31')
  for (let j = 0; j < RAYS; j++) {
    const a = (j / RAYS) * 2 * Math.PI, x = Math.cos(a) * bound[j], y = Math.sin(a) * bound[j]
    push(local(x, y, A_TOP), edgeTop); push(local(x, y, A_BOT), edgeBot)
  }
  for (let j = 0; j < RAYS; j++) {
    const t0 = sk0 + 2 * j, b0 = t0 + 1, t1 = sk0 + 2 * ((j + 1) % RAYS), b1 = t1 + 1
    idx.push(t0, b0, b1, t0, b1, t1)
  }
  const terrain = new THREE.BufferGeometry()
  terrain.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  terrain.setAttribute('color', new THREE.Float32BufferAttribute(col, 3))
  terrain.setIndex(idx)
  const terrainMat = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide, transparent: true, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 })
  ground.push(terrainMat)
  const terrainMesh = new THREE.Mesh(terrain, terrainMat)
  terrainMesh.renderOrder = 1
  root.add(terrainMesh)

  // ---- the village layout (same generator and folder data as the full village), mapped top-down
  const mid = (layout.size - 1) / 2
  const unit = (row: number, col: number) => ({ x: col - row, y: -(col + row - 2 * mid) }) // in tile half-diagonals
  let h = 1.1 // largest tile size that keeps every house well inside the region's outline
  for (const hs of layout.houses) {
    const u = unit(hs.row, hs.col), d = Math.hypot(u.x, u.y)
    if (d > 1e-6) h = Math.min(h, (0.72 * hit(u.x / d, u.y / d)) / d)
  }
  h = Math.max(0.02, h)

  const rp: number[] = [], rc: number[] = [], ri: number[] = []
  const roadCol = new THREE.Color('#d9c8a3')
  for (const t of layout.tiles) {
    if (t.kind !== 'road') continue
    const u = unit(t.row, t.col), cx = u.x * h, cy = u.y * h
    const corners = [[cx - h, cy], [cx, cy + h], [cx + h, cy], [cx, cy - h]]
    if (!corners.every(([x, y]) => inside(x, y, 0.93))) continue
    const base = rp.length / 3
    const shade = roadCol.clone().offsetHSL(0, 0, 0.025 * Math.sin(t.row * 12.9 + t.col * 78.2))
    for (const [x, y] of corners) { const v = local(x, y, A_TOP + 0.0025); rp.push(v.x, v.y, v.z); rc.push(shade.r, shade.g, shade.b) }
    ri.push(base, base + 1, base + 2, base, base + 2, base + 3)
  }
  if (ri.length) {
    const rg = new THREE.BufferGeometry()
    rg.setAttribute('position', new THREE.Float32BufferAttribute(rp, 3))
    rg.setAttribute('color', new THREE.Float32BufferAttribute(rc, 3))
    rg.setIndex(ri)
    const rm = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide, transparent: true, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 })
    ground.push(rm)
    const roads = new THREE.Mesh(rg, rm)
    roads.renderOrder = 2
    root.add(roads)
  }

  // fountain: real geometry, standing along the surface normal
  const hu = h * unitsPerDeg
  const up = new THREE.Vector3(0, 1, 0)
  const stone = new THREE.MeshBasicMaterial({ color: '#d7cdb8', transparent: true })
  const water = new THREE.MeshBasicMaterial({ color: '#7fc8e8', transparent: true })
  ground.push(stone, water)
  const fountain = new THREE.Group()
  const basin = new THREE.Mesh(new THREE.CylinderGeometry(0.85 * hu, 0.95 * hu, 0.3 * hu, 28), stone); basin.position.y = 0.15 * hu
  const wat = new THREE.Mesh(new THREE.CylinderGeometry(0.7 * hu, 0.7 * hu, 0.05 * hu, 28), water); wat.position.y = 0.3 * hu
  const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.1 * hu, 0.14 * hu, 0.7 * hu, 12), stone); stem.position.y = 0.55 * hu
  fountain.add(basin, wat, stem)
  fountain.position.copy(local(0, 0, A_TOP + 0.0025))
  fountain.quaternion.setFromUnitVectors(up, normalAt(0, 0))
  root.add(fountain)

  // cards: fixed in the local frame, tilted back by LEAN, standing on the terrain (bottom of the visible art on the ground)
  const qTilt = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), LEAN)
  const zAxis = new THREE.Vector3(0, 0, 1)
  const addCard = (file: string, x: number, y: number, widthDeg: number, base: number, flip = false) => {
    const map = artTexture(file)
    const m = new THREE.MeshBasicMaterial({ map, transparent: true, alphaTest: 0.2, side: THREE.DoubleSide, depthWrite: true, toneMapped: false })
    // soften the preview by sampling the art from a blurrier mip level (reduced to 0 as zoom progresses)
    m.onBeforeCompile = sh => {
      sh.uniforms.uBlur = blur
      sh.fragmentShader = 'uniform float uBlur;\n' + sh.fragmentShader.replace(
        '#include <map_fragment>',
        '#ifdef USE_MAP\n vec4 sampledDiffuseColor = texture2D( map, vMapUv, uBlur );\n diffuseColor *= sampledDiffuseColor;\n#endif',
      )
    }
    cards.push(m)
    const w = widthDeg * unitsPerDeg
    const geo = new THREE.PlaneGeometry(1, 1)
    geo.translate(0, base - 0.5, 0)
    const mesh = new THREE.Mesh(geo, m)
    mesh.scale.set(flip ? -w : w, w * CARD_STRETCH, 1)
    mesh.position.copy(local(x, y, A_TOP + 0.004))
    mesh.quaternion.setFromUnitVectors(zAxis, normalAt(x, y)).multiply(qTilt)
    mesh.renderOrder = 3
    root.add(mesh)
  }
  for (const t of layout.trees) {
    const u = unit(t.row, t.col), x = u.x * h, y = u.y * h
    if (!inside(x, y, 0.86)) continue
    addCard('tree-prop.png', x, y, (120 / 80) * h * t.scale, TREE_BASE, t.flip)
  }
  // far-to-near so overlapping cards read right while they are still translucent
  const order = [...layout.houses].sort((a, b) => (b.row + b.col) - (a.row + a.col))
  for (const hs of order) {
    const spec = HOUSE_SPEC[hs.variant], u = unit(hs.row, hs.col)
    addCard(spec.file, u.x * h, u.y * h, (spec.width / 80) * h, spec.base)
  }

  // the folder's name, lying on the terrain (it is part of the scene, so the planet occludes it like everything else)
  const cv = document.createElement('canvas')
  cv.width = 1024; cv.height = 256
  const cx = cv.getContext('2d')!
  let fs = 150
  cx.font = `700 ${fs}px "Trebuchet MS", system-ui, sans-serif`
  const tw0 = cx.measureText(r.name).width
  if (tw0 > 960) { fs = Math.floor((fs * 960) / tw0); cx.font = `700 ${fs}px "Trebuchet MS", system-ui, sans-serif` }
  const tw = cx.measureText(r.name).width
  cx.textAlign = 'center'; cx.textBaseline = 'middle'
  cx.lineJoin = 'round'; cx.lineWidth = 22; cx.strokeStyle = 'rgba(255,244,220,0.95)'
  cx.strokeText(r.name, 512, 132)
  cx.fillStyle = '#3a2412'
  cx.fillText(r.name, 512, 132)
  const labelTex = new THREE.CanvasTexture(cv)
  labelTex.colorSpace = THREE.SRGBColorSpace
  labelTex.anisotropy = 4
  const labelMat = new THREE.MeshBasicMaterial({ map: labelTex, transparent: true, depthWrite: false, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 })
  const labelW = clamp((tw / 1024) * r.inscribedDeg * 3.2 + 0.001, r.inscribedDeg * 0.9, r.inscribedDeg * 3) * unitsPerDeg
  const labelY = -0.55 * Math.min(bound[Math.round(RAYS * 0.75) % RAYS], r.inscribedDeg * 1.4)
  const label = new THREE.Mesh(new THREE.PlaneGeometry(labelW, labelW / 4), labelMat)
  label.position.copy(local(0, labelY, A_TOP + 0.007))
  label.quaternion.setFromUnitVectors(zAxis, normalAt(0, labelY))
  label.renderOrder = 4
  root.add(label)

  // nothing in the diorama is pickable: clicks and hovers fall through to the folder region underneath
  group.traverse(o => { o.raycast = () => {} })
  group.visible = false
  return { regionId: r.id, group, root, topZ: local(0, 0, A_TOP).z, ground, cards, label: labelMat, blur }
}

/**
 * Props for Globe.GL's objects layer that put the selected LEAF folder's village diorama on the planet,
 * plus the per-frame reveal driven by camera altitude. Only the explicitly selected leaf gets one.
 *
 * A leaf folder has no sub-folders, so its own village would be empty: the village shown is the neighbourhood
 * it belongs to (its parent's village), standing on the leaf's region. The same folder data feeds the full village.
 */
export function useVillagePreview({ globeRef, leaves, selectedId, index, active, onProgress }: {
  globeRef: MutableRefObject<GlobeMethods | undefined>
  leaves: GlobeRegion[]
  selectedId: string | null
  index: TreeIndex
  active: boolean
  /** the leaf the preview stands on and the zoom progress 0..1 (quantised), so the globe can fade that region */
  onProgress?: (id: string | null, p: number) => void
}) {
  const target = useMemo(() => (selectedId ? leaves.find(l => l.id === selectedId) ?? null : null), [leaves, selectedId])
  const [armed, setArmed] = useState(false)
  const armedRef = useRef(false)
  const current = useRef<Diorama | null>(null)
  const lastReport = useRef('')
  const folders = useMemo(() => (target?.parentId ? index.getChildren(target.parentId) : null), [target, index])
  const planKey = useMemo(() => (folders ? villageKey(folders) : null), [folders])
  const [planned, setPlanned] = useState<string | null>(null)
  useEffect(() => {
    if (!folders || !planKey) { setPlanned(null); return }
    if (villageCache.has(planKey)) { setPlanned(planKey); return }
    setPlanned(null)
    let cancelled = false
    const it = generateVillageSteps(folders)
    const later = (cb: () => void) => {
      const w = window as unknown as { requestIdleCallback?: (cb: () => void, o: { timeout: number }) => void }
      if (w.requestIdleCallback) w.requestIdleCallback(cb, { timeout: 250 }); else window.setTimeout(cb, 0)
    }
    const slice = () => {
      if (cancelled) return
      const t0 = performance.now()
      for (;;) {
        const r = it.next()
        if (r.done) {
          if (villageCache.size > 40) villageCache.delete(villageCache.keys().next().value as string)
          villageCache.set(planKey, r.value); perfAdd('preview.plan', performance.now() - t0); setPlanned(planKey); return
        }
        if (performance.now() - t0 > SLICE_MS) break
      }
      perfAdd('preview.plan.slice', performance.now() - t0)
      later(slice)
    }
    later(slice)
    return () => { cancelled = true }
  }, [folders, planKey])

  useEffect(() => {
    let raf = 0
    const setArm = (v: boolean) => { if (armedRef.current !== v) { armedRef.current = v; setArmed(v) } }
    const tick = () => {
      raf = requestAnimationFrame(tick)
      const g = globeRef.current
      if (!g) return
      const alt = g.pointOfView().altitude
      if (!active || !target) setArm(false)
      else if (!armedRef.current && alt < ENTER_ALT) setArm(true)
      else if (armedRef.current && alt > EXIT_ALT) setArm(false)

      const p = clamp((HINT_ALT - alt) / (HINT_ALT - FULL_ALT), 0, 1)
      const on = armedRef.current && !!target
      const q = Math.round(p * 20) / 20
      const key = `${on ? target!.id : null}:${on ? q : 0}`
      if (key !== lastReport.current) { lastReport.current = key; onProgress?.(on ? target!.id : null, on ? q : 0) }

      const d = current.current
      if (!d) return
      if (!on || d.regionId !== target!.id || p <= 0.001) { d.group.visible = false; return }
      // one progress value p drives everything: region translucency (in the globe), terrain, art, softness, size
      d.group.visible = true
      const gA = (0.22 + 0.78 * smooth(0.1, 0.6, p)) * smooth(0.0, 0.15, p)
      const cA = (0.25 + 0.75 * smooth(0.15, 0.8, p)) * smooth(0.04, 0.22, p)
      d.ground.forEach(m => { m.opacity = gA })
      d.cards.forEach(m => { m.opacity = cA })
      d.label.opacity = smooth(0.02, 0.14, p)
      d.blur.value = 4.5 * (1 - smooth(0.05, 0.85, p))
      const sc = 0.5 + 0.5 * smooth(0.05, 0.85, p)
      d.root.scale.setScalar(sc)
      d.root.position.z = (1 - sc) * d.topZ // scale about the terrain top, not about the surface below it
    }
    raf = requestAnimationFrame(tick)
    return () => { cancelAnimationFrame(raf); setArm(false) }
  }, [active, globeRef, target, onProgress])

  const objectsData = useMemo<PreviewDatum[]>(
    () => (armed && target && planned && planned === planKey ? [{ id: target.id, lat: target.center.lat, lng: target.center.lng, region: target }] : []),
    [armed, target, planned, planKey],
  )

  const objectThreeObject = useCallback((o: object) => {
    const g = globeRef.current
    const d = o as PreviewDatum
    if (!g || !d.region.parentId) return new THREE.Group()
    const t0 = performance.now()
    const plan = villageCache.get(villageKey(index.getChildren(d.region.parentId)))
    if (!plan) return new THREE.Group()
    const dio = buildDiorama(g, d.region, plan)
    perfAdd('preview.build', performance.now() - t0)
    current.current = dio
    prewarm(g, dio)
    return dio.group
  }, [globeRef, index])

  return {
    objectsData,
    objectLat: 'lat',
    objectLng: 'lng',
    objectAltitude: 0,
    objectFacesSurface: true,
    objectThreeObject,
    objectLabel: () => '',
  }
}
