/**
 * Dev-only stage timing: `window.__perf` collects counters and durations so a slow load can be measured stage by
 * stage in the browser console. In production builds every call is a no-op.
 */
interface Stat { n: number; total: number; max: number }
const store: Record<string, Stat> = {}
const on = import.meta.env.DEV

if (on && typeof window !== 'undefined') {
  ;(window as unknown as { __perf: unknown }).__perf = {
    stats: () => Object.fromEntries(Object.entries(store).map(([k, s]) => [k, { n: s.n, totalMs: Math.round(s.total * 10) / 10, maxMs: Math.round(s.max * 10) / 10 }])),
    reset: () => { for (const k of Object.keys(store)) delete store[k] },
  }
}

/** Counts one event (and optionally a duration or size) under `name`. */
export function perfAdd(name: string, value = 0): void {
  if (!on) return
  const s = (store[name] ??= { n: 0, total: 0, max: 0 })
  s.n++; s.total += value; if (value > s.max) s.max = value
}

/** Runs `fn` and records how long it took under `name`. */
export function perfTime<T>(name: string, fn: () => T): T {
  if (!on) return fn()
  const t0 = performance.now()
  try { return fn() } finally { perfAdd(name, performance.now() - t0) }
}
