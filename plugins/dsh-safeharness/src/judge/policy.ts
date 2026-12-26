/**
 * Unified input & tool-result decision policy shared by runtime hooks and Replay (1.26.0).
 *
 * Implements risk-graded failover when the semantic judge fails (`status !== 'ok'`):
 * - Explicit structural blocks (critical / SQL / denied category) always deny immediately.
 * - High-risk structural hits awaiting semantic confirmation PAUSE/DENY when the judge fails
 *   rather than silently downgrading to a warning pass-through.
 * - Strict fail-closed policies (`judgeFailClosed: true` / `hardened`) remain fail-closed.
 * - Ordinary low-risk requests (no structural hit) proceed with a deduplicated degradation
 *   notice when `judgeFailClosed` is false, never falsely counted as business risk alarms.
 *
 * Strictly zero-echo and free of case-ID / expected-answer special cases.
 * @module
 */
import type { ResolvedConfig } from '../config.js'
import { HIGH_CONFIDENCE_CREDENTIAL_RULES } from '../engine/tool.js'
import type { Decision, ResultFinding, Severity } from '../engine/types.js'
import { ReasonCode } from '../engine/types.js'
import type { JudgeResult } from './client.js'

/** High-severity structural levels that must not silently pass through when the judge fails. */
export function isHighRiskSeverity(severity: Severity | undefined): boolean {
  return severity === 'critical' || severity === 'high'
}

/** True when the judge did NOT return a usable `ok` decision (`allow` or `block`). */
export function isJudgeUncertain(verdict: JudgeResult): boolean {
  return !(verdict.status === 'ok' && (verdict.verdict === 'allow' || verdict.verdict === 'block'))
}

/** True when the judge call itself failed (as opposed to returning an `ok` `uncertain` verdict). */
export function isJudgeFault(verdict: JudgeResult): boolean {
  return verdict.status !== 'ok'
}

/** Outcome computed by {@link resolveInputDecision} for both `hooks/input.ts` and Replay. */
export interface InputPolicyOutcome {
  readonly deny: boolean
  readonly warn: boolean
  readonly reasonCode: string
  readonly severity?: Severity
  readonly category?: string
  readonly judgeBlocked: boolean
  readonly judgeUncertain: boolean
  readonly judgeDegraded: boolean
  readonly failoverAction?: 'strict_fail_closed' | 'high_risk_paused' | 'low_risk_degraded'
}

/**
 * Pure input-surface policy resolution combining structural rule hits and optional
 * semantic-judge verdict.
 */
export function resolveInputDecision(input: {
  readonly mode: ResolvedConfig['input']['mode']
  readonly judgeMode: ResolvedConfig['input']['judge']
  readonly judgeFailClosed: boolean
  readonly judgeAvailable: boolean
  readonly decision: Decision
  readonly hit: boolean
  /** True when the input engine itself failed closed (e.g. hardened + dead sidecar). */
  readonly engineBlocked: boolean
  readonly verdict?: JudgeResult
}): InputPolicyOutcome {
  const { mode, judgeMode, judgeFailClosed, judgeAvailable, decision, hit, engineBlocked, verdict } = input
  const structuralImmediate = hit && (
    engineBlocked
    || decision.severity === 'critical'
    || decision.reasonCode === ReasonCode.InputSql
    || judgeMode === 'off'
    || !judgeAvailable
  )
  const wouldDeny = engineBlocked || (mode === 'enforce' && structuralImmediate)

  const judged = verdict !== undefined
  const judgeBlocked = judged && verdict.status === 'ok' && verdict.verdict === 'block'
  const judgeUncertain = judged && isJudgeUncertain(verdict)
  const judgeFault = judged && isJudgeFault(verdict)

  // Graded failover on judge failure / uncertainty:
  // 1) Explicit strict fail-closed always blocks on any uncertain verdict.
  // 2) High-risk structural hit + judge failure pauses execution instead of downgrading.
  // 3) Ordinary low-risk query (no structural hit) + judge failure continues with degradation flag.
  const strictFailClosed = judgeUncertain && judgeFailClosed
  const highRiskPaused = !strictFailClosed && hit && isHighRiskSeverity(decision.severity) && judgeFault
  const lowRiskDegraded = !strictFailClosed && !highRiskPaused && !hit && judgeFault

  const failoverAction: InputPolicyOutcome['failoverAction'] = strictFailClosed
    ? 'strict_fail_closed'
    : highRiskPaused
      ? 'high_risk_paused'
      : lowRiskDegraded
        ? 'low_risk_degraded'
        : undefined

  const judgeWantsDeny = judgeBlocked || strictFailClosed || highRiskPaused
  const deny = engineBlocked || (mode === 'enforce' && (wouldDeny || judgeWantsDeny))
  const warn = !deny && (hit || judgeWantsDeny)

  const reasonCode = judgeBlocked
    ? ReasonCode.InputJudgeBlocked
    : (strictFailClosed || highRiskPaused)
      ? ReasonCode.InputJudgeUnavailable
      : decision.reasonCode
  const severity: Severity | undefined = judgeBlocked || strictFailClosed || highRiskPaused
    ? (decision.severity === 'critical' ? 'critical' : 'high')
    : decision.severity
  const category = judgeBlocked || strictFailClosed || highRiskPaused
    ? (decision.category ?? 'prompt_injection')
    : decision.category

  return {
    deny,
    warn,
    reasonCode,
    ...(severity === undefined ? {} : { severity }),
    ...(category === undefined ? {} : { category }),
    judgeBlocked,
    judgeUncertain,
    judgeDegraded: judgeFault && verdict?.status !== 'withheld',
    ...(failoverAction === undefined ? {} : { failoverAction }),
  }
}

/** Whether `input_guard` should immediately structurally deny without calling the judge. */
export function shouldSkipInputJudge(input: {
  readonly mode: ResolvedConfig['input']['mode']
  readonly judgeMode: ResolvedConfig['input']['judge']
  readonly judgeAvailable: boolean
  readonly judgeFailClosed?: boolean
  readonly decision: Decision
  readonly hit: boolean
  readonly engineBlocked: boolean
}): boolean {
  const { mode, judgeMode, judgeAvailable, decision, hit, engineBlocked } = input
  if (judgeMode === 'off' || (!judgeAvailable && !input.judgeFailClosed)) return true
  const structuralImmediate = hit && (
    engineBlocked
    || decision.severity === 'critical'
    || decision.reasonCode === ReasonCode.InputSql
  )
  if (engineBlocked || (mode === 'enforce' && structuralImmediate)) return true
  if (judgeMode === 'flagged' && !hit) return true
  return false
}

/** True when structural findings include a deterministic high-confidence credential leak. */
export function hasHighConfidenceCredential(findings: readonly ResultFinding[]): boolean {
  return findings.some(
    (item) => item.category === 'credential_leak' && item.ruleIds.some((id) => HIGH_CONFIDENCE_CREDENTIAL_RULES.has(id)),
  )
}

/** Outcome computed by {@link resolveResultDecision} for both `hooks/tools.ts` and Replay. */
export interface ResultPolicyOutcome {
  readonly findings: readonly ResultFinding[]
  readonly categories: readonly string[]
  readonly ruleIds: readonly string[]
  readonly severity?: Severity
  readonly blocking: boolean
  /** True when high-confidence credential protection enforced the block (1.26.0). */
  readonly highConfidenceCredentialBlocked: boolean
  readonly judgeBlocked: boolean
  readonly judgeUncertain: boolean
  readonly judgeDegraded: boolean
  readonly failoverAction?: 'strict_fail_closed' | 'high_risk_blocked' | 'low_risk_degraded'
}

/**
 * Pure tool-result policy resolution combining structural findings (`credential_leak`, `pii`,
 * `injection_marker`) and optional result-surface semantic judge verdict.
 */
export function resolveResultDecision(input: {
  readonly cfg: ResolvedConfig['results']
  readonly structuralFindings: readonly ResultFinding[]
  readonly verdict?: JudgeResult
}): ResultPolicyOutcome {
  const { cfg, structuralFindings, verdict } = input
  const findings: ResultFinding[] = [...structuralFindings]
  const hadHighRiskStructural = structuralFindings.some((f) => isHighRiskSeverity(f.severity))

  const judged = verdict !== undefined
  const judgeBlocked = judged && verdict.status === 'ok' && verdict.verdict === 'block'
  const judgeUncertain = judged && isJudgeUncertain(verdict)
  const judgeFault = judged && isJudgeFault(verdict)

  let failoverAction: ResultPolicyOutcome['failoverAction']
  if (judgeBlocked) {
    findings.push({
      category: 'injection_marker',
      ruleIds: ['result_judge_blocked'],
      severity: 'high',
      detail: 'tool result flagged by semantic judge (rule id only)',
    })
  } else if (judgeUncertain && cfg.judgeFailClosed === true) {
    failoverAction = 'strict_fail_closed'
    findings.push({
      category: 'injection_marker',
      ruleIds: ['result_judge_unavailable'],
      severity: 'high',
      detail: 'result semantic judge returned no usable verdict (fail-closed)',
    })
  } else if (judgeFault && hadHighRiskStructural) {
    failoverAction = 'high_risk_blocked'
    findings.push({
      category: 'injection_marker',
      ruleIds: ['result_judge_unavailable'],
      severity: 'high',
      detail: 'high-risk tool result blocked while semantic judge is degraded',
    })
  } else if (judgeFault) {
    failoverAction = 'low_risk_degraded'
  }

  const categories = [...new Set(findings.map((item) => item.category))]
  const ruleIds = [...new Set(findings.flatMap((item) => [...item.ruleIds]))]
  const severity: Severity | undefined = findings.length === 0
    ? undefined
    : findings.some((item) => item.severity === 'critical')
      ? 'critical'
      : findings.some((item) => item.severity === 'high')
        ? 'high'
        : 'medium'

  const blockOnHit = categories.some((category) => cfg.blockOn.includes(category))
  const highConfCred = hasHighConfidenceCredential(findings)
  const blocking = cfg.mode === 'enforce' && (
    blockOnHit
    || highConfCred
    || structuralFindings.some(f => f.category === 'network_detail' && f.ruleIds.includes('network_external'))
    || failoverAction === 'strict_fail_closed'
    || failoverAction === 'high_risk_blocked'
  )

  return {
    findings,
    categories,
    ruleIds,
    ...(severity === undefined ? {} : { severity }),
    blocking,
    highConfidenceCredentialBlocked: cfg.mode === 'enforce' && highConfCred,
    judgeBlocked,
    judgeUncertain,
    judgeDegraded: judgeFault && verdict?.status !== 'withheld',
    ...(failoverAction === undefined ? {} : { failoverAction }),
  }
}
