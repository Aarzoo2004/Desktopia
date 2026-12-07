import { DEMO, IS_LIVE, LIVE_FIXTURES } from '../data/dataSource'
import { DemoChatClient } from './demoChat'
import { getAccessToken } from '../auth/authStore'
import type { ChatClient } from './ChatClient'
import { MockChatClient } from './MockChatClient'
import { RealChatClient } from './RealChatClient'
import { fixtureChatFetch } from './fixtureChat'

/** 'mock' = canned sample answers; 'live' = the real endpoint (or its dev stand-in); 'not_connected' = live data but no chat URL yet */
export type ChatMode = 'mock' | 'live' | 'not_connected'

const url = (import.meta.env.VITE_CHAT_URL ?? '').trim()

function make(): { client: ChatClient; mode: ChatMode; fixture: boolean } {
  // demo mode: canned answers about the fictional PC; nothing is sent anywhere
  if (DEMO) return { client: new DemoChatClient(), mode: 'live', fixture: false }
  if (!IS_LIVE) return { client: new MockChatClient(), mode: 'mock', fixture: false }
  // dev fixtures: the live code path against a local stand-in endpoint
  if (LIVE_FIXTURES) return { client: new RealChatClient({ url: 'http://fixture.invalid/chat', getToken: getAccessToken, fetchImpl: fixtureChatFetch() }), mode: 'live', fixture: true }
  if (!url) {
    // live data but no chat endpoint configured: never fake an answer
    return { client: { send: async () => ({ ok: false, error: { kind: 'not_connected', message: 'The chat is not connected yet.' } }) }, mode: 'not_connected', fixture: false }
  }
  return { client: new RealChatClient({ url, getToken: getAccessToken }), mode: 'live', fixture: false }
}

const made = make()
/** The one door to the chat. */
export const chat: ChatClient = made.client
export const CHAT_MODE: ChatMode = made.mode
/** true when the "live" answers come from the local dev stand-in */
export const CHAT_IS_FIXTURE = made.fixture
/** true when the answers are the demo's canned ones */
export const CHAT_IS_DEMO = DEMO
