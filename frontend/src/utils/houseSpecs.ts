import type { HouseVariant } from './villageGenerator'
import { TILE_H, TILE_W } from './iso'

/** A point on a (square) house sprite, as fractions of its width/height. */
export interface Anchor { x: number; y: number }

export interface HouseSpec {
  file: string
  /** rendered width of the square sprite in px */
  width: number
  /** where the sprite's visible bottom edge lies inside the image (alpha bbox bottom / source height) */
  base: number
  label: string
  /**
   * Doorstep anchor: the ground point right in front of the door (the stone slab or the foot of the
   * porch stairs), measured on the artwork. The path spur is built to meet this point.
   */
  door: Anchor
  /** wide sprites (porches, towers) also keep the two front-corner cells free of road */
  strictRing?: boolean
}

// Door anchors were read off the actual PNGs (alpha-cropped grid overlay). Every current sprite
// has its door on the front-left face, but the facing is derived from the anchor, not assumed.
export const HOUSE_SPEC: Record<HouseVariant, HouseSpec> = {
  cottage: { file: 'house-cottage.png', width: 240, base: 0.881, label: 'Cottage · small folder', door: { x: 0.32, y: 0.8 } },
  library: { file: 'house-library.png', width: 250, base: 0.887, label: 'Library · documents', door: { x: 0.35, y: 0.81 } },
  studio: { file: 'house-studio.png', width: 250, base: 0.881, label: 'Studio · photos & media', door: { x: 0.33, y: 0.82 } },
  workshop: { file: 'house-workshop.png', width: 250, base: 0.881, label: 'Workshop · code & projects', door: { x: 0.37, y: 0.81 } },
  manor: { file: 'house-manor.png', width: 330, base: 0.946, label: 'Manor · very large folder', door: { x: 0.3, y: 0.86 }, strictRing: true },
}

export type Facing = 'row+' | 'col+'

/** Doorstep offset in px from the house tile's bottom vertex (where the sprite's base sits). */
export function doorOffset(spec: HouseSpec): { dx: number; dy: number } {
  return { dx: (spec.door.x - 0.5) * spec.width, dy: (spec.door.y - spec.base) * spec.width }
}

/**
 * Which neighbouring tile the door opens onto, derived from the doorstep anchor:
 * convert the doorstep to fractional grid coordinates relative to the house tile and see which
 * axis it lies along. 'row+' = down-left on screen, 'col+' = down-right.
 */
export function facingOf(spec: HouseSpec): Facing {
  const { dx, dy } = doorOffset(spec)
  // house tile centre sits at (0, TILE_H/2) above the bottom vertex => bottom vertex is (0, TILE_H)
  const py = TILE_H + dy - TILE_H / 2
  const rowF = (py / (TILE_H / 2) - dx / (TILE_W / 2)) / 2
  const colF = (py / (TILE_H / 2) + dx / (TILE_W / 2)) / 2
  return rowF >= colF ? 'row+' : 'col+'
}

export function entranceOf(spec: HouseSpec, row: number, col: number): { row: number; col: number } {
  return facingOf(spec) === 'row+' ? { row: row + 1, col } : { row, col: col + 1 }
}

// ---------------------------------------------------------------------------------------------
// Signboard (public/assets/folder-signboard.png): a 2752x1536 canvas whose visible board occupies
// the alpha box below. The sign stands on the grass tile beside each house (row, col+1).
export const SIGN = {
  file: '/assets/folder-signboard.png',
  src: { w: 2752, h: 1536 },
  /** alpha bounding box of the artwork inside the canvas */
  box: { x: 772, y: 170, w: 1207, h: 1163 },
  /** the parchment face is this fraction of the house's visible width (target 50%, never above 60%) */
  faceToHouse: 0.5,
  /** largest scale the sign grows to when zoomed out: 0.5 * 1.2 = 60% of the house width, the cap */
  maxScale: 1.2,
  /** feet position relative to the house tile's bottom vertex */
  dx: 108,
  dy: 18,
  /** parchment face, as fractions of the cropped artwork, and the slope of its top edge */
  face: { cx: 0.53, cy: 0.47, w: 0.74, h: 0.3 },
  skewDeg: -14.5,
}
/** the house sprite's visible width is about this fraction of its square image */
export const HOUSE_VISIBLE = 0.72
/** Rendered width of the cropped signboard artwork for a house, so the sign stays in proportion to it. */
export const signWidthFor = (spec: HouseSpec) => (SIGN.faceToHouse * HOUSE_VISIBLE * spec.width) / SIGN.face.w
export const signHeightFor = (spec: HouseSpec, scale = 1) => (signWidthFor(spec) * scale * SIGN.box.h) / SIGN.box.w

/**
 * Footprint the generator reserves around each sign (relative to the house tile's bottom vertex).
 * It is deliberately fixed and larger than any rendered sign, so resizing the artwork never moves
 * houses, roads or trees; the sign is always drawn inside it, anchored at the same feet point.
 */
export function signRectFor(_spec: HouseSpec, bx: number, by: number) {
  const w = 140 * 1.6
  const h = (w * SIGN.box.h) / SIGN.box.w
  const fx = bx + SIGN.dx, fy = by + SIGN.dy
  return { x0: fx - w / 2, x1: fx + w / 2, y0: fy - h, y1: fy }
}

/** Conservative visible core of a house sprite, anchored at its tile's bottom vertex. */
export function houseRectFor(spec: HouseSpec, bx: number, by: number) {
  return { x0: bx - spec.width * 0.36, x1: bx + spec.width * 0.36, y0: by - spec.width * 0.68, y1: by }
}
