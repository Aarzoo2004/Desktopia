import { describe, expect, it, vi } from 'vitest'
import { RealChatClient } from './RealChatClient'
import { createChatSession } from './chatSession'
import type { ChatClient, ChatResult } from './ChatClient'

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } })
const make = (f: typeof fetch, extra: Partial<ConstructorParameters<typeof RealChatClient>[0]> = {}) =>
  new RealChatClient({ url: 'https://chat.example.test/ask', getToken: async () => 'tok', fetchImpl: f, ...extra })

describe('RealChatClient', () => {
  it('sends the bearer token and body, and returns the answer', async () => {
    const f = vi.fn(async () => json(200, { ok: true, output: 'hi', sessionId: 's1' })) as unknown as typeof fetch
    const r = await make(f).send('hello', 's0')
    expect(r).toEqual({ ok: true, output: 'hi', sessionId: 's1' })
    const [, init] = (f as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit]
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer tok')
    expect(JSON.parse(String(init.body))).toEqual({ sessionId: 's0', message: 'hello' })
  })
  it('maps 401 to auth', async () => {
    const r = await make((async () => json(401, { ok: false, error: { code: 'x', message: 'no' } })) as typeof fetch).send('q')
    expect(r.ok === false && r.error.kind).toBe('auth')
  })
  it('maps 429 to rate_limited with retryAfterSeconds (body, then header)', async () => {
    const a = await make((async () => json(429, { ok: false, error: { code: 'rate_limited', message: 'x', retryAfterSeconds: 12 } })) as typeof fetch).send('q')
    expect(a.ok === false && a.error).toMatchObject({ kind: 'rate_limited', retryAfterSeconds: 12 })
    const b = await make((async () => json(429, {}, { 'Retry-After': '7' })) as typeof fetch).send('q')
    expect(b.ok === false && b.error).toMatchObject({ kind: 'rate_limited', retryAfterSeconds: 7 })
  })
  it('maps 503 to temporarily_unavailable', async () => {
    const r = await make((async () => json(503, { ok: false, error: { code: 'unavailable', message: 'cold' } })) as typeof fetch).send('q')
    expect(r.ok === false && r.error.kind).toBe('temporarily_unavailable')
  })
  it('maps a network error to temporarily_unavailable', async () => {
    const r = await make((async () => { throw new TypeError('fetch failed') }) as typeof fetch).send('q')
    expect(r.ok === false && r.error.kind).toBe('temporarily_unavailable')
  })
  it('times out and aborts the request', async () => {
    let aborted = false
    const f = ((_u: string, init: RequestInit) => new Promise((_res, rej) => { init.signal!.addEventListener('abort', () => { aborted = true; rej(new DOMException('a', 'AbortError')) }) })) as unknown as typeof fetch
    const r = await make(f, { timeoutMs: 30 }).send('q')
    expect(aborted).toBe(true)
    expect(r.ok === false && r.error.kind).toBe('temporarily_unavailable')
  })
  it('reports a cancelled request as cancelled', async () => {
    const ac = new AbortController()
    const f = ((_u: string, init: RequestInit) => new Promise((_res, rej) => init.signal!.addEventListener('abort', () => rej(new DOMException('a', 'AbortError'))))) as unknown as typeof fetch
    const p = make(f).send('q', undefined, { signal: ac.signal })
    ac.abort()
    expect((await p).ok === false && ((await p) as { error: { kind: string } }).error.kind).toBe('cancelled')
  })
  it('rejects a malformed body as unknown', async () => {
    for (const body of ['<html>', { ok: true }, { ok: true, output: 5, sessionId: 's' }, null]) {
      const r = await make((async () => json(200, body as never)) as typeof fetch).send('q')
      expect(r.ok === false && r.error.kind).toBe('unknown')
    }
  })
  it('BUG-05: an empty or blank answer is a failure with a retryable message, never a blank bubble', async () => {
    for (const output of ['', '   ', '\n \t']) {
      const r = await make((async () => json(200, { ok: true, output, sessionId: 's1' })) as typeof fetch).send('q')
      expect(r.ok).toBe(false)
      if (!r.ok) { expect(r.error.kind).toBe('unknown'); expect(r.error.message).toBe('The assistant did not produce an answer. Please try again.') }
    }
  })
  it('does not call the network when signed out', async () => {
    const f = vi.fn() as unknown as typeof fetch
    const r = await make(f, { getToken: async () => null }).send('q')
    expect(r.ok === false && r.error.kind).toBe('auth')
    expect(f).not.toHaveBeenCalled()
  })
})


function controllable() {
  const calls: Array<{ text: string; resolve: (r: ChatResult) => void }> = []
  const client: ChatClient = { send: (text) => new Promise<ChatResult>(resolve => { calls.push({ text, resolve }) }) }
  return { calls, client, session: createChatSession(() => client) }
}
const ok = (output: string): ChatResult => ({ ok: true, output, sessionId: 's' })
const tick = () => new Promise(r => setTimeout(r, 0))

describe('chat session', () => {
  it('ignores a second send while one is in flight (Enter twice)', async () => {
    const { calls, session } = controllable()
    expect(session.send('one')).toBe(true)
    expect(session.send('two')).toBe(false)
    expect(calls).toHaveLength(1)
    expect(session.getState().messages.filter(m => m.role === 'user')).toHaveLength(1)
    calls[0].resolve(ok('a')); await tick()
    expect(session.getState().busy).toBe(false)
  })
  it('retry resends exactly the same text', async () => {
    const { calls, session } = controllable()
    session.send('  what is big?  ')
    calls[0].resolve({ ok: false, error: { kind: 'temporarily_unavailable', message: 'x' } }); await tick()
    const err = session.getState().messages.find(m => m.role === 'error')
    expect(err && err.role === 'error' && err.retryText).toBe('what is big?')
    session.retry('what is big?')
    expect(calls[1].text).toBe('what is big?')
    calls[1].resolve(ok('answer')); await tick()
    expect(session.getState().messages.some(m => m.role === 'error')).toBe(false)
    expect(session.getState().messages[session.getState().messages.length - 1]).toMatchObject({ role: 'assistant', text: 'answer' })
  })
  it('keeps the session id between messages', async () => {
    const seen: Array<string | undefined> = []
    const client: ChatClient = { send: async (_t, sid) => { seen.push(sid); return { ok: true, output: 'x', sessionId: 'abc' } } }
    const s = createChatSession(() => client)
    s.send('a'); await tick(); s.send('b'); await tick()
    expect(seen).toEqual([undefined, 'abc'])
  })
  it('ignores a stale reply after the chat is cleared', async () => {
    const { calls, session } = controllable()
    session.send('old'); session.clear()
    calls[0].resolve(ok('late')); await tick()
    expect(session.getState()).toEqual({ messages: [], busy: false })
  })
  it('ignores a stale reply after Stop and allows a new send', async () => {
    const { calls, session } = controllable()
    session.send('a'); session.cancel(); session.send('b')
    calls[0].resolve(ok('late a')); calls[1].resolve(ok('b answer')); await tick()
    expect(session.getState().messages.filter(m => m.role === 'assistant').map(m => m.text)).toEqual(['b answer'])
  })
  it('does not offer Retry for a sign-in problem', async () => {
    const { calls, session } = controllable()
    session.send('a')
    calls[0].resolve({ ok: false, error: { kind: 'auth', message: 'x' } }); await tick()
    const err = session.getState().messages.find(m => m.role === 'error')
    expect(err && err.role === 'error' && err.retryText).toBeUndefined()
  })
})
