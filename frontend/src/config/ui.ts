/**
 * The strip across the top of the app (index status, index date, search box, refresh and sign-out).
 * Hidden for now: set to true to bring it back. Everything behind it (auth gating, the focus and one-minute index
 * refresh, search) is kept in App.tsx and does not depend on the strip being drawn.
 */
export const SHOW_TOP_BAR = false

/**
 * The colour legend (Documents, Photos & media, ...) in the planet view's left column. Hidden for now: set to true to
 * bring it back. The info card stays on its own, centred vertically, and the planet is still centred right of the column.
 */
export const SHOW_LEGEND = false
