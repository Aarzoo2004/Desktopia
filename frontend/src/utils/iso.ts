export const TILE_W = 160
export const TILE_H = 80

/** Top-center of the tile diamond in world space. */
export function gridToScreen(row: number, col: number) {
  return { x: (col - row) * (TILE_W / 2), y: (col + row) * (TILE_H / 2) }
}

/** Painter's algorithm key: larger = nearer the viewer. */
export const depthOf = (row: number, col: number) => row + col

// Tile PNGs are 2912x1440 with the diamond's visible width spanning 1815px (x 550..2365)
// and its top edge at y=76. Scale so that visible width == TILE_W and edges meet exactly.
const TILE_SRC_W = 2912
const TILE_SRC_H = 1440
const TILE_DIAMOND_SRC_W = 1815
const TILE_DIAMOND_SRC_TOP = 76
const TILE_SCALE = TILE_W / TILE_DIAMOND_SRC_W
export const TILE_IMG = {
  w: TILE_SRC_W * TILE_SCALE,
  h: TILE_SRC_H * TILE_SCALE,
  /** distance from image top to the top vertex of the diamond */
  topOffset: TILE_DIAMOND_SRC_TOP * TILE_SCALE,
}

export function worldBounds(size: number) {
  return {
    minX: -(size - 1) * (TILE_W / 2) - TILE_W / 2,
    maxX: (size - 1) * (TILE_W / 2) + TILE_W / 2,
    minY: -120, // room for tall houses on the back row
    maxY: (2 * size - 1) * (TILE_H / 2) + TILE_H + 80,
  }
}
