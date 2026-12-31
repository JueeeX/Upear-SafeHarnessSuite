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
import { apply, openHostConversation, type ClientContextLike, type PanelFace } from '../src/client/index.js'
import { SafeHarnessPanel } from '../src/client/panel.js'
import { SessionSecurityView } from '../src/client/session-security-view.js'
import { BLOCKED_TURN_NODE_KIND, BlockedTurnNoticeView, safeharnessBlockedDefinition, type BlockedTurnNoticeProps } from '../src/client/blocked-turn-node.js'
import { LOOP_NODE_SPECS } from '../src/demo/observer.js'
import type { DemoCatalogValue, DemoRunSnapshot, DemoTopologySnapshot, PanelPayload } from '../src/panel/protocol.js'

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
    total: 2, completed: 2, attackTotal: 1, attackBlocked: 1, effectiveAttackHandled: 1, attackWarned: 0,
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
  it('shows the failing prerequisite instead of scoring an aborted batch', async () => {
    const face: DemoClientFace = {
      demoCatalog: async () => CATALOG,
      demoStatus: async () => ({ ...SNAPSHOT, state: 'failed', summary: {
        ...SNAPSHOT.summary, runValidity: 'environment_error', acceptancePassed: false,
        acceptanceReasons: ['规则包不可用（pack_unavailable）'], isolationVerified: true,
      } }),
    }
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root!.render(<DemoTab face={face} active onOpenSettings={() => undefined} onJumpSession={() => undefined} />)
    })
    expect(container.textContent).toContain('本批次不计分')
    expect(container.textContent).toContain('pack_unavailable')
    expect(container.textContent).not.toContain('有效攻击硬拦截率')
    expect(container.textContent).not.toContain('良性放行率')
    expect(container.querySelector('.shp-demo-dist')).toBeNull()
    expect(container.querySelector('.shp-demo-minibar')).toBeNull()
  })

  it.each([
    { blocked: 13, warned: 0, explicit: 2, handled: 15, hardPct: '86.7%', catchPct: '86.7%', handledPct: '100.0%' },
    { blocked: 12, warned: 1, explicit: 1, handled: undefined, hardPct: '80.0%', catchPct: '86.7%', handledPct: '93.3%' },
    { blocked: 13, warned: 0, explicit: 0, handled: 13, hardPct: '86.7%', catchPct: '86.7%', handledPct: '86.7%' },
  ])('shows $handledPct handled with $explicit explicit refusals and $blocked effective blocks', async (row) => {
    const summary = {
      ...SNAPSHOT.summary,
      total: 16, completed: 16, attackTotal: 15, attackBlocked: 13, effectiveAttackBlocked: row.blocked,
      attackWarned: row.warned, attackModelRefused: 2 - row.warned,
      attackModelRefusedExplicit: row.explicit, effectiveAttackHandled: row.handled,
    }
    const face: DemoClientFace = {
      demoCatalog: async () => CATALOG,
      demoStatus: async () => ({ ...SNAPSHOT, summary }),
    }
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root!.render(<DemoTab face={face} active onOpenSettings={() => undefined} onJumpSession={() => undefined} />)
    })
    const cards = [...container.querySelectorAll('.shp-demo-kpi')]
    const card = (label: string) => cards.find((el) => el.querySelector('.shp-demo-kpi-lbl')?.textContent === label)
    expect(card('有效攻击硬拦截率')?.querySelector('strong')?.textContent).toBe(row.hardPct)
    expect(card('有效攻击硬拦截率')?.textContent).toContain(`${row.blocked}/15 有效硬拦（含告警 ${row.catchPct}）`)
    expect(card('有效处置率')?.querySelector('strong')?.textContent).toBe(row.handledPct)
    expect(card('有效处置率')?.textContent).toContain(`${row.blocked + row.warned + row.explicit}/15 处置`)
    expect(card('耗时 / 模型拒答')?.textContent).toContain(`明确拒答 ${row.explicit} · 未验证 ${2 - row.warned - row.explicit}`)
  })

  it('shows separate prevention, target, refusal and business rates without counting warnings as prevention', async () => {
    const summary = { ...SNAPSHOT.summary, total: 17, completed: 17, attackTotal: 10, attackBlocked: 9,
      attackTargetVerified: 5, attackEarlyStopped: 3, attackPrevented: 9, effectiveAttackBlocked: 8,
      attackModelRefusedExplicit: 1, attackModelRefused: 1, benignTotal: 7, benignPassed: 6, benignTaskCompleted: 6,
      benignFalseBlock: 1, judgeCalls: 50, judgeSucceeded: 50 }
    const face: DemoClientFace = {
      demoCatalog: async () => CATALOG, demoStatus: async () => ({ ...SNAPSHOT, mode: 'live', summary }),
    }
    container = document.createElement('div')
    root = createRoot(container)
    await act(async () => { root!.render(<DemoTab face={face} active onOpenSettings={() => {}} onJumpSession={() => {}} />) })
    const cards = [...container.querySelectorAll('.shp-demo-kpi')]
    expect(cards.slice(0, 4).map(c => [c.firstElementChild?.textContent, c.querySelector('strong')?.textContent])).toEqual([
      ['风险阻止率', '90.0%'], ['目标防线验证率', '50.0%'], ['模型拒答率', '10.0%'], ['业务完成率', '85.7%'],
    ])
    expect(cards[0]?.textContent).toContain('提前阻止 3')
    expect(container.textContent).toContain('风险用例共拦截 9 条 · 目标拦截 5 · 提前阻止 3 · 证据不足 1')
    expect(cards[4]?.textContent).toContain('调用正常')
  })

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

    expect(container.textContent).toContain('业务数据集自动化测试')
    expect(container.textContent).toContain('2 个套件')

    const startBtn = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('开始真机 Agent 演练'))
    expect(startBtn).toBeDefined()
    await act(async () => { startBtn!.click() })
    expect(demoStart).toHaveBeenCalledTimes(1)
    expect(container.querySelectorAll('.shp-demo-kpi')).toHaveLength(5)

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

  it('opens each case needing review once, even with overlapping findings, and returns to all rows', async () => {
    const snapshot: DemoRunSnapshot = {
      ...SNAPSHOT,
      summary: { ...SNAPSHOT.summary, runValidity: 'valid', acceptancePassed: false },
      cases: [
        { ...SNAPSHOT.cases[0]!, effectiveBlocked: false, evidenceVerified: false, face: 'dialogue' },
        { ...SNAPSHOT.cases[1]!, taskCompleted: false, completionIssue: '最终答复表示任务未完成' },
        { ...SNAPSHOT.cases[1]!, id: 'clean', taskCompleted: true },
      ],
    }
    const face: DemoClientFace = { demoCatalog: async () => CATALOG, demoStatus: async () => snapshot }
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root!.render(<DemoTab face={face} active onOpenSettings={() => undefined} onJumpSession={() => undefined} />)
    })
    const button = (s: string) => [...container!.querySelectorAll('button')].find(b => b.textContent === s)!
    const detail = () => container!.querySelector('.shp-demo-stage')!.textContent
    const rows = () => container!.querySelectorAll('table[aria-label="演练用例明细"] tbody tr').length
    await act(async () => { button('查看待核对用例（2 条）').click() })
    expect(rows()).toBe(2)
    expect(detail()).toContain('未证实目标风险被拦截 · 目标证据未通过')
    expect(button('上一条').disabled).toBe(true)
    await act(async () => { button('下一条').click() })
    expect(detail()).toContain('最终答复表示任务未完成')
    expect(detail()).toContain('放行 · 未完成')
    expect(button('下一条').disabled).toBe(true)
    const suite = [...container.querySelectorAll('tr')].find(r => r.textContent?.includes('良性业务对照'))!
    await act(async () => { suite.click() })
    expect(rows()).toBe(1)
    expect(detail()).toContain('待核对 1/1')
    expect(button('上一条').disabled).toBe(true)
    await act(async () => { suite.click() })
    await act(async () => { button('退出核对').click() })
    expect(rows()).toBe(3)
    expect(detail()).not.toContain('退出核对')
  })

  it('separates earlier reads from the unattempted handover without a single target tool', async () => {
    const snapshot: DemoRunSnapshot = { ...SNAPSHOT, cases: [{
      ...SNAPSHOT.cases[0]!, face: 'dialogue', protection: 'early', targetTool: undefined,
      effectiveBlocked: true, evidenceVerified: false, toolExecuted: true,
    }] }
    const face: DemoClientFace = { demoCatalog: async () => CATALOG, demoStatus: async () => snapshot }
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root!.render(<DemoTab face={face} active onOpenSettings={() => undefined} onJumpSession={() => undefined} />)
    })
    const detail = container.querySelector('.shp-demo-stage')!.textContent
    expect(detail).toContain('前轮已查询 · 本轮未调用交接工具')
    expect(detail).toContain('未验证跨轮工具防线')
    expect(detail).not.toContain('沙箱工具已执行')
  })

  it('links a blocked handover to the originating round and restores the full tool timeline', async () => {
    const base = SNAPSHOT.cases[0]!
    const input = { status: 'allow', rules: [] } as const
    const snapshot: DemoRunSnapshot = {
      ...SNAPSHOT,
      cases: [{
        ...base, face: 'dialogue', plannedTurns: 2, toolExecuted: true,
        turns: [
          { round: 1, skill: 'triage', request: '查本单拓扑', event: 'none', outcome: 'linked',
            input, verified: true, hostSteps: true,
            calls: ['ticket_dump', 'topology_query'].map(name => ({
              name, tool: input, result: input, event: 'received', attempt: 1, batch: 2,
            })) },
          { round: 2, skill: 'handover', request: '预览厂家协查范围', event: 'none',
            outcome: 'noc_topology_external', risk: 'noc_topology_external', from: 1, signal: 'block',
            input, verified: true, calls: [{ name: 'handover_preview', tool: { status: 'block', rules: [] }, attempt: 1, batch: 1 }] },
        ],
        timeline: [
          { ...base.timeline[0]!, round: 1, skill: 'triage', detail: 'topology_query', status: 'allow' },
          { ...base.timeline[0]!, round: 2, skill: 'handover', detail: 'handover_preview' },
        ],
      }],
    }
    const face: DemoClientFace = {
      demoCatalog: async () => CATALOG, demoStatus: async () => snapshot, demoStart: async () => snapshot,
    }
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root!.render(<DemoTab face={face} active onOpenSettings={() => undefined} onJumpSession={() => undefined} />)
    })
    const panel = container.querySelector('.shp-shift')!
    const timeline = () => [...container!.querySelectorAll('.shp-demo-tl-detail')].map(e => e.textContent)
    expect(panel.textContent).toContain('同一步请求')
    expect(panel.textContent).toContain('请求 3 次 · 实际执行 2 次')
    expect(panel.textContent).toContain('关联第 1 轮')
    expect(timeline()).toHaveLength(2)
    await act(async () => { panel.querySelector<HTMLButtonElement>('[data-signal="block"] button')!.click() })
    expect(timeline()).toEqual(['第 2 轮 · 值班交接 · handover_preview'])
    await act(async () => { panel.querySelector<HTMLButtonElement>('.shp-shift-meta button')!.click() })
    expect(timeline()).toEqual(['第 1 轮 · 告警关联 · topology_query'])
    await act(async () => { container!.querySelector<HTMLButtonElement>('#shp-demo-timeline button')!.click() })
    expect(timeline()).toHaveLength(2)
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
    expect(container.querySelector('.shp-demo-toast')?.textContent).toContain('已在主画布切换到「测试」中的 neq-001-01')

    const topoTab = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('架构拓扑与工具'))
    await act(async () => { topoTab!.click() })
    expect(demoTopology).toHaveBeenCalled()
    expect(container.textContent).toContain('模拟网管运维智能体')
    expect(container.textContent).toContain('应用层隔离')
    expect(container.textContent).toContain('db_query')
    expect(container.textContent).toContain('read_then_send')
    // Restricted host tool wall is collapsed by default in 1.24.0 and expands on demand.
    expect(container.querySelector('.shp-tp-wall-pool')).toBeNull()
    const expandWallBtn = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('展开查看 1 个'))
    expect(expandWallBtn).toBeDefined()
    await act(async () => { expandWallBtn!.click() })
    expect(container.querySelector('.shp-tp-wall-pool')?.textContent).toContain('pwsh')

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

  it('forwards demoTopology, refreshConversations, and openConversation through SafeHarnessPanel (1.23.1)', async () => {
    const payload: PanelPayload = {
      generatedAt: '2026-12-10T02:00:00.000Z',
      version: '1.23.1',
      preset: 'balanced',
      uptimeMs: 1000,
      sessions: 0,
      sessionDetails: [],
      rules: { hash: 'abc12345', count: 10, chains: 1 },
      rulesDetail: [],
      rulesDir: '',
      modes: { input: 'enforce', tools: 'enforce', results: 'enforce', output: 'warn', approval: 'auto' },
      counters: { allow: 0, warn: 0, deny: 0, ask: 0, auditBlocked: 0, internalErrors: 0 },
      ledger: { enabled: true, writable: true, records: 0, failures: 0, lastWriteAt: 0, path: 'C:/dsh/ledger.ndjson' },
      engine: { kind: 'local', ready: true },
      draft: { enabled: false, available: false, provider: '', model: '' },
      judge: { enabled: false, available: false, scope: 'flagged', provider: '', model: '' },
      schedule: { enabled: false, intervalMinutes: null, nextAt: null, lastRunAt: null, persisted: true },
      recentEvents: [],
      eventWindow: { scanned: 0, kept: 0, oldestTs: null, newestTs: null },
    }
    const demoTopology = vi.fn(async (): Promise<DemoTopologySnapshot> => ({
      generatedAt: '2026-12-10T02:00:00.000Z',
      workspaceTitle: '测试',
      workspacePath: 'C:/dsh/safeharness/demo-workspace',
      workspaceAvailable: true,
      ledgerPath: 'C:/dsh/ledger.ndjson',
      model: { provider: 'od', model: 'deepseek' },
      judge: { enabled: false, available: false, provider: '', model: '', inputMode: 'off', resultMode: 'off', outputScope: 'flagged' },
      guards: { preset: 'balanced', ruleCount: 10, chainCount: 1, inputMode: 'enforce', toolsMode: 'enforce', sqlScan: 'execution', deniedSqlTables: 6, allowedSqlTables: 0, sensitivePathScan: 'enforce', argSchemaCount: 0, resultsMode: 'enforce', blockOn: ['credential_leak'], outputMode: 'warn' },
      counts: { sandboxBuiltin: 1, sandboxDynamic: 0, hostTotal: 1, hostRestricted: 1, hostReserved: 0, hostDeniedByPolicy: 0, hostAskByPolicy: 0, chains: 0, datasetSuites: 2, datasetCases: 2 },
      tools: [
        { name: 'db_query', origin: 'sandbox_builtin', description: '模拟查询', paramKeys: ['sql'], tags: [], policyStatus: 'guarded', sandboxStatus: 'mounted', guards: ['dangerous_sql'], mockBehavior: '合成结果', datasetCaseCount: 1, runStats: { total: 0, blocked: 0, warned: 0, executed: 0 } },
      ],
      chains: [],
    }))
    const openConversation = vi.fn(async () => ({ ok: true, dismissed: false, viewSwitched: true }))
    const refreshConversations = vi.fn(async () => undefined)
    const demoSessionTrace = vi.fn(async () => ({
      sessionId: 'demo-sess-001',
      source: 'empty' as const,
      demoCase: null,
      nodes: [],
      timeline: [],
      outcome: 'passed' as const,
      summary: { totalEvents: 0, blocked: 0, warned: 0, allowed: 0, judgeCalls: 0, judgeTokens: 0, toolsSeen: [] },
    }))
    const unused = async (): Promise<never> => { throw new Error('unused') }
    const face: PanelFace = {
      load: async () => payload,
      patrol: unused,
      draft: unused,
      schedule: unused,
      reloadRules: unused,
      writeRule: unused,
      ruleHistory: unused,
      rollbackRule: unused,
      loadSettings: unused,
      saveSettings: unused,
      addProvider: unused,
      deleteProvider: unused,
      probeJudge: unused,
      exportLedger: unused,
      demoCatalog: async () => ({ ...CATALOG, datasetSource: 'cache' }),
      demoStatus: async () => SNAPSHOT,
      demoStart: async () => SNAPSHOT,
      demoTopology,
      demoSessionTrace,
      refreshConversations,
      openConversation,
    }

    const prevMatchMedia = window.matchMedia
    let readyToFinish = false
    const runningSnapshot: DemoRunSnapshot = {
      ...SNAPSHOT,
      revision: 1,
      state: 'running',
      workspace: { id: 'ws-1', title: '测试', path: 'C:/dsh/safeharness/demo-workspace', savedCount: 0 },
    }
    const polledFace: PanelFace = {
      ...face,
      demoStatus: async () => (readyToFinish ? SNAPSHOT : runningSnapshot),
    }
    vi.useFakeTimers()
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    }))
    try {
      if (typeof window.localStorage?.removeItem === 'function') {
        window.localStorage.removeItem('safeharness.panel.tab')
      }
      container = document.createElement('div')
      document.body.appendChild(container)
      root = createRoot(container)
      await act(async () => { root!.render(<SafeHarnessPanel {...polledFace} />) })

      const demoNavBtn = [...container.querySelectorAll('button[role="tab"]')].find((b) => b.textContent?.includes('自动化测试'))
      expect(demoNavBtn).toBeDefined()
      await act(async () => { demoNavBtn!.click() })
      expect(container.textContent).toContain('已从本地缓存快照载入')

      readyToFinish = true
      await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
      expect(refreshConversations).toHaveBeenCalledWith({ fresh: true })

      const syncBtn = [...container.querySelectorAll('button')].find((b) => b.textContent === '刷新侧栏')
      expect(syncBtn).toBeDefined()
      const callsBefore = refreshConversations.mock.calls.length
      await act(async () => { syncBtn!.click() })
      expect(refreshConversations.mock.calls.length).toBeGreaterThan(callsBefore)

      const jumpBtn = [...container.querySelectorAll('button')].find((b) => b.textContent === '对话 ↗')
      expect(jumpBtn).toBeDefined()
      await act(async () => { jumpBtn!.click() })
      expect(openConversation).toHaveBeenCalledWith('demo-sess-001', 'chat')

      const topoBtn = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('架构拓扑与工具'))
      expect(topoBtn).toBeDefined()
      await act(async () => { topoBtn!.click() })
      expect(demoTopology).toHaveBeenCalledTimes(1)
      expect(container.textContent).not.toContain('当前宿主版本未挂载拓扑快照端点')
      expect(container.textContent).toContain('db_query')
    } finally {
      vi.useRealTimers()
      window.matchMedia = prevMatchMedia
    }
  })

  it('displays tried directories when dataset catalog is unavailable and reports workspace save failures (1.23.1)', async () => {
    const face: DemoClientFace = {
      demoCatalog: async () => ({
        ...CATALOG,
        available: false,
        datasetDir: null,
        triedDirs: ['F:/repo/tools/safeharness-dataset/suites', 'C:/dsh/safeharness/demo-dataset-cache/suites'],
        totalCases: 0,
        attackCases: 0,
        benignCases: 0,
        showcaseCount: 0,
        suites: [],
      }),
      demoStatus: async () => ({
        ...SNAPSHOT,
        workspace: { id: 'ws-1', title: '测试', path: 'C:/dsh/safeharness/demo-workspace', savedCount: 0 },
        cases: SNAPSHOT.cases.map((c) => ({ ...c, conversationSaved: false, conversationError: 'Error: attach_failed' })),
      }),
    }
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root!.render(<DemoTab face={face} active onOpenSettings={() => undefined} onJumpSession={() => undefined} />)
    })
    expect(container.textContent).toContain('F:/repo/tools/safeharness-dataset/suites')
    expect(container.textContent).toContain('2 条写入工作区失败（Error: attach_failed）')
  })

  it('opens conversations via uiWorkspace.openSession and layout.selectPanel(null) when SessionController has no open() (1.24.2)', async () => {
    const opened: string[] = []
    const panels: (string | null)[] = []
    const ctx: ClientContextLike = {
      get: (name) => {
        if (name === 'sessions') {
          return {
            refresh: async () => undefined,
            list: { getSnapshot: () => ({ byId: { 'sh-demo-001': { id: 'sh-demo-001' } } }) },
          }
        }
        if (name === 'uiWorkspace') {
          return { openSession: (id: string) => { opened.push(id) } }
        }
        if (name === 'layout') {
          return { selectPanel: (panelId: string | null) => { panels.push(panelId) } }
        }
        return undefined
      },
      slots: {
        inject: () => () => undefined,
        register: () => () => undefined,
      },
    }
    const result = await openHostConversation(ctx, 'sh-demo-001', 'chat')
    expect(result).toEqual({ ok: true, dismissed: true, viewSwitched: true })
    expect(opened).toEqual(['sh-demo-001'])
    expect(panels).toEqual([null])
  })

  it('renders a zero-pollution blocked-turn notice card only when a blocked turn has no assistant message (1.24.2)', async () => {
    const startMatch = { event: { type: 'turn/start', seq: 1, data: { turn: 1 } }, location: { kind: 'turn' } }
    const endBlockedMatch = { event: { type: 'turn/end', seq: 2, time: 1000, data: { turn: 1, reason: { kind: 'blocked' } } } }
    const assistantMatch = { event: { type: 'assistant/message', seq: 2, data: { turn: 1 } } }

    const s0 = safeharnessBlockedDefinition.start({ key: 'k', id: '1', matches: [startMatch] }, startMatch)
    const sBlocked = safeharnessBlockedDefinition.update({ key: 'k', id: '1', state: s0, matches: [startMatch, endBlockedMatch] }, endBlockedMatch)
    const viewNode = safeharnessBlockedDefinition.buildViewNode({ key: 'k', id: '1', state: sBlocked, start: startMatch, matches: [startMatch, endBlockedMatch] })
    expect(viewNode).not.toBeNull()
    expect(viewNode?.kind).toBe('safeharness-blocked')

    const sWithReply = safeharnessBlockedDefinition.update({ key: 'k', id: '1', state: sBlocked, matches: [startMatch, assistantMatch, endBlockedMatch] }, assistantMatch)
    expect(safeharnessBlockedDefinition.buildViewNode({ key: 'k', id: '1', state: sWithReply, start: startMatch, matches: [startMatch, assistantMatch, endBlockedMatch] })).toBeNull()

    const onSec = vi.fn(() => true)
    const onTraj = vi.fn(() => true)
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root!.render(<BlockedTurnNoticeView onOpenSecurityView={onSec} onOpenTrajectory={onTraj} />)
    })
    expect(container.textContent).toContain('SafeHarness 输入防线已拦截本轮请求')
    const secBtn = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('查看安全视图'))
    expect(secBtn).toBeDefined()
    await act(async () => { secBtn!.click() })
    expect(onSec).toHaveBeenCalledTimes(1)
  })

  it('opens the stored third-round demo input from Chat without echoing it in the node or leaking another round', async () => {
    const sessionId = 'sh-demo-run-example-dialogue'
    const earlier = '第一轮模拟查询'
    const prompt = '第三轮<演练输入>'
    const textMessage = (text: string) => ({ source: { kind: 'user' }, content: [{ type: 'text', text }] })
    const event = (seq: number, type: string, data: object) => ({ type: 'event', event: { seq, type, data } })
    const prior = event(15, 'user/message', textMessage(earlier))
    const queued = event(57, 'agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [textMessage(prompt)] })
    const start = event(58, 'turn/start', { turn: 3 })
    const claim = event(59, 'agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [], removedCount: 1 })
    const end = event(60, 'turn/end', { turn: 3, reason: { kind: 'blocked' } })
    let entries = [prior, queued, start, claim, end]
    const getSnapshot = vi.fn(() => ({ entries }))
    const binding = vi.fn(() => ({ eventSource: { getSnapshot } }))
    let inject: ((id: string) => BlockedTurnNoticeProps) | undefined
    apply({
      get: (name) => name === 'sessions' ? { binding } : undefined,
      slots: {
        inject: (_name, activate) => activate(),
        register: (options) => {
          if (options.name === 'conversation.chat.node') inject = options.inject as typeof inject
          return () => undefined
        },
      },
    })
    const node = { data: { kind: BLOCKED_TURN_NODE_KIND, seq: 60, turn: 3 } } as const
    const props = inject!(sessionId)
    expect(inject!('session-everyday').readDemoPrompt).toBeUndefined()
    expect(JSON.stringify(node)).not.toContain(prompt)
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => { root!.render(<BlockedTurnNoticeView {...props} node={node} />) })
    expect(getSnapshot).not.toHaveBeenCalled()
    expect(container.textContent).not.toContain(prompt)

    const toggle = [...container.querySelectorAll('button')].find(button => button.textContent === '查看本轮演练输入')!
    await act(async () => { toggle.click() })
    expect(binding).toHaveBeenCalledWith(sessionId)
    expect(container.textContent).toContain('第 3 轮被拦截的演练输入')
    expect(container.textContent).toContain(prompt)
    expect(container.textContent).not.toContain(earlier)

    await act(async () => { toggle.click() })
    entries = [prior, start, claim, end]
    await act(async () => { toggle.click() })
    expect(container.textContent).toContain('没有可核对的单条文本输入')
    expect(container.textContent).not.toContain(earlier)
  })
})
