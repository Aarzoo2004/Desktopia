import { createContext, useContext } from 'react'
import type { CapabilityState, Capabilities } from '../data/explorerService'

/** What the service says it supports; controls are shown, previewed or disabled from this, never hard-coded. */
export const CapabilitiesContext = createContext<Capabilities | null>(null)

/** The state of one capability; 'unsupported' until the service has answered. */
export function useCapability(key: keyof Capabilities): CapabilityState {
  return useContext(CapabilitiesContext)?.[key] ?? 'unsupported'
}

export const NOT_AVAILABLE = 'Not available: this tool only reads your files'
