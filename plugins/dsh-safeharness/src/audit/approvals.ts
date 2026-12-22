import type { LedgerRecord } from './types.js'

/**
 * Count only. Neither the keys nor the values used for matching leave this function.
 * The bounded ledger tail may cut through a pair. A missing counterpart is a
 * diagnostic, never grounds for granting or denying a real tool invocation.
 */
export function summarizeApprovals(records: readonly LedgerRecord[]) {
  const result = {
    asked: 0, decided: 0, matched: 0, missingDecision: 0, missingRequest: 0,
    legacyAsked: 0, legacyDecided: 0, hostAllowed: 0, policyAllowed: 0,
    otherAllowed: 0, rejected: 0, cancelled: 0, unavailable: 0, hostNever: 0,
  }
  const pending = new Map<string, number>()
  for (const row of records) {
    const ask = row.kind === 'tool_asked'
    if (ask) {
      if (row.decision === 'deny') continue
      if (row.labels?.host_will_auto_reject === 'true') {
        result.hostNever++
        continue
      }
    } else if (row.kind === 'approval_decided') {
      if (row.decision === 'allowed-once') {
        if (row.labels?.decided_by === 'plugin') result.policyAllowed++
        else if (row.labels?.decided_by === 'host') result.hostAllowed++
        else result.otherAllowed++
      } else if (row.decision === 'rejected') result.rejected++
      else if (row.decision === 'cancelled') result.cancelled++
      else result.unavailable++
      // Host-native asks have no SafeHarness tool_asked row.
      if (row.labels?.approval_binding === 'external') continue
    } else continue

    if (ask) result.asked++
    else result.decided++
    if (!row.session || !row.call_id || !row.tool || !row.args_sha256) {
      if (ask) result.legacyAsked++
      else result.legacyDecided++
      continue
    }
    const key = JSON.stringify([row.session, row.call_id, row.tool, row.args_sha256, row.labels?.policy_hash])
    const count = pending.get(key) ?? 0
    if (ask) {
      pending.set(key, count + 1)
      result.missingDecision++
    } else if (count > 0) {
      pending.set(key, count - 1)
      result.matched++
      result.missingDecision--
    } else result.missingRequest++
  }
  return result
}

export type ApprovalSummary = ReturnType<typeof summarizeApprovals>
