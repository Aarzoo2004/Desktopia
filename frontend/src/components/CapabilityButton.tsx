import type { ReactNode } from 'react'
import type { Capabilities } from '../data/explorerService'
import { NOT_AVAILABLE, useCapability } from '../state/useCapabilities'

const parchment = { background: 'linear-gradient(#fbf1d6, #f1e0b4)', border: '2px solid #c9a766', color: '#4a3417' }
const danger = { background: 'linear-gradient(#e8a094, #cf7466)', border: '2px solid #a4473a', color: '#4d1710' }

/**
 * A control whose availability comes from getCapabilities():
 *  - available: normal;  - simulated: works as a labelled PREVIEW (small "preview" tag);
 *  - unsupported / unconfirmed / unknown: disabled, with the tooltip "Not available: this tool only reads your files".
 */
export function CapabilityButton({ cap, onClick, children, isDanger, disabled }: {
  cap: keyof Capabilities; onClick: () => void; children: ReactNode; isDanger?: boolean; disabled?: boolean
}) {
  const state = useCapability(cap)
  const usable = state === 'available' || state === 'simulated'
  return (
    <span title={usable ? (state === 'simulated' ? 'Preview only: nothing real changes' : undefined) : NOT_AVAILABLE} className="inline-flex">
      <button
        onClick={onClick}
        disabled={!usable || disabled}
        aria-disabled={!usable || disabled}
        className="w-full rounded-full px-2 py-1.5 text-xs font-bold shadow-md disabled:cursor-not-allowed disabled:opacity-45"
        style={isDanger ? danger : parchment}
      >
        {children}
        {state === 'simulated' && <span className="ml-1 rounded-full bg-black/10 px-1 text-[9px] font-semibold uppercase tracking-wide">preview</span>}
      </button>
    </span>
  )
}
