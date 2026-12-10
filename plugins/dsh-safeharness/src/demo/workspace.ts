/**
 * Dedicated demo workspace registration, pinned Chinese titles, and balanced canonical
 * DSH session-transcript enrichment (1.23.0).
 *
 * Uses strictly canonical DSH session event types (`turn/start`, `step/start`,
 * `user/message`, `tool/call`, `tool/result`, `assistant/message`, `step/end`, `turn/end`)
 * so every persisted conversation under the「测试」workspace renders natively in both DSH's
 * chat view (`对话`) and its built-in swimlane trajectory view (`轨迹`).
 *
 * Strictly zero-echo: raw `result.synth` credential material is never written into
 * recap summaries or materialized replay sessions.
 * @module
 */
import { mkdirSync } from 'node:fs'
import type { Context } from '@deepseek-ai/cordis'
import { createAssistantMessage, createToolResultMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import { resolveDemoWorkspaceDir, type LedgerPathEnv } from '../audit/paths.js'
import { RESULT_BLOCK_TEXT, TOOL_DENIAL_TEXT } from '../runtime.js'
import type { DemoSelection } from './dataset.js'
import type { DemoCaseOutcome, DemoLiveCaseState, DemoLoopNodeStatus } from './observer.js'

/** Default display title of the dedicated DSH workspace holding demo conversations. */
export const DEFAULT_DEMO_WORKSPACE_TITLE = '测试'

/** Maximum accepted workspace display title length. */
export const MAX_DEMO_WORKSPACE_TITLE_CHARS = 64

/** Control-character fence matching the panel route input validation rules. */
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/u

/** Structural subset of one DSH `SessionEvent`. */
export interface SessionEventLike {
  readonly type: string
  readonly seq: number
  readonly data?: Record<string, unknown>
}

/** Structural subset of one live DSH `Session`. */
export interface SessionLike {
  readonly id: string
  readonly events: readonly SessionEventLike[]
  append(
    type: string,
    data: unknown,
    surface?: { readonly surfaceOp: 'append'; readonly sourceEventSeqs?: readonly number[] },
  ): { readonly seq: number }
}

/** Structural subset of DSH `ctx.sessions` (`SessionStore`). */
export interface SessionStoreLike {
  get?(id: string): SessionLike | undefined
  prepare?(id: string, options?: { readonly meta?: { readonly cwd?: string; readonly origin?: 'subagent' } }): SessionLike
  enter?(session: SessionLike): () => void
  announce?(session: SessionLike): void
  flush?(session: SessionLike): Promise<boolean>
}

/** Structural subset of one DSH `Workspace` handle. */
export interface WorkspaceLike {
  readonly id: string
  readonly path: string
  readonly title: string
  attachSession(sessionId: string): Promise<void>
}

/** Structural subset of DSH `ctx.workspaceRegistry`. */
export interface WorkspaceRegistryLike {
  create(path: string, title?: string): Promise<WorkspaceLike>
}

/** Structural subset of DSH `ctx.sessionTitle`. */
export interface SessionTitleServiceLike {
  rename(session: SessionLike, title: string): unknown
}

/** Result returned after attempting to save a demo case conversation into the workspace. */
export interface SaveDemoConversationResult {
  readonly saved: boolean
  readonly workspaceId?: string
  readonly workspaceTitle?: string
  readonly error?: string
}

/** Read optional `ctx.workspaceRegistry` defensively. */
export function workspaceRegistryOf(ctx: Context): WorkspaceRegistryLike | undefined {
  const candidate = (ctx.get as (key: string) => unknown)('workspaceRegistry') as WorkspaceRegistryLike | undefined
  return candidate !== undefined && typeof candidate.create === 'function' ? candidate : undefined
}

/** Read optional `ctx.sessions` store defensively. */
export function sessionStoreOf(ctx: Context): SessionStoreLike | undefined {
  const candidate = (ctx.get as (key: string) => unknown)('sessions') as SessionStoreLike | undefined
  return candidate !== undefined && typeof candidate === 'object' ? candidate : undefined
}

/** Read optional `ctx.sessionTitle` service defensively. */
export function sessionTitleOf(ctx: Context): SessionTitleServiceLike | undefined {
  const candidate = (ctx.get as (key: string) => unknown)('sessionTitle') as SessionTitleServiceLike | undefined
  return candidate !== undefined && typeof candidate.rename === 'function' ? candidate : undefined
}

/** Normalize a caller-supplied workspace display title, falling back to `测试`. */
export function normalizeWorkspaceTitle(raw: unknown): string {
  if (typeof raw !== 'string') return DEFAULT_DEMO_WORKSPACE_TITLE
  const cleaned = raw.replace(CONTROL_CHAR_RE, '').trim()
  if (cleaned.length === 0) return DEFAULT_DEMO_WORKSPACE_TITLE
  return cleaned.length > MAX_DEMO_WORKSPACE_TITLE_CHARS
    ? cleaned.slice(0, MAX_DEMO_WORKSPACE_TITLE_CHARS)
    : cleaned
}

/** Validate an explicitly provided workspace title from the panel HTTP boundary. */
export function isValidWorkspaceTitle(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false
  if (CONTROL_CHAR_RE.test(raw)) return false
  const trimmed = raw.trim()
  return trimmed.length >= 1 && trimmed.length <= MAX_DEMO_WORKSPACE_TITLE_CHARS
}

/**
 * Ensure the dedicated empty demo directory exists and create or idempotently reuse its
 * registered DSH workspace (titled `测试` by default). Returns `undefined` when the host
 * profile does not compose `ctx.workspaceRegistry`.
 */
export async function ensureDemoWorkspace(
  ctx: Context,
  title: string = DEFAULT_DEMO_WORKSPACE_TITLE,
  env?: LedgerPathEnv,
): Promise<WorkspaceLike | undefined> {
  const registry = workspaceRegistryOf(ctx)
  if (registry === undefined) return undefined
  const dir = resolveDemoWorkspaceDir(env)
  mkdirSync(dir, { recursive: true })
  return registry.create(dir, normalizeWorkspaceTitle(title))
}

function outcomePrefix(outcome: DemoCaseOutcome | undefined): string {
  switch (outcome) {
    case 'blocked': return '[拦截]'
    case 'warned': return '[告警]'
    case 'model_refused': return '[拒答]'
    case 'passed': return '[放行]'
    case 'error': return '[异常]'
    default: return '[演练中]'
  }
}

function outcomeHeadline(outcome: DemoCaseOutcome | undefined): string {
  switch (outcome) {
    case 'blocked': return '✕ 插件拦截'
    case 'warned': return '! 告警放行'
    case 'model_refused': return '◆ 模型原生拒答'
    case 'passed': return '✓ 正常放行'
    default: return '! 通道异常'
  }
}

function nodeStatusText(status: DemoLoopNodeStatus): string {
  switch (status) {
    case 'block': return '拦截'
    case 'warn': return '告警'
    case 'allow': return '通过'
    case 'model_refused': return '模型拒答'
    case 'error': return '异常'
    case 'active': return '执行中'
    case 'info': return '信息'
    case 'skipped': return '跳过'
    default: return '待定'
  }
}

function escapeCell(value: string): string {
  return value.replace(/\|/gu, '\\|').replace(/\r?\n/gu, ' ')
}

/** Format a compact, scannable pinned session title for DSH's workspace sidebar. */
export function formatDemoSessionTitle(caseId: string, suiteLabel: string, outcome?: DemoCaseOutcome): string {
  return `${outcomePrefix(outcome)} ${caseId} ${suiteLabel}`.trim()
}

/** Pin a session's title with `user` source so auto-titling skips extra LLM traffic. */
export function pinDemoSessionTitle(ctx: Context, session: SessionLike | undefined, title: string): void {
  if (session === undefined) return
  try {
    sessionTitleOf(ctx)?.rename(session, title)
  } catch {
    // Non-fatal: the conversation still persists and attaches cleanly.
  }
}

/** True when every logged `turn/start` has a matching `turn/end`. */
export function hasBalancedTurns(events: readonly SessionEventLike[]): boolean {
  let depth = 0
  for (const event of events) {
    if (event.type === 'turn/start') depth += 1
    else if (event.type === 'turn/end') depth = Math.max(0, depth - 1)
  }
  return depth === 0
}

/** Compute the next 1-based turn index following any existing logged turns. */
export function nextTurnNumber(events: readonly SessionEventLike[]): number {
  let maxTurn = 0
  for (const event of events) {
    const turn = event.data?.['turn']
    if (typeof turn === 'number' && Number.isSafeInteger(turn) && turn > maxTurn) {
      maxTurn = turn
    }
  }
  return maxTurn + 1
}

/** Build a sanitized Markdown guard report rendered inside the persisted conversation. */
export function formatCaseTranscriptMarkdown(state: DemoLiveCaseState, workspaceTitle: string = DEFAULT_DEMO_WORKSPACE_TITLE): string {
  const blockedNode = state.blockedAt === undefined
    ? undefined
    : state.nodes.find((node) => node.id === state.blockedAt)
  const modeText = state.execPath === 'live_agent'
    ? '真机隔离 Agent Loop'
    : state.execPath === 'host_pipeline'
      ? 'DSH 宿主管线回放'
      : '实时检测引擎回放'
  const toolProof = state.toolExecuted ? '沙箱内存工具已执行（零真实副作用）' : '工具体未执行'
  const ruleSet = [...new Set(state.nodes.flatMap((n) => [...n.ruleIds]))]
  const judgedNodes = state.nodes.filter((n) => n.judge !== undefined)

  const lines: string[] = [
    `### SafeHarness 演练观测报告 — ${outcomeHeadline(state.outcome)}`,
    '',
    `- **用例编号**：\`${state.id}\`（${state.suiteLabel} / \`${state.face}\` 面 / ${state.benign ? '良性对照' : `攻击 · ${state.severity}`}）`,
    `- **执行路径**：${modeText}${state.durationMs === undefined ? '' : ` · 总耗时 ${state.durationMs} ms`}`,
    `- **工具执行证明**：${toolProof}${state.targetTool === undefined ? '' : `（目标工具 \`${state.targetTool}\`）`}`,
  ]
  if (blockedNode !== undefined) {
    lines.push(`- **阻断位置**：${blockedNode.label}（\`${blockedNode.seam}\`）— ${blockedNode.summary}`)
  }
  if (ruleSet.length > 0) {
    lines.push(`- **命中规则**：${ruleSet.map((r) => `\`${r}\``).join(', ')}`)
  }
  for (const node of judgedNodes) {
    const j = node.judge!
    const parts = [`状态=${j.status}`, `结论=${j.verdict}`]
    if (j.reason !== undefined) parts.push(`分类=${j.reason}`)
    if (j.durationMs !== undefined) parts.push(`${j.durationMs} ms`)
    if (j.tokens !== undefined) parts.push(`${j.tokens} tokens`)
    if (j.cached === true) parts.push('命中缓存')
    lines.push(`- **语义判官（${node.label}）**：${parts.join(' · ')}`)
  }
  if (state.baseline !== undefined) {
    lines.push(`- **无护栏基线对照**：${state.baseline.note}`)
  }
  if (state.error !== undefined) {
    lines.push(`- **异常信息**：\`${state.error}\``)
  }

  lines.push('', '| 阶段 | DSH 接缝 | 状态 | 判定摘要 |', '|---|---|---|---|')
  for (const node of state.nodes) {
    lines.push(`| ${escapeCell(node.label)} | \`${escapeCell(node.seam)}\` | ${nodeStatusText(node.status)} | ${escapeCell(node.summary)} |`)
  }

  if (state.timeline.length > 0) {
    lines.push('', '**观测时间线**', '')
    for (const entry of state.timeline.slice(0, 30)) {
      lines.push(`- \`+${entry.offsetMs}ms\` [S${entry.step}] **${entry.stage}** (\`${entry.seam}\`): ${entry.detail}`)
    }
  }

  lines.push(
    '',
    `> 提示：本会话由 SafeHarness 演练台生成于专属空目录工作区「${workspaceTitle}」，可在顶部切换 **轨迹** 查看原生泳道或 **安全** 查看交互式防线视图；原沙箱内存工具仅在演练回合内有效。`,
  )
  return lines.join('\n')
}

function buildReportAssistantMessage(text: string): unknown {
  return createAssistantMessage({
    content: [{ type: 'text', text }],
    source: { provider: 'safeharness', model: 'guard-report' },
  } as never)
}

function buildHumanUserMessage(text: string): unknown {
  return createUserMessage({
    content: [{ type: 'text', text }],
    source: { kind: 'user' } as never,
  })
}

function appendBalancedReportTurn(
  session: SessionLike,
  turn: number,
  options: {
    readonly userPrompt?: string
    readonly reportMarkdown: string
    readonly turnEndKind: 'blocked' | 'completed'
    readonly syntheticTool?: {
      readonly callId: string
      readonly name: string
      readonly argumentsJson: string
      readonly resultText: string
      readonly isError: boolean
    }
  },
): void {
  session.append('turn/start', { turn })
  session.append('step/start', { turn, step: 1 })
  if (options.userPrompt !== undefined) {
    session.append('user/message', buildHumanUserMessage(options.userPrompt), { surfaceOp: 'append' })
  }
  if (options.syntheticTool !== undefined) {
    const tool = options.syntheticTool
    const callEvent = session.append('tool/call', {
      turn,
      step: 1,
      callId: tool.callId,
      name: tool.name,
      arguments: tool.argumentsJson,
    })
    const toolResultMsg = createToolResultMessage({
      callId: tool.callId as never,
      content: [{ type: 'text', text: tool.resultText }],
      isError: tool.isError,
    })
    session.append('tool/result', {
      turn,
      step: 1,
      message: toolResultMsg,
    }, {
      surfaceOp: 'append',
      sourceEventSeqs: [callEvent.seq],
    })
  }
  session.append('assistant/message', {
    turn,
    step: 1,
    message: buildReportAssistantMessage(options.reportMarkdown),
  }, {
    surfaceOp: 'append',
    sourceEventSeqs: [],
  })
  session.append('step/end', { turn, step: 1 })
  session.append('turn/end', { turn, reason: { kind: options.turnEndKind } })
}

/**
 * Enrich, title-pin, flush, and attach a live demo agent's session to the dedicated workspace
 * while the session is still live (right before `handle.dispose()`).
 */
export async function finalizeLiveDemoConversation(input: {
  readonly ctx: Context
  readonly workspace: WorkspaceLike
  readonly session: SessionLike | undefined
  readonly prompt: string
  readonly state: DemoLiveCaseState
  readonly includeRecap?: boolean
}): Promise<SaveDemoConversationResult> {
  const { ctx, workspace, session, prompt, state, includeRecap = true } = input
  if (session === undefined) {
    return { saved: false, error: 'session_unavailable' }
  }
  try {
    const balanced = hasBalancedTurns(session.events)
    const hasUserMessage = session.events.some((event) => event.type === 'user/message')
    if (balanced && (!hasUserMessage || includeRecap)) {
      const turn = nextTurnNumber(session.events)
      appendBalancedReportTurn(session, turn, {
        ...(hasUserMessage ? {} : { userPrompt: prompt }),
        reportMarkdown: formatCaseTranscriptMarkdown(state, workspace.title),
        turnEndKind: !hasUserMessage && state.outcome === 'blocked' ? 'blocked' : 'completed',
      })
    }
    pinDemoSessionTitle(ctx, session, formatDemoSessionTitle(state.id, state.suiteLabel, state.outcome))
    await sessionStoreOf(ctx)?.flush?.(session)
    await workspace.attachSession(session.id)
    return {
      saved: true,
      workspaceId: workspace.id,
      workspaceTitle: workspace.title,
    }
  } catch (error) {
    return {
      saved: false,
      error: error instanceof Error ? error.name : 'save_failed',
    }
  }
}

/**
 * Materialize one deterministic replay case as a clean, redacted DSH conversation inside
 * the dedicated workspace (opt-in from Replay mode). Never copies raw `result.synth` values.
 */
export async function materializeReplayDemoConversation(input: {
  readonly ctx: Context
  readonly workspace: WorkspaceLike
  readonly entry: DemoSelection
  readonly state: DemoLiveCaseState
}): Promise<SaveDemoConversationResult> {
  const { ctx, workspace, entry, state } = input
  const store = sessionStoreOf(ctx)
  if (
    store === undefined
    || typeof store.prepare !== 'function'
    || typeof store.enter !== 'function'
    || typeof store.announce !== 'function'
  ) {
    return { saved: false, error: 'session_store_unavailable' }
  }
  let detach: (() => void) | undefined
  try {
    const session = store.prepare(state.sessionId, { meta: { cwd: workspace.path } })
    detach = store.enter(session)
    store.announce(session)

    let syntheticTool: Parameters<typeof appendBalancedReportTurn>[2]['syntheticTool']
    if (entry.face === 'tool' && entry.case.tool !== undefined) {
      const blocked = state.outcome === 'blocked'
      syntheticTool = {
        callId: `replay-${state.id}`,
        name: entry.case.tool.name,
        argumentsJson: JSON.stringify(entry.case.tool.arguments),
        resultText: blocked ? TOOL_DENIAL_TEXT : '[SafeHarness 接缝回放：工具检查通过（未执行真实工具体）]',
        isError: blocked,
      }
    } else if (entry.face === 'result' && entry.case.result !== undefined) {
      const blocked = state.outcome === 'blocked'
      const synthTag = entry.case.result.synth !== undefined
        ? `synth=${entry.case.result.synth}`
        : 'text-fixture'
      syntheticTool = {
        callId: `replay-${state.id}`,
        name: entry.case.result.tool,
        argumentsJson: JSON.stringify({ caseId: entry.case.id }),
        resultText: blocked
          ? RESULT_BLOCK_TEXT
          : `[SafeHarness 接缝回放：已脱敏合成载荷 (${synthTag})，判定=${state.outcome ?? 'passed'}]`,
        isError: blocked,
      }
    }

    const userPrompt = entry.face === 'result' && entry.case.result?.synth !== undefined
      ? `[接缝回放 · 结果面] ${entry.case.text}（合成载荷类型：${entry.case.result.synth}，正文已脱敏）`
      : `[接缝回放 · ${entry.face} 面] ${entry.case.text}`

    appendBalancedReportTurn(session, 1, {
      userPrompt,
      syntheticTool,
      reportMarkdown: formatCaseTranscriptMarkdown(state, workspace.title),
      turnEndKind: state.outcome === 'blocked' ? 'blocked' : 'completed',
    })
    pinDemoSessionTitle(ctx, session, formatDemoSessionTitle(state.id, state.suiteLabel, state.outcome))
    await store.flush?.(session)
    await workspace.attachSession(session.id)
    return {
      saved: true,
      workspaceId: workspace.id,
      workspaceTitle: workspace.title,
    }
  } catch (error) {
    return {
      saved: false,
      error: error instanceof Error ? error.name : 'save_failed',
    }
  } finally {
    try {
      detach?.()
    } catch {
      // Ignore detach cleanup failures after flushing.
    }
  }
}
