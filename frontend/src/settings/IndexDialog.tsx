import indexScriptUrl from '../../../guide/scripts/Index-Explorer.ps1?url'
import indexingGuideUrl from '../../../guide/indexing-guide.md?url'
import { GlassButton, GlassDialog } from './GlassDialog'

export const INDEX_SCRIPT_NAME = 'Index-Explorer.ps1'
export const INDEX_SCRIPT_URL = indexScriptUrl
export const INDEX_GUIDE_NAME = 'indexing-guide.md'
export const INDEX_GUIDE_URL = indexingGuideUrl

const guideButtonStyle = { background: 'rgba(255,255,255,0.09)', border: '1px solid rgba(255,255,255,0.14)' } as const

/**
 * Manual indexing script + guide download dialog.
 * Never starts a scan, contacts the local helper, or modifies files from the browser.
 */
export function IndexDialog({ onClose }: { onClose: () => void }) {
  return (
    <GlassDialog title="Index your drives manually" onClose={onClose} width={520}>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 pt-3 text-sm leading-relaxed text-white/80" style={{ scrollbarWidth: 'thin', scrollbarColor: 'rgba(255,255,255,0.3) transparent' }}>
        <p className="m-0">
          Indexing runs on your Windows PC in PowerShell — this website never starts a scan or changes your files. The script reads only file and folder metadata (names, paths, sizes, and dates) and uploads the index to your Supabase project.
        </p>

        <div className="p-3" style={{ background: 'rgba(255,255,255,0.06)', border: '1px solid rgba(255,255,255,0.12)' }}>
          <div className="text-xs font-semibold uppercase tracking-wide text-white/60">1. Download &amp; save the script</div>
          <p className="mt-1 text-xs text-white/75">
            Save <code className="text-white">{INDEX_SCRIPT_NAME}</code> inside your DiskScan repository&apos;s <code className="text-white">guide\scripts\</code> folder (replacing the file there if asked), alongside <code className="text-white">Upload-Catalog.ps1</code>.
          </p>
          <div className="mt-2.5 flex flex-wrap items-center gap-2">
            <a
              href={INDEX_SCRIPT_URL}
              download={INDEX_SCRIPT_NAME}
              data-autofocus=""
              className="inline-block px-4 py-2 text-sm font-medium text-white no-underline hover:bg-white/15 focus-visible:outline focus-visible:outline-2 focus-visible:outline-white/80"
              style={{ background: 'rgba(104,72,44,0.85)', border: '1px solid rgba(255,255,255,0.18)' }}
            >
              Download {INDEX_SCRIPT_NAME}
            </a>
            <span className="text-xs text-white/60">Target path: <code className="text-white/85">guide\scripts\{INDEX_SCRIPT_NAME}</code></span>
          </div>
        </div>

        <div className="p-3" style={{ background: 'rgba(255,255,255,0.06)', border: '1px solid rgba(255,255,255,0.12)' }}>
          <div className="text-xs font-semibold uppercase tracking-wide text-white/60">2. Setup &amp; run guide</div>
          <p className="mt-1 text-xs text-white/75">
            Download the Markdown guide for all one-time prerequisites (requirements, building the scanner, and configuring Supabase) and the PowerShell steps to scan your drives.
          </p>
          <div className="mt-2.5">
            <a
              href={INDEX_GUIDE_URL}
              download={INDEX_GUIDE_NAME}
              className="flex w-full items-center justify-between px-3 py-2 text-sm font-medium text-white no-underline hover:bg-white/15 focus-visible:outline focus-visible:outline-2 focus-visible:outline-white/80"
              style={guideButtonStyle}
            >
              <span>Download {INDEX_GUIDE_NAME}</span>
              <span aria-hidden className="text-xs text-white/60">.md</span>
            </a>
          </div>
        </div>
      </div>

      <div className="flex justify-end gap-2 px-4 pb-4 pt-3">
        <GlassButton onClick={onClose}>Close</GlassButton>
      </div>
    </GlassDialog>
  )
}
