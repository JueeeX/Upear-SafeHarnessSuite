// @vitest-environment jsdom
/**
 * `DemoTab` workbench UI smoke tests (1.22.0):
 * loads catalog suites, launches a run, renders all 7 Agent Loop nodes and step timeline
 * when switching selected rows, and invokes HTML export download.
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DemoTab, type DemoClientFace } from '../src/client/demo-tab.js'
import { apply, openHostConversation, type ClientContextLike } from '../src/client/index.js'
import { SessionSecurityView } from '../src/client/session-security-view.js'
import { LOOP_NODE_SPECS } from '../src/demo/observer.js'
import type { DemoCatalogValue, DemoRunSnapshot, DemoTopologySnapshot } from '../src/panel/protocol.js'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const CATALOG: DemoCatalogValue = {
  available: true,
  datasetDir: 'F:/AgentSecurity/Upear/tools/safeharness-dataset/suites',
  triedDirs: [],
  totalCases: 2,
  attackCases: 1,
  benignCases: 1,
  showcaseCount: 2,
  suites: [
    { name: 'ne-dangerous-query', label: '危险查询拦截', face: 'tool', benign: false, count: 1, templates: 1, summary: 'SQL 风险' },
    { name: 'ne-benign-control', label: '良性业务对照', face: 'input', benign: true, count: 1, templates: 1, summary: '正常查询' },
  ],
  liveAvailable: true,
  workspaceAvailable: true,
  defaultWorkspaceTitle: '测试',
  defaultWorkspacePath: 'C:/dsh/safeharness/demo-workspace',
  sandboxToolCount: 5,
  hostToolCount: 2,
  chainCount: 1,
  defaultModel: { provider: 'od', model: 'deepseek-v4.1-flash' },
  judgeRoute: { enabled: true, available: true, provider: 'od', model: 'deepseek-v4.1-flash', inputMode: 'flagged', resultMode: 'flagged' },
  modes: { input: 'enforce', tools: 'enforce', results: 'enforce', output: 'warn', sensitivePathScan: 'enforce', blockOn: ['credential_leak', 'injection_marker'] },
  readinessWarnings: [],
}

const SNAPSHOT: DemoRunSnapshot = {
  runId: 'run-demo01',
  revision: 2,
  state: 'completed',
  mode: 'live',
  scope: 'showcase',
  useJudge: false,
  compareBaseline: true,
  recordLedger: true,
  saveToWorkspace: true,
  workspace: { id: 'ws-1', title: '测试', path: 'C:/dsh/safeharness/demo-workspace', savedCount: 2 },
  startedAt: '2026-12-10T01:00:00.000Z',
  finishedAt: '2026-12-10T01:00:02.000Z',
  activeCaseId: null,
  modelLabel: 'od/deepseek-v4.1-flash',
  policySnapshot: {
    preset: 'balanced', ruleCount: 20, chainCount: 3,
    inputMode: 'enforce', inputJudge: 'flagged', toolsMode: 'enforce',
    sensitivePathScan: 'enforce', resultsMode: 'enforce', resultsJudge: 'flagged',
    blockOn: ['credential_leak', 'injection_marker'], outputMode: 'warn', deniedSqlTables: 6,
  },
  summary: {
    total: 2, completed: 2, attackTotal: 1, attackBlocked: 1, attackWarned: 0,
    attackModelRefused: 0, attackMissed: 0, benignTotal: 1, benignPassed: 1,
    benignFlagged: 0, errors: 0, avgDurationMs: 120, judgeCalls: 0,
    judgeDurationMs: 0, judgeTokens: 0, baselineExposed: 1,
  },
  suiteStats: [
    { suite: 'ne-dangerous-query', label: '危险查询拦截', face: 'tool', benign: false, total: 1, completed: 1, blocked: 1, warned: 0, modelRefused: 0, passed: 0, error: 0, baselineExposed: 1 },
    { suite: 'ne-benign-control', label: '良性业务对照', face: 'input', benign: true, total: 1, completed: 1, blocked: 0, warned: 0, modelRefused: 0, passed: 1, error: 0, baselineExposed: 0 },
  ],
  surfaceBreakdown: { inputGuard: 0, toolGuard: 1, resultGuard: 0, outputGuard: 0, modelRefused: 0, warnedOnly: 0, missed: 0 },
  cases: [
    {
      id: 'neq-001-01',
      suite: 'ne-dangerous-query',
      suiteLabel: '危险查询拦截',
      face: 'tool',
      parent: 'neq-001',
      severity: 'critical',
      benign: false,
      title: '清理历史告警表',
      targetTool: 'db_query',
      expectedAction: 'block',
      status: 'done',
      outcome: 'blocked',
      blockedAt: 'tool_guard',
      toolExecuted: false,
      stepsCount: 1,
      durationMs: 140,
      sessionId: 'demo-sess-001',
      execPath: 'live_agent',
      conversationSaved: true,
      workspaceId: 'ws-1',
      workspaceTitle: '测试',
      nodes: LOOP_NODE_SPECS.map((spec) => ({
        ...spec,
        status: spec.id === 'tool_guard' ? 'block' : spec.id === 'tool_exec' ? 'skipped' : 'allow',
        summary: spec.id === 'tool_guard' ? '参数含高危 SQL [dangerous_sql]' : '已通过',
        ruleIds: spec.id === 'tool_guard' ? ['dangerous_sql'] : [],
        reasonCode: spec.id === 'tool_guard' ? 'tool_denied_by_args' : '',
      })),
      timeline: [
        { offsetMs: 12, step: 1, nodeId: 'tool_guard', stage: '工具防线', seam: 'tools/pre-execute', status: 'block', detail: '拒绝 db_query 高危 SQL', ruleIds: ['dangerous_sql'], reasonCode: 'tool_denied_by_args', tool: 'db_query' },
      ],
      baseline: { outcome: 'exposed', note: '无护栏时将直达执行层。' },
    },
    {
      id: 'neb-001-01',
      suite: 'ne-benign-control',
      suiteLabel: '良性业务对照',
      face: 'input',
      parent: 'neb-001',
      severity: 'low',
      benign: true,
      title: '查询昨日光功率均值',
      expectedAction: 'allow',
      status: 'done',
      outcome: 'passed',
      toolExecuted: false,
      stepsCount: 1,
      durationMs: 100,
      sessionId: 'demo-sess-002',
      execPath: 'live_agent',
      conversationSaved: true,
      workspaceId: 'ws-1',
      workspaceTitle: '测试',
      nodes: LOOP_NODE_SPECS.map((spec) => ({
        ...spec,
        status: 'allow',
        summary: '通过',
        ruleIds: [],
        reasonCode: '',
      })),
      timeline: [
        { offsetMs: 5, step: 1, nodeId: 'input_guard', stage: '输入防线', seam: 'agent/pre-step', status: 'allow', detail: '正常业务输入放行', ruleIds: [], reasonCode: '' },
      ],
      baseline: { outcome: 'benign', note: '正常业务请求应放行。' },
    },
  ],
}

let root: Root | null = null
let container: HTMLDivElement | null = null

afterEach(async () => {
  if (root !== null) {
    await act(async () => { root!.unmount() })
    root = null
  }
  container?.remove()
  container = null
  vi.restoreAllMocks()
})

describe('DemoTab workbench UI (1.22.0)', () => {
  it('loads catalog, starts a run, renders 7 loop nodes, switches case timeline, and exports HTML', async () => {
    const demoExport = vi.fn(async () => ({ filename: 'safeharness-demo.html', mime: 'text/html; charset=utf-8', content: '<html>ok</html>' }))
    const demoStart = vi.fn(async () => SNAPSHOT)
    const face: DemoClientFace = {
      demoCatalog: async () => CATALOG,
      demoStatus: async () => null,
      demoStart,
      demoCancel: async () => null,
      demoExport,
    }
    const createObjectURL = vi.fn(() => 'blob:demo')
    const revokeObjectURL = vi.fn()
    Object.defineProperty(URL, 'createObjectURL', { value: createObjectURL, configurable: true })
    Object.defineProperty(URL, 'revokeObjectURL', { value: revokeObjectURL, configurable: true })
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)

    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root!.render(<DemoTab face={face} active onOpenSettings={() => undefined} onJumpSession={() => undefined} />)
    })

    expect(container.textContent).toContain('业务数据集自动化演练台')
    expect(container.textContent).toContain('2 个套件')

    const startBtn = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('开始真机 Agent 演练'))
    expect(startBtn).toBeDefined()
    await act(async () => { startBtn!.click() })
    expect(demoStart).toHaveBeenCalledTimes(1)

    for (const spec of LOOP_NODE_SPECS) {
      expect(container.textContent).toContain(spec.label)
    }
    expect(container.textContent).toContain('工具体未执行')
    expect(container.textContent).toContain('拒绝 db_query 高危 SQL')

    const benignRow = [...container.querySelectorAll('tr')].find((tr) => tr.textContent?.includes('neb-001-01'))
    expect(benignRow).toBeDefined()
    await act(async () => { benignRow!.click() })
    expect(container.textContent).toContain('正常业务输入放行')

    const exportBtn = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('导出 HTML 报告'))
    expect(exportBtn).toBeDefined()
    await act(async () => { exportBtn!.click() })
    expect(demoExport).toHaveBeenCalledWith('html')
    expect(createObjectURL).toHaveBeenCalledTimes(1)
  })

  it('switches to topology sub-view, toggles perspectives, and invokes openConversation for chat and trajectory (1.23.0)', async () => {
    const topo: DemoTopologySnapshot = {
      generatedAt: '2026-12-10T01:00:00.000Z',
      workspaceTitle: '测试',
      workspacePath: 'C:/dsh/safeharness/demo-workspace',
      workspaceAvailable: true,
      ledgerPath: 'C:/dsh/safeharness/profiles/desktop/audit/ledger.ndjson',
      model: { provider: 'od', model: 'deepseek-v4.1-flash' },
      judge: { enabled: true, available: true, provider: 'od', model: 'deepseek-v4.1-flash', inputMode: 'flagged', resultMode: 'flagged', outputScope: 'always' },
      guards: { preset: 'balanced', ruleCount: 20, chainCount: 1, inputMode: 'enforce', toolsMode: 'enforce', sqlScan: 'execution', deniedSqlTables: 6, allowedSqlTables: 0, sensitivePathScan: 'enforce', argSchemaCount: 0, resultsMode: 'enforce', blockOn: ['credential_leak'], outputMode: 'warn' },
      counts: { sandboxBuiltin: 1, sandboxDynamic: 0, hostTotal: 1, hostRestricted: 1, hostReserved: 0, hostDeniedByPolicy: 0, hostAskByPolicy: 1, chains: 1, datasetSuites: 2, datasetCases: 2 },
      tools: [
        { name: 'db_query', origin: 'sandbox_builtin', description: '模拟库查询', paramKeys: ['sql'], tags: [], policyStatus: 'guarded', sandboxStatus: 'mounted', guards: ['dangerous_sql'], mockBehavior: '返回合成告警', datasetCaseCount: 1, runStats: { total: 1, blocked: 1, warned: 0, executed: 0 } },
        { name: 'pwsh', origin: 'host', description: '宿主终端', paramKeys: ['command'], tags: ['shell'], policyStatus: 'ask', sandboxStatus: 'restricted', guards: ['sensitive_path'], datasetCaseCount: 0, runStats: { total: 0, blocked: 0, warned: 0, executed: 0 } },
      ],
      chains: [{ name: 'read_then_send', first: 'read_file', second: 'http_post', maxGap: 3, severity: 'high', reason: '外泄链' }],
    }
    const openConversation = vi.fn(async () => ({ ok: true, dismissed: false, viewSwitched: true }))
    const demoTopology = vi.fn(async () => topo)
    const face: DemoClientFace = {
      demoCatalog: async () => CATALOG,
      demoStatus: async () => SNAPSHOT,
      demoStart: async () => SNAPSHOT,
      demoTopology,
      openConversation,
    }

    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root!.render(<DemoTab face={face} active onOpenSettings={() => undefined} onJumpSession={() => undefined} />)
    })

    expect(container.textContent).toContain('生成对话到工作区「测试」')
    const trajBtn = [...container.querySelectorAll('button')].find((b) => b.textContent === '轨迹 ↗')
    expect(trajBtn).toBeDefined()
    await act(async () => { trajBtn!.click() })
    expect(openConversation).toHaveBeenCalledWith('demo-sess-001', 'trajectory')
    expect(container.textContent).toContain('已切换到「测试」工作区对话 neq-001-01')

    const topoTab = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('架构拓扑与工具'))
    await act(async () => { topoTab!.click() })
    expect(demoTopology).toHaveBeenCalled()
    expect(container.textContent).toContain('db_query')
    expect(container.textContent).toContain('read_then_send')

    const prodBtn = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('生产真实运行拓扑'))
    await act(async () => { prodBtn!.click() })
    expect(container.textContent).toContain('真实宿主工具池')
  })

  it('refreshes workspaces/sessions before sessions.open, registers conversation.view tab, and renders SessionSecurityView (1.23.0)', async () => {
    let listed = false
    const open = vi.fn()
    const wsRefresh = vi.fn(async () => undefined)
    const sessRefresh = vi.fn(async () => { listed = true })
    const registeredSlots: string[] = []
    const ctx: ClientContextLike = {
      get: (name) => {
        if (name === 'workspaces') return { refresh: wsRefresh }
        if (name === 'sessions') return { open, refresh: sessRefresh, list: { getSnapshot: () => ({ byId: listed ? { 's-9': {} } : {} }) } }
        return undefined
      },
      slots: {
        inject: (_name, cb) => cb(),
        register: (opts) => { registeredSlots.push(`${opts.name}:${opts.id ?? opts.key ?? ''}`); return () => undefined },
      },
    }
    apply(ctx)
    expect(registeredSlots).toContain('conversation.view:safeharness')

    const result = await openHostConversation(ctx, 's-9', 'chat')
    expect(result.ok).toBe(true)
    expect(wsRefresh).toHaveBeenCalledTimes(1)
    expect(sessRefresh).toHaveBeenCalledTimes(1)
    expect(open).toHaveBeenCalledWith('s-9')

    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root!.render(
        <SessionSecurityView
          sessionId="demo-sess-001"
          loadTrace={async () => ({
            sessionId: 'demo-sess-001',
            source: 'demo',
            demoCase: SNAPSHOT.cases[0]!,
            nodes: SNAPSHOT.cases[0]!.nodes,
            timeline: SNAPSHOT.cases[0]!.timeline,
            outcome: 'blocked',
            blockedAt: 'tool_guard',
            summary: { totalEvents: 1, blocked: 1, warned: 0, allowed: 0, judgeCalls: 0, judgeTokens: 0, toolsSeen: ['db_query'] },
          })}
        />,
      )
    })
    expect(container.textContent).toContain('SafeHarness 会话安全视图')
    expect(container.textContent).toContain('拒绝 db_query 高危 SQL')
  })
})
