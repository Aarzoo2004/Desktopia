import type { CSSProperties, ReactNode } from 'react'

/**
 * A small, safe Markdown renderer for assistant answers. Supported: paragraphs, headings, bold, italic, inline code,
 * code blocks, bullet / numbered lists (nested, with continuation lines), blockquotes, horizontal rules, GFM tables, links.
 * It builds React elements only (never HTML strings), so raw HTML in an answer is shown as plain text. Links are limited
 * to http(s) and mailto and open in a new tab with rel="noopener noreferrer".
 */

export function safeHref(url: string): string | null {
  const u = url.trim()
  return /^(https?:\/\/|mailto:)[^\s<>"']+$/i.test(u) ? u : null
}

const MONO = 'ui-monospace, Consolas, monospace'
const INLINE = /(`[^`\n]+`)|((?<![\w])\*\*[^*\n]+?\*\*|(?<![\w])__[^_\n]+?__(?!\w))|(\[[^\]\n]+\]\([^)\s]+\))|((?<![\w*])\*[^*\s][^*\n]*?\*(?![\w*])|(?<![\w])_[^_\s][^_\n]*?_(?!\w))/

function inline(text: string, key: string): ReactNode[] {
  const out: ReactNode[] = []
  let rest = text, i = 0
  while (rest) {
    const m = INLINE.exec(rest)
    if (!m) { out.push(rest); break }
    if (m.index > 0) out.push(rest.slice(0, m.index))
    const tok = m[0], k = `${key}-${i++}`
    if (m[1]) out.push(<code key={k} className="rounded px-1 py-px text-[0.92em]" style={{ background: 'rgba(255,255,255,0.12)', fontFamily: MONO, wordBreak: 'break-word' }}>{tok.slice(1, -1)}</code>)
    else if (m[2]) out.push(<strong key={k} className="font-bold">{inline(tok.slice(2, -2), k)}</strong>)
    else if (m[3]) {
      const mm = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(tok)!
      const href = safeHref(mm[2])
      out.push(href
        ? <a key={k} href={href} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2" style={{ color: '#bcd8ff' }}>{mm[1]}</a>
        : mm[1]) // an unsafe link (javascript:, data:, relative) is shown as its text only
    } else out.push(<em key={k}>{inline(tok.slice(1, -1), k)}</em>)
    rest = rest.slice(m.index + tok.length)
  }
  return out
}

// ---------- block-level patterns ----------
const FENCE = /^\s*```/
const HEADING = /^\s{0,3}#{1,6}\s+(.*)$/
const HR = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/
const QUOTE = /^\s{0,3}>\s?(.*)$/
const ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/
const SEP_CELL = /^\s*:?-+:?\s*$/

/** split a table row on unescaped pipes; a leading / trailing pipe is optional */
function splitRow(line: string): string[] {
  let s = line.trim()
  if (s.startsWith('|')) s = s.slice(1)
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1)
  const cells: string[] = []
  let cur = ''
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\' && s[i + 1] === '|') { cur += '|'; i++ }
    else if (s[i] === '|') { cells.push(cur.trim()); cur = '' }
    else cur += s[i]
  }
  cells.push(cur.trim())
  return cells
}

function isSeparator(line: string | undefined): boolean {
  if (!line || !line.includes('-')) return false
  if (!line.includes('|') && !/^\s*:?-+:?\s*$/.test(line)) return false
  const cells = splitRow(line)
  return cells.length > 0 && cells.every(c => SEP_CELL.test(c))
}

/** a table starts at line i when it has a header row with pipes and a matching separator row right after it */
function tableAt(lines: string[], i: number): boolean {
  const head = lines[i], sep = lines[i + 1]
  if (!head || !head.includes('|') || !isSeparator(sep) || !sep.includes('|')) return false
  return splitRow(head).length === splitRow(sep).length
}

const isBlockStart = (lines: string[], i: number) => {
  const l = lines[i]
  return FENCE.test(l) || HEADING.test(l) || HR.test(l) || QUOTE.test(l) || ITEM.test(l) || tableAt(lines, i)
}

const NUMERIC = /^[-+]?[\d.,]+\s*(?:[KMGTP]?i?B|bytes?|%|files?)?$/i
const PATHLIKE = (t: string) => /[\\/]/.test(t) || /^[\w .()-]+\.\w{1,5}$/.test(t)

function renderTable(lines: string[], start: number, key: string): { node: ReactNode; next: number } {
  const head = splitRow(lines[start])
  const n = head.length
  const aligns = splitRow(lines[start + 1]).map(c => { const l = c.startsWith(':'), r = c.endsWith(':'); return l && r ? 'center' : r ? 'right' : l ? 'left' : null })
  const body: string[][] = []
  let i = start + 2
  while (i < lines.length && lines[i].trim() && lines[i].includes('|') && !FENCE.test(lines[i])) {
    const cells = splitRow(lines[i])
    while (cells.length < n) cells.push('')
    body.push(cells.slice(0, n))
    i++
  }
  // a column with no explicit alignment is right-aligned when every body cell is a number or a size
  const align = (c: number): CSSProperties['textAlign'] => {
    if (aligns[c]) return aligns[c] as CSSProperties['textAlign']
    const vals = body.map(r => r[c]).filter(Boolean)
    return vals.length > 0 && vals.every(v => NUMERIC.test(v)) ? 'right' : 'left'
  }
  const cellStyle = (c: number, text: string, th: boolean): CSSProperties => ({
    textAlign: align(c), padding: '5px 8px', verticalAlign: 'top',
    ...(th ? { fontWeight: 700, color: '#f1ece4', borderBottom: '1px solid rgba(255,255,255,0.25)', whiteSpace: 'nowrap' as const } : { borderTop: '1px solid rgba(255,255,255,0.1)' }),
    ...(!th && PATHLIKE(text) ? { fontFamily: MONO, fontSize: 13, wordBreak: 'break-all' as const, overflowWrap: 'anywhere' as const } : {}),
    ...(!th && align(c) === 'right' ? { whiteSpace: 'nowrap' as const } : {}),
  })
  const node = (
    <div key={key} className="my-1 overflow-x-auto" style={{ scrollbarWidth: 'thin', scrollbarColor: 'rgba(255,255,255,0.25) transparent' }}>
      <table className="w-full border-collapse text-[14px] leading-snug">
        <thead><tr>{head.map((h, c) => <th key={c} style={cellStyle(c, h, true)}>{inline(h, `${key}h${c}`)}</th>)}</tr></thead>
        <tbody>{body.map((r, ri) => <tr key={ri}>{r.map((v, c) => <td key={c} style={cellStyle(c, v, false)}>{inline(v, `${key}r${ri}c${c}`)}</td>)}</tr>)}</tbody>
      </table>
    </div>
  )
  return { node, next: i }
}

// ---------- lists ----------
interface Item { indent: number; ordered: boolean; text: string; children: Item[] }

function collectList(lines: string[], start: number): { items: Item[]; next: number } {
  const flat: Item[] = []
  let i = start
  while (i < lines.length) {
    const l = lines[i]
    const m = ITEM.exec(l)
    if (m && !HR.test(l)) { flat.push({ indent: m[1].replace(/\t/g, '    ').length, ordered: /\d/.test(m[2]), text: m[3], children: [] }); i++; continue }
    if (!l.trim()) {
      // a blank line keeps the list going only when the next non-blank line is another item
      let j = i
      while (j < lines.length && !lines[j].trim()) j++
      if (j < lines.length && ITEM.test(lines[j]) && !HR.test(lines[j])) { i = j; continue }
      break
    }
    // continuation line (indented, or just wrapped text) joins the previous item
    if (flat.length && (/^\s+/.test(l) || !isBlockStart(lines, i))) { flat[flat.length - 1].text += `\n${l.trim()}`; i++; continue }
    break
  }
  // nest by indentation
  const root: Item[] = []
  const stack: Item[] = []
  for (const it of flat) {
    while (stack.length && stack[stack.length - 1].indent >= it.indent) stack.pop()
    if (stack.length) stack[stack.length - 1].children.push(it); else root.push(it)
    stack.push(it)
  }
  return { items: root, next: i }
}

function renderItems(items: Item[], key: string): ReactNode {
  // consecutive items of the same kind share one list element
  const groups: Item[][] = []
  for (const it of items) {
    const g = groups[groups.length - 1]
    if (g && g[0].ordered === it.ordered) g.push(it); else groups.push([it])
  }
  return groups.map((g, gi) => {
    const lis = g.map((it, j) => (
      <li key={j} className="pl-0.5">
        {it.text.split('\n').flatMap((t, k) => (k ? [<br key={`br${k}`} />, ...inline(t, `${key}${gi}${j}-${k}`)] : inline(t, `${key}${gi}${j}-${k}`)))}
        {it.children.length > 0 && <div className="mt-1">{renderItems(it.children, `${key}${gi}${j}n`)}</div>}
      </li>
    ))
    return g[0].ordered
      ? <ol key={gi} className="list-decimal pl-5 [&>li]:mb-1">{lis}</ol>
      : <ul key={gi} className="list-disc pl-5 [&>li]:mb-1">{lis}</ul>
  })
}

// ---------- blocks ----------
function renderBlocks(lines: string[], prefix: string): ReactNode[] {
  const blocks: ReactNode[] = []
  let i = 0, n = 0
  const key = () => `${prefix}b${n++}`
  while (i < lines.length) {
    const line = lines[i]
    if (!line.trim()) { i++; continue }
    if (FENCE.test(line)) {
      const code: string[] = []
      i++
      while (i < lines.length && !FENCE.test(lines[i])) code.push(lines[i++])
      i++ // closing fence (or end of text)
      blocks.push(<pre key={key()} className="my-1 overflow-x-auto rounded-xl px-3 py-2 text-[14px] leading-snug" style={{ background: 'rgba(0,0,0,0.28)', fontFamily: MONO }}><code>{code.join('\n')}</code></pre>)
      continue
    }
    const h = HEADING.exec(line)
    if (h) { blocks.push(<p key={key()} className="font-bold">{inline(h[1], `${prefix}h${n}`)}</p>); i++; continue }
    if (HR.test(line)) { blocks.push(<hr key={key()} className="my-1 border-0 border-t" style={{ borderColor: 'rgba(255,255,255,0.18)' }} />); i++; continue }
    if (QUOTE.test(line)) {
      const q: string[] = []
      while (i < lines.length && QUOTE.test(lines[i])) q.push(QUOTE.exec(lines[i++])![1])
      const k = key()
      blocks.push(<blockquote key={k} className="border-l-2 pl-3" style={{ borderColor: 'rgba(255,255,255,0.3)', color: 'rgba(233,228,220,0.85)' }}><div className="flex flex-col gap-2">{renderBlocks(q, `${k}q`)}</div></blockquote>)
      continue
    }
    if (tableAt(lines, i)) {
      const t = renderTable(lines, i, key())
      blocks.push(t.node); i = t.next
      continue
    }
    if (ITEM.test(line)) {
      const { items, next } = collectList(lines, i)
      const k = key()
      blocks.push(<div key={k} className="flex flex-col gap-1">{renderItems(items, `${k}l`)}</div>)
      i = next
      continue
    }
    // paragraph: consecutive plain lines, ending where another block begins (a table may follow with no blank line)
    const para: string[] = [lines[i++]]
    while (i < lines.length && lines[i].trim() && !isBlockStart(lines, i)) para.push(lines[i++])
    const pk = key()
    blocks.push(<p key={pk}>{para.flatMap((t, j) => (j ? [<br key={`br${j}`} />, ...inline(t, `${pk}-${j}`)] : inline(t, `${pk}-${j}`)))}</p>)
  }
  return blocks
}

export function renderMarkdown(src: string): ReactNode {
  const lines = src.replace(/\r\n?/g, '\n').split('\n')
  return <div className="flex flex-col gap-2">{renderBlocks(lines, '')}</div>
}
