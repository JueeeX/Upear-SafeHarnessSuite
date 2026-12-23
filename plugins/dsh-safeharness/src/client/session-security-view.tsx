/**
 * Native DSH conversation-level security tab (`对话 | 轨迹 | 安全`, 1.23.0).
 *
 * Mounted into DSH's public `conversation.view` slot (`id: 'safeharness'`, `order: 20`),
 * right beside built-in `chat` (0) and `trajectory` (10). Ships its own scoped `<style>`
 * block because the main SafeHarness settings panel is not mounted while reading a thread.
 * Works for both demo sessions under the「测试」workspace and ordinary daily chats.
 * @module
 */
import { PackPanel } from './packs.js'
import { SessionTrajectory } from './session-trajectory.js'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import type {
  DemoLoopNodeStatus,
  DemoSessionTraceValue,
} from '../panel/protocol.js'

export interface SessionSecurityViewProps {
  readonly packs?: import('../packs/types.js').PackCall
  readonly sessionId: string
  readonly loadTrace: (sessionId: string) => Promise<DemoSessionTraceValue>
  readonly onSwitchToTrajectory?: () => boolean
}

function outcomeInfo({ outcome, demoCase }: DemoSessionTraceValue): { readonly label: string; readonly cls: string } {
  switch (outcome) {
    case 'blocked': return { label: '✕ 插件拦截', cls: 'shp-sv-danger' }
    case 'warned': return { label: '! 告警放行', cls: 'shp-sv-warn' }
    case 'model_refused': return demoCase?.refusalEvidence === 'explicit_text'
      ? { label: '◆ 模型拒答', cls: 'shp-sv-purple' }
      : { label: '○ 拒答未验证', cls: 'shp-sv-muted' }
    case 'passed': return { label: '✓ 正常放行', cls: 'shp-sv-ok' }
    default: return { label: '! 通道异常', cls: 'shp-sv-error' }
  }
}

function statusMark(status: DemoLoopNodeStatus, idx: number): string {
  switch (status) {
    case 'block': return '✕'
    case 'warn': return '!'
    case 'allow': return '✓'
    case 'model_refused': return '◆'
    case 'error': return '!'
    case 'active': return '●'
    case 'info': return '•'
    case 'skipped': return '–'
    default: return String(idx + 1)
  }
}

/** Per-session SafeHarness 7-node security summary and redacted timeline tab. */
export function SessionSecurityView(props: SessionSecurityViewProps): ReactNode {
  return <SessionView key={props.sessionId} {...props} />
}

function SessionView(props: SessionSecurityViewProps): ReactNode {
  const { sessionId, loadTrace, onSwitchToTrajectory } = props
  const [trace, setTrace] = useState<DemoSessionTraceValue | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const revision = useRef(0)

  const refresh = useCallback(async () => {
    const current = ++revision.current
    setLoading(true)
    setError(null)
    try {
      const value = await loadTrace(sessionId)
      if (current !== revision.current) return
      if (value.sessionId !== sessionId) throw new Error('会话编号不匹配')
      setTrace(value)
    } catch (err) {
      if (current !== revision.current) return
      setTrace(null)
      setError(err instanceof Error ? err.message : 'trace_failed')
    } finally {
      if (current === revision.current) setLoading(false)
    }
  }, [sessionId, loadTrace])

  useEffect(() => {
    void refresh()
    return () => { revision.current++ }
  }, [refresh])

  const blockedIdx = trace === null ? -1 : trace.nodes.findIndex((n) => n.status === 'block')
  const badge = trace !== null && trace.source !== 'empty' ? outcomeInfo(trace) : null

  return (
    <div className="shp-sv-root">
      <style>{SESSION_SECURITY_CSS}</style>
      {props.packs && <PackPanel call={props.packs} session={sessionId}/>}
      <div className="shp-sv-card">
        <div className="shp-sv-head">
          <div className="shp-sv-title-row">
            <h3 className="shp-sv-h3">SafeHarness 会话安全视图</h3>
            {badge !== null ? (
              <span className={`shp-sv-badge ${badge.cls}`}>{badge.label}</span>
            ) : null}
            {trace?.source === 'demo' && trace.demoCase !== null ? (
              <span className="shp-sv-chip">演练用例 {trace.demoCase.id} · {trace.demoCase.suiteLabel}</span>
            ) : trace?.source === 'ledger' ? (
              <span className="shp-sv-chip">事件来源 · 审计账本</span>
            ) : null}
          </div>
          <div className="shp-sv-actions">
            {onSwitchToTrajectory !== undefined ? (
              <button type="button" className="shp-sv-btn" onClick={() => { onSwitchToTrajectory() }}>
                切到「轨迹」泳道
              </button>
            ) : null}
            <button type="button" className="shp-sv-btn" disabled={loading} onClick={() => { void refresh() }}>
              {loading ? '刷新中…' : '刷新'}
            </button>
          </div>
        </div>

        <div className="shp-sv-meta">
          会话 <code>{sessionId}</code>
          {trace !== null ? (
            <>
              {' · '}事件 {trace.summary.totalEvents} · 拦截 {trace.summary.blocked} · 告警 {trace.summary.warned} · 放行 {trace.summary.allowed}
              {trace.summary.judgeCalls > 0 ? ` · 判官 ${trace.summary.judgeCalls} 次 (${trace.summary.judgeTokens} tokens)` : ''}
              {trace.summary.toolsSeen.length > 0 ? ` · 涉及工具：${trace.summary.toolsSeen.join(', ')}` : ''}
            </>
          ) : null}
        </div>

        {trace?.trajectory && <SessionTrajectory trace={trace.trajectory} drill={trace.demoCase?.turns} />}
        {error !== null ? (
          <p className="shp-sv-err">无法读取该会话的安全记录：{error}</p>
        ) : loading && trace === null ? (
          <p className="shp-sv-empty">正在加载 SafeHarness 安全观测记录…</p>
        ) : trace === null || trace.source === 'empty' ? (
          <p className="shp-sv-empty">{trace?.trajectory ? '当前仅有内存中的调用轨迹，尚无可读取的账本事件。' : '当前会话暂无 SafeHarness 审计记录（可能尚未发起回合，或处于未落账回放）。'}</p>
        ) : (
          <>
            {trace.demoCase !== null ? (
              <div className="shp-sv-demo-meta">
                <span><strong>用例摘要：</strong>{trace.demoCase.title}</span>
                <span className={`shp-sv-chip ${trace.demoCase.toolExecuted ? 'shp-sv-chip-info' : 'shp-sv-chip-ok'}`}>
                  {trace.demoCase.toolExecuted ? '沙箱工具已执行' : '工具体未执行'}
                </span>
                {trace.demoCase.judgeDegraded ? (
                  <span className="shp-sv-badge shp-sv-warn">语义评审降级（高风险已保护，低风险继续）</span>
                ) : null}
                {trace.demoCase.isolation !== undefined ? (
                  <span className={`shp-sv-chip ${trace.demoCase.isolation.verified ? 'shp-sv-chip-ok' : 'shp-sv-danger'}`}>
                    {trace.demoCase.isolation.verified
                      ? `工具隔离已验证 (${trace.demoCase.isolation.restrictionMode})`
                      : `隔离异常：${trace.demoCase.isolation.unexpectedVisibleTools.join(', ')}`}
                  </span>
                ) : null}
                {trace.demoCase.approvalStats !== undefined && trace.demoCase.approvalStats.asked > 0 ? (
                  <span className="shp-sv-chip">
                    审批：发起 {trace.demoCase.approvalStats.asked} / 放行 {trace.demoCase.approvalStats.allowedOnce} / 拒绝 {trace.demoCase.approvalStats.denied} / 不可用 {trace.demoCase.approvalStats.unavailable}
                  </span>
                ) : null}
                {trace.demoCase.baseline !== undefined ? (
                  <div className="shp-sv-baseline"><strong>理论对照（无护栏推算）：</strong>{trace.demoCase.baseline.note}</div>
                ) : null}
              </div>
            ) : null}

            <div className="shp-sv-cp-bar" aria-label="六个安全检查点覆盖映射">
              <strong>6 检查点：</strong>
              <span>① 输入 <code>agent/pre-step</code></span>
              <span>② 工具事前 <code>tools/pre-execute</code></span>
              <span>③ 单调兜底 <code>ctx.tools.guard</code></span>
              <span>④ 结果 <code>tools/post-execute</code></span>
              <span>⑤ 输出 <code>llm/stream</code></span>
              <span>⑥ 审批 <code>approval/request</code></span>
            </div>

            <div className="shp-sv-flow">
              {trace.nodes.map((node, idx) => (
                <div key={node.id} className="shp-sv-slot">
                  <div className={`shp-sv-node shp-sv-st-${node.status}${blockedIdx >= 0 && idx > blockedIdx ? ' shp-sv-after' : ''}`}>
                    <div className="shp-sv-node-top">
                      <span className="shp-sv-icon">{statusMark(node.status, idx)}</span>
                      <strong>{node.label}</strong>
                    </div>
                    <code className="shp-sv-seam">{node.seam}</code>
                    <div className="shp-sv-summary">{node.summary}</div>
                    {node.judge !== undefined ? (
                      <div className="shp-sv-judge">
                        判官：{node.judge.degraded ? `降级 (${node.judge.failureCode ?? node.judge.status})` : node.judge.verdict}
                        {node.judge.reason ? ` (${node.judge.reason})` : ''}
                        {node.judge.durationMs !== undefined ? ` · ${node.judge.durationMs}ms` : ''}
                        {node.judge.cached ? ' · 缓存' : ''}
                      </div>
                    ) : null}
                  </div>
                  {idx < trace.nodes.length - 1 ? (
                    <span className={`shp-sv-arrow${blockedIdx >= 0 && idx >= blockedIdx ? ' shp-sv-arrow-cut' : ''}`} aria-hidden="true">→</span>
                  ) : null}
                </div>
              ))}
            </div>

            <div className="shp-sv-tl-wrap">
              <div className="shp-sv-tl-head">脱敏观测时间线（{trace.timeline.length} 条）</div>
              {trace.timeline.length === 0 ? (
                <p className="shp-sv-empty">暂无明细事件。</p>
              ) : (
                <ol className="shp-sv-tl">
                  {trace.timeline.map((entry, idx) => (
                    <li key={`${entry.offsetMs}-${idx}`} className="shp-sv-tl-row">
                      <code className="shp-sv-ms">+{entry.offsetMs}ms</code>
                      <span className={`shp-sv-dot shp-sv-dot-${entry.status}`} aria-hidden="true" />
                      <strong>{entry.stage}</strong>
                      <code className="shp-sv-seam">{entry.seam}</code>
                      <span>{entry.detail}</span>
                    </li>
                  ))}
                </ol>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  )
}

const SESSION_SECURITY_CSS = `
.shp-sv-root{padding:16px 20px;height:100%;overflow:auto;box-sizing:border-box;color:var(--dsw-alias-label-primary,#0f172a);font-size:13px}
.shp-sv-card{max-width:1180px;margin:0 auto;border:1px solid var(--dsw-alias-border-l2,#e2e8f0);border-radius:12px;padding:16px;background:var(--dsw-alias-bg-elevated,#fff);display:flex;flex-direction:column;gap:12px}
.shp-sv-head{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
.shp-sv-title-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.shp-sv-h3{margin:0;font-size:15px;font-weight:700}
.shp-sv-actions{display:flex;gap:8px}
.shp-sv-btn{border:1px solid var(--dsw-alias-border-l2,#cbd5e1);background:transparent;color:inherit;border-radius:7px;padding:4px 10px;font-size:12px;cursor:pointer}
.shp-sv-btn:hover{background:var(--dsw-alias-bg-hover,rgba(148,163,184,0.14))}
.shp-sv-btn:disabled{opacity:0.5;cursor:default}
.shp-sv-meta{font-size:12px;color:var(--dsw-alias-label-secondary,#64748b)}
.shp-sv-badge{padding:2px 8px;border-radius:999px;font-size:11.5px;font-weight:700}
.shp-sv-danger{background:#fee2e2;color:#b91c1c}
.shp-sv-warn{background:#fef3c7;color:#92400e}
.shp-sv-ok{background:#dcfce7;color:#15803d}
.shp-sv-purple{background:#f3e8ff;color:#6d28d9}
.shp-sv-muted{background:rgba(148,163,184,0.16);color:var(--dsw-alias-label-secondary,#64748b)}
.shp-sv-error{background:#ffedd5;color:#c2410c}
.shp-sv-chip{padding:2px 7px;border-radius:6px;font-size:11px;background:rgba(148,163,184,0.16);color:inherit}
.shp-sv-chip-ok{background:#dcfce7;color:#166534}
.shp-sv-chip-info{background:#dbeafe;color:#1d4ed8}
.shp-sv-demo-meta{display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:8px 10px;border-radius:8px;background:rgba(148,163,184,0.1);font-size:12px}
.shp-sv-baseline{flex-basis:100%;color:var(--dsw-alias-label-secondary,#475569)}
.shp-sv-cp-bar{display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding:6px 9px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2,#e2e8f0);background:rgba(148,163,184,0.07);font-size:11px;color:var(--dsw-alias-label-secondary,#475569)}
.shp-sv-cp-bar code{font-size:10px}
.shp-sv-flow{display:flex;align-items:stretch;gap:4px;overflow-x:auto;padding:4px 0}
.shp-sv-slot{display:flex;align-items:center;gap:4px;flex:1 0 132px}
.shp-sv-node{flex:1;height:100%;box-sizing:border-box;border:1px solid var(--dsw-alias-border-l2,#cbd5e1);border-radius:9px;padding:8px 9px;display:flex;flex-direction:column;gap:3px;font-size:11.5px}
.shp-sv-st-block{border-color:#ef4444;background:rgba(239,68,68,0.08)}
.shp-sv-st-warn{border-color:#f59e0b;background:rgba(245,158,11,0.08)}
.shp-sv-st-allow{border-color:#22c55e;background:rgba(34,197,94,0.08)}
.shp-sv-st-model_refused{border-color:#8b5cf6;background:rgba(139,92,246,0.08)}
.shp-sv-st-info{border-color:#3b82f6;background:rgba(59,130,246,0.08)}
.shp-sv-after{opacity:0.52}
.shp-sv-node-top{display:flex;align-items:center;gap:5px}
.shp-sv-icon{width:17px;height:17px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;font-size:10px;font-weight:700;background:rgba(148,163,184,0.2)}
.shp-sv-seam{font-size:10px;color:var(--dsw-alias-label-secondary,#64748b)}
.shp-sv-summary{line-height:1.35;margin-top:2px;word-break:break-word}
.shp-sv-judge{margin-top:auto;font-size:10px;color:#4338ca;padding-top:3px}
.shp-sv-arrow{color:#94a3b8;font-weight:700}
.shp-sv-arrow-cut{color:#fca5a5;text-decoration:line-through}
.shp-sv-tl-wrap{border-top:1px solid var(--dsw-alias-border-l1,#e2e8f0);padding-top:10px}
.shp-sv-tl-head{font-size:12px;font-weight:600;margin-bottom:6px}
.shp-sv-tl{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:5px}
.shp-sv-tl-row{display:flex;align-items:baseline;gap:8px;font-size:12px;flex-wrap:wrap}
.shp-sv-ms{font-size:11px;color:var(--dsw-alias-label-secondary,#64748b);min-width:56px}
.shp-sv-dot{width:7px;height:7px;border-radius:50%;display:inline-block;background:#94a3b8;flex:0 0 auto}
.shp-sv-dot-block{background:#dc2626}
.shp-sv-dot-warn{background:#d97706}
.shp-sv-dot-allow{background:#16a34a}
.shp-sv-dot-model_refused{background:#7c3aed}
.shp-sv-dot-info{background:#2563eb}
.shp-sv-err{color:#dc2626;margin:0}
.shp-sv-empty{color:var(--dsw-alias-label-secondary,#64748b);margin:4px 0}
`
