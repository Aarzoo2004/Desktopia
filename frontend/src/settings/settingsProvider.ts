import { DEMO, IS_LIVE, LIVE_FIXTURES } from '../data/dataSource'
import { getAccessToken } from '../auth/authStore'
import { getSupabase } from '../auth/supabaseClient'
import { createRealApi, type SettingsApi } from './settingsApi'
import { createSimulatedApi } from './simulatedApi'

const clean = (v: string | undefined, dflt: string) => (v ?? '').trim() || dflt

/** true when the Settings actions are simulated (sample mode and the dev fixtures): nothing real is started */
export const SETTINGS_SIMULATED = !IS_LIVE || LIVE_FIXTURES || DEMO
/** in demo mode Indexing and the Summarizer are switched off (there is nothing real to index or summarize) */
export const SETTINGS_DISABLED = DEMO

function make(): SettingsApi {
  if (SETTINGS_SIMULATED) return createSimulatedApi({ mode: import.meta.env.DEV ? new URLSearchParams(window.location.search).get('settings') : null })
  return createRealApi({
    helperUrl: clean(import.meta.env.VITE_HELPER_URL, 'http://127.0.0.1:5680'),
    summarizerUrl: clean(import.meta.env.VITE_SUMMARIZER_URL, 'http://localhost:5678/webhook/explorer-summarize'),
    getToken: getAccessToken,
    rpc: async fn => {
      const sb = getSupabase()
      if (!sb) return { data: null, error: { message: 'Not configured', status: 0 } }
      const { data, error, status } = await sb.rpc(fn)
      return { data, error: error ? { message: error.message, code: error.code, status } : null }
    },
  })
}

/** The one door the Settings menu uses. */
export const settingsApi: SettingsApi = make()
