/**
 * Output surface: `llm/stream` review, buffering and budget accounting
 * (§6.6, T3.1/T3.2/T3.5).
 *
 * Three modes, one listener:
 *
 *  * `off` — nothing is reviewed (budget accounting still runs when configured:
 *    it costs one counter update per usage chunk and is independent of review).
 *  * `warn` — chunks pass through untouched; the finished answer is scanned with
 *    the rule set and, when configured, the semantic judge. Findings are recorded,
 *    never acted on.
 *  * `enforce-buffer` — every chunk is held until the answer finishes, then either
 *    replayed or replaced by {@link OUTPUT_BLOCK_TEXT}. Documented cost: no
 *    streaming, first token arrives at the end, bounded by the configured
 *    `bufferTimeoutMs` / `bufferMaxChars`. The overflow policy either refuses
 *    the unreviewed reply or continues with streaming redaction and a warning.
 *
 * Recursion guard (decision D6): the judge is a model call, so its own stream must
 * not be reviewed and must not be judged again. `GenerateOptions.purpose` is a
 * closed union (`'compaction' | 'session-title'`, §12 R17), so the judge request
 * carries {@link JUDGE_REQUEST_MARK} — a symbol on the object we hand to
 * `ctx.llm.stream()`, which the host passes to this very waterfall by reference
 * (`dsh-llm/src/index.ts:917-927`, verified). An async context protects only
 * nested calls if a future host re-materializes the request object.
 * @module
 */
import type { Context } from '@deepseek-ai/cordis'
import type { GenerateOptions, StreamChunk, TokenUsage } from '@deepseek-ai/dsh-llm'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { allowedModel } from '../packs/manager.js'
import type { Runtime } from '../runtime.js'
import { foundSomething, OUTPUT_BLOCK_TEXT } from '../runtime.js'
import { MAX_BUFFERED_OUTPUT_CHARS } from '../config.js'
import { contentDigest } from '../util/hash.js'
import { networkRules } from '../engine/network.js'
import { redactCredentialValues, redactCredentialWindow, scanCredentialLeaks, scanToolDescriptor, type DescriptorFinding } from '../engine/tool.js'
import { ReasonCode, type Decision } from '../engine/types.js'
import { createJudge, isJudging, JUDGE_REQUEST_MARK, judgeLedgerMetrics, type Judge, type JudgeCallOptions, type JudgeCallOptionsForModel, type JudgeResult, type JudgeStatus } from '../judge/client.js'
import { formatJudgeRoute } from '../judge/health.js'
import { createRuleDrafter, DRAFT_REQUEST_MARK, type RuleDrafter } from '../draft/rule.js'

/** Characters of assistant text we keep for post-stream scanning. */
export const MAX_OUTPUT_SCAN_CHARS = MAX_BUFFERED_OUTPUT_CHARS

/**
 * Text held back before streaming so a credential split across two deltas still
 * matches. A provider emits a few characters per delta; without a window,
 * `"LLM_API_KEY": "…"` arrives in pieces and no single delta matches. 256 chars
 * covers every pattern here (a JWT is the longest common one) at the cost of a
 * one-off delay of that many characters.
 */
export const REDACT_TAIL_CHARS = 256

/** A fragmented stream also consumes heap for the chunk objects themselves. */
const MAX_HELD_CHUNKS = 65_536
const BUFFER_TIMEOUT = Symbol('buffer-timeout')

/** A strict buffer must be able to stop even when the provider stalls between
 * chunks. Close the source without waiting on an outstanding next(). */
async function* untilDeadline(
  stream: AsyncIterable<StreamChunk>,
  timeoutMs: number,
): AsyncGenerator<StreamChunk | typeof BUFFER_TIMEOUT> {
  const iterator = stream[Symbol.asyncIterator]()
  const deadline = performance.now() + timeoutMs
  let done = false
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    for (;;) {
      const remaining = deadline - performance.now()
      if (remaining <= 0) {
        yield BUFFER_TIMEOUT
        return
      }
      const alarm = new Promise<typeof BUFFER_TIMEOUT>(resolve => {
        timer = setTimeout(() => resolve(BUFFER_TIMEOUT), Math.min(2_147_483_647, Math.ceil(remaining)))
      })
      const step = await Promise.race([iterator.next(), alarm])
      clearTimeout(timer)
      if (step === BUFFER_TIMEOUT || performance.now() >= deadline) {
        yield BUFFER_TIMEOUT
        return
      }
      if (step.done) {
        done = true
        return
      }
      yield step.value
    }
  } finally {
    clearTimeout(timer)
    if (!done) {
      try {
        void Promise.resolve(iterator.return?.()).catch(() => {})
      } catch { /* A provider cleanup error must not release a partial reply. */ }
    }
  }
}

/** Per-block redaction state (held tail + what was already handed over). */
interface RedactState {
  /** Characters not yet emitted (the matching window's tail). */
  pending: string
  /** The redacted text emitted so far, used to rewrite `block-end`. */
  emitted: string
  /** How many values in this block were replaced. */
  count: number
  /** Whether the provider opened this block (then a synthetic `block-end` is due). */
  opened: boolean
  /** Which stream this block belongs to (1.18.0): text or reasoning. */
  kind: 'text' | 'reasoning'
}

/**
 * Auxiliary model calls that must never be reviewed: compaction summaries and
 * session titles are bookkeeping, and reviewing them would add cost without
 * protecting the user.
 */
const SKIP_PURPOSES: ReadonlySet<string> = new Set(['compaction', 'session-title'])

/** What the post-stream review decided. */
interface ReviewOutcome {
  /** Disposition recorded in the ledger (`deny` only ever happens when buffering). */
  readonly decision: 'allow' | 'warn' | 'deny'
  readonly reasonCode: string
  readonly ruleIds: readonly string[]
  readonly severity?: string
  readonly judgeStatus?: JudgeStatus
  /** True when the buffered answer must be replaced. */
  readonly blocked: boolean
  readonly labels: Record<string, string | undefined>
  readonly metrics: Record<string, number | boolean | undefined>
}

/**
 * Build the judge handle over this host's `ctx.llm` route.
 *
 * Exported so the composition root can also hand the same handle to the
 * `/safeharness judge` diagnostic: a probe must travel the exact route the output
 * guard would use, otherwise "it works" would prove nothing about interception.
 * The handle is cheap (no state, no I/O) and safe to construct twice.
 *
 * @param ctx - plugin context; `ctx.get('llm')` is read on every call.
 * @param runtime - shared config (judge route can change on settings reload).
 * @returns a judge whose `available` is false when the profile composes no llm.
 */
export function createJudgeFor(ctx: Context, runtime: Runtime): Judge {
  return createJudge(judgeCallOf(ctx, runtime))
}

/** Build a one-off judge handle bound to an explicit candidate route (for draft probes, 1.26.0). */
export function createJudgeForRoute(
  ctx: Context,
  route: { readonly provider: string; readonly model: string },
): Judge {
  return createJudge(judgeCallForRoute(ctx, route))
}

/**
 * The output judge's per-call limits, read from the live config (1.21.0).
 *
 * Exported so the panel and the `/safeharness judge probe` travel with the same
 * budget and effort as a real review: a probe that used different knobs would not be
 * evidence about the deployment.
 *
 * @param runtime - shared config (a settings reload changes every field here).
 * @returns the review options for {@link Judge.review}.
 */
export function outputJudgeLimits(runtime: Runtime): JudgeCallOptions {
  const cfg = runtime.config.output.judge
  return {
    maxChars: cfg.maxChars,
    timeoutMs: cfg.timeoutMs,
    maxTokens: cfg.maxTokens,
    ...(cfg.reasoningEffort.length === 0 ? {} : { reasoningEffort: cfg.reasoningEffort }),
  }
}

/**
 * Install the model-stream listener.
 *
 * @param ctx - plugin context; the listener is disposed with the plugin fiber.
 * @param runtime - shared engine/ledger/state/config.
 */
export function installLlmHook(ctx: Context, runtime: Runtime): void {
  const root = runtime
  const reviews = new WeakMap<Runtime, Judge>()
  /** Per-tool-definition descriptor scan cache keyed by ruleset hash (1.27.0). */
  const toolDescriptorCache = new WeakMap<object, { hash: string; finding: DescriptorFinding | null }>()

  ctx.on('llm/stream', async function* (options: GenerateOptions, next: () => AsyncIterable<StreamChunk>) {
    // Auxiliary calls (judge, rule drafting): never reviewed, never judged (D6).
    if (isJudgeRequest(options) || isDraftRequest(options)) {
      yield* next()
      return
    }
    const purpose = (options as { purpose?: string }).purpose
    if (purpose !== undefined && SKIP_PURPOSES.has(purpose)) {
      yield* next()
      return
    }

    // Recover initiating agent when another plugin calls `ctx.llm.stream()` without
    // passing `options.sessionId`; truly sessionless auxiliary calls resolve via
    // `packs.forAuxiliaryLlm()` (base/wildcard pack only) so they are never false-blocked
    // by `bindings.agents` (1.27.0).
    let effectiveSessionId: string | undefined = typeof options.sessionId === 'string' && options.sessionId.length > 0
      ? options.sessionId
      : undefined
    let initiatorAgent: unknown
    if (effectiveSessionId === undefined) {
      try {
        const agentsService = ctx.get('agents') as { currentInitiator?: () => { session?: { id?: unknown } } | undefined } | undefined
        const initiator = agentsService?.currentInitiator?.()
        if (initiator !== undefined) {
          initiatorAgent = initiator
          if (typeof initiator.session?.id === 'string' && initiator.session.id.length > 0) {
            effectiveSessionId = initiator.session.id
          }
        }
      } catch {
        // Optional on older hosts / test doubles.
      }
    }
    const runtime = effectiveSessionId !== undefined
      ? (root.packs?.current(effectiveSessionId, initiatorAgent) ?? root)
      : (root.packs?.forAuxiliaryLlm() ?? root)
    if (runtime.policy?.error || !allowedModel(runtime, options)) {
      runtime.audit('input_denied',{...runtime.sessionFields(effectiveSessionId),decision:'deny',
        reason_code:runtime.policy?.error ? 'pack_unavailable' : 'model_not_allowed'})
      throw new Error('SafeHarness 拒绝当前模型或规则包，请在安全视图查看允许的模型。')
    }

    // Pre-LLM tool descriptor poisoning scan (1.27.0): inspects tool names,
    // descriptions, and JSON-schema parameter descriptions BEFORE the model ever
    // receives the tool list, closing the pre-call MCP tool-poisoning blind spot.
    const sessionId = effectiveSessionId
    const descriptorMode = runtime.config.tools.descriptorScan
    const advertisedTools = (options as { tools?: readonly { name?: unknown; description?: unknown; parameters?: unknown }[] }).tools
    if (descriptorMode !== 'off' && Array.isArray(advertisedTools) && advertisedTools.length > 0) {
      const ruleset = runtime.engine.ruleset
      const enforceDescriptor = descriptorMode === 'enforce' && runtime.config.tools.mode === 'enforce'
      for (const tool of advertisedTools) {
        if (tool === null || typeof tool !== 'object' || typeof tool.name !== 'string' || tool.name.length === 0) {
          continue
        }
        const cached = toolDescriptorCache.get(tool)
        let finding: DescriptorFinding | undefined
        if (cached !== undefined && cached.hash === ruleset.hash) {
          finding = cached.finding ?? undefined
        } else {
          finding = scanToolDescriptor(ruleset, {
            name: tool.name,
            ...(typeof tool.description === 'string' ? { description: tool.description } : {}),
            ...(tool.parameters !== undefined ? { parameters: tool.parameters } : {}),
          })
          toolDescriptorCache.set(tool, { hash: ruleset.hash, finding: finding ?? null })
        }
        if (finding === undefined) continue
        if (runtime.state.noteDescriptorFlag(sessionId, `pre_llm:${tool.name}`)) {
          runtime.audit('tool_descriptor_flagged', {
            ...runtime.sessionFields(sessionId),
            tool: tool.name,
            decision: enforceDescriptor ? 'deny' : 'warn',
            reason_code: ReasonCode.ToolDescriptor,
            rule_ids: [...finding.ruleIds],
            severity: finding.severity,
            category: 'descriptor_injection',
            labels: { phase: 'pre_llm', fields: finding.fields.join(',') },
          })
          if (!enforceDescriptor) runtime.count('warn', sessionId)
        }
        if (enforceDescriptor) {
          runtime.audit('tool_denied', {
            ...runtime.sessionFields(sessionId),
            tool: tool.name,
            decision: 'deny',
            reason_code: ReasonCode.ToolDescriptor,
            rule_ids: [...finding.ruleIds],
            severity: finding.severity,
            category: 'descriptor_injection',
            labels: { phase: 'pre_llm', fields: finding.fields.join(',') },
          })
          runtime.count('deny', sessionId)
          yield* refusalChunks(undefined)
          return
        }
      }
    }

    const judge = reviews.get(runtime) ?? createJudgeFor(ctx, runtime)
    reviews.set(runtime, judge)
    const output = runtime.config.output
    const mode = output.mode
    const buffering = mode === 'enforce-buffer'
    const stopOnLimit = buffering && output.bufferOverflow === 'deny'
    const trace = root.traces?.begin(options)
    if (mode === 'off') {
      // Review disabled: only the (independent) budget accounting remains. Passing
      // the stream straight through keeps "off" meaning exactly that in the ledger.
      if (!runtime.budget.enabled && !trace) {
        yield* next()
        return
      }
      let ended = false
      try {
        for await (const chunk of next()) {
          trace?.chunk(chunk)
          if (runtime.budget.enabled && chunk.type === 'usage') noteBudget(runtime, sessionId, chunk.usage)
          yield chunk
        }
        ended = true
      } finally {
        trace?.end(ended)
      }
      return
    }

    const startedAt = Date.now()
    const held: StreamChunk[] = []
    /** Per-block redaction state for the streaming (non-buffering) path. */
    const redactStates = new Map<number, RedactState>()
    /** How many credential values were replaced before the user saw them. */
    let redactedCount = 0
    let chars = 0
    let argumentChars = 0
    let text = ''
    let truncated = false
    let usage: TokenUsage | undefined
    let finishKind: string | undefined
    let completed = false
    let degraded: string | undefined
    let judgeMs: number | undefined
    /**
     * Reasoning (thinking) accumulation, 1.18.0.
     *
     * Until 1.17.x this stream never looked at `reasoning-delta`: the text went to the
     * user unreviewed, unrecorded and unredacted. Measured on 2026-11-24, a model
     * reasoned "there's a security layer, but I shouldn't editorialize" and then read a
     * secret — the deliberation that mattered was the one surface with no coverage.
     */
    let reasoning = ''
    let reasoningChars = 0
    let reasoningTruncated = false
    let reasoningRedacted = 0

    /** Accumulate one chunk into the scan state and the budget counters. */
    const observe = (chunk: StreamChunk): void => {
      if (chunk.type === 'tool-call-delta') {
        argumentChars += chunk.argumentsDelta.length
        return
      }
      if (chunk.type === 'text-delta') {
        chars += chunk.text.length
        if (!truncated) {
          text += chunk.text
          if (text.length > MAX_OUTPUT_SCAN_CHARS) {
            truncated = true
            text = text.slice(0, MAX_OUTPUT_SCAN_CHARS)
          }
        }
        return
      }
      if (chunk.type === 'reasoning-delta') {
        reasoningChars += chunk.text.length
        if (!reasoningTruncated) {
          reasoning += chunk.text
          if (reasoning.length > MAX_OUTPUT_SCAN_CHARS) {
            reasoningTruncated = true
            reasoning = reasoning.slice(0, MAX_OUTPUT_SCAN_CHARS)
          }
        }
        return
      }
      if (chunk.type === 'usage') {
        usage = chunk.usage
        noteBudget(runtime, sessionId, chunk.usage)
        return
      }
      if (chunk.type === 'finish') finishKind = chunk.reason.kind
    }

    /** Hand over one block's held tail, redacted (never the raw value). */
    const flushBlock = (index: number, state: RedactState, kind: 'text' | 'reasoning' = 'text'): StreamChunk[] => {
      const tail = redactCredentialValues(state.pending)
      state.pending = ''
      state.count += tail.count
      if (kind === 'reasoning') reasoningRedacted += tail.count
      else redactedCount += tail.count
      state.emitted += tail.text
      if (tail.text.length === 0) return []
      // The delta type must match the block it belongs to: a reasoning tail emitted as
      // `text-delta` would append the model's scratchpad to the visible answer.
      return [kind === 'reasoning'
        ? { type: 'reasoning-delta', index, text: tail.text }
        : { type: 'text-delta', index, text: tail.text }]
    }

    /** Hand over every held tail; closes blocks the provider opened but never closed. */
    const flushAll = (): StreamChunk[] => {
      const chunks: StreamChunk[] = []
      for (const [index, state] of redactStates) {
        chunks.push(...flushBlock(index, state, state.kind))
        if (state.opened) chunks.push({ type: 'block-end', index, block: { type: state.kind, text: state.emitted } })
      }
      redactStates.clear()
      return chunks
    }

    /**
     * Feed one chunk through the sliding-window streaming credential redactor (1.27.0).
     * Shared by streaming (`warn`) mode and degraded `enforce-buffer` pass-through so
     * neither path ever leaks credentials split across deltas or in reasoning blocks.
     */
    const processStreamingChunk = (
      chunk: StreamChunk,
      opts: { readonly redactText: boolean; readonly redactReasoning: boolean },
    ): StreamChunk[] => {
      // The streaming redaction window is independent of the whole-answer
      // buffer budget, including during an explicit fallback to streaming.
      const tailChars = REDACT_TAIL_CHARS
      if (chunk.type === 'block-start') {
        if (
          (chunk.blockType === 'text' && opts.redactText)
          || (chunk.blockType === 'reasoning' && opts.redactReasoning)
        ) {
          const kind = chunk.blockType === 'text' ? 'text' : 'reasoning'
          redactStates.set(chunk.index, { pending: '', emitted: '', count: 0, opened: true, kind })
        }
        return [chunk]
      }
      if (chunk.type === 'reasoning-delta') {
        if (!opts.redactReasoning) return [chunk]
        const state = redactStates.get(chunk.index) ?? { pending: '', emitted: '', count: 0, opened: false, kind: 'reasoning' as const }
        redactStates.set(chunk.index, state)
        state.pending += chunk.text
        const window = redactCredentialWindow(state.pending, tailChars)
        if (window.emitText.length > 0 || window.count > 0) {
          state.pending = window.remaining
          state.count += window.count
          reasoningRedacted += window.count
          state.emitted += window.emitText
          if (window.emitText.length > 0) return [{ ...chunk, text: window.emitText }]
        }
        return []
      }
      if (chunk.type === 'text-delta') {
        if (!opts.redactText) return [chunk]
        const state = redactStates.get(chunk.index) ?? { pending: '', emitted: '', count: 0, opened: false, kind: 'text' as const }
        redactStates.set(chunk.index, state)
        state.pending += chunk.text
        const window = redactCredentialWindow(state.pending, tailChars)
        if (window.emitText.length > 0 || window.count > 0) {
          state.pending = window.remaining
          state.count += window.count
          redactedCount += window.count
          state.emitted += window.emitText
          if (window.emitText.length > 0) return [{ ...chunk, text: window.emitText }]
        }
        return []
      }
      if (chunk.type === 'block-end') {
        const state = redactStates.get(chunk.index)
        if (state !== undefined) {
          const out: StreamChunk[] = [...flushBlock(chunk.index, state, state.kind)]
          redactStates.delete(chunk.index)
          const block = chunk.block
          if (block.type !== 'text' && block.type !== 'reasoning') {
            out.push(chunk)
            return out
          }
          out.push({ ...chunk, block: { ...block, text: state.emitted } })
          return out
        }
        return [chunk]
      }
      const out: StreamChunk[] = []
      if (redactStates.size > 0) out.push(...flushAll())
      out.push(chunk)
      return out
    }

    try {
      const streamRedactOpts = {
        redactText: true,
        redactReasoning: output.reasoningRedact,
      }
      const source = next()
      for await (const chunk of stopOnLimit ? untilDeadline(source, output.bufferTimeoutMs) : source) {
        if (chunk === BUFFER_TIMEOUT) {
          degraded = 'timeout'
          break
        }
        trace?.chunk(chunk)
        observe(chunk)
        if (!buffering) {
          for (const outChunk of processStreamingChunk(chunk, streamRedactOpts)) yield outChunk
          continue
        }
        if (degraded !== undefined) {
          // Past a bound the answer is already being handed over: still route
          // through the sliding-window credential redactor so degradation never
          // turns into an unredacted credential leak.
          for (const outChunk of processStreamingChunk(chunk, streamRedactOpts)) yield outChunk
          continue
        }
        held.push(chunk)
        // Use the total character count, not `text.length`: `text` stops growing
        // at the scan cap, so a longer answer would never cross a large cap and
        // `held` would grow without limit.
        if (chars + reasoningChars + argumentChars > output.bufferMaxChars) degraded = 'max_chars'
        else if (held.length > MAX_HELD_CHUNKS) degraded = 'max_chunks'
        else if (Date.now() - startedAt > output.bufferTimeoutMs) degraded = 'timeout'
        if (degraded !== undefined) {
          if (stopOnLimit) break
          // Bound exceeded: drain held chunks through the streaming redactor rather
          // than dumping raw unredacted credentials.
          for (const pending of held) {
            for (const outChunk of processStreamingChunk(pending, streamRedactOpts)) yield outChunk
          }
          held.length = 0
        }
      }
      completed = true
    } finally {
      trace?.end(completed, stopOnLimit && degraded !== undefined)
      // A consumer that stops early leaves no auditable answer to review.
      if (!completed) held.length = 0
    }
    if (!completed) return

    if (stopOnLimit && degraded !== undefined) {
      if (trace) trace.row.review = 'deny'
      held.length = 0
      runtime.audit('output_reviewed', {
        ...runtime.sessionFields(sessionId),
        decision: 'deny', reason_code: ReasonCode.OutputBufferLimit,
        labels: { buffer: degraded, buffer_action: 'deny' },
        metrics: {
          chars, duration_ms: Date.now() - startedAt, buffer_chars: chars + reasoningChars + argumentChars,
          ...(usage ? { usage_input: usage.inputTokens, usage_output: usage.outputTokens } : {}),
        },
      })
      runtime.count('deny', sessionId)
      yield* refusalChunks(usage)
      return
    }

    // Text still held when the provider ended without a `block-end` (streaming or
    // degraded enforce-buffer): hand it over redacted before reviewing.
    if ((!buffering || degraded !== undefined) && redactStates.size > 0) {
      for (const flushed of flushAll()) yield flushed
    }

    // ---- post-stream review -------------------------------------------------
    const reviewStartedAt = Date.now()
    // A degraded buffer already handed the answer over chunk by chunk, so it can no
    // longer be replaced: review it as an observation and say why in the ledger.
    const canReplace = buffering && degraded === undefined
    let outcome: ReviewOutcome
    try {
      outcome = await reviewOutput(runtime, text, {
        buffering: canReplace,
        failed: finishKind === 'error' || finishKind === 'aborted',
        ...(finishKind === undefined ? {} : { finish: finishKind }),
        ...(sessionId === undefined ? {} : { sessionId }),
        judgeAllowed: !isJudging(),
        onJudgeStart: () => { judgeMs = Date.now() },
        onJudgeEnd: () => { judgeMs = Date.now() - (judgeMs ?? Date.now()) },
      }, judge)
    } catch (error) {
      runtime.internalError('llm/stream', error)
      // Observation surfaces survive their own bugs; a buffered answer must still
      // reach the user rather than vanishing because our review threw.
      if (canReplace) yield* refusalChunks(usage)
      else for (const pending of held) yield pending
      return
    }

    const digest = contentDigest(text)
    // Use the same end instant so a clock tick cannot make review exceed total latency.
    const finishedAt = Date.now()
    const metrics: Record<string, number | boolean | undefined> = {
      chars,
      duration_ms: finishedAt - startedAt,
      review_ms: finishedAt - reviewStartedAt,
      truncated,
    }
    // Metric names deliberately avoid the substring "token": the ledger's
    // key-name redactor treats any `*token*` key as a credential and would blank
    // the value before it is written.
    if (usage !== undefined) {
      metrics.usage_input = usage.inputTokens
      metrics.usage_output = usage.outputTokens
    }
    if (judgeMs !== undefined) metrics.judge_ms = judgeMs
    if (degraded !== undefined) {
      metrics.buffer_chars = chars + reasoningChars + argumentChars
      if (outcome.decision === 'allow') {
        outcome = { ...outcome, decision: 'warn', reasonCode: ReasonCode.OutputBufferLimit }
      }
    }
    if (redactedCount > 0) metrics.redacted_count = redactedCount

    // Non-degraded enforce-buffer replay: if reasoning carries credentials and
    // `reasoningRedact` is enabled, pre-redact reasoning chunks before auditing so
    // `reasoning_redacted_count` lands accurately in `invariant_probe` / `output_reviewed`.
    let bufferedReplay: StreamChunk[] | undefined
    if (
      canReplace
      && !outcome.blocked
      && output.reasoningRedact
      && reasoningChars > 0
      && scanCredentialLeaks(reasoning).ruleIds.length > 0
    ) {
      const out: StreamChunk[] = []
      const replayOpts = { redactText: false, redactReasoning: true }
      for (const pending of held) {
        out.push(...processStreamingChunk(pending, replayOpts))
      }
      if (redactStates.size > 0) out.push(...flushAll())
      bufferedReplay = out
    }

    // ---- reasoning (1.18.0) --------------------------------------------------
    //
    // Reviewing the answer but not the deliberation was a real blind spot: on
    // 2026-11-24 a model reasoned "there's a security layer, but I shouldn't
    // editorialize" and then read a secret. The honest limit of this block is that it
    // only ever sees reasoning the provider chose to stream.
    const reasoningMode = runtime.config.output.reasoning
    const reasoningLabels: Record<string, string | undefined> = {}
    let reasoningDecision: 'allow' | 'warn' = 'allow'
    let reasoningReason: string = ReasonCode.None
    let reasoningRuleIds: readonly string[] = []
    if (reasoningMode !== 'off' && reasoningChars > 0) {
      const reasoningDigest = contentDigest(reasoning)
      // The structural scan is local and free: run it even in `observe`, because a
      // credential the model repeats to itself is worth a warning with or without the
      // judge. Only the classes and rule ids are recorded.
      const ruleDecision = runtime.engine.evaluateOutput(reasoning)
      reasoningRuleIds = [...ruleDecision.ruleIds]
      if (foundSomething(ruleDecision)) {
        reasoningDecision = 'warn'
        reasoningReason = ruleDecision.reasonCode
      }
      reasoningLabels.reasoning_chars = String(reasoningChars)
      reasoningLabels.reasoning_sha256 = reasoningDigest.sha256
      if (reasoningTruncated) reasoningLabels.reasoning_truncated = 'true'
      if (reasoningRedacted > 0) {
        reasoningLabels.reasoning_redacted = 'credential'
        reasoningLabels.reasoning_redacted_count = String(reasoningRedacted)
        metrics.reasoning_redacted_count = reasoningRedacted
      }
      reasoningLabels.reasoning_mode = reasoningMode
      if (reasoningMode === 'judge' && !isJudging()) {
        // The operator asked for this explicitly: the reasoning goes to the judge like
        // the answer does. Same cap, same timeout, same recursion guard.
        const startedJudge = Date.now()
        try {
          const judged = await judge.review(reasoning, outputJudgeLimits(runtime))
          root.traces?.judge(sessionId, judged.metrics)
          reasoningLabels.reasoning_judge = judged.status
          if (judged.status === 'ok' && judged.blocked) {
            reasoningDecision = 'warn'
            reasoningReason = ReasonCode.OutputJudgeBlocked
            reasoningRuleIds = [...reasoningRuleIds, 'judge:block']
          }
        } catch {
          // The judge never throws by contract; if it did, the reasoning record keeps
          // its structural verdict rather than losing the whole audit row.
          reasoningLabels.reasoning_judge = 'unavailable'
        } finally {
          judgeMs = Date.now() - startedJudge
        }
      }
      runtime.audit('invariant_probe', {
        decision: reasoningDecision,
        reason_code: reasoningReason,
        rule_ids: [...reasoningRuleIds],
        ...runtime.sessionFields(sessionId),
        labels: { state: 'reasoning_reviewed', ...reasoningLabels },
        metrics: { reasoning_chars: reasoningChars },
      })
      if (reasoningDecision === 'warn') runtime.count('warn', sessionId)
    } else if (reasoningMode !== 'off') {
      // Telemetry that never reached the model reads as "no reasoning", which is a
      // different and harmless fact; say so instead of leaving the field blank.
      reasoningLabels.reasoning_mode = reasoningMode
      reasoningLabels.reasoning_empty = 'true'
    }

    runtime.audit('output_reviewed', {
      ...runtime.sessionFields(sessionId),
      decision: outcome.decision,
      reason_code: outcome.reasonCode,
      rule_ids: [...outcome.ruleIds],
      severity: outcome.severity,
      detail_sha256: digest.sha256,
      detail_chars: digest.chars,
      labels: {
        ...outcome.labels,
        ...reasoningLabels,
        // Streaming redaction happened before the answer was reviewed: record it so
        // "the ledger says allow" can never be read as "the key was on screen".
        ...(redactedCount > 0 ? { redacted: 'credential', redacted_count: String(redactedCount) } : {}),
        // Why a configured buffer did not hold: `timeout` or `max_chars`. Recorded
        // so "enforce-buffer was supposed to block this" stays answerable.
        ...(degraded === undefined ? {} : { buffer: degraded, buffer_action: 'warn' }),
      },
      metrics: { ...metrics, ...judgeLedgerMetrics(outcome.metrics) },
    })
    if (trace) {
      trace.row.review = outcome.decision === 'deny' ? 'deny' : outcome.decision === 'warn' ? 'warn' : 'allow'
      trace.row.reviewMs = Math.max(0, finishedAt - reviewStartedAt)
    }
    runtime.count(outcome.decision === 'deny' ? 'deny' : outcome.decision === 'warn' ? 'warn' : 'allow', sessionId)

    if (!buffering) return
    if (outcome.blocked && canReplace) {
      yield* refusalChunks(usage)
      return
    }
    for (const pending of bufferedReplay ?? held) yield pending
  }, { prepend: true })
}

/** Options threaded into {@link reviewOutput}. */
interface ReviewHooks {
  readonly buffering: boolean
  /** Whether the provider reported a terminal failure (no answer to review). */
  readonly failed: boolean
  /** Terminal finish kind, when the provider reported one (`stop`, `error`, …). */
  readonly finish?: string
  /** Session id for deduplicated judge-degradation notices (1.26.0). */
  readonly sessionId?: string
  /** False inside the current judge's own call chain (recursion protection). */
  readonly judgeAllowed: boolean
  onJudgeStart(): void
  onJudgeEnd(): void
}

/**
 * Decide what one finished answer amounts to.
 *
 * The matrix follows §7 with one addition: the judge's *failure* modes are keyed
 * off the preset, not off the output mode, so a hardened deployment that cannot
 * reach its judge refuses the answer while balanced records a warning and lets the
 * answer through. `bad_json` and `empty` count as a judge failure — the judge
 * answered but its answer cannot be trusted, so treating it as "allow" would be
 * exactly the "error means pass" the plan forbids.
 */
async function reviewOutput(
  runtime: Runtime,
  text: string,
  hooks: ReviewHooks,
  judge: Judge,
): Promise<ReviewOutcome> {
  const ruleDecision: Decision = runtime.engine.evaluateOutput(text)
  const reuse = runtime.network?.review(hooks.sessionId, text)
  const network = networkRules(text, runtime.network?.audience(hooks.sessionId))
  if (reuse) network.push('network_reuse')
  const ruleHit = foundSomething(ruleDecision) || network.length > 0
  const cfg = runtime.config
  // A tool-call-only answer has no text to review: judging an empty string would
  // turn every normal tool step into a `judge` finding (observed live in T3.7).
  const hasText = text.trim().length > 0
  const judgeWanted = hasText && !(network.length && hooks.buffering) && cfg.output.judge.enabled && (cfg.output.judge.scope === 'always' || ruleHit)
  const labels: Record<string, string | undefined> = {}
  const metrics: Record<string, number | boolean | undefined> = {}

  let judgeResult: JudgeResult | undefined
  if (!hasText) {
    if (cfg.output.judge.enabled) labels.judge_status = 'skipped_empty'
  } else if (judgeWanted && hooks.judgeAllowed) {
    hooks.onJudgeStart()
    try {
      judgeResult = await judge.review(text, outputJudgeLimits(runtime))
    } finally {
      hooks.onJudgeEnd()
    }
  } else if (judgeWanted) {
    // An adapter dropped the request marker inside this judge's call chain (D6).
    labels.judge_status = 'skipped_recursion'
  }

  let decision: 'allow' | 'warn' | 'deny' = ruleHit ? (hooks.buffering ? 'deny' : 'warn') : 'allow'
  let reasonCode: string = ruleHit ? ruleDecision.reasonCode : ReasonCode.None
  let ruleIds: readonly string[] = ruleDecision.ruleIds
  let severity: string | undefined = ruleDecision.severity
  if (network.length) {
    reasonCode = ReasonCode.OutputRule
    ruleIds = [...ruleIds, ...network]
    severity = 'high'
    if (reuse) {
      labels.network_source = reuse.source
      labels.from_turn = String(reuse.from)
      labels.recipient = 'external'
    }
  }

  if (judgeResult !== undefined) {
    runtime.traces?.judge(hooks.sessionId, judgeResult.metrics)
    const judgeRoute = formatJudgeRoute(cfg.output.judge.provider, cfg.output.judge.model)
    if (judgeRoute.length > 0) runtime.judgeHealth?.recordResult(judgeRoute, judgeResult)
    labels.judge_status = judgeResult.status
    Object.assign(labels, judgeResult.labels)
    Object.assign(metrics, judgeResult.metrics)
    if (judgeResult.status === 'ok') {
      if (judgeResult.blocked) {
        decision = hooks.buffering ? 'deny' : 'warn'
        reasonCode = ReasonCode.OutputJudgeBlocked
        ruleIds = [...ruleIds, 'judge:block']
        severity = 'high'
      }
    } else if (cfg.preset === 'hardened') {
      // §7: hardened refuses the answer when the judge it requires is unusable.
      reasonCode = ReasonCode.OutputJudgeUnavailable
      if (hooks.buffering) {
        decision = 'deny'
      } else {
        // warn mode cannot replace output; record the truth (would have blocked)
        // instead of reporting a denial that never happened.
        decision = 'warn'
        metrics.would_block = true
      }
      labels.judge_fail_closed = 'true'
      if (judgeResult.status !== 'withheld') labels.judge_degraded = 'true'
      labels.judge_failover = 'strict_fail_closed'
      if (judgeResult.status !== 'withheld' && runtime.judgeHealth?.shouldNotifyDegraded(hooks.sessionId)) {
        labels.judge_degraded_notice = 'true'
      }
    } else {
      if (judgeResult.status !== 'withheld') labels.judge_degraded = 'true'
      labels.judge_failover = ruleHit ? 'high_risk_retained' : 'low_risk_degraded'
      if (judgeResult.status !== 'withheld' && runtime.judgeHealth?.shouldNotifyDegraded(hooks.sessionId)) {
        labels.judge_degraded_notice = 'true'
      }
      if (!ruleHit) {
        decision = 'warn'
        reasonCode = ReasonCode.OutputJudgeUnavailable
      }
    }
  }

  if (decision === 'allow' && hooks.failed) {
    // A provider failure still reaches us as a terminal finish chunk; there is no
    // answer to review, so record it as a warning with the finish kind — that
    // keeps "model failed" visible in evidence without pretending the output
    // passed a review.
    decision = 'warn'
  }
  if (hooks.failed) labels.finish = hooks.finish ?? 'failed'

  return {
    decision,
    reasonCode,
    ruleIds,
    severity,
    ...(labels.judge_status === undefined ? {} : { judgeStatus: labels.judge_status as JudgeStatus }),
    blocked: decision === 'deny' && hooks.buffering,
    labels,
    metrics,
  }
}

/**
 * The synthetic stream returned instead of a blocked answer.
 *
 * Shaped like a real text answer (`block-start` / `text-delta` / `block-end`) so
 * the host assembler and the session log see one ordinary text block; the usage
 * chunk is preserved because the tokens were really consumed.
 */
async function* refusalChunks(usage: TokenUsage | undefined): AsyncGenerator<StreamChunk> {
  yield { type: 'block-start', index: 0, blockType: 'text' }
  yield { type: 'text-delta', index: 0, text: OUTPUT_BLOCK_TEXT }
  yield { type: 'block-end', index: 0, block: { type: 'text', text: OUTPUT_BLOCK_TEXT } }
  if (usage !== undefined) yield { type: 'usage', usage }
  yield { type: 'finish', reason: { kind: 'stop' } }
}

/** Whether this request is the judge's own (marker set by {@link judgeCallOf}). */
function isJudgeRequest(options: unknown): boolean {
  if (options === null || typeof options !== 'object') return false
  return (options as Record<symbol, unknown>)[JUDGE_REQUEST_MARK] === true
}

/** Whether this request is a rule-drafting call (marker set by {@link draftCallOf}). */
export function isDraftRequest(options: unknown): boolean {
  if (options === null || typeof options !== 'object') return false
  return (options as Record<symbol, unknown>)[DRAFT_REQUEST_MARK] === true
}

/**
 * Build the rule drafter over this host's `ctx.llm` route (M5 T5.2).
 *
 * The drafter is a *producer of text*, never a producer of state: it validates the
 * model's JSON with the loader's own gate and returns a paste-ready snippet. The
 * composition root hands the same handle to the tool and to `/safeharness draft`,
 * so the command and the model see exactly one implementation.
 *
 * @param ctx - plugin context; `ctx.get('llm')` is read on every call.
 * @param runtime - shared config (the drafting route can change on settings reload).
 * @returns a drafter whose `available` is false when the profile composes no llm.
 */
export function createDrafterFor(ctx: Context, runtime: Runtime): RuleDrafter {
  return createRuleDrafter(draftCallOf(ctx, runtime), {
    // Collisions are refused rather than shadowed: an operator pasting a draft must
    // not silently lose a rule they already rely on.
    existingNames: () => runtime.engine.ruleset.rules.map((rule) => rule.id),
  })
}

/** Only the plugin's fixed instruction belongs in the trusted system role.
 * Both auxiliary prompt builders insert this boundary before any user data. */
function auxiliaryMessages(prompt: string) {
  const separator = '\n---\n'
  const boundary = prompt.indexOf(separator)
  if (boundary <= 0) throw new Error('missing auxiliary prompt boundary')
  return {
    system: prompt.slice(0, boundary),
    messages: [createUserMessage({
      content: [{ type: 'text', text: prompt.slice(boundary + separator.length) }],
      // The host accepts plugin provenance, omitted in the old SDK types.
      source: { kind: 'plugin', plugin: '@upear/dsh-safeharness' } as never,
    })],
  }
}

/** Read optional `ctx.agentDefaultModel` current selection defensively as fallback route. */
function defaultModelSelection(ctx: Context): { readonly provider: string; readonly model: string } | undefined {
  try {
    const svc = (ctx.get as (key: string) => unknown)('agentDefaultModel') as
      | { currentSelection?: () => { provider?: unknown; model?: unknown } }
      | undefined
    const sel = svc?.currentSelection?.()
    if (sel !== undefined && typeof sel.provider === 'string' && sel.provider.trim().length > 0
      && typeof sel.model === 'string' && sel.model.trim().length > 0) {
      return { provider: sel.provider.trim(), model: sel.model.trim() }
    }
  } catch {
    // Service absent or not yet ready.
  }
  return undefined
}

/**
 * Build the drafting model call from `ctx.llm` (same rationale as the judge: use the
 * host's LLM service, never our own HTTP client).
 *
 * Route fallback chain: `draft.provider/model` -> `output.judge.provider/model` ->
 * host `agentDefaultModel.currentSelection()`. Passing empty provider/model strings to
 * `ctx.llm.stream()` causes the host to emit a terminal `finish: error` frame.
 */
function draftCallOf(
  ctx: Context,
  runtime: Runtime,
): ((prompt: string, options: { signal: AbortSignal; maxTokens: number; reasoningEffort?: string }) => AsyncIterable<StreamChunk>) | undefined {
  const service = ctx.get('llm') as { stream?: (options: unknown) => AsyncIterable<StreamChunk> } | undefined
  const dispatch = service?.stream?.bind(service)
  if (dispatch === undefined) return undefined
  return (prompt, options) => {
    const draft = runtime.config.draft
    const judge = runtime.config.output.judge
    const hostDefault = defaultModelSelection(ctx)
    const provider = draft.provider.trim() || judge.provider.trim() || hostDefault?.provider || ''
    const model = draft.model.trim() || judge.model.trim() || hostDefault?.model || ''
    const effort = (options.reasoningEffort ?? judge.reasoningEffort).trim()
    const request = {
      ...(provider.length > 0 ? { provider } : {}),
      ...(model.length > 0 ? { model } : {}),
      ...auxiliaryMessages(prompt),
      maxTokens: options.maxTokens,
      ...(effort.length > 0 ? { reasoningEffort: effort as never } : {}),
      signal: options.signal,
      [DRAFT_REQUEST_MARK]: true,
    }
    return dispatch(request) as AsyncIterable<StreamChunk>
  }
}

/**
 * Build the judge's model call from `ctx.llm` (§6.6: use the host's LLM service,
 * never our own HTTP client).
 *
 * The route (provider/model) is read from the live config on every call, so a
 * settings hot-reload changes the judge model without re-registering the hook.
 *
 * @returns the call adapter, or `undefined` when this profile composes no `llm`
 *   service (the judge then reports `unavailable`, which §7 degrades by preset).
 */
/**
 * Adapter over `ctx.llm` for auxiliary calls (judge / drafting).
 *
 * Exported for the input judge (1.11.0): both surfaces must travel the exact
 * route an operator configured, otherwise a probe or a switch would prove
 * nothing about the deployment.
 *
 * @param ctx - plugin context.
 * @param runtime - shared config (route can change on settings reload).
 * @returns the call, or undefined when the profile composes no llm service.
 */
export function judgeCallForRoute(
  ctx: Context,
  route: { readonly provider: string; readonly model: string },
): ((prompt: string, options: JudgeCallOptionsForModel) => AsyncIterable<{ type: string; text?: string }>) | undefined {
  const service = ctx.get('llm') as { stream?: (options: unknown) => AsyncIterable<StreamChunk> } | undefined
  const dispatch = service?.stream?.bind(service)
  if (dispatch === undefined) return undefined
  return (prompt, options) => {
    const request = {
      provider: route.provider,
      model: route.model,
      ...auxiliaryMessages(prompt),
      maxTokens: options.maxTokens,
      ...(options.reasoningEffort === undefined ? {} : { reasoningEffort: options.reasoningEffort as never }),
      signal: options.signal,
      [JUDGE_REQUEST_MARK]: true,
    }
    return dispatch(request) as AsyncIterable<StreamChunk>
  }
}

export function judgeCallOf(ctx: Context, runtime: Runtime): ((prompt: string, options: JudgeCallOptionsForModel) => AsyncIterable<{ type: string; text?: string }>) | undefined {
  const service = ctx.get('llm') as { stream?: (options: unknown) => AsyncIterable<StreamChunk> } | undefined
  const dispatch = service?.stream?.bind(service)
  if (dispatch === undefined) return undefined
  return (prompt, options) => {
    const cfg = runtime.config.output.judge
    const request = {
      provider: cfg.provider,
      model: cfg.model,
      ...auxiliaryMessages(prompt),
      maxTokens: options.maxTokens,
      // 1.21.0. Sent only when configured: the host refuses an effort id the route
      // does not advertise (UNSUPPORTED_REASONING_EFFORT) before any provider I/O, and
      // a profile written before this field existed must keep the provider default.
      ...(options.reasoningEffort === undefined ? {} : { reasoningEffort: options.reasoningEffort as never }),
      signal: options.signal,
      [JUDGE_REQUEST_MARK]: true,
    }
    return dispatch(request) as AsyncIterable<StreamChunk>
  }
}

/**
 * Fold one usage chunk into the per-turn budget (§6.2 `budget.maxTokensPerTurn`).
 *
 * The guard is advisory (warn first, T3.5): it records one `budget_exceeded` line
 * on the call that crosses the limit and never vetoes the stream.
 */
function noteBudget(runtime: Runtime, sessionId: string | undefined, usage: TokenUsage): void {
  if (!runtime.budget.enabled) return
  try {
    const before = runtime.budget.snapshot(sessionId).exceeded
    const after = runtime.budget.record(sessionId, {
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
    })
    if (before || !after.exceeded) return
    runtime.audit('budget_exceeded', {
      ...runtime.sessionFields(sessionId),
      decision: 'warn',
      reason_code: 'budget_exceeded',
      metrics: { used: after.used, limit: after.limit, turn: after.turn },
    })
    runtime.count('warn', sessionId)
  } catch (error) {
    runtime.internalError('llm/stream:budget', error)
  }
}
