import { MAX_MESSAGE_CHARS, chatErrorText, type ChatClient, type ChatError } from './ChatClient'

export type ChatMessage =
  | { id: number; role: 'user'; text: string }
  | { id: number; role: 'assistant'; text: string }
  | { id: number; role: 'error'; text: string; kind: ChatError['kind']; retryText?: string; retryAfterSeconds?: number }

export interface ChatHooks {
  onThinking?: () => void
  onReply?: (text: string) => void
  onError?: (text: string, kind: ChatError['kind']) => void
  onIdle?: () => void
}

export interface ChatState { messages: ChatMessage[]; busy: boolean }

/**
 * One conversation with the guide, framework-free so it can be tested directly. It owns the single send path:
 *  - one request at a time (a second send, Enter included, is ignored while one is in flight);
 *  - Retry resends exactly the same text;
 *  - Stop / clear bump an epoch and abort, so a late reply from an old request is dropped.
 */
export function createChatSession(getClient: () => ChatClient, getHooks: () => ChatHooks | undefined = () => undefined) {
  let state: ChatState = { messages: [], busy: false }
  const listeners = new Set<() => void>()
  let epoch = 0
  let nextId = 1
  let sessionId: string | undefined
  let ctrl: AbortController | null = null

  const set = (s: ChatState) => { state = s; listeners.forEach(l => l()) }
  const add = (m: ChatMessage) => set({ ...state, messages: [...state.messages, m] })

  async function dispatch(text: string) {
    const my = ++epoch
    const ac = new AbortController()
    ctrl = ac
    set({ ...state, busy: true })
    getHooks()?.onThinking?.()
    const r = await getClient().send(text, sessionId, { signal: ac.signal }).catch(() => null)
    if (my !== epoch) return // stopped, cleared or superseded: ignore the late answer
    ctrl = null
    if (r && r.ok) {
      sessionId = r.sessionId
      set({ messages: [...state.messages, { id: nextId++, role: 'assistant', text: r.output }], busy: false })
      getHooks()?.onReply?.(r.output)
      return
    }
    const err: ChatError = r && !r.ok ? r.error : { kind: 'temporarily_unavailable', message: 'The guide did not answer.' }
    const msg = chatErrorText(err)
    // everything except a sign-in problem or a missing connection can be retried with the same text
    const retryable = !['auth', 'not_allowed', 'forbidden_origin', 'not_connected'].includes(err.kind)
    set({ messages: [...state.messages, { id: nextId++, role: 'error', text: msg, kind: err.kind, retryText: retryable ? text : undefined, retryAfterSeconds: err.retryAfterSeconds }], busy: false })
    getHooks()?.onError?.(msg, err.kind)
  }

  return {
    getState: () => state,
    subscribe: (l: () => void) => { listeners.add(l); return () => { listeners.delete(l) } },
    send(raw: string): boolean {
      const text = raw.trim().slice(0, MAX_MESSAGE_CHARS)
      if (!text || state.busy) return false
      add({ id: nextId++, role: 'user', text })
      void dispatch(text)
      return true
    },
    retry(text: string): boolean {
      if (state.busy) return false
      // drop the error bubble; the original user message is still above it
      set({ ...state, messages: state.messages.filter(x => !(x.role === 'error' && x.retryText === text)) })
      void dispatch(text)
      return true
    },
    /** Stop waiting. The request is aborted and any late answer is ignored. */
    cancel() {
      if (!state.busy) return
      epoch++
      ctrl?.abort(); ctrl = null
      set({ messages: [...state.messages, { id: nextId++, role: 'error', text: 'Stopped. You can ask again.', kind: 'cancelled' }], busy: false })
      getHooks()?.onIdle?.()
    },
    /** Start a fresh conversation. */
    clear() {
      epoch++
      ctrl?.abort(); ctrl = null
      sessionId = undefined
      set({ messages: [], busy: false })
      getHooks()?.onIdle?.()
    },
    dispose() { epoch++; ctrl?.abort(); ctrl = null },
  }
}
