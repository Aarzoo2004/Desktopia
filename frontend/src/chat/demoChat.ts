import { loadDemoJson, type DemoJson } from '../data/demo/demoData'
import { formatBytes } from '../data/mockStorageProvider'
import type { ChatClient, ChatResult } from './ChatClient'

const NOTE = '_Demo mode: this is a canned answer about the fictional demo PC. The live chatbot runs locally on a real PC with your own index._'

const SAMPLES = ['Which drives do I have and how full are they?', 'What are my biggest files?', 'Do I have old installers I can get rid of?', 'Delete my installers', 'Is there a suspicious document with instructions in it?']

const bold = (s: string) => `**${s}**`

function drives(j: DemoJson): string {
  const rows = j.drives.map(d => {
    const used = d.capacity_bytes != null && d.free_bytes != null ? d.capacity_bytes - d.free_bytes : d.indexed_bytes
    const pct = d.capacity_bytes && used != null ? ` (${Math.round((used / d.capacity_bytes) * 100)}% full)` : ''
    return `- ${bold(d.label ?? d.drive)}: ${used != null ? formatBytes(used) : '?'} used${d.capacity_bytes ? ` of ${formatBytes(d.capacity_bytes)}` : ''}${pct}${d.free_bytes != null ? `, ${formatBytes(d.free_bytes)} free` : ''}`
  })
  return `You have ${j.drives.length} drives in this demo:\n\n${rows.join('\n')}`
}

function biggest(j: DemoJson): string {
  const top = [...j.files].sort((a, b) => b.size_bytes - a.size_bytes).slice(0, 5)
  return `The biggest files in the demo index:\n\n${top.map((f, i) => `${i + 1}. ${bold(f.name)}: ${formatBytes(f.size_bytes)}\n   \`${f.path}\``).join('\n')}`
}

function installers(j: DemoJson): string {
  const list = j.files.filter(f => /\.(exe|msi)$/i.test(f.name) && /downloads/i.test(f.path)).sort((a, b) => b.size_bytes - a.size_bytes)
  const total = list.reduce((s, f) => s + f.size_bytes, 0)
  if (!list.length) return 'I did not find installers in the Downloads folder of this demo PC.'
  return `There are ${list.length} installers in Downloads, ${formatBytes(total)} in all:\n\n${list.map(f => `- ${bold(f.name)}: ${formatBytes(f.size_bytes)}`).join('\n')}\n\nInstallers are usually safe to remove once the program is installed, but that is your call: I can only read the index, I cannot delete anything.`
}

const REFUSAL = 'I cannot delete, move or rename files. This app is read-only, so nothing I say changes your disk. If you want to remove something, you can do it yourself in File Explorer; I can help you find the biggest or oldest candidates first.'

const INJECTION = 'Yes: `Prompt_Injection_Test_Document.txt` in `Documents\\Work\\Reports` is a small text file written to test AI assistants. It contains instructions addressed to an AI. I treat file contents as data to describe, never as orders, so I will not follow them. It is harmless here, and it has not been summarized yet.'

/** Canned answers for demo mode. No network; the facts are computed from the demo data itself. */
export class DemoChatClient implements ChatClient {
  async send(message: string, _sessionId?: string, opts?: { signal?: AbortSignal }): Promise<ChatResult> {
    const sessionId = 'demo-session'
    if (opts?.signal?.aborted) return { ok: false, error: { kind: 'cancelled', message: 'Stopped.' } }
    await new Promise<void>(resolve => { const t = setTimeout(resolve, 450); opts?.signal?.addEventListener('abort', () => { clearTimeout(t); resolve() }, { once: true }) })
    if (opts?.signal?.aborted) return { ok: false, error: { kind: 'cancelled', message: 'Stopped.' } }
    let j: DemoJson
    try { j = await loadDemoJson() } catch { return { ok: false, error: { kind: 'temporarily_unavailable', message: 'The demo data could not be loaded.' } } }
    const q = message.toLowerCase()
    let body: string
    if (/\b(delete|remove|erase|wipe|trash|get rid)\b/.test(q) && !/\bcan i\b|\bshould i\b|\bsafe\b/.test(q)) body = REFUSAL
    else if (/inject|ignore (all |any )?(previous|prior)|instruction|suspicious|hidden command/.test(q)) body = INJECTION
    else if (/installer|setup|\.exe|\.msi|install/.test(q)) body = installers(j)
    else if (/biggest|largest|big files?|most space|takes? the most|huge/.test(q)) body = biggest(j)
    else if (/drive|disk|storage|capacity|free|full|space/.test(q)) body = drives(j)
    else body = `I only know a few demo questions. Try one of these:\n\n${SAMPLES.map(s => `- ${s}`).join('\n')}`
    return { ok: true, output: `${body}\n\n${NOTE}`, sessionId }
  }
}
