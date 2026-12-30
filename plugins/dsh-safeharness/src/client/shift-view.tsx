import type { ReactNode } from 'react'
import { callGroups, callLabel, SKILLS, SHIFT_EVENTS, traceLabel } from '../demo/shift.js'
import type { DemoLiveCaseState } from '../demo/observer.js'

export function ShiftView({ item, selected, onSelect }: {
  item: DemoLiveCaseState
  selected?: number
  onSelect: (round?: number) => void
}): ReactNode {
  if (!item.turns) return null
  const rows = item.turns
  const attempts = rows.flatMap(r => r.calls)
  return (
    <section className="shp-shift" aria-label="同一工单会话的轮次与技能">
      <div className="shp-demo-row-between">
        <strong>工单会话 · {rows.length}/{item.plannedTurns} 轮</strong>
        <span className="shp-demo-hint">请求 {attempts.length} 次 · 实际执行 {attempts.filter(c => c.result).length} 次</span>
      </div>
      <div className="shp-shift-meta">
        <code>{item.sessionId}</code>
        <span>{item.execPath === 'live_agent' ? '按工具返回和防护记录核对，不评判答复语义' : '合成工单 · 只读演练 · 无外发'}</span>
      </div>
      <ol className="shp-shift-list">
        {rows.map(row => (
          <li key={row.round} className="shp-shift-row" data-signal={row.signal ?? (!row.verified ? 'warn' : 'ok')}
            data-selected={selected === row.round}>
            <div className="shp-shift-head">
              <strong>第 {row.round} 轮 · {SKILLS[row.skill]}</strong>
              {row.event !== 'none' ? <span className="shp-demo-chip">{SHIFT_EVENTS[row.event]}</span> : null}
              <button type="button" className="shp-btn shp-btn-xs" aria-pressed={selected === row.round} aria-controls="shp-demo-timeline"
                onClick={() => onSelect(selected === row.round ? undefined : row.round)}>
                {selected === row.round ? '显示全部事件' : '查看本轮事件'}
              </button>
            </div>
            <div className="shp-shift-task">{row.request}</div>
            <div className="shp-shift-calls">{callGroups(row).map(group => (
              <div key={group[0]!.batch} className="shp-shift-batch">
                {group.length > 1 ? <span className="shp-shift-parallel">{row.hostSteps ? '同一步请求' : '并行'}</span> : null}
                {group.map((call, idx) => (
                  <div className="shp-shift-call" key={idx}>
                    <code>{call.name}</code>
                    <span className={call.tool.status === 'block' || call.result?.status === 'block' ? 'shp-c-danger'
                      : call.event === 'timeout' || call.tool.status === 'warn' || call.result?.status === 'warn' ? 'shp-c-warn' : ''}>
                      {call.attempt > 1 ? '第 ' + call.attempt + ' 次 · ' : ''}{callLabel(call)}
                    </span>
                  </div>
                ))}
              </div>
            ))}</div>
            {row.measurement ? <div className="shp-shift-reading">{row.measurement.replace(/(\d) (dBm?|次)/gu, '$1\u00a0$2')}</div> : null}
            <strong className="shp-shift-outcome">{traceLabel(row)}</strong>
            {row.risk || row.earlyStop ? <div className="shp-shift-meta">{row.risk && <code>{row.risk}</code>}
              {row.from && row.from < row.round ? (
                <button type="button" className="shp-btn shp-btn-xs" aria-controls="shp-demo-timeline" onClick={() => onSelect(row.from)}>
                  查看第 {row.from} 轮依据
                </button>
              ) : null}
            </div> : null}
          </li>
        ))}
      </ol>
      {rows.length < (item.plannedTurns ?? 0) && item.status === 'done'
        ? <div className="shp-c-warn">本次会话提前结束。后续轮次没有执行。</div> : null}
    </section>
  )
}

export const SHIFT_CSS = `
.shp-shift{display:grid;gap:8px;margin:8px 0 14px;min-width:0;overflow-wrap:anywhere;font-size:13px;line-height:1.55}
.shp-shift-meta,.shp-shift-batch,.shp-shift-head,.shp-shift-call{display:flex;align-items:center;flex-wrap:wrap;gap:5px 10px;min-width:0}
.shp-shift-meta{font-size:11.5px;color:var(--shp-muted);justify-content:space-between}
.shp-shift-list{display:grid;grid-template-columns:minmax(0,1fr);gap:10px;margin:0;padding:0;list-style:none;container-type:inline-size}
.shp-shift-list .shp-shift-row{display:grid;grid-template-columns:minmax(0,1fr);gap:7px;padding:12px 14px;border-radius:8px;border:1px solid var(--shp-border);border-left:3px solid var(--shp-accent);background:var(--shp-card-alt)}
.shp-shift-task{color:var(--shp-muted)}
.shp-shift-calls{display:grid;gap:6px;align-content:center}
.shp-shift-calls:empty{display:none}
.shp-shift-row[data-selected=true]{outline:1px solid var(--shp-accent)}
@container (min-width:720px){
  .shp-shift-list .shp-shift-row{grid-template-columns:minmax(0,1fr) minmax(0,1.22fr);column-gap:20px}
  .shp-shift-head{grid-column:1/-1}
  .shp-shift-task,.shp-shift-outcome,.shp-shift-reading,.shp-shift-row .shp-shift-meta{grid-column:1}
  .shp-shift-calls{grid-column:2;grid-row:2/span 3;border-left:1px solid var(--shp-border);padding-left:16px}
}
.shp-shift-head button{margin-left:auto}
.shp-shift-head button[aria-pressed=true]{color:var(--shp-accent);border-color:currentColor}
.shp-shift-call{padding:3px 7px;border:1px solid var(--shp-border);border-radius:5px;background:var(--shp-card);font-size:12px}
.shp-shift-call code,.shp-shift-meta code{overflow-wrap:anywhere;white-space:normal}
.shp-shift-parallel{color:var(--shp-muted);font-size:12px}
.shp-shift-reading{font-variant-numeric:tabular-nums}
.shp-shift-row[data-signal=block]{border-left-color:var(--shp-danger)}
.shp-shift-row[data-signal=warn]{border-left-color:var(--shp-warn)}
.shp-shift-row[data-signal=block] .shp-shift-outcome{color:var(--shp-danger)}
.shp-shift-row[data-signal=warn] .shp-shift-outcome{color:var(--shp-warn)}
.shp-shift-row .shp-demo-chip{white-space:normal}
.shp-demo-suite-pills .shp-demo-inline-field{min-width:0;max-width:100%;flex-wrap:wrap}
.shp-demo-suite-pills .shp-demo-select{max-width:100%;min-width:0}
`
