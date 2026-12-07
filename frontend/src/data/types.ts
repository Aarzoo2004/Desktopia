import type { Drive, FileItem, Folder, Meta } from './explorerService'

// The data contract's own types are the data types of this app.
export type { Capabilities, Crumb, Drive, FileCategory, FileContent, FileItem, Folder, Meta, SummaryStatus } from './explorerService'

/**
 * UI-layer colour/style category of a folder. The data has categories per FILE only; a folder's
 * category is derived in the UI layer (see utils/folderCategory.ts).
 */
export type FolderCategory = 'document' | 'media' | 'code' | 'archive' | 'general'

/**
 * A folder as the village, interior and planet show it: the contract's `Folder` plus UI-derived extras.
 * Nothing here comes from the data source except through ExplorerService.
 */
export interface FolderView extends Folder {
  /** derived in the UI layer: the category holding the most (listed) bytes in this folder's subtree */
  category: FolderCategory
  /** the LISTED files directly inside; may be far fewer than `directFileCount` (see `listingComplete`) */
  files: FileItem[]
  /** set on a drive's root folder: the view then carries the drive's label and totals */
  drive?: Drive
  /**
   * live mode: bytes in this folder that no listed sub-folder accounts for (files directly inside plus folders under 1 MB,
   * which the index does not list as folders). Set only once all of the folder's sub-folders are loaded.
   */
  smallerItemsBytes?: number
}

export type LoadPhase = 'idle' | 'loading' | 'done' | 'error'
/** live mode: how much of one folder has been fetched so far (sub-folders and files are paged separately). */
export interface FolderLoadState {
  children: LoadPhase
  childrenLoaded: number
  childrenTotal: number
  files: LoadPhase
  filesLoaded: number
  filesTotal: number
  /** another page can actually be fetched (a cursor exists, or the first page is not in yet); false when the listing is as complete as the index gets */
  childrenMore: boolean
  filesMore: boolean
  error?: { code: string; message: string; retryAfterSeconds?: number }
}

/** Present only when the tree fills in lazily (live mode); the mock tree is loaded whole and has no `lazy`. */
export interface LazyControls {
  /** bumps whenever anything changes; use with `subscribe` (useSyncExternalStore) */
  version(): number
  subscribe(listener: () => void): () => void
  state(id: string): FolderLoadState
  /** first page of sub-folders (no-op when already loaded); also the retry after an error */
  ensureChildren(id: string): Promise<void>
  moreChildren(id: string): Promise<void>
  /** first page of the folder's own files */
  ensureFiles(id: string): Promise<void>
  moreFiles(id: string): Promise<void>
  /** make a folder (found by search) and its ancestors known, so it can be opened */
  ensureFolder(id: string): Promise<void>
  /** put a file found elsewhere (a search hit) into its folder's loaded files, so it can be selected there */
  pinFile(file: FileItem): void
  /** re-read what changed in the index (cheap check first); true when something changed. `force` re-reads everything loaded. */
  refresh(force?: boolean): Promise<boolean>
  /** background fetching (the planet's next level of sub-regions) yields while the user rotates or zooms */
  pauseBackground(paused: boolean): void
  /** fetch, in the background and within a budget, the sub-folders needed to draw regions down to `depth` (root = 0). Idempotent. */
  prefetchTo(depth: number): Promise<void>
}

/**
 * Read-only, in-memory index of the tree that was loaded through ExplorerService. It is NOT a data
 * source: the UI navigates it synchronously after `loadTree` has finished.
 */
export interface TreeIndex {
  /** the virtual "This PC" node; its children are the drives' root folders */
  getRoot(): FolderView
  getFolder(id: string): FolderView | undefined
  getChildren(id: string): FolderView[]
  /** Folder ids from the root down to `id` (inclusive); undefined if unknown. */
  getPath(id: string): string[] | undefined
  drives: Drive[]
  /** where the data came from (mock or live) and when it was read */
  meta: Meta
  /** latest `indexedAt` of the drives, if known */
  indexedAt?: string
  lazy?: LazyControls
}
