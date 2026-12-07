import * as THREE from 'three'
import { boxHeightEm, LINE_EM, MARGIN_EM, textBlockWidthEm } from '../utils/labelFit'

/**
 * Region names as engraved clay: a thin curved patch lying on the planet (a few dozen vertices per name) wearing a
 * canvas texture of the name pressed into the surface: a dark inner shadow along the upper edge of every letter, a
 * soft light lip along the lower edge, and a body slightly darker than the clay around it. Replaces the old 3D text
 * meshes (thousands of triangles each), so a screen full of names costs a few hundred triangles.
 *
 * The patch has exactly the size the layout fitted the name to (`widthDeg`/`heightDeg` plus a little shadow padding,
 * which stays inside the fitting margin), and can only be shrunk, never grown, so a name never leaves its region.
 */
const DEG = Math.PI / 180
const FONT_PX = 80
/** shadow padding around the text box in ems (less than the layout's fitting margin) */
const PAD_EM = 0.1
const FONT = `700 ${FONT_PX}px "Trebuchet MS", "Segoe UI", Arial, Helvetica, sans-serif`
const SEG_X = 16

export interface LabelStyle {
  /** the engraved body colour: the clay's colour, a little darker */
  tint: string
  /** the lip along the lower edge of the letters */
  lip: string
  /** the inner shadow under the upper edge */
  shadow: string
}

/** engraving colours for a clay surface of this colour: a darker tint of it, a pale lip and a warm dark shadow */
export function engraveStyle(clay: [number, number, number], free = false): LabelStyle {
  const mixc = (c: number[], t: number[], k: number) => `rgb(${c.map((v, i) => Math.round(v + (t[i] - v) * k)).join(',')})`
  if (free) return { tint: 'rgb(26,58,140)', lip: 'rgba(190,220,255,0.55)', shadow: 'rgba(5,20,70,0.75)' }
  return { tint: mixc(clay, [70, 42, 20], 0.5), lip: 'rgba(255,248,228,0.6)', shadow: 'rgba(48,24,8,0.72)' }
}

const cache = new Map<string, THREE.CanvasTexture>()
const CACHE_MAX = 400

function bake(text: string, style: LabelStyle): THREE.CanvasTexture {
  const key = `${text}|${style.tint}|${style.lip}|${style.shadow}`
  const hit = cache.get(key)
  if (hit) { cache.delete(key); cache.set(key, hit); return hit }
  const lines = text.split('\n')
  const em = textBlockWidthEm(text)
  const pad = PAD_EM * FONT_PX
  const w = Math.ceil(em * FONT_PX + 2 * pad), h = Math.ceil(boxHeightEm(lines.length) * FONT_PX + 2 * pad)
  const make = () => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c }
  const main = make(), mx = main.getContext('2d')!
  const draw = (ctx: CanvasRenderingContext2D, dy: number, fill: string) => {
    ctx.font = FONT
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillStyle = fill
    // if the real glyphs are wider than the metrics the layout fitted, squeeze them: the name never outgrows its box
    lines.forEach((line, k) => {
      const real = ctx.measureText(line).width, allowed = em * FONT_PX
      ctx.save()
      ctx.translate(w / 2, h / 2 + dy + (k - (lines.length - 1) / 2) * LINE_EM * FONT_PX)
      if (real > allowed) ctx.scale(allowed / real, 1)
      ctx.fillText(line, 0, 0)
      ctx.restore()
    })
  }
  const d = FONT_PX * 0.032
  draw(mx, d, style.lip) // light lip, below the letter
  // body + inner shadow, kept inside the letters
  const body = make(), bx = body.getContext('2d')!
  draw(bx, 0, style.tint)
  const shade = make(), sx = shade.getContext('2d')!
  sx.fillStyle = style.shadow
  sx.fillRect(0, 0, w, h)
  sx.globalCompositeOperation = 'destination-out'
  sx.filter = `blur(${(FONT_PX * 0.018).toFixed(1)}px)`
  draw(sx, d * 1.8, '#000')
  bx.globalCompositeOperation = 'source-atop'
  bx.drawImage(shade, 0, 0)
  mx.drawImage(body, 0, 0)
  const tex = new THREE.CanvasTexture(main)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.anisotropy = 4
  tex.generateMipmaps = true
  tex.minFilter = THREE.LinearMipmapLinearFilter
  tex.userData = { aspect: w / h, widthEm: em, padEm: PAD_EM }
  cache.set(key, tex)
  if (cache.size > CACHE_MAX) { const k = cache.keys().next().value as string; cache.get(k)?.dispose(); cache.delete(k) }
  return tex
}

export interface LabelSpec {
  text: string
  lat: number
  lng: number
  /** text direction, degrees counter-clockwise from east */
  angleDeg: number
  /** font size in degrees of arc as fitted by the layout, and the size to draw at (never larger) */
  sizeDeg: number
  drawSizeDeg: number
  /** height above the surface as a fraction of the globe radius */
  altitude: number
  style: LabelStyle
}

export function createLabelMesh(): THREE.Mesh {
  const geo = new THREE.BufferGeometry()
  const n = (SEG_X + 1) * 2
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3))
  const uv = new Float32Array(n * 2)
  for (let i = 0; i <= SEG_X; i++) { uv.set([i / SEG_X, 0], i * 4); uv.set([i / SEG_X, 1], i * 4 + 2) }
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2))
  const idx: number[] = []
  for (let i = 0; i < SEG_X; i++) { const a = i * 2, b = a + 1, c = a + 2, d = a + 3; idx.push(a, c, b, b, c, d) }
  geo.setIndex(idx)
  const mat = new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4, toneMapped: false })
  const mesh = new THREE.Mesh(geo, mat)
  mesh.renderOrder = 5
  mesh.frustumCulled = false
  return mesh
}

const v3 = (a: { x: number; y: number; z: number }) => new THREE.Vector3(a.x, a.y, a.z)

/**
 * Lay the patch on the sphere: vertices follow the surface (no flat plate sinking into the planet's curve).
 * `coords(lat, lng, alt)` is the globe's own conversion to world space.
 */
export function updateLabelMesh(mesh: THREE.Mesh, s: LabelSpec, coords: (lat: number, lng: number, alt: number) => { x: number; y: number; z: number }): void {
  const tex = bake(s.text, s.style)
  const mat = mesh.material as THREE.MeshBasicMaterial
  if (mat.map !== tex) { mat.map = tex; mat.needsUpdate = true }
  const origin = v3(coords(s.lat, s.lng, 0))
  const radius = v3(coords(s.lat, s.lng, s.altitude)).length()
  const n = origin.clone().normalize()
  // local east and north on the surface
  const e = v3(coords(s.lat, s.lng + 0.5, 0)).sub(origin)
  e.addScaledVector(n, -e.dot(n)).normalize()
  const nr = new THREE.Vector3().crossVectors(n, e).normalize() // north (or south, mirrored) by the globe's own handedness
  const north = v3(coords(Math.min(89.5, s.lat + 0.5), s.lng, 0)).sub(origin)
  if (nr.dot(north) < 0) nr.negate()
  const a = s.angleDeg * DEG, ca = Math.cos(a), sa = Math.sin(a)
  const u = e.clone().multiplyScalar(ca).addScaledVector(nr, sa) // along the text
  const v = e.clone().multiplyScalar(-sa).addScaledVector(nr, ca) // up the letters
  const em = tex.userData.widthEm as number
  const size = s.drawSizeDeg * DEG
  const halfW = ((em + 2 * PAD_EM) * size) / 2, halfH = ((boxHeightEm(s.text.split('\n').length) + 2 * PAD_EM) * size) / 2
  const pos = (mesh.geometry.getAttribute('position') as THREE.BufferAttribute)
  const d = new THREE.Vector3(), p = new THREE.Vector3()
  for (let i = 0; i <= SEG_X; i++) {
    const sx = -halfW + (2 * halfW * i) / SEG_X
    for (let j = 0; j < 2; j++) {
      const t = j === 0 ? -halfH : halfH
      d.copy(u).multiplyScalar(sx).addScaledVector(v, t)
      const ang = d.length()
      if (ang < 1e-9) p.copy(n)
      else p.copy(n).multiplyScalar(Math.cos(ang)).addScaledVector(d.multiplyScalar(1 / ang), Math.sin(ang))
      p.multiplyScalar(radius)
      pos.setXYZ(i * 2 + j, p.x, p.y, p.z)
    }
  }
  pos.needsUpdate = true
  mesh.geometry.computeBoundingSphere()
}

/** the layout keeps MARGIN_EM of clear space around the text box; the patch's shadow padding must stay within it */
export const PAD_WITHIN_MARGIN = PAD_EM <= MARGIN_EM
