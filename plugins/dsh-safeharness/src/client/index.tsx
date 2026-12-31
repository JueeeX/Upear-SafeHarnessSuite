/**
 * Browser half of the SafeHarness panel (T5.3, 1.9.3).
 *
 * It contributes the same workbench to three host surfaces:
 *
 * - `settings.plugins.tab` — the tab inside the Plugins settings section (since
 *   1.9.0, kept for profiles whose plugins page is not composed);
 * - `plugins.bundle.config` — the bundle's own page, keyed by npm package name
 *   and rendered between the description and the rows. This is the surface the
 *   bundle's page has for its own configuration, and without it the page falls
 *   back to the package README as its whole body (the 1.9.2 report);
 * - `plugins.row.config` — the row's page, keyed `<package>#<row id>`, which
 *   gives the `safeharness` row a Configure control;
 * - `plugins.detail.actions` — the head control that opens the full manual on
 *   GitHub. The host's detail document is plain Markdown (raw HTML and relative
 *   links are dropped), so the README above the workbench stays a short summary
 *   and the button is the way to the long form.
 *
 * Every registration goes through `ctx.slots.inject`, so it waits for the slot's
 * declaration instead of assuming it: a profile that does not compose the
 * settings plugins page (or a future host that renames a slot) leaves that
 * surface out of the UI instead of failing the browser boot.
 *
 * Deliberate dependencies: `react` only (a platform seed module). Every DSH
 * client package is avoided — the browser module table has exactly ten
 * specifiers and the ui-slots build seeded into the packaged shell is not
 * something this package can type against safely. The context is therefore read
 * structurally, and the component receives plain data through its inject face.
 * @module
 */
import type { ReactNode } from 'react'
import {
  PANEL_CHANNEL,
  PANEL_DEMO_ENDPOINT,
  PANEL_DRAFT_ENDPOINT,
  PANEL_EXPORT_ENDPOINT,
  PANEL_PATROL_ENDPOINT,
  PANEL_RELOAD_ENDPOINT,
  PANEL_RULE_WRITE_ENDPOINT,
  PANEL_SCHEDULE_ENDPOINT,
  PANEL_SETTINGS_ENDPOINT,
  PANEL_STATUS_ENDPOINT,
} from '../panel/protocol.js'
import type {
  DemoArchiveWorkspaceValue,
  DemoCatalogValue,
  DemoExportValue,
  DemoRunSnapshot,
  DemoSessionTraceValue,
  DemoStartInput,
  DemoTopologySnapshot,
  PanelDemoResult,
  PanelDraftResult,
  PanelDraftValue,
  PanelExportResult,
  PanelExportValue,
  PanelJudgeProbe,
  PanelJudgeProbeInput,
  PanelPatrolReport,
  PanelPatrolResult,
  PanelPayload,
  PanelProbeResult,
  PanelProviderAdded,
  PanelProviderInput,
  PanelProviderResult,
  PanelReloadResult,
  PanelResult,
  PanelRuleWriteResult,
  PanelRuleWriteValue,
  PanelRuleHistoryResult,
  PanelRuleHistoryValue,
  PanelRuleRollbackResult,
  PanelRuleRollbackValue,
  PanelSchedule,
  PanelScheduleResult,
  PanelSettingsPatch,
  PanelSettingsResult,
  PanelSettingsValue,
} from '../panel/protocol.js'
import { SafeHarnessPanel } from './panel.js'
import { SessionSecurityView, type SessionSecurityViewProps } from './session-security-view.js'
import {
  BLOCKED_TURN_NODE_KIND,
  BlockedTurnNoticeView,
  readBlockedDemoPrompt,
  safeharnessBlockedDefinition,
  type BlockedTurnNoticeProps,
  type ChatSessionEventEntry,
} from './blocked-turn-node.js'

/** Target sub-tab inside DSH's conversation frame when jumping from `演练台` (1.23.0). */
export type ConversationTargetView = 'chat' | 'trajectory' | 'safeharness'

/** Outcome returned by {@link PanelFace.openConversation}. */
export interface OpenConversationResult {
  readonly ok: boolean
  readonly dismissed: boolean
  readonly viewSwitched: boolean
  readonly reason?: string
}

/**
 * What the host passes to a slot component besides the injected face.
 *
 * Only `view` is read: `'page'` is the full page body (ours), `'summary'` is the
 * title-side block some slots draw instead — we have nothing to say there.
 */
export interface SlotViewProps {
  /** `'page'` for a body with its own save controls, `'summary'` for a title-side block. */
  readonly view?: string
  /** Optional modal-dismiss callback when supplied by the enclosing host slot. */
  readonly close?: () => void
}

/** Options the host accepts for one slot registration. */
export interface SlotRegisterOptions {
  /** Slot name the registration is attached to. */
  readonly name: string
  /** List-entry registration id (owner-assigned); not used by the config slots. */
  readonly id?: string
  /** Key for a keyed slot: bundle package name, or `<package>#<row id>`. */
  readonly key?: string
  /** Locale namespace the host resolves the registration's labels in. */
  readonly locale?: string
  /** Ordering hint inside a slot. */
  readonly order?: number
  /** Static label for list slots. */
  readonly label?: () => string
  /** Face injected into the component (receives `sessionId` on session-scoped slots). */
  readonly inject?: (sessionId?: string) => unknown
}

/** The slice of the browser plugin context this half uses. */
export interface ClientContextLike {
  readonly get?: (name: string) => unknown
  readonly reflect?: { readonly get?: (name: string, strict?: boolean) => unknown }
  readonly slots: {
    inject(name: string, callback: () => () => void): () => void
    register<P>(options: SlotRegisterOptions, component: (props: P) => ReactNode): () => void
  }
}

/** What the registration injects into the component. */
export interface PanelFace {
  readonly packs?: import('../packs/types.js').PackCall
  /** Read one fresh payload from the Host. */
  readonly load: () => Promise<PanelPayload>
  /** Run one patrol on the Host (POST; the Host enforces single-flight + cooldown). */
  readonly patrol: () => Promise<PanelPatrolReport>
  /** Ask the drafting route for one candidate rule (never applied). */
  readonly draft: (input: { readonly session?: string; readonly description: string; readonly kind: 'inform' | 'chain' }) => Promise<PanelDraftValue>
  /** Arm/disarm the optional patrol timer. */
  readonly schedule: (input: { readonly enabled: boolean; readonly intervalMinutes: number | null }) => Promise<PanelSchedule>
  /** Re-read the rule directory without restarting the host. */
  readonly reloadRules: () => Promise<{ readonly rules: number; readonly chains: number; readonly hash: string }>
  /**
   * Land one drafted rule as a file in `rules.dir` and hot-reload it. The Host owns
   * every gate (whitelist, loader pre-check, atomic write, no-overwrite default).
   */
  readonly writeRule: (input: {
    readonly filename: string
    readonly yaml: string
    readonly overwrite: boolean
  }) => Promise<PanelRuleWriteValue>
  /** List the retained rule-directory snapshots (1.14.0). */
  readonly ruleHistory: () => Promise<PanelRuleHistoryValue>
  /** Restore one snapshot; the Host runs the loader gate before touching the disk. */
  readonly rollbackRule: (snapshot: string) => Promise<PanelRuleRollbackValue>
  /** Read the judge/drafting routes and the provider catalog (1.7.0 `settings` endpoint). */
  readonly loadSettings: () => Promise<PanelSettingsValue>
  /** Save a partial route change; the Host validates and hot-reloads it. */
  readonly saveSettings: (patch: PanelSettingsPatch) => Promise<PanelSettingsValue>
  /** Add one hand-declared provider route (URL + protocol + model; key write-only). */
  readonly addProvider: (input: PanelProviderInput) => Promise<PanelProviderAdded>
  /** Remove one route this panel added. */
  readonly deleteProvider: (id: string) => Promise<PanelProviderAdded>
  /** Probe the judge route (or an unsaved draft candidate) once; returns status and timing only. */
  readonly probeJudge: (candidate?: PanelJudgeProbeInput) => Promise<PanelJudgeProbe>
  /** Bounded NDJSON slice of the already-redacted ledger. */
  readonly exportLedger: (limit?: number) => Promise<PanelExportValue>
  /** Read business-dataset catalog and policy readiness for the「演练台」tab (1.22.0). */
  readonly demoCatalog?: () => Promise<DemoCatalogValue>
  /** Start one live or replay automated demo run (1.22.0). */
  readonly demoStart?: (input: DemoStartInput) => Promise<DemoRunSnapshot>
  /** Poll the current or last completed demo run snapshot (1.22.0). */
  readonly demoStatus?: () => Promise<DemoRunSnapshot | null>
  /** Abort an active demo run (1.22.0). */
  readonly demoCancel?: () => Promise<DemoRunSnapshot | null>
  /** Export the current/last demo run as an offline HTML or JSON report (1.22.0). */
  readonly demoExport?: (format: 'json' | 'html') => Promise<DemoExportValue>
  /** Read sanitized Agent topology & sandbox-vs-host tool inventory (1.23.0). */
  readonly demoTopology?: () => Promise<DemoTopologySnapshot>
  /** Read SafeHarness 7-node trace for one conversation session (1.23.0). */
  readonly demoSessionTrace?: (sessionId: string) => Promise<DemoSessionTraceValue>
  /** Archive historical `sh-demo-*` sessions under the demo workspace via native DSH archive (1.24.3). */
  readonly demoArchiveWorkspace?: (workspaceTitle?: string) => Promise<DemoArchiveWorkspaceValue>
  /** Refresh DSH client sidebar baselines for workspaces and sessions (1.23.0; `fresh` in 1.24.0). */
  readonly refreshConversations?: (options?: { readonly fresh?: boolean }) => Promise<void>
  /** Switch DSH's main canvas to a persisted session and best-effort dismiss the modal (1.23.0). */
  readonly openConversation?: (sessionId: string, targetView?: ConversationTargetView) => Promise<OpenConversationResult>
}

/** Built-in conversation view tab slot owned by `dsh-client-ui-conversation` (`chat`=0, `trajectory`=10). */
const CONVERSATION_VIEW_SLOT = 'conversation.view'

/** Built-in keyed chat-node slot owned by `dsh-client-ui-conversation` (1.24.2). */
const CONVERSATION_CHAT_NODE_SLOT = 'conversation.chat.node'

/** Slot this tab is contributed to (owned by the plugins settings section). */
const TAB_SLOT = 'settings.plugins.tab'

/** Bundle-detail slot: keyed by the bundle's npm package name. */
const BUNDLE_CONFIG_SLOT = 'plugins.bundle.config'

/** Row-detail slot: keyed `<package>#<row id>`. */
const ROW_CONFIG_SLOT = 'plugins.row.config'

/**
 * Detail-page head slot (list): the docs button.
 *
 * The plugin page renders the package README above the bundle's configuration,
 * and the host's detail document is plain Markdown — raw HTML (so no in-page
 * `<details>` fold) and relative links are dropped. The head control is the one
 * clickable affordance outside that document, so the full manual opens from here.
 */
const DETAIL_ACTIONS_SLOT = 'plugins.detail.actions'

/** Full manual on GitHub (absolute: the detail document only links absolutes). */
const DOCS_URL = 'https://github.com/JueeeX/Upear-SafeHarnessSuite-dsh/blob/main/MANUAL.md'

/** Package name used as the bundle key (also the registration id of the tab). */
const PACKAGE_NAME = '@upear/dsh-safeharness'

/** Row id this bundle's patch declares, used as the row key. */
const ROW_ID = 'safeharness'

/** Subject a detail-page contribution is rendered with (the parts this half reads). */
export interface DetailSubject {
  /** `bundle` / `row` / `item`, as the host names the open page. */
  readonly kind: 'bundle' | 'row' | 'item'
  /** The bundle the page is about, for bundle and row pages. */
  readonly pkg?: { readonly name: string }
}

/** Owner props of a `plugins.detail.actions` entry. */
export interface DetailActionProps {
  /** The page's subject; an entry renders null for a subject it has nothing for. */
  readonly subject: DetailSubject
}

/**
 * The docs control shown at the head of this plugin's own detail pages.
 *
 * It renders only for our bundle (or one of its rows): the slot is shared by
 * every plugin's detail page, and a contribution that ignored the subject would
 * put a SafeHarness link on strangers' pages.
 *
 * @param props - the page's subject.
 * @returns an external link styled as a small button, or null.
 */
function DocsAction({ subject }: DetailActionProps): ReactNode {
  if (subject.pkg?.name !== PACKAGE_NAME) return null
  return (
    <a
      href={DOCS_URL}
      target="_blank"
      rel="noreferrer"
      title="在浏览器打开完整手册（GitHub）"
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        height: '28px',
        padding: '0 12px',
        border: '1px solid currentColor',
        borderRadius: '6px',
        color: 'inherit',
        font: 'inherit',
        fontSize: '12px',
        textDecoration: 'none',
        opacity: 0.85,
      }}
    >
      完整文档
    </a>
  )
}

/** Services this plugin needs from the browser context. */
export const inject = ['slots']

/** Any envelope the panel endpoints answer with. */
type Envelope =
  | PanelResult
  | PanelPatrolResult
  | PanelDraftResult
  | PanelScheduleResult
  | PanelReloadResult
  | PanelRuleWriteResult
  | PanelRuleHistoryResult
  | PanelRuleRollbackResult
  | PanelSettingsResult
  | PanelProbeResult
  | PanelProviderResult
  | PanelExportResult
  | PanelDemoResult

/**
 * POST one panel endpoint and unwrap its envelope.
 *
 * Same-origin with credentials: the panel route is fenced by the Host's loopback
 * + Origin checks, and the session cookie rides along.
 *
 * @param endpoint - channel-relative endpoint name.
 * @param body - small JSON body (never content; the route caps it).
 * @returns the envelope's `value` on success.
 */
async function call(endpoint: string, body: unknown = {}): Promise<unknown> {
  const response = await fetch(`${PANEL_CHANNEL}/${endpoint}`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!response.ok) throw new Error(`panel_http_${response.status}`)
  const result = (await response.json()) as Envelope
  if (!result.ok) {
    // Keep the server's coarse reason: the panel explains a timeout / empty reply
    // instead of showing one generic "unavailable" line for every failure. A rule
    // write may also carry the loader's problems, which the operator needs verbatim.
    const failure = new Error(result.error.code) as Error & { detail?: string; problems?: readonly string[] }
    failure.detail = result.error.message
    if (result.error.problems !== undefined) failure.problems = result.error.problems
    throw failure
  }
  return result.value
}

interface ClientSessionsLike {
  readonly open?: (id: string) => void
  readonly refresh?: () => Promise<unknown>
  readonly list?: { readonly getSnapshot?: () => { readonly byId?: Readonly<Record<string, unknown>> } }
  readonly binding?: (sessionId: string) => {
    readonly eventSource?: { getSnapshot(): { readonly entries: readonly ChatSessionEventEntry[] } }
  } | undefined
}

interface ClientUiWorkspaceLike {
  readonly openSession?: (target: string) => void
}

interface ClientLayoutLike {
  readonly selectPanel?: (panelId: string | null) => void
}

interface ClientWorkspacesLike {
  readonly refresh?: () => Promise<unknown>
}

interface ClientConversationEventsLike {
  readonly register?: (definition: unknown) => (() => void) | void
}

interface ClientUiConversationLike {
  readonly events?: ClientConversationEventsLike
}

function tabLabelsFor(view: ConversationTargetView): readonly string[] {
  if (view === 'trajectory') return ['轨迹', 'trajectory']
  if (view === 'safeharness') return ['安全视图', '安全', 'safeharness']
  return ['对话', 'chat']
}

/** Best-effort accessible click on a DSH conversation view tab (`role="tab"`). */
export function clickConversationTab(targetView: ConversationTargetView): boolean {
  if (typeof document === 'undefined') return false
  const expected = tabLabelsFor(targetView)
  const tabs = document.querySelectorAll('[role="tablist"] button[role="tab"], button[role="tab"]')
  for (const el of tabs) {
    const label = (el.textContent ?? '').trim().toLowerCase()
    if (!expected.includes(label)) continue
    if (el.getAttribute('aria-selected') === 'true') return true
    ;(el as HTMLButtonElement).click()
    return true
  }
  return false
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => { setTimeout(resolve, ms) })
}

function resolveClientService<T>(ctx: ClientContextLike, name: string): T | undefined {
  const direct = ctx.get?.(name)
  if (direct !== undefined) return direct as T
  const reflected = ctx.reflect?.get?.(name, false)
  return reflected === undefined ? undefined : reflected as T
}

function tryClickDialogClose(dialog: Element): boolean {
  const buttons = dialog.querySelectorAll('button')
  for (const btn of buttons) {
    const label = (btn.getAttribute('aria-label') ?? btn.textContent ?? '').trim()
    if (/^(close|关闭)$/iu.test(label)) {
      ;(btn as HTMLButtonElement).click()
      return true
    }
  }
  return false
}

/**
 * Refresh DSH browser workspace and session baselines silently (1.23.0 / 1.24.0).
 *
 * DSH's `SessionManager.refreshList()` coalesces concurrent pulls (single-flight) and
 * replays `host/session-removed` frames emitted when an ephemeral demo agent calls
 * `handle.dispose()`. Passing `fresh: true` triggers a second sequential pull after any
 * in-flight call resolves so newly persisted cold sessions and pinned Chinese titles
 * are reliably restored into the sidebar.
 */
async function refreshHostLists(ctx: ClientContextLike, fresh = false): Promise<void> {
  const workspaces = resolveClientService<ClientWorkspacesLike>(ctx, 'workspaces')
  const sessions = resolveClientService<ClientSessionsLike>(ctx, 'sessions')
  await Promise.allSettled([workspaces?.refresh?.(), sessions?.refresh?.()])
  if (fresh) {
    await Promise.allSettled([workspaces?.refresh?.(), sessions?.refresh?.()])
  }
}

/** Open a persisted session in DSH's browser shell after ensuring it is listed (1.23.0 / 1.24.0 / 1.24.2). */
export async function openHostConversation(
  ctx: ClientContextLike,
  sessionId: string,
  targetView: ConversationTargetView = 'chat',
  closeHost?: () => void,
): Promise<OpenConversationResult> {
  const uiWorkspace = resolveClientService<ClientUiWorkspaceLike>(ctx, 'uiWorkspace')
  const sessions = resolveClientService<ClientSessionsLike>(ctx, 'sessions')
  const layout = resolveClientService<ClientLayoutLike>(ctx, 'layout')

  const openViaUiWorkspace = typeof uiWorkspace?.openSession === 'function'
  const openViaSessions = typeof sessions?.open === 'function'
  if (!openViaUiWorkspace && !openViaSessions) {
    return { ok: false, dismissed: false, viewSwitched: false, reason: 'navigation_unavailable' }
  }

  const hasSnapshot = typeof sessions?.list?.getSnapshot === 'function'
  const byIdOf = (): Readonly<Record<string, unknown>> => sessions?.list?.getSnapshot?.()?.byId ?? {}
  const isKnown = (): boolean => Boolean(byIdOf()[sessionId])
  if (hasSnapshot && !isKnown()) {
    for (const delayMs of [0, 350, 900]) {
      if (delayMs > 0) await sleep(delayMs)
      await refreshHostLists(ctx, false)
      if (isKnown()) break
    }
    if (!isKnown()) {
      const listedCount = Object.keys(byIdOf()).length
      return { ok: false, dismissed: false, viewSwitched: false, reason: `session_not_found(listed=${listedCount})` }
    }
  }
  try {
    if (openViaUiWorkspace) uiWorkspace!.openSession!(sessionId)
    else sessions!.open!(sessionId)
  } catch {
    return { ok: false, dismissed: false, viewSwitched: false, reason: 'open_failed' }
  }

  let dismissed = false
  if (typeof closeHost === 'function') {
    try {
      closeHost()
      dismissed = true
    } catch {
      dismissed = false
    }
  }
  if (!dismissed && typeof layout?.selectPanel === 'function') {
    try {
      layout.selectPanel(null)
      dismissed = true
    } catch {
      dismissed = false
    }
  }
  if (!dismissed && openViaUiWorkspace) {
    // `uiWorkspace.openSession()` itself selects the Conversation panel in DSH Desktop.
    dismissed = true
  }
  if (!dismissed && typeof document !== 'undefined') {
    const dialogBefore = document.querySelector('[role="dialog"]')
    if (dialogBefore !== null) {
      const esc = () => new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true })
      document.dispatchEvent(esc())
      if (typeof window !== 'undefined') window.dispatchEvent(esc())
      await sleep(50)
      dismissed = !dialogBefore.isConnected
      if (!dismissed && tryClickDialogClose(dialogBefore)) {
        await sleep(50)
        dismissed = !dialogBefore.isConnected
      }
    }
  }

  let viewSwitched = targetView === 'chat'
  if (!viewSwitched) {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      if (clickConversationTab(targetView)) {
        viewSwitched = true
        break
      }
      await sleep(100)
    }
  }
  return { ok: true, dismissed, viewSwitched }
}

/**
 * Register the panel tab and the native conversation-level「安全」view tab.
 * @param ctx - the browser plugin context.
 */
export function apply(ctx: ClientContextLike): void {
  const loadSessionTrace = async (sessionId: string): Promise<DemoSessionTraceValue> =>
    (await call(PANEL_DEMO_ENDPOINT, { op: 'session-trace', sessionId })) as DemoSessionTraceValue

  const packs: import('../packs/types.js').PackCall = async body => await call('packs',body) as import('../packs/types.js').PackView
  const makeFace = (closeHost?: () => void): PanelFace => ({
    packs,
    load: async () => (await call(PANEL_STATUS_ENDPOINT)) as PanelPayload,
    patrol: async () => (await call(PANEL_PATROL_ENDPOINT)) as PanelPatrolReport,
    draft: async (input) => (await call(PANEL_DRAFT_ENDPOINT, input)) as PanelDraftValue,
    schedule: async (input) => (await call(PANEL_SCHEDULE_ENDPOINT, input)) as PanelSchedule,
    reloadRules: async () => (await call(PANEL_RELOAD_ENDPOINT)) as { rules: number; chains: number; hash: string },
    writeRule: async (input) => (await call(PANEL_RULE_WRITE_ENDPOINT, input)) as PanelRuleWriteValue,
    ruleHistory: async () => (await call(PANEL_RULE_WRITE_ENDPOINT, { op: 'history' })) as PanelRuleHistoryValue,
    rollbackRule: async (snapshot) => (await call(PANEL_RULE_WRITE_ENDPOINT, { op: 'rollback', snapshot })) as PanelRuleRollbackValue,
    // The settings endpoint is new in 1.7.0: on an older Host build the route
    // answers `unknown_endpoint`, which the settings tab renders as a readable
    // "server not ready" notice instead of breaking the panel.
    loadSettings: async () => (await call(PANEL_SETTINGS_ENDPOINT, { op: 'read' })) as PanelSettingsValue,
    saveSettings: async (patch) => (await call(PANEL_SETTINGS_ENDPOINT, { op: 'save', patch })) as PanelSettingsValue,
    addProvider: async (input: PanelProviderInput) => (await call(PANEL_SETTINGS_ENDPOINT, { op: 'add-provider', provider: input })) as PanelProviderAdded,
    deleteProvider: async (id) => (await call(PANEL_SETTINGS_ENDPOINT, { op: 'delete-provider', id })) as PanelProviderAdded,
    probeJudge: async (candidate?: PanelJudgeProbeInput) => (await call(
      PANEL_SETTINGS_ENDPOINT,
      candidate === undefined ? { op: 'probe' } : { op: 'probe', candidate },
    )) as PanelJudgeProbe,
    exportLedger: async (limit) => (await call(PANEL_EXPORT_ENDPOINT, limit === undefined ? {} : { limit })) as PanelExportValue,
    demoCatalog: async () => (await call(PANEL_DEMO_ENDPOINT, { op: 'catalog' })) as DemoCatalogValue,
    demoStart: async (input) => (await call(PANEL_DEMO_ENDPOINT, { op: 'start', ...input })) as DemoRunSnapshot,
    demoStatus: async () => (await call(PANEL_DEMO_ENDPOINT, { op: 'status' })) as DemoRunSnapshot | null,
    demoCancel: async () => (await call(PANEL_DEMO_ENDPOINT, { op: 'cancel' })) as DemoRunSnapshot | null,
    demoExport: async (format) => (await call(PANEL_DEMO_ENDPOINT, { op: 'export', format })) as DemoExportValue,
    demoTopology: async () => (await call(PANEL_DEMO_ENDPOINT, { op: 'topology' })) as DemoTopologySnapshot,
    demoSessionTrace: loadSessionTrace,
    demoArchiveWorkspace: async (workspaceTitle) => (await call(PANEL_DEMO_ENDPOINT, {
      op: 'archive-workspace',
      ...(workspaceTitle === undefined ? {} : { workspaceTitle }),
    })) as DemoArchiveWorkspaceValue,
    refreshConversations: async (options) => { await refreshHostLists(ctx, options?.fresh === true) },
    openConversation: (sessionId, targetView) => openHostConversation(ctx, sessionId, targetView, closeHost),
  })
  const face = makeFace()

  ctx.slots.inject(TAB_SLOT, () => ctx.slots.register({
    name: TAB_SLOT,
    id: ROW_ID,
    // After the configurable (0) and inventory (10) tabs: this one is
    // informational, not part of the configuration flow.
    order: 20,
    label: () => 'SafeHarness',
    inject: () => face,
  }, SafeHarnessPanel))

  // The bundle's own page: this is what "click the plugin" opens. Without it the
  // page body is only the package README, which reads as "the plugin has no UI".
  // `view: 'page'` is the full body; the host draws the title, icon, and crumb.
  ctx.slots.inject(BUNDLE_CONFIG_SLOT, () => ctx.slots.register<SlotViewProps>({
    name: BUNDLE_CONFIG_SLOT,
    key: PACKAGE_NAME,
    locale: 'safeHarness',
  }, ({ view, close }) => (view === 'page' ? <SafeHarnessPanel {...(close === undefined ? face : makeFace(close))} /> : null)))

  // Same workbench on the `safeharness` row's page, reached through the row's
  // Configure control. The patch declares the row under `ROW_ID`, which is what
  // the host keys this slot with.
  ctx.slots.inject(ROW_CONFIG_SLOT, () => ctx.slots.register<SlotViewProps>({
    name: ROW_CONFIG_SLOT,
    key: `${PACKAGE_NAME}#${ROW_ID}`,
    locale: 'safeHarness',
  }, ({ view, close }) => (view === 'page' ? <SafeHarnessPanel {...(close === undefined ? face : makeFace(close))} /> : null)))

  // Native 3rd conversation tab (`对话 | 轨迹 | 安全视图`, 1.23.0), using the exact same
  // session-scoped `conversation.view` slot as built-in `dsh-client-ui-trajectory`.
  ctx.slots.inject(CONVERSATION_VIEW_SLOT, () => ctx.slots.register<SessionSecurityViewProps>({
    name: CONVERSATION_VIEW_SLOT,
    id: ROW_ID,
    order: 20,
    label: () => '安全视图',
    inject: (sessionId): SessionSecurityViewProps => ({
      sessionId: typeof sessionId === 'string' ? sessionId : '',
      loadTrace: loadSessionTrace,
      packs,
      onSwitchToTrajectory: () => clickConversationTab('trajectory'),
    }),
  }, SessionSecurityView))

  // Native Chat-tab refusal card when `agent/pre-step` rejects a turn with no assistant reply (1.24.2).
  ctx.slots.inject(CONVERSATION_CHAT_NODE_SLOT, () => {
    const uiConv = resolveClientService<ClientUiConversationLike>(ctx, 'uiConversation')
    const events = uiConv?.events ?? resolveClientService<ClientConversationEventsLike>(ctx, 'conversationEvents')
    let disposeEvent: (() => void) | undefined
    if (typeof events?.register === 'function') {
      try {
        const ret = events.register(safeharnessBlockedDefinition)
        if (typeof ret === 'function') disposeEvent = ret
      } catch {
        // Non-fatal: older/minimal hosts may not accept custom event definitions.
      }
    }
    const disposeSlot = ctx.slots.register<BlockedTurnNoticeProps>({
      name: CONVERSATION_CHAT_NODE_SLOT,
      key: BLOCKED_TURN_NODE_KIND,
      inject: (sessionId): BlockedTurnNoticeProps => {
        const sessions = resolveClientService<ClientSessionsLike>(ctx, 'sessions')
        return {
          ...(sessionId?.startsWith('sh-demo-run-') && sessions?.binding && {
            readDemoPrompt: (node) => readBlockedDemoPrompt(
              sessionId, sessions.binding?.(sessionId)?.eventSource?.getSnapshot().entries ?? [], node,
            ),
          }),
          onOpenSecurityView: () => clickConversationTab('safeharness'),
          onOpenTrajectory: () => clickConversationTab('trajectory'),
        }
      },
    }, BlockedTurnNoticeView)
    return () => {
      try { disposeSlot() } catch { /* ignore */ }
      try { disposeEvent?.() } catch { /* ignore */ }
    }
  })

  // The head control: the host renders the package README (plain Markdown, no
  // raw HTML, no relative links) above the configuration, so the full manual is
  // one click away from the page head rather than buried in the document.
  ctx.slots.inject(DETAIL_ACTIONS_SLOT, () => ctx.slots.register<DetailActionProps>({
    name: DETAIL_ACTIONS_SLOT,
    id: 'safeharness-docs',
    order: 10,
  }, DocsAction))
}
