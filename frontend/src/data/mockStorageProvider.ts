import type { FolderCategory, FolderView, TreeIndex } from './types'

/**
 * Storage-oriented view of the SAME hierarchy the village uses (same ids, same names).
 * It is derived from the loaded TreeIndex, not a second copy of the data, so the planet and the
 * village can never disagree. (File name kept from the earlier mock; it no longer holds mock data.)
 */
export interface StorageNode {
  id: string
  parentId: string | null
  name: string
  kind: 'drive' | 'folder'
  /** drives only */
  capacityBytes?: number
  usedBytes: number
  /** drives only */
  freeBytes?: number
  /** drives only: used space the index does not break down (system and hidden space) */
  notIndexedBytes?: number
  /** drives only: what the scan skipped on purpose (live data) */
  coverage?: import('./explorerService').DriveCoverage
  fileCount: number
  category: FolderCategory
  childFolderCount: number
  children: StorageNode[]
}

function toNode(index: TreeIndex, f: FolderView, parentId: string | null): StorageNode {
  const drive = f.drive
  return {
    id: f.id, parentId, name: f.name, kind: drive ? 'drive' : 'folder',
    capacityBytes: drive?.totalBytes, usedBytes: f.sizeBytes, freeBytes: drive?.totalBytes ? drive.freeBytes : undefined,
    notIndexedBytes: drive?.totalBytes && drive.usedBytes && drive.indexedBytes ? Math.max(0, drive.usedBytes - drive.indexedBytes) : undefined,
    coverage: drive?.coverage,
    fileCount: f.fileCount, category: f.category, childFolderCount: f.childFolderCount ?? 0,
    children: index.getChildren(f.id).map(c => toNode(index, c, f.id)),
  }
}

/** The whole machine: the root node ("This PC") whose children are the drives. */
export function getStorageTree(index: TreeIndex): StorageNode {
  return toNode(index, index.getRoot(), null)
}

export function formatBytes(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let v = bytes, i = 0
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++ }
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`
}
