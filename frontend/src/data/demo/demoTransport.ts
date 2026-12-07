import { createFixtureTransport } from '../live/fixtures'
import type { RpcTransport } from '../live/LiveExplorerService'
import { demoTables, loadDemoJson } from './demoData'

/**
 * The demo data source: the same RPC-shaped calls the live service makes, answered from the bundled demo JSON.
 * It never touches the network, Supabase or the signed-in session, so nothing real can mix into demo mode.
 */
export function createDemoTransport(): RpcTransport {
  let inner: RpcTransport | null = null
  return async (fn, params) => {
    if (!inner) inner = createFixtureTransport({ tables: demoTables(await loadDemoJson()) })
    return inner(fn, params)
  }
}
