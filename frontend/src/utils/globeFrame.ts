/**
 * Where the planet sits on screen. The legend and info card stack lives in a left column; the globe is centred in the
 * area to the right of it, so the stack never covers a continent. One place, so the view and the tests agree.
 */
const D2R = Math.PI / 180
/** below this container width the stack is compact and overlays the planet (no column is reserved) */
export const WIDE_MIN_PX = 640
const STACK_MARGIN_PX = 16
const STACK_GAP_PX = 12

/** width of the left stack (0 when the container is too narrow to reserve a column) */
export function stackWidth(containerW: number): number {
  return containerW >= WIDE_MIN_PX ? Math.round(Math.min(340, Math.max(200, containerW * 0.3))) : 0
}
/** width of the left column kept free of the planet: the stack, its left margin and a gap */
export function reservedLeft(containerW: number): number {
  const w = stackWidth(containerW)
  return w ? w + STACK_MARGIN_PX + STACK_GAP_PX : 0
}

export interface Rect { x0: number; y0: number; x1: number; y1: number }
export const overlaps = (a: Rect, b: Rect) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1

/**
 * Screen position (px, in the globe area) of a point on the planet as seen by the camera at `view`/`altitude` (same
 * 50 degree vertical field as the globe), or null when it is behind the horizon. North is up on the screen.
 */
export function projectToScreen(lat: number, lng: number, view: { lat: number; lng: number }, altitude: number, areaW: number, areaH: number): [number, number] | null {
  const unit = (la: number, lo: number): [number, number, number] => [Math.cos(la * D2R) * Math.cos(lo * D2R), Math.cos(la * D2R) * Math.sin(lo * D2R), Math.sin(la * D2R)]
  const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
  const c = unit(view.lat, view.lng)
  const east: [number, number, number] = [-Math.sin(view.lng * D2R), Math.cos(view.lng * D2R), 0]
  const north: [number, number, number] = [-Math.sin(view.lat * D2R) * Math.cos(view.lng * D2R), -Math.sin(view.lat * D2R) * Math.sin(view.lng * D2R), Math.cos(view.lat * D2R)]
  const p = unit(lat, lng)
  const d = 1 + altitude
  if (dot(p, c) < 1 / d) return null
  const depth = d - dot(p, c)
  const t = Math.tan(25 * D2R)
  const aspect = areaW / areaH
  const ndcX = dot(p, east) / (depth * t * aspect), ndcY = dot(p, north) / (depth * t)
  return [areaW / 2 + (ndcX * areaW) / 2, areaH / 2 - (ndcY * areaH) / 2]
}
