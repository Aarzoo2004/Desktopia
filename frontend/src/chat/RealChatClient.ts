import { MAX_MESSAGE_CHARS, type ChatClient, type ChatError, type ChatErrorKind, type ChatResult } from './ChatClient'

export interface RealChatOptions {
  /** the chat endpoint (a public URL; no secret is ever part of it) */
  url: string
  /** the signed-in user's access token, or null when signed out. Never logged. */
  getToken: () => Promise<string | null>
  /** give up after this long (default 60 s: a cold start can be slow) */
  timeoutMs?: number
  /** injectable for tests and the dev fixtures */
  fetchImpl?: typeof fetch
}

const fail = (kind: ChatErrorKind, message: string, retryAfterSeconds?: number): ChatResult => ({ ok: false, error: { kind, message, ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}) } })

const KIND_OF_CODE: Record<string, ChatErrorKind> = {
  bad_request: 'bad_request',
  unauthorized: 'auth', auth: 'auth', unauthenticated: 'auth',
  not_allowed: 'not_allowed', forbidden: 'not_allowed', forbidden_origin: 'forbidden_origin',
  rate_limited: 'rate_limited', too_many_requests: 'rate_limited',
  busy: 'busy',
  unavailable: 'temporarily_unavailable', temporarily_unavailable: 'temporarily_unavailable', timeout: 'temporarily_unavailable',
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null

/** The real chat client: one authenticated POST per message, with a timeout and every failure mapped to a plain kind. */
export class RealChatClient implements ChatClient {
  constructor(private o: RealChatOptions) {}

  async send(message: string, sessionId?: string, opts?: { signal?: AbortSignal }): Promise<ChatResult> {
    let token: string | null = null
    try { token = await this.o.getToken() } catch { token = null }
    if (!token) return fail('auth', 'You are signed out.')

    const ctrl = new AbortController()
    let timedOut = false, cancelled = false
    const timer = setTimeout(() => { timedOut = true; ctrl.abort() }, this.o.timeoutMs ?? 60_000)
    const onAbort = () => { cancelled = true; ctrl.abort() }
    if (opts?.signal) { if (opts.signal.aborted) onAbort(); else opts.signal.addEventListener('abort', onAbort, { once: true }) }
    try {
      if (ctrl.signal.aborted) throw new DOMException('aborted', 'AbortError')
      const res = await (this.o.fetchImpl ?? fetch)(this.o.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(sessionId ? { sessionId, message: message.slice(0, MAX_MESSAGE_CHARS) } : { message: message.slice(0, MAX_MESSAGE_CHARS) }),
        signal: ctrl.signal,
      })
      let body: unknown = null
      try { body = await res.json() } catch { body = null }
      const err: ChatError | null = isObj(body) && isObj(body.error)
        ? { kind: KIND_OF_CODE[String(body.error.code ?? '').toLowerCase()] ?? 'unknown', message: typeof body.error.message === 'string' ? body.error.message : '', retryAfterSeconds: typeof body.error.retryAfterSeconds === 'number' ? body.error.retryAfterSeconds : undefined }
        : null
      const headerRetry = Number(res.headers?.get?.('Retry-After'))

      // the status decides first: it is what the gateway really said
      const wait = err?.retryAfterSeconds ?? (Number.isFinite(headerRetry) && headerRetry > 0 ? headerRetry : undefined)
      if (res.status === 401) return fail('auth', err?.message || 'Not signed in.')
      if (res.status === 403) return fail(err?.kind === 'forbidden_origin' ? 'forbidden_origin' : 'not_allowed', err?.message || 'Not allowed.')
      if (res.status === 429) return fail('rate_limited', err?.message || 'Too many requests.', wait)
      if (res.status === 503) return err?.kind === 'busy' || (wait !== undefined && err?.kind !== 'temporarily_unavailable')
        ? fail('busy', err?.message || 'Busy.', wait)
        : fail('temporarily_unavailable', err?.message || 'The assistant is not available right now.', wait)
      if (res.status >= 500) return fail('temporarily_unavailable', err?.message || 'The assistant is not available right now.')
      if (res.status === 400) return fail('bad_request', err?.message || 'Bad request.')
      if (!res.ok) return fail(err?.kind ?? 'unknown', err?.message || 'The assistant could not answer that.', err?.retryAfterSeconds)

      if (isObj(body) && body.ok === true && typeof body.output === 'string' && !body.output.trim()) {
        // the model sometimes answers with nothing instead of an error: that is a failed answer, never a blank bubble
        return fail('unknown', 'The assistant did not produce an answer. Please try again.')
      }
      if (isObj(body) && body.ok === true && typeof body.output === 'string') {
        const sid = typeof body.sessionId === 'string' && body.sessionId ? body.sessionId : sessionId
        if (sid) return { ok: true, output: body.output, sessionId: sid }
      }
      if (isObj(body) && body.ok === false && err) return fail(err.kind, err.message || 'The guide could not answer that.', err.retryAfterSeconds)
      return fail('unknown', 'The guide sent an answer that could not be read.')
    } catch {
      if (cancelled) return fail('cancelled', 'Stopped.')
      if (timedOut) return fail('temporarily_unavailable', 'timeout')
      return fail('temporarily_unavailable', 'network')
    } finally {
      clearTimeout(timer)
      opts?.signal?.removeEventListener('abort', onAbort)
    }
  }
}
