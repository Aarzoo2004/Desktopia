/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** "mock" (default) or "live" */
  readonly VITE_DATA_SOURCE?: string
  readonly VITE_SUPABASE_URL?: string
  readonly VITE_SUPABASE_ANON_KEY?: string
  /** dev only: "1" runs live mode against synthetic fixtures */
  readonly VITE_LIVE_FIXTURES?: string
  /** PUBLIC chat endpoint URL (no secrets). Empty in live mode = "chat is not connected yet". */
  readonly VITE_CHAT_URL?: string
  /** local helper URL (default http://127.0.0.1:5680) and summarizer webhook URL; PUBLIC values, no secrets */
  readonly VITE_HELPER_URL?: string
  readonly VITE_SUMMARIZER_URL?: string
}
interface ImportMeta { readonly env: ImportMetaEnv }
