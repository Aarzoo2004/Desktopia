import { perfAdd } from '../utils/perf'
import { noSubfoldersNote } from '../utils/folderWording'
import { coverageNote } from '../utils/coverage'
import { pickEnterTarget } from '../utils/enterTarget'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import Globe, { type GlobeMethods } from 'react-globe.gl'
import { AmbientLight, Color, DirectionalLight, HemisphereLight, MeshPhongMaterial, MeshPhysicalMaterial, Object3D } from 'three'
import { motion, useReducedMotion } from 'motion/react'
import { formatBytes, type StorageNode } from '../data/mockStorageProvider'
import type { FolderCategory, TreeIndex } from '../data/types'
import { IS_LIVE } from '../data/dataSource'
import { useVillagePreview } from './GlobeVillageLayer'
import { createLabelMesh, engraveStyle, updateLabelMesh, type LabelStyle } from './engravedLabels'
import { reservedLeft, stackWidth } from '../utils/globeFrame'
import { addStarfield, type Starfield } from './globeStarfield'
import { SHOW_LEGEND } from '../config/ui'
import { IndexBoard } from './IndexBoard'
import { ZoomToolbar } from './ZoomToolbar'
import { OPENING_CAMERA, rimScale, visibleRegions, type GlobeLayout, type GlobeRegion } from '../utils/globeLayout'

const HOME_VIEW = OPENING_CAMERA
/** zooming in closer than this (the camera bottoms out near 0.21) leaves the globe for the full village */
const ENTER_ALTITUDE = 0.235
const D2R = Math.PI / 180
/** clay-style continent colours, one per drive in layout order (pink, sand, sage, apricot) */
const DRIVE_HUES = ['#e69ab9', '#cfae72', '#93b872', '#e3a35e']
/** extra reach beyond what the screen shows, so regions are already built when a drag brings them in (the view is only known to a few degrees) */
const CULL_MARGIN_DEG = 10
/** how far from the point under the camera (degrees of arc) the screen reaches: the corner of a view with the camera's 50-degree field */
function screenReachDeg(altitude: number, aspect: number): number {
  const d = 1 + altitude, horizon = Math.acos(1 / d) / D2R
  const half = Math.atan(Math.tan(25 * D2R) * Math.max(1, aspect)) // half the field of view across the wider side
  const s = d * Math.sin(half)
  return s >= 1 ? horizon : Math.min(horizon, (Math.asin(s) - half) / D2R)
}
/** no label is drawn taller than this on screen, so a big neighbour does not shout over the folder being looked at */
const MAX_LABEL_PX = 44

const CATEGORY_COLOR: Record<FolderCategory, string> = {
  document: '#d9b074', media: '#f2a3c2', code: '#9fbd7a', archive: '#e9a96b', general: '#c9ab82',
}
/** free space: the deeper blue patch of the reference */
const FREE_COLOR = '#4a82d6'
const CATEGORY_LABEL: Record<FolderCategory, string> = {
  document: 'Documents', media: 'Photos & media', code: 'Code & data', archive: 'Backups & archives', general: 'Other',
}

function mix(hex: string, with_: string, t: number): string {
  const p = (h: string) => {
    const m = /^rgb\((\d+),\s*(\d+),\s*(\d+)\)$/.exec(h)
    return m ? [+m[1], +m[2], +m[3]] : [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16))
  }
  const a = p(hex), b = p(with_)
  return `rgb(${a.map((v, i) => Math.round(v + (b[i] - v) * t)).join(',')})`
}

/** roughly how wide a label can be inside the region (degrees of arc) */
const widthDegOf = (r: GlobeRegion) => r.inscribedDeg * 2.3
/** height of each depth above the sea; a child always sits above its parent */
const MAX_LABELS = 90
const depthAltitude = (r: GlobeRegion) => (r.kind === 'free' ? 0.006 : 0.012 + 0.005 * Math.max(0, r.depth - 1))
const SHELF = { id: 'shelf' }
/** a name smaller than this on screen is not drawn */
const LABEL_MIN_PX = 9

/** Abstract ocean surface, painted once on a canvas (equirectangular) so the sphere has shading and depth. */
function makeOceanTexture(): string {
  const w = 2048, h = 1024
  const c = document.createElement('canvas')
  c.width = w; c.height = h
  const x = c.getContext('2d')
  if (!x) return ''
  const g = x.createLinearGradient(0, 0, 0, h)
  g.addColorStop(0, '#9ccff5'); g.addColorStop(0.3, '#78b4ea'); g.addColorStop(0.5, '#6aa6e2'); g.addColorStop(0.7, '#78b4ea'); g.addColorStop(1, '#9ccff5')
  x.fillStyle = g; x.fillRect(0, 0, w, h)
  let seed = 11
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 }
  for (let i = 0; i < 900; i++) {
    const px = rnd() * w, py = rnd() * h, r = 18 + rnd() * 120
    const light = rnd() < 0.5
    const wraps = px < r ? w : px > w - r ? -w : 0
    for (const ox of wraps ? [0, wraps] : [0]) {
      const rg = x.createRadialGradient(px + ox, py, 0, px + ox, py, r)
      rg.addColorStop(0, light ? 'rgba(220,240,255,0.16)' : 'rgba(40,90,170,0.12)'); rg.addColorStop(1, 'rgba(0,0,0,0)')
      x.fillStyle = rg; x.beginPath(); x.arc(px + ox, py, r, 0, Math.PI * 2); x.fill()
    }
  }
  return c.toDataURL('image/jpeg', 0.88)
}

const angleDeg = (la1: number, lo1: number, la2: number, lo2: number) => {
  const a = la1 * D2R, b = la2 * D2R, d = (lo2 - lo1) * D2R
  return Math.acos(Math.max(-1, Math.min(1, Math.sin(a) * Math.sin(b) + Math.cos(a) * Math.cos(b) * Math.cos(d)))) / D2R
}

const eyesPanel = { background: 'rgba(24,24,26,0.78)', backdropFilter: 'blur(14px)', WebkitBackdropFilter: 'blur(14px)', border: '1px solid rgba(255,255,255,0.12)', color: '#fff', scrollbarWidth: 'thin', scrollbarColor: 'rgba(255,255,255,0.3) transparent', fontFamily: "'Barlow Semi Condensed', system-ui, sans-serif" } as const
const parchment = { background: 'linear-gradient(#fffaf0, #f6e7c2)', border: '2px solid #c9a766', color: '#4a3417', boxShadow: '0 8px 20px rgba(20,30,50,0.35)' }

interface Props {
  layout: GlobeLayout
  /** storage tree root (This PC) */
  root: StorageNode
  /** the shared folder hierarchy (the on-globe village reads its houses from here) */
  index: TreeIndex
  selectedId: string | null
  onSelect: (id: string | null) => void
  /** open the existing village for this folder id */
  onEnterVillage: (id: string) => void
  /** false while the village is showing: the globe stops rendering and ignores input */
  active: boolean
  /** reports the bottom edge of the index board (0 when hidden), so the chat panel can sit below it */
  onBoardBottom?: (px: number) => void
  /** bump to fly the camera back to the current selection (used when returning from the village) */
  focusKey: number
}

export function GlobeView({ layout, root, index, selectedId, onSelect, onEnterVillage, active, focusKey, onBoardBottom }: Props) {
  const reduce = useReducedMotion()
  const globeRef = useRef<GlobeMethods | undefined>(undefined)
  const wrapRef = useRef<HTMLDivElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const [rootW, setRootW] = useState(1000)
  const [size, setSize] = useState({ w: 1000, h: 700 })
  const [hoverId, setHoverId] = useState<string | null>(null)
  const [alt, setAlt] = useState(HOME_VIEW.altitude)
  const altRef = useRef(HOME_VIEW.altitude)
  const flyingUntil = useRef(0)
  const previewIdRef = useRef<string | null>(null) // the leaf whose village preview is showing (see previewId)
  const entering = useRef(false)
  const [ready, setReady] = useState(false)
  // where the camera looks (quantised): labels near the globe's rim are flattened to a sliver, so they are not drawn there
  const [view, setView] = useState({ lat: HOME_VIEW.lat, lng: HOME_VIEW.lng })
  // the leaf the village preview is building in, and how far along it is (drives the region's fade and its label)
  const [leafFade, setLeafFade] = useState<{ id: string | null; hide: boolean }>({ id: null, hide: false })

  const nodeById = useMemo(() => {
    const m = new Map<string, StorageNode>()
    const walk = (n: StorageNode) => { m.set(n.id, n); n.children.forEach(walk) }
    walk(root)
    return m
  }, [root])

  useEffect(() => {
    const el = wrapRef.current, root = rootRef.current
    if (!el || !root) return
    const ro = new ResizeObserver(() => { setSize({ w: el.clientWidth, h: el.clientHeight }); setRootW(root.clientWidth) })
    ro.observe(el); ro.observe(root)
    setSize({ w: el.clientWidth, h: el.clientHeight }); setRootW(root.clientWidth)
    return () => ro.disconnect()
  }, [])
  // the left column belongs to the legend and info card; the planet is centred in the area to its right
  const stackW = stackWidth(rootW)
  // On wide screens the planet is centred on the page (the side panel only overlaps empty space); on narrower ones a left column is kept free.
  const leftReserve = rootW >= 1280 ? 0 : reservedLeft(rootW)
  // The canvas covers the whole scene (one continuous background, glow never clipped). The planet is centred in the free
  // area to the right of the stack by shifting the camera's view window, so picking uses the same offset.
  useEffect(() => {
    const cam = globeRef.current?.camera() as import('three').PerspectiveCamera | undefined
    if (!cam || !ready || size.w < 2) return
    if (leftReserve > 0) cam.setViewOffset(size.w, size.h, -leftReserve / 2, 0, size.w, size.h)
    else cam.clearViewOffset()
    cam.updateProjectionMatrix()
  }, [ready, size.w, size.h, leftReserve])

  // ----- selection helpers ---------------------------------------------------------------
  const selected = selectedId ? layout.byId.get(selectedId) ?? null : null
  // dev only: lets a browser check read the camera and the layout (not part of the app)
  useEffect(() => {
    if (!import.meta.env.DEV) return
    ;(window as unknown as { __globeDebug?: unknown }).__globeDebug = { pov: () => globeRef.current?.pointOfView(), go: (p: { lat: number; lng: number; altitude: number }) => globeRef.current?.pointOfView(p, 0), globe: () => globeRef.current, info: () => { const r = globeRef.current?.renderer(); return r ? { calls: r.info.render.calls, triangles: r.info.render.triangles, geometries: r.info.memory.geometries, pixelRatio: r.getPixelRatio() } : null }, layout }
  }, [layout])
  const chain = useMemo(() => {
    const s = new Set<string>()
    for (let r = selected; r; r = r.parentId ? layout.byId.get(r.parentId) ?? null : null) s.add(r.id)
    return s
  }, [selected, layout])
  const trail = useMemo(() => {
    const out: GlobeRegion[] = []
    for (let r = selected; r; r = r.parentId ? layout.byId.get(r.parentId) ?? null : null) out.unshift(r)
    return out
  }, [selected, layout])
  // The location path and the Index board share the top edge: when the path is too long to fit left of the board it
  // would run underneath it, so the board then drops below the path (as it does on very narrow screens).
  const navRef = useRef<HTMLElement>(null)
  const [navW, setNavW] = useState(0)
  useLayoutEffect(() => {
    const el = navRef.current
    if (!el) return
    const measure = () => setNavW(el.scrollWidth)
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [active, trail, rootW])
  const boardW = Math.min(rootW < 740 ? 340 : 520, rootW - 32)
  const boardLowered = rootW < 560 || 16 + navW + 16 > rootW - 16 - boardW

  // ----- progressive detail: deeper regions appear as the camera approaches -------------------
  // top-level folders are always drawn; deeper folders replace their parent as the camera approaches
  // A level opens at the altitude where its names become readable (about half of that level's regions can print theirs),
  // so a region never shows up without its name. Above the first level the planet is plain: one solid colour per drive.
  const reveal = useMemo(() => {
    const fallback = [0, 1.05, 0.62, 0.45, 0.34, 0.27]
    const out = [Infinity]
    for (let d = 1; d <= 5; d++) {
      const alts = layout.regions.filter(r => r.depth === d && r.kind !== 'free' && r.kind !== 'drive').map(r => (r.label.sizeDeg * size.h) / (53.4 * LABEL_MIN_PX)).sort((a, b) => a - b)
      let a = alts.length >= 2 ? alts[Math.floor(alts.length / 2)] : fallback[d]
      a = Math.min(a, d === 1 ? 1.3 : fallback[d] * 1.5)
      out.push(d === 1 ? Math.max(a, 0.5) : Math.min(Math.max(a, 0.2), out[d - 1] * 0.85))
    }
    return out
  }, [layout, size.h])
  let level = 0
  for (let d = 1; d <= 5; d++) if (alt <= reveal[d]) level = d
  // live: fetch the sub-regions one level ahead of what is drawn, so zooming in finds them already there
  const resumeTimer = useRef<number | undefined>(undefined)
  useEffect(() => { void index.lazy?.prefetchTo(level + 1) }, [index, level, layout])
  useEffect(() => () => { window.clearTimeout(resumeTimer.current); index.lazy?.pauseBackground(false) }, [index])
  // (a region whose sub-regions are showing is not drawn itself, so tiles never double up)
  const visible = useMemo(() => level === 0 ? layout.regions.filter(r => r.kind === 'drive') : visibleRegions(layout, level, chain), [layout, level, chain])
  // Only what the camera can see is handed to the renderer. Building a polygon costs a few milliseconds, so drawing
  // hundreds of regions behind the planet or far off-screen (at deep zoom levels) froze the page for seconds.
  const cullDeg = useMemo(() => screenReachDeg(alt, (size.w + leftReserve) / Math.max(1, size.h)) + CULL_MARGIN_DEG, [alt, size.w, size.h, leftReserve])
  const inView = useMemo(
    () => visible.filter(r => r.kind === 'free' || angleDeg(view.lat, view.lng, r.center.lat, r.center.lng) - r.radiusDeg <= cullDeg || (selectedId !== null && r.id === selectedId)),
    [visible, view, cullDeg, selectedId],
  )
  // One stable GeoJSON object per region (the renderer keys its meshes on identity).
  const geometry = useMemo(() => {
    const m = new Map<string, unknown>()
    layout.regions.forEach(r => m.set(r.id, r.pieces.length > 1 ? { type: 'MultiPolygon', coordinates: r.pieces.map(p => [p]) } : { type: 'Polygon', coordinates: [r.ring] }))
    layout.shelves.forEach(sh => m.set(sh.id, { type: 'Polygon', coordinates: [sh.ring] }))
    return m
  }, [layout])
  const shelves = useMemo(() => layout.shelves.map(sh => ({ ...SHELF, id: sh.id, driveId: sh.driveId })), [layout])
  const polygons = useMemo(() => [...shelves, ...inView] as Array<GlobeRegion | typeof shelves[number]>, [shelves, inView])
  // Names are printed ON the surface (flat text meshes lying on the sphere). Each region's label was
  // fitted to its own shape in the layout; here it is only shown when it would be legible on screen.
  const labels = useMemo(() => {
    const pxPerDeg = size.h / (53.4 * alt)
    // a label near the planet's rim is flattened to a sliver or cut by the horizon: the whole box (not just its centre) must
    // stay on the facing side, so a wide one is drawn smaller (see rimScale) and hidden when that would make it unreadable
    const facing = (r: GlobeRegion) => rimScale(r.label, alt, view) >= 0.5
    const legible = (r: GlobeRegion) => r.label.sizeDeg * rimScale(r.label, alt, view) * pxPerDeg >= LABEL_MIN_PX && facing(r)
    // plain far view: only the drives are named (the free-space patch is not drawn there, so it has no name either)
    if (level === 0) return layout.regions.filter(r => r.kind === 'drive' && legible(r))
    // every label is a 3D text mesh (thousands of triangles each): show the biggest ones only
    const all = inView.filter(r => legible(r) && !(r.id === leafFade.id && leafFade.hide))
    return all.length > MAX_LABELS ? [...all].sort((a, b) => b.label.sizeDeg - a.label.sizeDeg).slice(0, MAX_LABELS) : all
  }, [inView, layout, alt, size.h, leafFade, view, level])

  // ----- camera ---------------------------------------------------------------------------
  const fly = useCallback((pov: { lat: number; lng: number; altitude: number }, ms: number) => {
    const g = globeRef.current
    if (!g) return
    const dur = reduce ? 0 : ms
    flyingUntil.current = performance.now() + dur + 150
    // the hover tooltip belongs to where the pointer was before the camera moved: hide it until the pointer moves again
    const wrap = wrapRef.current
    if (wrap) {
      wrap.dataset.flying = '1'
      const clear = () => { delete wrap.dataset.flying; wrap.removeEventListener('pointermove', clear) }
      window.setTimeout(() => wrap.addEventListener('pointermove', clear), dur + 150)
    }
    g.pointOfView(pov, dur)
  }, [reduce])

  const focusRegion = useCallback((r: GlobeRegion, ms = 1100) => {
    const rho = Math.max(widthDegOf(r), 0.55 * r.radiusDeg)
    let altitude = Math.max(0.24, Math.min(2.2, rho * D2R * 2.7))
    // a drive is drawn solid above the first level: fly in far enough that its folders are open (and named)
    if (r.kind === 'drive' && Number.isFinite(reveal[1])) altitude = Math.min(altitude, reveal[1] * 0.9)
    fly({ lat: r.center.lat, lng: r.center.lng, altitude }, ms)
  }, [fly, reveal])

  const setAltitude = (a: number) => {
    altRef.current = a
    setAlt(prev => (Math.abs(prev - a) > 0.02 ? a : prev))
  }

  // Globe set-up: direct drag / wheel / pinch controls with a little inertia; the idle spin only
  // runs before first use and after a long pause, and stops the moment the user touches the globe.
  const selectedRef = useRef(selectedId)
  selectedRef.current = selectedId
  useEffect(() => {
    const g = globeRef.current
    if (!g || !ready) return
    const c = g.controls() as unknown as {
      autoRotate: boolean; autoRotateSpeed: number; minDistance: number; maxDistance: number; zoomSpeed: number; rotateSpeed: number
      enableDamping: boolean; dampingFactor: number; enablePan: boolean; enableRotate: boolean; enableZoom: boolean
      addEventListener: (t: string, f: () => void) => void; removeEventListener: (t: string, f: () => void) => void
    }
    c.enableRotate = true; c.enableZoom = true; c.enablePan = false
    c.enableDamping = true; c.dampingFactor = 0.09
    c.rotateSpeed = 0.7; c.zoomSpeed = 0.9
    c.minDistance = 105; c.maxDistance = 420
    c.autoRotateSpeed = 0.3
    // the planet opens still, facing both continents: the idle spin only starts after 12 s without any input
    c.autoRotate = false
    let idle: number | undefined
    const stop = () => { c.autoRotate = false; window.clearTimeout(idle) }
    const later = () => { window.clearTimeout(idle); idle = window.setTimeout(() => { if (!selectedRef.current) c.autoRotate = true }, 12000) }
    // any pointer movement over the globe pauses the spin, so clicking a moving target never happens
    const el = wrapRef.current
    const onMove = () => { c.autoRotate = false; later() }
    c.addEventListener('start', stop)
    c.addEventListener('end', later)
    el?.addEventListener('pointermove', onMove)
    g.pointOfView(HOME_VIEW, 0)
    later()
    return () => { window.clearTimeout(idle); c.removeEventListener('start', stop); c.removeEventListener('end', later); el?.removeEventListener('pointermove', onMove) }
  }, [ready])

  const oceanMaterial = useMemo(
    () => new MeshPhongMaterial({ color: new Color('#a9cdf7'), specular: new Color('#6f9ad6'), emissive: new Color('#2e6cbc'), emissiveIntensity: 0.5, shininess: 6 }),
    [],
  )
  const oceanTexture = useMemo(() => makeOceanTexture(), [])

  // Soft studio light that travels with the camera, so the clay always has a lit side facing the viewer: a warm key
  // from the upper left (it makes the soft sheen), a cool fill from the lower right and an even ambient. The default
  // light is fixed in the world, which left the planet flat-lit from straight above.
  useEffect(() => {
    const g = globeRef.current
    if (!g || !ready) return
    const cam = g.camera(), scene = g.scene()
    const rig = new Object3D()
    const mk = (hex: string, intensity: number, x: number, y: number) => {
      const l = new DirectionalLight(hex, intensity)
      l.position.set(x, y, 2)
      l.target.position.set(0, 0, -10)
      rig.add(l, l.target)
      return l
    }
    mk('#fff0d8', 1.35, -1.4, 1.5)
    mk('#bcd4ff', 0.3, 1.6, -1.2)
    if (!cam.parent) scene.add(cam)
    cam.add(rig)
    const prev = g.lights()
    g.lights([new AmbientLight('#e6edff', 1.05), new HemisphereLight('#ffffff', '#8aa4d4', 0.45)])
    return () => { cam.remove(rig); g.lights(prev) }
  }, [ready])
  // The sky lives in the globe's own scene (same camera, same render pass), see globeStarfield.ts
  const sky = useRef<Starfield | null>(null)
  useEffect(() => {
    const g = globeRef.current
    if (!g || !ready) return
    const s = addStarfield(g.scene(), () => g.renderer().getPixelRatio(), !!reduce)
    sky.current = s
    if (import.meta.env.DEV) (window as unknown as { __starDebug?: unknown }).__starDebug = { project: (layer: number, i: number) => s.project(layer, i, g.camera()), reduced: (v: boolean) => s.setReducedMotion(v) }
    return () => { s.dispose(); sky.current = null }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready])
  useEffect(() => { sky.current?.setReducedMotion(!!reduce) }, [reduce, ready])

  // Clay: a satin body with a soft clear coat (the sheen), one material per colour so recolouring never touches a shared one
  const clay = useRef(new Map<string, MeshPhysicalMaterial>())
  /** the material of the leaf whose preview is growing: its opacity is set directly each frame (no React, no globe re-render) */
  const leafMat = useRef<MeshPhysicalMaterial | null>(null)
  const leafP = useRef(0)
  const leafOpacity = () => 1 - 0.55 * Math.min(1, leafP.current / 0.6)
  const clayMaterial = useCallback((o: object, color: string, fadeable = false) => {
    const r = o as GlobeRegion
    const key = `${fadeable ? 'f' + r.id : r.kind === 'free' ? 'w' : 'c'}${color}`
    let m = clay.current.get(key)
    if (!m) {
      const rgba = /^rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)$/.exec(color)
      const alpha = rgba?.[4] !== undefined ? +rgba[4] : 1
      const water = r.kind === 'free'
      m = new MeshPhysicalMaterial({
        color: rgba ? new Color(`rgb(${rgba[1]},${rgba[2]},${rgba[3]})`) : new Color(color),
        roughness: water ? 0.55 : 0.62, metalness: 0,
        clearcoat: water ? 0.15 : 0.55, clearcoatRoughness: water ? 0.55 : 0.38,
        sheen: water ? 0 : 0.35, sheenRoughness: 0.6, sheenColor: new Color('#fff3e0'),
        emissive: new Color(water ? '#1f4fa8' : '#000000'), emissiveIntensity: water ? 0.45 : 0,
        transparent: fadeable || alpha < 1, opacity: alpha,
      })
      clay.current.set(key, m)
      if (clay.current.size > 600) { const k = clay.current.keys().next().value as string; clay.current.get(k)?.dispose(); clay.current.delete(k) }
    }
    if (fadeable) { leafMat.current = m; m.opacity = leafOpacity() }
    return m
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const g = globeRef.current
    if (!g || !ready) return
    if (active) { g.resumeAnimation(); entering.current = false } else g.pauseAnimation()
  }, [active, ready])

  // the idle spin never runs while something is selected
  useEffect(() => {
    const g = globeRef.current
    if (g && ready && selectedId) (g.controls() as unknown as { autoRotate: boolean }).autoRotate = false
  }, [selectedId, ready])

  // selection (from a click, the trail, or returning from the village) flies the camera there
  useEffect(() => {
    if (!ready) return
    if (selected) focusRegion(selected)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId, focusKey, ready])

  const canEnter = (r: GlobeRegion | null) => !!r && r.kind !== 'free' && r.kind !== 'files'
  const enter = useCallback((r: GlobeRegion) => {
    if (entering.current || !active) return
    entering.current = true
    // a closing fly-in on the region's centre, then the existing village takes over
    fly({ lat: r.center.lat, lng: r.center.lng, altitude: 0.1 }, 900)
    window.setTimeout(() => onEnterVillage(r.id), reduce ? 0 : 780)
  }, [fly, onEnterVillage, reduce, active])

  // ----- zoom ------------------------------------------------------------------------------
  // Zoom progress drives everything. Folders with sub-folders keep subdividing as the camera closes in. A leaf
  // folder fades and a blurred preview of its village builds up inside it (GlobeVillageLayer). Past the maximum
  // zoom threshold the globe gives way to the full village.
  const onZoom = useCallback((pov: { lat: number; lng: number; altitude: number }) => {
    const prev = altRef.current
    setAltitude(pov.altitude)
    // background fetching steps aside while the camera moves, and resumes shortly after it stops
    index.lazy?.pauseBackground(true)
    window.clearTimeout(resumeTimer.current)
    resumeTimer.current = window.setTimeout(() => index.lazy?.pauseBackground(false), 400)
    // quantised, so a drag re-renders the labels every few degrees rather than every frame
    const q = (v: number) => Math.round(v / 4) * 4
    setView(v => (v.lat === q(pov.lat) && v.lng === q(pov.lng) ? v : { lat: q(pov.lat), lng: q(pov.lng) }))
    if (!active || performance.now() < flyingUntil.current) return
    if (!(pov.altitude < ENTER_ALTITUDE && pov.altitude < prev)) return
    // a leaf whose preview is showing wins over the selection: what grows on screen is what opens
    const leafId = previewIdRef.current
    const previewLeaf = leafId ? layout.byId.get(leafId) ?? null : null
    const target = pickEnterTarget({ previewLeaf, selected, visible, pov, canEnter })
    if (target) enter(target)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, active, enter, visible, index])
  // the zoom progress goes straight into the leaf's material; React state only changes when the leaf (or the name-hiding threshold) does
  const onProgress = useCallback((id: string | null, p: number) => {
    leafP.current = p
    if (leafMat.current) leafMat.current.opacity = 1 - 0.55 * Math.min(1, p / 0.6)
    const hide = p >= 0.1
    setLeafFade(prev => (prev.id === id && prev.hide === hide ? prev : { id, hide }))
  }, [])
  const leaves = useMemo(() => layout.regions.filter(r => r.kind === 'folder' && r.node && r.node.childFolderCount === 0), [layout])
  // the selected leaf folder's village, as an object on the globe (Globe.GL's 3D objects layer)
  // The village grows in the selected leaf. Zooming in over a leaf without selecting it first works too: the leaf under
  // the middle of the view (position known to within a few degrees) gets the preview, so it never depends on a click.
  const previewId = useMemo(() => {
    if (selectedId && leaves.some(l => l.id === selectedId)) return selectedId
    if (!active || alt >= 0.9) return null
    let best: GlobeRegion | null = null, bestD = Infinity
    for (const l of leaves) {
      const d = angleDeg(view.lat, view.lng, l.center.lat, l.center.lng)
      if (d <= Math.max(3, l.radiusDeg * 0.8) && d < bestD) { best = l; bestD = d }
    }
    return best?.id ?? null
  }, [selectedId, leaves, active, alt, view])
  previewIdRef.current = previewId
  const preview = useVillagePreview({ globeRef, leaves, selectedId: previewId, index, active: active && ready, onProgress })

  // ----- rendering accessors -------------------------------------------------------------------
  const isShelf = (o: object) => 'driveId' in o && !('kind' in o)
  const shelfDrive = (o: object) => (o as { driveId: string }).driveId
  const driveHues = useMemo(() => {
    const m = new Map<string, string>()
    layout.regions.filter(r => r.kind === 'drive').forEach((r, i) => m.set(r.id, DRIVE_HUES[i % DRIVE_HUES.length]))
    return m
  }, [layout])
  /** the region's clay colour at rest (no hover/selection), also what its engraved name is tinted from */
  const clayOf = useCallback((r: GlobeRegion): string => {
    // each drive has its own hue (as in the reference); a folder's content type tints it, so categories still read
    const driveHue = driveHues.get(r.driveId)
    if (r.kind === 'drive') return driveHue ?? CATEGORY_COLOR[r.category]
    const base = r.kind === 'free' ? FREE_COLOR : driveHue ? mix(driveHue, CATEGORY_COLOR[r.category], 0.3) : CATEGORY_COLOR[r.category]
    // neighbouring regions alternate in lightness so borders read even without outlines; loose files are paler
    const k = (r.depth + r.index) % 4
    return r.kind === 'free' ? base : r.kind === 'files' ? mix(base, '#ffffff', 0.45) : k === 0 ? base : k === 1 ? mix(base, '#ffffff', 0.22) : k === 2 ? mix(base, '#5a3d1e', 0.2) : mix(base, '#ffffff', 0.1)
  }, [driveHues])
  const capColor = useCallback((o: object) => {
    if (isShelf(o)) return chain.has(shelfDrive(o)) ? 'rgba(190,225,255,0.7)' : 'rgba(170,212,250,0.5)'
    const r = o as GlobeRegion
    const tone = clayOf(r)
    // free space reads as a shallow lagoon: translucent, so the sea shows through instead of a flat patch
    if (r.kind === 'free') return r.id === selectedId ? 'rgba(112,160,236,0.97)' : r.id === hoverId ? 'rgba(90,142,224,0.95)' : 'rgba(74,130,214,0.92)'
    // (the leaf whose village is building fades too, so the preview inside it shows through: see capMaterial)
    if (r.id === selectedId) return mix(tone, '#ffffff', 0.55)
    if (r.id === hoverId) return mix(tone, '#ffffff', 0.32)
    return tone
  }, [selectedId, hoverId, chain, clayOf])
  const capMaterial = useCallback((o: object) => {
    if (isShelf(o)) return undefined as never
    const r = o as GlobeRegion
    return clayMaterial(o, capColor(o), r.id === leafFade.id)
  }, [capColor, clayMaterial, leafFade.id])
  const capAltitude = useCallback((o: object) => {
    if (isShelf(o)) return 0.002
    const r = o as GlobeRegion
    return depthAltitude(r) + (r.id === selectedId ? 0.003 : 0)
  }, [selectedId])
  // ----- engraved names -----------------------------------------------------------------------
  const styleOf = useRef(new Map<string, LabelStyle>())
  useEffect(() => { styleOf.current.clear() }, [clayOf])
  const labelStyle = useCallback((r: GlobeRegion): LabelStyle => {
    let st = styleOf.current.get(r.id)
    if (!st) {
      const c = clayOf(r)
      const m = /^rgb\((\d+),\s*(\d+),\s*(\d+)\)$/.exec(c)
      const rgb: [number, number, number] = m ? [+m[1], +m[2], +m[3]] : [parseInt(c.slice(1, 3), 16), parseInt(c.slice(3, 5), 16), parseInt(c.slice(5, 7), 16)]
      st = engraveStyle(rgb, r.kind === 'free')
      styleOf.current.set(r.id, st)
    }
    return st
  }, [clayOf])
  const makeLabel = useCallback(() => createLabelMesh(), [])
  const updateLabel = (obj: object, d: object) => {
    const g = globeRef.current
    const r = d as GlobeRegion
    if (!g) return
    const pxPerDeg = size.h / (53.4 * alt)
    updateLabelMesh(obj as Parameters<typeof updateLabelMesh>[0], {
      text: r.label.text, lat: r.label.lat, lng: r.label.lng, angleDeg: r.label.angleDeg, sizeDeg: r.label.sizeDeg,
      // never larger than fitted, and never taller on screen than MAX_LABEL_PX: shrinking keeps the name inside its region
      drawSizeDeg: Math.min(r.label.sizeDeg * rimScale(r.label, alt, view), MAX_LABEL_PX / pxPerDeg),
      altitude: r.kind === 'drive' ? 0.03 : depthAltitude(r) + 0.005,
      style: labelStyle(r),
    }, (la, lo, al) => g.getCoords(la, lo, al))
  }
  // the leaf whose village is growing keeps a warm glowing outline (reference 01/02), so the eye stays on the folder
  const strokeColor = useCallback((o: object) => {
    if (isShelf(o)) return 'rgba(235,248,255,0.7)'
    const r = o as GlobeRegion
    if (r.id === leafFade.id) return 'rgba(255,226,130,0.98)'
    return r.kind === 'free' ? 'rgba(30,60,130,0.55)' : 'rgba(95,62,38,0.45)'
  }, [leafFade.id])
  // three-globe only builds side walls when a side colour is truthy, so shelves and small regions (whose walls are
  // a hair-thin sliver) return none: that skips thousands of triangles per mesh.
  const sideColor = useCallback((o: object) => {
    if (isShelf(o)) return null as never
    const r = o as GlobeRegion
    if (r.kind !== 'free' && r.radiusDeg < 4) return null as never
    return r.kind === 'free' ? 'rgba(40,80,160,0.35)' : 'rgba(150,105,60,0.55)'
  }, [])
  // finer cap triangulation only where a region is big enough for the sphere's curvature to show; small regions are flat enough
  const capResolution = useCallback((o: object) => (isShelf(o) ? 8 : (o as GlobeRegion).radiusDeg > 8 ? 4 : 20), [])
  const polyGeometry = useCallback((o: object) => geometry.get((o as { id: string }).id) as never, [geometry])

  const tooltip = useCallback((o: object) => {
    if (isShelf(o)) return ''
    const r = o as GlobeRegion
    const n = r.node
    const drive = nodeById.get(r.driveId)
    const cap = drive?.capacityBytes ?? drive?.usedBytes ?? 0 // without capacity, shares are of what is used
    const exact = (b: number) => `${b.toLocaleString()} bytes`
    const body = r.kind === 'files'
      ? `<div style="font-weight:700">${r.name}</div><div>${formatBytes(r.bytes)} directly inside, not in a sub-folder</div><div style="opacity:.7;font-size:11px">${exact(r.bytes)}</div>`
      : r.kind === 'free'
      ? `<div style="font-weight:700">Free space on ${drive?.name}</div><div>${formatBytes(r.bytes)} free of ${formatBytes(cap)}</div><div style="opacity:.7;font-size:11px">${exact(r.bytes)}</div>`
      : `<div style="font-weight:700">${r.name}</div><div>${formatBytes(r.bytes)}${n?.fileCount ? ` · ${n.fileCount.toLocaleString()} files` : ''}</div><div style="opacity:.7;font-size:11px">${exact(r.bytes)} · ${((r.bytes / cap) * 100).toFixed(r.bytes / cap < 0.01 ? 2 : 1)}% of ${drive?.name}</div>`
    return `<div style="font:13px 'Trebuchet MS',system-ui;padding:8px 10px;border-radius:12px;background:#fff6dc;border:2px solid #c9a766;color:#4a3417;box-shadow:0 6px 16px rgba(0,0,0,.35)">${body}</div>`
  }, [nodeById])

  // ----- UI ---------------------------------------------------------------------------------------
  const shown = selected ?? (hoverId ? layout.byId.get(hoverId) ?? null : null)
  const shownNode = shown?.node ?? null
  const shownFolder = shown && shown.kind === 'folder' ? index.getFolder(shown.id) : undefined
  const shownLoad = shown && shown.kind === 'folder' ? index.lazy?.state(shown.id) : undefined
  const drive = shown ? nodeById.get(shown.driveId) ?? null : null
  const driveFreePct = drive?.capacityBytes ? Math.round(((drive.freeBytes ?? 0) / drive.capacityBytes) * 100) : 0
  const enterTarget = selected && canEnter(selected) ? selected : null
  const parentOfSelected = selected?.parentId ? layout.byId.get(selected.parentId) ?? null : null
  const leaf = !!enterTarget && (enterTarget.node?.childFolderCount ?? 0) === 0

  return (
    <div ref={rootRef} className="absolute inset-0 select-none overflow-hidden" style={{ background: 'radial-gradient(ellipse at 50% 60%, #162552 0%, #0c1638 55%, #070d24 100%)' }}>
      <div ref={wrapRef} className="absolute inset-0" aria-hidden={!active} style={{ pointerEvents: active ? 'auto' : 'none', touchAction: 'none', overscrollBehavior: 'contain', cursor: 'grab' }}>
        <Globe
          ref={globeRef}
          width={size.w}
          height={size.h}
          backgroundColor="rgba(0,0,0,0)"
          globeImageUrl={oceanTexture}
          globeMaterial={oceanMaterial}
          showAtmosphere
          atmosphereColor="#6fb0ff"
          atmosphereAltitude={0.1}
          onGlobeReady={() => { perfAdd('time.globeReady', performance.now()); setReady(true) }}
          polygonsData={polygons}
          polygonGeoJsonGeometry={polyGeometry}
          polygonCapColor={capColor}
          polygonCapMaterial={capMaterial}
          polygonSideColor={sideColor}
          polygonStrokeColor={strokeColor}
          polygonAltitude={capAltitude}
          polygonCapCurvatureResolution={capResolution}
          polygonsTransitionDuration={0}
          polygonLabel={tooltip}
          onPolygonHover={(p: object | null) => setHoverId(p && !isShelf(p) ? (p as GlobeRegion).id : null)}
          onPolygonClick={(p: object) => onSelect(isShelf(p) ? shelfDrive(p) : (p as GlobeRegion).id)}
          customLayerData={labels}
          customThreeObject={makeLabel}
          customThreeObjectUpdate={updateLabel}
          onZoom={onZoom}
          {...preview}
        />
      </div>


      {active && (
        <>
          <IndexBoard drives={index.drives} sample={index.meta.source === 'mock'} compact={rootW < 740} lowered={boardLowered} onBottom={onBoardBottom} />

          <ZoomToolbar
            className="absolute bottom-4 z-20 -translate-x-1/2"
            style={{ left: leftReserve + (rootW - leftReserve) / 2 }}
            onZoomOut={() => fly({ ...globeCenterOf(selected), altitude: Math.min(2.4, alt * 1.6) }, 700)}
            onZoomIn={() => fly({ ...globeCenterOf(selected), altitude: alt > reveal[1] ? Math.max(0.22, reveal[1] * 0.9) : Math.max(0.22, alt / 1.6) }, 700)}
            onReset={() => { onSelect(null); fly(HOME_VIEW, 1100) }}
          />

          {/* path, top left: planet icon, then each level you have entered. Click any level to go back to it. */}
          <nav ref={navRef} aria-label="Location" className="absolute left-4 top-4 z-20 flex max-w-[calc(100%-2rem)] items-center gap-2 overflow-hidden whitespace-nowrap text-lg" style={{ fontFamily: eyesPanel.fontFamily, textShadow: '0 1px 6px rgba(0,0,0,0.6)' }} onPointerDown={e => e.stopPropagation()}>
            <button onClick={() => { onSelect(null); fly(HOME_VIEW, 1000) }} aria-label="Desktopia" className="flex shrink-0 items-center gap-2 uppercase tracking-wide text-white/70 hover:text-white">
              <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden><circle cx="12" cy="12" r="9" /><ellipse cx="12" cy="12" rx="4" ry="9" /><path d="M3 12h18" /></svg>
              <span className={trail.length ? '' : 'font-semibold text-white'}>Desktopia</span>
            </button>
            {trail.map((r, i) => (
              <span key={r.id} className="flex min-w-0 items-center gap-2">
                <span aria-hidden className="text-white/60">›</span>
                {i === trail.length - 1
                  ? <span aria-current="location" className="truncate font-semibold text-white">{r.kind === 'free' ? 'Free space' : r.name}</span>
                  : <button onClick={() => onSelect(r.id)} className="truncate text-white/70 hover:text-white">{r.name}</button>}
              </span>
            ))}
          </nav>

          {/* left stack, centred on the viewport's vertical middle: legend above the details card. Only the boxes take
              pointer events, so the planet can be dragged anywhere around them. */}
          <div className="pointer-events-none absolute left-4 top-1/2 z-20 flex -translate-y-1/2 flex-col gap-3" style={{ width: stackW || 'min(240px, 44vw)' }}>
          {/* legend */}
          {SHOW_LEGEND && <div className="pointer-events-auto rounded-2xl px-3 py-2 text-xs max-sm:hidden" style={parchment} aria-label="Legend">
            {(Object.keys(CATEGORY_COLOR) as FolderCategory[]).map(k => (
              <div key={k} className="flex items-center gap-2"><span className="inline-block h-3 w-3 rounded-sm" style={{ background: CATEGORY_COLOR[k] }} />{CATEGORY_LABEL[k]}</div>
            ))}
            <div className="flex items-center gap-2"><span className="inline-block h-3 w-3 rounded-sm" style={{ background: FREE_COLOR }} />Free space</div>
          </div>}
          {/* details card */}
          <motion.div
            className="pointer-events-auto max-h-[64vh] overflow-y-auto text-sm"
            style={eyesPanel}
            initial={false}
            animate={{ opacity: 1 }}
            aria-live="polite"
          >
            {shown ? (
              <>
                <div className="px-4 pb-3 pt-4">
                  <div className="min-w-0 break-words text-xl font-semibold leading-tight text-white">{shown.kind === 'free' ? `Free space · ${drive?.name}` : shown.name}</div>
                </div>
                <div className="border-t border-white/15" />
                <div className="px-4 pt-3 text-base font-medium text-white">Details</div>
                <div className="px-4 pb-3 pt-1 leading-relaxed text-white/75">
                {shown.kind === 'drive' && drive?.capacityBytes ? (
                  <>
                    <div className="mt-1">{formatBytes(drive.usedBytes)} used of {formatBytes(drive.capacityBytes)}</div>
                    <div className="mt-1 h-2.5 w-full overflow-hidden rounded-full" style={{ background: 'rgba(255,255,255,0.14)' }}>
                      <div className="h-full" style={{ width: `${100 - driveFreePct}%`, background: 'linear-gradient(#f3c969,#e0a53a)' }} />
                    </div>
                    <div className="mt-1 text-xs opacity-80">{formatBytes(drive.freeBytes ?? 0)} free ({driveFreePct}%)</div>
                    {coverageNote(drive.coverage) && <div className="mt-1 text-xs opacity-80">{coverageNote(drive.coverage)}</div>}
                  </>
                ) : shown.kind === 'free' ? (
                  <div className="mt-1">{formatBytes(shown.bytes)} free of {formatBytes(drive?.capacityBytes ?? 0)}</div>
                ) : (
                  <>
                    <div className="mt-1">{formatBytes(shown.bytes)}{shownNode ? ` · ${shownNode.fileCount.toLocaleString()} files${IS_LIVE ? ' inside' : ''}` : ''}</div>
                    {shown.kind === 'drive' && coverageNote(drive?.coverage) && <div className="mt-1 text-xs opacity-80">{coverageNote(drive?.coverage)}</div>}
                    {shown.kind === 'drive' && !drive?.capacityBytes && <div className="mt-1 text-xs opacity-80">Capacity is not available for this drive, so only indexed space is shown (no free space).</div>}
                    <div className="mt-0.5 text-xs opacity-80">
                      {drive && (drive.capacityBytes ?? drive.usedBytes) ? `${((shown.bytes / (drive.capacityBytes ?? drive.usedBytes)) * 100).toFixed(shown.bytes / (drive.capacityBytes ?? drive.usedBytes) < 0.01 ? 2 : 1)}% of ${drive.name}${drive.capacityBytes ? '' : ' (used space)'}` : ''}
                      {shownNode?.childFolderCount ? ` · ${shownNode.childFolderCount} ${shownNode.childFolderCount === 1 ? "folder" : "folders"} inside` : IS_LIVE ? '' : ' · no sub-folders'}
                    </div>
                    {IS_LIVE && shownNode && !shownNode.childFolderCount && shownLoad?.children !== 'loading' && <div className="mt-0.5 text-xs opacity-80">{noSubfoldersNote(shownFolder ?? { name: shown.name, path: shown.id, sizeBytes: shown.bytes, fileCount: shownNode.fileCount, childFolderCount: 0 })}</div>}
                    {shownLoad?.children === 'loading' && <div className="mt-0.5 animate-pulse text-xs opacity-80" role="status">Loading its folders…</div>}
                    {shownLoad?.children === 'error' && (
                      <div className="mt-1 text-xs" role="alert">
                        Could not load its folders.
                        <button onClick={() => { void index.lazy?.ensureChildren(shown.id) }} className="ml-2 rounded-full px-2 py-0.5 font-bold" style={{ background: '#00000014' }}>Retry</button>
                      </div>
                    )}
                  </>
                )}
                <div className="mt-0.5 text-[11px] opacity-60">{shown.bytes.toLocaleString()} bytes{IS_LIVE ? '' : ' (mock)'}</div>
                </div>
              </>
            ) : (
              <div>
                <div className="px-4 pb-3 pt-4">
                  <div className="text-xl font-semibold leading-tight text-white">Desktopia</div>
                  
                </div>
                <div className="border-t border-white/15" />
                <div className="px-4 pt-3 text-base font-medium text-white">Description</div>
                <div className="px-4 pb-3 pt-1 leading-relaxed text-white/75">Each continent is a drive; its area follows capacity. Provinces are folders sized by their bytes; pale aqua lagoons are free space. Hover or click a territory for details.</div>
              </div>
            )}
            <div className="flex flex-col gap-2 px-4 pb-4 pt-1">
              {enterTarget && (
                <button onClick={() => enter(enterTarget)} className="w-full px-3 py-2.5 text-base text-white hover:bg-white/15" style={{ background: 'rgba(255,255,255,0.09)' }}>
                  {leaf ? 'Open in parent village' : 'Enter village'} →
                </button>
              )}
              {selected && (
                <button onClick={() => { if (parentOfSelected) onSelect(parentOfSelected.id); else { onSelect(null); fly(HOME_VIEW, 1000) } }} className="w-full px-3 py-2.5 text-base text-white/85 hover:bg-white/15" style={{ background: 'rgba(255,255,255,0.05)' }}>
                  ← Back to {parentOfSelected ? parentOfSelected.name : 'the planet'}
                </button>
              )}
            </div>
          </motion.div>
          </div>
          <div className="pointer-events-none absolute z-10 -translate-x-1/2 rounded-full bg-black/30 px-3 py-0.5 text-center text-[11px] leading-snug text-white/85" style={{ bottom: 72, left: leftReserve + (rootW - leftReserve) / 2, width: 'max-content', maxWidth: Math.max(180, 2 * (rootW * 0.975 - 76 - (leftReserve + (rootW - leftReserve) / 2))) }}>
            {rootW < 740 ? 'Drag to rotate · scroll to zoom · click a territory' : 'Drag to rotate · scroll to zoom · click a territory · zoom in on a folder to see its village grow out of the planet'}
          </div>
        </>
      )}
    </div>
  )

  function globeCenterOf(r: GlobeRegion | null) {
    const g = globeRef.current
    if (r) return { lat: r.center.lat, lng: r.center.lng }
    const pov = g?.pointOfView()
    return { lat: pov?.lat ?? HOME_VIEW.lat, lng: pov?.lng ?? HOME_VIEW.lng }
  }
}
