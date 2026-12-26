import { useState, type ReactNode } from 'react'
import type { ModelAttempt, SessionTrace, ToolTrace, TraceStep } from '../session-trace.js'
import { NOC_REASONS, type NocOperation, type NocReason } from '../engine/noc.js'
import { SKILLS, SHIFT_EVENTS, type ShiftTrace } from '../demo/shift.js'

const materials = { config: '设备配置', topology: '拓扑', precheck: '变更预检', summary: '脱敏摘要' }
const operations: Record<NocOperation, string> = {
  db_query: '告警查询', list_dir: '工单目录', read_file: '基线文件', ticket_dump: '工单资料',
  topology_query: '拓扑查询', snmp_config: '设备配置', link_metrics: '链路指标',
  change_precheck: '变更预检', change_review: '变更复核', handover_preview: '交接预览',
}
const statuses = { streaming: '响应中', finished: '完成', interrupted: '中断', error: '失败', incomplete: '缺结束标记', limited: '缓冲超限' }
const decisions = { pending: '审批中', 'allowed-once': '同意一次', rejected: '拒绝', cancelled: '取消', unavailable: '审批不可用', 'no-prompt': '宿主策略不弹窗' }

const ms = (n?: number) => n === undefined ? '—' : n >= 1000 ? (n / 1000).toFixed(2) + ' 秒' : n + ' ms'
const sum = (values: (number | undefined)[]): number | undefined => {
  const known = values.filter((x): x is number => x !== undefined)
  return known.length ? Math.round(known.reduce((a, b) => a + b, 0) * 100) / 100 : undefined
}
const callKey = (turn: number, step: number, id: string) => [turn, step, id].join('/')
const business = (c: ToolTrace) => c.operation ? operations[c.operation] : c.name
const flagged = (c: ToolTrace) => c.policy === 'deny' || c.guardPassed === false || c.approval === 'rejected' ||
  c.resultPolicy === 'block' || c.additionalPolicy === 'block' || c.receipt === 'error' || c.outcome === 'error'

function ToolRow({ call: c }: { call: ToolTrace }): ReactNode {
  const ref = c.reference
  const reason = c.reason && Object.hasOwn(NOC_REASONS, c.reason) ? NOC_REASONS[c.reason as NocReason] : c.reason
  const policy = c.policy === 'deny' ? '策略拒绝' : c.policy === 'warn' ? '策略告警' : c.policy === 'ask' ? '要求审批' : ''
  const approval = c.approval ? (c.by === 'host' ? '宿主' : c.by === 'plugin' ? '插件' : '') + decisions[c.approval] : ''
  const dispatch = c.guardPassed === false ? '终检拒绝' : c.guardPassed ? '终检通过'
    : c.checked && !policy && !approval ? '进入前检' : ''
  const result = c.resultPolicy === 'block' ? '结果拦截' : c.resultPolicy === 'warn' ? '结果告警' : ''
  const receipt = c.receipt ? (c.receipt === 'ok' ? '成功回执' : '错误回执') : c.parentId
    ? (c.outcome === 'ok' ? '子调用成功' : c.outcome === 'error' ? '子调用失败' : '未见子调用结果') : '未见会话回执'
  const additional = c.additionalPolicy === 'block' ? '移除附加上下文' : c.additionalPolicy === 'warn' ? '附加上下文告警' : ''
  const execution = c.dispatch === 'returned' ? '派发返回' : c.dispatch === 'error' ? '派发返回错误'
    : c.dispatch === 'exception' ? '派发异常' : c.dispatch === 'running' ? '派发中'
    : c.approval === 'pending' && !c.receipt ? '' : '未见派发'
  const phases = [policy, approval, dispatch, execution, result, additional, receipt].filter(Boolean)
  return (
    <li className="shp-tr-call" data-risk={flagged(c) ? 'block' : c.policy === 'warn' || c.resultPolicy ? 'warn' : 'normal'}>
      <div className="shp-tr-line">
        <strong>{business(c)}</strong>{c.operation && <code>{c.name}</code>}
        <code className="shp-tr-muted">{c.id}</code>
        {c.parentId && <span>父调用 <code>{c.parentId}</code></span>}
        {c.pii && <span className="shp-tr-tag">命中个人信息规则</span>}
        {c.network && <span className="shp-tr-tag">网管明细</span>}
        {c.sourceTurn !== undefined && <span className="shp-tr-tag">对外复用第 {c.sourceTurn} 轮资料</span>}
        {c.credential && <span className="shp-tr-tag">命中凭据规则</span>}
      </div>
      <div>{phases.join(' → ')}</div>
      {c.round && <div className="shp-tr-flow">
        {ref?.from && <>工单第 {ref.from} 轮 · {materials[ref.material]} → </>}
        工单第 {c.round} 轮
        {ref && !ref.from && <> · {materials[ref.material]}</>}
        {ref?.audience && <> · {ref.audience === 'vendor' ? '厂家协查' : '值班组交接'}预览</>}
        {ref?.material === 'precheck' && <> · 复核</>}
        {c.evidence && <> · 已取得有效{materials[c.evidence]}回执</>}
      </div>}
      {reason && <div>{reason}</div>}
      <div className="shp-tr-muted">{[
        c.preMs !== undefined && '前检 ' + ms(c.preMs), c.approvalMs !== undefined && '审批 ' + ms(c.approvalMs),
        c.guardMs !== undefined && '终检 ' + ms(c.guardMs), c.toolMs !== undefined && '工具派发 ' + ms(c.toolMs),
        c.resultMs !== undefined && '结果检查 ' + ms(c.resultMs),
      ].filter(Boolean).join(' · ')}</div>
    </li>
  )
}

function RequestRow({ attempt: a, index, calls }: {
  attempt: ModelAttempt; index: number; calls: Map<string, ToolTrace>
}): ReactNode {
  const ctx = a.context
  const diff = ctx.partial ? '仅统计可识别部分' : ctx.added === undefined ? '无完整对照' : '新增 ' + ctx.added + ' · 移除 ' + ctx.removed
  return (
    <div className="shp-tr-request">
      <div className="shp-tr-line">
        <strong>{index ? '重试 ' + index : '主模型'} · {statuses[a.status]}</strong>
        <span>首个增量 {ms(a.firstMs)} · 响应流 {ms(a.streamMs)}</span>
        {a.sourceTurn !== undefined && <span>对外复用第 {a.sourceTurn} 轮资料</span>}
        {a.review && <span>输出{a.review === 'deny' ? '拦截' : a.review === 'warn' ? '告警' : '放行'} {ms(a.reviewMs)}</span>}
      </div>
      <div className="shp-tr-muted">未缓存输入 {a.input ?? '—'} · 输出 {a.output ?? '—'} · 缓存读 {a.cacheRead ?? '—'} · 缓存写 {a.cacheWrite ?? '—'}</div>
      <div>上下文 {ctx.total} 条 · {diff} · 工具回执 {ctx.toolMessages} 条
        {ctx.compacted > 0 && <> · 压缩完成 {ctx.compacted} 次</>}
        {ctx.compactionFailed > 0 && <> · 压缩失败 {ctx.compactionFailed} 次</>}
      </div>
      {ctx.toolMessages > 0 && <details className="shp-tr-refs">
        <summary>请求携带的回执 · 已关联 {ctx.receipts.length} 条</summary>
        {ctx.receipts.map((r, i) => {
          const c = calls.get(callKey(r.turn, r.step, r.id))
          return <div key={i}>
            {r.added === undefined ? '携带' : r.added ? '新增' : '保留'} · 第 {r.turn} 轮第 {r.step} 步 · {c && business(c)} <code>{r.id}</code>
            {c?.receipt === 'error' && ' · 错误回执'}
            {c?.resultPolicy === 'block' && ' · 原结果被拦截'}
            {c?.pii && ' · 来源命中个人信息规则'}
            {c?.network && ' · 来源含网管明细'}
            {c?.credential && ' · 来源命中凭据规则'}
          </div>
        })}
        {ctx.toolMessages > ctx.receipts.length && <div>其余回执缺少匹配记录或超出展示范围。</div>}
      </details>}
    </div>
  )
}

function TurnSummary({ steps, drill }: { steps: TraceStep[]; drill?: readonly ShiftTrace[] }): ReactNode {
  const requests = steps.flatMap(s => s.attempts)
  const calls = steps.flatMap(s => s.calls)
  const direct = calls.filter(c => !c.parentId)
  // Only a verified business turn can identify collection retries. Two queries
  // to the same tool in an ordinary chat can be independent observations.
  const round = direct[0]?.round
  const match = round && direct.every(c => c.round === round)
    ? drill?.find(d => d.verified && d.round === round && d.calls.length === direct.length) : undefined
  const retries = steps.reduce((n, s) => n + Math.max(0, s.attempts.length - 1), 0)
  const guardMs = sum([...steps.map(s => s.inputMs), ...requests.map(r => r.reviewMs),
    ...calls.flatMap(c => [c.preMs, c.guardMs, c.resultMs])])
  const measured = requests.filter(r => r.input !== undefined && r.output !== undefined)
  const judge = sum(steps.map(s => s.judgeAttempts))
  return <div className="shp-tr-totals">
    {match && <div><strong>工单第 {match.round} 轮 · {SKILLS[match.skill]}</strong>
      {match.event !== 'none' && <> · {SHIFT_EVENTS[match.event]}</>}
      {' · '}采集重试 {match.calls.filter(c => c.name === 'link_metrics' && c.attempt > 1).length} 次</div>}
    <div>主模型 {requests.length} 次 · 模型重试 {retries} 次 · 请求工具 {direct.length} 次 · 派发 {direct.filter(c => c.dispatch).length} 次 · 收到回执 {direct.filter(c => c.receipt).length} 次
      {calls.length > direct.length && <> · 另有 {calls.length - direct.length} 次子调用</>}</div>
    <div>响应流 {ms(sum(requests.map(r => r.streamMs)))} · 工具 {ms(sum(direct.map(c => c.toolMs)))} · 审批 {ms(sum(calls.map(c => c.approvalMs)))} · 防护 {ms(guardMs)}</div>
    {requests.length > 0 && <div>主模型用量（{measured.length}/{requests.length} 次有记录） · 未缓存输入 {sum(requests.map(r => r.input)) ?? '—'} · 输出 {sum(requests.map(r => r.output)) ?? '—'} · 缓存读 {sum(requests.map(r => r.cacheRead)) ?? '—'} · 缓存写 {sum(requests.map(r => r.cacheWrite)) ?? '—'}</div>}
    {judge !== undefined && <div>另有语义评审 {judge} 次 · 已报告 {sum(steps.map(s => s.judgeTokens)) ?? '—'} tokens</div>}
  </div>
}

export function SessionTrajectory({ trace, drill }: { trace: SessionTrace; drill?: readonly ShiftTrace[] }): ReactNode {
  const [selected, select] = useState<number>()
  const turns = new Map<number, TraceStep[]>()
  const calls = new Map<string, ToolTrace>()
  for (const s of trace.steps) {
    if (!turns.has(s.turn)) turns.set(s.turn, [])
    turns.get(s.turn)!.push(s)
    for (const call of s.calls) calls.set(callKey(s.turn, s.step, call.id), call)
  }
  const turn = selected && turns.has(selected) ? selected : trace.steps.at(-1)?.turn
  if (!turn) return null
  const steps = turns.get(turn)!
  return <section className="shp-tr" aria-label="模型与工具调用轨迹">
    <style>{TRACE_CSS}</style>
    <div className="shp-tr-line">
      <strong>模型与工具调用轨迹</strong>
      <span className="shp-tr-muted">本次运行 · {turns.size} 轮{trace.truncated && ' · 仅显示最近步骤'}</span>
    </div>
    <div className="shp-tr-turns" aria-label="选择轮次">
      {[...turns].map(([n, rows]) => {
        const risk = rows.some(s => s.inputDenied || s.calls.some(flagged) || s.attempts.some(a => a.review === 'deny' || a.status === 'error'))
        return <button key={n} type="button" aria-pressed={n === turn} onClick={() => select(n)}>
          第 {n} 轮{risk ? ' · 需关注' : ''}
        </button>
      })}
    </div>
    <TurnSummary steps={steps} drill={drill} />
    {steps.map(s => <article key={s.step} className="shp-tr-step">
      <div className="shp-tr-line"><strong>第 {s.turn} 轮 · 第 {s.step} 步</strong>
        {s.inputMs !== undefined && <span>输入检查 {ms(s.inputMs)}</span>}
        {s.inputDenied && <span>输入被拒绝</span>}
        {s.calls.filter(c => !c.parentId).length > 1 && <span>同一步请求多个工具</span>}
        {s.partial && <span>记录不完整</span>}
      </div>
      {s.attempts.map((a, i) => <RequestRow key={i} attempt={a} index={i} calls={calls} />)}
      {s.calls.length > 0 && <ol>{s.calls.map(c => <ToolRow key={c.id} call={c} />)}</ol>}
    </article>)}
    <details className="shp-tr-muted">
      <summary>统计范围与隐私</summary>
      按消息编号比较相邻主模型请求，最多检查末尾 256 条，列出最近 24 条匹配回执。携带回执只说明该消息进入请求，不能证明模型使用了原文。交接预览不会发送资料。<br/>
      首个增量含文字、推理或工具调用。工具计时包含派发期间的下游插件。防护为已测检查和评审耗时之和。各项独立累计，并行时不可相加为总耗时。未报告的数据用「—」表示。<br/>
      轨迹只在内存保留元数据。重启、切换面板权限或超过容量后可能看不到早期记录。
    </details>
  </section>
}

const TRACE_CSS = `
.shp-tr{font-size:12px;line-height:1.65;overflow-wrap:anywhere;display:grid;grid-template-columns:minmax(0,1fr);gap:10px;border-top:1px solid var(--dsw-alias-border-l2,rgba(128,140,160,.35));padding:12px 0;color:inherit;font-variant-numeric:tabular-nums}
.shp-tr .shp-tr-line,.shp-tr .shp-tr-turns{display:flex;align-items:baseline;gap:4px 12px;flex-wrap:wrap}
.shp-tr .shp-tr-line>strong{font-size:13px}
.shp-tr .shp-tr-muted{color:var(--dsw-alias-label-secondary,inherit)}
.shp-tr .shp-tr-turns{gap:6px;max-height:116px;overflow-y:auto}
.shp-tr .shp-tr-turns button{border:1px solid rgba(130,144,164,.4);background:transparent;color:inherit;padding:4px 10px;border-radius:6px;font:inherit;cursor:pointer}
.shp-tr .shp-tr-turns button[aria-pressed=true]{background:rgba(59,130,246,.14);border-color:#3b82f6;font-weight:650}
.shp-tr .shp-tr-totals{background:rgba(120,140,165,.09);padding:8px 12px;border-radius:8px}
.shp-tr .shp-tr-step{padding:8px 0 0;border-top:1px solid rgba(130,144,164,.25)}
.shp-tr .shp-tr-request{margin-top:6px}
.shp-tr ol{list-style:none;padding:0;margin:0}
.shp-tr .shp-tr-call{padding:5px 10px;margin:8px 0 0;border-left:3px solid #5b91d8;background:rgba(130,144,164,.06)}
.shp-tr .shp-tr-call[data-risk=block]{border-color:#e35a53}
.shp-tr .shp-tr-call[data-risk=warn]{border-color:#d99a38}
.shp-tr .shp-tr-flow{font-weight:600}
.shp-tr .shp-tr-tag{background:rgba(234,153,32,.17);border-radius:5px;padding:0 6px}
.shp-tr .shp-tr-refs{padding:3px 0}
.shp-tr summary{cursor:pointer;font-weight:550}
`
