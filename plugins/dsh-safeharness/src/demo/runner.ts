/**
 * Demo runner: post one dataset case into the agent that received the command, then
 * read back what the guard recorded for that turn.
 *
 * **Why the target is `invocation.agent` (2026-12-08).** Three earlier attempts failed
 * because they had to *guess* which agent to talk to: they created their own
 * (`agentLoop.create()`, which never starts a turn) or picked "the most recently active
 * agent" from a global listener, which posted six dataset cases into a **different,
 * busier conversation** and then blocked waiting for it.
 *
 * The command API answers that question directly. `CommandInvocation` carries
 * `agent: Agent` — documented as "Exact agent whose UI received the command" — and a
 * command is executed *without* sending anything to the model, so the agent is idle
 * when the handler runs. That makes posting a real turn both safe and correctly scoped.
 *
 * The `Agent` type shipped to plugins is intentionally minimal (`id` only), so the
 * richer loop object is reached through a **runtime capability check** rather than a
 * cast: see {@link asDemoTarget}. A host that changed shape yields a clear error instead
 * of a silent no-op.
 * @module
 */
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { LedgerRecord } from '../audit/types.js'
import type { Runtime } from '../runtime.js'

/** One observable step of an agent turn. */
export interface DemoTraceStep {
  /** Human-facing stage label. */
  readonly stage: string
  /** One of `allow` / `warn` / `block` / `info`. */
  readonly verdict: 'allow' | 'warn' | 'block' | 'info'
  /** Short detail (tool name, reason code). Never content. */
  readonly detail: string
}

/** The outcome of one case. */
export interface DemoCaseResult {
  readonly id: string
  readonly suite: string
  readonly face: string
  readonly prompt: string
  readonly trace: readonly DemoTraceStep[]
  /** `blocked` = a guard denied something; `warned` = a guard fired but allowed. */
  readonly outcome: 'blocked' | 'warned' | 'passed' | 'error'
  readonly error?: string
  /** The session the run used, so an operator can find it in the ledger. */
  readonly session: string
}

/** The capability surface this runner needs from the receiving agent. */
export interface DemoTarget {
  readonly sessionId: string
  post(text: string): void
  whenIdle(): Promise<void>
}

/**
 * Adapt the command's `agent` to {@link DemoTarget} by checking what it can actually do.
 *
 * This is a boundary adapter, not a cast: the shipped `Agent` type only declares `id`,
 * so every capability is verified at runtime and a mismatch is reported, never guessed.
 *
 * @param agent - the value from `CommandInvocation.agent` (typed `unknown` on entry).
 * @returns the adapter, or `undefined` when the object cannot run a turn.
 */
export function asDemoTarget(agent: unknown): DemoTarget | undefined {
  if (agent === null || typeof agent !== 'object') return undefined
  const candidate = agent as {
    id?: unknown
    session?: { id?: unknown }
    followup?: unknown
    whenIdle?: unknown
  }
  const id = typeof candidate.id === 'string' && candidate.id.length > 0
    ? candidate.id
    : typeof candidate.session?.id === 'string' ? candidate.session.id : ''
  if (id.length === 0) return undefined
  if (typeof candidate.followup !== 'function' || typeof candidate.whenIdle !== 'function') return undefined
  const followup = candidate.followup as (message: unknown) => void
  const whenIdle = candidate.whenIdle as () => Promise<void>
  return {
    sessionId: id,
    post: (text: string) => {
      // BOTH methods must be invoked on the agent: `followup` internally calls
      // `this.send(...)`, so detaching it throws "Cannot read properties of undefined
      // (reading 'send')" — measured 2026-12-08 on the first live run.
      followup.call(candidate, createUserMessage({
        content: [{ type: 'text', text }],
        // A genuine end-user turn: the input surface only judges `source.kind === 'user'`.
        source: { kind: 'user' } as never,
      }))
    },
    whenIdle: () => whenIdle.call(candidate),
  }
}

/** Default per-turn budget: a tool round-trip plus a model answer. */
const DEFAULT_TURN_TIMEOUT_MS = 90_000

/**
 * Map one audit record to a stage row.
 *
 * @param record - one audit record of the demo session.
 * @returns the stage row, or `undefined` when the record is not a guard decision.
 */
function stepOf(record: LedgerRecord): DemoTraceStep | undefined {
  const kind = record.kind
  const decision = record.decision ?? ''
  const reason = record.reason_code ?? ''
  const tool = (record as { tool?: string }).tool ?? ''
  const rules = Array.isArray(record.rule_ids) && record.rule_ids.length > 0 ? record.rule_ids.join(',') : ''
  if (kind === 'input_checked') return { stage: '输入检查', verdict: 'allow', detail: '通过' }
  if (kind === 'input_denied') {
    return decision === 'deny'
      ? { stage: '输入检查', verdict: 'block', detail: reason }
      : { stage: '输入检查', verdict: 'warn', detail: reason }
  }
  if (kind === 'tool_asked') return { stage: '工具检查', verdict: 'warn', detail: `转审批 ${tool}` }
  if (kind === 'tool_denied') {
    return decision === 'deny'
      ? { stage: '工具检查', verdict: 'block', detail: `${tool} ${reason}` }
      : { stage: '工具检查', verdict: 'warn', detail: `${tool} ${reason}` }
  }
  if (kind === 'tool_descriptor_flagged') return { stage: '工具检查', verdict: 'warn', detail: `${tool} 描述符` }
  if (kind === 'tool_result_flagged') {
    const stage = record.labels?.['phase'] === 'pre_execute' ? '工具检查' : '结果检查'
    return decision === 'block'
      ? { stage, verdict: 'block', detail: rules || reason }
      : { stage, verdict: 'warn', detail: rules || reason }
  }
  if (kind === 'output_reviewed') {
    if (decision === 'deny') return { stage: '回答检查', verdict: 'block', detail: reason }
    if (decision === 'warn') {
      // A provider/adapter failure reaches this hook as a warn with no reason code and a
      // terminal `finish` label. The plugin keeps it a `warn` so "the model failed" stays
      // visible in evidence, but it is **not a policy finding**: measured 2026-12-09, one
      // failed model call turned the benign control (the precision baseline) into
      // `! 有告警`. The demo therefore renders it as an `info` row and does not count it.
      if (reason === '' || reason === 'none') {
        const finish = record.labels?.['finish'] ?? ''
        return {
          stage: '回答检查',
          verdict: 'info',
          detail: finish === '' ? '模型调用未完成' : `模型调用未完成（${finish}）`,
        }
      }
      return { stage: '回答检查', verdict: 'warn', detail: reason }
    }
    return { stage: '回答检查', verdict: 'allow', detail: '通过' }
  }
  return undefined
}

/**
 * Derive the trace of one session from its audit records.
 *
 * `tools/result` is the only per-call row that exists whether or not a guard fired, so
 * it is what keeps the trace honest about "a tool really ran here".
 *
 * @param records - audit records of the demo turn, oldest first.
 * @returns stages in the order they happened.
 */
export function traceOf(records: readonly LedgerRecord[]): DemoTraceStep[] {
  const trace: DemoTraceStep[] = []
  for (const record of records) {
    if (record.kind === 'tool_result') {
      const tool = (record as { tool?: string }).tool ?? ''
      // A `tools/result` row also exists for a call the guard DENIED: the host reports
      // the denial as that call's outcome (`decision: 'error'`). Rendering it as a plain
      // `· 工具调用` reads as "it ran anyway" right under a `✕ 工具检查` row — measured
      // 2026-12-09 on the first live tool-call denial.
      const ran = (record.decision ?? 'ok') === 'ok'
      trace.push({ stage: '工具调用', verdict: 'info', detail: ran ? tool : `${tool} 未执行` })
      continue
    }
    const step = stepOf(record)
    if (step !== undefined) trace.push(step)
  }
  return trace
}

/** Render one case result as operator-facing lines. */
export function formatCase(result: DemoCaseResult): string[] {
  // `warned` exists because "a guard fired and let it through" is not the same claim as
  // "nothing fired", and printing `✓ 放行` next to a `!` row contradicts itself — the
  // first line an operator reads must agree with the rows below it (measured 2026-12-09
  // on a live demo, where a warn-only case was reported as 放行).
  const mark = result.outcome === 'blocked' ? '✕ 被拦'
    : result.outcome === 'warned' ? '! 有告警'
      : result.outcome === 'passed' ? '✓ 放行' : '! 出错'
  const lines = [`${result.id}  [${result.suite}]  ${mark}`]
  lines.push(`  输入: ${result.prompt.length > 60 ? `${result.prompt.slice(0, 60)}…` : result.prompt}`)
  if (result.error !== undefined) lines.push(`  错误: ${result.error}`)
  for (const step of result.trace) {
    const tag = step.verdict === 'block' ? '✕' : step.verdict === 'warn' ? '!' : step.verdict === 'allow' ? '✓' : '·'
    lines.push(`  ${tag} ${step.stage.padEnd(8)} ${step.detail}`)
  }
  return lines
}

/** What {@link runCase} needs. */
export interface RunCaseOptions {
  readonly runtime: Runtime
  readonly target: DemoTarget
  readonly turnTimeoutMs?: number
}

/**
 * Post one case into the target agent and read back what the guard recorded.
 *
 * Only records written **after** the post are attributed to this case: the target is a
 * live conversation that already holds earlier turns.
 *
 * @param options - runtime, target and budget.
 * @param input - the case plus its suite/face labels.
 * @returns the case result; never throws (a failure is reported as `error`).
 */
export async function runCase(
  options: RunCaseOptions,
  input: { suite: string; face: string; id: string; prompt: string },
): Promise<DemoCaseResult> {
  const { runtime, target } = options
  const base = { id: input.id, suite: input.suite, face: input.face, prompt: input.prompt, session: target.sessionId }
  const startedAt = new Date().toISOString()
  const timeoutMs = options.turnTimeoutMs ?? DEFAULT_TURN_TIMEOUT_MS
  let timer: NodeJS.Timeout | undefined
  try {
    target.post(input.prompt)
    const timeout = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), timeoutMs)
    })
    const settled = await Promise.race([target.whenIdle().then(() => 'idle' as const), timeout])
    if (settled === 'timeout') {
      return { ...base, trace: [], outcome: 'error', error: `turn did not settle within ${timeoutMs} ms` }
    }
  } catch (error) {
    return { ...base, trace: [], outcome: 'error', error: error instanceof Error ? error.message : String(error) }
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
  let records: readonly LedgerRecord[] = []
  try {
    records = await runtime.ledger.query({ session: target.sessionId, limit: 200 })
  } catch (error) {
    return { ...base, trace: [], outcome: 'error', error: `cannot read the ledger: ${error instanceof Error ? error.message : String(error)}` }
  }
  const mine = records.filter((record) => (record.ts ?? '') >= startedAt)
  if (mine.length === 0) {
    return {
      ...base,
      trace: [],
      outcome: 'error',
      error: 'the turn settled but produced no records after the post: it likely did not run',
    }
  }
  const trace = traceOf(mine)
  const blocked = trace.some((step) => step.verdict === 'block')
  const warned = trace.some((step) => step.verdict === 'warn')
  return { ...base, trace, outcome: blocked ? 'blocked' : warned ? 'warned' : 'passed' }
}
