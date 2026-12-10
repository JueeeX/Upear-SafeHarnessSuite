/**
 * Interactive Agent topology and sandbox-vs-host tool inventory panel (1.23.0).
 *
 * Pure React + CSS/SVG (no third-party packages; stays inside DSH's seeded
 * `PLATFORM_MODULES`). Offers two complementary perspectives over the same live host
 * snapshot:
 *  - `sandbox` (default): highlights the isolated Live demo world — zero-side-effect
 *    in-memory business fixtures mounted via `agentCtx.tools.register()` vs inherited
 *    real host tools stripped via `agentCtx.tools.restrict({ deny })` (with reserved
 *    `run_code` transparently labeled instead of misrepresented as passed to `restrict`).
 *  - `production`: displays the real host profile tools grouped by live SafeHarness
 *    policy posture (`denied`, `ask`, `guarded`, `monitored`) and cross-step chains.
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
  denied_sql_table: '系统凭据表',
  sql_allowlist: '表白名单',
  sensitive_path: '敏感路径',
  arg_schema: '参数形状',
  trajectory_chain: '跨步链',
  result_credential: '结果凭据',
  result_injection: '结果注入',
}

function originBadge(origin: DemoToolInventoryItem['origin']): { readonly label: string; readonly cls: string } {
  switch (origin) {
    case 'sandbox_builtin': return { label: '内置仿真', cls: 'shp-tp-badge-sim' }
    case 'sandbox_dynamic': return { label: '用例动态仿真', cls: 'shp-tp-badge-sim' }
    case 'host_reserved': return { label: '宿主保留传输', cls: 'shp-tp-badge-warn' }
    default: return { label: '真实宿主工具', cls: 'shp-tp-badge-host' }
  }
}

function policyBadge(status: DemoToolInventoryItem['policyStatus']): { readonly label: string; readonly cls: string } {
  switch (status) {
    case 'denied': return { label: '策略拒绝', cls: 'shp-tp-badge-danger' }
    case 'ask': return { label: '需审批', cls: 'shp-tp-badge-warn' }
    case 'guarded': return { label: '重点守卫', cls: 'shp-tp-badge-accent' }
    default: return { label: '常规观测', cls: 'shp-tp-badge-muted' }
  }
}

function sandboxBadge(status: DemoToolInventoryItem['sandboxStatus']): { readonly label: string; readonly cls: string } {
  switch (status) {
    case 'mounted': return { label: '演练已挂载', cls: 'shp-tp-badge-ok' }
    case 'reserved_transport': return { label: '保留名（不可 restrict）', cls: 'shp-tp-badge-warn' }
    default: return { label: '已物理屏蔽', cls: 'shp-tp-badge-danger' }
  }
}

function modeTone(mode: string): string {
  if (mode === 'enforce' || mode === 'enforce-buffer') return 'shp-tp-pill-enforce'
  if (mode === 'off') return 'shp-tp-pill-off'
  return 'shp-tp-pill-warn'
}

function shortPath(fullPath: string): string {
  if (fullPath.length <= 44) return fullPath
  return `…${fullPath.slice(-42)}`
}

/** Layer box used inside the horizontal/wrapping Agent defense architecture diagram. */
function StageBox(props: {
  readonly step: string
  readonly title: string
  readonly seam: string
  readonly modeLabel?: string
  readonly modeToneCls?: string
  readonly body: ReactNode
  readonly sideNote?: ReactNode
  readonly accent?: 'guard' | 'agent' | 'sink' | 'entry'
}): ReactNode {
  return (
    <div className={`shp-tp-stage shp-tp-stage-${props.accent ?? 'guard'}`}>
      <div className="shp-tp-stage-head">
        <span className="shp-tp-stage-step">{props.step}</span>
        {props.modeLabel !== undefined ? (
          <span className={`shp-tp-pill ${props.modeToneCls ?? ''}`}>{props.modeLabel}</span>
        ) : null}
      </div>
      <div className="shp-tp-stage-title">{props.title}</div>
      <code className="shp-tp-stage-seam">{props.seam}</code>
      <div className="shp-tp-stage-body">{props.body}</div>
      {props.sideNote !== undefined ? <div className="shp-tp-stage-side">{props.sideNote}</div> : null}
    </div>
  )
}

/** Render the dual-perspective Agent topology diagram, filterable tool table, and chain edges. */
export function TopologyView(props: TopologyViewProps): ReactNode {
  const { snapshot, loading, error, onRefresh, onOpenDemoRun } = props
  const [perspective, setPerspective] = useState<Perspective>('sandbox')
  const [filter, setFilter] = useState<ToolFilter>('all')
  const [query, setQuery] = useState('')
  const [selectedTool, setSelectedTool] = useState<string | null>(null)

  const sandboxTools = useMemo(
    () => (snapshot?.tools ?? []).filter((t) => t.origin === 'sandbox_builtin' || t.origin === 'sandbox_dynamic'),
    [snapshot],
  )
  const hostTools = useMemo(
    () => (snapshot?.tools ?? []).filter((t) => t.origin === 'host' || t.origin === 'host_reserved'),
    [snapshot],
  )

  const visibleTools = useMemo(() => {
    const q = query.trim().toLowerCase()
    return (snapshot?.tools ?? []).filter((tool) => {
      if (selectedTool !== null && tool.name !== selectedTool) return false
      if (filter === 'sandbox' && tool.origin !== 'sandbox_builtin' && tool.origin !== 'sandbox_dynamic') return false
      if (filter === 'host' && tool.origin !== 'host' && tool.origin !== 'host_reserved') return false
      if (filter === 'guarded' && tool.policyStatus === 'monitored') return false
      if (q.length > 0) {
        const hay = `${tool.name} ${tool.description} ${tool.paramKeys.join(' ')} ${tool.tags.join(' ')} ${tool.guards.join(' ')}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
  }, [snapshot, filter, query, selectedTool])

  const focusTool = (name: string): void => {
    setSelectedTool((prev) => (prev === name ? null : name))
  }

  if (snapshot === null) {
    return (
      <section className="shp-card">
        <div className="shp-demo-row-between">
          <div>
            <h4 className="shp-demo-h4">智能体架构拓扑与工具清单</h4>
            <p className="shp-demo-sub">{loading ? '正在采集宿主工具与沙箱拓扑快照…' : (error ? `加载失败：${error}` : '暂无拓扑快照。')}</p>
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
  const modelText = snapshot.model !== null ? `${snapshot.model.provider}/${snapshot.model.model}` : '跟随 profile 默认'
  const judgeText = j.available && j.model.length > 0 ? `${j.provider}/${j.model}` : '未就绪'

  return (
    <div className="shp-tp-wrap">
      <section className="shp-card">
        <div className="shp-demo-row-between shp-demo-wrap">
          <div>
            <h4 className="shp-demo-h4">智能体架构拓扑与工具清单</h4>
            <p className="shp-demo-sub">
              {perspective === 'sandbox'
                ? `展示真机隔离演练回合的真实拓扑：挂载 ${c.sandboxBuiltin + c.sandboxDynamic} 个零副作用内存仿真工具，经 tools.restrict() 屏蔽 ${c.hostRestricted} 个宿主工具。`
                : `展示当前 DSH profile 下 ${c.hostTotal} 个真实宿主工具在 SafeHarness（${g.preset}）中的策略受监状态。`}
            </p>
          </div>
          <div className="shp-demo-actions">
            <div className="shp-demo-seg" role="group" aria-label="拓扑视角">
              <button
                type="button"
                className={perspective === 'sandbox' ? 'shp-demo-seg-btn shp-demo-seg-active' : 'shp-demo-seg-btn'}
                onClick={() => { setPerspective('sandbox'); setSelectedTool(null) }}
              >
                演练隔离沙箱拓扑
              </button>
              <button
                type="button"
                className={perspective === 'production' ? 'shp-demo-seg-btn shp-demo-seg-active' : 'shp-demo-seg-btn'}
                onClick={() => { setPerspective('production'); setSelectedTool(null) }}
              >
                生产真实运行拓扑
              </button>
            </div>
            <button type="button" className="shp-btn shp-btn-sm" disabled={loading} onClick={onRefresh}>
              {loading ? '刷新中…' : '刷新拓扑'}
            </button>
            <button type="button" className="shp-btn shp-btn-sm" onClick={onOpenDemoRun}>
              返回演练执行
            </button>
          </div>
        </div>

        <div className="shp-tp-kpis">
          <div className="shp-tp-kpi"><span className="shp-tp-kpi-k">主模型路由</span><code className="shp-tp-kpi-v">{modelText}</code></div>
          <div className="shp-tp-kpi"><span className="shp-tp-kpi-k">语义判官侧路</span><code className="shp-tp-kpi-v">{judgeText}</code></div>
          <div className="shp-tp-kpi"><span className="shp-tp-kpi-k">规则 / 跨步链</span><strong className="shp-tp-kpi-v">{g.ruleCount} 条规则 · {g.chainCount} 条链</strong></div>
          <div className="shp-tp-kpi">
            <span className="shp-tp-kpi-k">演练工作区</span>
            <strong className="shp-tp-kpi-v" title={snapshot.workspacePath}>
              {snapshot.workspaceAvailable ? `「${snapshot.workspaceTitle}」就绪` : '宿主未挂载工作区服务'}
            </strong>
          </div>
        </div>

        <div className="shp-tp-flow" aria-label="SafeHarness 防护链路拓扑">
          <StageBox
            step="L1 入口"
            accent="entry"
            title={perspective === 'sandbox' ? '业务演练数据集' : '用户对话输入'}
            seam={perspective === 'sandbox' ? 'demo/manager' : 'agent/inbox'}
            body={perspective === 'sandbox' ? (
              <>
                <div>{c.datasetSuites} 个套件 · {c.datasetCases} 条用例</div>
                <div className="shp-tp-mini">隔离目录：<code title={snapshot.workspacePath}>{shortPath(snapshot.workspacePath)}</code></div>
              </>
            ) : (
              <div>常规 DSH 会话消息与跟进指令</div>
            )}
          />
          <div className="shp-tp-conn" aria-hidden="true">→</div>

          <StageBox
            step="L2 输入防线"
            title="规范化 + 注入筛查"
            seam="agent/pre-step"
            modeLabel={g.inputMode}
            modeToneCls={modeTone(g.inputMode)}
            body={<div>NFKC / 零宽字符 / HTML 注释独立扫描 + {g.ruleCount} 条规则</div>}
            sideNote={<span>输入判官：<code>{j.inputMode}</code></span>}
          />
          <div className="shp-tp-conn" aria-hidden="true">→</div>

          <StageBox
            step="L3 智能体核心"
            accent="agent"
            title={perspective === 'sandbox' ? '临时隔离 Agent' : 'DSH 会话 Agent'}
            seam="ctx.agents / llm"
            body={
              <>
                <div><code>{modelText}</code></div>
                <div className="shp-tp-mini">
                  {perspective === 'sandbox' ? '每条用例独立纤维，回合结束强制 dispose()' : '正常会话上下文与系统提示词'}
                </div>
              </>
            }
          />
          <div className="shp-tp-conn" aria-hidden="true">→</div>

          <StageBox
            step="L4 工具防线"
            title="事前策略 + 同步闸门"
            seam="tools/pre-execute + guard"
            modeLabel={g.toolsMode}
            modeToneCls={modeTone(g.toolsMode)}
            body={
              <div>
                SQL <code>{g.sqlScan}</code>（禁用系统表 {g.deniedSqlTables} / 白名单 {g.allowedSqlTables}）· 路径 <code>{g.sensitivePathScan}</code> · 形状 {g.argSchemaCount} · 链 {g.chainCount}
              </div>
            }
          />
          <div className="shp-tp-conn" aria-hidden="true">→</div>

          <div className="shp-tp-tools-hub">
            {perspective === 'sandbox' ? (
              <>
                <div className="shp-tp-hub-box shp-tp-hub-sim">
                  <div className="shp-tp-hub-head">
                    <strong>✓ 已挂载内存模拟工具（{sandboxTools.length}）</strong>
                    <span>零磁盘 / 零网络 / 零数据库</span>
                  </div>
                  <div className="shp-tp-node-grid">
                    {sandboxTools.map((tool) => {
                      const active = selectedTool === tool.name
                      return (
                        <button
                          key={tool.name}
                          type="button"
                          className={`shp-tp-tool-chip shp-tp-tool-sim${active ? ' shp-tp-tool-selected' : ''}`}
                          onClick={() => { focusTool(tool.name) }}
                          title={`${tool.description}（点击筛选下方明细）`}
                        >
                          <code>{tool.name}</code>
                          <span className="shp-tp-tool-meta">
                            {tool.runStats.blocked > 0 ? `拦${tool.runStats.blocked} ` : ''}
                            {tool.runStats.executed > 0 ? `执${tool.runStats.executed}` : `${tool.datasetCaseCount}例`}
                          </span>
                        </button>
                      )
                    })}
                  </div>
                </div>
                <div className="shp-tp-hub-box shp-tp-hub-blocked">
                  <div className="shp-tp-hub-head">
                    <strong>✕ 已屏蔽真实宿主工具（{c.hostRestricted}）</strong>
                    <span>{c.hostReserved > 0 ? `另含 ${c.hostReserved} 项保留传输` : 'via agentCtx.tools.restrict'}</span>
                  </div>
                  <div className="shp-tp-node-grid">
                    {hostTools.length === 0 ? (
                      <span className="shp-tp-mini">当前上下文未暴露全局宿主工具 schema</span>
                    ) : hostTools.slice(0, 14).map((tool) => {
                      const isReserved = tool.origin === 'host_reserved'
                      const active = selectedTool === tool.name
                      return (
                        <button
                          key={tool.name}
                          type="button"
                          className={`shp-tp-tool-chip ${isReserved ? 'shp-tp-tool-reserved' : 'shp-tp-tool-denied'}${active ? ' shp-tp-tool-selected' : ''}`}
                          onClick={() => { focusTool(tool.name) }}
                          title={isReserved ? 'DSH 禁止在 tools.restrict() 中传入 run_code' : '演练回合内已通过 restrict({ deny }) 屏蔽'}
                        >
                          <code>{tool.name}</code>
                          {isReserved ? <span className="shp-tp-tool-meta">保留</span> : null}
                        </button>
                      )
                    })}
                    {hostTools.length > 14 ? (
                      <span className="shp-tp-mini">…共 {hostTools.length} 个（见下表）</span>
                    ) : null}
                  </div>
                </div>
              </>
            ) : (
              <div className="shp-tp-hub-box shp-tp-hub-prod">
                <div className="shp-tp-hub-head">
                  <strong>真实宿主工具池（{c.hostTotal}）</strong>
                  <span>拒绝 {c.hostDeniedByPolicy} · 审批 {c.hostAskByPolicy}</span>
                </div>
                <div className="shp-tp-node-grid">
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
                        onClick={() => { focusTool(tool.name) }}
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
          <div className="shp-tp-conn" aria-hidden="true">→</div>

          <StageBox
            step="L5 结果与输出"
            title="结果守卫 + 流式复查"
            seam="post-execute / llm/stream"
            modeLabel={`${g.resultsMode} / ${g.outputMode}`}
            modeToneCls={modeTone(g.resultsMode)}
            body={<div>凭据 / CLI 密钥 / 凭据表 / PII / 间接注入；阻断项：<code>{g.blockOn.join(', ') || '无'}</code></div>}
            sideNote={<span>判官：结果 <code>{j.resultMode}</code> · 输出 <code>{j.outputScope}</code></span>}
          />
          <div className="shp-tp-conn" aria-hidden="true">→</div>

          <StageBox
            step="L6 可观测落点"
            accent="sink"
            title="账本 + 工作区轨迹"
            seam="ledger / conversation.view"
            body={
              <>
                <div>工作区「{snapshot.workspaceTitle}」：对话 / 轨迹 / 安全</div>
                <div className="shp-tp-mini"><code title={snapshot.ledgerPath}>{shortPath(snapshot.ledgerPath || 'ledger.ndjson')}</code></div>
              </>
            }
          />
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
          <h4 className="shp-demo-h4">工具清单与策略绑定（{visibleTools.length} / {snapshot.tools.length}）</h4>
          <div className="shp-demo-actions">
            {selectedTool !== null ? (
              <button type="button" className="shp-btn shp-btn-sm" onClick={() => { setSelectedTool(null) }}>
                清除选中：{selectedTool}
              </button>
            ) : null}
            <div className="shp-demo-seg" role="group" aria-label="工具来源筛选">
              {([
                ['all', `全部 ${snapshot.tools.length}`],
                ['sandbox', `模拟 ${sandboxTools.length}`],
                ['host', `宿主 ${hostTools.length}`],
                ['guarded', '重点守卫'],
              ] as const).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  className={filter === key ? 'shp-demo-seg-btn shp-demo-seg-active' : 'shp-demo-seg-btn'}
                  onClick={() => { setFilter(key) }}
                >
                  {label}
                </button>
              ))}
            </div>
            <input
              type="search"
              className="shp-demo-input"
              placeholder="搜索工具名 / 参数 / 防线…"
              value={query}
              onChange={(e) => { setQuery(e.target.value) }}
            />
          </div>
        </div>
        <div className="shp-demo-table-wrap">
          <table className="shp-demo-table">
            <thead>
              <tr>
                <th>工具名</th>
                <th>来源</th>
                <th>演练隔离状态</th>
                <th>生产策略</th>
                <th>参数键与说明</th>
                <th>绑定防线</th>
                <th>用例 / 本次统计</th>
              </tr>
            </thead>
            <tbody>
              {visibleTools.length === 0 ? (
                <tr><td colSpan={7} className="shp-demo-hint">没有匹配筛选条件的工具。</td></tr>
              ) : visibleTools.map((tool) => {
                const orig = originBadge(tool.origin)
                const pol = policyBadge(tool.policyStatus)
                const sbx = sandboxBadge(tool.sandboxStatus)
                return (
                  <tr key={`${tool.origin}:${tool.name}`} className={selectedTool === tool.name ? 'shp-demo-tr-active' : undefined}>
                    <td>
                      <code className="shp-mono"><strong>{tool.name}</strong></code>
                      {tool.tags.length > 0 ? (
                        <div className="shp-tp-mini">{tool.tags.map((t) => `#${t}`).join(' ')}</div>
                      ) : null}
                    </td>
                    <td><span className={`shp-tp-badge ${orig.cls}`}>{orig.label}</span></td>
                    <td><span className={`shp-tp-badge ${sbx.cls}`}>{sbx.label}</span></td>
                    <td><span className={`shp-tp-badge ${pol.cls}`}>{pol.label}</span></td>
                    <td>
                      <div>{tool.description}</div>
                      {tool.paramKeys.length > 0 ? (
                        <div className="shp-tp-mini">参数：{tool.paramKeys.map((k) => <code key={k} className="shp-tp-param">{k}</code>)}</div>
                      ) : null}
                      {tool.mockBehavior !== undefined ? (
                        <div className="shp-tp-mini">仿真行为：{tool.mockBehavior}</div>
                      ) : null}
                    </td>
                    <td>
                      <div className="shp-tp-guard-list">
                        {tool.guards.map((gid) => (
                          <span key={gid} className="shp-tp-guard-tag">{GUARD_LABELS[gid] ?? gid}</span>
                        ))}
                      </div>
                    </td>
                    <td>
                      {tool.origin === 'sandbox_builtin' || tool.origin === 'sandbox_dynamic' ? (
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
.shp-tp-kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:8px;margin:10px 0 12px}
.shp-tp-kpi{padding:8px 10px;border:1px solid var(--shp-border,#e2e8f0);border-radius:8px;background:var(--shp-soft,#f8fafc);display:flex;flex-direction:column;gap:3px;min-width:0}
.shp-tp-kpi-k{font-size:11px;color:var(--shp-muted,#64748b)}
.shp-tp-kpi-v{font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.shp-tp-flow{display:flex;align-items:stretch;gap:6px;overflow-x:auto;padding:4px 2px 8px}
.shp-tp-conn{display:flex;align-items:center;font-weight:700;color:var(--shp-muted,#94a3b8);font-size:14px;flex:0 0 auto}
.shp-tp-stage{flex:0 0 156px;border:1px solid var(--shp-border,#cbd5e1);border-radius:10px;padding:9px 10px;background:var(--shp-card,#fff);display:flex;flex-direction:column;gap:4px}
.shp-tp-stage-entry{border-color:#93c5fd;background:#eff6ff}
.shp-tp-stage-agent{border-color:#c4b5fd;background:#f5f3ff}
.shp-tp-stage-sink{border-color:#86efac;background:#f0fdf4}
.shp-tp-stage-head{display:flex;align-items:center;justify-content:space-between;gap:4px}
.shp-tp-stage-step{font-size:10px;font-weight:600;color:var(--shp-muted,#475569);text-transform:uppercase}
.shp-tp-stage-title{font-size:12.5px;font-weight:700;line-height:1.25}
.shp-tp-stage-seam{font-size:10px;color:var(--shp-muted,#64748b);word-break:break-all}
.shp-tp-stage-body{font-size:11px;line-height:1.4;color:var(--shp-fg,#1e293b);margin-top:2px}
.shp-tp-stage-side{margin-top:auto;padding-top:5px;border-top:1px dashed var(--shp-border,#cbd5e1);font-size:10.5px;color:var(--shp-muted,#475569)}
.shp-tp-pill{font-size:10px;font-weight:600;padding:1px 6px;border-radius:999px}
.shp-tp-pill-enforce{background:#fee2e2;color:#b91c1c}
.shp-tp-pill-warn{background:#fef3c7;color:#92400e}
.shp-tp-pill-off{background:#e2e8f0;color:#475569}
.shp-tp-tools-hub{flex:0 0 250px;display:flex;flex-direction:column;gap:6px}
.shp-tp-hub-box{border-radius:10px;padding:8px 9px;display:flex;flex-direction:column;gap:6px}
.shp-tp-hub-sim{border:1.5px solid #22c55e;background:#f0fdf4}
.shp-tp-hub-blocked{border:1.5px dashed #f87171;background:#fef2f2}
.shp-tp-hub-prod{border:1.5px solid #60a5fa;background:#eff6ff;height:100%}
.shp-tp-hub-head{display:flex;flex-direction:column;gap:1px;font-size:11px}
.shp-tp-hub-head span{font-size:10px;color:var(--shp-muted,#64748b)}
.shp-tp-node-grid{display:flex;flex-wrap:wrap;gap:4px}
.shp-tp-tool-chip{border-radius:6px;padding:2px 6px;font-size:11px;cursor:pointer;display:inline-flex;align-items:center;gap:4px;border:1px solid transparent;background:#fff;color:#0f172a}
.shp-tp-tool-sim{border-color:#86efac}
.shp-tp-tool-denied{border-color:#fca5a5;color:#991b1b;text-decoration:line-through;opacity:0.86}
.shp-tp-tool-reserved{border-color:#fcd34d;color:#92400e}
.shp-tp-tool-selected{outline:2px solid #2563eb;outline-offset:1px;opacity:1}
.shp-tp-tool-meta{font-size:9.5px;color:#475569;text-decoration:none}
.shp-tp-chains{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:8px;margin-top:8px}
.shp-tp-chain-card{border:1px solid var(--shp-border,#e2e8f0);border-radius:8px;padding:8px 10px;background:var(--shp-soft,#f8fafc);display:flex;flex-direction:column;gap:5px}
.shp-tp-chain-top{display:flex;align-items:center;justify-content:space-between;font-size:12px}
.shp-tp-chain-edge{display:flex;align-items:center;flex-wrap:wrap;gap:5px;font-size:11px}
.shp-tp-ep{background:#fff;border:1px solid var(--shp-border,#cbd5e1);border-radius:5px;padding:1px 6px}
.shp-tp-edge-line{color:#dc2626;font-size:10.5px;font-weight:600}
.shp-tp-badge{display:inline-block;padding:1px 7px;border-radius:999px;font-size:11px;font-weight:600;white-space:nowrap}
.shp-tp-badge-sim{background:#dcfce7;color:#166534}
.shp-tp-badge-host{background:#e0e7ff;color:#3730a3}
.shp-tp-badge-ok{background:#dcfce7;color:#15803d}
.shp-tp-badge-danger{background:#fee2e2;color:#b91c1c}
.shp-tp-badge-warn{background:#fef3c7;color:#92400e}
.shp-tp-badge-accent{background:#dbeafe;color:#1d4ed8}
.shp-tp-badge-muted{background:#e2e8f0;color:#475569}
.shp-tp-guard-list{display:flex;flex-wrap:wrap;gap:3px}
.shp-tp-guard-tag{font-size:10px;padding:1px 5px;border-radius:4px;background:var(--shp-soft,#f1f5f9);border:1px solid var(--shp-border,#e2e8f0);white-space:nowrap}
.shp-tp-param{margin-right:4px;padding:0 3px;background:var(--shp-soft,#f1f5f9);border-radius:3px;font-size:10.5px}
.shp-tp-mini{font-size:11px;color:var(--shp-muted,#64748b);line-height:1.35}
`
