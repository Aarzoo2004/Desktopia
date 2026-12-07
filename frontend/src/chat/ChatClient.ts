/**
 * The guide's chat, as the UI sees it. Replies come from an AI that reads a SNAPSHOT of the file index:
 * it can answer questions about files and folders, it cannot change anything.
 *
 * Wire format (confirmed with the backend):
 *   POST <chat url>  Content-Type: application/json  Authorization: Bearer <the signed-in user's Supabase access token>
 *   body     { message: 1..2000 chars, sessionId?: 8..64 chars [A-Za-z0-9_-] (the server makes one if missing/invalid) }
 *   success  200 { ok: true, output: string (MARKDOWN), sessionId: string }
 *   failure  { ok: false, error: { code, message, retryAfterSeconds? } }
 *     400 bad_request | 401 unauthorized -> auth | 403 not_allowed / forbidden_origin | 429 rate_limited
 *     503 busy (+retryAfterSeconds) | 503 unavailable | timeout / network -> temporarily_unavailable
 */
export type ChatErrorKind = 'auth' | 'not_allowed' | 'forbidden_origin' | 'rate_limited' | 'busy' | 'temporarily_unavailable' | 'bad_request' | 'not_connected' | 'cancelled' | 'unknown'

/** the server's hard limit on one message */
export const MAX_MESSAGE_CHARS = 2000

export interface ChatError { kind: ChatErrorKind; message: string; retryAfterSeconds?: number }

export type ChatResult =
  | { ok: true; output: string; sessionId: string }
  | { ok: false; error: ChatError }

export interface ChatClient {
  /** Send one message; pass the sessionId from the previous reply to continue the conversation. */
  send(message: string, sessionId?: string, opts?: { signal?: AbortSignal }): Promise<ChatResult>
}

/** Shown under every AI answer. */
export const AI_ANSWER_LABEL = 'AI answer from an index snapshot; it cannot change files'

/** What the guide says for each failure. */
export function chatErrorText(e: ChatError): string {
  const n = e.retryAfterSeconds
  switch (e.kind) {
    case 'rate_limited': return `I need a short rest. Please ask again in about ${n ?? 30} seconds.`
    case 'busy': return `The assistant is busy, try again in ${n ?? 20} seconds.`
    case 'temporarily_unavailable': return (e.message === 'network' || e.message === 'timeout')
      ? 'Could not reach the assistant. It may be starting up, so please try again in a moment.'
      : 'The assistant is not available right now. Please try again.'
    case 'auth': return 'Your sign-in has ended. Please sign in again.'
    case 'not_allowed': return 'This account is not allowed to use the assistant.'
    case 'forbidden_origin': return 'This app address is not allowed to call the assistant.'
    case 'bad_request': return 'That message could not be sent. Please shorten it and try again.'
    case 'not_connected': return 'The chat is not connected yet. Answers will appear here once it is.'
    case 'cancelled': return 'Stopped.'
    default: return e.message || 'Something went wrong. Please try again.'
  }
}
