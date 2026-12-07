import type { FolderView, FileItem } from '../data/types'
import { daysSince, formatCount, formatSize } from './format'

const FLAVOR: Record<FolderView['category'], string> = {
  document: 'mostly paperwork and documents',
  media: 'full of pictures, music and clips',
  code: 'a busy workshop of code and projects',
  archive: 'a quiet attic of old backups',
  general: 'a general-purpose folder',
}

/** Short canned "AI-style" blurb. It is built from mock metadata only, no file is read. */
export function folderSummary(folder: FolderView, files: FileItem[]): string {
  const biggest = files.slice().sort((a, b) => b.sizeBytes - a.sizeBytes)[0]
  const days = daysSince(folder.modifiedAt)
  const age =
    days === undefined ? 'with no known change date'
    : days === 0 ? 'touched today'
    : days > 150 ? `untouched for ${Math.round(days / 30)} months`
    : `last changed ${days} days ago`
  const kids = folder.childFolderCount ? ` It has ${folder.childFolderCount} sub-folders to explore.` : ''
  const big = biggest ? ` Biggest item here: ${biggest.name} (${formatSize(biggest.sizeBytes)}).` : ''
  return `${folder.name} is ${FLAVOR[folder.category]}: ${formatCount(folder.fileCount)} files, ${formatSize(folder.sizeBytes)}, ${age}.${big}${kids}`
}

/** Live mode: only what the index knows. No guessed flavour text, no dates it does not have. */
export function folderFacts(folder: FolderView): string {
  const kids = folder.childFolderCount ? `${folder.childFolderCount} sub-folder${folder.childFolderCount === 1 ? '' : 's'} of 1 MB or more` : 'no sub-folders of 1 MB or more'
  return `${folder.name}: ${formatSize(folder.sizeBytes)} in ${formatCount(folder.fileCount)} files, ${kids}.`
}
