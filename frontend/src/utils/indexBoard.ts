import type { Drive } from '../data/explorerService'

/** Text for the planet's "Index" board: one row per drive. Pure, so it is easy to test. */

export interface BoardRow { id: string; name: string; ago: string; date: string }

const UNKNOWN = 'Unknown'

/** "2 days ago", "3 hours ago", "just now"; "Unknown" when there is no (valid) date */
export function relativeTime(iso: string | undefined, now: number = Date.now()): string {
  const t = iso ? Date.parse(iso) : NaN
  if (!Number.isFinite(t)) return UNKNOWN
  const s = Math.floor((now - t) / 1000)
  if (s < 60) return 'just now' // also covers a clock that is a little ahead
  const unit = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'} ago`
  const m = Math.floor(s / 60)
  if (m < 60) return unit(m, 'minute')
  const h = Math.floor(m / 60)
  if (h < 24) return unit(h, 'hour')
  const d = Math.floor(h / 24)
  if (d < 30) return unit(d, 'day')
  if (d < 365) return unit(Math.floor(d / 30), 'month')
  return unit(Math.floor(d / 365), 'year')
}

/** "2 Dec 2026, 07:39" in the user's locale (24-hour clock); "Unknown" when there is no (valid) date */
export function formatBoardDate(iso: string | undefined, locale?: string): string {
  const t = iso ? Date.parse(iso) : NaN
  if (!Number.isFinite(t)) return UNKNOWN
  return new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(t))
}

/** "OS (C:)": the drive's label with its letter, or just "C:" when it has no label */
export function driveName(d: Pick<Drive, 'label' | 'letter'>): string {
  const letter = (d.letter ?? '').replace(/[:\\/]+$/, '').toUpperCase()
  const label = d.label?.trim()
  if (label && /\([A-Za-z]:\)/.test(label)) return label
  if (label) return letter ? `${label} (${letter}:)` : label
  return letter ? `${letter}:` : 'Drive'
}

/** the rows to show (at most `max`) and how many drives are left out */
export function boardRows(drives: Drive[], max = 4, now: number = Date.now(), locale?: string): { rows: BoardRow[]; more: number } {
  const shown = drives.slice(0, max)
  return {
    rows: shown.map(d => ({ id: d.id, name: driveName(d), ago: relativeTime(d.indexedAt, now), date: formatBoardDate(d.indexedAt, locale) })),
    more: Math.max(0, drives.length - shown.length),
  }
}

/** empty tiles kept between two columns */
export const GAP_TILES = 2

export const BOARD_HEADINGS = { drive: 'DRIVE', ago: 'LAST INDEXED', date: 'DATE' } as const

/**
 * Column widths of the split-flap board, in character tiles. Each column is as wide as its longest text (headings
 * included); the first two get one extra blank tile as the gap to the next column. `total` is what the board's tile
 * size is divided by, so the longest text always fits without truncation.
 */
export function boardLayout(rows: BoardRow[], compact: boolean): { cols: number[]; total: number } {
  const len = (h: string, f: (r: BoardRow) => string) => Math.max(h.length, ...rows.map(r => f(r).length))
  // two empty tiles between columns at least (the leader dots and a blank tile fill them)
  const cols = [len(BOARD_HEADINGS.drive, r => r.name) + GAP_TILES, len(BOARD_HEADINGS.ago, r => r.ago) + (compact ? 0 : GAP_TILES)]
  if (!compact) cols.push(len(BOARD_HEADINGS.date, r => r.date))
  return { cols, total: cols.reduce((a, b) => a + b, 0) }
}
