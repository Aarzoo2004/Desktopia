import type { FileCategory, FolderCategory } from '../data/types'

/** File category (from the data) -> the folder colour category used by the UI. */
export const FOLDER_CATEGORY_OF: Record<FileCategory, FolderCategory> = {
  document: 'document', image: 'media', video: 'media', audio: 'media',
  code: 'code', data: 'code', archive: 'archive', installer: 'archive', other: 'general',
}

/** The folder category holding the most bytes; a folder with no listed files is 'general'. */
export function dominantCategory(bytes: Partial<Record<FolderCategory, number>>): FolderCategory {
  let best: FolderCategory = 'general', top = 0
  for (const k of ['document', 'media', 'code', 'archive'] as const) {
    const v = bytes[k] ?? 0
    if (v > top) { top = v; best = k }
  }
  return best
}
