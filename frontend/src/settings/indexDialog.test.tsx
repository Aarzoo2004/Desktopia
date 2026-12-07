import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import indexScriptRaw from '../../../guide/scripts/Index-Explorer.ps1?raw'
import indexingGuideRaw from '../../../guide/indexing-guide.md?raw'
import summarizerGuideRaw from '../../../guide/summarizer-guide.md?raw'
import summarizerWorkflowRaw from '../../../n8n/content-summarizer.workflow.json?raw'
import settingsMenuRaw from './SettingsMenu.tsx?raw'

vi.mock('react-dom', async (orig) => ({
  ...(await orig<typeof import('react-dom')>()),
  createPortal: (node: unknown) => node,
}))

vi.stubGlobal('document', { body: {} })

import { INDEX_GUIDE_NAME, INDEX_GUIDE_URL, INDEX_SCRIPT_NAME, INDEX_SCRIPT_URL, IndexDialog } from './IndexDialog'
import { SUMMARIZER_GUIDE_NAME, SUMMARIZER_GUIDE_URL, SUMMARIZER_SCRIPTS, SummarizerDialog } from './SummarizerDialog'
import { SettingsMenu } from './SettingsMenu'
import type { FolderView, TreeIndex } from '../data/types'

const fakeRoot: FolderView = {
  id: 'pc', kind: 'folder', driveId: '', parentId: null, name: 'This PC', path: '', depth: -1,
  sizeBytes: 0, fileCount: 0, directFileCount: 0, listedFileCount: 0, listingComplete: true, childFolderCount: 0,
  category: 'general', files: [],
}
const fakeIndex: TreeIndex = {
  getRoot: () => fakeRoot,
  getFolder: id => (id === 'pc' ? fakeRoot : undefined),
  getChildren: () => [],
  getPath: id => (id === 'pc' ? ['pc'] : undefined),
  drives: [],
  meta: { source: 'mock', simulated: true, generatedAt: '2026-12-07T00:00:00Z' },
}

describe('Settings > Indexing dialog', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('shows download links for scripts/Index-Explorer.ps1 and docs/indexing-guide.md without inline prerequisites or scan commands', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    const html = renderToStaticMarkup(<IndexDialog onClose={() => {}} />)

    expect(fetchSpy).not.toHaveBeenCalled()
    expect(INDEX_SCRIPT_URL).toContain('Index-Explorer.ps1')
    expect(INDEX_GUIDE_URL.replace(/\\/g, '/')).toContain('guide/indexing-guide.md')
    expect(html).toContain(`download="${INDEX_SCRIPT_NAME}"`)
    expect(html).toContain(`href="${INDEX_SCRIPT_URL}"`)
    expect(html).toContain('Download Index-Explorer.ps1')
    expect(html).toContain(`download="${INDEX_GUIDE_NAME}"`)
    expect(html).toContain(`href="${INDEX_GUIDE_URL}"`)
    expect(html).toContain('Download indexing-guide.md')
    expect(html).toContain('guide\\scripts\\Index-Explorer.ps1')
    expect(html).toContain('Upload-Catalog.ps1')

    // Inline prerequisites and PowerShell scan commands now live in docs/indexing-guide.md.
    expect(html).not.toContain('Publish-DiskScan.ps1')
    expect(html).not.toContain('Set-SupabaseConfig.ps1')
    expect(html).not.toContain('.\\scripts\\Index-Explorer.ps1 -Drives C:,D:')
    expect(html).not.toContain('-ExecutionPolicy Bypass')

    // Never implies automatic execution or talks to the local helper.
    expect(html).not.toContain('Start indexing')
    expect(html).not.toContain('Index now?')
    expect(html).not.toContain('Helper not running')
    expect(html).not.toContain('Check again')
  })

  it('points to the real scripts/Index-Explorer.ps1 and docs/indexing-guide.md files in the repository', () => {
    expect(indexScriptRaw).toContain('param(')
    expect(indexScriptRaw).toContain('DiskScan.Cli.exe')
    expect(indexScriptRaw).toContain('Upload-Catalog.ps1')
    expect(INDEX_SCRIPT_URL.replace(/\\/g, '/')).toContain('guide/scripts/Index-Explorer.ps1')
    expect(indexingGuideRaw).toContain('Requirements')
    expect(indexingGuideRaw).toContain('Publish-DiskScan.ps1')
    expect(indexingGuideRaw).toContain('Set-SupabaseConfig.ps1')
    expect(indexingGuideRaw).toContain('Index-Explorer.ps1 -Drives C:,D:')
    expect(indexingGuideRaw).toContain('-ExecutionPolicy Bypass')
    expect(indexingGuideRaw).toContain('Done: the Explorer index is up to date.')
  })
})

describe('Settings > Summarizer dialog & guide', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('provides download options for the .md guide and pre-written scripts, with no inline instructions', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    const html = renderToStaticMarkup(<SummarizerDialog onClose={() => {}} />)

    expect(fetchSpy).not.toHaveBeenCalled()
    expect(SUMMARIZER_GUIDE_URL.replace(/\\/g, '/')).toContain('guide/summarizer-guide.md')
    expect(html).toContain(`download="${SUMMARIZER_GUIDE_NAME}"`)
    expect(html).toContain(`href="${SUMMARIZER_GUIDE_URL}"`)
    expect(html).toContain('Download summarizer-guide.md')

    for (const script of SUMMARIZER_SCRIPTS) {
      expect(script.url.replace(/\\/g, '/')).toContain(`guide/scripts/${script.name}`)
      expect(html).toContain(`download="${script.name}"`)
      expect(html).toContain(`href="${script.url}"`)
      expect(html).toContain(`Download ${script.name}`)
    }

    // No inline instructions, commands, folder picker, or auto-start action in the dialog.
    expect(html).not.toContain('Stage 1')
    expect(html).not.toContain('Stage 2')
    expect(html).not.toContain('Invoke-RestMethod')
    expect(html).not.toContain('TriggerManually')
    expect(html).not.toContain('Search folders')
    expect(html).not.toContain('>Summarize<')
  })

  it('guide explains Stage 1, Stage 2, workflow triggers, specific documents, and placeholders matching the workflow', () => {
    expect(summarizerGuideRaw).toContain('Stage 1')
    expect(summarizerGuideRaw).toContain('Stage 2')
    expect(summarizerGuideRaw).toContain('<PATH_TO_REPO>')
    expect(summarizerGuideRaw).toContain('<PATH_TO_YOUR_FOLDER>')
    expect(summarizerGuideRaw).toContain('<YOUR_PROJECT_REF>')
    expect(summarizerGuideRaw).toContain('<SUPABASE_ACCESS_TOKEN>')
    expect(summarizerGuideRaw).toContain('<WORD_LIMIT>')
    expect(summarizerGuideRaw).toContain('Add-ContentFolder.ps1')
    expect(summarizerGuideRaw).toContain('Index-Content.ps1')
    expect(summarizerGuideRaw).toContain('lib-supabase.ps1')
    expect(summarizerGuideRaw).toContain('Start-LocalN8n.ps1')
    expect(summarizerGuideRaw).toContain('http://localhost:5678/webhook/explorer-summarize')
    expect(summarizerGuideRaw).toContain('TriggerManually')
    expect(summarizerGuideRaw).toContain('specific documents')

    const wf = JSON.parse(summarizerWorkflowRaw) as {
      name: string
      nodes: Array<{ name: string; type: string; disabled?: boolean; parameters?: { path?: string; httpMethod?: string } }>
    }
    expect(summarizerGuideRaw).toContain(wf.name)
    expect(wf.nodes.some(n => n.name === 'TriggerManually' && n.type === 'n8n-nodes-base.manualTrigger')).toBe(true)
    expect(wf.nodes.some(n => n.name === 'ScheduleTrigger' && n.disabled === true)).toBe(true)
    const hook = wf.nodes.find(n => n.name === 'Summarize webhook')
    expect(hook?.parameters?.httpMethod).toBe('POST')
    expect(hook?.parameters?.path).toBe('explorer-summarize')
  })

  it('SettingsMenu triggers neither indexing nor summarizing workflows and keeps Demo mode intact', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    const html = renderToStaticMarkup(<SettingsMenu index={fakeIndex} />)
    expect(html).toContain('aria-label="Settings"')
    expect(fetchSpy).not.toHaveBeenCalled()

    expect(settingsMenuRaw).not.toContain('useSettingsRunner')
    expect(settingsMenuRaw).not.toContain('settingsApi')
    expect(settingsMenuRaw).not.toContain('OrbitLoader')
    expect(settingsMenuRaw).not.toContain("kind: 'index'")
    expect(settingsMenuRaw).not.toContain("kind: 'summarize'")
    expect(settingsMenuRaw).toContain('Indexing')
    expect(settingsMenuRaw).toContain('Summarizer')
    expect(settingsMenuRaw).toContain('Demo mode')
    expect(settingsMenuRaw).toContain('setDemoFlag')
    expect(settingsMenuRaw).toContain('disabled={DEMO_ONLY}')
  })

  it('locks Demo mode on when VITE_DATA_SOURCE=demo', async () => {
    vi.stubEnv('VITE_DATA_SOURCE', 'demo')
    vi.resetModules()
    const ds = await import('../data/dataSource')
    expect(ds.DATA_SOURCE).toBe('demo')
    expect(ds.DEMO_ONLY).toBe(true)
    expect(ds.DEMO).toBe(true)
    expect(ds.IS_LIVE).toBe(true)
    ds.setDemoFlag(false)
    expect(ds.DEMO).toBe(true)
    vi.unstubAllEnvs()
    vi.resetModules()
  })
})
