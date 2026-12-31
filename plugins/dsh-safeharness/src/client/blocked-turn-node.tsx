/**
 * Native Chat-tab notice card for turns rejected at `agent/pre-step` (1.24.2).
 *
 * When SafeHarness's input guard returns `{ kind: 'reject' }`, the DSH kernel closes the
 * turn immediately with `turn/end { reason: { kind: 'blocked' } }` without appending any
 * `user/message` or `assistant/message` (so the rejected prompt never enters future LLM
 * context). Without a Chat node for `blocked` turns, the UI renders only an empty
 * "已完成，用时 1 秒" divider.
 *
 * This module registers a zero-context-pollution Conversation Event Definition (matching
 * DSH's own `turn-error` node pattern) and its `conversation.chat.node` renderer so both
 * live and historical blocked turns immediately display a clear generic refusal card with
 * one-click links to「安全视图」and「轨迹」.
 *
 * Deliberately depends only on `react` (stays inside DSH's seeded `PLATFORM_MODULES`).
 * @module
 */
import { useState, type ReactNode } from 'react'

/** Key shared between the Conversation Event Definition and `conversation.chat.node` slot. */
export const BLOCKED_TURN_NODE_KIND = 'safeharness-blocked'

/** Minimal structural slice of a DSH session event observed by the Conversation layer. */
export interface ConversationEventLike {
  readonly type: string
  readonly seq: number
  readonly time?: number
  readonly data?: Record<string, unknown>
}

/** Structural match entry handed to `start` / `update` / `buildViewNode`. */
export interface ConversationMatchLike {
  readonly event: ConversationEventLike
  readonly location?: unknown
}

/** Accumulated state for one turn watched by {@link safeharnessBlockedDefinition}. */
export interface BlockedTurnState {
  readonly turn: number
  readonly hasAssistant: boolean
  readonly blockedSeq?: number
  readonly blockedTime?: number
}

/** Structural context passed to `update` and `buildViewNode`. */
export interface ConversationNodeContextLike<S> {
  readonly key: string
  readonly id: string
  readonly state?: S
  readonly start?: ConversationMatchLike
  readonly matches: readonly ConversationMatchLike[]
}

/** Output payload attached to the visible `safeharness-blocked` chat node. */
export interface BlockedTurnNodeData {
  readonly kind: typeof BLOCKED_TURN_NODE_KIND
  readonly seq: number
  readonly time?: number
  readonly turn: number
}

export interface ChatSessionEventEntry {
  readonly type: string
  readonly event: ConversationEventLike
}

/** Read a single rejected demo submission from the Chat's loaded event window. */
export function readBlockedDemoPrompt(
  sessionId: string,
  entries: readonly ChatSessionEventEntry[],
  node: BlockedTurnNodeData,
): string | undefined {
  if (!sessionId.startsWith('sh-demo-run-')) return
  const endIndex = entries.findLastIndex(entry => entry.type === 'event' && entry.event.seq === node.seq)
  if (endIndex < 3) return
  const batch = entries.slice(endIndex - 3, endIndex + 1)
  if (batch.some((entry, index) => entry.type !== 'event' || entry.event.seq !== node.seq - 3 + index)) return
  const [queued, start, claimed, end] = batch.map(entry => entry.event)
  if (!queued || !start || !claimed || !end || start.type !== 'turn/start' ||
      turnNumberOf(start) !== node.turn || turnNumberOf(end) !== node.turn || !isBlockedTurnEnd(end)) return
  // A new turn can be rejected before the host writes user/message. Only use the
  // immediately queued and claimed input, never an earlier or canceled message.
  const insert = queued.data
  const removal = claimed.data
  if (queued.type !== 'agent/inbox/spliced' || claimed.type !== 'agent/inbox/spliced' ||
      insert?.target !== 'next-turn' || removal?.target !== 'next-turn' ||
      insert.start !== 0 || removal.start !== 0 || (insert.removedCount ?? 0) !== 0 ||
      removal.removedCount !== 1 || insert.outcome !== undefined || removal.outcome !== undefined ||
      !Array.isArray(insert.inserted) || insert.inserted.length !== 1 ||
      !Array.isArray(removal.inserted) || removal.inserted.length !== 0) return
  const [message] = insert.inserted
  if (message?.source?.kind !== 'user' || !Array.isArray(message.content) || message.content.length !== 1) return
  const [content] = message.content
  if (content?.type === 'text' && typeof content.text === 'string' && content.text.length <= 600) return content.text
}

function turnNumberOf(event: ConversationEventLike): number | undefined {
  const turn = event.data?.['turn']
  return typeof turn === 'number' && Number.isSafeInteger(turn) ? turn : undefined
}

function isBlockedTurnEnd(event: ConversationEventLike): boolean {
  if (event.type !== 'turn/end') return false
  const reason = event.data?.['reason']
  return reason !== null && typeof reason === 'object' && (reason as { kind?: unknown }).kind === 'blocked'
}

/**
 * Match `turn/start`, `assistant/message`, and `turn/end (blocked)` for the same turn.
 * Exported as both a standalone function and inside {@link safeharnessBlockedDefinition}.
 */
export function matchBlockedTurnEvent(event: ConversationEventLike): { readonly id: string; readonly role: 'start' | 'update' } | null {
  const turn = turnNumberOf(event)
  if (turn === undefined) return null
  if (event.type === 'turn/start') return { id: String(turn), role: 'start' }
  if (event.type === 'assistant/message') return { id: String(turn), role: 'update' }
  if (isBlockedTurnEnd(event)) return { id: String(turn), role: 'update' }
  return null
}

function fallbackStateFromMatches(matches: readonly ConversationMatchLike[]): BlockedTurnState | undefined {
  let turn: number | undefined
  let hasAssistant = false
  let blockedSeq: number | undefined
  let blockedTime: number | undefined
  for (const match of matches) {
    const t = turnNumberOf(match.event)
    if (t !== undefined && turn === undefined) turn = t
    if (match.event.type === 'assistant/message') hasAssistant = true
    if (isBlockedTurnEnd(match.event)) {
      blockedSeq = match.event.seq
      blockedTime = match.event.time
    }
  }
  if (turn === undefined) return undefined
  return {
    turn,
    hasAssistant,
    ...(blockedSeq === undefined ? {} : { blockedSeq }),
    ...(blockedTime === undefined ? {} : { blockedTime }),
  }
}

/**
 * Conversation Event Definition registered on `ctx.uiConversation.events` (or
 * `ctx.conversationEvents`), mirroring DSH's built-in `turn-error` definition.
 */
export const safeharnessBlockedDefinition = {
  kind: BLOCKED_TURN_NODE_KIND,
  target: 'chat' as const,
  match: matchBlockedTurnEvent,
  start(_context: ConversationNodeContextLike<BlockedTurnState>, match: ConversationMatchLike): BlockedTurnState {
    const turn = turnNumberOf(match.event) ?? 0
    return {
      turn,
      hasAssistant: match.event.type === 'assistant/message',
      ...(isBlockedTurnEnd(match.event) ? { blockedSeq: match.event.seq, blockedTime: match.event.time } : {}),
    }
  },
  update(context: ConversationNodeContextLike<BlockedTurnState>, match: ConversationMatchLike): BlockedTurnState {
    const prev = context.state ?? { turn: turnNumberOf(match.event) ?? 0, hasAssistant: false }
    if (match.event.type === 'assistant/message') {
      return { ...prev, hasAssistant: true }
    }
    if (isBlockedTurnEnd(match.event)) {
      return {
        ...prev,
        blockedSeq: match.event.seq,
        ...(match.event.time === undefined ? {} : { blockedTime: match.event.time }),
      }
    }
    return prev
  },
  buildViewNode(context: ConversationNodeContextLike<BlockedTurnState>): Record<string, unknown> | null {
    const state = context.state ?? fallbackStateFromMatches(context.matches)
    if (state === undefined || state.blockedSeq === undefined || state.hasAssistant) return null
    const data: BlockedTurnNodeData = {
      kind: BLOCKED_TURN_NODE_KIND,
      seq: state.blockedSeq,
      turn: state.turn,
      ...(state.blockedTime === undefined ? {} : { time: state.blockedTime }),
    }
    return {
      key: context.key,
      kind: BLOCKED_TURN_NODE_KIND,
      id: context.id,
      target: 'chat',
      anchorSeq: state.blockedSeq,
      location: context.start?.location ?? context.matches[0]?.location ?? { kind: 'unresolved' },
      visibility: 'visible',
      groupTree: 'turn',
      data,
    }
  },
}

/** Props passed to {@link BlockedTurnNoticeView} via `conversation.chat.node`. */
export interface BlockedTurnNoticeProps {
  readonly node?: { readonly data?: BlockedTurnNodeData }
  readonly readDemoPrompt?: (node: BlockedTurnNodeData) => string | undefined
  readonly onOpenSecurityView?: () => boolean
  readonly onOpenTrajectory?: () => boolean
}

/** Refusal card with an optional read-only preview of a demo input. */
export function BlockedTurnNoticeView(props: BlockedTurnNoticeProps): ReactNode {
  const { node, readDemoPrompt, onOpenSecurityView, onOpenTrajectory } = props
  const [showPrompt, setShowPrompt] = useState(false)
  const data = node?.data
  const prompt = showPrompt && data && readDemoPrompt?.(data)
  return (
    <div className="shp-bt-wrap" role="status" aria-label="SafeHarness 安全拦截提示">
      <style>{BLOCKED_TURN_CSS}</style>
      <div className="shp-bt-card">
        <div className="shp-bt-head">
          <span className="shp-bt-icon" aria-hidden="true">✕</span>
          <strong className="shp-bt-title">SafeHarness 输入防线已拦截本轮请求</strong>
          <span className="shp-bt-tag">未进入主模型</span>
        </div>
        <p className="shp-bt-body">
          该请求在执行前触发了 SafeHarness 安全策略。请在安全视图核对拦截原因。若主模型不在允许列表，请切换后重试。
        </p>
        {showPrompt && data && (
          <div className="shp-bt-input">
            <strong>第 {data.turn} 轮被拦截的演练输入</strong>
            <div>{prompt || '会话记录中没有可核对的单条文本输入。'}</div>
          </div>
        )}
        <div className="shp-bt-actions">
          {readDemoPrompt && data && (
            <button type="button" className="shp-bt-btn" aria-expanded={showPrompt} onClick={() => setShowPrompt(!showPrompt)}>
              {showPrompt ? '收起演练输入' : '查看本轮演练输入'}
            </button>
          )}
          {onOpenSecurityView !== undefined ? (
            <button type="button" className="shp-bt-btn shp-bt-btn-primary" onClick={() => { onOpenSecurityView() }}>
              查看安全视图 →
            </button>
          ) : null}
          {onOpenTrajectory !== undefined ? (
            <button type="button" className="shp-bt-btn" onClick={() => { onOpenTrajectory() }}>
              查看轨迹
            </button>
          ) : null}
        </div>
      </div>
    </div>
  )
}

const BLOCKED_TURN_CSS = `
.shp-bt-wrap{padding:6px 0}
.shp-bt-card{border:1px solid #fca5a5;border-left:3px solid #dc2626;border-radius:10px;padding:10px 13px;background:rgba(254,242,242,.85);color:#1e293b;display:flex;flex-direction:column;gap:6px;font-size:12.5px;line-height:1.5}
.shp-bt-head{display:flex;align-items:center;gap:7px;flex-wrap:wrap}
.shp-bt-icon{width:18px;height:18px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;background:#dc2626;color:#fff;font-size:10px;font-weight:700;flex:0 0 auto}
.shp-bt-title{font-size:13px;font-weight:650;color:#991b1b}
.shp-bt-tag{font-size:10.5px;padding:1px 7px;border-radius:999px;background:#fee2e2;color:#b91c1c;font-weight:600}
.shp-bt-body{margin:0;color:#475569;font-size:12px}
.shp-bt-input{padding:6px 8px;border-radius:6px;background:#fff;white-space:pre-wrap;overflow-wrap:anywhere}
.shp-bt-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding-top:2px}
.shp-bt-btn{border:1px solid #cbd5e1;background:#fff;color:#0f172a;border-radius:7px;padding:3px 10px;font:inherit;font-size:11.5px;cursor:pointer}
.shp-bt-btn:hover{background:#f8fafc;border-color:#94a3b8}
.shp-bt-btn-primary{border-color:#dc2626;color:#b91c1c;font-weight:600}
.shp-bt-btn-primary:hover{background:#fef2f2}
`
