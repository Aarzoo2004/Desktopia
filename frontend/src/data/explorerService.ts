// COPY of docs/frontend/explorer-service.ts (the data contract). Keep identical; a live adapter implements this interface.
/**
 * Frontend service contract for the storage-globe / village UI.
 *
 * - The UI talks ONLY to `ExplorerService`.
 * - `MockExplorerService` (you write it) reads `mock-data.json`; a later `LiveExplorerService` implements the
 *   same interface. Nothing here names endpoints, credentials or backend code.
 * - Every response says where it came from (`source`) and whether anything was simulated, so the UI can label it.
 */

// ---------------------------------------------------------------- shared envelope
export type Source = 'mock' | 'live';

export interface Meta {
  source: Source;
  /** true when the result was produced by simulated behaviour, not real data/actions */
  simulated: boolean;
  generatedAt: string; // ISO 8601
  /** true when more results exist than were returned */
  truncated?: boolean;
  nextCursor?: string;
}

export type ErrorCode =
  | 'not_found' | 'unsupported' | 'invalid_input' | 'rate_limited' | 'temporarily_unavailable' | 'unknown';

export type Result<T> =
  | { ok: true; data: T; meta: Meta }
  | { ok: false; error: { code: ErrorCode; message: string; retryAfterSeconds?: number }; meta: Meta };

// ---------------------------------------------------------------- entities (essential fields first)
export type FileCategory =
  | 'document' | 'image' | 'video' | 'audio' | 'archive' | 'installer' | 'code' | 'data' | 'other';

export interface Drive {
  id: string; kind: 'drive';
  letter: string;
  rootFolderId: string;
  // Capacity facts are NOT in the live data yet (only indexedBytes and fileCount are): all optional in the UI.
  label?: string;
  totalBytes?: number; usedBytes?: number; freeBytes?: number;
  fileCount: number;
  indexedBytes?: number;      // size of what the index covers (can be less than usedBytes; the live data has this one)
  indexedAt?: string;         // when the index was last refreshed (ISO)
  display?: { hue?: number; globe?: { lat: number; lon: number } };
  /** what the scan listed versus skipped on purpose (system folders, caches); absent when the backend cannot say */
  coverage?: DriveCoverage;
}

export interface DriveCoverage {
  filesListed: number; foldersListed: number
  excludedFiles: number; excludedBytes: number
  /** bytes of the files that ARE listed (drive total minus excluded) */
  listedBytes: number
}

export interface Folder {
  id: string; kind: 'folder';
  driveId: string; parentId: string | null; // null = the drive's root folder
  name: string; path: string; depth: number;
  sizeBytes: number;          // recursive total
  fileCount: number;          // recursive
  directFileCount?: number;   // all files directly inside, whether listed or not
  listedFileCount?: number;   // how many of them are listed individually (can be far fewer)
  listingComplete?: boolean;  // false when the folder's files are counted in the totals but not all listed
  excludedFromIndex?: boolean; // the index counts this folder's size but does not list its files (system, caches, node_modules)
  systemProtected?: boolean;  // Windows, Program Files and similar
  childFolderCount?: number;
  modifiedAt?: string;
  contentSearchable?: boolean; // true only for folders the owner chose for content search
  display?: { sizeShare?: number; order?: number; hue?: number; houseStyle?: string };
}

export type SummaryStatus = 'pending' | 'done' | 'skipped' | 'failed';

export interface FileContent {
  status: SummaryStatus;
  summary?: string; tags?: string[]; words?: number;
  reason?: string;            // why skipped / failed
}

export interface CleanupHint {
  category: 'installer' | 'archive' | 'temp_cache' | 'download' | 'app_data' | 'old_file';
  risk: 'low' | 'medium' | 'high';
  reason: string;             // a suggestion only; nothing is ever deleted by the system
}

export interface FileItem {
  id: string; kind: 'file';
  driveId: string; folderId: string;
  name: string; ext: string; path: string;
  sizeBytes: number;
  category: FileCategory;
  modifiedAt: string;
  createdAt?: string | null;  // null until the index is re-run with the newer scanner
  accessedAt?: string | null; accessedIsApproximate?: boolean; // Windows "last accessed" is only a hint
  mimeType?: string;          // derived from the extension in the frontend
  content?: FileContent;      // present only for files inside content-search folders
  cleanup?: CleanupHint;      // present only when the file appeared in an "unused" suggestion
}

export interface Crumb { id: string; name: string; kind: 'drive' | 'folder'; }

// ---------------------------------------------------------------- queries
export type SortKey = 'name' | 'size' | 'modified';
export interface Page { limit?: number; cursor?: string; sort?: SortKey; descending?: boolean; }

export interface FindFilesQuery {
  name?: string;              // forgiving word match; typos tolerated
  kind?: FileCategory;
  ext?: string;
  folderId?: string;          // limit to a folder (and below)
  dateField?: 'modified' | 'created' | 'accessed';
  from?: string; to?: string; // ISO dates
  limit?: number;
}
export interface FileMatch { file: FileItem; match: 'exact' | 'similar'; }

export interface SpaceUsageQuery {
  what: 'files' | 'folders' | 'types';
  folderId?: string; kind?: FileCategory; minMb?: number; limit?: number;
}
export type SpaceUsageRow =
  | { what: 'files'; file: FileItem }
  | { what: 'folders'; folder: Folder }
  | { what: 'types'; ext: string; category: FileCategory; fileCount: number; totalBytes: number };

export interface UnusedQuery {
  days?: number; basis?: 'modified' | 'accessed' | 'both';
  folderId?: string; kind?: FileCategory; minMb?: number; category?: CleanupHint['category']; limit?: number;
}
export interface UnusedRow { file: FileItem; daysUnused: number; hint: CleanupHint; }

export interface ContentSearchQuery { query: string; folderId?: string; kind?: FileCategory; limit?: number; }
export interface ContentHit { file: FileItem; snippet?: string; matchedIn: 'name' | 'tags' | 'summary' | 'text'; }

// ---------------------------------------------------------------- actions
export type FileActionType = 'open' | 'reveal' | 'rename' | 'move' | 'delete';

export interface FileActionRequest {
  action: FileActionType; fileId: string;
  newName?: string;           // rename
  targetFolderId?: string;    // move
}

export interface FileActionResult {
  /**
   * 'simulated'  = the mock pretended to do it
   * 'unsupported'= the system does not offer this action
   * 'failed'     = (simulated or real) failure
   */
  status: 'simulated' | 'unsupported' | 'failed';
  message: string;
  /** ALWAYS false in the mock. A live adapter must only set true for an action the system really performed. */
  realFilesChanged: boolean;
  /** what the mock would show if it had worked; never persisted */
  preview?: { fileId: string; newName?: string; newFolderId?: string; removed?: boolean };
}

// ---------------------------------------------------------------- capabilities (drives which controls appear)
export type CapabilityState = 'available' | 'simulated' | 'unsupported' | 'unconfirmed';
export interface Capabilities {
  browse: CapabilityState;
  fileDetails: CapabilityState;
  findFiles: CapabilityState;
  spaceUsage: CapabilityState;
  unusedSuggestions: CapabilityState;
  contentSearch: CapabilityState;
  summaries: CapabilityState;
  requestSummary: CapabilityState;
  open: CapabilityState; reveal: CapabilityState;
  rename: CapabilityState; move: CapabilityState; delete: CapabilityState;
  reindex: CapabilityState;
}

// ---------------------------------------------------------------- the service
export interface ExplorerService {
  getCapabilities(): Promise<Result<Capabilities>>;

  // browsing
  listDrives(): Promise<Result<Drive[]>>;
  getFolder(folderId: string): Promise<Result<Folder>>;
  listChildFolders(folderId: string, page?: Page): Promise<Result<Folder[]>>;   // village: houses of a neighbourhood
  listFiles(folderId: string, page?: Page): Promise<Result<FileItem[]>>;         // dollhouse interior (direct files only)
  getFile(fileId: string): Promise<Result<FileItem>>;                            // file details panel
  getBreadcrumb(nodeId: string): Promise<Result<Crumb[]>>;                       // drive > folder > folder

  // search and analysis (read-only)
  findFiles(q: FindFilesQuery): Promise<Result<FileMatch[]>>;
  spaceUsage(q: SpaceUsageQuery): Promise<Result<SpaceUsageRow[]>>;
  unusedFiles(q: UnusedQuery): Promise<Result<UnusedRow[]>>;                     // suggestions only
  searchContents(q: ContentSearchQuery): Promise<Result<ContentHit[]>>;
  getSummary(fileId: string): Promise<Result<FileContent>>;

  // actions: the frontend must pass the result through `ActionBanner`-style labelling (see the contract doc)
  performAction(req: FileActionRequest): Promise<Result<FileActionResult>>;
}
