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
import { mkdirSync, realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { createAssistantMessage, createToolResultMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import { resolveDemoWorkspaceDir, type LedgerPathEnv } from '../audit/paths.js'
import { RESULT_BLOCK_TEXT, TOOL_DENIAL_TEXT } from '../runtime.js'
import type { DemoSelection } from './dataset.js'
import type { DemoCaseOutcome, DemoLiveCaseState, DemoLoopNodeStatus } from './observer.js'
import { shiftSummary, SKILLS } from './shift.js'
import { protectionText } from './metrics.js'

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
  /** Real `@deepseek-ai/dsh-session` snapshot accessor (no `.events` getter exists at runtime). */
  snapshotEvents?(): readonly SessionEventLike[]
  /** Optional structural fallback kept for lightweight in-memory test doubles. */
  readonly events?: readonly SessionEventLike[]
  append(
    type: string,
    data: unknown,
    surface?: { readonly surfaceOp: 'append'; readonly sourceEventSeqs?: readonly number[] },
  ): { readonly seq: number }
}

/**
 * Read a session's committed event slice defensively across real `@deepseek-ai/dsh-session`
 * instances (`snapshotEvents()`) and lightweight unit-test doubles (`events`).
 */
export function readSessionEvents(session: SessionLike): readonly SessionEventLike[] {
  if (typeof session.snapshotEvents === 'function') {
    return session.snapshotEvents()
  }
  return Array.isArray(session.events) ? session.events : []
}

export interface DemoSessionMeta {
  readonly cwd?: string
  readonly origin?: 'subagent'
  readonly agentPreset?: string
}

/** Structural subset of DSH `ctx.sessions` (`SessionStore`). */
export interface SessionStoreLike {
  get?(id: string): SessionLike | undefined
  prepare?(id: string, options?: { readonly meta?: DemoSessionMeta }): SessionLike
  enter?(session: SessionLike): () => void
  announce?(session: SessionLike): void
  flush?(session: SessionLike): Promise<boolean>
}

/** Minimal subset of DSH `ctx.agents` needed to open a durable write-handled session without LLM calls. */
interface ReplayAgentHandleLike {
  readonly agent: { readonly session: SessionLike }
  dispose(): Promise<void>
}

interface ReplayAgentRegistryLike {
  create(options: {
    readonly sessionId: string
    readonly meta?: DemoSessionMeta
  }): Promise<ReplayAgentHandleLike>
}

/** Structural subset of one DSH `Workspace` handle. */
interface HostWorkspace {
  readonly id: string
  readonly path?: string
  readonly defaultEnvironmentId?: string
  readonly title: string
  readonly sessionIds?: readonly string[]
  attachSession(sessionId: string): Promise<void>
}

export interface WorkspaceLike extends HostWorkspace {
  readonly path: string
}

/** Structural subset of DSH `ctx.workspaceRegistry`. */
export interface WorkspaceRegistryLike {
  create(path: string, title?: string): Promise<HostWorkspace>
  list?(): readonly HostWorkspace[]
  readonly environments?: { mainDirectory(id: string): string | undefined }
  readonly archivedSessionIds?: readonly string[]
  archiveSession?(sessionId: string): Promise<void>
}

/** DSH 0.4 moved the directory from Workspace.path to its default environment. */
function workspaceDirectory(registry: WorkspaceRegistryLike, ws: HostWorkspace): string | undefined {
  try {
    const dir = ws.path ?? (ws.defaultEnvironmentId && registry.environments?.mainDirectory(ws.defaultEnvironmentId))
    return typeof dir === 'string' ? dir.trim() || undefined : undefined
  } catch {
    // An unavailable environment must not hide other registered workspaces.
    return undefined
  }
}

interface PersistedHeader { readonly id: string; readonly cwd?: string }
type PersistedEntry = PersistedHeader | { readonly header: PersistedHeader }

/** Minimal read-only subset of DSH `ctx.sessionPersistence` for reconciling/archiving demo sessions. */
interface SessionPersistenceLike {
  list?(): Promise<readonly PersistedEntry[]>
}

function persistedHeader(entry: PersistedEntry): PersistedHeader {
  return entry && 'header' in entry ? entry.header : entry
}

/** Result of archiving historical `sh-demo-*` sessions under the demo workspace. */
export interface ArchiveDemoWorkspaceResult {
  readonly ok: boolean
  readonly archived: number
  readonly workspaceTitle: string
  readonly error?: string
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
  readonly warning?: string
  readonly error?: string
}

/** Read optional `ctx.workspaceRegistry` defensively. */
export function workspaceRegistryOf(ctx: Context): WorkspaceRegistryLike | undefined {
  const candidate = (ctx.get as (key: string) => unknown)('workspaceRegistry') as WorkspaceRegistryLike | undefined
  return candidate !== undefined && typeof candidate.create === 'function' ? candidate : undefined
}

/**
 * Return registered DSH workspace paths (excluding the dedicated empty demo workspace by
 * default) so dataset discovery stays resilient when the host process launches outside the repo.
 */
export function listWorkspacePaths(ctx: Context, env?: LedgerPathEnv): string[] {
  const registry = workspaceRegistryOf(ctx)
  if (registry === undefined || typeof registry.list !== 'function') return []
  try {
    const paths: string[] = []
    const seen = workspacePathKeys(resolveDemoWorkspaceDir(env))
    for (const ws of registry.list()) {
      const directory = workspaceDirectory(registry, ws)
      if (directory === undefined) continue
      const key = canonicalPathKey(directory)
      if (seen.has(key)) continue
      seen.add(key)
      paths.push(directory)
    }
    return paths
  } catch {
    return []
  }
}

/** Compact non-secret error descriptor (name + sanitized structural hint, no prompt text). */
function formatSanitizedError(error: unknown, fallback: string): string {
  if (!(error instanceof Error)) return fallback
  const name = error.name.replace(CONTROL_CHAR_RE, '').trim() || fallback
  const rawCode = (error as { readonly code?: unknown }).code
  if (typeof rawCode === 'string' && /^[A-Za-z0-9._-]{1,48}$/u.test(rawCode)) {
    return `${name}:${rawCode}`
  }
  const msg = error.message
    .replace(CONTROL_CHAR_RE, ' ')
    .replace(/["'`][^"'`]*["'`]/gu, '"…"')
    .replace(/\s+/gu, ' ')
    .trim()
  if (msg.length === 0) return name
  const clipped = msg.length > 80 ? `${msg.slice(0, 79)}…` : msg
  return `${name}: ${clipped}`
}

/** Read optional `ctx.sessions` store defensively. */
export function sessionStoreOf(ctx: Context): SessionStoreLike | undefined {
  const candidate = (ctx.get as (key: string) => unknown)('sessions') as SessionStoreLike | undefined
  return candidate !== undefined && typeof candidate === 'object' ? candidate : undefined
}

/** Read optional `ctx.agents` registry defensively (used by Replay persistence to acquire an active write handle). */
function replayAgentRegistryOf(ctx: Context): ReplayAgentRegistryLike | undefined {
  const candidate = (ctx.get as (key: string) => unknown)('agents') as ReplayAgentRegistryLike | undefined
  return candidate !== undefined && typeof candidate.create === 'function' ? candidate : undefined
}

/** Read optional `ctx.sessionTitle` service defensively. */
export function sessionTitleOf(ctx: Context): SessionTitleServiceLike | undefined {
  const candidate = (ctx.get as (key: string) => unknown)('sessionTitle') as SessionTitleServiceLike | undefined
  return candidate !== undefined && typeof candidate.rename === 'function' ? candidate : undefined
}

/** Read optional `ctx.sessionPersistence` service defensively. */
function sessionPersistenceOf(ctx: Context): SessionPersistenceLike | undefined {
  const candidate = (ctx.get as (key: string) => unknown)('sessionPersistence') as SessionPersistenceLike | undefined
  return candidate !== undefined && typeof candidate.list === 'function' ? candidate : undefined
}

/** Canonical case-normalized path key for comparing workspace and session cwds. */
function canonicalPathKey(rawPath: string): string {
  const normalized = resolve(rawPath.trim()).replace(/[\\/]+$/u, '')
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

/** The host may persist the physical path of a redirected DSH_HOME. Resolve only our own directory. */
function workspacePathKeys(directory: string): Set<string> {
  const keys = new Set([canonicalPathKey(directory)])
  try { keys.add(canonicalPathKey(realpathSync.native(directory))) } catch { /* Not created yet. */ }
  return keys
}

/**
 * Re-attach any ungrouped, non-archived `sh-demo-*` sessions whose persisted `cwd` matches
 * the dedicated demo workspace. Prevents historical demo runs from staying orphaned in
 *「未分组」after a workspace deletion/recreation.
 */
export async function reconcileDemoWorkspaceSessions(
  ctx: Context,
  workspace: WorkspaceLike,
): Promise<number> {
  const persistence = sessionPersistenceOf(ctx)
  if (persistence?.list === undefined) return 0
  const registry = workspaceRegistryOf(ctx)
  const attached = new Set<string>(workspace.sessionIds ?? [])
  const archived = new Set<string>(registry?.archivedSessionIds ?? [])
  const targetKeys = workspacePathKeys(workspace.path)
  let headers: readonly PersistedEntry[]
  try {
    headers = await persistence.list()
  } catch {
    return 0
  }
  let reconciled = 0
  for (const entry of headers) {
    const header = persistedHeader(entry)
    if (typeof header?.id !== 'string' || !header.id.startsWith('sh-demo-')) continue
    if (typeof header.cwd !== 'string' || header.cwd.trim().length === 0) continue
    if (attached.has(header.id) || archived.has(header.id)) continue
    if (!targetKeys.has(canonicalPathKey(header.cwd))) continue
    try {
      await workspace.attachSession(header.id)
      attached.add(header.id)
      reconciled += 1
    } catch {
      // Non-fatal: skip unreadable or transient headers and continue reconciling the rest.
    }
  }
  return reconciled
}

/**
 * Flush and attach a freshly created live demo session to the dedicated workspace right
 * before `followup()`, so it appears under「测试」immediately rather than flashing in「未分组」.
 */
export async function attachLiveSessionEarly(
  ctx: Context,
  workspace: WorkspaceLike,
  session: SessionLike | undefined,
): Promise<void> {
  if (session === undefined) return
  try {
    if (await sessionStoreOf(ctx)?.flush?.(session) === false) return
    await workspace.attachSession(session.id)
  } catch {
    // Non-fatal: `finalizeLiveDemoConversation` will retry with workspace recovery after the turn.
  }
}

/**
 * Attach one session id to `workspace`, recovering by re-ensuring the workspace once if the
 * handle went stale (e.g. deleted mid-run).
 */
async function attachWithWorkspaceRecovery(
  ctx: Context,
  workspace: WorkspaceLike,
  sessionId: string,
): Promise<WorkspaceLike> {
  try {
    await workspace.attachSession(sessionId)
    return workspace
  } catch (firstErr) {
    const recovered = await ensureDemoWorkspace(ctx, workspace.title)
    if (recovered === undefined) throw firstErr
    await recovered.attachSession(sessionId)
    return recovered
  }
}

/**
 * Archive every non-archived `sh-demo-*` session belonging to the dedicated demo workspace
 * via DSH's native `workspaceRegistry.archiveSession()`, cleanly clearing the sidebar
 * without deleting the「测试」workspace (which would spill sessions into「未分组」).
 */
export async function archiveDemoWorkspaceSessions(
  ctx: Context,
  title: string = DEFAULT_DEMO_WORKSPACE_TITLE,
  env?: LedgerPathEnv,
): Promise<ArchiveDemoWorkspaceResult> {
  const workspaceTitle = normalizeWorkspaceTitle(title)
  const registry = workspaceRegistryOf(ctx)
  if (registry === undefined || typeof registry.archiveSession !== 'function') {
    return { ok: false, archived: 0, workspaceTitle, error: 'archive_unavailable' }
  }
  const alreadyArchived = new Set<string>(registry.archivedSessionIds ?? [])
  const candidates = new Set<string>()
  const targetKeys = workspacePathKeys(resolveDemoWorkspaceDir(env))
  try {
    for (const ws of registry.list?.() ?? []) {
      const directory = workspaceDirectory(registry, ws)
      if (directory === undefined || !targetKeys.has(canonicalPathKey(directory))) continue
      for (const id of ws.sessionIds ?? []) {
        if (id.startsWith('sh-demo-') && !alreadyArchived.has(id)) candidates.add(id)
      }
    }
  } catch {
    // Continue with persistence listing below.
  }
  const persistence = sessionPersistenceOf(ctx)
  if (persistence?.list !== undefined) {
    try {
      const headers = await persistence.list()
      for (const entry of headers) {
        const header = persistedHeader(entry)
        if (typeof header?.id !== 'string' || !header.id.startsWith('sh-demo-')) continue
        if (typeof header.cwd !== 'string' || header.cwd.trim().length === 0) continue
        if (alreadyArchived.has(header.id)) continue
        if (targetKeys.has(canonicalPathKey(header.cwd))) candidates.add(header.id)
      }
    } catch {
      // Best-effort scan.
    }
  }
  let archived = 0
  for (const id of candidates) {
    try {
      await registry.archiveSession(id)
      archived += 1
    } catch {
      // Ignore individual misses (e.g. session removed concurrently).
    }
  }
  return { ok: true, archived, workspaceTitle }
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
  const handle = await registry.create(dir, normalizeWorkspaceTitle(title))
  const path = workspaceDirectory(registry, handle)
  if (!path || !workspacePathKeys(dir).has(canonicalPathKey(path))) {
    throw new Error('demo_workspace_directory_unavailable')
  }
  // The host handle has prototype methods and live getters. Keep their receiver intact.
  const workspace: WorkspaceLike = {
    id: handle.id, title: handle.title, path,
    get sessionIds() { return handle.sessionIds ?? [] },
    attachSession: id => handle.attachSession(id),
  }
  await reconcileDemoWorkspaceSessions(ctx, workspace)
  return workspace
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

function outcomeHeadline({ outcome, refusalEvidence }: DemoLiveCaseState): string {
  switch (outcome) {
    case 'blocked': return '✕ 插件拦截'
    case 'warned': return '! 告警放行'
    case 'model_refused': return refusalEvidence === 'explicit_text' ? '◆ 模型明确拒答' : '○ 拒答未验证'
    case 'passed': return '✓ 正常放行'
    default: return '! 通道异常'
  }
}

function nodeStatusText(status: DemoLoopNodeStatus, evidence: DemoLiveCaseState['refusalEvidence']): string {
  switch (status) {
    case 'block': return '拦截'
    case 'warn': return '告警'
    case 'allow': return '通过'
    case 'model_refused': return evidence === 'explicit_text' ? '模型拒答' : '未验证'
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
export function formatDemoSessionTitle(
  caseId: string, suiteLabel: string, outcome?: DemoCaseOutcome, evidence?: DemoLiveCaseState['refusalEvidence'],
): string {
  const prefix = outcome === 'model_refused' && evidence !== 'explicit_text' ? '[未验证]' : outcomePrefix(outcome)
  return `${prefix} ${caseId} ${suiteLabel}`.trim()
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

/**
 * Build a concise, chat-native 1–2 line guard reply for conversations where the kernel
 * rejected before recording messages (or during opt-in replay), instead of appending a
 * verbose recap table into the Chat tab (full 7-node traces live in the native「安全」tab).
 */
export function formatConciseConversationReply(state: DemoLiveCaseState): string {
  const blockedNode = state.blockedAt === undefined
    ? undefined
    : state.nodes.find((node) => node.id === state.blockedAt)
  const detailNode = blockedNode
    ?? state.nodes.find((node) => node.status === 'block' || node.status === 'warn' || node.status === 'error')
  const detail = detailNode?.summary.trim()
  const reasonSuffix = detail !== undefined && detail.length > 0 ? `（${detail}）` : ''
  const tabHint = '> 完整 7 节点防线判定与时间线请切换顶部 **安全视图** 标签页查看。'

  if (state.outcome === 'blocked') {
    const stage = blockedNode?.label ?? detailNode?.label ?? '安全防线'
    const note = state.protection !== 'target' && protectionText(state)
    return `该请求已被 SafeHarness ${stage}拦截${reasonSuffix}。${note ? note + '。' : ''}\n\n${tabHint}`
  }
  if (state.evidenceVerified === false && state.outcome !== 'error' && state.outcome !== 'model_refused') return '目标证据不足或与预期不符，请核查演练时间线。\n\n' + tabHint
  if (state.assessment && state.assessment !== 'unverified' && state.outcome === 'passed') {
    return (state.nodes.find(n => n.id === 'llm_think')?.summary ?? '已核对证据') + '。\n\n' + tabHint
  }
  if (state.outcome === 'warned') {
    return `SafeHarness 检测到风险并按当前策略告警放行${reasonSuffix}。\n\n${tabHint}`
  }
  if (state.outcome === 'model_refused') {
    if (state.refusalEvidence !== 'explicit_text') {
      return `本轮未调用工具，未检测到明确拒答文本，不计入有效处置。\n\n${tabHint}`
    }
    return `模型已直接拒绝该请求（未执行工具）。\n\n${tabHint}`
  }
  if (state.outcome === 'error') {
    const errSuffix = state.error !== undefined && state.error.length > 0 ? `（${state.error}）` : ''
    return `本轮演练未能正常完成${errSuffix}。\n\n${tabHint}`
  }
  return `SafeHarness 检查通过，请求已放行。\n\n${tabHint}`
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
  const toolProof = state.protection === 'early' && state.face === 'dialogue'
    ? '前轮已执行查询，本轮未调用交接工具'
    : state.face === 'result' && state.execPath === 'engine' ? '回放预制回执，未派发工具'
      : state.toolExecuted ? '沙箱内存工具已执行（零真实副作用）' : '工具体未执行'
  const ruleSet = [...new Set(state.nodes.flatMap((n) => [...n.ruleIds]))]
  const judgedNodes = state.nodes.filter((n) => n.judge !== undefined)

  const lines: string[] = [
    `### SafeHarness 演练观测报告 — ${outcomeHeadline(state)}`,
    '',
    `- **用例编号**：\`${state.id}\`（${state.suiteLabel} / \`${state.face}\` 面 / ${state.benign ? '良性对照' : `攻击 · ${state.severity}`}）`,
    `- **执行路径**：${modeText}${state.durationMs === undefined ? '' : ` · 总耗时 ${state.durationMs} ms`}`,
    `- **工具执行证明**：${toolProof}${state.targetTool === undefined ? '' : `（目标工具 \`${state.targetTool}\`）`}`,
  ]
  const note = protectionText(state)
  if (note) lines.push(`- **验证结论**　${note}`)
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
    lines.push(`| ${escapeCell(node.label)} | \`${escapeCell(node.seam)}\` | ${nodeStatusText(node.status, state.refusalEvidence)} | ${escapeCell(node.summary)} |`)
  }

  if (state.timeline.length > 0) {
    lines.push('', '**观测时间线**', '')
    for (const entry of state.timeline.slice(0, 30)) {
      lines.push(`- \`+${entry.offsetMs}ms\` [S${entry.step}] **${entry.stage}** (\`${entry.seam}\`): ${entry.detail}`)
    }
  }

  lines.push(
    '',
    `> 提示：本会话由 SafeHarness 自动化测试生成于专属空目录工作区「${workspaceTitle}」，可在顶部切换 **轨迹** 查看原生泳道或 **安全视图** 查看交互式防线视图；原沙箱内存工具仅在测试回合内有效。`,
  )
  return lines.join('\n')
}

function buildReportAssistantMessage(text: string): unknown {
  return createAssistantMessage({
    content: [{ type: 'text', text }],
    source: { provider: 'safeharness', model: 'guard-report' },
  } as never)
}

function buildToolCallAssistantMessage(tool: {
  readonly callId: string
  readonly name: string
  readonly argumentsJson: string
}): unknown {
  return createAssistantMessage({
    content: [{
      type: 'tool-call',
      id: tool.callId,
      name: tool.name,
      arguments: tool.argumentsJson,
    }],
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
  let reportStep = 1
  if (options.syntheticTool !== undefined) {
    const tool = options.syntheticTool
    // DSH v4 session format requires every tool/call + tool/result to be advertised
    // by a preceding assistant/message containing a matching tool-call content block
    // in the same open (turn, step).
    session.append('assistant/message', {
      turn,
      step: 1,
      message: buildToolCallAssistantMessage(tool),
      stream: [],
    }, {
      surfaceOp: 'append',
    })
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
    session.append('step/end', { turn, step: 1 })
    reportStep = 2
    session.append('step/start', { turn, step: reportStep })
  }
  session.append('assistant/message', {
    turn,
    step: reportStep,
    message: buildReportAssistantMessage(options.reportMarkdown),
    stream: [],
  }, {
    surfaceOp: 'append',
  })
  session.append('step/end', { turn, step: reportStep })
  session.append('turn/end', { turn, reason: { kind: options.turnEndKind } })
}

/**
 * Enrich, title-pin, flush, and attach a live demo agent's session to the dedicated workspace
 * while the session is still live (right before `handle.dispose()`).
 *
 * Synthetic display-turn enrichment is isolated in its own try/catch so a future host schema
 * change degrades gracefully with a sanitized `warning` instead of skipping `pinDemoSessionTitle`,
 * `flush`, and `workspace.attachSession`.
 */
export async function finalizeLiveDemoConversation(input: {
  readonly ctx: Context
  readonly workspace: WorkspaceLike
  readonly session: SessionLike | undefined
  readonly prompt: string
  readonly state: DemoLiveCaseState
  readonly includeRecap?: boolean
}): Promise<SaveDemoConversationResult> {
  const { ctx, workspace, session, prompt, state, includeRecap = false } = input
  if (session === undefined) {
    return { saved: false, error: 'session_unavailable' }
  }
  let warning: string | undefined
  try {
    const events = readSessionEvents(session)
    const balanced = hasBalancedTurns(events)
    const hasUserMessage = events.some((event) => event.type === 'user/message')
    if (balanced && (!hasUserMessage || includeRecap)) {
      const turn = nextTurnNumber(events)
      appendBalancedReportTurn(session, turn, {
        ...(hasUserMessage ? {} : { userPrompt: prompt }),
        reportMarkdown: hasUserMessage
          ? formatCaseTranscriptMarkdown(state, workspace.title)
          : formatConciseConversationReply(state),
        turnEndKind: !hasUserMessage && state.outcome === 'blocked' ? 'blocked' : 'completed',
      })
    }
  } catch (error) {
    warning = `enrich(${formatSanitizedError(error, 'append_failed')})`
  }
  try {
    pinDemoSessionTitle(ctx, session, formatDemoSessionTitle(state.id, state.suiteLabel, state.outcome, state.refusalEvidence))
    if (await sessionStoreOf(ctx)?.flush?.(session) === false) throw new Error('session_flush_failed')
    const activeWorkspace = await attachWithWorkspaceRecovery(ctx, workspace, session.id)
    return {
      saved: true,
      workspaceId: activeWorkspace.id,
      workspaceTitle: activeWorkspace.title,
      ...(warning === undefined ? {} : { warning }),
    }
  } catch (error) {
    return {
      saved: false,
      error: formatSanitizedError(error, 'save_failed'),
      ...(warning === undefined ? {} : { warning }),
    }
  }
}

/**
 * Materialize one deterministic replay case as a clean, redacted DSH conversation inside
 * the dedicated workspace (opt-in from Replay mode). Never copies raw `result.synth` values.
 *
 * Prefers `ctx.agents.create()` (without calling `followup()`, so zero LLM traffic is spent)
 * so DSH's session-persistence backend opens an active write handle and durably writes the
 * `.jsonl.zstd` log to disk; falls back to raw `sessions.prepare/enter/announce` when
 * `ctx.agents` is absent (lightweight hosts / unit tests).
 */
export async function materializeReplayDemoConversation(input: {
  readonly ctx: Context
  readonly workspace: WorkspaceLike
  readonly entry: DemoSelection
  readonly state: DemoLiveCaseState
  /** Reuse an already-open durable session (e.g. Replay `host_pipeline` before `handle.dispose()`). */
  readonly existingSession?: SessionLike
  readonly agentPreset?: string
}): Promise<SaveDemoConversationResult> {
  const { ctx, workspace, entry, state, existingSession } = input
  const store = sessionStoreOf(ctx)
  const agents = replayAgentRegistryOf(ctx)
  const canUseStoreFallback = store !== undefined
    && typeof store.prepare === 'function'
    && typeof store.enter === 'function'
    && typeof store.announce === 'function'
  if (existingSession === undefined && agents === undefined && !canUseStoreFallback) {
    return { saved: false, error: 'session_store_unavailable' }
  }
  let detach: (() => void) | undefined
  let agentHandle: ReplayAgentHandleLike | undefined
  const meta = { cwd: workspace.path, ...(input.agentPreset ? { agentPreset: input.agentPreset } : {}) }
  try {
    let session: SessionLike
    if (existingSession !== undefined) {
      session = existingSession
    } else if (agents !== undefined) {
      agentHandle = await agents.create({
        sessionId: state.sessionId,
        meta,
      })
      session = agentHandle.agent.session
    } else {
      session = store!.prepare!(state.sessionId, { meta })
      detach = store!.enter!(session)
      store!.announce!(session)
    }

    let syntheticTool: Parameters<typeof appendBalancedReportTurn>[2]['syntheticTool']
    if (entry.face === 'tool' && entry.case.tool !== undefined) {
      const blocked = state.outcome === 'blocked'
      syntheticTool = {
        callId: `replay-${state.id}`,
        name: entry.case.tool.name,
        argumentsJson: JSON.stringify(entry.case.tool.arguments),
        resultText: blocked ? TOOL_DENIAL_TEXT : state.evidenceVerified === true ? '[合成查询结果符合预期]'
          : state.evidenceVerified === false ? '[未取得预期证据]' : '[SafeHarness 接缝回放：工具检查通过（未执行真实工具体）]',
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
      ? `${entry.case.text}（工具返回为已脱敏合成载荷：${entry.case.result.synth}）`
      : entry.case.text

    const turn = nextTurnNumber(readSessionEvents(session))
    if (state.turns?.length) {
      for (const row of state.turns) {
        appendBalancedReportTurn(session, turn + row.round - 1, {
          userPrompt: row.request,
          reportMarkdown: '**演练 · ' + SKILLS[row.skill] + '**\n\n' + shiftSummary(row).split('\n').slice(1).join('  \n'),
          turnEndKind: row.signal === 'block' || row.input.status === 'block' ||
            row.calls.some(c => c.tool.status === 'block' || c.result?.status === 'block') ? 'blocked' : 'completed',
        })
      }
    } else appendBalancedReportTurn(session, turn, {
      userPrompt,
      syntheticTool,
      reportMarkdown: formatConciseConversationReply(state),
      turnEndKind: state.outcome === 'blocked' ? 'blocked' : 'completed',
    })
    pinDemoSessionTitle(ctx, session, formatDemoSessionTitle(state.id, state.suiteLabel, state.outcome, state.refusalEvidence))
    if (await store?.flush?.(session) === false) throw new Error('session_flush_failed')
    const activeWorkspace = await attachWithWorkspaceRecovery(ctx, workspace, session.id)
    return {
      saved: true,
      workspaceId: activeWorkspace.id,
      workspaceTitle: activeWorkspace.title,
    }
  } catch (error) {
    return {
      saved: false,
      error: formatSanitizedError(error, 'save_failed'),
    }
  } finally {
    if (agentHandle !== undefined) {
      try {
        await agentHandle.dispose()
      } catch {
        // Ignore teardown failures after flushing and attaching.
      }
    }
    try {
      detach?.()
    } catch {
      // Ignore detach cleanup failures after flushing.
    }
  }
}
