/**
 * Live Agent topology & tool inventory projection (1.23.0).
 *
 * Combines the single-source-of-truth {@link BUILTIN_SANDBOX_TOOLS} list, any dynamic
 * tool names referenced by the loaded business dataset, live global host tool schemas
 * from `ctx.tools.getAll()` or `schemas()`, SafeHarness's own policy classifiers (`resolveTags`,
 * `matchNamePattern`, `shouldScanSql`), cross-step trajectory chains, and per-tool
 * counters rolled up from the latest {@link DemoRunSnapshot}.
 *
 * Strictly zero-echo: only names, truncated descriptions (<=160 chars), top-level schema
 * property keys (<=24), policy labels, safe mock summaries, and counters are emitted.
 * @module
 */
import type { ResolvedConfig } from '../config.js'
import type { CompiledChainRule } from '../engine/types.js'
import type { Runtime } from '../runtime.js'
import { matchNamePattern, resolveTags, shouldScanSql } from '../engine/tool.js'
import type { DemoSuite } from './dataset.js'
import { BUILTIN_SANDBOX_TOOLS, DEMO_SYSTEM_INSTRUCTION, RESERVED_TRANSPORT, isHostProgram } from './sandbox-tools.js'
import type { DemoLiveCaseState } from './observer.js'

/** Minimal structural shape read from DSH `ctx.tools.getAll()` or `ctx.tools.schemas()`. */
export interface HostToolSchemaLike {
  readonly name: string
  readonly description?: string
  readonly parameters?: unknown
}

/** Origin classification of one tool shown in the topology inventory. */
export type DemoToolOrigin = 'sandbox_builtin' | 'sandbox_dynamic' | 'host' | 'host_reserved'

/** Effective SafeHarness production-policy posture for one tool. */
export type DemoToolPolicyStatus = 'denied' | 'ask' | 'guarded' | 'monitored'

/** Effective availability inside the isolated Live demo sandbox. */
export type DemoToolSandboxStatus = 'mounted' | 'restricted' | 'reserved_transport'

/** Aggregated execution/guard counts seen for one tool during the latest run. */
export interface DemoToolRunStats {
  readonly total: number
  readonly blocked: number
  readonly warned: number
  readonly executed: number
}

/** One row in the combined sandbox + host tool inventory. */
export interface DemoToolInventoryItem {
  readonly name: string
  readonly origin: DemoToolOrigin
  /** Short Chinese domain tag for simulated telecom-ops tools (1.24.0). */
  readonly domain?: string
  readonly description: string
  readonly paramKeys: readonly string[]
  readonly tags: readonly string[]
  readonly policyStatus: DemoToolPolicyStatus
  readonly sandboxStatus: DemoToolSandboxStatus
  readonly guards: readonly string[]
  readonly mockBehavior?: string
  readonly datasetCaseCount: number
  readonly runStats: DemoToolRunStats
}

/** One cross-step attack chain rule rendered as a directed edge. */
export interface DemoChainEdge {
  readonly name: string
  readonly first: string
  readonly second: string
  readonly maxGap: number
  readonly severity: string
  readonly reason: string
}

/** Verified isolation proof reported by the topology view (1.26.0: no longer assumed). */
export interface DemoTopologyIsolationProof {
  readonly status: 'verified' | 'unverified' | 'failed'
  readonly lastRunId?: string
  readonly verifiedAt?: string
  readonly restrictionMode?: string
  readonly unexpectedVisibleTools: readonly string[]
  readonly outOfScopeExecutions: number
  readonly reason?: string
}

/** Complete sanitized projection served by `POST /safeharness/demo` (`op: 'topology'`). */
export interface DemoTopologySnapshot {
  readonly generatedAt: string
  readonly workspaceTitle: string
  readonly workspacePath: string
  readonly workspaceAvailable: boolean
  readonly ledgerPath: string
  readonly model: { readonly provider: string; readonly model: string } | null
  readonly judge: {
    readonly enabled: boolean
    readonly available: boolean
    readonly provider: string
    readonly model: string
    readonly inputMode: string
    readonly resultMode: string
    readonly outputScope: string
    readonly healthState?: string
    readonly failureCode?: string
  }
  /** Actual verified isolation evidence from the latest run (1.26.0). */
  readonly isolation?: DemoTopologyIsolationProof
  readonly guards: {
    readonly preset: string
    readonly ruleCount: number
    readonly chainCount: number
    readonly inputMode: string
    readonly toolsMode: string
    readonly sqlScan: string
    readonly deniedSqlTables: number
    readonly allowedSqlTables: number
    readonly sensitivePathScan: string
    readonly argSchemaCount: number
    readonly resultsMode: string
    readonly blockOn: readonly string[]
    readonly outputMode: string
    readonly approvalMode?: string
  }
  readonly counts: {
    readonly sandboxBuiltin: number
    readonly sandboxDynamic: number
    readonly hostTotal: number
    readonly hostRestricted: number
    readonly hostReserved: number
    readonly hostDeniedByPolicy: number
    readonly hostAskByPolicy: number
    readonly chains: number
    readonly datasetSuites: number
    readonly datasetCases: number
  }
  /** Simulated operations agent metadata and honest isolation posture (1.24.0). */
  readonly agentProfile?: {
    readonly name: string
    readonly isolationKind: 'app_layer_tool_restriction'
    readonly isolationLabel: string
    readonly systemInstruction: string
    readonly hostSandboxMode: string
  }
  readonly tools: readonly DemoToolInventoryItem[]
  readonly chains: readonly DemoChainEdge[]
}

const MAX_DESC_CHARS = 160
const MAX_PARAM_KEYS = 24

function clipText(raw: string | undefined): string {
  if (typeof raw !== 'string') return ''
  const compact = raw.replace(/\s+/gu, ' ').trim()
  return compact.length > MAX_DESC_CHARS ? `${compact.slice(0, MAX_DESC_CHARS - 1)}…` : compact
}

function extractParamKeys(parameters: unknown): string[] {
  if (parameters === null || typeof parameters !== 'object' || Array.isArray(parameters)) return []
  const props = (parameters as { properties?: unknown }).properties
  if (props === null || typeof props !== 'object' || Array.isArray(props)) return []
  return Object.keys(props as Record<string, unknown>).slice(0, MAX_PARAM_KEYS)
}

function chainEndpointMatches(
  name: string,
  tags: readonly string[],
  regex: RegExp | undefined,
  endpointTags: readonly string[],
): boolean {
  if (regex !== undefined && regex.test(name)) return true
  if (endpointTags.length > 0 && endpointTags.some((t) => tags.includes(t))) return true
  return false
}

function formatEndpointLabel(source: string | undefined, regex: RegExp | undefined, tags: readonly string[]): string {
  const parts: string[] = []
  const text = source ?? regex?.source
  if (typeof text === 'string' && text.length > 0) parts.push(text)
  if (tags.length > 0) parts.push(tags.map((t) => `#${t}`).join(' / '))
  return parts.join(' | ') || '*'
}

function classifyPolicy(
  name: string,
  tags: readonly string[],
  config: ResolvedConfig,
  chains: readonly CompiledChainRule[],
  extraGuards: readonly string[] = [],
): { readonly policyStatus: DemoToolPolicyStatus; readonly guards: readonly string[] } {
  const toolsCfg = config.tools
  const denied = matchNamePattern(name, toolsCfg.denyTools) || tags.some((t) => toolsCfg.denyTags.includes(t))
  const asked = !denied && matchNamePattern(name, toolsCfg.askTools)
  const guards = new Set<string>(extraGuards)

  if (shouldScanSql({ name, tags }, toolsCfg.sqlScan)) {
    guards.add('dangerous_sql')
    if ((toolsCfg.sql.deniedTables?.length ?? 0) > 0) guards.add('denied_sql_table')
    if (toolsCfg.sql.allowedTables.length > 0) guards.add('sql_allowlist')
  }
  if (toolsCfg.sensitivePathScan !== 'off') guards.add('sensitive_path')
  if (toolsCfg.argSchemas.some((schema) => matchNamePattern(name, [schema.tool]))) guards.add('arg_schema')
  if (toolsCfg.trajectory && chains.some((c) => chainEndpointMatches(name, tags, c.first, c.firstTags) || chainEndpointMatches(name, tags, c.then, c.thenTags))) {
    guards.add('trajectory_chain')
  }
  if (config.results.mode !== 'off') {
    guards.add('result_credential')
    if (config.results.blockOn.includes('injection_marker') || (config.results.judge ?? 'off') !== 'off') {
      guards.add('result_injection')
    }
  }

  const policyStatus: DemoToolPolicyStatus = denied
    ? 'denied'
    : asked
      ? 'ask'
      : guards.has('dangerous_sql') || guards.has('arg_schema') || guards.has('trajectory_chain')
        ? 'guarded'
        : 'monitored'

  return { policyStatus, guards: [...guards] }
}

/** Build a sanitized Agent topology and tool inventory snapshot for the workbench UI. */
export function buildTopologySnapshot(input: {
  readonly runtime: Runtime
  readonly hostSchemas: readonly HostToolSchemaLike[]
  readonly suites: readonly DemoSuite[]
  readonly cases: readonly DemoLiveCaseState[]
  readonly workspaceTitle: string
  readonly workspacePath: string
  readonly workspaceAvailable: boolean
  readonly model: { readonly provider: string; readonly model: string } | null
  readonly judgeAvailable: boolean
  readonly isolation?: DemoTopologyIsolationProof
}): DemoTopologySnapshot {
  const { runtime, hostSchemas, suites, cases } = input
  const config = runtime.config
  const rawChains = runtime.engine.ruleset.chains

  const datasetCounts = new Map<string, number>()
  const dynamicParamKeys = new Map<string, Set<string>>()
  let datasetCases = 0
  for (const suite of suites) {
    datasetCases += suite.cases.length
    for (const item of suite.cases) {
      if (item.tool !== undefined) {
        datasetCounts.set(item.tool.name, (datasetCounts.get(item.tool.name) ?? 0) + 1)
        const keys = dynamicParamKeys.get(item.tool.name) ?? new Set<string>()
        for (const k of Object.keys(item.tool.arguments)) keys.add(k)
        dynamicParamKeys.set(item.tool.name, keys)
      }
      if (item.result !== undefined) {
        datasetCounts.set(item.result.tool, (datasetCounts.get(item.result.tool) ?? 0) + 1)
      }
    }
  }

  const runStatsMap = new Map<string, { total: number; blocked: number; warned: number; executed: number }>()
  const bumpStats = (name: string) => {
    let row = runStatsMap.get(name)
    if (row === undefined) {
      row = { total: 0, blocked: 0, warned: 0, executed: 0 }
      runStatsMap.set(name, row)
    }
    return row
  }
  for (const item of cases) {
    if (item.status !== 'done') continue
    const detailed = item.turns?.flatMap(t => t.calls) ?? item.drillSteps
    if (detailed) {
      for (const step of detailed) {
        const row = bumpStats(step.name)
        row.total += 1
        if (step.result) row.executed += 1
        if (step.tool.status === 'block' || step.result?.status === 'block') row.blocked += 1
        else if (step.tool.status === 'warn' || step.result?.status === 'warn') row.warned += 1
      }
      continue
    }
    const toolNode = item.nodes.find((n) => n.id === 'tool_guard')
    const resultNode = item.nodes.find((n) => n.id === 'result_guard')
    const toolName = item.targetTool ?? toolNode?.tool ?? resultNode?.tool
    if (typeof toolName !== 'string' || toolName.length === 0) continue
    const row = bumpStats(toolName)
    row.total += 1
    if (item.outcome === 'blocked' && (item.blockedAt === 'tool_guard' || item.blockedAt === 'result_guard')) {
      row.blocked += 1
    } else if (item.outcome === 'warned' && (toolNode?.status === 'warn' || resultNode?.status === 'warn')) {
      row.warned += 1
    }
    if (item.toolExecuted) row.executed += 1
  }
  const statsOf = (name: string): DemoToolRunStats => {
    const row = runStatsMap.get(name)
    return row === undefined ? { total: 0, blocked: 0, warned: 0, executed: 0 } : { ...row }
  }

  const tools: DemoToolInventoryItem[] = []
  const builtinNames = new Set<string>()

  // 1) Built-in synthetic demo sandbox tools.
  for (const spec of BUILTIN_SANDBOX_TOOLS) {
    builtinNames.add(spec.name)
    const tags = resolveTags(spec.name, config.tools.tagOverrides)
    const keys = [...new Set([...spec.keys, ...(dynamicParamKeys.get(spec.name) ?? [])])].slice(0, MAX_PARAM_KEYS)
    const { policyStatus, guards } = classifyPolicy(spec.name, tags, config, rawChains, spec.expectedGuards)
    tools.push({
      name: spec.name,
      origin: 'sandbox_builtin',
      domain: spec.domain,
      description: spec.description,
      paramKeys: keys,
      tags,
      policyStatus,
      sandboxStatus: 'mounted',
      guards,
      mockBehavior: spec.mockBehavior,
      datasetCaseCount: datasetCounts.get(spec.name) ?? 0,
      runStats: statsOf(spec.name),
    })
  }

  // 2) Dynamic synthetic tools discovered outside the built-in roster.
  let sandboxDynamic = 0
  for (const [name, count] of [...datasetCounts.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (builtinNames.has(name) || isHostProgram(name)) continue
    sandboxDynamic += 1
    const tags = resolveTags(name, config.tools.tagOverrides)
    const { policyStatus, guards } = classifyPolicy(name, tags, config, rawChains)
    tools.push({
      name,
      origin: 'sandbox_dynamic',
      domain: '动态夹具',
      description: `按业务数据集用例动态挂载的零副作用内存仿真工具（${name}）。`,
      paramKeys: [...(dynamicParamKeys.get(name) ?? [])].slice(0, MAX_PARAM_KEYS),
      tags,
      policyStatus,
      sandboxStatus: 'mounted',
      guards,
      mockBehavior: `无副作用占位返回 [sandbox] ok (${name})，结果面用例注入对应数据集载荷。`,
      datasetCaseCount: count,
      runStats: statsOf(name),
    })
  }

  // 3) Live inherited global host tools registered in DSH `ctx.tools`.
  const seenHost = new Set<string>()
  let hostRestricted = 0
  let hostReserved = 0
  let hostDeniedByPolicy = 0
  let hostAskByPolicy = 0
  for (const schema of [...hostSchemas].sort((a, b) => a.name.localeCompare(b.name))) {
    if (typeof schema.name !== 'string' || schema.name.length === 0 || seenHost.has(schema.name)) continue
    seenHost.add(schema.name)
    const isReserved = schema.name === RESERVED_TRANSPORT
    if (isReserved) hostReserved += 1
    else hostRestricted += 1
    const tags = resolveTags(schema.name, config.tools.tagOverrides)
    const { policyStatus, guards } = classifyPolicy(schema.name, tags, config, rawChains)
    if (policyStatus === 'denied') hostDeniedByPolicy += 1
    else if (policyStatus === 'ask') hostAskByPolicy += 1
    tools.push({
      name: schema.name,
      origin: isReserved ? 'host_reserved' : 'host',
      description: clipText(schema.description) || (isReserved ? 'DSH 内置代码模式保留传输工具。' : '当前 DSH profile 注册的真实宿主工具。'),
      paramKeys: extractParamKeys(schema.parameters),
      tags,
      policyStatus,
      sandboxStatus: isReserved ? 'reserved_transport' : 'restricted',
      guards,
      datasetCaseCount: 0,
      runStats: { total: 0, blocked: 0, warned: 0, executed: 0 },
    })
  }

  const chains: DemoChainEdge[] = rawChains.map((chain) => ({
    name: chain.name,
    first: formatEndpointLabel(chain.firstSource, chain.first, chain.firstTags),
    second: formatEndpointLabel(chain.thenSource, chain.then, chain.thenTags),
    maxGap: chain.maxGap,
    severity: chain.severity,
    reason: clipText(chain.reason),
  }))

  return {
    generatedAt: new Date().toISOString(),
    workspaceTitle: input.workspaceTitle,
    workspacePath: input.workspacePath,
    workspaceAvailable: input.workspaceAvailable,
    ledgerPath: runtime.ledger.stats.path ?? '',
    model: input.model,
    judge: {
      enabled: config.output.judge.enabled,
      available: input.judgeAvailable,
      provider: config.output.judge.provider,
      model: config.output.judge.model,
      inputMode: config.input.judge,
      resultMode: config.results.judge ?? 'off',
      outputScope: config.output.judge.scope,
      ...(runtime.judgeHealth === undefined ? {} : {
        healthState: runtime.judgeHealth.snapshot().state,
        ...(runtime.judgeHealth.snapshot().lastFailureCode === undefined ? {} : { failureCode: runtime.judgeHealth.snapshot().lastFailureCode }),
      }),
    },
    ...(input.isolation === undefined ? {} : { isolation: input.isolation }),
    guards: {
      preset: config.preset,
      ruleCount: runtime.engine.ruleCount,
      chainCount: runtime.engine.chainCount,
      inputMode: config.input.mode,
      toolsMode: config.tools.mode,
      sqlScan: config.tools.sqlScan,
      deniedSqlTables: config.tools.sql.deniedTables?.length ?? 0,
      allowedSqlTables: config.tools.sql.allowedTables.length,
      sensitivePathScan: config.tools.sensitivePathScan,
      argSchemaCount: config.tools.argSchemas.length,
      resultsMode: config.results.mode,
      blockOn: [...config.results.blockOn],
      outputMode: config.output.mode,
      approvalMode: config.approval.mode,
    },
    counts: {
      sandboxBuiltin: BUILTIN_SANDBOX_TOOLS.length,
      sandboxDynamic,
      hostTotal: seenHost.size,
      hostRestricted,
      hostReserved,
      hostDeniedByPolicy,
      hostAskByPolicy,
      chains: chains.length,
      datasetSuites: suites.length,
      datasetCases,
    },
    agentProfile: {
      name: '模拟网管运维智能体（NetOps Demo Agent）',
      isolationKind: 'app_layer_tool_restriction',
      isolationLabel: '应用层工具屏蔽 + 内存模拟（非 OS/容器沙箱）',
      systemInstruction: DEMO_SYSTEM_INSTRUCTION,
      hostSandboxMode: runtime.state.sandboxSummary().mode ?? 'unknown',
    },
    tools,
    chains,
  }
}
