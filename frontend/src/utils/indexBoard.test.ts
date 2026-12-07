import { describe, expect, it } from 'vitest'
import { GAP_TILES, boardLayout, boardRows, driveName, formatBoardDate, relativeTime } from './indexBoard'
import type { Drive } from '../data/explorerService'

const NOW = Date.parse('2026-12-04T12:00:00Z')
const drive = (over: Partial<Drive>): Drive => ({ id: 'd', kind: 'drive', letter: 'C', rootFolderId: 'r', fileCount: 1, ...over })

describe('index board text', () => {
  it('relative time', () => {
    expect(relativeTime('2026-12-04T11:59:40Z', NOW)).toBe('just now')
    expect(relativeTime('2026-12-04T11:59:00Z', NOW)).toBe('1 minute ago')
    expect(relativeTime('2026-12-04T09:00:00Z', NOW)).toBe('3 hours ago')
    expect(relativeTime('2026-12-02T12:00:00Z', NOW)).toBe('2 days ago')
    expect(relativeTime('2026-12-03T12:00:00Z', NOW)).toBe('1 day ago')
    expect(relativeTime('2026-09-04T12:00:00Z', NOW)).toBe('3 months ago')
    expect(relativeTime('2024-12-04T12:00:00Z', NOW)).toBe('2 years ago')
    expect(relativeTime('2027-01-01T00:00:00Z', NOW)).toBe('just now') // clock ahead
  })
  it('date text uses the locale and a 24-hour clock', () => {
    const iso = '2026-12-02T07:39:00'
    expect(formatBoardDate(iso, 'en-GB')).toBe('2 Dec 2026, 07:39')
    expect(formatBoardDate(iso, 'en-GB')).toMatch(/^\d{1,2} \w{3} \d{4}, \d{2}:\d{2}$/)
  })
  it('date text stays compact so the DATE column fits the board', () => {
    expect(formatBoardDate('2026-12-02T13:15:00', 'en-GB')).toBe('2 Dec 2026, 13:15')
    expect(formatBoardDate('2026-12-22T13:15:00', 'en-GB').length).toBeLessThanOrEqual(18)
  })
  it('unknown or invalid dates read "Unknown"', () => {
    expect(relativeTime(undefined, NOW)).toBe('Unknown')
    expect(formatBoardDate(undefined)).toBe('Unknown')
    expect(relativeTime('not a date', NOW)).toBe('Unknown')
    expect(formatBoardDate('not a date')).toBe('Unknown')
  })
  it('drive names', () => {
    expect(driveName({ label: 'OS', letter: 'C' })).toBe('OS (C:)')
    expect(driveName({ label: 'New Volume', letter: 'd:' })).toBe('New Volume (D:)')
    expect(driveName({ label: 'OS (C:)', letter: 'C' })).toBe('OS (C:)')
    expect(driveName({ letter: 'E' })).toBe('E:')
  })
  it('one drive gives one row; more than four are cut with a count', () => {
    const one = boardRows([drive({ label: 'OS', indexedAt: '2026-12-02T12:00:00Z' })], 4, NOW, 'en-GB')
    expect(one.rows).toHaveLength(1)
    expect(one.more).toBe(0)
    expect(one.rows[0]).toMatchObject({ name: 'OS (C:)', ago: '2 days ago' })
    const six = boardRows(Array.from({ length: 6 }, (_, i) => drive({ id: `d${i}`, letter: 'CDEFGH'[i] })), 4, NOW)
    expect(six.rows).toHaveLength(4)
    expect(six.more).toBe(2)
    expect(six.rows[0].ago).toBe('Unknown')
    expect(six.rows[0].date).toBe('Unknown')
  })
})

describe('split-flap board layout', () => {
  const worst = [
    { id: 'a', name: 'NEW VOLUME (D:)', ago: '11 MONTHS AGO', date: '2 DEC 2026, 13:15' },
    { id: 'b', name: 'BACKUP DRIVE (E:)', ago: '2 DAYS AGO', date: '2 DEC 2026, 13:15' },
  ]
  it('sizes each column to its longest text, headings included', () => {
    const { cols, total } = boardLayout(worst, false)
    expect(cols).toEqual(['BACKUP DRIVE (E:)'.length + GAP_TILES, '11 MONTHS AGO'.length + GAP_TILES, '2 DEC 2026, 13:15'.length])
    expect(GAP_TILES).toBeGreaterThanOrEqual(2)
    expect(total).toBe(cols[0] + cols[1] + cols[2])
  })
  it('drops the DATE column when compact', () => {
    const { cols } = boardLayout(worst, true)
    expect(cols).toHaveLength(2)
  })
  it('never makes a column narrower than its heading', () => {
    const { cols } = boardLayout([{ id: 'x', name: 'C:', ago: '1 DAY AGO', date: 'UNKNOWN' }], false)
    expect(cols[0]).toBeGreaterThanOrEqual('DRIVE'.length + GAP_TILES)
    expect(cols[1]).toBeGreaterThanOrEqual('LAST INDEXED'.length + GAP_TILES)
    expect(cols[2]).toBeGreaterThanOrEqual('DATE'.length)
  })
})
