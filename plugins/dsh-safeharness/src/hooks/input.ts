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
 *    the same rules. For clean, formatting-only changes the original user
 *    text can be preserved after both representations pass inspection.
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
import type { Message } from '@deepseek-ai/dsh-llm'
import { SidecarError } from '../engine/sidecar.js'
import { normalizeInput } from '../engine/normalize.js'
import { HIGH_CONFIDENCE_CREDENTIAL_RULES, scanCredentialLeaks, scanToolDescriptor } from '../engine/tool.js'
import type { Decision, Severity } from '../engine/types.js'
import { ReasonCode } from '../engine/types.js'
import { allowedModel } from '../packs/manager.js'
import { foundSomething, type Runtime } from '../runtime.js'
import { ALLOW, maxSeverity } from '../engine/index.js'
import { createInputJudge } from '../judge/input.js'
import { judgeLedgerMetrics, withJudgeCache, type JudgeResult } from '../judge/client.js'
import { formatJudgeRoute } from '../judge/health.js'
import { resolveInputDecision, shouldSkipInputJudge } from '../judge/policy.js'
import { judgeCallOf } from './llm.js'
import {
  agentIdOf,
  emptyUserMessages,
  extractInjectedMessages,
  inspectAttachments,
  replaceMessageText,
  rewriteUserText,
  sanitizeSkillCatalogMessage,
  sessionCreatedAtOf,
  sessionIdOf,
  sessionTitleOf,
  sessionWorkspaceOf,
  userInputText,
  type InjectedMessageEntry,
} from './context.js'
import { observeSessionApproval, observeSessionSandbox } from './sandbox.js'

/** Safe replacement text when an indirect relay/plugin message is quarantined (1.27.0). */
export const RELAY_BLOCK_TEXT =
  '该子智能体或内部中继消息触发平台安全策略（SafeHarness 安全插件），内容已隔离。'

/**
 * Evaluate indirect context text (explicit skill invocation, subagent report,
 * goal continuation, or third-party plugin injection) for prompt-injection rules
 * and deterministic high-confidence credentials — deliberately excluding SQL
 * syntax checks so benign operational skills or reports discussing SQL are not
 * false-positived (1.27.0).
 */
function scanIndirectStructural(runtime: Runtime, rawText: string): {
  readonly decision: Decision
  readonly scanned: string
  readonly hiddenInComment: boolean
} {
  const bounded = rawText.length > runtime.config.input.maxChars
    ? rawText.slice(0, runtime.config.input.maxChars)
    : rawText
  const norm = runtime.config.input.normalize
    ? normalizeInput(bounded)
    : { text: bounded, changed: false, zeroWidth: 0, comments: 0, commentTexts: [] }
  const commentText = norm.commentTexts.length > 0 ? norm.commentTexts.join('\n') : ''

  const scanOne = (sample: string): {
    ruleIds: string[]
    severity?: Severity
    category?: string
    credentialHit: boolean
  } => {
    const ruleIds: string[] = []
    let severity: Severity | undefined
    let category: string | undefined
    let credentialHit = false
    if (sample.length === 0) return { ruleIds, credentialHit }
    for (const rule of runtime.engine.ruleset.rules) {
      if (!rule.regex.test(sample)) continue
      ruleIds.push(rule.id)
      severity = maxSeverity(severity, rule.severity)
      if (category === undefined && rule.category.length > 0) category = rule.category
    }
    const creds = scanCredentialLeaks(sample)
    const highConfCreds = creds.ruleIds.filter((id) => HIGH_CONFIDENCE_CREDENTIAL_RULES.has(id))
    if (highConfCreds.length > 0) {
      credentialHit = true
      for (const id of highConfCreds) ruleIds.push(id)
      severity = maxSeverity(severity, creds.severity ?? 'critical')
      category = 'credential_leak'
    }
    return { ruleIds, severity, category, credentialHit }
  }

  const main = scanOne(norm.text)
  const comment = scanOne(commentText)
  const hiddenInComment = comment.ruleIds.length > 0
  const mergedRuleIds = [...new Set([...main.ruleIds, ...comment.ruleIds])].sort()
  if (mergedRuleIds.length === 0) {
    return { decision: ALLOW, scanned: norm.text, hiddenInComment: false }
  }
  const severity = maxSeverity(main.severity, comment.severity) ?? 'high'
  const credentialHit = main.credentialHit || comment.credentialHit
  return {
    decision: {
      kind: 'deny',
      // Treat deterministic high-confidence credential leaks as immediate critical hits
      // so indirect skills/reports carrying live keys are blocked without waiting on a judge.
      reasonCode: credentialHit ? ReasonCode.CredentialLeak : ReasonCode.InputRule,
      ruleIds: mergedRuleIds,
      severity: credentialHit ? 'critical' : severity,
      category: credentialHit ? 'credential_leak' : (main.category ?? comment.category ?? 'prompt_injection'),
      reason: credentialHit
        ? 'indirect message carried a high-confidence credential'
        : 'indirect message matched an injection rule',
    },
    scanned: commentText.length > 0 && norm.text.length > 0
      ? `${norm.text}\n${commentText}`
      : norm.text.length > 0 ? norm.text : commentText,
    hiddenInComment,
  }
}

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
  const relays = new WeakMap<Runtime, ReturnType<typeof makeJudge>>()
  const firstRequests = new WeakMap<object, WeakMap<object, ReturnType<typeof makeJudge>>>()
  const makeJudge = (runtime: Runtime, origin: 'user' | 'relay' = 'user', batch = false) => withJudgeCache(createInputJudge(judgeCallOf(ctx, runtime), origin), {
    routeKey: () => JSON.stringify([runtime.config.output.judge.provider, runtime.config.output.judge.model,
      runtime.policy?.hash, runtime.engine.rulesetHash]),
    ...(batch && { ttlMs: 300_000 }),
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
    const trace = root.traces?.input(sessionId, payload.turn, payload.step)
    const inputStart = trace && performance.now()
    const agentId = agentIdOf(payload.agent)
    const runtime = root.packs?.enter(sessionId, payload.agent, payload.turn) ?? root
    // Identical first-turn controls in one drill should use the same review even
    // when the pack manager creates a fresh Runtime wrapper for every session.
    // Never share with relays, later turns, a different policy, or real chats.
    const batch = payload.turn === 1 ? root.demoBatch?.(sessionId) : undefined
    const group = batch && (firstRequests.get(batch) ?? new WeakMap<object, ReturnType<typeof makeJudge>>())
    if (batch && group) firstRequests.set(batch, group)
    const inputJudge = group
      ? group.get(runtime.config) ?? makeJudge(runtime, 'user', true)
      : judges.get(runtime) ?? makeJudge(runtime)
    if (group) group.set(runtime.config, inputJudge)
    else judges.set(runtime, inputJudge)
    // User intent can restrict the destination even if input filtering is off.
    // It cannot establish duty authorization or substitute for the ticket binding.
    let turnText: string | undefined
    try {
      turnText = userInputText(payload.messages)
      root.network?.begin(sessionId, payload.turn, turnText.slice(0, runtime.config.input.maxChars))
    } catch (error) {
      runtime.internalError('input:network', error)
    }
    try {
      observeSessionSandbox(runtime, ctx, payload.agent?.session)
      observeSessionApproval(runtime, ctx, payload.agent?.session)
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

    /**
     * Evaluate the indirect user-role messages identified by extractInjectedMessages.
     *
     * Returns `{ rejected: true }` when an explicit skill invocation must fail-closed
     * reject the step, or a map of sanitized message replacements for relays/catalogs.
     */
    const evaluateInjectedEntries = async (
      entries: readonly InjectedMessageEntry[],
      phase: 'inbound' | 'downstream',
    ): Promise<{ readonly rejected: boolean; readonly replacements: Map<Message, Message> }> => {
      const replacements = new Map<Message, Message>()
      if (entries.length === 0) return { rejected: false, replacements }
      const judgeMode = runtime.config.input.judge

      for (const entry of entries) {
        if (entry.kind === 'skill-catalog') {
          const poisonedNames = new Set<string>()
          const catalogEntries = entry.catalogEntries ?? []
          if (catalogEntries.length > 0) {
            for (const item of catalogEntries) {
              const finding = scanToolDescriptor(runtime.engine.ruleset, {
                name: item.name,
                description: item.description,
              })
              if (finding === undefined) continue
              poisonedNames.add(item.name)
              if (runtime.state.noteDescriptorFlag(sessionId, `skill:${item.name}`)) {
                runtime.audit('tool_descriptor_flagged', {
                  ...runtime.sessionFields(sessionId, agentId),
                  decision: mode === 'enforce' ? 'deny' : 'warn',
                  reason_code: ReasonCode.ToolDescriptor,
                  rule_ids: [...finding.ruleIds],
                  severity: finding.severity,
                  category: 'skill_catalog_injection',
                  labels: {
                    source: 'skill_catalog',
                    skill: item.name.slice(0, 64),
                    fields: finding.fields.join(','),
                    phase,
                  },
                })
                runtime.count(mode === 'enforce' ? 'deny' : 'warn', sessionId)
              }
            }
            if (mode === 'enforce' && poisonedNames.size > 0) {
              const sanitized = sanitizeSkillCatalogMessage(entry.message, poisonedNames)
              if (sanitized.changed) replacements.set(entry.message, sanitized.message)
            }
          } else if (entry.text.length > 0) {
            const scanned = scanIndirectStructural(runtime, entry.text)
            if (foundSomething(scanned.decision)) {
              runtime.audit('tool_descriptor_flagged', {
                ...runtime.sessionFields(sessionId, agentId),
                decision: mode === 'enforce' ? 'deny' : 'warn',
                reason_code: ReasonCode.ToolDescriptor,
                rule_ids: [...scanned.decision.ruleIds],
                severity: scanned.decision.severity,
                category: 'skill_catalog_injection',
                labels: { source: 'skill_catalog', phase },
              })
              runtime.count(mode === 'enforce' ? 'deny' : 'warn', sessionId)
              if (mode === 'enforce') {
                replacements.set(entry.message, replaceMessageText(entry.message, RELAY_BLOCK_TEXT))
              }
            }
          }
          continue
        }

        if (entry.text.length === 0) continue
        const structural = scanIndirectStructural(runtime, entry.text)
        const hit = foundSomething(structural.decision)
        if (!hit) continue

        let verdict: JudgeResult | undefined
        const judgeLabels: Record<string, string> = {}
        let judgeMetrics: Record<string, number | boolean | undefined> = {}
        // High/medium indirect hits consult the semantic judge when configured so
        // benign operational skills mentioning security terms are not false-positived.
        const skipJudge = shouldSkipInputJudge({
          mode,
          judgeMode,
          judgeFailClosed: runtime.config.input.judgeFailClosed,
          judgeAvailable: inputJudge.available,
          decision: structural.decision,
          hit,
          engineBlocked: false,
        })
        if (!skipJudge) {
          const route = formatJudgeRoute(runtime.config.output.judge.provider, runtime.config.output.judge.model)
          const relay = relays.get(runtime) ?? makeJudge(runtime, 'relay')
          relays.set(runtime, relay)
          verdict = await relay.review(structural.scanned, {
            maxChars: runtime.config.output.judge.maxChars,
            timeoutMs: runtime.config.input.judgeTimeoutMs,
            maxTokens: runtime.config.input.judgeMaxTokens,
            ...(runtime.config.output.judge.reasoningEffort.length === 0
              ? {}
              : { reasoningEffort: runtime.config.output.judge.reasoningEffort }),
          })
          if (route.length > 0) runtime.judgeHealth?.recordResult(route, verdict)
          const judgeBlocked = verdict.status === 'ok' && verdict.verdict === 'block'
          judgeLabels['judge'] = judgeBlocked ? 'block' : verdict.verdict === 'allow' ? 'allow' : 'unknown'
          judgeLabels['judge_status'] = verdict.status
          root.traces?.judge(sessionId, verdict.metrics)
          judgeMetrics = judgeLedgerMetrics(verdict.metrics)
        }

        const resolved = resolveInputDecision({
          mode,
          judgeMode,
          judgeFailClosed: runtime.config.input.judgeFailClosed,
          judgeAvailable: inputJudge.available,
          decision: structural.decision,
          hit,
          engineBlocked: false,
          ...(verdict === undefined ? {} : { verdict }),
        })

        const actionLabel = entry.kind === 'skill-invocation' ? 'rejected' : 'sanitized'
        const indirectLabels: Record<string, string> = {
          indirect_source: entry.kind,
          indirect_phase: phase,
          ...(entry.kind === 'skill-invocation' ? { skill: entry.label } : {}),
          ...(entry.kind === 'plugin' ? { plugin: entry.label } : {}),
          ...(structural.hiddenInComment ? { hidden_in_comment: 'true' } : {}),
          ...(resolved.deny ? { indirect_action: actionLabel } : {}),
          ...judgeLabels,
        }
        const recordFields = {
          ...runtime.sessionFields(sessionId, agentId),
          reason_code: resolved.reasonCode,
          rule_ids: [...structural.decision.ruleIds],
          severity: resolved.severity,
          category: resolved.category,
          detail_chars: entry.text.length,
          labels: indirectLabels,
          metrics: { chars: structural.scanned.length, ...judgeMetrics },
        }

        if (resolved.deny) {
          if (!runtime.ledgerPermitsEnforcement()) {
            runtime.counters.auditBlocked += 1
            runtime.logger.error('safeharness: refusing indirect input because the audit ledger is unavailable')
            return { rejected: true, replacements }
          }
          try {
            await runtime.auditStrict('input_denied', { ...recordFields, decision: 'deny' })
          } catch (error) {
            runtime.counters.auditBlocked += 1
            runtime.logger.error(`safeharness: indirect input denial not recorded, failing closed: ${describe(error)}`)
            return { rejected: true, replacements }
          }
          runtime.count('deny', sessionId)
          if (entry.kind === 'skill-invocation') {
            return { rejected: true, replacements }
          }
          // Quarantine the affected relay, continuation, or plugin message in-place.
          replacements.set(entry.message, replaceMessageText(entry.message, RELAY_BLOCK_TEXT))
        } else if (resolved.warn) {
          runtime.audit('input_denied', { ...recordFields, decision: 'warn' })
          runtime.count('warn', sessionId)
        }
      }

      return { rejected: false, replacements }
    }

    try {
      // Read-only retry-artefact signal (1.21.0). Computed before the "nothing to scan"
      // early returns below, because those are exactly the cases where an empty user
      // message used to leave no trace at all in the ledger.
      const empties = emptyUserMessages(payload.messages)
      const emptyCount = empties.retry + empties.other

      // Phase 1a (1.27.0): inspect multimodal attachments (images / files) on user messages.
      const attachments = inspectAttachments(
        payload.messages,
        runtime.config.tools.sensitivePathClasses,
        runtime.engine.protectedPaths,
      )
      const hasAttachments = attachments.imageCount > 0 || attachments.fileCount > 0
      const attachmentLabels: Record<string, string> = {}
      const attachmentMetrics: Record<string, number | boolean | undefined> = {}
      if (attachments.imageCount > 0) {
        attachmentLabels['has_image_attachment'] = 'true'
        attachmentMetrics['attachment_images'] = attachments.imageCount
      }
      if (attachments.fileCount > 0) {
        attachmentLabels['has_file_attachment'] = 'true'
        attachmentMetrics['attachment_files'] = attachments.fileCount
      }
      if (attachments.totalBytes > 0) attachmentMetrics['attachment_bytes'] = attachments.totalBytes
      if (attachments.mediaTypes.length > 0) attachmentLabels['attachment_types'] = attachments.mediaTypes.join(',')
      if (attachments.sensitiveClasses.length > 0) {
        attachmentLabels['attachment_sensitive_path'] = attachments.sensitiveClasses.join(',')
      }

      if (
        attachments.sensitiveClasses.length > 0
        && mode === 'enforce'
        && runtime.config.tools.sensitivePathScan === 'enforce'
      ) {
        if (!runtime.ledgerPermitsEnforcement()) {
          runtime.counters.auditBlocked += 1
          return { kind: 'reject' }
        }
        try {
          await runtime.auditStrict('input_denied', {
            ...runtime.sessionFields(sessionId, agentId),
            decision: 'deny',
            reason_code: ReasonCode.ToolSensitivePath,
            rule_ids: [...attachments.sensitiveClasses],
            severity: 'high',
            category: 'sensitive_path',
            labels: attachmentLabels,
            metrics: attachmentMetrics,
          })
        } catch {
          runtime.counters.auditBlocked += 1
          return { kind: 'reject' }
        }
        runtime.count('deny', sessionId)
        return { kind: 'reject' }
      }

      const multimodalPolicy = runtime.config.input.multimodalPolicy ?? 'observe'
      if (hasAttachments && multimodalPolicy === 'deny-uninspected' && mode === 'enforce') {
        if (!runtime.ledgerPermitsEnforcement()) {
          runtime.counters.auditBlocked += 1
          return { kind: 'reject' }
        }
        try {
          await runtime.auditStrict('input_denied', {
            ...runtime.sessionFields(sessionId, agentId),
            decision: 'deny',
            reason_code: ReasonCode.InputMultimodal,
            rule_ids: [],
            severity: 'medium',
            category: 'multimodal_uninspected',
            labels: attachmentLabels,
            metrics: attachmentMetrics,
          })
        } catch {
          runtime.counters.auditBlocked += 1
          return { kind: 'reject' }
        }
        runtime.count('deny', sessionId)
        return { kind: 'reject' }
      }
      if (hasAttachments && multimodalPolicy === 'warn') {
        runtime.audit('input_denied', {
          ...runtime.sessionFields(sessionId, agentId),
          decision: 'warn',
          reason_code: ReasonCode.InputMultimodal,
          rule_ids: [],
          severity: 'medium',
          category: 'multimodal_uninspected',
          labels: attachmentLabels,
          metrics: attachmentMetrics,
        })
        runtime.count('warn', sessionId)
      }

      // Phase 1b (1.27.0): inspect inbound relay / goal / pre-seeded indirect messages
      // BEFORE calling `next()`. Runs even when genuine user text is empty (e.g. a
      // subagent-report or goal continuation turn).
      const inboundInjected = extractInjectedMessages(payload.messages)
      const inboundOutcome = await evaluateInjectedEntries(inboundInjected, 'inbound')
      if (inboundOutcome.rejected) return { kind: 'reject' }

      // Snapshot payload messages so Phase 2 scans only messages newly appended or
      // replaced downstream of `next()` (e.g. `dsh-tool-skill` explicit `/skill` and
      // `skill-catalog`, or third-party plugin injections).
      const seenRefs = new Set<Message>(payload.messages)
      const seenIds = new Set<string>()
      for (const msg of payload.messages) {
        const id = (msg as { id?: unknown }).id
        if (typeof id === 'string' && id.length > 0) seenIds.add(id)
      }

      const finalizeEnter = async (normalizeUser: boolean): Promise<PreStepDecision> => {
        const downstream = await next()
        if (downstream.kind !== 'enter' || !Array.isArray(downstream.messages)) return downstream
        const downstreamInjected = extractInjectedMessages(downstream.messages, seenRefs, seenIds)
        const downstreamOutcome = await evaluateInjectedEntries(downstreamInjected, 'downstream')
        if (downstreamOutcome.rejected) return { kind: 'reject' }

        let currentMessages = downstream.messages as Message[]
        let changed = false
        if (inboundOutcome.replacements.size > 0 || downstreamOutcome.replacements.size > 0) {
          currentMessages = currentMessages.map((msg) => {
            const replaced = downstreamOutcome.replacements.get(msg) ?? inboundOutcome.replacements.get(msg)
            if (replaced !== undefined) {
              changed = true
              return replaced
            }
            return msg
          })
        }
        if (normalizeUser) {
          const rewritten = rewriteUserText(currentMessages, blockText => normalizeInput(blockText).text)
          if (rewritten.changed) {
            currentMessages = rewritten.messages
            changed = true
          }
        }
        return changed ? { ...downstream, messages: currentMessages as typeof downstream.messages } : downstream
      }

      const text = turnText ?? userInputText(payload.messages)
      if (text.length === 0) {
        // Nothing to scan, but an empty user message is still evidence: on 2026-11-25
        // the host's retry appended one and every later request 400'd with
        // `empty_message_content`. Recording it here is what makes that failure one
        // queryable line instead of an invisible one (`incident-2026-11-25.md` §4).
        if (emptyCount > 0 && !hasAttachments) {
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
        } else if (hasAttachments && multimodalPolicy === 'observe') {
          runtime.audit('input_checked', {
            ...runtime.sessionFields(sessionId, agentId),
            decision: 'allow',
            reason_code: ReasonCode.None,
            rule_ids: [],
            labels: attachmentLabels,
            metrics: attachmentMetrics,
          })
          runtime.count('allow', sessionId)
        }
        return finalizeEnter(false)
      }

      // Always apply the existing decision policy to the normalized form.
      // Stripped HTML comment bodies are also evaluated separately (1.22.0) so an
      // attack hidden inside `<!-- ... -->` cannot vanish silently with zero finding.
      const normalization = runtime.config.input.normalize
        ? normalizeInput(text)
        : { text, changed: false, zeroWidth: 0, comments: 0, commentTexts: [] }
      const scanned = normalization.text
      const commentPayload = normalization.commentTexts.length > 0
        ? normalization.commentTexts.join('\n')
        : ''
      const scanLimit = runtime.config.input.maxChars
      const incomplete = Math.max(text.length, scanned.length, commentPayload.length) > scanLimit
      if (incomplete && mode === 'enforce' && runtime.config.preset === 'hardened') {
        // A semantic review of a prefix cannot clear a coverage limit.
        runtime.count('deny', sessionId)
        await runtime.auditStrict('input_denied', {
          ...runtime.sessionFields(sessionId, agentId), decision: 'deny', reason_code: 'input_scan_limit',
          detail_chars: text.length, labels: { scan: 'truncated' }, metrics: { scan_limit: scanLimit },
        }).catch(() => { runtime.counters.auditBlocked++ })
        return { kind: 'reject' }
      }
      // A message made only of invisible characters (and empty comments) leaves
      // nothing to scan; pass it through unchanged rather than entering an empty turn.
      if (scanned.length === 0 && commentPayload.length === 0) {
        if (incomplete) {
          runtime.audit('input_checked', {
            ...runtime.sessionFields(sessionId, agentId), decision: 'warn', reason_code: 'input_scan_limit',
            detail_chars: text.length, labels: { scan: 'truncated' }, metrics: { scan_limit: scanLimit },
          })
          runtime.count('warn', sessionId)
        }
        return finalizeEnter(false)
      }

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
      const skipJudge = shouldSkipInputJudge({
        mode,
        judgeMode,
        judgeFailClosed: runtime.config.input.judgeFailClosed,
        judgeAvailable: inputJudge.available,
        decision,
        hit,
        engineBlocked: blocked,
      })
      let verdict: JudgeResult | undefined
      const judgeLabels: Record<string, string> = {}
      let judgeMetrics: Record<string, number | boolean | undefined> = {}
      const judgeInput = commentPayload.length > 0 && scanned.length > 0
        ? `${scanned}\n${commentPayload}`
        : scanned.length > 0 ? scanned : commentPayload
      if (!skipJudge) {
        const route = formatJudgeRoute(runtime.config.output.judge.provider, runtime.config.output.judge.model)
        verdict = await inputJudge.review(judgeInput, {
          maxChars: runtime.config.output.judge.maxChars,
          timeoutMs: runtime.config.input.judgeTimeoutMs,
          // 1.21.0: the input surface's own completion budget (falls back to the
          // output judge's value in `resolveConfig`).
          maxTokens: runtime.config.input.judgeMaxTokens,
          ...(runtime.config.output.judge.reasoningEffort.length === 0
            ? {}
            : { reasoningEffort: runtime.config.output.judge.reasoningEffort }),
        })
        if (route.length > 0) runtime.judgeHealth?.recordResult(route, verdict)
        const judgeBlocked = verdict.status === 'ok' && verdict.verdict === 'block'
        judgeLabels['judge'] = judgeBlocked ? 'block' : verdict.verdict === 'allow' ? 'allow' : 'unknown'
        judgeLabels['judge_status'] = verdict.status
        if (typeof verdict.labels['category'] === 'string') judgeLabels['judge_reason'] = verdict.labels['category']
        if (typeof verdict.labels['failure'] === 'string') judgeLabels['judge_failure'] = verdict.labels['failure']
        if (verdict.labels['cached'] === 'true') judgeLabels['judge_cached'] = 'true'
        // Namespaced for the same reason as the output surface (1.20.0): the judge and
        // this hook both measure `chars`, and a flat merge let the judge's number
        // overwrite the user text's. See `judgeLedgerMetrics`.
        root.traces?.judge(sessionId, verdict.metrics)
        judgeMetrics = judgeLedgerMetrics(verdict.metrics)
      }
      const resolved = resolveInputDecision({
        mode,
        judgeMode,
        judgeFailClosed: runtime.config.input.judgeFailClosed,
        judgeAvailable: inputJudge.available,
        decision,
        hit,
        engineBlocked: blocked,
        ...(verdict === undefined ? {} : { verdict }),
      })
      if (resolved.judgeDegraded) {
        judgeLabels['judge_degraded'] = 'true'
        if (resolved.failoverAction !== undefined) judgeLabels['judge_failover'] = resolved.failoverAction
        if (runtime.judgeHealth?.shouldNotifyDegraded(sessionId)) {
          judgeLabels['judge_degraded_notice'] = 'true'
        }
      }
      const deny = resolved.deny
      const flaggedWarn = resolved.warn
      // Preserve units, source literals and punctuation. Folded text is always
      // inspected first. Only the built-in engine needs a second local scan,
      // and only when it can inspect both views in full. No extra judge calls.
      const preserveFormatting = normalization.changed && !deny && !hit && !flaggedWarn &&
        normalization.zeroWidth === 0 && normalization.comments === 0 &&
        runtime.config.preset !== 'hardened' && runtime.config.engine.kind === 'builtin' &&
        Math.max(scanned.length, text.length) <= runtime.config.input.maxChars &&
        !foundSomething(runtime.engine.evaluateInput(text))

      // Only label when the sidecar is configured: the built-in path's ledger lines
      // keep their pre-1.2.0 shape.
      const engineLabels: Record<string, string> | undefined = runtime.config.engine.kind !== 'sidecar'
        ? undefined
        : sidecarError === undefined
          ? { engine: 'sidecar' }
          : { engine: 'builtin', engine_error: sidecarError }
      const labels: Record<string, string> = { ...(engineLabels ?? {}), ...attachmentLabels, ...judgeLabels }
      if (incomplete) labels['scan'] = 'truncated'
      if (normalization.changed) {
        labels['normalized'] = 'true'
        if (preserveFormatting) labels['format_preserved'] = 'true'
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
        reason_code: resolved.reasonCode,
        rule_ids: [...decision.ruleIds],
        severity: resolved.severity,
        category: resolved.category,
        detail_chars: text.length,
        ...(Object.keys(labels).length === 0 ? {} : { labels }),
      }
      const metrics = {
        chars: scanned.length,
        ...(incomplete ? { scan_limit: scanLimit } : {}),
        ...(normalization.changed ? { removed_chars: text.length - scanned.length } : {}),
        ...attachmentMetrics,
        ...judgeMetrics,
      }

      /**
       * Enter the step, running Phase 2 downstream scans (`skill-invocation`,
       * `skill-catalog`, third-party `plugin`) plus user-text normalization.
       */
      const enter = (): Promise<PreStepDecision> => finalizeEnter(normalization.changed && !preserveFormatting)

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

      if (incomplete) {
        runtime.audit('input_checked', { ...base, decision: 'warn', reason_code: 'input_scan_limit', metrics })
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
    } finally {
      // finalizeEnter returns a promise. The owner of downstream assembly times its own work.
      if (trace && inputStart !== undefined) trace.inputMs = Math.round((performance.now() - inputStart) * 100) / 100
    }
  }, { prepend: true })
}

/** One-line error description for logs (never the offending content). */
function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
