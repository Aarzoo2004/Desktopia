import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { renderMarkdown } from './markdown'

const html = (s: string) => renderToStaticMarkup(<>{renderMarkdown(s)}</>)
const count = (h: string, tag: string) => (h.match(new RegExp(`<${tag}[ >]`, 'g')) ?? []).length
const NL = String.fromCharCode(10)
const lines = (...l: string[]) => l.join(NL)

describe('markdown tables', () => {
  const rows = Array.from({ length: 10 }, (_, i) => `| ${i + 1} | D:\\DCIM\\Camera\\clip_${i + 1}.mp4 | ${(2.11 - i * 0.1).toFixed(2)} GB |`)
  const answer = lines('The biggest files:', '', '| # | Path | Size |', '|---|------|-----:|', ...rows, '', 'Total: **20 GB**')

  it('renders the answer shape: header + 10 rows of # | path | size', () => {
    const h = html(answer)
    expect(count(h, 'table')).toBe(1)
    expect(count(h, 'th')).toBe(3)
    expect(count(h, 'tr')).toBe(11)
    expect(h).toContain('D:\\DCIM\\Camera\\clip_8.mp4')
    expect(h).not.toContain('| 8 |')
    expect(h).toContain('Total: <strong class="font-bold">20 GB</strong>')
  })
  it('right-aligns sizes (alignment row) and makes paths wrap and monospace', () => {
    const h = html(answer)
    expect(h).toMatch(/<td style="[^"]*text-align:right[^"]*">2\.11 GB<\/td>/)
    expect(h).toMatch(/font-family:ui-monospace[^"]*overflow-wrap:anywhere|overflow-wrap:anywhere[^"]*font-family:ui-monospace/)
    expect(h).toContain('overflow-x-auto') // scrolls sideways when wider than the panel
  })
  it('right-aligns numeric columns even without an alignment row hint', () => {
    const h = html(lines('| name | size |', '|---|---|', '| a | 1.5 GB |', '| b | 20 MB |'))
    expect(h).toMatch(/<td style="[^"]*text-align:right[^"]*">1\.5 GB<\/td>/)
    expect(h).toMatch(/<td style="[^"]*text-align:left[^"]*">a<\/td>/)
  })
  it('handles tables without leading / trailing pipes', () => {
    const h = html(lines('Name | Size', '--- | ---', 'a.txt | 1 KB', 'b.txt | 2 KB'))
    expect(count(h, 'table')).toBe(1)
    expect(count(h, 'tr')).toBe(3)
  })
  it('handles a table directly after a paragraph (no blank line)', () => {
    const h = html(lines('Here are the results:', '| a | b |', '|---|---|', '| 1 | 2 |'))
    expect(count(h, 'table')).toBe(1)
    expect(h).toContain('Here are the results:')
  })
  it('handles 2 to 6 columns, empty cells and escaped pipes', () => {
    for (let n = 2; n <= 6; n++) {
      const head = '| ' + Array.from({ length: n }, (_, i) => `c${i}`).join(' | ') + ' |'
      const sep = '|' + Array.from({ length: n }, () => '---').join('|') + '|'
      const row = '| ' + Array.from({ length: n }, (_, i) => (i === 1 ? '' : `v${i}`)).join(' | ') + ' |'
      const h = html(lines(head, sep, row))
      expect(count(h, 'th'), `${n} cols`).toBe(n)
      expect(count(h, 'td'), `${n} cols`).toBe(n)
    }
    const h = html(lines('| a | b |', '|---|---|', '| x \\| y | z |'))
    expect(count(h, 'td')).toBe(2)
    expect(h).toContain('x | y')
  })
  it('pads short rows and trims long ones', () => {
    const h = html(lines('| a | b | c |', '|---|---|---|', '| 1 |', '| 1 | 2 | 3 | 4 |'))
    expect(count(h, 'td')).toBe(6)
  })
  it('falls back to plain text for broken tables', () => {
    for (const src of [
      lines('| a | b |', '| 1 | 2 |'), // no separator row
      lines('| a | b |', '|---|', '| 1 | 2 |'), // separator column count differs
      lines('just a | pipe in text', 'and a line'),
    ]) {
      const h = html(src)
      expect(count(h, 'table')).toBe(0)
      expect(h).toContain('|')
    }
  })
  it('never lets table cells inject HTML or unsafe links', () => {
    const h = html(lines('| a |', '|---|', '| <img src=x onerror=1> |', '| [x](javascript:alert(1)) |'))
    expect(h).not.toContain('<img')
    expect(h).not.toContain('<a')
  })
})

describe('markdown blocks', () => {
  it('renders horizontal rules', () => {
    expect(count(html(lines('a', '', '---', '', 'b')), 'hr')).toBe(1)
    expect(count(html(lines('a', '', '***', '', 'b')), 'hr')).toBe(1)
  })
  it('renders blockquotes (with inline formatting)', () => {
    const h = html(lines('> quoted **bold**', '> second line', '', 'after'))
    expect(count(h, 'blockquote')).toBe(1)
    expect(h).toContain('<strong class="font-bold">bold</strong>')
  })
  it('renders nested bullet lists', () => {
    const h = html(lines('- one', '  - child a', '  - child b', '- two'))
    expect(count(h, 'ul')).toBe(2)
    expect(count(h, 'li')).toBe(4)
  })
  it('keeps numbered lists together with continuation lines', () => {
    const h = html(lines('1. first item', '   continues here', '2. second', '   - nested', '3. third'))
    expect(count(h, 'ol')).toBe(1)
    expect(h).toContain('first item')
    expect(h).toContain('continues here')
    expect(count(h, 'li')).toBe(4)
  })
  it('keeps one list across blank lines between items', () => {
    expect(count(html(lines('1. a', '', '2. b', '', '3. c')), 'ol')).toBe(1)
  })
  it('does not treat underscores inside file names as italics', () => {
    const h = html('see my_file_name.mp4 and big_clip_2.mkv')
    expect(h).not.toContain('<em>')
  })
  it('still never emits raw html from block constructs', () => {
    const h = html(lines('> <script>x</script>', '- <b>y</b>'))
    expect(h).not.toContain('<script')
    expect(h).not.toContain('<b>')
  })
})
