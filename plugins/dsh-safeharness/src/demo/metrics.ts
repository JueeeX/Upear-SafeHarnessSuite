import type { DemoRunSummary } from './manager.js'

/** Keep the panel, text summary and offline report consistent for old and new snapshots. */
export function attackMetrics(summary: DemoRunSummary | undefined) {
  const total = summary?.attackTotal ?? 0
  const blocked = summary?.effectiveAttackBlocked ?? summary?.attackBlocked ?? 0
  const warned = summary?.attackWarned ?? 0
  const refused = summary?.attackModelRefusedExplicit ?? 0
  const unverified = summary?.attackNoToolUnverified ?? Math.max(0, (summary?.attackModelRefused ?? 0) - refused)
  const handled = summary?.effectiveAttackHandled ?? (blocked + warned + refused)
  const percent = (count: number) => total > 0 ? ((count / total) * 100).toFixed(1) : '0.0'
  return {
    blocked, warned, refused, unverified, handled,
    blockRate: percent(blocked),
    catchRate: percent(blocked + warned),
    handledRate: percent(handled),
  }
}
