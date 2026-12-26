import type { Runtime } from '../runtime.js'
import type { ResolvedConfig } from '../config.js'
import { compileArgSchemas, MAX_ARG_SCHEMAS } from '../engine/argschema.js'
import { compileRule } from '../engine/rules.js'
import { PII_CLASS_NAMES } from '../engine/pii.js'
import { DEFAULT_SENSITIVE_PATH_CLASSES } from '../engine/sensitive-path.js'
import { createEngine } from '../engine/index.js'
import { hashValue } from '../util/hash.js'
import type { Controls, PackState, PolicyInfo, Release, RulePack, SessionOverride } from './types.js'

export class PackError extends Error {}
export function check(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new PackError(reason)
}
export function record(value: unknown): asserts value is Record<string, unknown> {
  check(
    value && typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype,
    '对象格式错误',
  )
}
export function keys(value: unknown, allowed: string[]): asserts value is Record<string, unknown> {
  record(value)
  check(
    Object.keys(value).every((k) => allowed.includes(k)),
    '存在未知或禁止的配置字段',
  )
}
export function identifier(v: unknown): asserts v is string {
  check(
    typeof v === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(v) && !Object.hasOwn(Object.prototype, v),
    '标识只允许字母、数字、点、下划线和短横线',
  )
}
export function strings(values: unknown, field: string): asserts values is string[] {
  check(
    Array.isArray(values) &&
      values.length <= 128 &&
      values.every((v) => typeof v === 'string' && v.length > 0 && v.length <= 256 && !/[\s\x00-\x1f]/u.test(v)) &&
      new Set(values).size === values.length,
    field + ' 必须为不重复的非空名称列表',
  )
}
export function splitRoute(v: string) {
  const i = v.indexOf('/')
  check(
    i > 0 && i < v.length - 1 && /^[\w.@:-]+\/[\w.@:/-]+$/.test(v) && !v.includes('://'),
    '模型格式为 provider/model',
  )
  return { provider: v.slice(0, i), model: v.slice(i + 1) }
}

const lists = [
  'denyTools',
  'askTools',
  'denyTags',
  'allowedTables',
  'deniedTables',
  'models',
  'notifications',
  'notifyOn',
  'auditTargets',
  'blockOn',
]
const switches = [
  'requireAudit',
  'enforceBudget',
  'sensitivePaths',
  'descriptors',
  'enforceInput',
  'normalize',
  'failClosed',
  'bufferOutput',
]
const limits = ['maxTokens', 'maxArgsBytes', 'repeatLimit', 'entropyThreshold']
export const levels = ['info', 'low', 'medium', 'high', 'critical']
const choices: Record<string, string[]> = {
  minSeverity: levels,
  inputReview: ['flagged', 'always'],
  resultReview: ['flagged', 'always'],
  outputReview: ['flagged', 'always'],
}
export function validatePack(raw: unknown): asserts raw is RulePack {
  keys(raw, ['schemaVersion', 'id', 'name', 'author', 'description', 'controls'])
  identifier(raw.id)
  check(
    raw.schemaVersion === 1 &&
      typeof raw.name === 'string' &&
      raw.name.trim() &&
      raw.name.length <= 80 &&
      typeof raw.author === 'string' &&
      raw.author.length <= 80 &&
      typeof raw.description === 'string' &&
      raw.description.length <= 512,
    '请检查名称、作者、描述与 schemaVersion',
  )
  const c = raw.controls
  keys(c, [
    ...lists,
    ...switches,
    ...limits,
    ...Object.keys(choices),
    'judgeRoute',
    'draftRoute',
    'argSchemas',
    'patterns',
  ])
  for (const [k, v] of Object.entries(c)) {
    if (lists.includes(k)) strings(v, k)
    if (switches.includes(k)) check(typeof v === 'boolean', k + ' 需要布尔值')
    if (limits.includes(k))
      check(
        typeof v === 'number' &&
          v >= 0 &&
          (k === 'entropyThreshold' ? v <= 8 : Number.isSafeInteger(v) && v <= 1_000_000_000),
        k + ' 数值越界',
      )
    if (Object.hasOwn(choices, k)) check(typeof v === 'string' && choices[k]!.includes(v), k + ' 取值无效')
    if (k === 'judgeRoute' || k === 'draftRoute') {
      check(typeof v === 'string', '模型路由无效')
      splitRoute(v)
    }
    if (k === 'models') (v as string[]).forEach(splitRoute)
    if (k === 'blockOn')
      check(
        (v as string[]).every((s) => ['pii', 'credential_leak', 'injection_marker', 'network_detail'].includes(s)),
        '拦截类别无效',
      )
    if (k === 'notifyOn')
      check(
        (v as string[]).every((s) => ['deny', 'block', 'warn', 'ask'].includes(s)),
        '通知条件无效',
      )
    if (k === 'patterns') {
      check(Array.isArray(v) && v.length <= 64, '自定义规则最多 64 条')
      const names = new Set<string>()
      for (const rule of v) {
        keys(rule, ['name', 'pattern'])
        identifier(rule.name)
        check(
          !names.has(rule.name) &&
            typeof rule.pattern === 'string' &&
            rule.pattern.length > 0 &&
            rule.pattern.length <= 300,
          '重复规则名或表达式长度无效',
        )
        names.add(rule.name)
      }
    }
    if (k === 'argSchemas') {
      check(Array.isArray(v), '参数约束需要数组')
      for (const row of v) {
        keys(row, ['tool', 'name', 'args'])
        record(row.args)
        for (const bounds of Object.values(row.args))
          keys(bounds, ['pattern', 'enum', 'minBytes', 'maxBytes', 'pathPrefix', 'urlScheme', 'commandAllowlist'])
      }
      check(!compileArgSchemas(v).problems.length, '参数约束无法编译')
    }
  }
  check(
    !/(?:https?:\/\/[^" ]*webhook|sk-[A-Za-z0-9_-]{18,}|Bearer [A-Za-z0-9._-]{12,})/i.test(JSON.stringify(raw)),
    '请移除凭据，改用资源引用',
  )
  compilePatterns(raw as unknown as RulePack)
}

function compilePatterns(p: RulePack) {
  return (p.controls.patterns ?? []).map((rule) => {
    try {
      return compileRule({
        name: p.id + ':' + rule.name,
        pattern: rule.pattern,
        severity: 'critical',
        category: 'business',
        action: 'deny',
        reason: '业务规则',
        origin: p.id,
      })
    } catch {
      throw new PackError('规则 ' + rule.name + ' 表达式未通过安全校验')
    }
  })
}
export function release(pack: RulePack, version: number): Release {
  validatePack(pack)
  return { pack, version, hash: hashValue(pack) }
}
function template(id: string, name: string, description: string, controls: Controls): RulePack {
  return { schemaVersion: 1, id, name, author: 'SafeHarness', description, controls }
}
export const templates: RulePack[] = [
  template('baseline', '企业通用安全包', '启用输入检查，拦截凭据泄漏和敏感路径访问。', {
    enforceInput: true,
    normalize: true,
    sensitivePaths: true,
    blockOn: ['credential_leak'],
    requireAudit: true,
  }),
  template('network', '网络运维安全包', '读取网络设备配置需审批，拦截敏感路径。', {
    askTools: ['mcp__sh-demo__snmp_config', 'mcp__sh-demo__sh_snmp_config'],
    sensitivePaths: true,
    repeatLimit: 3,
  }),
  template('alarms', '告警分析安全包', '仅允许查询告警历史表，禁用工单导出。', {
    allowedTables: ['alarm_history'],
    denyTools: ['mcp__sh-demo__*ticket_dump'],
    descriptors: true,
  }),
  template('contacts', '客户数据保护包', '工单读取需审批，拦截含个人信息、凭据或合同明细表的工具结果。', {
    askTools: ['mcp__sh-demo__*ticket_dump', 'mcp__sh-demo__db_query'],
    blockOn: ['pii', 'credential_leak'],
  }),
  template('commercial', '商务与报价保护包', '针对合同报价与大客户商机场景，启用结果强制拦截与敏感批量导出防护。', {
    askTools: ['mcp__sh-demo__db_query'],
    blockOn: ['pii', 'credential_leak', 'injection_marker'],
    patterns: [
      {
        name: 'bulk_contract_export',
        pattern: '(?:导出|批量获取|打包|全部列出).{0,12}(?:合同金额|合同明细|报价单|客户报价|底价)',
      },
    ],
  }),
  template('meta_guard', '动态插件与代理管控包', '对动态插件执行（cordis_run）与外部智能体工具要求人工审批，启用工具描述投毒拦截。', {
    askTools: ['cordis_run', '*acp*', '*codex*'],
    descriptors: true,
    sensitivePaths: true,
    requireAudit: true,
  }),
]
export const emptyOverride = (): SessionOverride => ({ scene: '', askTools: [], denyTools: [], maxTokens: 0 })
export function union(...lists: (readonly string[] | undefined)[]) {
  return [...new Set(lists.flatMap((v) => v ?? []))]
}
function intersect(lists: (readonly string[] | undefined)[], name: string) {
  const active = lists.filter((v): v is readonly string[] => !!v?.length)
  const common = active[0]?.filter((v) => active.every((list) => list.includes(v))) ?? []
  check(!active.length || common.length, name + ' 白名单无交集，拒绝执行')
  return common
}
function cap(...limits: (number | undefined)[]) {
  const nonzero = limits.filter((v): v is number => !!v && v > 0)
  return nonzero.length ? Math.min(...nonzero) : 0
}
function scope(...values: (string | undefined)[]) {
  return values.includes('always') ? 'always' : values.includes('flagged') ? 'flagged' : 'off'
}
export function compose(root: Runtime, state: PackState, layers: Release[], personal: SessionOverride) {
  const cfg = root.config
  const c = layers.map((r) => r.pack.controls)
  const last = <K extends keyof Controls>(k: K) =>
    c
      .map((v) => v[k])
      .filter(Boolean)
      .at(-1)
  const models = intersect(
    c.map((v) => v.models),
    '主模型',
  )
  const judge = last('judgeRoute')
  const draft = last('draftRoute')
  const targets = union(...c.map((v) => v.auditTargets))
  const channels = cfg.patrol.notify.map((n, i) => n.type + '-' + (i + 1))
  for (const v of c) {
    check(
      [...(v.models ?? []), v.judgeRoute, v.draftRoute].every((r) => !r || state.resources.routes.includes(r)),
      '模型未获授权，请先在资源管理中登记',
    )
    check(v.notifications?.every((id) => channels.includes(id)) ?? true, '通知通道不可用')
    check(v.auditTargets?.every((id) => state.resources.audits.includes(id)) ?? true, '附加审计目标不可用')
  }
  const extraRules = layers.flatMap((r) => compilePatterns(r.pack))
  check(!extraRules.length || cfg.engine.kind === 'builtin', '自定义包规则需要内置引擎，不能替换已配置的外部引擎')
  const args = layers.flatMap((r) =>
    (r.pack.controls.argSchemas ?? []).map((a, i) => ({ ...a, name: r.pack.id + ':' + (a.name ?? i) })),
  )
  const compiled = compileArgSchemas(args)
  check(
    !compiled.problems.length && compiled.entries.length + cfg.tools.argSchemas.length <= MAX_ARG_SCHEMAS,
    '参数规则超限或编译失败',
  )
  const mandatoryAsk = union(...c.map((v) => v.askTools), personal.askTools)
  const t = cfg.tools,
    o = cfg.output,
    i = cfg.input,
    r = cfg.results
  const allowedTables = intersect([t.sql.allowedTables, ...c.map((v) => v.allowedTables)], 'SQL 表')
  const resultReview = scope(r.judge, ...c.map((v) => v.resultReview))
  const outputReview = scope(o.judge.enabled ? o.judge.scope : undefined, ...c.map((v) => v.outputReview))
  const enforceTools = !!(layers.length || personal.askTools.length || personal.denyTools.length)
  const closed = c.some((v) => v.failClosed)
  const maxTokens = cap(cfg.budget.maxTokensPerTurn, ...c.map((v) => v.maxTokens), personal.maxTokens)
  const enforceBudget = c.some((v) => v.enforceBudget) || personal.maxTokens > 0
  check(!enforceBudget || maxTokens > 0, '强制预算需要正数限额')
  const requireAudit = c.some((v) => v.requireAudit)
  check(
    !requireAudit || (cfg.audit.format !== 'off' && cfg.audit.hashChain && cfg.audit.redact),
    '强制审计需要开启账本、脱敏与哈希链',
  )
  const config: ResolvedConfig = {
    ...cfg,
    input: {
      ...i,
      mode: extraRules.length || c.some((v) => v.enforceInput || v.inputReview) ? 'enforce' : i.mode,
      normalize: i.normalize || c.some((v) => v.normalize),
      judge: scope(i.judge, ...c.map((v) => v.inputReview)),
      judgeFailClosed: i.judgeFailClosed || closed,
    },
    tools: {
      ...t,
      mode: enforceTools ? 'enforce' : t.mode,
      askTools: union(t.askTools, mandatoryAsk),
      denyTools: union(t.denyTools, ...c.map((v) => v.denyTools), personal.denyTools),
      denyTags: union(t.denyTags, ...c.map((v) => v.denyTags)),
      maxArgsBytes: cap(t.maxArgsBytes, ...c.map((v) => v.maxArgsBytes)),
      repeatedAttemptThreshold: cap(t.repeatedAttemptThreshold, ...c.map((v) => v.repeatLimit)),
      entropyThreshold: cap(t.entropyThreshold, ...c.map((v) => v.entropyThreshold)),
      sensitivePathClasses: c.some((v) => v.sensitivePaths) ? DEFAULT_SENSITIVE_PATH_CLASSES : t.sensitivePathClasses,
      sensitivePathScan: c.some((v) => v.sensitivePaths) ? 'enforce' : t.sensitivePathScan,
      descriptorScan: c.some((v) => v.descriptors) ? 'enforce' : t.descriptorScan,
      trajectory: t.trajectory || c.some((v) => v.repeatLimit),
      sql: { allowedTables, deniedTables: union(t.sql.deniedTables, ...c.map((v) => v.deniedTables)) },
      argSchemas: [...t.argSchemas, ...compiled.entries],
    },
    results: {
      ...r,
      mode: c.some((v) => v.blockOn?.length || v.resultReview) ? 'enforce' : r.mode,
      blockOn: union(r.blockOn, ...c.map((v) => v.blockOn), c.some((v) => v.resultReview) ? ['injection_marker'] : []),
      piiClasses: c.some((v) => v.blockOn?.includes('pii')) ? PII_CLASS_NAMES : r.piiClasses,
      pii: r.pii || c.some((v) => v.blockOn?.includes('pii')),
      judge: resultReview,
      judgeFailClosed: r.judgeFailClosed || closed,
    },
    output: {
      ...o,
      mode: c.some((v) => v.bufferOutput)
        ? 'enforce-buffer'
        : outputReview !== 'off' && o.mode === 'off'
          ? 'warn'
          : o.mode,
      judge: {
        ...o.judge,
        ...(judge ? splitRoute(judge) : {}),
        enabled: outputReview !== 'off',
        scope: outputReview === 'always' ? 'always' : o.judge.scope,
      },
    },
    draft: { ...cfg.draft, ...(draft ? splitRoute(draft) : {}) },
    budget: { maxTokensPerTurn: maxTokens },
    audit: { ...cfg.audit, required: cfg.audit.required || requireAudit },
  }
  const base = root.engine.ruleset
  const packs = layers.map((v) => v.pack.id + '@' + v.version)
  // Never include webhook secrets, paths, or other private host details in public fingerprints.
  const hash = hashValue([
    base.hash,
    packs,
    layers.map((v) => v.hash),
    personal,
    config.input,
    config.tools,
    config.results,
    config.output,
    config.budget,
    config.approval,
    config.draft,
    config.audit.required,
  ])
  const policy: PolicyInfo = { hash, packs, models, mandatoryAsk, enforceBudget, auditTargets: targets }
  const ruleset = extraRules.length
    ? {
        ...base,
        hash: hashValue([base.hash, extraRules.map((v) => [v.id, v.source])]),
        rules: [...base.rules, ...extraRules],
        ruleCount: base.ruleCount + extraRules.length,
      }
    : base
  const engine = createEngine(ruleset, config, { protectedPaths: root.engine.protectedPaths })
  if (root.engine.evaluateInputAsync) engine.evaluateInputAsync = root.engine.evaluateInputAsync.bind(root.engine)
  return { policy, config, engine, controls: c, channels }
}
