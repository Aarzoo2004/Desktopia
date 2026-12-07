import type { ExplorerService } from './explorerService'
import { DEMO, IS_LIVE, LIVE_FIXTURES } from './dataSource'
import { createDemoTransport } from './demo/demoTransport'
import { LiveExplorerService } from './live/LiveExplorerService'
import { createFixtureTransport, type FixtureMode } from './live/fixtures'
import { MockExplorerService } from './mock/MockExplorerService'
import { markAuthRequired, setFixtureSignInHook } from '../auth/authStore'
import { supabaseTransport } from '../auth/supabaseClient'

function build(): ExplorerService {
  // demo mode: the bundled fictional PC, answered locally (no Supabase call, no sign-in)
  if (DEMO) return new LiveExplorerService(createDemoTransport(), { retryDelayMs: 0 })
  if (!IS_LIVE) return new MockExplorerService()
  if (LIVE_FIXTURES) {
    // dev only: the live code path over synthetic fixtures. ?fixture=slow|error|cold|rate|auth|denied|empty forces those states.
    const q = new URLSearchParams(window.location.search).get('fixture') as FixtureMode | null
    const transport = createFixtureTransport({ mode: q ?? 'ok', latencyMs: 80 })
    ;(window as unknown as { __fixtureTransport?: unknown }).__fixtureTransport = transport // fixtures only: lets a browser check count and fail requests
    setFixtureSignInHook(() => transport.setMode('ok'))
    return new LiveExplorerService(transport, { onAuthRequired: markAuthRequired, retryDelayMs: 300 })
  }
  return new LiveExplorerService(supabaseTransport, { onAuthRequired: markAuthRequired })
}

/**
 * THE one door to data. Every screen, hook and loader gets data through this ExplorerService.
 * VITE_DATA_SOURCE=live selects the Supabase-backed service; the default is the mock. Nothing else in the app changes.
 */
export const explorer: ExplorerService = build()
