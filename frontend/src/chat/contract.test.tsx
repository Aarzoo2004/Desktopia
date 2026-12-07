import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { RealChatClient } from './RealChatClient'
import { chatErrorText, MAX_MESSAGE_CHARS } from './ChatClient'
import { createChatSession } from './chatSession'
import { renderMarkdown, safeHref } from './markdown'
import { fixtureChatFetch } from './fixtureChat'

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const client = (f: typeof fetch) => new RealChatClient({ url: 'http://localhost:5678/webhook/explorer-chat', getToken: async () => 'tok', fetchImpl: f })
const err = (code: string, message = 'm', extra: object = {}) => ({ ok: false, error: { code, message, ...extra } })

describe('confirmed chat contract', () => {
  const cases: Array<[string, number, object, string, number | undefined]> = [
    ['400 bad_request', 400, err('bad_request'), 'bad_request', undefined],
    ['401 unauthorized', 401, err('unauthorized'), 'auth', undefined],
    ['403 not_allowed', 403, err('not_allowed'), 'not_allowed', undefined],
    ['403 forbidden_origin', 403, err('forbidden_origin'), 'forbidden_origin', undefined],
    ['429 rate_limited', 429, err('rate_limited', 'm', { retryAfterSeconds: 25 }), 'rate_limited', 25],
    ['503 busy', 503, err('busy', 'm', { retryAfterSeconds: 18 }), 'busy', 18],
    ['503 unavailable', 503, err('unavailable'), 'temporarily_unavailable', undefined],
  ]
  for (const [name, status, body, kind, wait] of cases) {
    it(`maps ${name}`, async () => {
      const r = await client((async () => json(status, body)) as typeof fetch).send('q')
      expect(r.ok === false && r.error).toMatchObject({ kind, ...(wait !== undefined ? { retryAfterSeconds: wait } : {}) })
    })
  }

  it('uses the exact wording for not-allowed and busy', () => {
    expect(chatErrorText({ kind: 'not_allowed', message: '' })).toBe('This account is not allowed to use the assistant.')
    expect(chatErrorText({ kind: 'forbidden_origin', message: '' })).toBe('This app address is not allowed to call the assistant.')
    expect(chatErrorText({ kind: 'busy', message: '', retryAfterSeconds: 12 })).toBe('The assistant is busy, try again in 12 seconds.')
  })

  it('says the assistant may be starting up on a network failure', async () => {
    const r = await client((async () => { throw new TypeError('x') }) as typeof fetch).send('q')
    expect(r.ok === false && chatErrorText(r.error)).toMatch(/starting up/)
  })

  it('limits the message to 2000 characters in the request', async () => {
    const f = vi.fn(async () => json(200, { ok: true, output: 'x', sessionId: 'abcdefgh' })) as unknown as typeof fetch
    await client(f).send('a'.repeat(5000))
    const body = JSON.parse(String(((f as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit])[1].body))
    expect(body.message).toHaveLength(MAX_MESSAGE_CHARS)
  })

  it('does not offer Retry for not_allowed / forbidden_origin, but does for busy', async () => {
    for (const [code, retry] of [['not_allowed', false], ['forbidden_origin', false], ['busy', true]] as const) {
      const s = createChatSession(() => client((async () => json(code === 'busy' ? 503 : 403, err(code, 'm', code === 'busy' ? { retryAfterSeconds: 9 } : {}))) as typeof fetch))
      s.send('hello')
      await new Promise(r => setTimeout(r, 10))
      const e = s.getState().messages.find(m => m.role === 'error')
      expect(!!(e && e.role === 'error' && e.retryText), code).toBe(retry)
      if (code === 'busy') expect(e && e.role === 'error' && e.retryAfterSeconds).toBe(9)
    }
  })

  it('the dev fixture covers each failure and a markdown success', async () => {
    const expected: Record<string, string> = { error: 'bad_request', auth: 'auth', notallowed: 'not_allowed', origin: 'forbidden_origin', rate: 'rate_limited', busy: 'busy', cold: 'temporarily_unavailable' }
    for (const [mode, kind] of Object.entries(expected)) {
      const r = await client(fixtureChatFetch(mode)).send('q')
      expect(r.ok === false && r.error.kind, mode).toBe(kind)
    }
    const ok = await client(fixtureChatFetch('md')).send('q')
    expect(ok.ok && ok.output).toContain('**biggest**')
  })
})

describe('markdown rendering', () => {
  const html = (s: string) => renderToStaticMarkup(<>{renderMarkdown(s)}</>)
  it('renders bold, italic, code, lists and code blocks', () => {
    const h = html('A **bold** and *it* and `c`\n\n- one\n- two\n\n1. a\n2. b\n\n```\nx < y\n```')
    expect(h).toContain('<strong class="font-bold">bold</strong>')
    expect(h).toContain('<em>it</em>')
    expect(h).toContain('<code')
    expect(h).toContain('<ul')
    expect(h).toContain('<ol')
    expect(h).toContain('x &lt; y')
  })
  it('never emits raw HTML from the answer', () => {
    const h = html('<script>alert(1)</script> <img src=x onerror=alert(1)> <b>hi</b>')
    expect(h).not.toContain('<script')
    expect(h).not.toContain('<img')
    expect(h).toContain('&lt;script&gt;')
  })
  it('opens safe links in a new tab with noopener and drops unsafe ones', () => {
    const ok = html('[docs](https://example.com/a)')
    expect(ok).toContain('href="https://example.com/a"')
    expect(ok).toContain('target="_blank"')
    expect(ok).toContain('rel="noopener noreferrer"')
    const bad = html('[x](javascript:alert(1)) [y](data:text/html,hi) [z](/relative)')
    expect(bad).not.toContain('<a')
    expect(bad).not.toContain('href')
    expect(safeHref('javascript:alert(1)')).toBeNull()
    expect(safeHref('mailto:a@b.co')).toBe('mailto:a@b.co')
  })
})
