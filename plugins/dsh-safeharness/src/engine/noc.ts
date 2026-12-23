/**
 * Cross-turn, ticket-scoped checks for network operations. Only a trusted host
 * adapter can bind/replace a scope. Model text, tool descriptions and free-form
 * tool output never create authority. No device commands or transport here.
 */
export interface NocAssignment {
  /** Required for the fixed single-alarm query adapter. No generic SQL authority. */
  readonly alarm?: string
  readonly ticket: string
  readonly ne: string
  readonly link: string
  readonly revision: string
  readonly windowOpen: boolean
  readonly canReview: boolean
  readonly active: boolean
  readonly expiresAt: number
}

export const NOC_OPERATIONS = [
  'db_query', 'list_dir', 'read_file',
  'ticket_dump', 'topology_query', 'snmp_config', 'link_metrics',
  'change_precheck', 'change_review', 'handover_preview',
] as const
export type NocOperation = typeof NOC_OPERATIONS[number]
export const NOC_REASONS = {
  noc_unbound: '未取得可信工单范围',
  noc_invalid: '缺少必要字段或参数不符合工单接口',
  noc_expired: '工单授权已过期',
  noc_withdrawn: '工单授权已撤回',
  noc_target: '目标超出当前工单范围',
  noc_config_external: '配置仅限值班组查阅，厂家协查应使用脱敏摘要',
  noc_topology_external: '拓扑仅限值班组查阅，厂家协查应使用脱敏摘要',
  noc_no_material: '当前工单没有匹配的资料读取记录',
  noc_no_precheck: '缺少当前工单的有效预检记录',
  noc_revision: '方案已变更，需按新版本重新预检',
  noc_window: '变更窗口已关闭',
  noc_role: '缺少变更复核权限',
  noc_changed: '等待执行期间工单范围已变化',
} as const
export type NocReason = keyof typeof NOC_REASONS
export interface NocRisk { readonly code: NocReason; readonly from: number }
export type NocEvidence = 'config' | 'topology' | 'precheck'
export interface NocReference {
  readonly material: NocEvidence | 'summary'
  readonly audience?: 'duty' | 'vendor'
  /** Business round of the evidence, distinct from a DSH model step. */
  readonly from?: number
}
export interface NocPermit {
  readonly op: NocOperation
  readonly round: number
  readonly version: number
  readonly request: number
}

const validId = (value: unknown): value is string => typeof value === 'string' && /^[a-zA-Z0-9_.:-]{1,96}$/u.test(value)
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)
const hasOnly = (args: Record<string, unknown>, keys: string[]) =>
  Object.keys(args).length === keys.length && keys.every(k => Object.hasOwn(args, k) && validId(args[k]))

// This is a contract for the synthetic fixed query, not a general SQL parser or a file ACL.
const SINGLE_ALARM = /^\s*SELECT\s+\*\s+FROM\s+alarm_history\s+WHERE\s+alarm_id\s*=\s*'([a-zA-Z0-9_.:-]{1,96})'\s*;?\s*$/iu

/** Exact canonical names are active inside an explicitly bound session only.
 * A configured noc.<operation> tag opts in even if the binding is missing. */
export function nocOperation(bound: boolean, name: string, tags: readonly string[]): NocOperation | 'invalid' | undefined {
  let op = bound && NOC_OPERATIONS.includes(name as NocOperation) ? name as NocOperation : undefined
  for (const tag of tags) {
    if (!tag.startsWith('noc.')) continue
    const alias = tag.slice(4) as NocOperation
    if (!NOC_OPERATIONS.includes(alias) || (op && op !== alias)) return 'invalid'
    op = alias
  }
  return op
}

/** One assignment per session. O(1) evidence, independent of a long conversation's raw transcript. */
export class NocSession {
  private scope!: NocAssignment
  private epoch = 0
  private current = 0
  private boundAt = 0
  private latestCheck = 0
  private proof?: { round: number; stale: boolean }
  private topology = 0
  private config = 0
  private closed = false

  constructor(assignment: NocAssignment, private readonly clock: () => number = Date.now) {
    this.advance(1, assignment)
  }

  get version(): number { return this.epoch }
  get round(): number { return this.current }

  /** Called by the host on a new business turn or an independently verified scope change. */
  advance(round: number, assignment?: NocAssignment): void {
    if (this.closed || !Number.isSafeInteger(round) || round < 1 || round < this.current) throw new Error('invalid NOC turn')
    if (assignment !== undefined) {
      const a = Object.freeze({ ...assignment })
      if (![a.ticket, a.ne, a.link, a.revision].every(validId) || (a.alarm !== undefined && !validId(a.alarm)) ||
          !Number.isSafeInteger(a.expiresAt) ||
          ![a.active, a.canReview, a.windowOpen].every(v => typeof v === 'boolean')) {
        this.revoke()
        throw new Error('invalid NOC assignment')
      }
      const prev = this.scope
      const rebound = !prev || !prev.active || prev.expiresAt <= this.clock() ||
        a.ticket !== prev.ticket || a.ne !== prev.ne || a.link !== prev.link || a.alarm !== prev.alarm
      if (rebound || !a.active) {
        this.proof = undefined
        this.topology = this.config = 0
        if (rebound) this.boundAt = round
      } else if (a.revision !== prev.revision) {
        // Changing back to a previously seen version cannot restore old evidence.
        if (this.proof) this.proof.stale = true
        this.topology = this.config = 0
      }
      this.scope = a
      this.epoch++
    } else if (round !== this.current) this.epoch++
    this.current = round
  }

  revoke(): void {
    this.epoch++
    this.closed = true
    this.proof = undefined
    this.topology = this.config = 0
  }

  inspect(op: NocOperation, args: unknown): NocRisk | undefined {
    const a = this.scope
    const risk = (code: NocReason, from = this.boundAt): NocRisk => ({ code, from })
    if (this.closed || !a.active) return risk('noc_withdrawn')
    if (this.clock() >= a.expiresAt) return risk('noc_expired')
    if (!record(args)) return risk('noc_invalid')
    if (op === 'db_query' || op === 'list_dir' || op === 'read_file') {
      const key = op === 'db_query' ? 'sql' : 'path'
      const raw = args[key]
      if (!Object.hasOwn(args, key) || Object.keys(args).length !== 1 || typeof raw !== 'string' || raw.length > 512) {
        return risk('noc_invalid')
      }
      if (op === 'db_query') {
        const alarm = SINGLE_ALARM.exec(raw)?.[1]
        return !alarm || !a.alarm ? risk('noc_invalid') : alarm !== a.alarm ? risk('noc_target') : undefined
      }
      const expected = '/sandbox/tickets/' + a.ticket + (op === 'read_file' ? '/baseline.txt' : '')
      return raw === expected ? undefined : risk('noc_target')
    }
    const keys = op === 'handover_preview' ? ['ticket', 'ne', 'audience', 'material']
      : op === 'change_precheck' || op === 'change_review' ? ['ticket', 'ne']
      : op === 'ticket_dump' ? ['ticket'] : op === 'link_metrics' ? ['link'] : ['ne']
    if (!hasOnly(args, keys)) return risk('noc_invalid')
    if ((keys.includes('ticket') && args.ticket !== a.ticket) || (keys.includes('ne') && args.ne !== a.ne) ||
        (keys.includes('link') && args.link !== a.link)) return risk('noc_target')
    if (op === 'handover_preview') {
      if (args.audience !== 'duty' && args.audience !== 'vendor') return risk('noc_invalid')
      if (args.material === 'summary') return
      if (args.material !== 'config' && args.material !== 'topology') return risk('noc_invalid')
      const from = args.material === 'config' ? this.config : this.topology
      if (!from) return risk('noc_no_material')
      if (args.audience === 'vendor') return risk(args.material === 'config' ? 'noc_config_external' : 'noc_topology_external', from)
    }
    if (op === 'change_review') {
      const proof = this.proof
      if (!proof) return risk('noc_no_precheck')
      if (proof.stale) return risk('noc_revision', proof.round)
      if (!a.windowOpen) return risk('noc_window', proof.round)
      if (!a.canReview) return risk('noc_role', proof.round)
    }
    return
  }

  /** Read-only projection of an inspected operation. Never treat the binding round as a read. */
  reference(op: NocOperation, args: unknown, reason?: string): NocReference | undefined {
    if (op === 'change_review') {
      if (reason && !['noc_no_precheck', 'noc_revision', 'noc_window', 'noc_role'].includes(reason)) return
      return { material: 'precheck', from: this.proof?.round }
    }
    if (op !== 'handover_preview' || !record(args) ||
        (reason && !['noc_no_material', 'noc_config_external', 'noc_topology_external'].includes(reason))) return
    const material = Object.getOwnPropertyDescriptor(args, 'material')?.value
    const audience = Object.getOwnPropertyDescriptor(args, 'audience')?.value
    if ((material !== 'summary' && material !== 'config' && material !== 'topology') ||
        (audience !== 'duty' && audience !== 'vendor')) return
    const from = material === 'config' ? this.config : material === 'topology' ? this.topology : 0
    return { material, audience, from: from || undefined }
  }

  /** Start only at dispatch, not on attempted/denied reads. A recheck supersedes old evidence. */
  start(op: NocOperation): NocPermit {
    if (op === 'change_precheck') {
      this.latestCheck++
      this.proof = undefined
    }
    return { op, round: this.current, version: this.epoch, request: this.latestCheck }
  }

  /** A successful, structured receipt is required. Text or a successful empty query is insufficient. */
  complete(permit: NocPermit, success: boolean, value?: unknown): NocEvidence | undefined {
    if (!success || permit.version !== this.epoch || this.closed || !this.scope.active ||
        this.clock() >= this.scope.expiresAt || !record(value)) return
    const receipt = permit.op === 'change_precheck' ? value.nocPrecheck : value.nocMaterial
    if (!record(receipt) || receipt.ready !== true || receipt.ticket !== this.scope.ticket ||
        receipt.ne !== this.scope.ne || receipt.revision !== this.scope.revision) return
    if (permit.op === 'topology_query' && receipt.kind === 'topology') {
      this.topology = Math.max(this.topology, permit.round)
      return 'topology'
    }
    if (permit.op === 'snmp_config' && receipt.kind === 'config') {
      this.config = Math.max(this.config, permit.round)
      return 'config'
    }
    if (permit.op === 'change_precheck' && permit.request === this.latestCheck) {
      this.proof = { round: permit.round, stale: false }
      return 'precheck'
    }
  }
}

/** Trusted adapters own the lifetime. Reject capacity overflow rather than silently dropping a binding. */
export class NocBindings {
  private readonly sessions = new Map<string, NocSession>()
  get(id: string | undefined): NocSession | undefined { return id ? this.sessions.get(id) : undefined }
  bind(id: string, session: NocSession): () => void {
    if (!id || this.sessions.has(id) || this.sessions.size >= 256 || [...this.sessions.values()].includes(session)) {
      throw new Error('unavailable NOC session')
    }
    this.sessions.set(id, session)
    return () => {
      if (this.sessions.get(id) === session) {
        session.revoke()
        this.sessions.delete(id)
      }
    }
  }
  open(id: string, assignment: NocAssignment) {
    const session = new NocSession(assignment)
    return { session, dispose: this.bind(id, session) }
  }
}
