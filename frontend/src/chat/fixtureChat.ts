/**
 * Dev only (fixture mode on port 5174): a local stand-in for the chat endpoint, so the real client's code path (token,
 * request, error mapping, timeout, retry) can be exercised in the browser without a backend. Never reaches the network.
 * `?chat=rate|busy|cold|auth|notallowed|origin|error|slow|badjson|empty|md` forces a failure so each state can be reviewed.
 */
const MD_SAMPLE = ['The **biggest** folders on `D:`:', '', '1. Games: *39 GB*', '2. Videos: 12 GB', '', '- see [the docs](https://example.com/docs)', '- <b>raw html</b> stays text', '', '```', 'C: Users', '```', '', 'Largest files:', '| # | Path | Size |', '|---|------|-----:|', '| 1 | D:' + String.fromCharCode(92) + 'DCIM' + String.fromCharCode(92) + 'Camera' + String.fromCharCode(92) + 'VID_20240101_123456_long_name_for_wrapping.mp4 | 2.11 GB |', '| 2 | D:' + String.fromCharCode(92) + 'Games' + String.fromCharCode(92) + 'save.dat | 900 MB |'].join(String.fromCharCode(10))

export function fixtureChatFetch(mode: string | null = new URLSearchParams(window.location.search).get('chat')): typeof fetch {
  let n = 0
  return async (_url, init) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as { message?: string; sessionId?: string }
    const signal = init?.signal as AbortSignal | undefined
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(resolve, mode === 'slow' ? 70_000 : 700)
      signal?.addEventListener('abort', () => { clearTimeout(t); reject(new DOMException('aborted', 'AbortError')) }, { once: true })
    })
    const json = (status: number, payload: unknown) => new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json' } })
    if (mode === 'rate') return json(429, { ok: false, error: { code: 'rate_limited', message: 'slow down', retryAfterSeconds: 20 } })
    if (mode === 'busy') return json(503, { ok: false, error: { code: 'busy', message: 'busy', retryAfterSeconds: 15 } })
    if (mode === 'cold') return json(503, { ok: false, error: { code: 'unavailable', message: 'warming up' } })
    if (mode === 'auth') return json(401, { ok: false, error: { code: 'unauthorized', message: 'expired' } })
    if (mode === 'notallowed') return json(403, { ok: false, error: { code: 'not_allowed', message: 'no' } })
    if (mode === 'origin') return json(403, { ok: false, error: { code: 'forbidden_origin', message: 'no' } })
    if (mode === 'error') return json(400, { ok: false, error: { code: 'bad_request', message: 'bad message' } })
    if (mode === 'badjson') return new Response('<html>oops</html>', { status: 200 })
    if (mode === 'empty') return json(200, { ok: true, sessionId: body.sessionId ?? 'fixture-session', output: '  \n ' })
    if (mode === 'md') return json(200, { ok: true, sessionId: body.sessionId ?? 'fixture-session', output: MD_SAMPLE })
    n++
    return json(200, { ok: true, sessionId: body.sessionId ?? 'fixture-session', output: `(Fixture reply ${n}) You asked: "${(body.message ?? '').slice(0, 120)}". This answer comes from a local stand-in, not from your index.` })
  }
}
