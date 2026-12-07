import { fileKind, hashStr, type FileKind } from '../utils/fileKind'
import { IS_LIVE } from '../data/dataSource'

const BOOK: Partial<Record<FileKind, string>> = {
  pdf: '#c2504a', doc: '#4f78b8', sheet: '#4f9a5b', slides: '#e0893a', text: '#e8d9a8',
}

/** A tactile toy-like shelf object for a file. 100x100 viewBox, sitting on y=92. */
export function FileObjectArt({ name, className }: { name: string; className?: string }) {
  const kind = fileKind(name)
  const h = hashStr(name)
  const hue = h % 360
  let art: React.ReactNode
  if (kind in BOOK) {
    const c = BOOK[kind]!
    art = (
      <g>
        <rect x="26" y="20" width="48" height="72" rx="5" fill={c} stroke="#00000033" strokeWidth="2" />
        <rect x="26" y="20" width="9" height="72" rx="4" fill="#00000026" />
        <rect x="40" y="34" width="28" height="6" rx="3" fill="#ffffff90" />
        <rect x="40" y="46" width="20" height="4" rx="2" fill="#ffffff70" />
        <rect x="26" y="78" width="48" height="6" fill="#ffffff55" />
      </g>
    )
  } else if (kind === 'image') {
    art = (
      <g>
        <rect x="14" y="22" width="72" height="62" rx="4" fill="#9a6a3a" stroke="#6b4423" strokeWidth="3" />
        <rect x="22" y="30" width="56" height="46" rx="2" fill={`hsl(${hue} 70% 78%)`} />
        <circle cx="38" cy="44" r="7" fill="#fff3b0" />
        <polygon points="22,76 44,52 58,66 66,58 78,76" fill={`hsl(${(hue + 120) % 360} 45% 45%)`} />
      </g>
    )
  } else if (kind === 'audio') {
    art = (
      <g>
        <rect x="16" y="16" width="68" height="76" rx="4" fill="#3b2f4a" stroke="#00000040" strokeWidth="2" />
        <circle cx="50" cy="52" r="28" fill="#1d1a22" />
        <circle cx="50" cy="52" r="20" fill="none" stroke="#ffffff22" strokeWidth="2" />
        <circle cx="50" cy="52" r="9" fill={`hsl(${hue} 70% 60%)`} />
        <circle cx="50" cy="52" r="2" fill="#1d1a22" />
      </g>
    )
  } else if (kind === 'video') {
    art = (
      <g>
        <rect x="14" y="30" width="72" height="56" rx="6" fill="#444a5a" stroke="#00000040" strokeWidth="2" />
        <rect x="14" y="16" width="72" height="16" rx="3" fill="#2b2f3a" />
        {[22, 38, 54, 70].map(x => <polygon key={x} points={`${x},16 ${x + 10},16 ${x + 6},32 ${x - 4},32`} fill="#f4e6b8" />)}
        <polygon points="42,46 42,72 66,59" fill="#f4e6b8" />
      </g>
    )
  } else if (kind === 'archive') {
    art = (
      <g>
        <rect x="14" y="34" width="72" height="58" rx="4" fill="#b98652" stroke="#6b4423" strokeWidth="3" />
        {[48, 62, 76].map(y => <line key={y} x1="14" y1={y} x2="86" y2={y} stroke="#6b4423" strokeWidth="2" />)}
        <rect x="42" y="34" width="16" height="58" fill="#8d8f98" />
        <rect x="46" y="52" width="8" height="10" rx="2" fill="#f1d27a" />
      </g>
    )
  } else if (kind === 'code' || kind === 'installer') {
    art = (
      <g>
        <polygon points="50,24 82,40 50,56 18,40" fill={`hsl(${hue} 60% 72%)`} />
        <polygon points="18,40 50,56 50,92 18,76" fill={`hsl(${hue} 55% 55%)`} />
        <polygon points="82,40 50,56 50,92 82,76" fill={`hsl(${hue} 50% 44%)`} />
        <text x="34" y="78" fontSize="14" fontWeight="700" fill="#fff" transform="skewY(18) translate(-6 -14)">{kind === 'code' ? '</>' : '↓'}</text>
      </g>
    )
  } else {
    art = (
      <g>
        <polygon points="50,34 84,48 50,62 16,48" fill="#d9b27c" />
        <polygon points="16,48 50,62 50,92 16,78" fill="#c39a62" />
        <polygon points="84,48 50,62 50,92 84,78" fill="#a9824e" />
        <polygon points="42,58 58,58 58,66 42,66" fill="#f0e2c4" opacity="0.8" />
      </g>
    )
  }
  return (
    <svg viewBox="0 0 100 100" className={className} aria-hidden>
      <ellipse cx="50" cy="93" rx="34" ry="4" fill="#00000026" />
      {art}
    </svg>
  )
}

const paper = { background: '#fffaf0', border: '1px solid #e0d2b0' }

/** Mock content preview. Nothing is read from disk; the look is derived from the file's name. */
export function FilePreview({ name }: { name: string }) {
  const kind = fileKind(name)
  // live: the app only reads the index, so there is nothing real to preview and nothing is shown
  if (IS_LIVE) return null
  const h = hashStr(name)
  const hue = h % 360
  if (kind === 'image') {
    return (
      <div className="relative h-32 overflow-hidden rounded-lg" style={{ background: `linear-gradient(hsl(${hue} 70% 82%), hsl(${(hue + 40) % 360} 70% 90%))`, border: '3px solid #9a6a3a' }}>
        <div className="absolute left-5 top-4 h-8 w-8 rounded-full bg-[#fff3b0]" />
        <div className="absolute bottom-0 left-0 h-14 w-full" style={{ background: `hsl(${(hue + 120) % 360} 45% 48%)`, clipPath: 'polygon(0 100%, 0 55%, 30% 10%, 55% 60%, 70% 35%, 100% 80%, 100% 100%)' }} />
      </div>
    )
  }
  if (kind === 'audio') {
    return (
      <div className="flex h-32 items-center justify-center gap-1 rounded-lg" style={{ background: '#3b2f4a' }}>
        {Array.from({ length: 24 }, (_, i) => <span key={i} className="w-1.5 rounded-full" style={{ height: 14 + ((h >> (i % 16)) % 9) * 7, background: `hsl(${hue} 70% 65%)` }} />)}
      </div>
    )
  }
  if (kind === 'video') {
    return (
      <div className="flex h-32 items-center justify-center rounded-lg" style={{ background: 'linear-gradient(#2b2f3a, #444a5a)' }}>
        <div className="h-0 w-0 border-y-[18px] border-l-[30px] border-y-transparent border-l-[#f4e6b8]" />
      </div>
    )
  }
  if (kind === 'archive') {
    return (
      <div className="h-32 rounded-lg p-3 font-mono text-[11px]" style={{ background: '#f1e0b4', border: '2px dashed #b98652', color: '#5a3a1c' }}>
        <div className="font-bold">Crate contents (simulated)</div>
        <div>▸ data/…</div><div>▸ manifest.txt</div><div>▸ part-001.bin</div><div>▸ part-002.bin</div>
      </div>
    )
  }
  if (kind === 'code' || kind === 'installer') {
    return (
      <div className="h-32 overflow-hidden rounded-lg p-3 font-mono text-[11px] leading-4" style={{ background: '#2a2f36', color: '#b8e3a6' }}>
        <div style={{ color: '#7fb4ff' }}>{kind === 'code' ? 'import' : '#!'} {kind === 'code' ? '{ village }' : 'setup'}</div>
        <div>const folders = scan(root)</div><div>render(folders)</div><div style={{ color: '#888' }}>{'// preview is a mock'}</div>
      </div>
    )
  }
  return (
    <div className="h-32 space-y-2 overflow-hidden rounded-lg p-3" style={paper}>
      <div className="h-3 w-1/2 rounded bg-[#c9b98f]" />
      {[90, 100, 84, 96, 60].map((w, i) => <div key={i} className="h-2 rounded bg-[#e3d8bb]" style={{ width: `${w}%` }} />)}
    </div>
  )
}
