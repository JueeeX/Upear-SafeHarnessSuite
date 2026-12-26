/**
 * Live, process-local diagnostics for the conversation security tab. No new ledger
 * records. No message bodies, model routes, argument values or result content.
 * Nothing in the policy engine reads this store.
 */
import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
import type { AuditFields, AuditKind } from './audit/types.js'
import type { NocEvidence, NocOperation, NocReference, NocSession } from './engine/noc.js'

// Room for one full 84-dialogue drill. Heavy sessions also have independent caps.
const MAX_SESSIONS = 96
const MAX_STEPS = 48
const MAX_CALLS = 32
const MAX_ATTEMPTS = 8
const MAX_MESSAGES = 256
const MAX_RECEIPTS = 24
const positive = (x: unknown): x is number => Number.isSafeInteger(x) && Number(x) > 0
const count = (x: unknown): number | undefined => Number.isSafeInteger(x) && Number(x) >= 0 ? Number(x) : undefined
const key = (x: unknown): x is string => typeof x === 'string' && x.length > 0 && x.length <= 192
const label = (x: unknown): x is string => key(x) && /^[\w.:/@+-]+$/u.test(x)
const obj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object'
const elapsed = (start: number) => Math.round((performance.now() - start) * 100) / 100

export interface ContextDelta {
  total: number
  partial: boolean
  added?: number
  removed?: number
  compacted: number
  compactionFailed: number
  toolMessages: number
  /** Match by stable message identity and call id in the same session. */
  receipts: { turn: number; step: number; id: string; added?: boolean }[]
}

export interface ModelAttempt {
  context: ContextDelta
  firstMs?: number
  streamMs?: number
  reviewMs?: number
  sourceTurn?: number
  status: 'streaming' | 'finished' | 'error' | 'interrupted' | 'limited' | 'incomplete'
  input?: number
  output?: number
  cacheRead?: number
  cacheWrite?: number
  review?: 'allow' | 'warn' | 'deny'
}

export interface ToolTrace {
  id: string
  name: string
  /** Inner call observed through the host's execution token, with no independent model message. */
  parentId?: string
  checked?: boolean
  policy?: 'ask' | 'deny' | 'warn'
  reason?: string
  approval?: 'pending' | 'allowed-once' | 'rejected' | 'cancelled' | 'unavailable' | 'no-prompt'
  by?: 'plugin' | 'host'
  approvalMs?: number
  preMs?: number
  guardMs?: number
  guardPassed?: boolean
  dispatch?: 'running' | 'returned' | 'error' | 'exception'
  toolMs?: number
  resultMs?: number
  resultPolicy?: 'warn' | 'block'
  additionalPolicy?: 'warn' | 'block'
  pii?: boolean
  credential?: boolean
  network?: boolean
  sourceTurn?: number
  outcome?: 'ok' | 'error'
  receipt?: 'ok' | 'error'
  operation?: NocOperation
  round?: number
  reference?: NocReference
  evidence?: NocEvidence
}

export interface TraceStep {
  turn: number
  step: number
  inputMs?: number
  inputDenied?: boolean
  judgeAttempts?: number
  judgeTokens?: number
  attempts: ModelAttempt[]
  calls: ToolTrace[]
  partial?: boolean
}
export interface SessionTrace {
  steps: TraceStep[]
  truncated: boolean
}

interface History extends SessionTrace {
  active?: TraceStep
  previous?: Set<string>
  compacted: number
  compactionFailed: number
  // Internal lookup only. Never serialize message ids or any host event objects.
  receipts: Map<string, { step: TraceStep; call: ToolTrace }>
  parents: Map<symbol, { call: ToolTrace; rootId: string }>
}

class ModelTimer {
  private readonly start = performance.now()
  constructor(readonly row: ModelAttempt) {}
  chunk(chunk: StreamChunk): void {
    const row = this.row
    if (row.firstMs === undefined && ((chunk.type === 'text-delta' || chunk.type === 'reasoning-delta')
      ? chunk.text.length > 0 : chunk.type === 'tool-call-delta')) row.firstMs = elapsed(this.start)
    if (chunk.type === 'usage') {
      const u = chunk.usage
      // A later usage snapshot supersedes the previous one. Cache counters are disjoint.
      row.input = count(u.inputTokens)
      row.output = count(u.outputTokens)
      row.cacheRead = count(u.cacheReadTokens)
      row.cacheWrite = count(u.cacheWriteTokens)
    } else if (chunk.type === 'finish') {
      row.status = chunk.reason.kind === 'error' ? 'error' : chunk.reason.kind === 'aborted' ? 'interrupted' : 'finished'
    }
  }
  end(completed: boolean, limited = false): void {
    this.row.streamMs = elapsed(this.start)
    if (limited) this.row.status = 'limited'
    else if (!completed) this.row.status = 'interrupted'
    else if (this.row.status === 'streaming') this.row.status = 'incomplete'
  }
}

function contextDelta(h: History, messages: GenerateOptions['messages']): ContextDelta {
  const delta: ContextDelta = {
    total: messages.length, partial: messages.length > MAX_MESSAGES,
    compacted: h.compacted, compactionFailed: h.compactionFailed, toolMessages: 0, receipts: [],
  }
  const ids = new Set<string>()
  const before = h.previous
  for (let i = Math.max(0, messages.length - MAX_MESSAGES); i < messages.length; i++) {
    const m = messages[i]!
    const id = 'id' in m ? m.id : undefined
    if (!key(id) || ids.has(id)) delta.partial = true
    else ids.add(id)
    if (m.role !== 'tool') continue
    delta.toolMessages++
    const ref = id && h.receipts.get(id)
    if (!ref || ref.call.id !== m.toolCallId) continue
    if (delta.receipts.length === MAX_RECEIPTS) delta.receipts.shift()
    delta.receipts.push({
      turn: ref.step.turn, step: ref.step.step, id: ref.call.id,
      added: before && !before.has(id),
    })
  }
  if (!delta.partial && before) {
    let shared = 0
    for (const id of ids) if (before.has(id)) shared++
    delta.added = ids.size - shared
    delta.removed = before.size - shared
  }
  h.previous = delta.partial ? undefined : ids
  h.compacted = h.compactionFailed = 0
  return delta
}

/** Mutable timers are weakly keyed, outside the serializable rows. */
export class ToolTimer {
  private readonly preStart = performance.now()
  private postStart?: number
  constructor(readonly row: ToolTrace) { row.checked = true }
  policyDone(): void { this.row.preMs = elapsed(this.preStart) }
  scope(ticket: NocSession, op: NocOperation, args: unknown, reason?: string): void {
    this.row.round = ticket.round
    this.row.operation = op
    try { this.row.reference = ticket.reference(op, args, reason) } catch { /* no reliable projection */ }
  }
  finalCheck(start: number, passed: boolean): void {
    this.row.guardMs = elapsed(start)
    this.row.guardPassed = passed
  }
  async dispatch<T extends { isError: boolean }>(next: () => Promise<T>): Promise<T> {
    this.row.dispatch = 'running'
    const start = performance.now()
    try {
      const result = await next()
      this.row.dispatch = result.isError ? 'error' : 'returned'
      return result
    } catch (err) {
      this.row.dispatch = 'exception'
      throw err
    } finally {
      this.row.toolMs = elapsed(start)
    }
  }
  scan(): void { this.postStart = performance.now() }
  scanned(): void {
    if (this.postStart !== undefined) this.row.resultMs = elapsed(this.postStart)
  }
}

export class SessionTraces {
  private readonly histories = new Map<string, History>()
  private approvals = new WeakMap<ToolTrace, number>()
  private requests = new WeakMap<AbortSignal, { id: string; step: TraceStep }>()
  private executions = new WeakMap<object, ToolTimer>()
  constructor(private enabled: boolean) {}

  reset(enabled = false): void {
    this.enabled = enabled
    this.histories.clear()
    this.approvals = new WeakMap()
    this.requests = new WeakMap()
    this.executions = new WeakMap()
  }

  private open(id: string | undefined, turn: number, step: number): History | undefined {
    if (!this.enabled || !key(id) || !positive(turn) || !positive(step)) return
    let h = this.histories.get(id)
    if (h) this.histories.delete(id)
    else {
      if (this.histories.size >= MAX_SESSIONS) this.histories.delete(this.histories.keys().next().value!)
      h = { steps: [], truncated: false, receipts: new Map(), parents: new Map(), compacted: 0, compactionFailed: 0 }
    }
    this.histories.set(id, h)
    if (h.active?.turn === turn && h.active.step === step) return h
    // Reserve space for one full step before it runs. Never evict an active call.
    let calls = 0
    let attempts = 0
    for (const s of h.steps) { calls += s.calls.length; attempts += s.attempts.length }
    while (h.steps.length >= MAX_STEPS || calls + MAX_CALLS > 128 || attempts + MAX_ATTEMPTS > 64) {
      const old = h.steps.shift()
      if (!old) break
      calls -= old.calls.length
      attempts -= old.attempts.length
      for (const [mid, ref] of h.receipts) if (ref.step === old) h.receipts.delete(mid)
      h.truncated = true
    }
    h.parents.clear()
    h.active = { turn, step, attempts: [], calls: [] }
    h.steps.push(h.active)
    return h
  }

  /** Input checks run before step/start. Include a rejected step even if no model ever ran. */
  input(id: string | undefined, turn: number, step: number): TraceStep | undefined {
    return this.open(id, turn, step)?.active
  }

  prepare(id: string | undefined, turn: number, step: number, signal: AbortSignal): void {
    if (!id || !obj(signal)) return
    const row = this.open(id, turn, step)?.active
    if (row) this.requests.set(signal, { id, step: row })
  }

  begin(options: GenerateOptions): ModelTimer | undefined {
    if (!this.enabled || !options.signal || options.purpose !== undefined) return
    const pending = this.requests.get(options.signal)
    if (!pending || pending.id !== options.sessionId) return
    this.requests.delete(options.signal)
    const h = this.histories.get(pending.id)
    const row = pending.step
    if (!h || h.active !== row) return
    if (row.attempts.length === MAX_ATTEMPTS) {
      row.partial = true
      h.previous = undefined
      return
    }
    try {
      const attempt: ModelAttempt = { context: contextDelta(h, options.messages), status: 'streaming' }
      row.attempts.push(attempt)
      return new ModelTimer(attempt)
    } catch {
      h.previous = undefined
      row.partial = true
      return
    }
  }

  event(id: string | undefined, event: { type?: unknown; data?: unknown }): void {
    if (!this.enabled || !id || !obj(event.data)) return
    const h = this.histories.get(id)
    if (!h) return
    const data = event.data
    if (event.type === 'compaction/end') {
      if (data.error !== undefined) h.compactionFailed++
      else h.compacted++
      return
    }
    const row = h.active
    if (!row || data.turn !== row.turn) return
    if (event.type === 'turn/end' || (event.type === 'step/end' && data.step === row.step)) {
      h.parents.clear()
      if (!row.attempts.length && !row.calls.length && !row.inputDenied && !row.partial) h.steps.pop()
      h.active = undefined
      return
    }
    if (data.step !== row.step) return
    if (event.type === 'tool/call') {
      if (row.calls.length >= MAX_CALLS || !label(data.callId) || !label(data.name)) {
        row.partial = true
        return
      }
      if (row.calls.some(c => c.id === data.callId)) {
        row.partial = true
        return
      }
      row.calls.push({ id: data.callId, name: data.name })
    } else if (event.type === 'tool/result') {
      const m = obj(data.message) ? data.message : data
      const callId = m.toolCallId ?? data.callId
      const call = row.calls.find(c => !c.parentId && c.id === callId)
      if (!call || call.receipt) { row.partial = true; return }
      call.receipt = m.isError || data.error ? 'error' : 'ok'
      if (key(m.id) && !h.receipts.has(m.id)) h.receipts.set(m.id, { step: row, call })
    }
  }

  track(exec: { name: string; parent?: symbol; token?: symbol; rootCallId?: string },
    id: string | undefined, callId: string | undefined): ToolTimer | undefined {
    if (!id || !label(callId)) return
    const h = this.histories.get(id)
    if (!h?.active) return
    const step = h.active
    try {
      let row = step.calls.find(c => c.id === callId)
      if (exec.parent !== undefined) {
        const parent = h.parents.get(exec.parent)
        if (row || !parent || parent.rootId !== exec.rootCallId || parent.call.dispatch !== 'running' ||
            !label(exec.name) || step.calls.length >= MAX_CALLS) {
          step.partial = true
          return
        }
        row = { id: callId, name: exec.name, parentId: parent.call.id }
        step.calls.push(row)
      }
      if (!row || row.checked || row.receipt || row.name !== exec.name) return
      const timer = new ToolTimer(row)
      this.executions.set(exec, timer)
      if (typeof exec.token === 'symbol') h.parents.set(exec.token, { call: row, rootId: row.parentId ? exec.rootCallId! : callId })
      return timer
    } catch {
      step.partial = true
      return
    }
  }

  tool(exec: object): ToolTimer | undefined { return this.executions.get(exec) }

  /** Count each review once at settlement. Some clean reviews produce no ledger finding. */
  judge(id: string | undefined, m: Readonly<Record<string, number | boolean | undefined>>): void {
    if (!id || !this.enabled || !positive(m.attempts)) return
    const step = this.histories.get(id)?.active
    if (!step) return
    step.judgeAttempts = (step.judgeAttempts ?? 0) + m.attempts
    for (const value of [m.usage_input, m.usage_output, m.usage_cache_read, m.usage_cache_write]) {
      const n = count(value)
      if (n !== undefined) step.judgeTokens = (step.judgeTokens ?? 0) + n
    }
  }

  audit(kind: AuditKind, f: AuditFields): void {
    if (!this.enabled || !f.session) return
    const step = this.histories.get(f.session)?.active
    if (!step) return
    if (kind === 'input_denied' && f.decision === 'deny') step.inputDenied = true
    const sourceTurn = f.labels?.network_source ? Number(f.labels?.from_turn) : NaN
    if (kind === 'output_reviewed' && Number.isSafeInteger(sourceTurn)) {
      const request = step.attempts.at(-1)
      if (request) request.sourceTurn = sourceTurn
    }
    if (!f.call_id) return
    const call = step.calls.find(c => c.id === f.call_id && c.name === f.tool)
    if (!call || call.receipt) return
    switch (kind) {
      case 'tool_denied':
      case 'tool_asked':
        if (Number.isSafeInteger(sourceTurn)) call.sourceTurn = sourceTurn
        call.policy = f.decision === 'deny' ? 'deny' : f.decision === 'warn' ? 'warn' : 'ask'
        if (f.labels?.host_will_auto_reject === 'true') call.approval = 'no-prompt'
        if (label(f.reason_code)) call.reason = f.reason_code
        break
      case 'approval_asked':
        call.approval = 'pending'
        this.approvals.set(call, performance.now())
        break
      case 'approval_decided': {
        const start = this.approvals.get(call)
        if (start === undefined) break
        call.approvalMs = elapsed(start)
        this.approvals.delete(call)
        call.by = f.labels?.decided_by === 'host' ? 'host' : 'plugin'
        call.approval = f.decision === 'allowed-once' || f.decision === 'rejected' || f.decision === 'cancelled'
          ? f.decision : 'unavailable'
        break
      }
      case 'tool_result_flagged': {
        if (f.labels?.phase === 'pre_execute') {
          if (!call.policy) call.policy = 'warn'
          if (label(f.reason_code)) call.reason = f.reason_code
          break
        }
        const categories = f.labels?.categories?.split(',') ?? []
        if (categories.includes('pii')) call.pii = true
        if (categories.includes('network_detail')) call.network = true
        if (categories.includes('credential_leak')) call.credential = true
        const field = f.labels?.source === 'additional_context' ? 'additionalPolicy' : 'resultPolicy'
        if (call[field] !== 'block') call[field] = f.decision === 'block' ? 'block' : 'warn'
        break
      }
      case 'tool_result':
        call.outcome = f.decision === 'ok' ? 'ok' : 'error'
        break
    }
  }

  snapshot(id: string): SessionTrace | undefined {
    const h = this.histories.get(id)
    if (!h) return
    // The host also probes an empty next step to finish each turn. No request was made.
    const steps = h.steps.filter(s => s.attempts.length || s.calls.length || s.inputDenied || s.partial)
    if (steps.length) return structuredClone({ steps, truncated: h.truncated })
  }
}
