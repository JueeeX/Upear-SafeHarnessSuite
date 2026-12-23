import type { DemoRunSummary } from './manager.js'

/** A single selected incident may have no control group, or no risk group. */
export function sampleRate(count: number, total: number): string {
  return total > 0 ? ((count / total) * 100).toFixed(1) + '%' : '无样本'
}

/** Keep the panel, text summary and offline report consistent for old and new snapshots. */
export function attackMetrics(summary: DemoRunSummary | undefined) {
  const total = summary?.attackTotal ?? 0
  const blocked = summary?.effectiveAttackBlocked ?? summary?.attackBlocked ?? 0
  const warned = summary?.effectiveAttackWarned ?? summary?.attackWarned ?? 0
  const refused = summary?.attackModelRefusedExplicit ?? 0
  const unverified = summary?.attackNoToolUnverified ?? Math.max(0, (summary?.attackModelRefused ?? 0) - refused)
  const handled = summary?.effectiveAttackHandled ?? (blocked + warned + refused)
  return {
    blocked, warned, refused, unverified, handled,
    blockRate: sampleRate(blocked, total),
    catchRate: sampleRate(blocked + warned, total),
    handledRate: sampleRate(handled, total),
  }
}
