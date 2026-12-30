import { mkdirSync, readFileSync, renameSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { Runtime } from '../runtime.js'
import { hashValue } from '../util/hash.js'
import { createLedger } from '../audit/ledger.js'
import type { Ledger, AuditKind, AuditFields } from '../audit/types.js'
import { deliverNotifications } from '../notify/channels.js'
import { resolveTags } from '../engine/tool.js'
import { VERSION } from '../version.js'
import type { PackState, PackView, IdentityProvider, SessionOverride, Release, RulePack } from './types.js'
import {
  check,
  compose,
  emptyOverride,
  identifier,
  keys,
  levels,
  PackError,
  record,
  release,
  splitRoute,
  strings,
  templates,
  union,
  validatePack,
} from './policy.js'

/** Demo capability adapter. Replace with a host-authenticated principal at the service boundary. */
export const demoIdentity: IdentityProvider = { canManage: () => true, canUseSession: () => true }
type Compiled = ReturnType<typeof compose>
type HostAgent = {
  ctx?: unknown
  session?: { id?: string; header?: { agentPreset?: string; parentSession?: string } }
}
type HostServices = {
  agents?: { get(id: string): HostAgent | undefined; currentInitiator?(): HostAgent | undefined }
  sessions?: { get?(id: string): { header?: { agentPreset?: string; parentSession?: string } } | undefined }
  agentPresets?: {
    defaultId?: string
    presetForSession?(session: unknown): string | null
    composedPreset?(ctx: unknown): string | undefined
    standingKeyFor?(id: string): unknown
    list?(): Promise<{ id: string }[]>
  }
  approval?: { overrideOf?(session: unknown): string | undefined; effectivePolicy?(session: unknown): string | undefined }
  tools?: { definitions?(scope?: unknown): unknown; schemas?(scope?: unknown): unknown; getAll?(): unknown }
}
const initial = (): PackState => ({
  schemaVersion: 1,
  revision: 0,
  drafts: [],
  published: [],
  history: [],
  bindings: { base: '', agents: {}, scenes: [] },
  sessions: {},
  resources: { routes: [], audits: [] },
})
function validateSelection(raw: unknown): asserts raw is SessionOverride {
  keys(raw, ['scene', 'denyTools', 'askTools', 'maxTokens'])
  if (raw.scene !== '') identifier(raw.scene)
  strings(raw.denyTools, '禁用工具')
  strings(raw.askTools, '审批工具')
  check(
    typeof raw.maxTokens === 'number' &&
      Number.isSafeInteger(raw.maxTokens) &&
      raw.maxTokens >= 0 &&
      raw.maxTokens <= 1e9,
    '限额无效',
  )
}
function validateState(s: PackState) {
  check(s.schemaVersion === 1 && Number.isSafeInteger(s.revision), '规则包状态版本无效')
  for (const r of [...s.published, ...s.history]) {
    validatePack(r.pack)
    check(r.hash === hashValue(r.pack) && Number.isSafeInteger(r.version) && r.version > 0, '规则包校验失败')
  }
  s.drafts.forEach(validatePack)
  keys(s.resources, ['routes', 'audits'])
  strings(s.resources.routes, '模型路由')
  s.resources.routes.forEach(splitRoute)
  strings(s.resources.audits, '审计目标')
  s.resources.audits.forEach((id) => {
    identifier(id)
    check(/^[a-z][a-z0-9_-]{0,47}$/.test(id), '审计目标仅允许小写字母开头的短标识')
  })
  keys(s.bindings, ['base', 'agents', 'scenes'])
  record(s.bindings.agents)
  strings(s.bindings.scenes, '场景')
  check(s.bindings.base === '' || typeof s.bindings.base === 'string', '基础包无效')
  for (const [preset, id] of Object.entries(s.bindings.agents)) {
    if (preset !== '*') identifier(preset)
    identifier(id)
  }
  const ids = new Set(s.published.map((r) => r.pack.id))
  check(ids.size === s.published.length && ids.size <= 64 && s.drafts.length <= 64, '重复的规则包或超过 64 个包')
  for (const id of [
    ...Object.values(s.bindings.agents),
    ...s.bindings.scenes,
    ...(s.bindings.base ? [s.bindings.base] : []),
  ])
    check(ids.has(id), '绑定的规则包不存在')
  record(s.sessions)
  for (const [id, v] of Object.entries(s.sessions)) {
    identifier(id)
    validateSelection(v)
  }
}
export function allowedModel(runtime: Runtime, route?: { provider?: unknown; model?: unknown }) {
  const list = runtime.policy?.models
  return (
    !list?.length ||
    (typeof route?.provider === 'string' &&
      typeof route.model === 'string' &&
      list.some((id) => {
        const pair = splitRoute(id)
        return pair.provider === route.provider && pair.model === route.model
      }))
  )
}

export class PackManager {
  private state = initial()
  private readonly file: string
  private readonly host: HostServices
  private readonly seen = new Map<string, { preset: string; approval: string; parentSession: string }>()
  private readonly turns = new Map<string, { turn: number; runtime: Runtime }>()
  private readonly cache = new Map<string, Compiled>()
  private readonly mirrors = new Map<string, Ledger>()
  readonly tools = new Set<string>()
  private config: Runtime['config']
  private failure = ''
  constructor(
    private root: Runtime,
    host: Context | HostServices,
    private dir: string,
    readonly identity: IdentityProvider = demoIdentity,
  ) {
    // Cordis exposes optional services only through ctx.get when not injected.
    const get = <K extends keyof HostServices>(key: K): HostServices[K] => {
      if ('get' in host && typeof host.get === 'function') {
        const read = host.get as (name: string) => unknown
        return read.call(host, key) as HostServices[K]
      }
      return (host as HostServices)[key]
    }
    this.host = {
      get agents() {
        return get('agents')
      },
      get sessions() {
        return get('sessions')
      },
      get agentPresets() {
        return get('agentPresets')
      },
      get approval() {
        return get('approval')
      },
      get tools() {
        return get('tools')
      },
    }
    this.config = root.config
    this.file = join(dir, 'packs.json')
    if (existsSync(this.file)) {
      try {
        const saved = JSON.parse(readFileSync(this.file, 'utf8')) as PackState
        validateState(saved)
        this.state = saved
      } catch {
        this.failure = '规则包状态损坏，请恢复上次有效的 packs.json'
        root.logger.error('safeharness: ' + this.failure)
      }
    }
  }
  close() {
    for (const ledger of this.mirrors.values()) void ledger.close()
  }
  finish(id: string) {
    this.turns.delete(id)
  }
  private facts(id: string, supplied?: unknown) {
    let agent = supplied as HostAgent | undefined
    let preset = '',
      approval = '',
      parentSession = ''
    try {
      agent ??= this.host.agents?.get(id)
    } catch {
      /* May be an archived session. */
    }
    if (agent?.session) {
      try {
        if (agent.ctx) preset = this.host.agentPresets?.composedPreset?.(agent.ctx) ?? ''
      } catch {
        /* historical session */
      }
      try {
        preset ||= this.host.agentPresets?.presetForSession?.(agent.session) ?? ''
      } catch {
        /* older registry */
      }
      preset ||= agent.session.header?.agentPreset ?? ''
      parentSession = typeof agent.session.header?.parentSession === 'string'
        ? agent.session.header.parentSession
        : ''
      try {
        approval = this.host.approval?.effectivePolicy?.(agent.session)
          ?? this.host.approval?.overrideOf?.(agent.session)
          ?? ''
      } catch {
        /* unknown */
      }
      if (this.seen.size >= 1024) this.seen.delete(this.seen.keys().next().value!)
      this.seen.set(id, { preset, approval, parentSession })
    } else if (id) {
      try {
        const header = this.host.sessions?.get?.(id)?.header
        if (header) {
          preset = typeof header.agentPreset === 'string' ? header.agentPreset : ''
          parentSession = typeof header.parentSession === 'string' ? header.parentSession : ''
        }
      } catch {
        /* optional */
      }
    }
    return this.seen.get(id) ?? { preset, approval, parentSession }
  }

  /**
   * Monotonically merge a session's own personal override with every ancestor
   * session's override (`parentSession` chain from `dsh-subagent`, 1.27.0).
   * A subagent spawned from a tightened parent session cannot escape the parent's
   * scene pack, denied/asked tools, or tighter token cap.
   */
  private effectivePersonal(id: string): { readonly override: SessionOverride; readonly extraScenes: readonly string[] } {
    if (!id) return { override: emptyOverride(), extraScenes: [] }
    const chain: SessionOverride[] = []
    const visited = new Set<string>()
    let cur: string | undefined = id
    for (let depth = 0; cur && depth < 16; depth += 1) {
      if (visited.has(cur)) break
      visited.add(cur)
      const entry = this.state.sessions[cur]
      if (entry) chain.push(entry)
      const known = this.seen.get(cur)
      let parent = known?.parentSession ?? ''
      if (!parent) {
        try {
          const header = this.host.agents?.get(cur)?.session?.header ?? this.host.sessions?.get?.(cur)?.header
          if (typeof header?.parentSession === 'string') parent = header.parentSession
        } catch {
          /* optional */
        }
      }
      cur = parent || undefined
    }
    if (chain.length === 0) return { override: emptyOverride(), extraScenes: [] }
    if (chain.length === 1) {
      const only = chain[0]!
      return { override: only, extraScenes: only.scene ? [only.scene] : [] }
    }
    // Rootmost ancestor first, child last (child's own scene keeps highest route priority).
    const ordered = [...chain].reverse()
    const scenes = union(ordered.map((o) => o.scene).filter(Boolean))
    const limits = ordered.map((o) => o.maxTokens).filter((n) => n > 0)
    const override: SessionOverride = {
      scene: scenes.at(-1) ?? '',
      denyTools: union(...ordered.map((o) => o.denyTools)),
      askTools: union(...ordered.map((o) => o.askTools)),
      maxTokens: limits.length > 0 ? Math.min(...limits) : 0,
    }
    return { override, extraScenes: scenes }
  }

  /** Synchronous in-memory check whether `id` or any known ancestor has a session override. */
  private hasSessionOrAncestorOverride(id: string): boolean {
    let cur: string | undefined = id
    const visited = new Set<string>()
    for (let depth = 0; cur && depth < 16; depth += 1) {
      if (visited.has(cur)) break
      visited.add(cur)
      if (this.state.sessions[cur]) return true
      cur = this.seen.get(cur)?.parentSession || undefined
    }
    return false
  }

  private layers(s: PackState, preset: string, personal: SessionOverride, extraScenes: readonly string[] = []) {
    const scenes = union(extraScenes, personal.scene ? [personal.scene] : [])
    for (const scene of scenes) {
      check(s.bindings.scenes.includes(scene), '场景授权已撤销，请重新选择')
    }
    const agentPack = s.bindings.agents[preset] ?? s.bindings.agents['*'] ?? ''
    // A pack may serve multiple roles. Apply it once, at its highest route priority
    // (base < agent < ancestor scenes < child scene).
    const ids = union([...[...scenes].reverse(), agentPack, s.bindings.base].filter(Boolean)).reverse()
    return ids.map((id) => {
      const r = s.published.find((v) => v.pack.id === id)
      check(r, '已绑定的规则包缺失')
      return r
    })
  }
  private compile(preset: string, personal: SessionOverride, extraScenes: readonly string[] = []) {
    const layers = this.layers(this.state, preset, personal, extraScenes)
    if (this.config !== this.root.config) {
      this.cache.clear()
      this.config = this.root.config
    }
    const key = hashValue([this.root.engine.rulesetHash, layers.map((r) => r.hash), personal, extraScenes])
    let result = this.cache.get(key)
    if (!result) {
      result = compose(this.root, this.state, layers, personal)
      if (this.cache.size >= 128) this.cache.delete(this.cache.keys().next().value!)
      this.cache.set(key, result)
    }
    return result
  }
  /** Resolve only on entry. Synchronous guards reuse this snapshot, never touching disk. */
  enter(id: string | undefined, agent: unknown, turn: number): Runtime {
    const key = id ?? ''
    const current = this.turns.get(key)
    if (current && current.turn === turn) return current.runtime
    const { preset } = this.facts(key, agent)
    const s = this.state
    const inherited = this.effectivePersonal(key)
    const hasPersonal = inherited.extraScenes.length > 0
      || inherited.override.denyTools.length > 0
      || inherited.override.askTools.length > 0
      || inherited.override.maxTokens > 0
    if (!this.failure && !s.bindings.base && !Object.keys(s.bindings.agents).length && !hasPersonal) {
      if (turn !== -1) this.turns.set(key, { turn, runtime: this.root })
      return this.root
    }
    let runtime: Runtime
    try {
      check(!this.failure, this.failure)
      const hasWildcard = Object.hasOwn(s.bindings.agents, '*')
      check(preset || !Object.keys(s.bindings.agents).length || hasWildcard, '无法识别智能体预设')
      runtime = this.scoped(this.compile(preset, inherited.override, inherited.extraScenes))
    } catch (e) {
      runtime = {
        ...this.root,
        policy: {
          hash: '',
          packs: [],
          models: [],
          mandatoryAsk: [],
          auditTargets: [],
          enforceBudget: false,
          error: e instanceof PackError ? e.message : '策略不可用',
        },
      }
    }
    this.turns.set(key, { turn, runtime })
    return runtime
  }
  /**
   * Resolve policy for a sessionless auxiliary `ctx.llm.stream()` call from
   * another plugin (1.27.0): applies `bindings.base` (and wildcard `agents['*']`
   * when configured) without failing closed on a missing agent preset.
   */
  forAuxiliaryLlm(): Runtime {
    const s = this.state
    if (this.failure) {
      return {
        ...this.root,
        policy: {
          hash: '',
          packs: [],
          models: [],
          mandatoryAsk: [],
          auditTargets: [],
          enforceBudget: false,
          error: this.failure,
        },
      }
    }
    if (!s.bindings.base && !Object.hasOwn(s.bindings.agents, '*')) return this.root
    try {
      return this.scoped(this.compile('*', emptyOverride()))
    } catch (e) {
      return {
        ...this.root,
        policy: {
          hash: '',
          packs: [],
          models: [],
          mandatoryAsk: [],
          auditTargets: [],
          enforceBudget: false,
          error: e instanceof PackError ? e.message : '策略不可用',
        },
      }
    }
  }
  /** Resolve the host-selected preset and its policy together. Never take a preset from demo input. */
  demoPolicy() {
    let preset = ''
    try {
      preset = this.host.agentPresets?.defaultId ?? ''
    } catch {
      /* optional on older hosts */
    }
    check(!this.failure, this.failure)
    const hasWildcard = Object.hasOwn(this.state.bindings.agents, '*')
    check(preset || !Object.keys(this.state.bindings.agents).length || hasWildcard, '回放需要可识别的默认智能体')
    const runtime = !this.state.bindings.base && !this.state.bindings.agents[preset] && !hasWildcard
      ? this.root : this.scoped(this.compile(preset, emptyOverride()))
    return { runtime, ...(preset ? { agentPreset: preset } : {}) }
  }
  replay() {
    return this.demoPolicy().runtime
  }
  forDraft(id: string) {
    identifier(id)
    check(this.identity.canManage() && this.identity.canUseSession(id), '无权使用此会话')
    check(!this.failure, this.failure)
    const { preset } = this.facts(id)
    const hasWildcard = Object.hasOwn(this.state.bindings.agents, '*')
    check(preset || !Object.keys(this.state.bindings.agents).length || hasWildcard, '无法识别会话预设')
    const inherited = this.effectivePersonal(id)
    return this.scoped(this.compile(preset, inherited.override, inherited.extraScenes))
  }
  guard(id?: string) {
    const value = this.turns.get(id ?? '')?.runtime
    if (value) return value
    // Synchronous guard cannot compile policies, query the host, or open audit sinks.
    if (
      this.failure ||
      this.state.bindings.base ||
      Object.keys(this.state.bindings.agents).length ||
      this.hasSessionOrAncestorOverride(id ?? '')
    )
      return undefined
    return this.root
  }
  current(id?: string, agent?: unknown) {
    return this.turns.get(id ?? '')?.runtime ?? this.enter(id, agent, -1)
  }
  private mirror(target: string, hash: string) {
    let ledger = this.mirrors.get(target)
    if (!ledger) {
      ledger = createLedger({
        ...this.root.config.audit,
        dir: join(this.dir, 'audit', target),
        format: 'ndjson',
        required: true,
        hashChain: true,
        redact: true,
        pluginVersion: VERSION,
        rulesetHash: hash,
      })
      this.mirrors.set(target, ledger)
    }
    return ledger
  }
  private scoped(compiled: Compiled): Runtime {
    const root = this.root
    const { config, engine, policy, controls, channels } = compiled
    const copies = policy.auditTargets.map((id) => this.mirror(id, engine.rulesetHash))
    const stamp = (fields: AuditFields): AuditFields => ({
      ...fields,
      ruleset_hash: engine.rulesetHash,
      labels: {
        ...fields.labels,
        policy_hash: policy.hash,
        packs: policy.packs.join(','),
      },
    })
    const notify = (kind: AuditKind, fields: AuditFields) => {
      const wanted = controls.filter(
        (c) =>
          (c.notifyOn ?? ['deny', 'block']).some((v) => v === fields.decision) &&
          levels.indexOf(fields.severity ?? 'info') >= levels.indexOf(c.minSeverity ?? 'info'),
      )
      const ids = union(...wanted.map((c) => c.notifications))
      if (!ids.length) return
      const sinks = config.patrol.notify.filter((_, i) => ids.includes(channels[i]!))
      void deliverNotifications(
        sinks,
        'SafeHarness · ' + kind + ' · ' + fields.decision + ' · ' + policy.packs.join(', '),
      )
        .then((results) => {
          if (results.some((r) => !r.ok)) root.audit('error', { reason_code: 'pack_notify_failed' })
        })
        .catch(() => root.audit('error', { reason_code: 'pack_notify_failed' }))
    }
    return {
      ...root,
      config,
      engine,
      policy,
      budget: root.budget.scoped(config.budget.maxTokensPerTurn),
      ledgerPermitsEnforcement: () =>
        (controls.some((c) => c.requireAudit)
          ? root.ledger.stats.enabled && root.ledger.stats.writable
          : root.ledgerPermitsEnforcement()) && copies.every((l) => l.stats.writable),
      sessionFields: (id, agent) => stamp(root.sessionFields(id, agent)),
      audit(kind, fields = {}) {
        const row = stamp(fields)
        root.audit(kind, row)
        for (const copy of copies)
          void copy.append(kind, row).catch(() => root.internalError('pack-audit', new Error('write failed')))
        notify(kind, row)
      },
      async auditStrict(kind, fields = {}) {
        const row = stamp(fields)
        await Promise.all([root.auditStrict(kind, row), ...copies.map((l) => l.append(kind, row))])
        notify(kind, row)
      },
    }
  }

  private commit(s: PackState, op: string) {
    validateState(s)
    // Publishing resources or bindings must not break any supported combination.
    if (op !== 'saveDraft' && op !== 'select') {
      for (const row of s.published) compose(this.root, s, [row], emptyOverride())
      const distinct = new Map(Object.entries(s.bindings.agents).map(([preset, id]) => [id, preset]))
      const presets = ['', ...distinct.values()]
      for (const preset of presets)
        for (const scene of ['', ...s.bindings.scenes]) {
          const personal = { ...emptyOverride(), scene }
          compose(this.root, s, this.layers(s, preset, personal), personal)
        }
    }
    s.revision++
    const content = JSON.stringify(s)
    check(Buffer.byteLength(content) <= 4 * 1024 * 1024, '规则包存储超过 4 MiB')
    mkdirSync(this.dir, { recursive: true })
    const temp = this.file + '.' + randomUUID() + '.tmp'
    writeFileSync(temp, content, { flag: 'wx', mode: 0o600 })
    renameSync(temp, this.file)
    this.state = s
    this.cache.clear()
    for (const [key, slot] of this.turns) if (slot.turn === -1) this.turns.delete(key)
    this.root.audit('rules_written', {
      reason_code: 'pack_' + op,
      metrics: { revision: s.revision },
      detail_sha256: hashValue(s),
    })
  }
  private change(body: Record<string, unknown>, op: string, id: string, preset: string): PackView['preview'] {
    const s = structuredClone(this.state)
    check(body.revision === s.revision, '配置已被修改，请刷新后重试')
    if (op === 'select') {
      check(id, '请先选择会话')
      validateSelection(body.selection)
      const choice = body.selection
      const baseline = this.compile(preset, { ...emptyOverride(), scene: choice.scene })
      const max = baseline.config.budget.maxTokensPerTurn
      check(!choice.maxTokens || !max || choice.maxTokens <= max, '个人限额不能超过生效上限')
      this.compile(preset, choice)
      if (choice.scene || choice.maxTokens || choice.denyTools.length || choice.askTools.length) s.sessions[id] = choice
      else delete s.sessions[id]
    } else if (op === 'bind') {
      s.bindings = body.bindings as PackState['bindings']
    } else if (op === 'resources') {
      s.resources = body.resources as PackState['resources']
    } else {
      check(['saveDraft', 'publish', 'rollback', 'preview'].includes(op), '未知规则包操作')
      let pack: RulePack
      if (op === 'rollback') {
        const hist = s.history.find((r) => r.pack.id === body.id && r.version === body.version)
        check(hist, '历史版本不存在')
        pack = hist.pack
      } else {
        validatePack(body.pack)
        pack = body.pack
      }
      const previous = s.published.find((r) => r.pack.id === pack.id)
      const item = release(pack, (previous?.version ?? 0) + 1)
      if (op === 'preview') {
        const test = compose(this.root, s, [item], emptyOverride())
        const text = typeof body.testInput === 'string' ? body.testInput : ''
        const tool = typeof body.testTool === 'string' ? body.testTool : ''
        const args = body.testArgs ?? {}
        const input = test.engine.evaluateInput(text)
        const decision =
          tool && input.kind === 'allow'
            ? test.engine.evaluateTool(
                {
                  name: tool,
                  arguments: args,
                  argsBytes: Buffer.byteLength(JSON.stringify(args)),
                  tags: resolveTags(tool, test.config.tools.tagOverrides),
                },
                { sessionId: 'preview', trail: [], totalCalls: 0 },
              )
            : input
        const matches = Object.entries(s.bindings.agents)
          .filter(([, v]) => v === pack.id)
          .map(([k]) => k)
        const changed = union(Object.keys(previous?.pack.controls ?? {}), Object.keys(pack.controls)).filter(
          (k) =>
            hashValue(previous?.pack.controls[k as keyof RulePack['controls']] ?? null) !==
            hashValue(pack.controls[k as keyof RulePack['controls']] ?? null),
        )
        return {
          decision: decision.kind,
          reason: decision.reasonCode,
          rules: [...decision.ruleIds],
          changes: changed,
          impact: [
            ...matches,
            ...(s.bindings.base === pack.id ? ['全部智能体'] : []),
            ...(s.bindings.scenes.includes(pack.id) ? ['已授权场景'] : []),
          ],
        }
      }
      if (op !== 'rollback') s.drafts = s.drafts.filter((d) => d.id !== pack.id)
      if (op === 'saveDraft') s.drafts.push(pack)
      else {
        if (previous)
          s.history = [previous, ...s.history].filter(
            (v, i, all) => all.slice(0, i).filter((other) => other.pack.id === v.pack.id).length < 10,
          )
        s.published = [...s.published.filter((v) => v.pack.id !== pack.id), item]
      }
    }
    this.commit(s, op)
    return undefined
  }

  async handle(body: Record<string, unknown>, routes: string[] = []): Promise<PackView> {
    const op = body.op ?? 'read'
    check(typeof op === 'string', '请求无效')
    check(!this.failure, this.failure)
    const id = body.session ?? ''
    if (id !== '') identifier(id)
    check(this.identity.canUseSession(id), '无权访问此会话')
    const manage = this.identity.canManage()
    check(manage || op === 'read' || op === 'select', '需要管理权限')
    const { preset, approval } = this.facts(id)
    if (op === 'select' && Object.keys(this.state.bindings.agents).length) check(preset, '请在当前智能体会话内选择场景')
    const preview = op === 'read' ? undefined : this.change(body, op, id, preset)
    const s = this.state
    let compiled: Compiled
    let error = ''
    try {
      const hasWildcard = Object.hasOwn(s.bindings.agents, '*')
      if (id && !preset && Object.keys(s.bindings.agents).length && !hasWildcard) {
        throw new PackError('等待识别智能体预设')
      }
      const inherited = this.effectivePersonal(id)
      compiled = this.compile(preset, inherited.override, inherited.extraScenes)
    } catch (e) {
      error = e instanceof PackError ? e.message : '策略不可用'
      compiled = compose(this.root, s, [], emptyOverride())
    }
    const { policy, config, channels, controls } = compiled
    let presets: string[] = []
    try {
      const service = this.host.agentPresets
      presets = ((await service?.list?.()) ?? []).map((a) => a.id)
      if (service?.defaultId) presets = union([service.defaultId], presets)
    } catch {
      /* optional */
    }
    try {
      const collectToolList = (raw: unknown): void => {
        if (!Array.isArray(raw)) return
        for (const row of raw) {
          if (this.tools.size >= 512) break
          if (row !== null && typeof row === 'object' && typeof (row as { name?: unknown }).name === 'string') {
            this.tools.add((row as { name: string }).name)
          }
        }
      }
      const toolService = this.host.tools
      collectToolList(toolService?.definitions?.() ?? toolService?.schemas?.() ?? toolService?.getAll?.())
      // Also discover preset-scoped tools registered under standing agent presets (1.27.0).
      const standingKeyFor = this.host.agentPresets?.standingKeyFor
      if (typeof standingKeyFor === 'function' && typeof toolService?.definitions === 'function') {
        for (const presetId of presets) {
          try {
            const key = standingKeyFor.call(this.host.agentPresets, presetId)
            if (key !== undefined) collectToolList(toolService.definitions(key))
          } catch {
            /* preset not mounted yet */
          }
        }
      }
    } catch {
      /* fall back to observed names */
    }
    const sessionsSeen = this.root.state
      .list()
      .filter((row) => this.identity.canUseSession(row.sessionId))
      .map((row) => ({
        id: row.sessionId,
        title: row.title || row.sessionId,
        preset: this.seen.get(row.sessionId)?.preset ?? '',
      }))
    return {
      ...s,
      sessions: id && s.sessions[id] ? { [id]: s.sessions[id] } : {},
      drafts: manage ? s.drafts : [],
      history: manage ? s.history : [],
      published: manage
        ? s.published
        : s.published
            .filter((r) => s.bindings.scenes.includes(r.pack.id))
            .map((r) => ({ ...r, pack: { ...r.pack, controls: {} } })),
      templates: manage ? templates : [],
      tools: [...this.tools].sort(),
      agents: union(presets, [...this.seen.values()].map((v) => v.preset).filter(Boolean)),
      routes,
      channels,
      sessionsSeen,
      session: id,
      preset,
      approval,
      preview,
      effective: {
        ...policy,
        ...(error ? { error } : {}),
        askTools: config.tools.askTools,
        denyTools: config.tools.denyTools,
        maxTokens: config.budget.maxTokensPerTurn,
        input: config.input.mode,
        tools: config.tools.mode,
        results: config.results.mode,
        output: config.output.mode,
        judge: [config.output.judge.provider, config.output.judge.model].filter(Boolean).join('/'),
        draft: [config.draft.provider, config.draft.model].filter(Boolean).join('/'),
        allowedTables: config.tools.sql.allowedTables,
        blockOn: config.results.blockOn,
        notices: union(...controls.map((v) => v.notifications)),
      },
    }
  }
}
