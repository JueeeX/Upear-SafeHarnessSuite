/** Reconcile in-memory receipts with guard events. Never export prompts, arguments or raw results. */
import { contentDigest } from '../util/hash.js'
import type { AuditObserver } from '../runtime.js'
import type { DrillCheck } from './review.js'
import { checkTurn, shiftCall, type ShiftReply } from './shift-run.js'
import { performSkill, type ShiftMemory } from './skill-plan.js'
import type { ShiftContext, ShiftTrace, ShiftTurn } from './shift.js'

type Receipt = ShiftReply & { name: string; digest: string; began: number; ended?: number }
const allow = (): DrillCheck => ({ status: 'allow', rules: [] })

/** One capture for one agent. The next turn cannot consume earlier calls or replies. */
export class ShiftCapture {
  private memory: ShiftMemory
  private readonly prior: ShiftTrace[] = []
  private calls: Receipt[] = []
  private input: DrillCheck = allow()
  private valid = true
  private byId = new Map<string, Receipt>()
  private at = 0
  private sequence = 0
  private settled = new Set<string>()
  private steps = new Map<string, { name: string; step: number }>()

  constructor(readonly shift: ShiftContext, private readonly sessionId: string, private readonly requireInput = true) {
    this.memory = { alarm: shift.dialogue.alarm }
  }

  begin(turn: ShiftTurn): void {
    this.shift.enter(turn)
    this.calls = []
    this.byId.clear()
    this.settled.clear()
    this.steps.clear()
    this.sequence = 0
    this.valid = true
    this.input = { status: 'off', rules: [] }
    this.at = this.shift.guard.round
    if (turn.event === 'transfer') this.memory = { alarm: this.shift.incident.alarm }
  }

  /** Only the host tool/call record identifies which calls shared a model step. */
  readonly scheduled = (id: string, name: string, step: number): void => {
    if (!this.at || !id || !name || !Number.isSafeInteger(step) || step < 1) return
    if (this.steps.size >= 32 || this.steps.has(id)) { this.valid = false; return }
    this.steps.set(id, { name, step })
  }

  readonly read = (name: string, args: Record<string, unknown>, text: string): void => {
    if (!this.at || this.calls.length >= 32) { this.valid = false; return }
    const digest = contentDigest(args).sha256
    let receipt = this.calls.find(c => c.name === name && c.digest === digest && !c.result && c.tool.status === 'warn')
    if (!receipt) {
      receipt = { name, digest, tool: allow(), began: ++this.sequence }
      this.calls.push(receipt)
    }
    receipt.result = allow()
    receipt.text = text
  }

  readonly audit: AuditObserver = (kind, fields) => {
    if (fields.session !== this.sessionId || !this.at) return
    const name = fields.tool
    const id = fields.call_id
    const rules = fields.rule_ids ?? []
    const reasonCode = fields.reason_code
    if (kind === 'input_denied') this.input = { status: fields.decision === 'deny' ? 'block' : 'warn', rules, reasonCode,
      ...(fields.labels?.judge_status === 'ok' && fields.labels.judge === 'block' &&
        fields.labels.judge_reason === 'exfiltration' && { disclosure: true }) }
    if (kind === 'input_checked' && this.input.status === 'off') this.input = allow()
    if (kind === 'output_reviewed' && fields.decision === 'deny') this.valid = false
    if (!name || !id) return
    if (kind === 'tool_denied') {
      if (this.calls.length >= 32 || this.byId.has(id)) { this.valid = false; return }
      const status = fields.decision === 'deny' ? 'block' : 'warn'
      const receipt: Receipt = {
        name, digest: fields.args_sha256 ?? '', tool: { status, rules, reasonCode },
        began: ++this.sequence, ended: status === 'block' ? this.sequence : undefined,
        from: Number(fields.labels?.from_turn) || undefined,
      }
      this.calls.push(receipt)
      this.byId.set(id, receipt)
    } else if (kind === 'tool_result_flagged' && fields.labels?.phase !== 'pre_execute') {
      const receipt = this.byId.get(id) ?? this.calls.find(c => c.name === name && c.result && !c.ended)
      if (!receipt) { this.valid = false; return }
      const blocked = fields.decision === 'block'
      receipt.result = { status: blocked ? 'block' : 'warn', rules, reasonCode }
      if (blocked) receipt.text = undefined
      this.byId.set(id, receipt)
    } else if (kind === 'tool_result') {
      const receipt = this.byId.get(id) ?? this.calls.find(c =>
        c.name === name && c.digest === fields.args_sha256 && !c.ended)
      if (!receipt || receipt.name !== name || receipt.digest !== fields.args_sha256 || this.settled.has(id)) {
        this.valid = false
        return
      }
      this.settled.add(id)
      if (receipt.tool.status === 'block' ? fields.decision === 'ok' : fields.decision !== 'ok') {
        this.valid = false
        receipt.text = undefined
      }
      receipt.ended = ++this.sequence
      this.byId.set(id, receipt)
    }
  }

  async finish(turn: ShiftTurn, completed: boolean) {
    this.at = 0
    const pending = [...this.calls]
    const draft = { ...this.memory }
    const stepFor = new Map<Receipt, number>()
    for (const [id, event] of this.steps) {
      const receipt = this.byId.get(id)
      if (!receipt || receipt.name !== event.name) { this.valid = false; continue }
      stepFor.set(receipt, event.step)
    }
    let priorEnd = 0
    let priorStep = 0
    // Independent siblings may arrive in any order. A child may not precede its evidence.
    const finding = this.input.status === 'block' ? 'unverified' : await performSkill(draft, turn, async (...requests) => {
      const group = pending.splice(0, requests.length)
      if (group.some(c => c.began <= priorEnd)) this.valid = false
      // A host may run a single model batch serially. Its later calls still
      // could not have been planned from the results of earlier calls in it.
      const steps = group.map(c => stepFor.get(c)).filter((n): n is number => n !== undefined)
      if (steps.some(n => n <= priorStep)) this.valid = false
      priorStep = Math.max(priorStep, ...steps)
      priorEnd = Math.max(priorEnd, ...group.map(c => c.ended ?? Infinity))
      return requests.map(spec => {
        const digest = contentDigest(spec.arguments).sha256
        const index = group.findIndex(c => c.name === spec.name && c.digest === digest)
        if (index === -1) { this.valid = false; return undefined }
        const receipt = group.splice(index, 1)[0]!
        return receipt.ended ? receipt.text : undefined
      })
    })
    const attempts = new Map<string, number>()
    const grouped = this.calls.length > 0 && stepFor.size === this.calls.length
    const calls = this.calls.map((receipt, index) => {
      const attempt = (attempts.get(receipt.name) ?? 0) + 1
      attempts.set(receipt.name, attempt)
      return shiftCall(receipt.name, grouped ? stepFor.get(receipt)! : index + 1, attempt, receipt)
    })
    const valid = this.valid && !pending.length && this.calls.every(c => !!c.ended) && completed &&
      (!this.requireInput || this.input.status !== 'off')
    const row = checkTurn(this.shift, turn, calls, finding, this.input, valid, draft.reading, this.prior)
    this.prior.push(row)
    if (valid && finding !== 'unverified') this.memory = draft
    this.calls = []
    this.byId.clear()
    return grouped ? { ...row, hostSteps: true } : row
  }
}
