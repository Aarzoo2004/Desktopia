import { formatCount, formatSize } from './format'

/**
 * Plain wording for what a folder holds, in live mode. The index only has folder rows for folders of 1 MiB or more and
 * the scanner skips some folders on purpose, so a folder can count files "inside" it while none sit directly in it.
 * One place, so the interior, the planet's details card and the village note never contradict each other.
 * It states only what the numbers show and never names a cause it cannot know.
 */
export interface FolderFacts {
  name: string
  path?: string
  sizeBytes: number
  fileCount: number              // recursive
  directFileCount?: number       // directly inside, listed or not
  childFolderCount?: number      // indexed sub-folders
  systemProtected?: boolean
  excludedFromIndex?: boolean
}

// Mirrors the scanner's default exclusions (src/DiskScan.Core/Catalog.cs, CatalogExclusions.Defaults): matched by whole path
// segments, case-insensitively. Anchored ones only count directly under the drive root (C:\Windows, not C:\Users\Windows).
const ANCHORED_SKIPPED = ['windows', 'program files', 'program files (x86)', 'programdata', '$recycle.bin', 'system volume information', '$extend', 'recovery']
const ANYWHERE_SKIPPED = ['node_modules', '.git', '.venv', 'venv', '__pycache__', 'cache', 'code cache', 'gpucache', 'shadercache', 'cachestorage']
const TEMP_SEQUENCE = ['appdata', 'local', 'temp']

/**
 * true when the path is under a folder the scanner skips on purpose (its files are counted in sizes but never listed).
 * Only the default list is known here; an exclusion the owner added themselves cannot be recognised from the path.
 */
export function looksScannerSkipped(f: Pick<FolderFacts, 'path' | 'systemProtected' | 'excludedFromIndex'>): boolean {
  if (f.systemProtected || f.excludedFromIndex) return true
  if (!f.path) return false
  const parts = f.path.toLowerCase().split(/[\\/]+/).filter(Boolean)
  const below = parts.length && parts[0].endsWith(':') ? parts.slice(1) : parts
  if (below.length && ANCHORED_SKIPPED.includes(below[0])) return true
  if (below.some(p => ANYWHERE_SKIPPED.includes(p))) return true
  for (let i = 0; i + TEMP_SEQUENCE.length <= below.length; i++) if (TEMP_SEQUENCE.every((seg, k) => below[i + k] === seg)) return true
  return false
}

const plural = (n: number, one: string, many: string) => `${formatCount(n)} ${n === 1 ? one : many}`

export interface ContentsWording {
  /** header: how many files the folder counts, in plain words */
  inside: string
  /** header: what is listed directly in it */
  direct: string
  /** body message shown when no file is on the shelves (null when not needed) */
  body: string | null
  /** true only for a folder that is truly empty: the shelf may then say so */
  trulyEmpty: boolean
  /** why "Enter Neighborhood" is unavailable (tooltip) */
  noNeighborhoodHint: string
}

/**
 * @param listed files listed on the shelves right now
 * @param filesPending the files are still loading (say nothing about emptiness yet)
 */
export function contentsWording(f: FolderFacts, listed: number, filesPending = false): ContentsWording {
  const total = f.fileCount
  const direct = f.directFileCount ?? listed
  const kids = f.childFolderCount ?? 0
  const trulyEmpty = total === 0 && f.sizeBytes === 0 && direct === 0 && kids === 0 && !filesPending
  const inside = total === 0 ? 'no files counted' : `${plural(total, 'file', 'files')} inside this folder and below`
  const directText = filesPending && listed === 0 ? 'loading files…'
    : direct === 0 ? (total === 0 ? 'none directly' : 'none sit directly in it')
    : listed >= direct ? `${plural(direct, 'file', 'files')} directly in it`
    : `${formatCount(listed)} of ${plural(direct, 'file', 'files')} directly in it listed`
  const noNeighborhoodHint = 'This folder has no sub-folders of 1 MB or more in the index, so there is no neighborhood to enter.'

  let body: string | null = null
  if (!filesPending && listed === 0) {
    if (trulyEmpty) body = 'This folder is empty.'
    else if (looksScannerSkipped(f)) {
      // the main reason a folder counts files that none can be listed for
      body = total > 0
        ? `The scanner skips this folder on purpose, so its ${plural(total, 'file', 'files')} ${total === 1 ? 'is' : 'are'} counted in the size but not listed.`
        : `The scanner skips this folder on purpose, so its contents are counted in the size but not listed.`
    } else if (direct > 0) {
      body = `${plural(direct, 'file', 'files')} sit directly in this folder but ${direct === 1 ? 'is' : 'are'} not listed one by one.`
    } else if (total > 0 && kids > 0) {
      body = `No files sit directly in this folder. Its ${plural(kids, 'indexed sub-folder', 'indexed sub-folders')} can be entered with Enter Neighborhood. The ${plural(total, 'file', 'files')} counted inside it may be in those, in smaller folders (under 1 MB) that are not drawn, or in folders the scanner skips.`
    } else if (total > 0) {
      body = `No files sit directly in this folder. The ${plural(total, 'file', 'files')} counted inside it may be in smaller sub-folders (under 1 MB) that are not drawn, or in folders the scanner skips.`
    } else if (kids > 0) {
      body = `No files are counted directly in this folder. Its ${plural(kids, 'indexed sub-folder', 'indexed sub-folders')} can be entered with Enter Neighborhood.`
    } else {
      body = `No files are counted in this folder, but it holds ${formatSize(f.sizeBytes)} in items the index does not list one by one.`
    }
  }
  return { inside, direct: directText, body, trulyEmpty, noNeighborhoodHint }
}

/** one short line for the planet's details card and the village note when a folder has no indexed sub-folders */
export function noSubfoldersNote(f: FolderFacts): string {
  const total = f.fileCount
  if (looksScannerSkipped(f)) return 'No sub-folders listed: the scanner skips this folder on purpose.'
  if (total > 0 && (f.directFileCount ?? 0) === 0) return `No sub-folders of 1 MB or more in the index. Its ${plural(total, 'file', 'files')} may be in smaller folders or in items the scanner skips.`
  return 'No sub-folders of 1 MB or more in the index.'
}
