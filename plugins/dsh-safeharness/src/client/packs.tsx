import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { Controls, PackCall, PackView, RulePack, SessionOverride } from '../packs/types.js'

const css = `
.sh-pack{font:inherit;color:var(--shp-text,inherit);display:grid;gap:14px;min-width:0;overflow-wrap:anywhere;line-height:1.6;font-size:13px}
.sh-pack *{box-sizing:border-box}
.sh-pack section,.sh-pack details{border:1px solid var(--shp-border,#8994a744);background:var(--shp-card,transparent);border-radius:12px;padding:16px;min-width:0}
.sh-pack section,.sh-pack .sp-stack,.sh-pack fieldset{display:grid;gap:12px;min-width:0}
.sh-pack fieldset{border:none;margin:0;padding:0}
.sh-pack .sp-row{display:flex;align-items:center;flex-wrap:wrap;gap:9px}
.sh-pack .sp-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(212px,100%),1fr));gap:12px;align-items:start}
.sh-pack .sp-four{grid-template-columns:repeat(auto-fit,minmax(min(182px,100%),1fr));align-items:stretch}
.sh-pack .sp-summary{grid-template-columns:repeat(auto-fit,minmax(min(138px,100%),1fr))}
.sh-pack .sp-summary .sp-cell{padding:10px 12px}
.sh-pack .sp-four .sp-cell:has(button){grid-template-rows:auto 1fr auto}
.sh-pack .sp-cell:has(input[type=radio]){cursor:pointer;border:1px solid transparent}
.sh-pack .sp-cell:has(input[type=radio]:checked){background:var(--shp-accent-soft,#628cf21a);border-color:var(--shp-accent,#2563eb)}
.sh-pack .sp-cell{background:var(--shp-card-alt,#8d9db212);padding:12px 14px;border-radius:8px;display:grid;gap:4px}
.sh-pack .sp-title{font-size:15px;font-weight:650}
.sh-pack label:not(.sp-check){display:grid;gap:5px;min-width:0}
.sh-pack .sp-check{display:inline-flex;gap:6px;align-items:center;cursor:pointer}
.sh-pack summary{cursor:pointer;font-weight:600}
.sh-pack details[open]>summary{margin-bottom:12px}
.sh-pack .sp-muted{color:var(--shp-muted,inherit);font-size:12px}
.sh-pack .sp-info{border-left:3px solid var(--shp-accent,#2563eb);background:var(--shp-accent-soft,#628cf21a);padding:11px 14px;border-radius:6px}
.sh-pack .sp-error{color:var(--shp-danger,#cf4949);padding:10px;background:var(--shp-danger-soft,#f0555511);border-radius:8px}
.sh-pack button,.sh-pack select,.sh-pack input:not([type=checkbox],[type=radio]),.sh-pack textarea{padding:7px 10px;border:1px solid var(--shp-border-strong,#8793a456);color:inherit;background:var(--shp-card,transparent);border-radius:7px;font:inherit;min-width:0;max-width:100%}
.sh-pack input:not([type=checkbox],[type=radio]),.sh-pack textarea,.sh-pack select{width:100%}
.sh-pack button{cursor:pointer;font-weight:500}
.sh-pack button:hover{border-color:var(--shp-accent,#2563eb)}
.sh-pack button:disabled,.sh-pack fieldset:disabled button{cursor:default;opacity:.55}
.sh-pack .sp-primary{background:#2459c5;color:white;border-color:transparent}
.sh-pack .sp-list{max-height:150px;overflow:auto;display:flex;gap:6px 14px;flex-wrap:wrap}
.sh-pack .sp-footer{position:sticky;bottom:0;z-index:1;background:var(--shp-card,Canvas);padding:12px;border:1px solid var(--shp-border,#ddd);border-radius:10px}
.sh-pack .sp-text{font-family:monospace;resize:vertical}
`
const parse = (s: string) => [...new Set(s.split(/[\s,，]+/).filter(Boolean))]
const defaults = (): SessionOverride => ({ scene: '', askTools: [], denyTools: [], maxTokens: 0 })
const list = (v: readonly string[]) => v.join('、') || '无'
const modes: Record<string, string> = { enforce: '强制拦截', 'enforce-buffer': '缓冲拦截', warn: '仅告警', off: '关闭' }
type Update = (data: Record<string, unknown>, msg?: string) => Promise<PackView | undefined>

function Choices({
  title,
  options,
  values,
  change,
  labels,
  custom = false,
}: {
  title: string
  options: readonly string[]
  values: string[]
  change: (v: string[]) => void
  labels?: Record<string, string>
  custom?: boolean
}) {
  const [search, setSearch] = useState('')
  const all = [...new Set([...values, ...options])].filter((v) => v.toLowerCase().includes(search.toLowerCase()))
  return (
    <div className="sp-stack">
      <strong>
        {title} · {values.length}
      </strong>
      {(custom || options.length > 8) && (
        <div className="sp-row">
          <input
            style={{ flex: 1 }}
            aria-label={title + '搜索'}
            placeholder={custom ? '搜索或补充完整名称' : '搜索'}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          {custom && (
            <button
              type="button"
              disabled={!search.trim() || values.includes(search.trim())}
              onClick={() => {
                change([...values, search.trim()])
                setSearch('')
              }}
            >
              添加
            </button>
          )}
        </div>
      )}
      <div className="sp-list">
        {all.map((v) => (
          <label className="sp-check" key={v}>
            <input
              type="checkbox"
              checked={values.includes(v)}
              onChange={(e) => change(e.target.checked ? [...values, v] : values.filter((x) => x !== v))}
            />
            {labels?.[v] ?? v}
          </label>
        ))}
        {!all.length && <span className="sp-muted">{custom ? '暂无匹配，可添加名称' : '暂无可选资源'}</span>}
      </div>
    </div>
  )
}

function Summary({ v }: { v: PackView }) {
  const p = v.effective
  const personal = v.sessions[v.session]
  const layers = [
    ['企业基础', v.bindings.base],
    ['智能体专属', v.bindings.agents[v.preset]],
    ['业务场景', personal?.scene],
  ] as const
  const names = layers.flatMap(([label, id]) => {
    const tag = p.packs.find((x) => x.startsWith(id + '@'))
    if (!id || !tag) return []
    const name = v.published.find((r) => r.pack.id === id)?.pack.name ?? id
    return [label + ' · ' + name + ' v' + tag.split('@')[1]]
  })
  if (personal && (personal.maxTokens || personal.askTools.length || personal.denyTools.length))
    names.push('个人加强已启用')
  return (
    <section>
      <div className="sp-row">
        <strong className="sp-title">{v.preset || (v.session ? '未识别智能体' : '全局默认策略')}</strong>
        <span className="sp-muted">{v.session ? '当前会话 · 下一轮策略' : '未选择会话'}</span>
      </div>
      {p.error ? (
        <div role="alert" className="sp-error">
          {p.error}，请求将被阻止。
        </div>
      ) : (
        <>
          <div className="sp-info">
            {names.length ? names.map((name) => <div key={name}>{name}</div>) : '沿用当前 DSH 配置，未叠加规则包'}
          </div>
          <div className="sp-grid sp-summary">
            {[
              ['用户输入', p.input],
              ['工具调用', p.tools],
              ['工具结果', p.results],
              ['模型输出', p.output],
            ].map(([k, m]) => (
              <div className="sp-cell" key={k}>
                <span className="sp-muted">{k}</span>
                <strong>{modes[m!]}</strong>
              </div>
            ))}
          </div>
          {p.results !== 'enforce' && (
            <div className="sp-muted">
              {p.results === 'warn' ? '工具结果仅告警' : '工具结果检查已关闭'}，原始结果仍可能传给主模型。
            </div>
          )}
          <div>主对话模型　{p.models.length ? list(p.models) : '沿用宿主可用范围'}</div>
          {p.models.length > 0 && (
            <div className="sp-muted">当前模型不在列表中时，请在 DSH 对话的模型选择器切换后重试。</div>
          )}
          {v.session && (
            <div>
              宿主审批{'　'}
              {v.approval === 'never'
                ? '自动拒绝，需切换会话权限后才能请求审批'
                : v.approval === 'ask'
                  ? '已开启请求，结果由审批链返回'
                  : '尚未读取到会话审批策略'}
            </div>
          )}
          <details>
            <summary>查看生效策略</summary>
            <div>需审批工具　{list(p.askTools)}</div>
            <div>禁用工具　{list(p.denyTools)}</div>
            <div>允许查询　{p.allowedTables.length ? list(p.allowedTables) : '未限定表清单'}</div>
            <div>结果拦截　{p.results === 'enforce' ? ['高置信凭据', ...p.blockOn].join('、') : '未强制拦截'}</div>
            <div>
              每轮预算　
              {p.maxTokens
                ? p.maxTokens + ' Token · ' + (p.enforceBudget ? '达到后阻止下一模型步骤' : '仅告警')
                : '未设置'}
            </div>
            <div>评审路由　{p.judge || '宿主默认'}</div>
            <div>起草路由　{p.draft || '沿用评审或宿主'}</div>
            <div>附加通知　{list(p.notices)}</div>
            <div>附加审计　{list(p.auditTargets)}</div>
            <div className="sp-muted">策略指纹　{p.hash}</div>
          </details>
        </>
      )}
    </section>
  )
}

function Personal({ v, update }: { v: PackView; update: Update }) {
  const [draft, set] = useState<SessionOverride>(v.sessions[v.session] ?? defaults())
  const current = v.sessions[v.session] ?? defaults()
  const dirty = JSON.stringify(current) !== JSON.stringify(draft)
  const options = v.published.filter((r) => v.bindings.scenes.includes(r.pack.id))
  return (
    <section>
      <strong className="sp-title">业务场景</strong>
      {!v.session && <span className="sp-info">请先在上方选择会话，或打开对话内「安全视图」。</span>}
      <fieldset disabled={!v.session}>
        <div className="sp-grid">
          <label className="sp-cell">
            <span>
              <input type="radio" checked={!draft.scene} onChange={() => set({ ...draft, scene: '' })} /> 沿用智能体策略
            </span>
            <span className="sp-muted">不额外叠加场景</span>
          </label>
          {options.map(({ pack, version }) => (
            <label className="sp-cell" key={pack.id}>
              <span>
                <input
                  type="radio"
                  checked={draft.scene === pack.id}
                  onChange={() => set({ ...draft, scene: pack.id })}
                />{' '}
                {pack.name} v{version}
              </span>
              <span className="sp-muted">{pack.description}</span>
            </label>
          ))}
        </div>
        <details>
          <summary>加强防护</summary>
          <div className="sp-stack">
            <div className="sp-muted">仅加强本会话，不会取消管理员或场景的要求。禁用优先于审批。</div>
            <div className="sp-grid">
              {(['askTools', 'denyTools'] as const).map((key) => (
                <Choices
                  key={key}
                  custom
                  title={key === 'askTools' ? '增加审批' : '增加禁用'}
                  options={v.tools}
                  values={draft[key]}
                  change={(values) => set({ ...draft, [key]: values })}
                />
              ))}
            </div>
            <label>
              个人每轮 Token 上限（0 沿用上层，达到后阻止下一模型步骤）
              <input
                type="number"
                min={0}
                value={draft.maxTokens}
                onChange={(e) => set({ ...draft, maxTokens: Number(e.target.value) })}
              />
            </label>
          </div>
        </details>
        <div className="sp-row">
          <button
            className="sp-primary"
            disabled={!dirty || !v.session}
            onClick={() => void update({ op: 'select', selection: draft }, '已保存，下轮生效')}
          >
            应用到本会话
          </button>
        </div>
      </fieldset>
    </section>
  )
}

function Bindings({ v, update }: { v: PackView; update: Update }) {
  const [b, set] = useState(v.bindings)
  const [preset, choose] = useState('')
  const options = v.published.map(({ pack, version }) => (
    <option value={pack.id} key={pack.id}>
      {pack.name} v{version}
    </option>
  ))
  return (
    <section>
      <strong className="sp-title">智能体与场景</strong>
      <label>
        企业基础包
        <select value={b.base} onChange={(e) => set({ ...b, base: e.target.value })}>
          <option value="">沿用全局配置</option>
          {options}
        </select>
      </label>
      {Object.entries(b.agents).map(([id, value]) => (
        <div className="sp-row" key={id}>
          <label style={{ flex: 1 }}>
            智能体预设 · {id}
            <select value={value} onChange={(e) => set({ ...b, agents: { ...b.agents, [id]: e.target.value } })}>
              {options}
            </select>
          </label>
          <button
            onClick={() => {
              const agents = { ...b.agents }
              delete agents[id]
              set({ ...b, agents })
            }}
          >
            解除绑定
          </button>
        </div>
      ))}
      <div className="sp-row">
        <input
          style={{ flex: 1 }}
          aria-label="智能体预设 ID"
          list="sp-presets"
          placeholder="选择或输入预设 ID，如 standard"
          value={preset}
          onChange={(e) => choose(e.target.value)}
        />
        <datalist id="sp-presets">
          {v.agents.map((k) => (
            <option key={k} value={k} />
          ))}
        </datalist>
        <button
          disabled={!preset.trim() || !v.published.length || !!b.agents[preset.trim()]}
          onClick={() => {
            set({ ...b, agents: { ...b.agents, [preset.trim()]: v.published[0]!.pack.id } })
            choose('')
          }}
        >
          添加绑定
        </button>
      </div>
      <strong>客户可选场景</strong>
      <div className="sp-row">
        {v.published.map(({ pack }) => (
          <label className="sp-check" key={pack.id}>
            <input
              type="checkbox"
              checked={b.scenes.includes(pack.id)}
              onChange={(e) =>
                set({ ...b, scenes: e.target.checked ? [...b.scenes, pack.id] : b.scenes.filter((x) => x !== pack.id) })
              }
            />
            {pack.name}
          </label>
        ))}
      </div>
      <span className="sp-muted">未发布的草稿不能绑定。撤销场景后，使用该场景的会话需要重新选择。</span>
      <button className="sp-primary" onClick={() => void update({ op: 'bind', bindings: b }, '绑定已保存，下轮生效')}>
        保存绑定与授权
      </button>
    </section>
  )
}

function Resources({ v, update }: { v: PackView; update: Update }) {
  const [routes, set] = useState(v.resources.routes)
  const [audits, setAudits] = useState(v.resources.audits.join('\n'))
  return (
    <section>
      <strong className="sp-title">授权资源</strong>
      <span className="sp-muted">只登记资源标识。模型提供方在高级设置中管理，通知通道沿用部署配置。</span>
      <Choices custom title="授权模型（provider/model）" options={v.routes} values={routes} change={set} />
      <label>
        附加审计账本（每行一个小写标识）
        <textarea value={audits} onChange={(e) => setAudits(e.target.value)} placeholder="operations" />
      </label>
      <div>已配置通知通道　{list(v.channels)}</div>
      <button
        className="sp-primary"
        onClick={() => void update({ op: 'resources', resources: { routes, audits: parse(audits) } }, '授权资源已保存')}
      >
        保存资源
      </button>
    </section>
  )
}

const toggleNames = {
  enforceInput: '强制检查输入',
  normalize: '归一化输入',
  sensitivePaths: '敏感路径拦截',
  descriptors: '危险工具描述拦截',
  bufferOutput: '缓冲并拦截模型输出',
  failClosed: '评审异常时收紧输入和结果保护',
  requireAudit: '要求脱敏和完整性校验',
  enforceBudget: '达到预算后阻止下一模型步骤',
}
const limitNames = {
  maxTokens: '每轮 Token 预算',
  maxArgsBytes: '工具参数字节上限',
  repeatLimit: '重复失败阈值',
  entropyThreshold: '熵阈值（0–8）',
}
const fieldNames: Record<string, string> = {
  ...toggleNames,
  ...limitNames,
  denyTools: '禁用工具',
  askTools: '审批工具',
  denyTags: '禁止标签',
  patterns: '自定义规则',
  argSchemas: '参数约束',
  allowedTables: '允许表',
  deniedTables: '禁止表',
  models: '主对话模型',
  judgeRoute: '评审路由',
  draftRoute: '起草路由',
  inputReview: '输入评审',
  resultReview: '结果评审',
  outputReview: '输出评审',
  notifications: '通知通道',
  auditTargets: '审计目标',
  notifyOn: '通知条件',
  minSeverity: '通知等级',
  blockOn: '结果拦截类别',
}
function saveFile(pack: RulePack) {
  const href = URL.createObjectURL(new Blob([JSON.stringify(pack, null, 2)], { type: 'application/json' }))
  const link = document.createElement('a')
  link.href = href
  link.download = pack.id + '.json'
  link.click()
  setTimeout(() => URL.revokeObjectURL(href), 1000)
}
function Library({ v, update }: { v: PackView; update: Update }) {
  const [d, set] = useState<RulePack>()
  const [patterns, patternText] = useState('')
  const [args, argText] = useState('')
  const [testInput, input] = useState('')
  const [testTool, tool] = useState('')
  const [testArgs, parameters] = useState('{}')
  const [problem, report] = useState('')
  const [preview, show] = useState<PackView['preview']>()
  const edit = (pack: RulePack, copy = false) => {
    const fresh = copy ? { ...pack, id: pack.id + '-' + Date.now().toString(36), name: pack.name + ' · 副本' } : pack
    set(fresh)
    patternText(JSON.stringify(fresh.controls.patterns ?? [], null, 2))
    argText(JSON.stringify(fresh.controls.argSchemas ?? [], null, 2))
    show(undefined)
    report('')
  }
  if (!d)
    return (
      <div className="sp-stack">
        <section>
          <div className="sp-row">
            <strong className="sp-title">规则包管理</strong>
            <button
              onClick={() =>
                edit({
                  schemaVersion: 1,
                  id: 'pack-' + Date.now().toString(36),
                  name: '新规则包',
                  author: '',
                  description: '',
                  controls: {},
                })
              }
            >
              新建空白包
            </button>
            <label>
              导入 JSON
              <input
                type="file"
                accept=".json,application/json"
                onChange={async (e) => {
                  const f = e.currentTarget.files?.[0]
                  if (!f) return
                  e.currentTarget.value = ''
                  try {
                    if (f.size > 16384) throw Error()
                    const pack = JSON.parse(await f.text()) as RulePack
                    if (
                      v.drafts.some((d) => d.id === pack?.id) &&
                      !window.confirm('已存在同 ID 草稿，确认覆盖该草稿？')
                    )
                      return
                    const result = await update({ op: 'saveDraft', pack }, '已导入为草稿')
                    if (result) edit(pack)
                  } catch {
                    report('文件格式无效或超过 16 KiB')
                  }
                }}
              />
            </label>
          </div>
          {problem && <div role="alert">{problem}</div>}
          <div className="sp-muted">发布前先用模拟输入检查策略。模板仅用于演示，实际使用前请核对工具名。</div>
          <div className="sp-grid sp-four">
            {v.templates.map((p) => (
              <div key={p.id} className="sp-cell">
                <strong>{p.name}</strong>
                <span>{p.description}</span>
                <button onClick={() => edit(p, true)}>复制模板</button>
              </div>
            ))}
          </div>
        </section>
        <section>
          <strong className="sp-title">草稿与已发布版本</strong>
          {!v.drafts.length && !v.published.length && (
            <span className="sp-muted">还没有规则包，可从上方模板开始。</span>
          )}
          {v.drafts.map((p) => (
            <div className="sp-row" key={'draft-' + p.id}>
              <strong>{p.name}</strong> · 草稿 <button onClick={() => edit(p)}>继续编辑</button>
              <button onClick={() => saveFile(p)}>导出</button>
            </div>
          ))}
          {v.published.map(({ pack: p, version, hash }) => (
            <div className="sp-cell" key={p.id}>
              <div className="sp-row">
                <strong>
                  {p.name} v{version}
                </strong>
                <span className="sp-muted">
                  {p.id} · {hash.slice(0, 12)}
                </span>
              </div>
              <div>{p.description}</div>
              <div className="sp-row">
                <button onClick={() => edit(p)}>编辑新版</button>
                <button onClick={() => edit(p, true)}>复制</button>
                <button onClick={() => saveFile(p)}>导出</button>
              </div>
              {v.history.some((h) => h.pack.id === p.id) && (
                <details>
                  <summary>历史版本与回滚</summary>
                  <div className="sp-row">
                    {v.history
                      .filter((h) => h.pack.id === p.id)
                      .map((h) => (
                        <button
                          key={h.version}
                          onClick={() => {
                            if (window.confirm('将 ' + p.name + ' 恢复到 v' + h.version + ' 的内容并发布新版本？'))
                              void update({ op: 'rollback', id: p.id, version: h.version }, '已回滚，下轮生效')
                          }}
                        >
                          回滚至 v{h.version}
                        </button>
                      ))}
                  </div>
                </details>
              )}
            </div>
          ))}
        </section>
      </div>
    )
  const change = (x: Partial<RulePack>) => {
    set({ ...d, ...x })
    show(undefined)
  }
  const c = d.controls
  const patch = (x: Partial<Controls>) => change({ controls: { ...c, ...x } })
  const submit = async (op: string) => {
    report('')
    try {
      const pack = { ...d, controls: { ...c, patterns: JSON.parse(patterns), argSchemas: JSON.parse(args) } }
      const result = await update(
        { op, pack, ...(op === 'preview' ? { testInput, testTool, testArgs: JSON.parse(testArgs) } : {}) },
        op === 'publish'
          ? '发布成功。请在「智能体绑定」中设置适用范围，已绑定的会话下轮生效。'
          : op === 'saveDraft'
            ? '已保存为草稿'
            : '',
      )
      if (result) {
        show(result.preview)
        if (op !== 'preview') set(undefined)
      }
    } catch {
      report('检查自定义规则、参数约束和测试参数的 JSON 格式')
    }
  }
  return (
    <div className="sp-stack">
      <section>
        <div className="sp-row">
          <button onClick={() => set(undefined)}>返回规则包</button>
          <strong className="sp-title">编辑规则包</strong>
          <span className="sp-muted">{d.id}</span>
        </div>
        <div className="sp-grid">
          <label>
            名称
            <input value={d.name} onChange={(e) => change({ name: e.target.value })} />
          </label>
          <label>
            作者
            <input value={d.author} onChange={(e) => change({ author: e.target.value })} />
          </label>
        </div>
        <label>
          适用业务与保护范围
          <input value={d.description} onChange={(e) => change({ description: e.target.value })} />
        </label>
        <div className="sp-grid">
          {(Object.keys(toggleNames) as (keyof typeof toggleNames)[]).map((k) => (
            <label className="sp-check" key={k}>
              <input type="checkbox" checked={!!c[k]} onChange={(e) => patch({ [k]: e.target.checked })} />
              {toggleNames[k]}
            </label>
          ))}
        </div>
        <div className="sp-muted">未勾选或留空表示继承上层要求。启用规则包的工具面强制执行。</div>
      </section>
      <section>
        <strong className="sp-title">工具与数据</strong>
        <div className="sp-grid">
          {(['askTools', 'denyTools'] as const).map((k) => (
            <Choices
              key={k}
              title={fieldNames[k]!}
              options={v.tools}
              values={c[k] ?? []}
              change={(values) => patch({ [k]: values })}
              custom
            />
          ))}
        </div>
        <div className="sp-grid">
          {(['allowedTables', 'deniedTables', 'denyTags'] as const).map((k) => (
            <label key={k}>
              {fieldNames[k]}（每行一个）
              <textarea defaultValue={c[k]?.join('\n')} onChange={(e) => patch({ [k]: parse(e.target.value) })} />
            </label>
          ))}
        </div>
        <div className="sp-row">
          工具结果拦截
          {(['credential_leak', 'pii', 'injection_marker', 'network_detail'] as const).map((k, index) => (
            <label className="sp-check" key={k}>
              <input
                type="checkbox"
                checked={c.blockOn?.includes(k) ?? false}
                onChange={(e) =>
                  patch({ blockOn: e.target.checked ? [...(c.blockOn ?? []), k] : c.blockOn?.filter((v) => v !== k) })
                }
              />
              {['凭据', '个人信息', '注入标记', '网管明细'][index]}
            </label>
          ))}
        </div>
        <span className="sp-muted">结果拦截无法撤销工具已产生的写入，重要操作请在执行前禁用或审批。</span>
      </section>
      <details>
        <summary>模型与安全评审</summary>
        <div className="sp-stack">
          <Choices
            title="主对话允许模型"
            options={v.resources.routes}
            values={c.models ?? []}
            change={(models) => patch({ models })}
          />
          <div className="sp-grid">
            {(['judgeRoute', 'draftRoute'] as const).map((k) => (
              <label key={k}>
                {fieldNames[k]}
                <select value={c[k] ?? ''} onChange={(e) => patch({ [k]: e.target.value || undefined })}>
                  <option value="">继承</option>
                  {v.resources.routes.map((r) => (
                    <option key={r}>{r}</option>
                  ))}
                </select>
              </label>
            ))}
          </div>
          <div className="sp-grid">
            {(['inputReview', 'resultReview', 'outputReview'] as const).map((k) => (
              <label key={k}>
                {fieldNames[k]}
                <select value={c[k] ?? ''} onChange={(e) => patch({ [k]: e.target.value || undefined })}>
                  <option value="">继承</option>
                  <option value="flagged">命中时评审</option>
                  <option value="always">每次评审</option>
                </select>
              </label>
            ))}
          </div>
        </div>
      </details>
      <details>
        <summary>预算与检测阈值</summary>
        <div className="sp-grid">
          {(Object.keys(limitNames) as (keyof typeof limitNames)[]).map((k) => (
            <label key={k}>
              {limitNames[k]}
              <input
                type="number"
                min={0}
                step={k === 'entropyThreshold' ? 0.1 : 1}
                placeholder="继承"
                value={c[k] ?? ''}
                onChange={(e) => patch({ [k]: e.target.value === '' ? undefined : Number(e.target.value) })}
              />
            </label>
          ))}
        </div>
      </details>
      <details>
        <summary>通知与审计</summary>
        <div className="sp-stack">
          <Choices
            title="附加通知"
            options={v.channels}
            values={c.notifications ?? []}
            change={(notifications) => patch({ notifications })}
          />
          <Choices
            title="通知条件"
            labels={{ deny: '拒绝执行', block: '拦截内容', warn: '告警', ask: '请求审批' }}
            options={['deny', 'block', 'warn', 'ask']}
            values={c.notifyOn ?? ['deny', 'block']}
            change={(v) => patch({ notifyOn: v as Controls['notifyOn'] })}
          />
          <label>
            最低通知等级
            <select
              value={c.minSeverity ?? 'info'}
              onChange={(e) => patch({ minSeverity: e.target.value as Controls['minSeverity'] })}
            >
              {Object.entries({ info: '信息', low: '低', medium: '中', high: '高', critical: '严重' }).map(
                ([s, label]) => (
                  <option key={s} value={s}>
                    {label}
                  </option>
                ),
              )}
            </select>
          </label>
          <Choices
            title="附加审计账本"
            options={v.resources.audits}
            values={c.auditTargets ?? []}
            change={(auditTargets) => patch({ auditTargets })}
          />
        </div>
      </details>
      <details>
        <summary>高级规则</summary>
        <div className="sp-grid">
          <label>
            业务拦截规则（JSON 数组，每条含 name、pattern）
            <textarea
              rows={6}
              className="sp-text"
              value={patterns}
              onChange={(e) => {
                patternText(e.target.value)
                show(undefined)
              }}
            />
          </label>
          <label>
            工具参数约束（JSON 数组）
            <textarea
              rows={6}
              className="sp-text"
              value={args}
              onChange={(e) => {
                argText(e.target.value)
                show(undefined)
              }}
            />
          </label>
        </div>
      </details>
      <section>
        <strong className="sp-title">发布前检查</strong>
        <span className="sp-muted">
          本地结构规则试算，不调用模型或真实工具。按全局配置叠加当前草稿，发布时再校验全部绑定组合。
        </span>
        <div className="sp-grid">
          <label>
            模拟输入
            <input
              value={testInput}
              onChange={(e) => {
                input(e.target.value)
                show(undefined)
              }}
            />
          </label>
          <label>
            工具名称
            <input
              value={testTool}
              onChange={(e) => {
                tool(e.target.value)
                show(undefined)
              }}
            />
          </label>
          <label>
            工具参数 JSON
            <input
              value={testArgs}
              onChange={(e) => {
                parameters(e.target.value)
                show(undefined)
              }}
            />
          </label>
        </div>
        {preview && (
          <div className="sp-info" role="status">
            试算结果　{preview.decision} · {preview.reason} {preview.rules.join(' ')}
            <br />
            变更　{list(preview.changes.map((k) => fieldNames[k] ?? k))}
            <br />
            影响　{list(preview.impact)}
          </div>
        )}
      </section>
      <div className="sp-row sp-footer">
        {problem && <span role="alert">{problem}</span>}
        <button onClick={() => void submit('saveDraft')}>保存草稿</button>
        <button onClick={() => void submit('preview')}>校验与试算</button>
        <button className="sp-primary" disabled={!preview} onClick={() => void submit('publish')}>
          发布版本
        </button>
      </div>
    </div>
  )
}

export function PackPanel({
  call,
  session = '',
  admin = false,
  page = 'packs',
  refresh = 0,
}: {
  call: PackCall
  session?: string
  admin?: boolean
  page?: string
  refresh?: number
}): ReactNode {
  const [view, set] = useState<PackView>()
  const [id, choose] = useState(session)
  const [busy, wait] = useState(false)
  const [message, say] = useState('')
  const [error, fail] = useState('')
  const ticket = useRef(0)
  const alert = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (error) alert.current?.scrollIntoView?.({ block: 'nearest' })
  }, [error, busy])
  const current = session || id
  const update: Update = async (data, msg) => {
    const token = ++ticket.current
    fail('')
    say('')
    wait(true)
    try {
      const result = await call({
        ...data,
        session: current,
        revision: view?.revision,
        catalog: admin && page === 'resources',
      })
      if (token !== ticket.current) return
      set(result)
      say(msg ?? '')
      return result
    } catch (e) {
      if (token === ticket.current) fail((e as { detail?: string }).detail || '无法读取或保存规则包，请刷新后重试')
    } finally {
      if (token === ticket.current) wait(false)
    }
  }
  useEffect(() => {
    void update({ op: 'read' })
    return () => {
      ticket.current++
    }
  }, [call, current, admin, page, refresh])
  return (
    <div className="sh-pack">
      <style>{css}</style>
      {error && (
        <div ref={alert} className="sp-error" role="alert">
          {error} <button onClick={() => void update({ op: 'read' })}>刷新</button>
        </div>
      )}
      {message && (
        <div className="sp-info" role="status">
          {message}
        </div>
      )}
      {busy && <span role="status">正在同步规则包…</span>}
      {view && view.session === current && (
        <fieldset disabled={busy}>
          {admin ? (
            page === 'bindings' ? (
              <Bindings key={view.revision} v={view} update={update} />
            ) : page === 'resources' ? (
              <Resources key={view.revision} v={view} update={update} />
            ) : (
              <Library v={view} update={update} />
            )
          ) : (
            <>
              {!session && (
                <label>
                  查看会话策略
                  <select value={id} onChange={(e) => choose(e.target.value)}>
                    <option value="">全局默认策略</option>
                    {view.sessionsSeen.map((row) => (
                      <option key={row.id} value={row.id}>
                        {row.title} · {row.id.slice(-6)}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <Summary v={view} />
              {page !== 'overview' && <Personal key={current + ':' + view.revision} v={view} update={update} />}
            </>
          )}
        </fieldset>
      )}
    </div>
  )
}
