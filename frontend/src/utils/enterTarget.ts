import type { GlobeRegion } from './globeLayout'

const D2R = Math.PI / 180
export function angleDegBetween(aLat: number, aLng: number, bLat: number, bLng: number): number {
  const c = Math.sin(aLat * D2R) * Math.sin(bLat * D2R) + Math.cos(aLat * D2R) * Math.cos(bLat * D2R) * Math.cos((aLng - bLng) * D2R)
  return Math.acos(Math.max(-1, Math.min(1, c))) / D2R
}

/**
 * Which region the full village opens for when the camera reaches maximum zoom.
 * 1. A leaf whose village preview is showing (and the camera is over it): that leaf (what the user watches grow is what opens).
 * 2. Otherwise the selected region, if it can be entered.
 * 3. Otherwise the folder region under the middle of the view (or, over a non-enterable one, the nearest enterable one of the same drive).
 * Returns null when the chosen region is too far from the view centre.
 */
export function pickEnterTarget(args: {
  previewLeaf: GlobeRegion | null
  selected: GlobeRegion | null
  visible: GlobeRegion[]
  pov: { lat: number; lng: number }
  canEnter: (r: GlobeRegion) => boolean
}): GlobeRegion | null {
  const { previewLeaf, selected, visible, pov, canEnter } = args
  const distTo = (r: GlobeRegion) => angleDegBetween(pov.lat, pov.lng, r.center.lat, r.center.lng)
  if (previewLeaf && canEnter(previewLeaf) && distTo(previewLeaf) <= Math.max(6, previewLeaf.radiusDeg)) return previewLeaf
  let target: GlobeRegion | null = selected && canEnter(selected) ? selected : null
  if (!target) {
    let under: GlobeRegion | null = null
    for (const r of visible) if (distTo(r) <= Math.max(6, r.radiusDeg) && (!under || distTo(r) < distTo(under))) under = r
    if (under && canEnter(under)) target = under
    else if (under) {
      let best = Infinity
      for (const r of visible) if (r.driveId === under.driveId && canEnter(r) && distTo(r) < best) { best = distTo(r); target = r }
    }
  }
  return target && distTo(target) <= Math.max(6, target.radiusDeg) ? target : null
}
