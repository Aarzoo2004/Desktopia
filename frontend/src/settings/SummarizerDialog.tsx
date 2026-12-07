import addContentFolderUrl from '../../../guide/scripts/Add-ContentFolder.ps1?url'
import indexContentUrl from '../../../guide/scripts/Index-Content.ps1?url'
import libSupabaseUrl from '../../../guide/scripts/lib-supabase.ps1?url'
import startLocalN8nUrl from '../../../guide/scripts/Start-LocalN8n.ps1?url'
import summarizerGuideUrl from '../../../guide/summarizer-guide.md?url'
import { GlassButton, GlassDialog } from './GlassDialog'

export const SUMMARIZER_GUIDE_NAME = 'summarizer-guide.md'
export const SUMMARIZER_GUIDE_URL = summarizerGuideUrl

export const SUMMARIZER_SCRIPTS = [
  { name: 'Add-ContentFolder.ps1', url: addContentFolderUrl },
  { name: 'Index-Content.ps1', url: indexContentUrl },
  { name: 'lib-supabase.ps1', url: libSupabaseUrl },
  { name: 'Start-LocalN8n.ps1', url: startLocalN8nUrl },
] as const

const linkStyle = { background: 'rgba(255,255,255,0.09)', border: '1px solid rgba(255,255,255,0.14)' } as const
const primaryLinkStyle = { background: 'rgba(104,72,44,0.85)', border: '1px solid rgba(255,255,255,0.18)' } as const

/**
 * Download-only dialog for the Summarizer: provides the Markdown guide and pre-written scripts.
 * Contains no inline instructions and never calls n8n or starts a workflow.
 */
export function SummarizerDialog({ onClose }: { onClose: () => void }) {
  return (
    <GlassDialog title="Summarizer" onClose={onClose} width={460}>
      <div className="space-y-4 px-4 pt-3 text-sm text-white/80">
        <p className="m-0 leading-relaxed">
          Download the Markdown guide and pre-written scripts to run document summarization on your PC.
        </p>

        <div className="space-y-2">
          <div className="text-xs font-semibold uppercase tracking-wide text-white/60">Guide</div>
          <a
            href={SUMMARIZER_GUIDE_URL}
            download={SUMMARIZER_GUIDE_NAME}
            data-autofocus=""
            className="flex w-full items-center justify-between px-3 py-2.5 text-sm font-medium text-white no-underline hover:bg-white/15 focus-visible:outline focus-visible:outline-2 focus-visible:outline-white/80"
            style={primaryLinkStyle}
          >
            <span>Download {SUMMARIZER_GUIDE_NAME}</span>
            <span aria-hidden className="text-xs text-white/75">.md</span>
          </a>
        </div>

        <div className="space-y-2">
          <div className="text-xs font-semibold uppercase tracking-wide text-white/60">Pre-written scripts</div>
          <div className="flex flex-col gap-2">
            {SUMMARIZER_SCRIPTS.map(s => (
              <a
                key={s.name}
                href={s.url}
                download={s.name}
                className="flex w-full items-center justify-between px-3 py-2 text-sm text-white no-underline hover:bg-white/15 focus-visible:outline focus-visible:outline-2 focus-visible:outline-white/80"
                style={linkStyle}
              >
                <span>Download {s.name}</span>
                <span aria-hidden className="text-xs text-white/60">.ps1</span>
              </a>
            ))}
          </div>
        </div>
      </div>

      <div className="flex justify-end gap-2 px-4 pb-4 pt-4">
        <GlassButton onClick={onClose}>Close</GlassButton>
      </div>
    </GlassDialog>
  )
}
