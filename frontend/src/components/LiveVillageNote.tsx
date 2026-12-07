import type { FolderLoadState, FolderView } from '../data/types'
import { coverageNote } from '../utils/coverage'
import { formatCount, formatSize } from '../utils/format'
import { noSubfoldersNote } from '../utils/folderWording'

const INK = '#4a3a12'
const link = 'font-bold underline decoration-[#4a3a12]/50 underline-offset-2 hover:decoration-[#4a3a12] disabled:opacity-50 disabled:no-underline'

/**
 * Live mode: what the village is showing and what it is not, written on one sticky note. Folders load page by page,
 * the index only lists folders of 1 MB or more, and the rest of a folder's size is "smaller items". The note says so
 * plainly instead of hiding it; its only actions are small text links (Retry, Show more).
 */
export function LiveVillageNote({ folder, load, onMore, onRetry }: {
  folder: FolderView; load: FolderLoadState; onMore: () => void; onRetry: () => void
}) {
  const more = load.childrenLoaded > 0 && load.childrenLoaded < load.childrenTotal && load.childrenMore && load.children !== 'error'
  const gap = folder.smallerItemsBytes
  const coverage = coverageNote(folder.drive?.coverage)
  return (
    <div
      aria-live="polite" role="note" aria-label="About this village"
      className="relative w-[236px] max-w-[min(236px,46vw)] select-text"
      style={{
        minHeight: 214, backgroundImage: 'url(/assets/web/sticky-note.png)', backgroundSize: '100% 100%', backgroundRepeat: 'no-repeat',
        filter: 'drop-shadow(0 6px 8px rgba(40,30,10,0.28))', color: INK, transform: 'rotate(-1.5deg)',
      }}
    >
      <div className="flex flex-col gap-1.5 text-[12.5px] leading-snug" style={{ padding: '30% 17% 17% 17%' }}>
        {load.children === 'loading' && load.childrenLoaded === 0 && <div className="animate-pulse font-bold">Loading folders…</div>}
        {load.children === 'error' && (
          <div role="alert">
            <div className="font-bold">Could not load folders</div>
            <div>{load.error?.message}</div>
            <button onClick={onRetry} className={`mt-0.5 ${link}`}>Retry</button>
          </div>
        )}
        {load.children === 'done' && load.childrenLoaded === 0 && (folder.childFolderCount ?? 0) === 0 && (
          <div>
            {(folder.directFileCount ?? 0) > 0
              ? `No folders of 1 MB or more here. Its ${formatCount(folder.directFileCount ?? 0)} file${folder.directFileCount === 1 ? '' : 's'} are inside the house.`
              : noSubfoldersNote(folder)}
          </div>
        )}
        {more && (
          <div>
            Showing {formatCount(load.childrenLoaded)} of {formatCount(load.childrenTotal)} folders.{' '}
            <button onClick={onMore} disabled={load.children === 'loading'} className={link}>{load.children === 'loading' ? 'Loading…' : 'Show more'}</button>
          </div>
        )}
        {!!gap && gap > 0 && <div className="font-bold">+ {formatSize(gap)} in smaller items</div>}
        <div className="text-[11px] opacity-80" title="The index lists folders of 1 MB or more. A folder's size also counts files the scanner skipped (system and cache folders) and files in smaller folders.">
          Sizes include items not listed one by one.
        </div>
        {coverage && <div className="text-[11px] opacity-80">{coverage}</div>}
      </div>
    </div>
  )
}
