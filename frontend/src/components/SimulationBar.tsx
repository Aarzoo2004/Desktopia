import { formatDate } from '../utils/format'

export interface LiveBar {
  /** newest index time across drives, ISO */
  indexedAt?: string
  email?: string
  refreshing?: boolean
  onRefresh?: () => void
  onSignOut: () => void
}

/**
 * Always-visible strip. Mock mode: says the data is a sample and nothing here touches real files.
 * Live mode: says the data is a read-only snapshot of the user's index, and when it was last updated.
 */
export function SimulationBar({ isSample, live, canReset, onReset, children }: { isSample: boolean; live?: LiveBar; canReset: boolean; onReset: () => void; children?: React.ReactNode }) {
  const pill = { background: '#e0a43a', color: '#3b2608' }
  return (
    <div
      role="status"
      className="relative z-[70] flex min-h-8 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-1 text-xs font-semibold"
      style={{ background: 'linear-gradient(#fbf1d6, #f1e0b4)', borderBottom: '2px solid #c9a766', color: '#4a3417' }}
    >
      {live ? (
        <>
          <span className="rounded-full px-2 py-0.5 text-[11px] font-extrabold uppercase tracking-wide" style={{ background: '#7fb069', color: '#16310d' }}>Your index</span>
          <span>{live.indexedAt ? `Index updated ${formatDate(live.indexedAt)}` : 'Index date unknown'} · read-only: nothing here changes your files</span>
        </>
      ) : (
        <>
          {isSample && <span className="rounded-full px-2 py-0.5 text-[11px] font-extrabold uppercase tracking-wide" style={pill}>Sample data</span>}
          <span>Simulation: nothing here changes real files</span>
        </>
      )}
      {children}
      {live ? (
        <span className="ml-auto flex items-center gap-2">
          {live.email && <span className="hidden max-w-[220px] truncate opacity-75 sm:inline" title={live.email}>{live.email}</span>}
          {live.onRefresh && (
            <button
              onClick={live.onRefresh} disabled={live.refreshing}
              title="Check Supabase for new data and update the planet and village"
              className="rounded-full px-3 py-0.5 text-[11px] font-bold shadow disabled:opacity-60"
              style={{ background: 'linear-gradient(#fbf1d6, #f1e0b4)', border: '2px solid #c9a766', color: '#4a3417' }}
            >
              {live.refreshing ? 'Checking…' : '↻ Refresh'}
            </button>
          )}
          <button
            onClick={live.onSignOut}
            className="rounded-full px-3 py-0.5 text-[11px] font-bold shadow"
            style={{ background: 'linear-gradient(#b98652, #96673a)', border: '2px solid #6b4423', color: '#fff' }}
          >
            Sign out
          </button>
        </span>
      ) : (
        <button
          onClick={onReset}
          disabled={!canReset}
          title={canReset ? 'Undo every simulated rename, move and delete' : 'Nothing to reset yet'}
          className="ml-auto rounded-full px-3 py-0.5 text-[11px] font-bold shadow disabled:cursor-not-allowed disabled:opacity-45"
          style={{ background: 'linear-gradient(#b98652, #96673a)', border: '2px solid #6b4423', color: '#fff' }}
        >
          Reset sample data
        </button>
      )}
    </div>
  )
}
