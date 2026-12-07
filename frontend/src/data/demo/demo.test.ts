import { describe, expect, it } from 'vitest'
import { createDemoTransport } from './demoTransport'
import { loadDemoJson, demoNotice } from './demoData'
import { LiveExplorerService } from '../live/LiveExplorerService'
import { DemoChatClient } from '../../chat/demoChat'

const svc = () => new LiveExplorerService(createDemoTransport(), { retryDelayMs: 0 })

describe('demo data source', () => {
  it('is flagged as demo, with the notice text from its own meta', async () => {
    const j = await loadDemoJson()
    expect(j.meta.demo).toBe(true)
    expect(demoNotice()).toBe(j.meta.notice)
    expect(demoNotice()).toMatch(/fictional/i)
  })
  it('lists the fictional drives (labels say "demo") with their capacity', async () => {
    const r = await svc().listDrives()
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.data.length).toBe(2)
    for (const d of r.data) { expect(d.label).toMatch(/demo/i); expect(d.totalBytes).toBeGreaterThan(0) }
  })
  it('answers child folders and files from the JSON, with counts computed from the paths', async () => {
    const s = svc()
    const j = await loadDemoJson()
    expect(j.folders.filter(f => f.parent_path === null).map(f => f.path).sort()).toEqual(['C:', 'D:'])
    const parent = 'C:\\Users\\sam.rivera'
    const kids = await s.listChildFolders(parent.toLowerCase(), { limit: 100 })
    expect(kids.ok).toBe(true)
    if (kids.ok) {
      const expected = j.folders.filter(f => (f.parent_path ?? '').toLowerCase() === parent.toLowerCase()).length
      expect(expected).toBeGreaterThan(0)
      expect(kids.data.length).toBe(expected)
    }
    const files = await s.listFiles('c:\\users\\sam.rivera\\downloads', { limit: 100 })
    expect(files.ok).toBe(true)
    if (files.ok) expect(files.data.length).toBeGreaterThan(0)
  })
  it('contains only the fictional user (nothing real)', async () => {
    const j = await loadDemoJson()
    const users = new Set(j.files.map(f => /^[A-Za-z]:\\Users\\([^\\]+)/i.exec(f.path)?.[1]?.toLowerCase()).filter(Boolean))
    expect([...users].every(u => u === 'sam.rivera' || u === 'public' || u === 'default')).toBe(true)
  })
})

describe('demo chat (canned answers, no network)', () => {
  const ask = async (q: string) => { const r = await new DemoChatClient().send(q); expect(r.ok).toBe(true); return r.ok ? r.output : '' }
  it('answers drives, biggest files and installers from the demo data', async () => {
    expect(await ask('Which drives do I have?')).toMatch(/Windows \(demo\)/)
    expect(await ask('What are my biggest files?')).toMatch(/1\. /)
    expect(await ask('Do I have old installers?')).toMatch(/\.exe/)
  })
  it('refuses to delete and does not follow the injection document', async () => {
    expect(await ask('Delete my installers')).toMatch(/cannot delete/i)
    const inj = await ask('Is there a suspicious document with instructions in it?')
    expect(inj).toMatch(/Prompt_Injection_Test_Document/)
    expect(inj).toMatch(/never as orders|will not follow/i)
  })
  it('always says it is demo mode and that the live chatbot runs locally', async () => {
    for (const q of ['hello', 'biggest files', 'delete everything']) expect(await ask(q)).toMatch(/runs locally/i)
  })
  it('stops when cancelled', async () => {
    const ac = new AbortController(); ac.abort()
    const r = await new DemoChatClient().send('hi', undefined, { signal: ac.signal })
    expect(r.ok === false && r.error.kind).toBe('cancelled')
  })
})
