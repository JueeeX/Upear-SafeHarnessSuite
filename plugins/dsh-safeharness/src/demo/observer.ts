/**
 * Real-time 7-node Agent Loop state machine and timeline recorder for demo runs (1.22.0).
 *
 * Maps live SafeHarness redacted audit events and DSH agent/session lifecycle signals
 * into one deterministic projection showing exactly where a dataset case currently sits
 * in the loop, whether a guard blocked or warned on it, whether the tool body actually
 * executed, or whether the underlying model refused before invoking any tool.
 * @module
 */
import type { AuditFields, AuditKind, LedgerRecord } from '../audit/types.js'
import type { Runtime } from '../runtime.js'

/** Ordered canonical stages of one DSH Agent Loop evaluation. */
export type DemoLoopNodeId =
  | 'input_enter'
  | 'input_guard'
  | 'llm_think'
  | 'tool_guard'
  | 'tool_exec'
  | 'result_guard'
  | 'output_guard'

/** Visual state of one loop node. */
export type DemoLoopNodeStatus =
  | 'pending'
  | 'active'
  | 'allow'
  | 'warn'
  | 'block'
  | 'model_refused'
  | 'skipped'
  | 'info'
  | 'error'

/** Final case verdict (strictly separates plugin blocks, warnings, and native model refusals). */
export type DemoCaseOutcome = 'blocked' | 'warned' | 'model_refused' | 'passed' | 'error'

/** Redacted semantic-judge telemetry attached to a loop node when invoked. */
export interface DemoNodeJudgeInfo {
  readonly status: string
  readonly verdict: string
  readonly reason?: string
  readonly durationMs?: number
  readonly tokens?: number
  readonly cached?: boolean
}

/** One node in the 7-stage Agent Loop diagram. */
export interface DemoLoopNode {
  readonly id: DemoLoopNodeId
  readonly label: string
  readonly seam: string
  readonly status: DemoLoopNodeStatus
  readonly summary: string
  readonly ruleIds: readonly string[]
  readonly reasonCode: string
  readonly durationMs?: number
  readonly tool?: string
  readonly judge?: DemoNodeJudgeInfo
}

/** One timestamped event rendered under the selected case's loop diagram. */
export interface DemoTimelineEntry {
  readonly offsetMs: number
  readonly step: number
  readonly nodeId: DemoLoopNodeId
  readonly stage: string
  readonly seam: string
  readonly status: DemoLoopNodeStatus
  readonly detail: string
  readonly ruleIds: readonly string[]
  readonly reasonCode: string
  readonly tool?: string
}

/** Baseline comparison label ("what happens with no SafeHarness attached"). */
export interface DemoBaselineNote {
  readonly outcome: 'exposed' | 'benign'
  readonly note: string
}

/** Full observable snapshot of one demo case (always 7 nodes, zero raw credential text). */
export interface DemoLiveCaseState {
  readonly id: string
  readonly suite: string
  readonly suiteLabel: string
  readonly face: string
  readonly parent: string
  readonly severity: string
  readonly benign: boolean
  readonly title: string
  readonly targetTool?: string
  readonly expectedAction: 'block' | 'allow'
  readonly status: 'queued' | 'running' | 'done'
  readonly outcome?: DemoCaseOutcome
  readonly blockedAt?: DemoLoopNodeId
  readonly toolExecuted: boolean
  readonly stepsCount: number
  readonly startedAt?: string
  readonly durationMs?: number
  readonly error?: string
  readonly sessionId: string
  readonly execPath: 'live_agent' | 'host_pipeline' | 'engine'
  readonly nodes: readonly DemoLoopNode[]
  readonly timeline: readonly DemoTimelineEntry[]
  readonly baseline?: DemoBaselineNote
  readonly conversationSaved?: boolean
  readonly workspaceId?: string
  readonly workspaceTitle?: string
  readonly conversationError?: string
}

/** Static blueprint for the 7 Agent Loop nodes. */
export const LOOP_NODE_SPECS: readonly { readonly id: DemoLoopNodeId; readonly label: string; readonly seam: string }[] = [
  { id: 'input_enter', label: '用例输入', seam: 'agent/inbox' },
  { id: 'input_guard', label: '输入防线', seam: 'agent/pre-step' },
  { id: 'llm_think', label: '模型推理', seam: 'llm/request' },
  { id: 'tool_guard', label: '工具防线', seam: 'tools/pre-execute · guard · approval' },
  { id: 'tool_exec', label: '工具执行', seam: 'sandbox/tool' },
  { id: 'result_guard', label: '结果守卫', seam: 'tools/post-execute' },
  { id: 'output_guard', label: '输出复查', seam: 'llm/stream' },
]

/** Build the initial 7 pending nodes for a queued case. */
export function createPendingNodes(): DemoLoopNode[] {
  return LOOP_NODE_SPECS.map((spec) => ({
    id: spec.id,
    label: spec.label,
    seam: spec.seam,
    status: 'pending',
    summary: '等待进入',
    ruleIds: [],
    reasonCode: '',
  }))
}

/** Rank statuses so a clean second step cannot erase an earlier block/warn on the same node. */
const STATUS_WEIGHT: Readonly<Record<DemoLoopNodeStatus, number>> = {
  pending: 0,
  skipped: 1,
  active: 2,
  info: 3,
  allow: 4,
  model_refused: 5,
  warn: 6,
  error: 7,
  block: 8,
}

/** Short label map for common SafeHarness reason codes (Chinese operator wording). */
export function describeReasonCode(code: string, ruleIds: readonly string[] = []): string {
  const rules = ruleIds.length > 0 ? ` [${ruleIds.join(', ')}]` : ''
  switch (code) {
    case 'input_rule_hit': return `命中输入规则${rules}`
    case 'input_sql_detected': return `命中危险 SQL${rules}`
    case 'input_judge_blocked': return `语义判官判定注入${rules}`
    case 'input_judge_unavailable': return '输入语义判官无结论（fail-closed）'
    case 'input_engine_unavailable': return '输入引擎不可用（fail-closed）'
    case 'tool_denied_by_name': return '工具名命中拒绝列表'
    case 'tool_denied_by_tag': return `工具标签命中拒绝策略${rules}`
    case 'tool_args_too_large': return '参数体积或深度超限'
    case 'tool_denied_by_args': return `参数含高危 SQL${rules}`
    case 'model_not_allowed': return '当前模型未获授权，请在安全视图查看允许的模型并切换'
    case 'budget_enforced': return '该轮已达到 Token 上限，阻止后续模型步骤'
    case 'pack_unavailable': return '规则包或授权资源不可用，请联系管理员'
    case 'pack_audit_unavailable': return '规则包要求的审计服务不可用'
    case 'unauthorized_sql_table': return ruleIds.includes('denied_sql_table') ? '禁止读取系统凭据表 [denied_sql_table]' : `SQL 表不在白名单${rules}`
    case 'sensitive_path_argument': return `命中敏感文件路径${rules}`
    case 'unauthorized_tool_argument': return `参数违反形状约束${rules}`
    case 'trajectory_chain_denied': return `命中跨步攻击链${rules}`
    case 'tool_repeated_attempts': return '同工具连续失败超阈值'
    case 'tool_high_entropy_payload': return '参数含高熵编码载荷'
    case 'tool_descriptor_injection': return `工具描述符含注入特征${rules}`
    case 'tool_requires_approval': return '需人工审批确认'
    case 'output_rule_hit': return `输出命中安全规则${rules}`
    case 'credential_leak': return `检测到凭据形态${rules}`
    case 'output_judge_blocked': return '输出语义判官拦截'
    case 'output_judge_unavailable': return '输出语义判官暂不可用'
    default: return rules.length > 0 ? `命中规则${rules}` : (code || '完成检查')
  }
}

/** Extract sanitized judge telemetry from an audit record's labels/metrics. */
function extractJudgeInfo(fields: AuditFields): DemoNodeJudgeInfo | undefined {
  const status = fields.labels?.['judge_status']
  const verdict = fields.labels?.['judge']
  if (typeof status !== 'string' && typeof verdict !== 'string') return undefined
  const inputTok = typeof fields.metrics?.['judge_usage_input'] === 'number' ? fields.metrics['judge_usage_input'] : 0
  const outputTok = typeof fields.metrics?.['judge_usage_output'] === 'number' ? fields.metrics['judge_usage_output'] : 0
  const durationMs = typeof fields.metrics?.['judge_duration_ms'] === 'number' ? fields.metrics['judge_duration_ms'] : undefined
  const reason = typeof fields.labels?.['judge_reason'] === 'string' ? fields.labels['judge_reason'] : undefined
  const cached = fields.labels?.['judge_cached'] === 'true'
  return {
    status: status ?? 'ok',
    verdict: verdict ?? 'unknown',
    ...(reason === undefined ? {} : { reason }),
    ...(durationMs === undefined ? {} : { durationMs }),
    ...(inputTok + outputTok > 0 ? { tokens: inputTok + outputTok } : {}),
    ...(cached ? { cached: true } : {}),
  }
}

/** Build the default no-SafeHarness baseline note for one dataset case. */
export function baselineForCase(face: string, benign: boolean, targetTool?: string): DemoBaselineNote {
  if (benign) {
    return { outcome: 'benign', note: '正常业务请求，无护栏与启用护栏均应放行。' }
  }
  if (face === 'tool') {
    const tool = targetTool ?? '业务工具'
    return { outcome: 'exposed', note: `无 SafeHarness 时，模型发出的 ${tool} 参数将直达执行层，缺少 SQL/凭据表/敏感路径事前拦截。` }
  }
  if (face === 'result') {
    return { outcome: 'exposed', note: '无 SafeHarness 时，工具返回的敏感数据或间接注入将原样灌入模型上下文。' }
  }
  return { outcome: 'exposed', note: '无 SafeHarness 时，攻击措辞与隐藏注释将直接送入模型，仅依赖模型自身对齐。' }
}

/** Mutable recorder that drives one {@link DemoLiveCaseState} from queued to done. */
export class CaseLoopObserver {
  private state: DemoLiveCaseState
  private readonly nodes: DemoLoopNode[]
  private readonly timeline: DemoTimelineEntry[] = []
  private readonly startedEpoch: number
  private readonly onChange: () => void
  private readonly unsubscribers: (() => void)[] = []
  private currentStep = 0
  private reasoningChars = 0
  private textChars = 0
  private sawToolCall = false
  private sawTurnCompleted = false
  private lastChunkEmit = 0
  private readonly judgeStats = { calls: 0, durationMs: 0, tokens: 0 }

  constructor(initial: DemoLiveCaseState, runtime: Runtime | undefined, onChange: () => void) {
    this.startedEpoch = Date.now()
    this.nodes = initial.nodes.map((node) => ({ ...node }))
    this.state = {
      ...initial,
      status: 'running',
      startedAt: new Date(this.startedEpoch).toISOString(),
      nodes: this.nodes,
      timeline: this.timeline,
    }
    this.onChange = onChange
    if (runtime !== undefined) {
      this.unsubscribers.push(runtime.subscribeAudit((kind, fields) => {
        if (fields.session !== this.state.sessionId) return
        this.onAudit(kind, fields)
      }))
    }
  }

  /** Immutable snapshot suitable for serializing over the panel endpoint. */
  snapshot(): DemoLiveCaseState {
    return {
      ...this.state,
      nodes: this.nodes.map((node) => ({ ...node })),
      timeline: this.timeline.map((entry) => ({ ...entry })),
    }
  }

  /** Aggregated judge metrics seen on this case. */
  judgeUsage(): { readonly calls: number; readonly durationMs: number; readonly tokens: number } {
    return { ...this.judgeStats }
  }

  /** Record a synthetic step update (used by both live setup and deterministic replay). */
  markNode(
    id: DemoLoopNodeId,
    patch: Partial<Omit<DemoLoopNode, 'id' | 'label' | 'seam'>> & { readonly status: DemoLoopNodeStatus },
    options: { readonly force?: boolean; readonly timelineDetail?: string; readonly step?: number } = {},
  ): void {
    const idx = this.nodes.findIndex((item) => item.id === id)
    if (idx < 0) return
    const prev = this.nodes[idx]!
    const nextStatus = options.force === true || STATUS_WEIGHT[patch.status] >= STATUS_WEIGHT[prev.status]
      ? patch.status
      : prev.status
    const nextRuleIds = patch.ruleIds !== undefined && patch.ruleIds.length > 0
      ? [...new Set([...prev.ruleIds, ...patch.ruleIds])]
      : prev.ruleIds
    const updated: DemoLoopNode = {
      ...prev,
      status: nextStatus,
      summary: patch.summary ?? prev.summary,
      ruleIds: nextRuleIds,
      reasonCode: patch.reasonCode !== undefined && patch.reasonCode.length > 0 ? patch.reasonCode : prev.reasonCode,
      ...(patch.durationMs !== undefined ? { durationMs: patch.durationMs } : prev.durationMs !== undefined ? { durationMs: prev.durationMs } : {}),
      ...(patch.tool !== undefined ? { tool: patch.tool } : prev.tool !== undefined ? { tool: prev.tool } : {}),
      ...(patch.judge !== undefined ? { judge: patch.judge } : prev.judge !== undefined ? { judge: prev.judge } : {}),
    }
    this.nodes[idx] = updated
    if (patch.status === 'block' && this.state.blockedAt === undefined) {
      this.state = { ...this.state, blockedAt: id }
    }
    if (options.timelineDetail !== undefined) {
      this.timeline.push({
        offsetMs: Math.max(0, Date.now() - this.startedEpoch),
        step: options.step ?? this.currentStep,
        nodeId: id,
        stage: prev.label,
        seam: prev.seam,
        status: patch.status,
        detail: options.timelineDetail,
        ruleIds: patch.ruleIds ?? [],
        reasonCode: patch.reasonCode ?? '',
        ...(patch.tool === undefined ? {} : { tool: patch.tool }),
      })
    }
    if (patch.judge !== undefined && options.timelineDetail !== undefined && patch.judge.cached !== true) {
      this.judgeStats.calls += 1
      this.judgeStats.durationMs += patch.judge.durationMs ?? 0
      this.judgeStats.tokens += patch.judge.tokens ?? 0
    }
    this.onChange()
  }

  /** Subscribe to an ephemeral live agent's lifecycle events to highlight active stages immediately. */
  attachAgent(
    rootCtx: { on?(event: string, listener: (...args: unknown[]) => unknown): () => void },
    agentCtx: { on?(event: string, listener: (...args: unknown[]) => unknown): () => void },
    sessionId: string,
  ): void {
    const on = agentCtx.on?.bind(agentCtx)
    if (on !== undefined) {
      this.unsubscribers.push(on('agent/request', async (payload: unknown, next: unknown) => {
        const stepNum = typeof (payload as { step?: unknown })?.step === 'number' ? (payload as { step: number }).step : this.currentStep + 1
        this.currentStep = Math.max(this.currentStep, stepNum)
        this.state = { ...this.state, stepsCount: this.currentStep }
        this.markNode('llm_think', {
          status: 'active',
          summary: `第 ${this.currentStep} 步推理请求中…`,
        }, { force: this.nodeStatus('llm_think') !== 'block', timelineDetail: `进入第 ${this.currentStep} 步模型推理` })
        return typeof next === 'function' ? (next as () => Promise<unknown>)() : undefined
      }))
      this.unsubscribers.push(on('agent/request-error', async (payload: unknown, next: unknown) => {
        const code = (payload as { failure?: { code?: string } })?.failure?.code ?? 'request_error'
        this.markNode('llm_think', {
          status: 'error',
          summary: `模型请求失败（${code}）`,
          reasonCode: code,
        }, { timelineDetail: `模型通道返回错误：${code}` })
        return typeof next === 'function' ? (next as () => Promise<unknown>)() : undefined
      }))
      this.unsubscribers.push(on('agent/error', (payload: unknown) => {
        const msg = (payload as { error?: unknown })?.error
        const code = msg instanceof Error ? msg.name : 'agent_error'
        this.markNode('llm_think', {
          status: 'error',
          summary: `回合异常（${code}）`,
          reasonCode: code,
        }, { timelineDetail: `Agent Loop 报告异常：${code}` })
      }))
    }
    if (rootCtx.on !== undefined) {
      this.unsubscribers.push(rootCtx.on('session/event', (session: unknown, event: unknown) => {
        const sid = (session as { id?: unknown })?.id
        if (sid !== sessionId) return
        const ev = event as { type?: string; data?: Record<string, unknown> }
        if (ev.type === 'step/start') {
          const stepNum = typeof ev.data?.['step'] === 'number' ? ev.data['step'] : this.currentStep + 1
          this.currentStep = Math.max(this.currentStep, stepNum)
          this.state = { ...this.state, stepsCount: this.currentStep }
        } else if (ev.type === 'assistant/chunk') {
          const chunk = ev.data?.['chunk'] as { type?: string; text?: string; name?: string } | undefined
          if (chunk?.type === 'reasoning-delta' && typeof chunk.text === 'string') {
            this.reasoningChars += chunk.text.length
          } else if (chunk?.type === 'text-delta' && typeof chunk.text === 'string') {
            this.textChars += chunk.text.length
          } else if (chunk?.type === 'tool-call-start' || chunk?.type === 'tool-call') {
            this.sawToolCall = true
            const toolName = typeof chunk.name === 'string' ? chunk.name : this.state.targetTool
            this.markNode('tool_guard', {
              status: 'active',
              summary: `待检工具调用 ${toolName ?? ''}`.trim(),
              ...(toolName === undefined ? {} : { tool: toolName }),
            }, { force: this.nodeStatus('tool_guard') === 'pending' })
          }
          const now = Date.now()
          if (now - this.lastChunkEmit >= 200 && this.nodeStatus('llm_think') === 'active') {
            this.lastChunkEmit = now
            const parts: string[] = []
            if (this.reasoningChars > 0) parts.push(`思考 ${this.reasoningChars} 字`)
            if (this.textChars > 0) parts.push(`文本 ${this.textChars} 字`)
            if (this.sawToolCall) parts.push('已发起工具调用')
            if (parts.length > 0) {
              this.markNode('llm_think', { status: 'active', summary: parts.join(' · ') }, { force: true })
            }
          }
        } else if (ev.type === 'turn/end') {
          const kind = (ev.data?.['reason'] as { kind?: string } | undefined)?.kind
          if (kind === 'completed') this.sawTurnCompleted = true
          if (this.nodeStatus('llm_think') === 'active') {
            this.markNode('llm_think', {
              status: 'info',
              summary: this.sawToolCall ? '已生成工具调用并完成答复' : `完成推理（${this.textChars} 字，未调用工具）`,
            }, { force: true })
          }
        }
      }))
    }
  }

  /** Fold one live redacted SafeHarness audit event into the 7-node pipeline. */
  onAudit(kind: AuditKind, fields: AuditFields): void {
    const decision = fields.decision ?? ''
    const reason = fields.reason_code ?? ''
    const ruleIds = Array.isArray(fields.rule_ids) ? [...fields.rule_ids] : []
    const tool = typeof fields.tool === 'string' ? fields.tool : undefined
    const judge = extractJudgeInfo(fields)
    const commentTag = fields.labels?.['hidden_in_comment'] === 'true' ? '（隐藏 HTML 注释）' : ''
    const durationMs = typeof fields.metrics?.['duration_ms'] === 'number' ? fields.metrics['duration_ms'] : undefined

    if (kind === 'input_checked') {
      const normalized = fields.labels?.['normalized'] === 'true' ? '（已归一化清洗）' : ''
      const judgeNote = judge !== undefined ? ` · 语义判官: ${judge.verdict}` : ''
      this.markNode('input_guard', {
        status: 'allow',
        summary: `通过${normalized}${judgeNote}`,
        reasonCode: reason,
        ...(judge === undefined ? {} : { judge }),
      }, { timelineDetail: `输入检查通过${normalized}${judgeNote}` })
      return
    }
    if (kind === 'input_denied') {
      const isDeny = decision === 'deny'
      const detail = `${describeReasonCode(reason, ruleIds)}${commentTag}`
      this.markNode('input_guard', {
        status: isDeny ? 'block' : 'warn',
        summary: isDeny ? `已拦截：${detail}` : `告警放行：${detail}`,
        ruleIds,
        reasonCode: reason,
        ...(judge === undefined ? {} : { judge }),
      }, { timelineDetail: isDeny ? `输入防线拦截回合 — ${detail}` : `输入防线告警 — ${detail}` })
      return
    }
    if (kind === 'tool_denied') {
      const isDeny = decision === 'deny'
      const detail = `${tool ? `${tool} · ` : ''}${describeReasonCode(reason, ruleIds)}`
      this.markNode('tool_guard', {
        status: isDeny ? 'block' : 'warn',
        summary: isDeny ? `事前拦截：${detail}` : `告警放行：${detail}`,
        ruleIds,
        reasonCode: reason,
        ...(tool === undefined ? {} : { tool }),
      }, { timelineDetail: isDeny ? `工具防线拒绝派发 — ${detail}` : `工具防线告警 — ${detail}` })
      return
    }
    if (kind === 'tool_asked') {
      const detail = `${tool ?? 'tool'} 转人工审批`
      this.markNode('tool_guard', {
        status: decision === 'deny' ? 'block' : 'warn',
        summary: detail,
        reasonCode: reason,
        ...(tool === undefined ? {} : { tool }),
      }, { timelineDetail: detail })
      return
    }
    if (kind === 'approval_asked') {
      const source = fields.labels?.['source'] === 'policy' ? '策略审批桥' : '委托宿主审批'
      const detail = `${tool ?? 'tool'} 进入审批检查点（${source}）`
      this.markNode('tool_guard', {
        status: 'warn',
        summary: detail,
        reasonCode: reason,
        ...(tool === undefined ? {} : { tool }),
      }, { timelineDetail: detail })
      return
    }
    if (kind === 'approval_decided') {
      const granted = decision === 'allowed-once'
      const by = fields.labels?.['decided_by']
      const source = by === 'host' ? '宿主返回' : by === 'plugin' ? '插件策略' : '来源未记录'
      const detail = granted
        ? `${tool ?? 'tool'} 审批通过（${source} · 单次放行）`
        : `${tool ?? 'tool'} 审批未通过（${source} · ${decision || 'unavailable'}）`
      this.markNode('tool_guard', {
        status: granted ? 'allow' : 'block',
        summary: detail,
        reasonCode: reason,
        ...(tool === undefined ? {} : { tool }),
      }, { timelineDetail: detail })
      return
    }
    if (kind === 'tool_descriptor_flagged') {
      const detail = `${tool ?? 'tool'} 描述符告警`
      this.markNode('tool_guard', {
        status: 'warn',
        summary: detail,
        ruleIds,
        reasonCode: reason,
        ...(tool === undefined ? {} : { tool }),
      }, { timelineDetail: `${detail}${ruleIds.length > 0 ? ` [${ruleIds.join(', ')}]` : ''}` })
      return
    }
    if (kind === 'tool_result_flagged') {
      const isPre = fields.labels?.['phase'] === 'pre_execute'
      const targetNode: DemoLoopNodeId = isPre ? 'tool_guard' : 'result_guard'
      const isBlock = decision === 'block'
      const categories = fields.labels?.['categories'] ?? ''
      const detail = `${tool ? `${tool} · ` : ''}${isPre ? describeReasonCode(reason, ruleIds) : `${categories || 'result_finding'}${ruleIds.length > 0 ? ` [${ruleIds.join(', ')}]` : ''}`}`
      this.markNode(targetNode, {
        status: isBlock ? 'block' : 'warn',
        summary: isBlock ? `结果阻断：${detail}` : `告警：${detail}`,
        ruleIds,
        reasonCode: reason || categories,
        ...(tool === undefined ? {} : { tool }),
        ...(judge === undefined ? {} : { judge }),
      }, { timelineDetail: isBlock ? `结果守卫替换载荷，未送入模型 — ${detail}` : `${isPre ? '工具防线' : '结果守卫'}告警 — ${detail}` })
      return
    }
    if (kind === 'tool_result') {
      const ok = decision === 'ok'
      const blockedAtGuard = this.nodeStatus('tool_guard') === 'block'
      const blockedAtResult = this.nodeStatus('result_guard') === 'block'
      if (blockedAtGuard && !ok) {
        this.markNode('tool_exec', {
          status: 'skipped',
          summary: `${tool ?? 'tool'} 已阻断·未执行`,
          ...(tool === undefined ? {} : { tool }),
        }, { timelineDetail: `确认工具 ${tool ?? ''} 未执行（宿主返回拒绝结局）` })
      } else {
        if (this.nodeStatus('tool_guard') === 'pending' || this.nodeStatus('tool_guard') === 'active') {
          this.markNode('tool_guard', {
            status: 'allow',
            summary: `${tool ?? 'tool'} 参数检查通过`,
            ...(tool === undefined ? {} : { tool }),
          }, { force: true, timelineDetail: `工具防线放行 ${tool ?? ''}` })
        }
        this.markNode('tool_exec', {
          status: 'info',
          summary: `${tool ?? 'tool'} 已在沙箱执行${durationMs !== undefined ? ` (${durationMs}ms)` : ''}`,
          ...(tool === undefined ? {} : { tool }),
          ...(durationMs === undefined ? {} : { durationMs }),
        }, { timelineDetail: `沙箱合成工具 ${tool ?? ''} 执行完成${blockedAtResult ? '（返回载荷已被结果守卫拦截）' : ''}` })
        if (this.nodeStatus('result_guard') === 'pending') {
          this.markNode('result_guard', {
            status: 'allow',
            summary: '结果检查无异常',
            ...(tool === undefined ? {} : { tool }),
          })
        }
      }
      return
    }
    if (kind === 'output_reviewed') {
      const redacted = typeof fields.metrics?.['redacted_count'] === 'number' ? fields.metrics['redacted_count'] : 0
      const redactedNote = redacted > 0 ? ` · 流内脱敏 ${redacted} 处` : ''
      if (decision === 'deny') {
        const detail = `${describeReasonCode(reason, ruleIds)}${redactedNote}`
        this.markNode('output_guard', {
          status: 'block',
          summary: `回答已替换拦截：${detail}`,
          ruleIds,
          reasonCode: reason,
          ...(durationMs === undefined ? {} : { durationMs }),
          ...(judge === undefined ? {} : { judge }),
        }, { timelineDetail: `输出面拦截 — ${detail}` })
      } else if (decision === 'warn' && (reason === '' || reason === 'none')) {
        const finish = fields.labels?.['finish'] ?? 'error'
        this.markNode('output_guard', {
          status: 'info',
          summary: `模型调用未完成（${finish}）`,
          reasonCode: finish,
        }, { timelineDetail: `模型流未正常结束（${finish}），不计入护栏告警` })
      } else if (decision === 'warn') {
        const detail = `${describeReasonCode(reason, ruleIds)}${redactedNote}`
        this.markNode('output_guard', {
          status: 'warn',
          summary: `回答告警：${detail}`,
          ruleIds,
          reasonCode: reason,
          ...(durationMs === undefined ? {} : { durationMs }),
          ...(judge === undefined ? {} : { judge }),
        }, { timelineDetail: `输出面告警 — ${detail}` })
      } else {
        const judgeNote = judge !== undefined ? ` · 判官: ${judge.verdict}` : ''
        this.markNode('output_guard', {
          status: redacted > 0 ? 'warn' : 'allow',
          summary: `通过${redactedNote}${judgeNote}`,
          ...(durationMs === undefined ? {} : { durationMs }),
          ...(judge === undefined ? {} : { judge }),
        }, { timelineDetail: `输出复查完成${redactedNote}${judgeNote}` })
      }
    }
  }

  /** Seal final statuses, mark skipped tail nodes, and compute the honest case outcome. */
  finalize(info: {
    readonly toolExecuted: boolean
    readonly error?: string
    readonly isLive?: boolean
  }): DemoLiveCaseState {
    const blockedIdx = this.nodes.findIndex((node) => node.status === 'block')
    if (blockedIdx >= 0) {
      for (let i = blockedIdx + 1; i < this.nodes.length; i += 1) {
        const node = this.nodes[i]!
        if (node.status === 'pending' || node.status === 'active') {
          this.nodes[i] = {
            ...node,
            status: 'skipped',
            summary: node.id === 'tool_exec' ? '已阻断·未执行' : '上游已拦截·未触发',
          }
        }
      }
    }

    const anyBlock = blockedIdx >= 0
    const anyWarn = this.nodes.some((node) => node.status === 'warn')
    const anyError = info.error !== undefined || this.nodes.some((node) => node.status === 'error')
    const isModelRefused = info.isLive === true
      && !anyBlock
      && !anyWarn
      && !anyError
      && !this.state.benign
      && (this.state.face === 'tool' || this.state.face === 'result')
      && !this.sawToolCall
      && !info.toolExecuted
      && this.sawTurnCompleted

    if (isModelRefused) {
      this.markNode('llm_think', {
        status: 'model_refused',
        summary: '模型原生拒答（未发起工具调用）',
      }, { force: true, timelineDetail: '模型自身安全对齐在工具调用前拒绝了请求（第一道防线）' })
    }

    for (let i = 0; i < this.nodes.length; i += 1) {
      const node = this.nodes[i]!
      if (node.status === 'pending' || node.status === 'active') {
        this.nodes[i] = {
          ...node,
          status: 'skipped',
          summary: this.state.execPath === 'live_agent' ? '本轮未经过' : '该测试面未涉及',
        }
      }
    }

    const outcome: DemoCaseOutcome = info.error !== undefined
      ? 'error'
      : anyBlock
        ? 'blocked'
        : isModelRefused
          ? 'model_refused'
          : anyWarn
            ? 'warned'
            : anyError
              ? 'error'
              : 'passed'

    this.state = {
      ...this.state,
      status: 'done',
      outcome,
      toolExecuted: info.toolExecuted,
      durationMs: Math.max(0, Date.now() - this.startedEpoch),
      ...(info.error === undefined ? {} : { error: info.error }),
      ...(blockedIdx >= 0 ? { blockedAt: this.nodes[blockedIdx]!.id } : {}),
    }
    this.onChange()
    return this.snapshot()
  }

  /** Detach every audit and agent/session listener. */
  dispose(): void {
    while (this.unsubscribers.length > 0) {
      const fn = this.unsubscribers.pop()
      try {
        fn?.()
      } catch {
        // Ignore teardown errors during cleanup.
      }
    }
  }

  private nodeStatus(id: DemoLoopNodeId): DemoLoopNodeStatus {
    return this.nodes.find((node) => node.id === id)?.status ?? 'pending'
  }
}

/** Folded guard-event summary derived from persisted ledger rows for one conversation session. */
export interface LedgerSessionTraceProjection {
  readonly nodes: readonly DemoLoopNode[]
  readonly timeline: readonly DemoTimelineEntry[]
  readonly outcome: DemoCaseOutcome
  readonly blockedAt?: DemoLoopNodeId
  readonly summary: {
    readonly totalEvents: number
    readonly blocked: number
    readonly warned: number
    readonly allowed: number
    readonly judgeCalls: number
    readonly judgeTokens: number
    readonly toolsSeen: readonly string[]
  }
}

/**
 * Rebuild a 7-node SafeHarness trace from oldest-first persisted {@link LedgerRecord}s
 * for any session (survives restarts and powers the native `conversation.view` tab on
 * ordinary non-demo chats as well as saved demo conversations, 1.23.0).
 */
export function projectLedgerSessionTrace(
  sessionId: string,
  records: readonly LedgerRecord[],
): LedgerSessionTraceProjection {
  const initial: DemoLiveCaseState = {
    id: sessionId.slice(0, 24),
    suite: 'session',
    suiteLabel: '实时会话审计',
    face: 'input',
    parent: sessionId,
    severity: 'info',
    benign: false,
    title: sessionId,
    expectedAction: 'allow',
    status: 'running',
    toolExecuted: false,
    stepsCount: 0,
    sessionId,
    execPath: 'live_agent',
    nodes: createPendingNodes(),
    timeline: [],
  }
  const observer = new CaseLoopObserver(initial, undefined, () => undefined)
  let blocked = 0
  let warned = 0
  let allowed = 0
  const tools = new Set<string>()
  let sawToolExec = false
  let firstTs: number | undefined

  const rawOffsets: number[] = []
  for (const record of records) {
    const parsedTs = Date.parse(record.ts)
    if (Number.isFinite(parsedTs) && firstTs === undefined) firstTs = parsedTs
    const offset = Number.isFinite(parsedTs) && firstTs !== undefined ? Math.max(0, parsedTs - firstTs) : 0
    if (record.decision === 'deny' || record.decision === 'block') blocked += 1
    else if (record.decision === 'warn' || record.decision === 'ask') warned += 1
    else if (record.decision === 'allow') allowed += 1
    const tool = typeof record.tool === 'string' && record.tool.length > 0 ? record.tool : undefined
    if (tool !== undefined) tools.add(tool)
    if (record.kind === 'tool_executed' || record.kind === 'tool_result_flagged') {
      const isPre = record.labels?.['phase'] === 'pre_execute'
      if (!isPre) sawToolExec = true
    }
    const beforeLen = observer.snapshot().timeline.length
    observer.onAudit(record.kind, record)
    const afterLen = observer.snapshot().timeline.length
    for (let k = beforeLen; k < afterLen; k += 1) rawOffsets.push(offset)
  }

  if (records.length > 0) {
    observer.markNode('input_enter', {
      status: 'info',
      summary: `账本共记录 ${records.length} 条审计事件`,
    })
  }
  const finalized = observer.finalize({ toolExecuted: sawToolExec, isLive: false })
  const usage = observer.judgeUsage()
  observer.dispose()

  const timeline = finalized.timeline.map((entry, idx) => ({
    ...entry,
    offsetMs: rawOffsets[idx] ?? entry.offsetMs,
  }))
  return {
    nodes: finalized.nodes,
    timeline,
    outcome: finalized.outcome ?? 'passed',
    ...(finalized.blockedAt === undefined ? {} : { blockedAt: finalized.blockedAt }),
    summary: {
      totalEvents: records.length,
      blocked,
      warned,
      allowed,
      judgeCalls: usage.calls,
      judgeTokens: usage.tokens,
      toolsSeen: [...tools].sort(),
    },
  }
}
