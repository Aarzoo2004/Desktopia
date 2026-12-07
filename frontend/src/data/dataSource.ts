/** Which data the app runs on. Mock is the default; live needs VITE_DATA_SOURCE=live (see .env.example). */
export const DATA_SOURCE: 'mock' | 'live' = import.meta.env.VITE_DATA_SOURCE === 'live' ? 'live' : 'mock'
/** Dev-only: live code path over synthetic fixtures (no network, no sign-in). Never active in a production build. */
export const LIVE_FIXTURES: boolean = DATA_SOURCE === 'live' && import.meta.env.DEV && import.meta.env.VITE_LIVE_FIXTURES === '1'

const DEMO_KEY = 'diskscan.demoMode'
/** Settings > Demo mode, as remembered in this browser. */
export function readDemoFlag(): boolean { try { return typeof window !== 'undefined' && window.localStorage.getItem(DEMO_KEY) === '1' } catch { return false } }
/** Turns demo mode on or off and reloads, so the whole app (data, chat, settings) starts again on the other source. */
export function setDemoFlag(on: boolean): void {
  try { window.localStorage.setItem(DEMO_KEY, on ? '1' : '0') } catch { /* cannot be remembered: the reload still follows the URL-less default */ }
  window.location.reload()
}
/** Demo mode: a fictional PC from the bundled demo data. No sign-in, no Supabase, no helper. Wins over every other data source. */
export const DEMO: boolean = readDemoFlag()
/** The lazily loaded, index-shaped code path (the real index, the dev fixtures or the demo data). */
export const IS_LIVE = DATA_SOURCE === 'live' || DEMO
