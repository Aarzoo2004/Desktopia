/** Human size from BYTES (the data's unit). */
export function formatSize(bytes: number): string {
  if (bytes >= 1024 ** 4) return `${(bytes / 1024 ** 4).toFixed(1)} TB`
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`
  if (bytes >= 1024 ** 2) return `${Math.round(bytes / 1024 ** 2)} MB`
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`
  return `${bytes} B`
}

export function formatCount(n: number): string {
  return n.toLocaleString('en-US')
}

export function formatCompact(n: number): string {
  if (n >= 10000) return `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k`
  return n.toLocaleString('en-US')
}

/** Whole days since an ISO date ("x days ago" is computed here, in the UI layer). undefined when the date is missing. */
export function daysSince(iso?: string | null, now: number = Date.now()): number | undefined {
  if (!iso) return undefined
  const t = Date.parse(iso)
  return Number.isNaN(t) ? undefined : Math.max(0, Math.floor((now - t) / 86_400_000))
}

/** Calendar date for display; "Unknown" when the date is missing (common: created/accessed are null until re-indexed). */
export function formatDate(iso?: string | null): string {
  if (!iso) return 'Unknown'
  const t = Date.parse(iso)
  return Number.isNaN(t) ? 'Unknown' : new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
}
