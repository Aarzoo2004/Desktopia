import type { FolderView } from '../data/types'
import { chooseVariant } from './villageGenerator'
import { fileKind, type FileKind } from './fileKind'

/** A mock "organization" intent. Nothing here touches real files. */
export type Intent =
  | { type: 'move'; label: string; kinds: FileKind[]; destination: FolderView }
  | { type: 'duplicates' }
  | { type: 'summarize'; folder: FolderView | null } // null = the current folder
  | { type: 'error'; message: string }

const TYPE_WORDS: Array<{ re: RegExp; label: string; kinds: FileKind[] }> = [
  { re: /\bpdfs?\b/, label: 'PDFs', kinds: ['pdf'] },
  { re: /\b(images?|photos?|pictures?|screenshots?|pngs?|jpe?gs?)\b/, label: 'pictures', kinds: ['image'] },
  { re: /\b(music|audio|songs?|mp3s?)\b/, label: 'audio files', kinds: ['audio'] },
  { re: /\b(videos?|movies?|clips?)\b/, label: 'videos', kinds: ['video'] },
  { re: /\b(zips?|archives?|backups?)\b/, label: 'archives', kinds: ['archive'] },
  { re: /\b(installers?|exes?)\b/, label: 'installers', kinds: ['installer'] },
  { re: /\b(spreadsheets?|excel|xlsx)\b/, label: 'spreadsheets', kinds: ['sheet'] },
  { re: /\b(slides?|presentations?|decks?)\b/, label: 'slide decks', kinds: ['slides'] },
  { re: /\b(code|source|scripts?)\b/, label: 'code files', kinds: ['code'] },
  { re: /\b(documents?|docs?|word)\b/, label: 'documents', kinds: ['pdf', 'doc', 'text', 'sheet', 'slides'] },
]

const HELP = 'Try "Move all PDFs to Library", "Clean up duplicates" or "Summarize this folder".'

function findFolder(query: string, folders: FolderView[]): FolderView | null {
  const q = query.toLowerCase().replace(/\b(the|folder|house|neighbou?rhood)\b/g, '').trim()
  if (!q) return null
  const byName = folders.find(f => f.name.toLowerCase() === q) ?? folders.find(f => f.name.toLowerCase().includes(q) || q.includes(f.name.toLowerCase()))
  if (byName) return byName
  // House-type words: "library", "studio", "workshop", "manor", "cottage"
  return folders.find(f => chooseVariant(f) === q) ?? null
}

export function parseCommand(text: string, folders: FolderView[]): Intent {
  const t = text.trim().toLowerCase()
  if (!t) return { type: 'error', message: `Type a command for me. ${HELP}` }

  if (/\bduplicat|\bdupes?\b/.test(t)) return { type: 'duplicates' }

  if (/\b(summari[sz]e|summary|describe)\b|what.?s (in|inside)/.test(t)) {
    const named = folders.find(f => t.includes(f.name.toLowerCase()))
    return { type: 'summarize', folder: named ?? null }
  }

  const m = t.match(/^(?:please\s+)?(?:move|put|send|file|organi[sz]e|sort)\s+(.+?)\s+(?:to|into|in|inside)\s+(?:the\s+)?(.+?)\s*$/)
  if (m) {
    const what = m[1], where = m[2]
    const type = TYPE_WORDS.find(w => w.re.test(what))
    if (!type) return { type: 'error', message: `I am not sure which files you mean by "${what}". ${HELP}` }
    const destination = findFolder(where, folders)
    if (!destination) return { type: 'error', message: `I can't find a house called "${where}" in this village. Houses here: ${folders.map(f => f.name).join(', ')}.` }
    return { type: 'move', label: type.label, kinds: type.kinds, destination }
  }
  return { type: 'error', message: `I didn't understand that one yet. ${HELP}` }
}

export function matchesKinds(name: string, kinds: FileKind[]): boolean {
  return kinds.includes(fileKind(name))
}

/** Normalised key used to spot duplicate copies: "Budget-2026 (1).xlsx" and "budget-2026.xlsx" collide. */
export function duplicateKey(name: string): string {
  return name.toLowerCase().replace(/\s*\(\d+\)/g, '').replace(/\s*-\s*copy/g, '').trim()
}
