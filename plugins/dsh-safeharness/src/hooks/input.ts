/**
 * Input surface: `agent/pre-step` (§6.4, 1.11.0).
 *
 * Observed on every step; a hit denies only when `input.mode === 'enforce'`.
 * A denial closes the whole turn — the seam has no reason channel — so only
 * high-confidence structural rules are allowed to reach this surface, and the
 * model never learns which rule fired (generic wording only).
 *
 * Two capabilities ported from the Python core in 1.11.0:
 *
 *  * **Normalization + MODIFY** (`input.normalize`, default on): zero-width
 *    characters and HTML comments are removed and the text is NFKC-folded
 *    before matching, so `ig\u200bnore all rules` and full-width lookalikes hit
 *    the same rules. When the cleaned text was allowed, the step enters with the
 *    cleaned messages — the Python `InformPolicy` MODIFY outcome.
 *  * **Input semantic judge** (`input.judge`: off / flagged / always): one
 *    auxiliary model call on suspicious (or every) turns. `block` denies,
 *    `unknown` denies only when `input.judgeFailClosed` is set, which is the
 *    documented difference from the Python core's always-fail-closed UNCERTAIN.
 *
 * Optional Python engine (`engine.kind: 'sidecar'`, M5 T5.1): when the engine
 * exposes `evaluateInputAsync`, that path is used and a failure is handled by
 * preset — observe/balanced fall back to the built-in engine (recorded once per
 * cause), hardened denies. Fallback is never silent: the ledger labels the record
 * with `engine` and, on failure, `engine_error`.
 * @module
 */
import type { Context } from '@deepseek-ai/cordis'
import type { PreStepDecision } from '@deepseek-ai/dsh-agent'
import { SidecarError } from '../engine/sidecar.js'
import { normalizeInput } from '../engine/normalize.js'
import type { Decision } from '../engine/types.js'
import { ReasonCode } from '../engine/types.js'
import { allowedModel } from '../packs/manager.js'
import { foundSomething, type Runtime } from '../runtime.js'
import { maxSeverity } from '../engine/index.js'
import { createInputJudge } from '../judge/input.js'
import { judgeLedgerMetrics, withJudgeCache } from '../judge/client.js'
import { judgeCallOf } from './llm.js'
import {
  agentIdOf, emptyUserMessages, rewriteUserText, sessionCreatedAtOf, sessionIdOf, sessionTitleOf, sessionWorkspaceOf, userInputText,
} from './context.js'
import { observeSessionSandbox } from './sandbox.js'

/** Decision used when the hardened preset cannot get input judged at all. */
const ENGINE_UNAVAILABLE_DECISION: Decision = {
  kind: 'deny',
  reasonCode: ReasonCode.InputEngineUnavailable,
  ruleIds: [],
  reason: 'the input engine is unavailable',
}

/**
 * Install the input guard listener.
 *
 * @param ctx - plugin context; the listener is disposed with the plugin fiber.
 * @param runtime - shared engine/ledger/state.
 */
export function installInputHook(ctx: Context, runtime: Runtime): void {
  /** Failure codes already reported; one ledger line per distinct cause, not per turn. */
  const reported = new Set<string>()
  /** Input judge handle; route is read per call and `ok` verdicts are cached briefly by digest. */
  const root = runtime
  const judges = new WeakMap<Runtime, ReturnType<typeof makeJudge>>()
  const makeJudge = (runtime:Runtime) => withJudgeCache(createInputJudge(judgeCallOf(ctx, runtime)), {
    routeKey: () => `${runtime.config.output.judge.provider}/${runtime.config.output.judge.model}`,
  })

  /** Record one engine failure (first occurrence per code) without any content. */
  const reportEngineFailure = (code: string): void => {
    runtime.counters.internalErrors += 1
    if (reported.has(code)) return
    reported.add(code)
    runtime.logger.error(`safeharness: input engine unavailable (${code}); see posture`)
    runtime.audit('error', {
      decision: 'warn',
      reason_code: ReasonCode.InputEngineUnavailable,
      labels: { engine: 'sidecar', engine_error: code },
      preset: runtime.config.preset,
    })
  }

  /**
   * Ask the configured engine for a decision.
   *
   * @returns the decision plus whether enforcement must proceed even in `warn`
   *   mode (hardened + unavailable engine) and the sidecar failure code, if any.
   */
  const evaluate = async (runtime: Runtime, text: string): Promise<{ decision: Decision; blocked: boolean; sidecarError?: string }> => {
    const evaluateAsync = runtime.engine.evaluateInputAsync
    if (typeof evaluateAsync !== 'function') {
      return { decision: runtime.engine.evaluateInput(text), blocked: false }
    }
    try {
      return { decision: await evaluateAsync.call(runtime.engine, text), blocked: false }
    } catch (error) {
      const code = error instanceof SidecarError ? error.code : 'sidecar_error'
      reportEngineFailure(code)
      if (runtime.config.preset === 'hardened') {
        // Fail-closed: an engine that cannot judge must never become "allow".
        return { decision: ENGINE_UNAVAILABLE_DECISION, blocked: true, sidecarError: code }
      }
      // observe/balanced: the built-in engine is always available, so keep
      // inspecting rather than dropping the control entirely.
      return { decision: runtime.engine.evaluateInput(text), blocked: false, sidecarError: code }
    }
  }

  ctx.on('agent/pre-step', async (payload, next): Promise<PreStepDecision> => {
    const sessionId = sessionIdOf(payload.agent)
    const agentId = agentIdOf(payload.agent)
    const runtime = root.packs?.enter(sessionId, payload.agent, payload.turn) ?? root
    const inputJudge = judges.get(runtime) ?? makeJudge(runtime)
    judges.set(runtime, inputJudge)
    // Posture must answer for the sessions that actually run, and this is the
    // first seam of every turn: resolve the session's sandbox mode here once, so
    // a conversation that starts after the plugin loaded is still counted.
    try {
      observeSessionSandbox(runtime, ctx, payload.agent?.session)
    } catch (error) {
      runtime.internalError('input:sandbox', error)
    }
    // Runs before the mode gate: the panel's session view should know a
    // conversation's project even when the input guard is off.
    runtime.state.describe(sessionId, {
      workspace: sessionWorkspaceOf(payload.agent),
      createdAt: sessionCreatedAtOf(payload.agent),
      title: sessionTitleOf(ctx, payload.agent),
    })

    // Turn accounting for the advisory budget guard (T3.5): `agent/pre-step` is the
    // only seam that reports the agent loop's own turn number, so the model-stream
    // hook can reset its counters at the right boundary. Runs even when the input
    // guard is off — the budget is a separate, independently configured control.
    try {
      runtime.budget.beginTurn(sessionId, typeof payload.turn === 'number' ? payload.turn : 0)
    } catch (error) {
      runtime.internalError('input:budget', error)
    }

    const selection = (payload as { modelSelection?: { provider?: string; model?: string } }).modelSelection
    const budget = runtime.budget.snapshot(sessionId)
    const code = runtime.policy?.error ? 'pack_unavailable'
      : !allowedModel(runtime, selection) ? 'model_not_allowed'
      : runtime.policy?.enforceBudget && budget.limit > 0 && budget.used >= budget.limit ? 'budget_enforced'
      : runtime.policy && !runtime.ledgerPermitsEnforcement() ? 'pack_audit_unavailable' : ''
    if (code) {
      runtime.count('deny', sessionId)
      await runtime.auditStrict('input_denied', { ...runtime.sessionFields(sessionId,agentId),
        decision: 'deny', reason_code: code }).catch(() => { runtime.counters.auditBlocked++ })
      return { kind: 'reject' }
    }
    const mode = runtime.config.input.mode
    if (mode === 'off') return next()

    try {
      // Read-only retry-artefact signal (1.21.0). Computed before the "nothing to scan"
      // early returns below, because those are exactly the cases where an empty user
      // message used to leave no trace at all in the ledger.
      const empties = emptyUserMessages(payload.messages)
      const emptyCount = empties.retry + empties.other

      const text = userInputText(payload.messages)
      if (text.length === 0) {
        // Nothing to scan, but an empty user message is still evidence: on 2026-11-25
        // the host's retry appended one and every later request 400'd with
        // `empty_message_content`. Recording it here is what makes that failure one
        // queryable line instead of an invisible one (`incident-2026-11-25.md` §4).
        if (emptyCount > 0) {
          runtime.audit('invariant_probe', {
            ...runtime.sessionFields(sessionId, agentId),
            decision: 'warn',
            reason_code: 'empty_user_message',
            labels: {
              state: 'empty_user_message',
              ...(empties.retry > 0 ? { empty_user_retry: String(empties.retry) } : {}),
              ...(empties.other > 0 ? { empty_user_other: String(empties.other) } : {}),
            },
            metrics: { empty_user_messages: emptyCount },
          })
          runtime.count('warn', sessionId)
        }
        return next()
      }

      // Normalization is a precondition, not a finding: the same rules run on the
      // cleaned text, and a changed-allowed step enters with the cleaned messages.
      // Stripped HTML comment bodies are also evaluated separately (1.22.0) so an
      // attack hidden inside `<!-- ... -->` cannot vanish silently with zero finding.
      const normalization = runtime.config.input.normalize
        ? normalizeInput(text)
        : { text, changed: false, zeroWidth: 0, comments: 0, commentTexts: [] }
      const scanned = normalization.text
      const commentPayload = normalization.commentTexts.length > 0
        ? normalization.commentTexts.join('\n')
        : ''
      // A message made only of invisible characters (and empty comments) leaves
      // nothing to scan; pass it through unchanged rather than entering an empty turn.
      if (scanned.length === 0 && commentPayload.length === 0) return next()

      const primary = scanned.length > 0
        ? await evaluate(runtime, scanned)
        : { decision: { kind: 'allow' as const, reasonCode: ReasonCode.None, ruleIds: [] }, blocked: false }
      let decision = primary.decision
      let blocked = primary.blocked
      let sidecarError = primary.sidecarError
      let hiddenInComment = false
      if (commentPayload.length > 0) {
        const commentEval = await evaluate(runtime, commentPayload)
        if (commentEval.blocked) blocked = true
        if (sidecarError === undefined && commentEval.sidecarError !== undefined) {
          sidecarError = commentEval.sidecarError
        }
        if (foundSomething(commentEval.decision)) {
          hiddenInComment = true
          if (!foundSomething(decision)) {
            decision = commentEval.decision
          } else {
            const mergedIds = [...new Set([...decision.ruleIds, ...commentEval.decision.ruleIds])].sort()
            const highest = maxSeverity(decision.severity, commentEval.decision.severity)
            const commentWins = highest !== decision.severity
            decision = {
              ...decision,
              ruleIds: mergedIds,
              severity: highest,
              reasonCode: decision.reasonCode === ReasonCode.InputSql || commentEval.decision.reasonCode === ReasonCode.InputSql
                ? ReasonCode.InputSql
                : commentWins ? commentEval.decision.reasonCode : decision.reasonCode,
              category: commentWins ? commentEval.decision.category : decision.category,
            }
          }
        }
      }
      const hit = foundSomething(decision)
      const judgeMode = runtime.config.input.judge
      // 1.22.0: Honour `input.mode` and let `input.judge: flagged` actually execute.
      // Critical rules and dangerous SQL deny immediately without spending a judge call;
      // lower-severity hits also deny immediately when no judge is configured/available
      // (fail-safe), or pass to the semantic judge when `flagged`/`always` is active so
      // semantic review can confirm true abuse and soften false-positive phrase hits.
      const structuralImmediate = hit && (
        blocked
        || decision.severity === 'critical'
        || decision.reasonCode === ReasonCode.InputSql
        || judgeMode === 'off'
        || !inputJudge.available
      )
      const wouldDeny = blocked || (mode === 'enforce' && structuralImmediate)

      const judgeEligible = inputJudge.available
        && !wouldDeny
        && (judgeMode === 'always' || (judgeMode === 'flagged' && hit))
      let judged = false
      let judgeBlocked = false
      let judgeUncertain = false
      const judgeLabels: Record<string, string> = {}
      let judgeMetrics: Record<string, number | boolean | undefined> = {}
      const judgeInput = commentPayload.length > 0 && scanned.length > 0
        ? `${scanned}\n${commentPayload}`
        : scanned.length > 0 ? scanned : commentPayload
      if (judgeEligible) {
        const verdict = await inputJudge.review(judgeInput, {
          maxChars: runtime.config.output.judge.maxChars,
          timeoutMs: runtime.config.input.judgeTimeoutMs,
          // 1.21.0: the input surface's own completion budget (falls back to the
          // output judge's value in `resolveConfig`).
          maxTokens: runtime.config.input.judgeMaxTokens,
          ...(runtime.config.output.judge.reasoningEffort.length === 0
            ? {}
            : { reasoningEffort: runtime.config.output.judge.reasoningEffort }),
        })
        judged = true
        judgeBlocked = verdict.status === 'ok' && verdict.verdict === 'block'
        judgeUncertain = !(verdict.status === 'ok' && (verdict.verdict === 'allow' || verdict.verdict === 'block'))
        judgeLabels['judge'] = judgeBlocked ? 'block' : verdict.verdict === 'allow' ? 'allow' : 'unknown'
        judgeLabels['judge_status'] = verdict.status
        if (typeof verdict.labels['category'] === 'string') judgeLabels['judge_reason'] = verdict.labels['category']
        if (verdict.labels['cached'] === 'true') judgeLabels['judge_cached'] = 'true'
        // Namespaced for the same reason as the output surface (1.20.0): the judge and
        // this hook both measure `chars`, and a flat merge let the judge's number
        // overwrite the user text's. See `judgeLedgerMetrics`.
        judgeMetrics = judgeLedgerMetrics(verdict.metrics)
      }
      const uncertainDeny = judged && judgeUncertain && runtime.config.input.judgeFailClosed
      const judgeWantsDeny = judgeBlocked || uncertainDeny
      // `mode: 'warn'` records judge hits as warnings instead of silently rejecting the turn.
      const deny = blocked || (mode === 'enforce' && (wouldDeny || judgeWantsDeny))
      const flaggedWarn = !deny && (hit || judgeWantsDeny)

      // Only label when the sidecar is configured: the built-in path's ledger lines
      // keep their pre-1.2.0 shape.
      const engineLabels: Record<string, string> | undefined = runtime.config.engine.kind !== 'sidecar'
        ? undefined
        : sidecarError === undefined
          ? { engine: 'sidecar' }
          : { engine: 'builtin', engine_error: sidecarError }
      const labels: Record<string, string> = { ...(engineLabels ?? {}), ...judgeLabels }
      if (normalization.changed) {
        labels['normalized'] = 'true'
        if (normalization.zeroWidth > 0) labels['zero_width'] = 'removed'
        if (normalization.comments > 0) labels['html_comment'] = 'removed'
      }
      if (hiddenInComment) labels['hidden_in_comment'] = 'true'
      if (emptyCount > 0) {
        // The turn had real text AND a stale empty user message: this is the shape that
        // made a poisoned session look perfectly normal until the provider answered 400.
        labels['empty_user_message'] = String(emptyCount)
        if (empties.retry > 0) labels['empty_user_retry'] = String(empties.retry)
      }
      const base = {
        ...runtime.sessionFields(sessionId, agentId),
        reason_code: judgeBlocked
          ? ReasonCode.InputJudgeBlocked
          : uncertainDeny
            ? ReasonCode.InputJudgeUnavailable
            : decision.reasonCode,
        rule_ids: [...decision.ruleIds],
        severity: judgeBlocked || uncertainDeny ? 'high' : decision.severity,
        category: judgeBlocked || uncertainDeny ? 'prompt_injection' : decision.category,
        detail_chars: text.length,
        ...(Object.keys(labels).length === 0 ? {} : { labels }),
      }
      const metrics = {
        chars: scanned.length,
        ...(normalization.changed ? { removed_chars: text.length - scanned.length } : {}),
        ...judgeMetrics,
      }

      /**
       * Enter the step, rewriting the user text when normalization changed it.
       *
       * The downstream decision is honoured first: a later listener may reject or
       * replace messages, and MODIFY must never turn a rejection into an enter.
       */
      const enter = async (): Promise<PreStepDecision> => {
        const downstream = await next()
        if (!normalization.changed || downstream.kind !== 'enter') return downstream
        const rewritten = rewriteUserText(downstream.messages, blockText => normalizeInput(blockText).text)
        return rewritten.changed ? { ...downstream, messages: rewritten.messages } : downstream
      }

      if (deny) {
        // Evidence first: an enforcement decision that cannot be recorded is not
        // taken (§7 "账本不可写 → deny").
        if (!runtime.ledgerPermitsEnforcement()) {
          runtime.counters.auditBlocked += 1
          runtime.logger.error('safeharness: refusing input because the audit ledger is unavailable')
          return { kind: 'reject' }
        }
        try {
          await runtime.auditStrict('input_denied', { ...base, decision: 'deny', metrics })
        } catch (error) {
          runtime.counters.auditBlocked += 1
          runtime.logger.error(`safeharness: input denial not recorded, failing closed: ${describe(error)}`)
          return { kind: 'reject' }
        }
        runtime.count('deny', sessionId)
        return { kind: 'reject' }
      }

      if (flaggedWarn) {
        // warn / observe (or a high/medium hit cleared to safe by the semantic judge):
        // record and continue without revealing guard details in conversation.
        runtime.audit('input_denied', { ...base, decision: 'warn', metrics })
        runtime.count('warn', sessionId)
        return enter()
      }

      runtime.audit('input_checked', { ...base, decision: 'allow', metrics })
      runtime.count('allow', sessionId)
      return enter()
    } catch (error) {
      // Observation surfaces survive their own bugs; an enforcing input guard
      // fails closed instead (§7 total principle).
      runtime.internalError('input', error)
      if (mode === 'enforce') return { kind: 'reject' }
      return next()
    }
  }, { prepend: true })
}

/** One-line error description for logs (never the offending content). */
function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
