import type { DriveCoverage } from '../data/explorerService'
import { formatCount, formatSize } from './format'

/** Plain-words note for a drive whose scan skipped files on purpose; null when nothing was skipped or the numbers are unknown. */
export function coverageNote(c: DriveCoverage | undefined): string | null {
  if (!c || (c.excludedFiles <= 0 && c.excludedBytes <= 0)) return null
  return `Includes ${formatSize(c.excludedBytes)} in ${formatCount(c.excludedFiles)} files the scanner skips on purpose (system folders such as Windows and Program Files, and caches). They count in sizes but are not listed one by one.`
}
