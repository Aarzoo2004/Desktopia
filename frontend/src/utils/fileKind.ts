export type FileKind =
  | 'pdf' | 'doc' | 'sheet' | 'slides' | 'text' | 'image' | 'audio' | 'video'
  | 'archive' | 'code' | 'installer' | 'folder' | 'other'

const EXT: Record<string, FileKind> = {
  pdf: 'pdf', doc: 'doc', docx: 'doc', xls: 'sheet', xlsx: 'sheet', csv: 'sheet', ppt: 'slides', pptx: 'slides',
  txt: 'text', md: 'text', todo: 'text', log: 'text', jpg: 'image', jpeg: 'image', png: 'image', heic: 'image', gif: 'image', svg: 'image',
  mp3: 'audio', flac: 'audio', wav: 'audio', m4a: 'audio', ogg: 'audio', mp4: 'video', mov: 'video', mkv: 'video',
  zip: 'archive', '7z': 'archive', gz: 'archive', tar: 'archive', vhdx: 'archive',
  ts: 'code', tsx: 'code', js: 'code', json: 'code', sql: 'code', html: 'code', css: 'code',
  exe: 'installer', msi: 'installer',
}

export function fileKind(name: string): FileKind {
  if (name.endsWith('/')) return 'folder'
  if (!name.includes('.')) return name === 'Dockerfile' ? 'code' : 'other'
  return EXT[name.split('.').pop()!.toLowerCase()] ?? 'other'
}

export const KIND_LABEL: Record<FileKind, string> = {
  pdf: 'PDF book', doc: 'Document', sheet: 'Spreadsheet', slides: 'Slide deck', text: 'Note', image: 'Picture',
  audio: 'Record', video: 'Film reel', archive: 'Crate', code: 'Code block', installer: 'Toy block', folder: 'Box of files', other: 'Parcel',
}

export function hashStr(s: string): number {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) }
  return h >>> 0
}

/** Canned text standing in for an AI summary. Nothing is read from disk. */
export function mockSummary(name: string, kind: FileKind, size: string): string {
  const by: Record<FileKind, string> = {
    pdf: 'looks like a multi-page document. Probably worth keeping if it is a record or contract.',
    doc: 'is a text document. It seems to be a draft that has been edited a few times.',
    sheet: 'is a spreadsheet of rows and totals, likely a budget or tracker.',
    slides: 'is a slide deck, probably prepared for a talk or meeting.',
    text: 'is a short plain-text note.',
    image: 'is a picture. Similar images in this folder may be duplicates or near-duplicates.',
    audio: 'is an audio recording. It could be music or a voice memo.',
    video: 'is a video clip. Videos are usually the biggest space-savers.',
    archive: 'is a compressed bundle. Its contents would need to be unpacked to check them.',
    code: 'is a source or config file belonging to a project.',
    installer: 'is an installer. If the app is already installed, this can usually go.',
    folder: 'is a folder of files.',
    other: 'is a file of a type I do not recognise.',
  }
  return `${name} (${size}) ${by[kind]}`
}
