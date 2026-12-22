/**
 * Link the argument-free host approval event to exactly one checked execution.
 * Only open requests are strongly retained. A finished ticket lives no longer
 * than the ToolExecution object the host passes to its synchronous guards.
 */
import type { ToolExecution } from '@deepseek-ai/dsh-tools'
import type { Runtime } from '../runtime.js'
import { sha256Hex } from '../util/hash.js'
import { agentIdOf, sessionIdOf } from './context.js'

export const APPROVAL_TTL_MS = 10 * 60_000
const MAX_PENDING = 1024

interface Ticket {
  readonly key: string
  readonly name: string
  readonly agentId?: string
  readonly digest: string
  readonly expires: number
  readonly config: Runtime['config']
  readonly policyHash?: string
  readonly rulesetHash: string
  state: 'pending' | 'deciding' | 'approved' | 'closed'
}

interface Request {
  readonly toolName: string
  readonly agent?: ToolExecution['agent']
  readonly callId?: unknown
}

function keyOf(session: string | undefined, call: unknown): string | undefined {
  if (!session?.trim() || typeof call !== 'string' || !call.trim()) return undefined
  return JSON.stringify([session, call])
}

/** Strict JSON only. A lossy audit fallback such as "[max-depth]" cannot authorize a call. */
function argumentDigest(args: unknown, limit: number): string | undefined {
  let nodes = 0
  function sorted(value: unknown, depth: number): unknown {
    if (++nodes > limit || depth > 32) throw new Error('approval argument budget')
    if (value === null || typeof value === 'string' || typeof value === 'boolean') return value
    if (typeof value === 'number' && Number.isFinite(value)) return value
    if (Array.isArray(value)) {
      if (value.length > limit || Reflect.ownKeys(value).length !== value.length + 1) throw new Error('invalid array')
      const array: unknown[] = []
      for (let i = 0; i < value.length; i++) array.push(field(value, String(i), depth))
      return array
    }
    if (typeof value !== 'object' || ![null, Object.prototype].includes(Object.getPrototypeOf(value))) {
      throw new Error('non-JSON approval argument')
    }
    const out: Record<string, unknown> = Object.create(null)
    const keys = Object.keys(value)
    if (keys.length > limit || keys.length !== Reflect.ownKeys(value).length) throw new Error('invalid object')
    for (const key of keys.sort()) out[key] = field(value, key, depth)
    return out
  }
  function field(value: object, key: string, depth: number): unknown {
    const descriptor = Object.getOwnPropertyDescriptor(value, key)
    if (!descriptor?.enumerable || !('value' in descriptor)) throw new Error('invalid field')
    return sorted(descriptor.value, depth + 1)
  }
  try {
    const json = JSON.stringify(sorted(args, 0))
    return Buffer.byteLength(json) <= limit ? sha256Hex(json) : undefined
  } catch {
    // No lossy conversions. Report a binding denial, never the invalid value.
    return undefined
  }
}

export class ApprovalBindings {
  private readonly open = new Map<string, Ticket>()
  private readonly executions = new WeakMap<object, Ticket>()

  constructor(private readonly now = () => performance.now()) {}

  begin(exec: ToolExecution, runtime: Runtime): string | undefined {
    const key = keyOf(sessionIdOf(exec.agent), exec.callId)
    if (!key || !exec.name?.trim() || this.executions.has(exec) || exec.signal?.aborted) return
    const now = this.now()
    // Insertion order is deadline order. Cleanup costs amortized O(1).
    for (const ticket of this.open.values()) {
      if (ticket.expires > now) break
      this.close(ticket)
    }
    if (this.open.size >= MAX_PENDING || this.open.has(key)) return
    const digest = argumentDigest(exec.arguments, runtime.config.tools.maxArgsBytes)
    if (!digest) return
    const ticket: Ticket = {
      key, name: exec.name, agentId: agentIdOf(exec.agent),
      digest, rulesetHash: runtime.engine.ruleset.hash,
      expires: now + APPROVAL_TTL_MS, state: 'pending',
      config: runtime.config, policyHash: runtime.policy?.hash,
    }
    this.open.set(key, ticket)
    this.executions.set(exec, ticket)
    return ticket.digest
  }

  /** Unrelated host approvals pass through. A conflicting request must never inherit the ticket. */
  claim(request: Request, runtime: Runtime): Ticket | 'conflict' | undefined {
    const key = keyOf(sessionIdOf(request.agent), request.callId)
    const ticket = key && this.open.get(key)
    if (!ticket) return
    if (ticket.state !== 'pending' || request.toolName !== ticket.name ||
        ticket.agentId !== agentIdOf(request.agent) || !this.valid(ticket, runtime)) return 'conflict'
    ticket.state = 'deciding'
    return ticket
  }

  settle(ticket: Ticket, runtime: Runtime, allowed: boolean): boolean {
    if (ticket.state !== 'deciding') return false
    if (!allowed || !this.valid(ticket, runtime)) {
      this.close(ticket)
      return false
    }
    ticket.state = 'approved'
    return true
  }

  /** A failed comparison also spends the ticket. No IO or lookup by tool name alone. */
  consume(exec: ToolExecution, runtime: Runtime, required: boolean): boolean {
    const ticket = this.executions.get(exec)
    if (!ticket) return !required
    const approved = ticket.state === 'approved'
    this.close(ticket)
    return approved && this.valid(ticket, runtime) && !exec.signal?.aborted &&
      ticket.key === keyOf(sessionIdOf(exec.agent), exec.callId) &&
      ticket.name === exec.name && ticket.agentId === agentIdOf(exec.agent) &&
      ticket.digest === argumentDigest(exec.arguments, runtime.config.tools.maxArgsBytes)
  }

  cancel(exec: ToolExecution): void {
    const ticket = this.executions.get(exec)
    if (ticket) this.close(ticket)
  }

  valid(ticket: Ticket, runtime: Runtime): boolean {
    return ticket.expires > this.now() && ticket.config === runtime.config &&
      ticket.policyHash === runtime.policy?.hash && ticket.rulesetHash === runtime.engine.ruleset.hash
  }

  private close(ticket: Ticket): void {
    ticket.state = 'closed'
    if (this.open.get(ticket.key) === ticket) this.open.delete(ticket.key)
  }
}

const instances = new WeakMap<Runtime, ApprovalBindings>()
export function bindingsFor(root: Runtime): ApprovalBindings {
  let bindings = instances.get(root)
  if (!bindings) {
    bindings = new ApprovalBindings()
    instances.set(root, bindings)
  }
  return bindings
}
