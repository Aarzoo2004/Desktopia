import { useEffect, useRef, useSyncExternalStore } from 'react'
import type { ChatClient } from './ChatClient'
import { createChatSession, type ChatHooks } from './chatSession'

export type { ChatMessage } from './chatSession'

/** React binding for the chat conversation (see chatSession.ts for the rules it enforces). */
export function useChatSession(client: ChatClient, hooks?: ChatHooks) {
  const clientRef = useRef(client); clientRef.current = client
  const hooksRef = useRef(hooks); hooksRef.current = hooks
  const ref = useRef<ReturnType<typeof createChatSession> | null>(null)
  if (!ref.current) ref.current = createChatSession(() => clientRef.current, () => hooksRef.current)
  const s = ref.current
  const state = useSyncExternalStore(s.subscribe, s.getState, s.getState)
  useEffect(() => () => s.dispose(), [s])
  return { messages: state.messages, busy: state.busy, send: s.send, retry: s.retry, cancel: s.cancel, clear: s.clear }
}
