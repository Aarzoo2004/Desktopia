/**
 * Fitting a name inside its own region.
 *
 * The text's width comes from real glyph advances (Helvetica/Arial bold, which is what the engraved label canvas draws),
 * and the fit runs against a clearance field of the region's outline: the signed distance from every point to the
 * nearest edge. A label fits when every sample over its box (plus a margin on all sides) stays inside the outline, so
 * it can not cross a border or poke into a neighbour, however elongated or curved the region is. A name that cannot fit
 * at a readable size is shortened with an ellipsis, and if even that does not fit it gets size 0 (never drawn).
 */
type Pt = [number, number]

// advance widths, 1000 units per em (Helvetica Bold)
const ADV: Record<string, number> = {
  ' ': 278, '!': 333, '"': 474, '#': 556, $: 556, '%': 889, '&': 722, "'": 238, '(': 333, ')': 333, '*': 389, '+': 584, ',': 278, '-': 333, '.': 278, '/': 278,
  ':': 333, ';': 333, '<': 584, '=': 584, '>': 584, '?': 611, '@': 975, '[': 333, '\\': 278, ']': 333, '^': 584, _: 556, '`': 333, '{': 389, '|': 280, '}': 389, '~': 584,
  A: 722, B: 722, C: 722, D: 722, E: 667, F: 611, G: 778, H: 722, I: 278, J: 556, K: 722, L: 611, M: 833, N: 722, O: 778, P: 667, Q: 778, R: 722, S: 667, T: 611, U: 722, V: 667, W: 944, X: 667, Y: 667, Z: 611,
  a: 556, b: 611, c: 556, d: 611, e: 556, f: 333, g: 611, h: 611, i: 278, j: 278, k: 556, l: 278, m: 889, n: 611, o: 611, p: 611, q: 611, r: 389, s: 556, t: 333, u: 611, v: 556, w: 778, x: 556, y: 556, z: 500,
}
/** a little more than the table says, so a font that differs slightly from Helvetica still stays inside the box */
const WIDTH_SAFETY = 1.06
/** text width in ems (multiply by the font size) */
export function textWidthEm(text: string): number {
  let w = 0
  for (const ch of text) w += ADV[ch] ?? (/[0-9]/.test(ch) ? 556 : 1000)
  return (w / 1000) * WIDTH_SAFETY
}
/** the drawn box: from the tops of capitals to the descenders, in ems */
export const BOX_H_EM = 0.78
/** distance between the baselines of two lines, in ems */
export const LINE_EM = 0.98
/** box height of a label with this many lines */
export const boxHeightEm = (lines: number) => BOX_H_EM + (lines - 1) * LINE_EM
/** width of the widest line (lines are separated by 
) */
export function textBlockWidthEm(text: string): number {
  return Math.max(...text.split('\n').map(textWidthEm))
}
/** ways to break a name into two lines: at a space, else at a lower-to-upper (camel case) boundary; the most even split first */
export function twoLineSplits(text: string): string[] {
  const cuts: number[] = []
  for (let i = 1; i < text.length; i++) {
    if (text[i] === ' ') cuts.push(i)
  }
  if (!cuts.length) for (let i = 1; i < text.length; i++) if (/[a-z0-9]/.test(text[i - 1]) && /[A-Z]/.test(text[i])) cuts.push(i)
  const out = cuts.map(i => ({ t: `${text.slice(0, i).trimEnd()}\n${text.slice(i).trimStart()}`, d: Math.abs(textWidthEm(text.slice(0, i)) - textWidthEm(text.slice(i))) }))
  return out.sort((a, b) => a.d - b.d).map(o => o.t)
}
/** clear space kept between the text box and the outline, in ems */
export const MARGIN_EM = 0.14

/** the largest prefix of `text` (plus an ellipsis) at most `maxEm` ems wide */
export function shorten(text: string, maxEm: number): string {
  if (textWidthEm(text) <= maxEm) return text
  let s = text
  while (s.length > 1 && textWidthEm(s.trimEnd() + '…') > maxEm) s = s.slice(0, -1)
  return s.length > 1 ? s.trimEnd() + '…' : ''
}

export interface Field {
  x0: number; y0: number; step: number; nx: number; ny: number
  /** signed distance to the outline, positive inside */
  d: Float32Array
  maxD: number
}

/** signed distance field over the outline's bounding box (at most ~`cells` cells on the longer side) */
export function clearanceField(ring: Pt[], holes: Pt[][] = [], cells = 44): Field {
  let ax = Infinity, ay = Infinity, bx = -Infinity, by = -Infinity
  for (const p of ring) { ax = Math.min(ax, p[0]); ay = Math.min(ay, p[1]); bx = Math.max(bx, p[0]); by = Math.max(by, p[1]) }
  // the outline and its holes (other regions sitting inside this one) as one set of edges: even-odd inside, nearest edge outside
  const step = Math.max(bx - ax, by - ay) / cells || 1e-9
  const nx = Math.ceil((bx - ax) / step) + 1, ny = Math.ceil((by - ay) / step) + 1
  // edges as flat arrays: x1, y1, x2, y2
  const edgeList: number[] = []
  for (const r of [ring, ...holes]) for (let a = 0, b = r.length - 1; a < r.length; b = a++) edgeList.push(r[b][0], r[b][1], r[a][0], r[a][1])
  const n = edgeList.length / 4
  const ex1 = new Float64Array(n), ey1 = new Float64Array(n), ex2 = new Float64Array(n), ey2 = new Float64Array(n)
  for (let i = 0; i < n; i++) { ex1[i] = edgeList[4 * i]; ey1[i] = edgeList[4 * i + 1]; ex2[i] = edgeList[4 * i + 2]; ey2[i] = edgeList[4 * i + 3] }
  const d = new Float32Array(nx * ny)
  let maxD = 0
  for (let j = 0; j < ny; j++) {
    const y = ay + j * step
    for (let i = 0; i < nx; i++) {
      const x = ax + i * step
      let best = Infinity, inside = false
      for (let a = 0; a < n; a++) {
        const x1 = ex1[a], y1 = ey1[a], x2 = ex2[a], y2 = ey2[a]
        if (y1 > y !== y2 > y && x < ((x2 - x1) * (y - y1)) / (y2 - y1) + x1) inside = !inside
        const vx = x2 - x1, vy = y2 - y1
        const t = Math.max(0, Math.min(1, ((x - x1) * vx + (y - y1) * vy) / (vx * vx + vy * vy || 1)))
        const dx = x - (x1 + vx * t), dy = y - (y1 + vy * t)
        const dd = dx * dx + dy * dy
        if (dd < best) best = dd
      }
      const v = inside ? Math.sqrt(best) : -Math.sqrt(best)
      d[j * nx + i] = v
      if (v > maxD) maxD = v
    }
  }
  return { x0: ax, y0: ay, step, nx, ny, d, maxD }
}

/** bilinear lookup; outside the field's box counts as far outside */
export function sample(f: Field, x: number, y: number): number {
  const gx = (x - f.x0) / f.step, gy = (y - f.y0) / f.step
  if (gx < 0 || gy < 0 || gx > f.nx - 1 || gy > f.ny - 1) return -1
  const i = Math.min(f.nx - 2, Math.floor(gx)), j = Math.min(f.ny - 2, Math.floor(gy))
  const tx = gx - i, ty = gy - j
  const a = f.d[j * f.nx + i], b = f.d[j * f.nx + i + 1], c = f.d[(j + 1) * f.nx + i], e = f.d[(j + 1) * f.nx + i + 1]
  return a * (1 - tx) * (1 - ty) + b * tx * (1 - ty) + c * (1 - tx) * ty + e * tx * ty
}

export interface BoxFit {
  /** font size in the plane's units (radians of arc on the unit sphere's projection); 0 when nothing fits */
  size: number
  /** direction along the text, unit vector in the plane */
  ux: number; uy: number
  /** where the text is centred */
  cx: number; cy: number
  /** angle of the text from east, radians (counter-clockwise on the map) */
  angle: number
}

/**
 * Best placement of a `widthEm` x BOX_H_EM text box in the field: tries several centres (the best-clearance
 * cells) and angles, and for each finds the largest font size at which every sample of the box keeps MARGIN_EM
 * of clearance. `axes(cx, cy, angle)` gives the plane's unit direction for "angle from east" at that centre
 * (the plane is a projection of the sphere, so east is not the same direction everywhere).
 */
export function fitBox(
  f: Field, widthEm: number, maxSize: number,
  axes: (cx: number, cy: number, angle: number) => Pt,
  heightEm: number = BOX_H_EM,
  angles: number[] = [0, 20, -20, 45, -45, 65, -65],
  /** extra condition every sample of the box must meet (e.g. staying within view of the opening camera) */
  reach?: (x: number, y: number) => boolean,
): BoxFit {
  const none: BoxFit = { size: 0, ux: 1, uy: 0, cx: f.x0, cy: f.y0, angle: 0 }
  if (f.maxD <= 0) return none
  // candidate centres: the cells with the best clearance (evenly thinned, the best one always kept)
  const cand: Array<[number, number, number]> = []
  const floor = f.maxD * 0.4
  for (let j = 0; j < f.ny; j++) for (let i = 0; i < f.nx; i++) {
    const v = f.d[j * f.nx + i]
    if (v >= floor) cand.push([f.x0 + i * f.step, f.y0 + j * f.step, v])
  }
  cand.sort((a, b) => b[2] - a[2])
  const stride = Math.max(1, Math.ceil(cand.length / 14))
  const centres = cand.filter((_, k) => k % stride === 0)
  let best = none, bestScore = 0
  // sampled points must keep this clearance: any point of the box is within 0.71 step of a sample and the distance is 1-Lipschitz
  const need = f.step * 0.75
  for (const [cx, cy, dc] of centres) {
    // a box of font size s reaches at least (BOX_H/2 + margin) * s from its centre in every direction
    const cap = Math.min(maxSize, (dc - need) / (0.5 * heightEm + MARGIN_EM))
    if (cap <= bestScore) continue
    for (const deg of angles) {
      const ang = (deg * Math.PI) / 180
      const [ux, uy] = axes(cx, cy, ang), vx = -uy, vy = ux
      const fits = (s: number) => {
        const hw = 0.5 * widthEm * s + MARGIN_EM * s, hh = 0.5 * heightEm * s + MARGIN_EM * s
        const nxs = Math.max(2, Math.ceil((2 * hw) / f.step)), nys = Math.max(2, Math.ceil((2 * hh) / f.step))
        for (let a = 0; a <= nxs; a++) for (let b = 0; b <= nys; b++) {
          const sx = -hw + (2 * hw * a) / nxs, sy = -hh + (2 * hh * b) / nys
          const px = cx + ux * sx + vx * sy, py = cy + uy * sx + vy * sy
          if (sample(f, px, py) < need || (reach && !reach(px, py))) return false
        }
        return true
      }
      let lo = 0, hi = cap
      if (hi <= 0) continue
      if (fits(hi)) lo = hi
      else for (let k = 0; k < 9; k++) { const mid = (lo + hi) / 2; if (fits(mid)) lo = mid; else hi = mid }
      const score = lo * (1 - Math.abs(deg) / 220)
      if (lo > 0 && score > bestScore) { bestScore = score; best = { size: lo, ux, uy, cx, cy, angle: ang } }
    }
  }
  return best
}
