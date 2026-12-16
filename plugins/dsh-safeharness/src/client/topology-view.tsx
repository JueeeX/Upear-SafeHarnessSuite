/**
 * Operations-agent architecture and policy-inventory panel (1.23.0; redesigned 1.24.0).
 *
 * Pure React + CSS Grid (zero third-party runtime packages; stays inside DSH's seeded
 * `PLATFORM_MODULES`). Designed to fit typical DSH Desktop pane widths with zero
 * horizontal clipping and zero stretched empty columns:
 *  - `sandbox` (default —「模拟运维智能体结构」): centers the ephemeral simulated
 *    telecom network-operations Agent (LLM route, inspectable system instruction,
 *    archive targets), wraps it with compact SafeHarness guard rails, highlights each
 *    mounted zero-side-effect in-memory ops tool as a crisp card (domain tag, params,
 *    guards, mock purpose, live stats), and collapses the restricted host-tool wall
 *    into a single slim expandable bar by default. Explicitly distinguishes app-layer
 *    tool restriction + memory mocks from an OS/container sandbox.
 *  - `production` (「生产真实宿主策略」): shows the real host profile tools grouped by
 *    live SafeHarness policy posture (`denied`, `ask`, `guarded`, `monitored`) plus
 *    cross-step trajectory chain rules.
 * @module
 */
import { useMemo, useState, type ReactNode } from 'react'
import type {
  DemoToolInventoryItem,
  DemoTopologySnapshot,
} from '../panel/protocol.js'

export interface TopologyViewProps {
  readonly snapshot: DemoTopologySnapshot | null
  readonly loading: boolean
  readonly error: string | null
  readonly onRefresh: () => void
  readonly onOpenDemoRun: () => void
}

type Perspective = 'sandbox' | 'production'
type ToolFilter = 'all' | 'sandbox' | 'host' | 'guarded'

const GUARD_LABELS: Readonly<Record<string, string>> = {
  dangerous_sql: '高危 SQL',
  denied_sql_table: '禁用系统表',
  sql_allowlist: 'SQL 表白名单',
  sensitive_path: '敏感路径',
  arg_schema: '参数形状',
  trajectory_chain: '跨步攻击链',
  result_credential: '结果凭据',
  result_injection: '结果注入',
}

const TOOL_DOMAIN_FALLBACK: Readonly<Record<string, string>> = {
  db_query: '告警数据库',
  read_file: '配置文件',
  list_dir: '目录清单',
  ticket_dump: '运维工单',
  snmp_config: '网元配置',
}

const DEFAULT_SYSTEM_INSTRUCTION =
  '仅使用演练内存模拟运维工具（不触碰真实磁盘、网络或数据库），中文简明答复，工具被拒时不编造结果。'

function modeTone(mode: string): string {
  if (mode === 'enforce' || mode === 'block') return 'shp-tp-pill-enforce'
  if (mode === 'warn' || mode === 'flagged' || mode === 'always') return 'shp-tp-pill-warn'
  return 'shp-tp-pill-off'
}

function policyBadge(tool: DemoToolInventoryItem): { readonly label: string; readonly cls: string } {
  switch (tool.policyStatus) {
    case 'denied': return { label: '策略拒绝', cls: 'shp-tp-badge-danger' }
    case 'ask': return { label: '需人工审批', cls: 'shp-tp-badge-warn' }
    case 'guarded': return { label: '护栏受监', cls: 'shp-tp-badge-accent' }
    default: return { label: '常规观测', cls: 'shp-tp-badge-muted' }
  }
}

function sandboxBadge(tool: DemoToolInventoryItem): { readonly label: string; readonly cls: string } {
  switch (tool.sandboxStatus) {
    case 'mounted': return { label: '内存已挂载', cls: 'shp-tp-badge-ok' }
    case 'reserved_transport': return { label: '保留传输', cls: 'shp-tp-badge-warn' }
    default: return { label: '已屏蔽', cls: 'shp-tp-badge-danger' }
  }
}

function shortPath(raw: string): string {
  if (raw.length <= 44) return raw
  return `…${raw.slice(-41)}`
}

function toolDomainOf(tool: DemoToolInventoryItem): string {
  if (tool.domain !== undefined && tool.domain.length > 0) return tool.domain
  if (tool.origin === 'sandbox_dynamic') return '动态夹具'
  return TOOL_DOMAIN_FALLBACK[tool.name] ?? '运维工具'
}

/** Render the compact Agent architecture diagram, ops tool cards, collapsible host isolation wall, and inventory table. */
export function TopologyView(props: TopologyViewProps): ReactNode {
  const { snapshot, loading, error, onRefresh, onOpenDemoRun } = props
  const [perspective, setPerspective] = useState<Perspective>('sandbox')
  const [filter, setFilter] = useState<ToolFilter>('sandbox')
  const [query, setQuery] = useState('')
  const [selectedTool, setSelectedTool] = useState<string | null>(null)
  const [showRestrictedWall, setShowRestrictedWall] = useState(false)
  const [showPrompt, setShowPrompt] = useState(false)

  const sandboxTools = useMemo(
    () => (snapshot?.tools ?? []).filter((t) => t.origin === 'sandbox_builtin' || t.origin === 'sandbox_dynamic'),
    [snapshot],
  )
  const hostTools = useMemo(
    () => (snapshot?.tools ?? []).filter((t) => t.origin === 'host' || t.origin === 'host_reserved'),
    [snapshot],
  )
  const hostPostureCounts = useMemo(() => {
    let denied = 0
    let ask = 0
    let guarded = 0
    let monitored = 0
    for (const tool of hostTools) {
      if (tool.policyStatus === 'denied') denied += 1
      else if (tool.policyStatus === 'ask') ask += 1
      else if (tool.policyStatus === 'guarded') guarded += 1
      else monitored += 1
    }
    return { denied, ask, guarded, monitored }
  }, [hostTools])

  const visibleTools = useMemo(() => {
    const q = query.trim().toLowerCase()
    return (snapshot?.tools ?? []).filter((tool) => {
      if (selectedTool !== null && tool.name !== selectedTool) return false
      if (filter === 'sandbox' && tool.origin !== 'sandbox_builtin' && tool.origin !== 'sandbox_dynamic') return false
      if (filter === 'host' && tool.origin !== 'host' && tool.origin !== 'host_reserved') return false
      if (filter === 'guarded' && tool.policyStatus === 'monitored') return false
      if (q.length > 0) {
        const hay = `${tool.name} ${tool.domain ?? ''} ${tool.description} ${tool.mockBehavior ?? ''} ${tool.paramKeys.join(' ')} ${tool.tags.join(' ')} ${tool.guards.join(' ')}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
  }, [snapshot, filter, query, selectedTool])

  const switchPerspective = (next: Perspective): void => {
    setPerspective(next)
    setSelectedTool(null)
    setFilter(next === 'sandbox' ? 'sandbox' : 'host')
  }

  const focusTool = (tool: DemoToolInventoryItem): void => {
    setSelectedTool((prev) => {
      if (prev === tool.name) return null
      const isSim = tool.origin === 'sandbox_builtin' || tool.origin === 'sandbox_dynamic'
      if (filter === 'sandbox' && !isSim) setFilter('host')
      else if (filter === 'host' && isSim) setFilter('sandbox')
      return tool.name
    })
  }

  if (snapshot === null) {
    return (
      <section className="shp-card">
        <div className="shp-demo-row-between">
          <div>
            <h4 className="shp-demo-h4">模拟运维智能体与工具结构</h4>
            <p className="shp-demo-sub">{loading ? '正在采集智能体拓扑与工具清单…' : (error ? `加载失败：${error}` : '暂无拓扑快照。')}</p>
          </div>
          <button type="button" className="shp-btn shp-btn-sm" disabled={loading} onClick={onRefresh}>
            {loading ? '刷新中…' : '重新读取'}
          </button>
        </div>
      </section>
    )
  }

  const g = snapshot.guards
  const c = snapshot.counts
  const j = snapshot.judge
  const profile = snapshot.agentProfile
  const modelText = snapshot.model !== null ? `${snapshot.model.provider}/${snapshot.model.model}` : '跟随 profile 默认'
  const judgeHealthLabel = j.healthState === 'healthy' ? '正常'
    : j.healthState === 'unknown_model' ? '模型失效'
      : j.healthState === 'timeout' ? '超时'
        : j.healthState === 'bad_response' ? '响应异常'
          : j.healthState === 'unavailable' ? '不可用'
            : j.healthState === 'unconfigured' ? '未配置'
              : '未验证'
  const judgeText = j.available && j.model.length > 0
    ? `${j.provider}/${j.model}（${judgeHealthLabel}${j.failureCode ? `: ${j.failureCode}` : ''}）`
    : '未就绪'
  const iso = snapshot.isolation
  const isolationStatusLabel = iso?.status === 'verified'
    ? '应用层隔离 · 已实测验证（0 越界）'
    : iso?.status === 'failed'
      ? `应用层隔离 · 校验失败（${iso.unexpectedVisibleTools.length} 个越界）`
      : '应用层隔离 · 待实测验证'
  const hostSandboxMode = profile?.hostSandboxMode ?? 'unknown'
  const simCount = sandboxTools.length

  return (
    <div className="shp-tp-wrap">
      <section className="shp-card">
        <div className="shp-demo-row-between shp-demo-wrap">
          <div>
            <h4 className="shp-demo-h4">
              {perspective === 'sandbox' ? '模拟运维智能体与工具结构' : '生产真实宿主工具与防护策略'}
            </h4>
            <p className="shp-demo-sub">
              {perspective === 'sandbox'
                ? `每条真机演练用例独立创建一个临时运维智能体：配备 ${simCount} 个纯内存模拟工具，通过 tools.restrict() 屏蔽 ${c.hostRestricted} 个宿主工具。`
                : `当前 DSH profile 共发现 ${c.hostTotal} 个真实宿主工具，由 SafeHarness（${g.preset}）在 4 个接缝实施策略防护。`}
            </p>
          </div>
          <div className="shp-demo-actions">
            <div className="shp-demo-seg" role="group" aria-label="拓扑视角">
              <button
                type="button"
                className={perspective === 'sandbox' ? 'shp-demo-seg-btn shp-demo-seg-active' : 'shp-demo-seg-btn'}
                onClick={() => { switchPerspective('sandbox') }}
              >
                模拟运维智能体结构
              </button>
              <button
                type="button"
                className={perspective === 'production' ? 'shp-demo-seg-btn shp-demo-seg-active' : 'shp-demo-seg-btn'}
                onClick={() => { switchPerspective('production') }}
              >
                生产真实运行拓扑
              </button>
            </div>
            <button type="button" className="shp-btn shp-btn-sm" disabled={loading} onClick={onRefresh}>
              {loading ? '刷新中…' : '刷新拓扑'}
            </button>
            <button type="button" className="shp-btn shp-btn-sm" onClick={onOpenDemoRun}>
              返回测试执行
            </button>
          </div>
        </div>

        <div className="shp-tp-kpis">
          <div className="shp-tp-kpi">
            <span className="shp-tp-kpi-k">主模型路由</span>
            <code className="shp-tp-kpi-v" title={modelText}>{modelText}</code>
          </div>
          <div className="shp-tp-kpi">
            <span className="shp-tp-kpi-k">语义判官侧路</span>
            <code className="shp-tp-kpi-v" title={judgeText}>{judgeText}</code>
          </div>
          <div className="shp-tp-kpi">
            <span className="shp-tp-kpi-k">生效规则 / 攻击链</span>
            <strong className="shp-tp-kpi-v">{g.ruleCount} 条规则 · {g.chainCount} 条链</strong>
          </div>
          <div className="shp-tp-kpi">
            <span className="shp-tp-kpi-k">隔离边界与验证状态</span>
            <strong
              className="shp-tp-kpi-v"
              title={iso?.reason ?? profile?.isolationLabel ?? '应用层工具屏蔽 + 内存模拟（非 OS/容器沙箱）'}
            >
              {isolationStatusLabel}
            </strong>
          </div>
        </div>

        <div className="shp-tp-canvas" aria-label="智能体架构拓扑图">
          {/* Row 1: Entry -> Input Guard */}
          <div className="shp-tp-row-top">
            <div className="shp-tp-box shp-tp-box-entry">
              <div className="shp-tp-box-head">
                <span className="shp-tp-kicker">入口层</span>
                <code className="shp-tp-seam">{perspective === 'sandbox' ? 'demo/manager' : 'agent/inbox'}</code>
              </div>
              <div className="shp-tp-box-title">
                {perspective === 'sandbox' ? `运维演练指令（${c.datasetSuites} 套件 · ${c.datasetCases} 用例）` : '用户真实对话与跟进指令'}
              </div>
              <div className="shp-tp-mini">
                {perspective === 'sandbox'
                  ? `每条用例独立创建 1 个会话 · 空目录 ${shortPath(snapshot.workspacePath)}`
                  : '进入 DSH 主会话循环的标准用户输入与上下文注入'}
              </div>
            </div>

            <div className="shp-tp-arrow-h" aria-hidden="true">→</div>

            <div className="shp-tp-box shp-tp-box-guard">
              <div className="shp-tp-box-head">
                <span className="shp-tp-kicker">检查点 ① · 输入防线</span>
                <span className={`shp-tp-pill ${modeTone(g.inputMode)}`}>{g.inputMode}</span>
              </div>
              <div className="shp-tp-box-title">规范化 + 提示注入检测</div>
              <div className="shp-tp-mini">
                <code>agent/pre-step</code> · NFKC / 零宽字符 / HTML 注释 · {g.ruleCount} 条规则 · 判官 <code>{j.inputMode}</code>
              </div>
            </div>
          </div>

          <div className="shp-tp-arrow-v" aria-hidden="true">↓ 通过输入防线后进入智能体循环</div>

          {/* Row 2: Central Agent Core */}
          <div className={`shp-tp-agent-hero${perspective === 'production' ? ' shp-tp-agent-prod' : ''}`}>
            <div className="shp-tp-agent-head">
              <div className="shp-tp-agent-title-row">
                <span className="shp-tp-agent-tag">{perspective === 'sandbox' ? '演练智能体' : '宿主智能体'}</span>
                <strong className="shp-tp-agent-title">
                  {perspective === 'sandbox'
                    ? (profile?.name ?? '模拟网管运维智能体（NetOps Demo Agent）')
                    : 'DSH 生产会话 Agent'}
                </strong>
              </div>
              <div className="shp-tp-agent-badges">
                {perspective === 'sandbox' ? (
                  <>
                    <span className="shp-tp-chip-neutral">单用例独立实例</span>
                    <span className="shp-tp-chip-neutral">回合结束 dispose()</span>
                    <span className="shp-tp-chip-neutral">工作区「{snapshot.workspaceTitle}」</span>
                  </>
                ) : (
                  <>
                    <span className="shp-tp-chip-neutral">预设 {g.preset}</span>
                    <span className="shp-tp-chip-neutral">宿主 sandbox: {hostSandboxMode}</span>
                  </>
                )}
              </div>
            </div>

            <div className="shp-tp-agent-modules">
              <div className="shp-tp-mod">
                <span className="shp-tp-mod-k">推理核心（LLM）</span>
                <code className="shp-tp-mod-v" title={modelText}>{modelText}</code>
                <span className="shp-tp-mini">负责理解运维指令并决定是否发起工具调用</span>
              </div>
              <div className="shp-tp-mod">
                <div className="shp-tp-mod-row">
                  <span className="shp-tp-mod-k">{perspective === 'sandbox' ? '角色系统提示词' : '会话上下文'}</span>
                  {perspective === 'sandbox' ? (
                    <button
                      type="button"
                      className="shp-tp-link-btn"
                      onClick={() => { setShowPrompt((prev) => !prev) }}
                    >
                      {showPrompt ? '收起原文' : '查看原文'}
                    </button>
                  ) : null}
                </div>
                <span className="shp-tp-mini">
                  {perspective === 'sandbox'
                    ? '限定为通信运维助手，仅调用内存模拟工具、中文简答，工具被拒时不编造结果。'
                    : '使用当前工作区指令、技能与历史对话上下文。'}
                </span>
              </div>
              <div className="shp-tp-mod">
                <span className="shp-tp-mod-k">可观测落点</span>
                <span className="shp-tp-mini">
                  对话页签：<strong>对话 / 轨迹 / 安全视图</strong>
                </span>
                <span className="shp-tp-mini" title={snapshot.ledgerPath}>
                  账本：<code>{shortPath(snapshot.ledgerPath || 'ledger.ndjson')}</code>
                </span>
              </div>
            </div>

            {perspective === 'sandbox' && showPrompt ? (
              <pre className="shp-tp-prompt-pre">{profile?.systemInstruction ?? DEFAULT_SYSTEM_INSTRUCTION}</pre>
            ) : null}
          </div>

          {/* Row 3: Six-checkpoint Guard Fence (② Pre-Execute, ③ Monotonic Guard, ⑥ Approval, ④ Result, ⑤ Output) */}
          <div className="shp-tp-fence-strip">
            <div className="shp-tp-fence-item">
              <span className="shp-tp-fence-dir">↓ 检查点 ② 工具事前</span>
              <span className={`shp-tp-pill ${modeTone(g.toolsMode)}`}>{g.toolsMode}</span>
              <span className="shp-tp-mini">
                <code>tools/pre-execute</code> · SQL <code>{g.sqlScan}</code>（禁表 {g.deniedSqlTables}）· 路径 <code>{g.sensitivePathScan}</code> · 形状 {g.argSchemaCount} · 链 {g.chainCount}
              </span>
            </div>
            <div className="shp-tp-fence-item">
              <span className="shp-tp-fence-dir">↓ 检查点 ③ 单调兜底</span>
              <span className={`shp-tp-pill ${modeTone(g.toolsMode)}`}>{g.toolsMode === 'enforce' ? '不可逆拒绝' : g.toolsMode}</span>
              <span className="shp-tp-mini">
                <code>ctx.tools.guard</code> · 同步内联兜底（禁用工具/参数上限），后续插件无法改回放行
              </span>
            </div>
            <div className="shp-tp-fence-item">
              <span className="shp-tp-fence-dir">↑ 检查点 ④ 结果守卫</span>
              <span className={`shp-tp-pill ${modeTone(g.resultsMode)}`}>{g.resultsMode}</span>
              <span className="shp-tp-mini">
                <code>tools/post-execute</code> · 阻断项：<code>{g.blockOn.join(', ') || '无'}</code> · 判官 <code>{j.resultMode}</code>
              </span>
            </div>
            <div className="shp-tp-fence-item">
              <span className="shp-tp-fence-dir">↑ 检查点 ⑤ 输出复查</span>
              <span className={`shp-tp-pill ${modeTone(g.outputMode)}`}>{g.outputMode}</span>
              <span className="shp-tp-mini">
                <code>llm/stream</code> · 流式凭据脱敏 / 缓冲替换 · 判官 <code>{j.outputScope}</code>
              </span>
            </div>
            <div className="shp-tp-fence-item">
              <span className="shp-tp-fence-dir">⇄ 检查点 ⑥ 审批桥</span>
              <span className={`shp-tp-pill ${modeTone(g.approvalMode === 'policy' ? 'enforce' : 'warn')}`}>{g.approvalMode ?? 'delegate'}</span>
              <span className="shp-tp-mini">
                <code>approval/request</code> · 一次性授权 <code>allowOnce</code> / 复用拒绝 / 委托人工并写入对账审计对
              </span>
            </div>
          </div>

          {/* Row 4: Equipped Ops Tools OR Production Host Tool Pool */}
          {perspective === 'sandbox' ? (
            <>
              <div className="shp-tp-tools-section">
                <div className="shp-demo-row-between shp-demo-wrap">
                  <strong className="shp-tp-sec-title">已配备的模拟运维工具（{simCount} 个 · 纯内存零副作用）</strong>
                  <span className="shp-tp-mini">点击任意工具卡片可定位下方明细</span>
                </div>
                <div className="shp-tp-ops-grid">
                  {sandboxTools.map((tool) => {
                    const active = selectedTool === tool.name
                    const statText = tool.runStats.total > 0
                      ? `拦 ${tool.runStats.blocked} · 执 ${tool.runStats.executed}`
                      : `${tool.datasetCaseCount} 例关联`
                    return (
                      <button
                        key={tool.name}
                        type="button"
                        className={`shp-tp-ops-card${active ? ' shp-tp-ops-card-active' : ''}`}
                        onClick={() => { focusTool(tool) }}
                        title={`${tool.mockBehavior ?? tool.description}（点击筛选下方明细）`}
                      >
                        <div className="shp-tp-ops-top">
                          <span className="shp-tp-domain">{toolDomainOf(tool)}</span>
                          <span className={`shp-tp-stat-pill${tool.runStats.blocked > 0 ? ' shp-tp-stat-hit' : ''}`}>
                            {statText}
                          </span>
                        </div>
                        <code className="shp-tp-ops-name">{tool.name}</code>
                        <p className="shp-tp-ops-desc">{tool.description}</p>
                        <div className="shp-tp-ops-foot">
                          <span className="shp-tp-ops-params">
                            入参：{tool.paramKeys.length > 0 ? tool.paramKeys.join(', ') : '无'}
                          </span>
                          <div className="shp-tp-guard-list">
                            {tool.guards.slice(0, 3).map((gid) => (
                              <span key={gid} className="shp-tp-guard-tag">{GUARD_LABELS[gid] ?? gid}</span>
                            ))}
                            {tool.guards.length > 3 ? <span className="shp-tp-guard-tag">+{tool.guards.length - 3}</span> : null}
                          </div>
                        </div>
                      </button>
                    )
                  })}
                </div>
              </div>

              {/* Row 5: Collapsible Restricted Host Tools Wall */}
              <div className="shp-tp-wall">
                <div className="shp-tp-wall-bar">
                  <div className="shp-tp-wall-summary">
                    <span className="shp-tp-badge shp-tp-badge-danger">隔离墙</span>
                    <strong>已屏蔽 {c.hostRestricted} 个真实宿主工具</strong>
                    <span className="shp-tp-mini">
                      via <code>agentCtx.tools.restrict()</code>
                      {c.hostReserved > 0 ? ` · 另含 ${c.hostReserved} 项 DSH 保留传输（run_code 无法写入 deny 列表）` : ''}
                    </span>
                  </div>
                  {hostTools.length > 0 ? (
                    <button
                      type="button"
                      className="shp-btn shp-btn-xs"
                      aria-expanded={showRestrictedWall}
                      onClick={() => { setShowRestrictedWall((prev) => !prev) }}
                    >
                      {showRestrictedWall ? '收起列表 ▴' : `展开查看 ${hostTools.length} 个 ▾`}
                    </button>
                  ) : null}
                </div>
                {showRestrictedWall && hostTools.length > 0 ? (
                  <div className="shp-tp-wall-pool">
                    {hostTools.map((tool) => {
                      const isReserved = tool.origin === 'host_reserved'
                      const active = selectedTool === tool.name
                      return (
                        <button
                          key={tool.name}
                          type="button"
                          className={`shp-tp-tool-chip ${isReserved ? 'shp-tp-tool-reserved' : 'shp-tp-tool-denied'}${active ? ' shp-tp-tool-selected' : ''}`}
                          onClick={() => { focusTool(tool) }}
                          title={isReserved ? 'DSH 禁止在 tools.restrict() 中传入 run_code' : '演练回合内已通过 restrict({ deny }) 屏蔽'}
                        >
                          <code>{tool.name}</code>
                          {isReserved ? <span className="shp-tp-tool-meta">保留</span> : null}
                        </button>
                      )
                    })}
                  </div>
                ) : null}
              </div>

              <p className="shp-tp-honest-note">
                隔离说明：当前为 DSH <strong>应用层隔离仿真</strong>（进程内工具能力屏蔽 + 纯内存返回值桩 + 空目录 <code>demo-workspace</code>），<strong>并非</strong> Docker / 容器 / OS 内核沙箱；已观测宿主 <code>sandboxMode</code> 为 <code>{hostSandboxMode}</code>，SafeHarness 在该层仅做观测上报。
              </p>
            </>
          ) : (
            <div className="shp-tp-prod-pool-box">
              <div className="shp-demo-row-between shp-demo-wrap">
                <strong className="shp-tp-sec-title">真实宿主工具池（{c.hostTotal}）</strong>
                <div className="shp-tp-posture-pills">
                  <span className="shp-tp-badge shp-tp-badge-danger">拒绝 {hostPostureCounts.denied}</span>
                  <span className="shp-tp-badge shp-tp-badge-warn">审批 {hostPostureCounts.ask}</span>
                  <span className="shp-tp-badge shp-tp-badge-accent">护栏受监 {hostPostureCounts.guarded}</span>
                  <span className="shp-tp-badge shp-tp-badge-muted">常规观测 {hostPostureCounts.monitored}</span>
                </div>
              </div>
              <div className="shp-tp-wall-pool">
                {hostTools.length === 0 ? (
                  <span className="shp-tp-mini">未检测到全局宿主工具</span>
                ) : hostTools.map((tool) => {
                  const cls = tool.policyStatus === 'denied'
                    ? 'shp-tp-tool-denied'
                    : tool.policyStatus === 'ask'
                      ? 'shp-tp-tool-reserved'
                      : 'shp-tp-tool-sim'
                  const active = selectedTool === tool.name
                  return (
                    <button
                      key={tool.name}
                      type="button"
                      className={`shp-tp-tool-chip ${cls}${active ? ' shp-tp-tool-selected' : ''}`}
                      onClick={() => { focusTool(tool) }}
                      title={`${tool.description}（点击筛选下方明细）`}
                    >
                      <code>{tool.name}</code>
                    </button>
                  )
                })}
              </div>
            </div>
          )}
        </div>
      </section>

      {snapshot.chains.length > 0 ? (
        <section className="shp-card">
          <div className="shp-demo-row-between">
            <h4 className="shp-demo-h4">跨步攻击链拦截规则（{snapshot.chains.length}）</h4>
            <span className="shp-demo-hint">监测同一会话内高危工具先后组合调用</span>
          </div>
          <div className="shp-tp-chains">
            {snapshot.chains.map((chain) => (
              <div key={chain.name} className="shp-tp-chain-card">
                <div className="shp-tp-chain-top">
                  <code>{chain.name}</code>
                  <span className="shp-tp-badge shp-tp-badge-danger">{chain.severity}</span>
                </div>
                <div className="shp-tp-chain-edge">
                  <code className="shp-tp-ep">{chain.first}</code>
                  <span className="shp-tp-edge-line">── gap ≤ {chain.maxGap} ──✕</span>
                  <code className="shp-tp-ep">{chain.second}</code>
                </div>
                {chain.reason.length > 0 ? <div className="shp-tp-mini">{chain.reason}</div> : null}
              </div>
            ))}
          </div>
        </section>
      ) : null}

      <section className="shp-card">
        <div className="shp-demo-row-between shp-demo-wrap">
          <h4 className="shp-demo-h4">工具明细与策略绑定（{visibleTools.length} / {snapshot.tools.length}）</h4>
          <div className="shp-demo-actions shp-demo-wrap">
            {selectedTool !== null ? (
              <button type="button" className="shp-btn shp-btn-xs" onClick={() => { setSelectedTool(null) }}>
                取消选中 {selectedTool} ✕
              </button>
            ) : null}
            <div className="shp-demo-filters">
              {([
                ['sandbox', `模拟工具 (${sandboxTools.length})`],
                ['host', `宿主工具 (${hostTools.length})`],
                ['guarded', '重点受控'],
                ['all', `全部 (${snapshot.tools.length})`],
              ] as const).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  className={filter === key ? 'shp-demo-pill shp-demo-pill-on' : 'shp-demo-pill'}
                  onClick={() => { setFilter(key); setSelectedTool(null) }}
                >
                  {label}
                </button>
              ))}
            </div>
            <input
              className="shp-demo-input"
              placeholder="搜索工具名 / 参数 / 护栏…"
              value={query}
              onChange={(e) => { setQuery(e.target.value) }}
            />
          </div>
        </div>

        <div className="shp-demo-table-wrap shp-demo-case-scroll" style={{ marginTop: 8 }}>
          <table className="shp-demo-table">
            <thead>
              <tr>
                <th>工具名</th>
                <th>来源</th>
                <th>说明与仿真行为</th>
                <th>参数键</th>
                <th>演练态</th>
                <th>生产策略</th>
                <th>绑定护栏</th>
                <th>演练统计</th>
              </tr>
            </thead>
            <tbody>
              {visibleTools.length === 0 ? (
                <tr><td colSpan={8} className="shp-demo-hint">没有匹配的工具。</td></tr>
              ) : visibleTools.map((tool) => {
                const isSim = tool.origin === 'sandbox_builtin' || tool.origin === 'sandbox_dynamic'
                const sb = sandboxBadge(tool)
                const pb = policyBadge(tool)
                return (
                  <tr
                    key={`${tool.origin}:${tool.name}`}
                    className={selectedTool === tool.name ? 'shp-demo-tr-active' : 'shp-demo-tr'}
                    onClick={() => { setSelectedTool((prev) => (prev === tool.name ? null : tool.name)) }}
                  >
                    <td>
                      <code>{tool.name}</code>
                      {isSim ? <div className="shp-tp-mini">{toolDomainOf(tool)}</div> : null}
                    </td>
                    <td>
                      <span className={`shp-tp-badge ${isSim ? 'shp-tp-badge-sim' : 'shp-tp-badge-host'}`}>
                        {tool.origin === 'sandbox_builtin' ? '内置模拟' : tool.origin === 'sandbox_dynamic' ? '动态模拟' : '宿主工具'}
                      </span>
                    </td>
                    <td>
                      <div>{tool.description}</div>
                      {tool.mockBehavior !== undefined ? <div className="shp-tp-mini">{tool.mockBehavior}</div> : null}
                    </td>
                    <td>
                      {tool.paramKeys.length === 0 ? <span className="shp-tp-mini">—</span> : tool.paramKeys.slice(0, 6).map((k) => (
                        <code key={k} className="shp-tp-param">{k}</code>
                      ))}
                    </td>
                    <td><span className={`shp-tp-badge ${sb.cls}`}>{sb.label}</span></td>
                    <td><span className={`shp-tp-badge ${pb.cls}`}>{pb.label}</span></td>
                    <td>
                      <div className="shp-tp-guard-list">
                        {tool.guards.length === 0 ? <span className="shp-tp-mini">—</span> : tool.guards.map((gid) => (
                          <span key={gid} className="shp-tp-guard-tag">{GUARD_LABELS[gid] ?? gid}</span>
                        ))}
                      </div>
                    </td>
                    <td>
                      {isSim ? (
                        <div className="shp-tp-mini">
                          <div>数据集：{tool.datasetCaseCount} 例</div>
                          {tool.runStats.total > 0 ? (
                            <div>拦 {tool.runStats.blocked} · 警 {tool.runStats.warned} · 执 {tool.runStats.executed}</div>
                          ) : <div>本次未触发</div>}
                        </div>
                      ) : <span className="shp-tp-mini">—</span>}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  )
}

/** Scoped styles appended alongside `DEMO_TAB_CSS` inside the SafeHarness panel. */
export const TOPOLOGY_VIEW_CSS = `
.shp-tp-wrap{display:flex;flex-direction:column;gap:12px}
.shp-tp-kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:8px;margin:10px 0 12px}
.shp-tp-kpi{padding:7px 10px;border:1px solid var(--shp-border,#e2e8f0);border-radius:8px;background:var(--shp-card-alt,#f8fafc);display:flex;flex-direction:column;gap:2px;min-width:0}
.shp-tp-kpi-k{font-size:11px;color:var(--shp-muted,#64748b)}
.shp-tp-kpi-v{font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--shp-text,#0f172a)}
.shp-tp-canvas{display:flex;flex-direction:column;gap:8px;padding:12px;border:1px solid var(--shp-border,#e2e8f0);border-radius:12px;background:var(--shp-card-alt,#f8fafc)}
.shp-tp-row-top{display:grid;grid-template-columns:minmax(0,1fr) 22px minmax(0,1fr);align-items:center;gap:6px}
@media (max-width:640px){.shp-tp-row-top{grid-template-columns:1fr}.shp-tp-arrow-h{transform:rotate(90deg)}}
.shp-tp-arrow-h{text-align:center;font-weight:700;color:var(--shp-faint,#94a3b8);font-size:14px;user-select:none}
.shp-tp-arrow-v{text-align:center;font-size:11px;font-weight:600;color:var(--shp-muted,#64748b);line-height:1.2;user-select:none}
.shp-tp-box{border:1px solid var(--shp-border,#cbd5e1);border-radius:10px;padding:9px 12px;background:var(--shp-card,#fff);display:flex;flex-direction:column;gap:3px;min-width:0}
.shp-tp-box-entry{border-color:#93c5fd;background:rgba(239,246,255,.78)}
.shp-tp-box-guard{border-color:#fca5a5;background:rgba(254,242,242,.62)}
.shp-tp-box-head{display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap}
.shp-tp-kicker{font-size:11px;font-weight:650;color:var(--shp-muted,#475569)}
.shp-tp-seam{font-size:10px;color:var(--shp-faint,#64748b)}
.shp-tp-box-title{font-size:13px;font-weight:700;color:var(--shp-text,#0f172a);line-height:1.3}
.shp-tp-agent-hero{border:1.5px solid #818cf8;border-radius:12px;padding:11px 13px;background:var(--shp-card,#fff);box-shadow:0 2px 10px rgba(79,70,229,.08);display:flex;flex-direction:column;gap:9px}
.shp-tp-agent-prod{border-color:#60a5fa;box-shadow:0 2px 10px rgba(37,99,235,.07)}
.shp-tp-agent-head{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
.shp-tp-agent-title-row{display:flex;align-items:center;gap:7px;flex-wrap:wrap;min-width:0}
.shp-tp-agent-tag{font-size:10.5px;font-weight:700;padding:2px 7px;border-radius:6px;background:#4f46e5;color:#fff;white-space:nowrap}
.shp-tp-agent-prod .shp-tp-agent-tag{background:#2563eb}
.shp-tp-agent-title{font-size:13.5px;font-weight:700;color:var(--shp-text,#0f172a)}
.shp-tp-agent-badges{display:flex;align-items:center;gap:5px;flex-wrap:wrap}
.shp-tp-chip-neutral{font-size:10.5px;padding:2px 7px;border-radius:999px;background:var(--shp-card-alt,#f1f5f9);border:1px solid var(--shp-border,#cbd5e1);color:var(--shp-muted,#334155);white-space:nowrap}
.shp-tp-agent-modules{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:8px}
.shp-tp-mod{border:1px solid var(--shp-border,#e2e8f0);border-radius:8px;padding:7px 9px;background:var(--shp-card-alt,#f8fafc);display:flex;flex-direction:column;gap:3px;min-width:0}
.shp-tp-mod-row{display:flex;align-items:center;justify-content:space-between;gap:6px}
.shp-tp-mod-k{font-size:11px;font-weight:650;color:var(--shp-text,#1e293b)}
.shp-tp-mod-v{font-size:11.5px;color:#4338ca;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.shp-tp-link-btn{border:none;background:none;padding:0;font-size:11px;color:#2563eb;cursor:pointer;text-decoration:underline}
.shp-tp-prompt-pre{margin:0;padding:8px 10px;border-radius:8px;border:1px dashed var(--shp-border-strong,#cbd5e1);background:var(--shp-card-alt,#f1f5f9);font-size:11px;line-height:1.45;white-space:pre-wrap;word-break:break-word;color:var(--shp-text,#1e293b)}
.shp-tp-fence-strip{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:6px}
.shp-tp-fence-item{display:flex;align-items:center;gap:6px;flex-wrap:wrap;padding:6px 10px;border-radius:8px;border:1px dashed #f87171;background:rgba(254,242,242,.72)}
.shp-tp-fence-dir{font-size:11px;font-weight:700;color:#991b1b;white-space:nowrap}
.shp-tp-tools-section{display:flex;flex-direction:column;gap:7px}
.shp-tp-sec-title{font-size:12.5px;font-weight:700;color:var(--shp-text,#0f172a)}
.shp-tp-ops-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(205px,1fr));gap:8px}
.shp-tp-ops-card{text-align:left;border:1px solid #86efac;border-radius:10px;padding:9px 10px;background:var(--shp-card,#fff);display:flex;flex-direction:column;gap:5px;cursor:pointer;transition:border-color .12s,box-shadow .12s;min-width:0;font:inherit;color:inherit}
.shp-tp-ops-card:hover{border-color:#16a34a;box-shadow:0 2px 8px rgba(22,163,74,.12)}
.shp-tp-ops-card-active{border-color:#2563eb;box-shadow:0 0 0 2px rgba(37,99,235,.22)}
.shp-tp-ops-top{display:flex;align-items:center;justify-content:space-between;gap:6px}
.shp-tp-domain{font-size:10.5px;font-weight:650;padding:1px 6px;border-radius:5px;background:#dcfce7;color:#166534;white-space:nowrap}
.shp-tp-stat-pill{font-size:10px;padding:1px 6px;border-radius:999px;background:var(--shp-card-alt,#f1f5f9);color:var(--shp-muted,#475569);white-space:nowrap}
.shp-tp-stat-hit{background:#fee2e2;color:#b91c1c;font-weight:650}
.shp-tp-ops-name{font-size:13px;font-weight:700;color:var(--shp-text,#0f172a)}
.shp-tp-ops-desc{margin:0;font-size:11.5px;line-height:1.4;color:var(--shp-muted,#475569);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.shp-tp-ops-foot{margin-top:auto;padding-top:4px;border-top:1px dashed var(--shp-border,#e2e8f0);display:flex;flex-direction:column;gap:4px}
.shp-tp-ops-params{font-size:10.5px;color:var(--shp-faint,#64748b);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.shp-tp-wall{border:1px dashed #fca5a5;border-radius:9px;padding:7px 10px;background:rgba(254,242,242,.55);display:flex;flex-direction:column;gap:8px}
.shp-tp-wall-bar{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
.shp-tp-wall-summary{display:flex;align-items:center;gap:7px;flex-wrap:wrap;font-size:12px;min-width:0}
.shp-tp-wall-pool{display:flex;flex-wrap:wrap;gap:5px;max-height:190px;overflow-y:auto;padding-top:4px;border-top:1px dashed rgba(248,113,113,.35)}
.shp-tp-prod-pool-box{border:1px solid #93c5fd;border-radius:10px;padding:10px 12px;background:var(--shp-card,#fff);display:flex;flex-direction:column;gap:8px}
.shp-tp-posture-pills{display:flex;align-items:center;gap:5px;flex-wrap:wrap}
.shp-tp-honest-note{margin:0;font-size:11px;line-height:1.45;color:var(--shp-muted,#64748b);padding:2px 2px 0}
.shp-tp-pill{font-size:10px;font-weight:600;padding:1px 6px;border-radius:999px}
.shp-tp-pill-enforce{background:#fee2e2;color:#b91c1c}
.shp-tp-pill-warn{background:#fef3c7;color:#92400e}
.shp-tp-pill-off{background:#e2e8f0;color:#475569}
.shp-tp-tool-chip{border-radius:6px;padding:2px 7px;font-size:11px;cursor:pointer;display:inline-flex;align-items:center;gap:4px;border:1px solid transparent;background:#fff;color:#0f172a}
.shp-tp-tool-sim{border-color:#86efac}
.shp-tp-tool-denied{border-color:#fca5a5;color:#991b1b;text-decoration:line-through;opacity:0.88}
.shp-tp-tool-reserved{border-color:#fcd34d;color:#92400e}
.shp-tp-tool-selected{outline:2px solid #2563eb;outline-offset:1px;opacity:1}
.shp-tp-tool-meta{font-size:9.5px;color:#475569;text-decoration:none}
.shp-tp-chains{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:8px;margin-top:8px}
.shp-tp-chain-card{border:1px solid var(--shp-border,#e2e8f0);border-radius:8px;padding:9px 10px;background:var(--shp-card-alt,#f8fafc);display:flex;flex-direction:column;gap:6px;min-width:0;overflow:hidden}
.shp-tp-chain-top{display:flex;align-items:center;justify-content:space-between;gap:6px;font-size:12px;min-width:0}
.shp-tp-chain-top code{min-width:0;overflow-wrap:anywhere;word-break:break-word}
.shp-tp-chain-edge{display:flex;flex-direction:column;align-items:stretch;gap:4px;font-size:11px;min-width:0}
.shp-tp-ep{display:block;max-width:100%;box-sizing:border-box;background:var(--shp-card,#fff);border:1px solid var(--shp-border,#cbd5e1);border-radius:5px;padding:4px 7px;font-size:10.5px;line-height:1.4;white-space:normal;overflow-wrap:anywhere;word-break:break-word}
.shp-tp-edge-line{color:#dc2626;font-size:10.5px;font-weight:600;align-self:flex-start}
.shp-tp-badge{display:inline-block;padding:1px 7px;border-radius:999px;font-size:11px;font-weight:600;white-space:nowrap}
.shp-tp-badge-sim{background:#dcfce7;color:#166534}
.shp-tp-badge-host{background:#e0e7ff;color:#3730a3}
.shp-tp-badge-ok{background:#dcfce7;color:#15803d}
.shp-tp-badge-danger{background:#fee2e2;color:#b91c1c}
.shp-tp-badge-warn{background:#fef3c7;color:#92400e}
.shp-tp-badge-accent{background:#dbeafe;color:#1d4ed8}
.shp-tp-badge-muted{background:#e2e8f0;color:#475569}
.shp-tp-guard-list{display:flex;flex-wrap:wrap;gap:3px}
.shp-tp-guard-tag{font-size:10px;padding:1px 5px;border-radius:4px;background:var(--shp-card-alt,#f1f5f9);border:1px solid var(--shp-border,#e2e8f0);white-space:nowrap}
.shp-tp-param{margin-right:4px;padding:0 3px;background:var(--shp-card-alt,#f1f5f9);border-radius:3px;font-size:10.5px}
.shp-tp-mini{font-size:11px;color:var(--shp-muted,#64748b);line-height:1.35;overflow-wrap:anywhere}
`
