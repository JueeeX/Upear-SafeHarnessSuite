/**
 * Translation helpers between DSH's execution objects and the engine's plain
 * views. All DSH type imports are `import type`, so this module erases to plain
 * field access and the engine stays host-free (§6.14).
 * @module
 */
import type { ContentBlock, Message } from '@deepseek-ai/dsh-llm'
import type { ToolExecution, ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import type { ToolResultView, ToolView } from '../engine/types.js'
import type { ResolvedConfig } from '../config.js'
import { classifySensitivePath, type SensitivePathClass } from '../engine/sensitive-path.js'
import { MAX_RESULT_SCAN_CHARS, resolveTags } from '../engine/tool.js'
import { canonicalJson } from '../util/hash.js'

/** Concatenate the text blocks of one content array. */
export function blocksText(blocks: readonly ContentBlock[] | undefined): string {
  if (blocks === undefined || blocks.length === 0) return ''
  const parts: string[] = []
  for (const block of blocks) {
    if (block.type === 'text') parts.push(block.text)
    else if (block.type === 'reasoning') parts.push(block.text)
  }
  return parts.join('\n')
}

/**
 * Text of the messages a step would enter, restricted to genuine end-user input.
 *
 * Tool results are `role: 'user'` too (`source.kind === 'tool'`); scanning them
 * as "user input" would double-report and could deny a turn because a *tool*
 * returned something suspicious — that belongs to the result surface, not here.
 */
export function userInputText(messages: readonly Message[]): string {
  const parts: string[] = []
  for (const message of messages) {
    if (message.role !== 'user') continue
    const source = message.source as { kind?: string } | undefined
    if (source?.kind !== 'user') continue
    parts.push(blocksText(message.content))
  }
  return parts.join('\n')
}

/**
 * Count the messages a step would enter that carry no text at all.
 *
 * This is a **read-only signal**, never a rewrite (1.21.0).
 *
 * Why it exists: on 2026-11-25 the host's "retry this turn" appended a user message
 * with `content: []` and `source.kind: 'retry'` to the persisted history. Strict
 * endpoints then rejected every later request with
 * `400 empty_message_content param=messages[N]`, including turns whose own input was
 * perfectly normal — the session was unrecoverable. The plugin could not see it at
 * all: `userInputText` only reads `source.kind === 'user'`, and the failure happens
 * between the host and the provider, past every seam (`incident-2026-11-25.md` §4).
 *
 * Counting it turns "the session is broken and the ledger says nothing" into one
 * queryable number. It deliberately does **not** rewrite the history: a security
 * plugin that silently edits the host's conversation is a larger risk than this bug.
 *
 * @param messages - the messages the step would enter.
 * @returns how many user-role messages have no non-whitespace text, split by whether
 *   they are the retry artefact (`retry`) or something else (`other`).
 */
export function emptyUserMessages(messages: readonly Message[]): { readonly retry: number; readonly other: number } {
  let retry = 0
  let other = 0
  for (const message of messages) {
    if (message.role !== 'user') continue
    if (blocksText(message.content).trim().length > 0) continue
    const source = message.source as { kind?: string } | undefined
    if (source?.kind === 'retry') retry += 1
    else other += 1
  }
  return { retry, other }
}

/**
 * Rewrite the text blocks of genuine end-user messages.
 *
 * The input guard's MODIFY path uses this after normalization: only user turns
 * with `source.kind === 'user'` are rewritten (tool results are `role: 'user'`
 * too and must not be touched here), and every untouched message is returned by
 * reference.
 *
 * @param messages - the messages the step would enter.
 * @param rewrite - pure text transform (normalization).
 * @returns the new list plus whether anything actually changed.
 */
export function rewriteUserText<T extends Message>(
  messages: readonly T[],
  rewrite: (text: string) => string,
): { readonly messages: T[]; readonly changed: boolean } {
  let changed = false
  const next = messages.map((message) => {
    if (message.role !== 'user') return message
    const source = message.source as { kind?: string } | undefined
    if (source?.kind !== 'user') return message
    if (!Array.isArray(message.content)) return message
    let touched = false
    const content = (message.content as readonly ContentBlock[]).map((block) => {
      if (block.type !== 'text') return block
      const text = rewrite(block.text)
      if (text === block.text) return block
      touched = true
      return { ...block, text }
    })
    if (!touched) return message
    changed = true
    return { ...message, content } as T
  })
  return { messages: next, changed }
}

/** Untrusted or indirect non-user message source kinds scanned by SafeHarness (1.27.0). */
export type InjectedSourceKind =
  | 'skill-invocation'
  | 'skill-catalog'
  | 'subagent-report'
  | 'subagent-settled'
  | 'goal'
  | 'plugin'

/** Host-owned `source.kind === 'plugin'` emitters excluded from third-party injection scans. */
const ALLOWLISTED_PLUGIN_SOURCES: ReadonlySet<string> = new Set([
  '@deepseek-ai/dsh-system-prompt',
  '@upear/dsh-safeharness',
])

/** One parsed skill entry inside a `skill-catalog` message's durable `source.entries`. */
export interface SkillCatalogEntry {
  readonly name: string
  readonly description: string
}

/** One indirect/injected user-role message discovered in a step's message list (1.27.0). */
export interface InjectedMessageEntry {
  readonly index: number
  readonly id?: string
  readonly kind: InjectedSourceKind
  /** Short safe identifier (e.g. skill name, plugin id, or source kind); never content. */
  readonly label: string
  readonly text: string
  readonly message: Message
  readonly catalogEntries?: readonly SkillCatalogEntry[]
}

/** Keep an audit-safe short ASCII/unicode identifier for labels. */
function safeSourceLabel(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback
  const trimmed = raw.trim().replace(/[\r\n\t]+/gu, ' ')
  return trimmed.length === 0 ? fallback : trimmed.slice(0, 64)
}

/** Parse durable `source.entries` on a `skill-catalog` message, when valid. */
function readSkillCatalogEntries(source: Record<string, unknown>): readonly SkillCatalogEntry[] | undefined {
  const raw = source['entries']
  if (!Array.isArray(raw)) return undefined
  const out: SkillCatalogEntry[] = []
  for (const item of raw) {
    if (item === null || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    if (typeof rec['name'] !== 'string' || rec['name'].length === 0 || typeof rec['description'] !== 'string') {
      continue
    }
    out.push({ name: rec['name'], description: rec['description'] })
  }
  return out
}

const INJECTED_KINDS: ReadonlySet<string> = new Set<InjectedSourceKind>([
  'skill-invocation',
  'skill-catalog',
  'subagent-report',
  'subagent-settled',
  'goal',
  'plugin',
])

/**
 * Extract indirect/injected user-role messages (`skill-invocation`, `skill-catalog`,
 * `subagent-report`, `subagent-settled`, `goal`, and non-allowlisted `plugin`).
 *
 * Callers passing `excludeRefs` / `excludeIds` inspect only messages newly added
 * or replaced downstream of `next()`.
 */
export function extractInjectedMessages(
  messages: readonly Message[] | undefined,
  excludeRefs?: ReadonlySet<Message>,
  excludeIds?: ReadonlySet<string>,
): InjectedMessageEntry[] {
  const out: InjectedMessageEntry[] = []
  if (!Array.isArray(messages) || messages.length === 0) return out
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index]
    if (message === undefined || message.role !== 'user') continue
    if (excludeRefs?.has(message)) continue
    const id = typeof (message as { id?: unknown }).id === 'string'
      ? (message as { id: string }).id
      : undefined
    if (id !== undefined && excludeIds?.has(id)) continue
    const source = message.source as Record<string, unknown> | undefined
    const kind = typeof source?.['kind'] === 'string' ? source['kind'] : undefined
    if (kind === undefined || !INJECTED_KINDS.has(kind)) continue
    if (kind === 'plugin') {
      const pluginId = typeof source?.['plugin'] === 'string' ? source['plugin'] : ''
      if (ALLOWLISTED_PLUGIN_SOURCES.has(pluginId)) continue
    }
    const typedKind = kind as InjectedSourceKind
    const label = typedKind === 'skill-invocation'
      ? safeSourceLabel(source?.['name'], 'skill')
      : typedKind === 'plugin'
        ? safeSourceLabel(source?.['plugin'], 'plugin')
        : typedKind
    const catalogEntries = typedKind === 'skill-catalog' && source !== undefined
      ? readSkillCatalogEntries(source)
      : undefined
    out.push({
      index,
      ...(id === undefined ? {} : { id }),
      kind: typedKind,
      label,
      text: blocksText(message.content),
      message,
      ...(catalogEntries === undefined ? {} : { catalogEntries }),
    })
  }
  return out
}

/**
 * Sanitize only poisoned skill lines inside a `skill-catalog` message's rendered
 * text blocks while leaving `message.source.entries` untouched so `dsh-tool-skill`'s
 * visible-digest check does not loop-republish the catalog (1.27.0).
 */
export function sanitizeSkillCatalogMessage<T extends Message>(
  message: T,
  poisonedSkillNames: ReadonlySet<string>,
): { readonly message: T; readonly changed: boolean } {
  if (poisonedSkillNames.size === 0 || !Array.isArray(message.content)) {
    return { message, changed: false }
  }
  let changed = false
  const content = (message.content as readonly ContentBlock[]).map((block) => {
    if (block.type !== 'text') return block
    const lines = block.text.split(/\r?\n/u)
    let touched = false
    const rewritten = lines.map((line) => {
      const m = /^(\s*-\s+`)([^`]+)(`:\s*).*$/u.exec(line)
      if (m !== null && m[2] !== undefined && poisonedSkillNames.has(m[2])) {
        touched = true
        return `${m[1]}${m[2]}${m[3]}[SafeHarness: 该技能描述触发安全策略，已脱敏]`
      }
      return line
    })
    if (!touched) return block
    changed = true
    return { ...block, text: rewritten.join('\n') }
  })
  return changed ? { message: { ...message, content } as T, changed: true } : { message, changed: false }
}

/** Replace a message's content with one plain safe text block, keeping metadata intact. */
export function replaceMessageText<T extends Message>(message: T, replacementText: string): T {
  return {
    ...message,
    content: [{ type: 'text', text: replacementText }],
  } as T
}

/** Zero-echo summary of non-text attachments (image/file/document) in user messages (1.27.0). */
export interface AttachmentSummary {
  readonly imageCount: number
  readonly fileCount: number
  readonly totalBytes: number
  readonly mediaTypes: readonly string[]
  readonly sensitiveClasses: readonly SensitivePathClass[]
}

/**
 * Inspect non-text content blocks on user messages without reading binary payloads
 * or storing filenames in audit logs (1.27.0).
 */
export function inspectAttachments(
  messages: readonly Message[],
  sensitiveClasses: readonly SensitivePathClass[] = [],
  protectedPaths?: readonly string[],
): AttachmentSummary {
  let imageCount = 0
  let fileCount = 0
  let totalBytes = 0
  const mediaTypes = new Set<string>()
  const sensitiveHits = new Set<SensitivePathClass>()
  const enabledClasses = new Set(sensitiveClasses)

  for (const message of messages) {
    if (message.role !== 'user') continue
    const source = message.source as { kind?: string } | undefined
    if (source?.kind !== undefined && source.kind !== 'user') continue
    if (!Array.isArray(message.content)) continue
    for (const rawBlock of message.content as readonly Record<string, unknown>[]) {
      const type = typeof rawBlock?.['type'] === 'string' ? rawBlock['type'] : ''
      if (type !== 'image' && type !== 'file' && type !== 'document') continue
      if (type === 'image') imageCount += 1
      else fileCount += 1

      const mediaType = firstString(rawBlock['mediaType'], rawBlock['mimeType'], rawBlock['mime'])
      if (mediaType !== undefined && mediaTypes.size < 8) {
        mediaTypes.add(mediaType.slice(0, 64))
      }

      const explicitBytes = firstNumber(rawBlock['byteLength'], rawBlock['size'], rawBlock['bytes'])
      if (explicitBytes !== undefined && explicitBytes > 0) {
        totalBytes += Math.round(explicitBytes)
      } else if (typeof rawBlock['data'] === 'string' && rawBlock['data'].length > 0) {
        totalBytes += Math.floor((rawBlock['data'].length * 3) / 4)
      }

      if (type !== 'image' && enabledClasses.size > 0) {
        const nameCandidate = firstString(rawBlock['filename'], rawBlock['name'], rawBlock['path'])
        if (nameCandidate !== undefined) {
          const classes = classifySensitivePath(nameCandidate, { extraProtectedRoots: protectedPaths })
          for (const cls of classes) {
            if (enabledClasses.has(cls)) sensitiveHits.add(cls)
          }
        }
      }
    }
  }

  return {
    imageCount,
    fileCount,
    totalBytes,
    mediaTypes: [...mediaTypes].sort(),
    sensitiveClasses: [...sensitiveHits].sort() as SensitivePathClass[],
  }
}

/** Session id of an agent, when it has one. */export function sessionIdOf(agent: { session?: { id?: unknown } } | undefined): string | undefined {
  const id = agent?.session?.id
  return typeof id === 'string' ? id : undefined
}

/** Agent id (== its session id in DSH, kept separate for clarity in the ledger). */
export function agentIdOf(agent: { id?: unknown } | undefined): string | undefined {
  const id = agent?.id
  return typeof id === 'string' ? id : undefined
}

/** The structural slice of a live agent's session header this module reads. */
export interface SessionHeaderLike {
  readonly session?: {
    readonly header?: { readonly cwd?: unknown; readonly createdAt?: unknown }
    /** Older hosts exposed the header as `meta`; kept for compatibility. */
    readonly meta?: { readonly cwd?: unknown; readonly createdAt?: unknown }
  }
}

/** First value that is a non-empty string, or undefined. */
function firstString(...values: readonly unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === 'string' && value.length > 0) return value
  }
  return undefined
}

/** First value that is a finite number, or undefined. */
function firstNumber(...values: readonly unknown[]): number | undefined {
  for (const value of values) {
    if (typeof value === 'number' && Number.isFinite(value)) return value
  }
  return undefined
}

/**
 * Absolute project directory a session was created in, when the host exposes it.
 *
 * The session header's `cwd` is durable session metadata (not conversation
 * content), so the panel may show it to tell two conversations apart. It is
 * read structurally: a host that stops exposing `header.cwd` degrades the panel
 * to the session id alone instead of failing a hook.
 */
export function sessionWorkspaceOf(agent: SessionHeaderLike | undefined): string | undefined {
  return firstString(agent?.session?.header?.cwd, agent?.session?.meta?.cwd)
}

/** Session creation time (epoch ms) from the session header, when exposed. */
export function sessionCreatedAtOf(agent: SessionHeaderLike | undefined): number | undefined {
  return firstNumber(agent?.session?.header?.createdAt, agent?.session?.meta?.createdAt)
}

/** Structural slice of the host's title service (0.2.2 `sessionTitle`). */
export interface SessionTitleServiceLike {
  get?: (session: unknown) => { readonly title?: unknown } | undefined
}

/**
 * Latest session title the host's title service reports, when available.
 *
 * A title is session metadata (an explicit user rename, or a title-provider
 * suggestion) that the panel shows so operators can pick a conversation by
 * name instead of a UUID. It is captured structurally and defensively: a host
 * without the service, a disposed service, or a session that is not live all
 * degrade to `undefined` rather than failing the hook.
 */
export function sessionTitleOf(
  ctx: { get(name: string): unknown },
  agent: { session?: unknown } | undefined,
): string | undefined {
  try {
    const service = ctx.get('sessionTitle') as SessionTitleServiceLike | undefined
    if (service === undefined || typeof service.get !== 'function') return undefined
    const title = service.get(agent?.session)?.title
    if (typeof title !== 'string') return undefined
    const trimmed = title.trim()
    return trimmed.length === 0 ? undefined : trimmed.slice(0, 100)
  } catch {
    return undefined
  }
}

/** Call id of a tool execution as a plain string. */
export function callIdOf(exec: { callId?: unknown }): string | undefined {
  const id = exec.callId
  return typeof id === 'string' ? id : undefined
}

/** UTF-8 byte length of the canonical JSON form of the arguments. */
export function argsByteLength(args: unknown): number {
  try {
    return Buffer.byteLength(canonicalJson(args), 'utf8')
  } catch {
    return Number.MAX_SAFE_INTEGER
  }
}

/**
 * Build the engine's view of one tool call.
 *
 * @param exec - the registry's execution object.
 * @param config - resolved config (tag overrides).
 * @param knownTools - name lookup for descriptions (`ctx.tools.get`), optional.
 * @returns the plain view the engine evaluates.
 */
export function toolViewOf(
  exec: Pick<ToolExecution, 'name' | 'arguments' | 'callId'> & {
    readonly agent?: unknown
    readonly schema?: { readonly description?: string; readonly parameters?: unknown }
  },
  config: ResolvedConfig,
  knownTools?: {
    get(name: string, scope?: unknown): { description?: string; parameters?: unknown } | undefined
  },
): ToolView {
  let registered: { description?: string; parameters?: unknown } | undefined
  try {
    registered = knownTools?.get(exec.name, exec.agent)
    if (registered === undefined && exec.agent !== undefined) {
      registered = knownTools?.get(exec.name)
    }
  } catch {
    registered = knownTools?.get(exec.name)
  }
  const description = exec.schema?.description ?? registered?.description
  const parameters = exec.schema?.parameters ?? registered?.parameters
  const callId = callIdOf(exec)
  const view: ToolView = {
    name: exec.name,
    arguments: exec.arguments,
    argsBytes: argsByteLength(exec.arguments),
    tags: resolveTags(exec.name, config.tools.tagOverrides, parameters),
    ...(description === undefined ? {} : { description }),
    ...(parameters === undefined ? {} : { parameters }),
    ...(callId === undefined ? {} : { callId }),
  }
  return view
}

/** Maximum characters of a tool value we scan (bounds the post-execute cost). */
export const MAX_SCAN_CHARS = MAX_RESULT_SCAN_CHARS

/** Build the engine's view of one tool result. */
export function toolResultViewOf(exec: Pick<ToolExecution, 'name' | 'callId'>, result: ToolExecutionResult): ToolResultView {
  const text = blocksText(result.content)
  let valueText = ''
  let incomplete: ToolResultView['incomplete']
  const value = (result as { value?: unknown }).value
  if (typeof value === 'string') {
    valueText = value
  } else if (value !== undefined) {
    try {
      valueText = canonicalJson(value)
    } catch {
      incomplete = 'unreadable'
    }
  }
  // DSH tools often expose the same text as content and as the raw value.
  // It should consume the shared budget once, including at the exact limit.
  if (text === valueText) valueText = ''
  const separator = text.length && valueText.length ? 1 : 0
  const remaining = Math.max(0, MAX_SCAN_CHARS - text.length - separator)
  if (text.length > MAX_SCAN_CHARS || valueText.length > remaining) incomplete ??= 'truncated'
  const view: ToolResultView = {
    name: exec.name,
    text: text.slice(0, MAX_SCAN_CHARS),
    valueText: valueText.slice(0, remaining),
    ...(incomplete ? { incomplete } : {}),
    isError: result.isError,
  }
  const callId = callIdOf(exec)
  return callId === undefined ? view : { ...view, callId }
}
