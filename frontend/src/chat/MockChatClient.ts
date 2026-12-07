import type { ChatClient, ChatErrorKind, ChatResult } from './ChatClient'

type Mode = ChatErrorKind | 'ok'

/** `?chat=rate|cold|auth|error` forces a failure so each state can be reviewed (dev aid, like ?simulate= and ?fixture=). */
export function readChatMode(): Mode {
  try {
    const v = new URLSearchParams(window.location.search).get('chat')
    return v === 'rate' ? 'rate_limited' : v === 'cold' ? 'temporarily_unavailable' : v === 'auth' ? 'auth' : v === 'error' ? 'unknown' : 'ok'
  } catch { return 'ok' }
}

/** Canned answers, no network. Replace with the real client when the backend confirms its contract. */
export class MockChatClient implements ChatClient {
  private n = 0
  constructor(private mode: Mode = readChatMode(), private delayMs = 600) {}

  async send(message: string, sessionId?: string): Promise<ChatResult> {
    await new Promise(r => setTimeout(r, this.delayMs))
    if (this.mode === 'rate_limited') return { ok: false, error: { kind: 'rate_limited', message: 'rate limited', retryAfterSeconds: 20 } }
    if (this.mode === 'temporarily_unavailable') return { ok: false, error: { kind: 'temporarily_unavailable', message: 'timeout' } }
    if (this.mode === 'auth') return { ok: false, error: { kind: 'auth', message: 'not allowed' } }
    if (this.mode === 'unknown') return { ok: false, error: { kind: 'unknown', message: 'The guide could not answer that.' } }
    this.n++
    return { ok: true, sessionId: sessionId ?? 'mock-session', output: `(Sample reply ${this.n}) You asked: "${message.slice(0, 120)}". A real answer will come from the index once the guide is connected.` }
  }
}
