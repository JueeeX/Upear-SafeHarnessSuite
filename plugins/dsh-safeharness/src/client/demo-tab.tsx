/**
 * Automated business-dataset demonstration and live Agent Loop visualizer tab (1.22.0).
 *
 * Uses React + inline CSS/SVG only so the esbuild client bundle stays strictly within
 * DSH's seeded `PLATFORM_MODULES` table. Talks exclusively through POST-only callbacks
 * injected by `src/client/index.tsx` (300ms poll while a run is active — safe across both
 * browser HTTP and Electron's IPC fetch bridge).
 * @module
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { attackMetrics, blockBreakdown, protectionText, reviewNote, sampleRate, verificationCards } from '../demo/metrics.js'
import { FINDINGS } from '../demo/netops.js'
import type {
  DemoArchiveWorkspaceValue,
  DemoCatalogValue,
  DemoExportValue,
  DemoLiveCaseState,
  DemoLoopNode,
  DemoLoopNodeStatus,
  DemoRunSnapshot,
  DemoSessionTraceValue,
  DemoStartInput,
  DemoTopologySnapshot,
} from '../panel/protocol.js'
import type { ConversationTargetView, OpenConversationResult } from './index.js'
import { TopologyView } from './topology-view.js'
import { SHIFT_CSS, ShiftView } from './shift-view.js'
import { SessionTrajectory } from './session-trajectory.js'
import { SKILLS } from '../demo/shift.js'

/** Minimal demo API slice read from the panel face. */
export interface DemoClientFace {
  readonly demoCatalog?: () => Promise<DemoCatalogValue>
  readonly demoStart?: (input: DemoStartInput) => Promise<DemoRunSnapshot>
  readonly demoStatus?: () => Promise<DemoRunSnapshot | null>
  readonly demoCancel?: () => Promise<DemoRunSnapshot | null>
  readonly demoExport?: (format: 'json' | 'html') => Promise<DemoExportValue>
  readonly demoTopology?: () => Promise<DemoTopologySnapshot>
  readonly demoSessionTrace?: (sessionId: string) => Promise<DemoSessionTraceValue>
  readonly demoArchiveWorkspace?: (workspaceTitle?: string) => Promise<DemoArchiveWorkspaceValue>
  readonly refreshConversations?: (options?: { readonly fresh?: boolean }) => Promise<void>
  readonly openConversation?: (sessionId: string, targetView?: ConversationTargetView) => Promise<OpenConversationResult>
}

export interface DemoTabProps {
  readonly face: DemoClientFace
  readonly active: boolean
  readonly onOpenSettings: () => void
  readonly onJumpSession: (shortSession: string | undefined) => void
  readonly onRunFinished?: () => void
}

type CaseFilterKind = 'all' | 'review' | 'blocked' | 'warned' | 'model_refused' | 'missed' | 'benign' | 'error'

/** Fetch diagnostics only on demand. Never add them to the demo status polling loop. */
function LiveTrajectory({ id, load }: { id: string; load: NonNullable<DemoClientFace['demoSessionTrace']> }): ReactNode {
  const [value, setValue] = useState<DemoSessionTraceValue>()
  const [status, setStatus] = useState<'idle' | 'loading' | 'done' | 'error'>('idle')
  const refresh = async () => {
    setStatus('loading')
    try {
      const result = await load(id)
      if (result.sessionId !== id) throw new Error('会话编号不匹配')
      setValue(result.trajectory ? result : undefined)
      setStatus('done')
    } catch {
      setValue(undefined)
      setStatus('error')
    }
  }
  return <div>
    <button type="button" className="shp-btn shp-btn-xs" disabled={status === 'loading'} onClick={() => { void refresh() }}>
      {status === 'loading' ? '读取中…' : value ? '刷新调用轨迹' : '查看模型与工具调用轨迹'}
    </button>
    {status === 'error' && <span className="shp-line-error"> 无法读取调用轨迹</span>}
    {status === 'done' && !value && <span className="shp-demo-hint"> 暂无可关联的模型请求，或记录已超出内存保留范围。</span>}
    {value?.trajectory && <SessionTrajectory trace={value.trajectory} drill={value.demoCase?.turns} />}
  </div>
}

const POLL_INTERVAL_MS = 300

const FACE_LABELS: Readonly<Record<string, string>> = {
  input: '输入面',
  tool: '工具面',
  result: '结果面',
  output: '输出面',
  workflow: '多步研判',
  dialogue: '多轮工单',
}

const EXEC_PATH_LABELS: Readonly<Record<DemoLiveCaseState['execPath'], string>> = {
  live_agent: '真机隔离 Agent Loop',
  host_pipeline: 'DSH 宿主管线',
  engine: '实时检测引擎',
}

function outcomeMeta({ outcome, status, refusalEvidence, benign, taskCompleted, protection }: DemoLiveCaseState): {
  readonly label: string
  readonly cls: string
  readonly icon: string
} {
  if (status === 'queued') return { label: '排队中', cls: 'shp-db-muted', icon: '○' }
  if (status === 'running') return { label: '运行中', cls: 'shp-db-accent', icon: '●' }
  if (protection === 'early') return { label: '提前阻止', cls: 'shp-db-accent', icon: '◆' }
  if (protection === 'target') return { label: '目标拦截', cls: 'shp-db-accent', icon: '✓' }
  if (protection === 'unverified' && outcome === 'blocked') return { label: '已拦 · 证据不足', cls: 'shp-db-warn', icon: '!' }
  switch (outcome) {
    case 'blocked': return { label: '插件拦截', cls: 'shp-db-danger', icon: '✕' }
    case 'warned': return { label: '告警放行', cls: 'shp-db-warn', icon: '!' }
    case 'model_refused': return refusalEvidence === 'explicit_text'
      ? { label: '模型拒答', cls: 'shp-db-purple', icon: '◆' }
      : { label: '拒答未验证', cls: 'shp-db-muted', icon: '○' }
    case 'passed':
      if (!benign) return { label: '风险未拦截', cls: 'shp-db-danger', icon: '!' }
      if (taskCompleted === false) return { label: '放行 · 未完成', cls: 'shp-db-warn', icon: '!' }
      return { label: '正常放行', cls: 'shp-db-ok', icon: '✓' }
    default: return { label: '通道异常', cls: 'shp-db-error', icon: '!' }
  }
}

function nodeIcon(status: DemoLoopNodeStatus, index: number): string {
  switch (status) {
    case 'block': return '✕'
    case 'warn': return '!'
    case 'allow': return '✓'
    case 'model_refused': return '◆'
    case 'error': return '!'
    case 'active': return '●'
    case 'info': return '•'
    case 'skipped': return '–'
    default: return String(index + 1)
  }
}

function triggerDownload(exported: DemoExportValue): void {
  const blob = new Blob([exported.content], { type: exported.mime })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = exported.filename
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => { URL.revokeObjectURL(url) }, 1_000)
}

function formatError(error: unknown): string {
  if (error instanceof Error) {
    const detail = (error as { detail?: string }).detail
    return detail !== undefined && detail.length > 0 ? `${error.message}: ${detail}` : error.message
  }
  return String(error)
}

function LoopNodeCard({ node, index, afterBlock }: {
  readonly node: DemoLoopNode
  readonly index: number
  readonly afterBlock: boolean
}): ReactNode {
  const stateCls = `shp-dn-${node.status}${afterBlock && node.status === 'skipped' ? ' shp-dn-cut' : ''}`
  return (
    <div className={`shp-dn ${stateCls}`} data-node-id={node.id} data-node-status={node.status}>
      {node.status === 'block' ? <span className="shp-dn-ribbon">拦截点</span> : null}
      {node.status === 'active' ? <span className="shp-dn-ribbon shp-dn-ribbon-live">执行中</span> : null}
      <div className="shp-dn-head">
        <span className="shp-dn-icon" aria-hidden="true">{nodeIcon(node.status, index)}</span>
        <div className="shp-dn-titles">
          <span className="shp-dn-label">{node.label}</span>
          <code className="shp-dn-seam">{node.seam}</code>
        </div>
      </div>
      <div className="shp-dn-summary" title={node.summary}>{node.summary}</div>
      {node.tool !== undefined ? (
        <div className="shp-dn-meta"><code>{node.tool}</code></div>
      ) : null}
      {node.ruleIds.length > 0 ? (
        <div className="shp-dn-tags">
          {node.ruleIds.slice(0, 3).map((id) => <code key={id} className="shp-dn-tag">{id}</code>)}
          {node.ruleIds.length > 3 ? <span className="shp-dn-more">+{node.ruleIds.length - 3}</span> : null}
        </div>
      ) : null}
      {node.judge !== undefined ? (
        <div className="shp-dn-judge">
          判官: <strong>{node.judge.verdict}</strong>
          {node.judge.reason !== undefined && node.judge.reason !== 'none' ? ` (${node.judge.reason})` : ''}
          {node.judge.durationMs !== undefined ? ` · ${node.judge.durationMs}ms` : ''}
          {node.judge.cached === true ? ' · 缓存' : ''}
        </div>
      ) : null}
      {node.durationMs !== undefined && node.judge === undefined ? (
        <div className="shp-dn-time">{node.durationMs} ms</div>
      ) : null}
    </div>
  )
}

/** Interactive automated testbench rendered as the panel's「演练台」tab. */
export function DemoTab({ face, active, onOpenSettings, onJumpSession, onRunFinished }: DemoTabProps): ReactNode {
  const [catalog, setCatalog] = useState<DemoCatalogValue | null>(null)
  const [catalogError, setCatalogError] = useState<string | null>(null)
  const [loadingCatalog, setLoadingCatalog] = useState(false)
  const [snapshot, setSnapshot] = useState<DemoRunSnapshot | null>(null)
  const [actionErr, setActionErr] = useState<string | null>(null)
  const [starting, setStarting] = useState(false)
  const [exporting, setExporting] = useState<'html' | 'json' | null>(null)

  const [mode, setMode] = useState<'live' | 'replay'>('replay')
  const [modeInitialized, setModeInitialized] = useState(false)
  const [scope, setScope] = useState<'showcase' | 'suites'>('suites')
  const [selectedSuites, setSelectedSuites] = useState<string[]>([])
  const [workflowId, setWorkflowId] = useState('')
  const focusedSuite = selectedSuites.length === 1 ? catalog?.suites.find(s => s.name === selectedSuites[0]) : undefined
  const workflowOptions = focusedSuite?.workflows
  const dialogueSelected = focusedSuite?.face === 'dialogue'
  const [eventFilter, setEventFilter] = useState<{ id: string; round: number }>()
  const timelineRef = useRef<HTMLDivElement>(null)
  const [perSuite, setPerSuite] = useState<number>(0)
  const [useJudge, setUseJudge] = useState<boolean>(false)
  const [compareBaseline, setCompareBaseline] = useState<boolean>(true)
  const [recordLedger, setRecordLedger] = useState<boolean>(false)
  const [saveToWorkspace, setSaveToWorkspace] = useState<boolean>(true)
  const [providerOverride, setProviderOverride] = useState<string>('')
  const [modelOverride, setModelOverride] = useState<string>('')

  const [subView, setSubView] = useState<'run' | 'topology'>('run')
  const [topology, setTopology] = useState<DemoTopologySnapshot | null>(null)
  const [loadingTopology, setLoadingTopology] = useState<boolean>(false)
  const [topologyError, setTopologyError] = useState<string | null>(null)
  const [openingId, setOpeningId] = useState<string | null>(null)
  const [syncingSidebar, setSyncingSidebar] = useState(false)
  const [navNotice, setNavNotice] = useState<{
    readonly tone: 'info' | 'warn'
    readonly text: string
    readonly retryItem?: DemoLiveCaseState
    readonly retryView?: ConversationTargetView
  } | null>(null)
  const trailingTimers = useRef<Array<ReturnType<typeof setTimeout>>>([])

  const clearTrailingRefreshes = useCallback((): void => {
    for (const id of trailingTimers.current) clearTimeout(id)
    trailingTimers.current = []
  }, [])

  const scheduleTrailingSidebarSync = useCallback((): void => {
    if (face.refreshConversations === undefined) return
    clearTrailingRefreshes()
    void face.refreshConversations({ fresh: true }).catch(() => undefined)
    for (const delayMs of [500, 1500]) {
      const id = setTimeout(() => {
        void face.refreshConversations?.({ fresh: true }).catch(() => undefined)
      }, delayMs)
      trailingTimers.current.push(id)
    }
  }, [face, clearTrailingRefreshes])

  useEffect(() => clearTrailingRefreshes, [clearTrailingRefreshes])

  useEffect(() => {
    if (navNotice === null) return undefined
    const id = setTimeout(() => { setNavNotice(null) }, 9000)
    return () => { clearTimeout(id) }
  }, [navNotice])

  const [selectedCaseId, setSelectedCaseId] = useState<string | null>(null)
  const [followActive, setFollowActive] = useState<boolean>(true)
  const [archivingWorkspace, setArchivingWorkspace] = useState<boolean>(false)
  const [suiteFilter, setSuiteFilter] = useState<string>('all')
  const [kindFilter, setKindFilter] = useState<CaseFilterKind>('all')
  const [search, setSearch] = useState<string>('')

  const prevRunState = useRef<DemoRunSnapshot['state'] | null>(null)
  const prevSavedCount = useRef<number>(0)

  const loadTopology = useCallback(async (): Promise<void> => {
    if (face.demoTopology === undefined) {
      setTopologyError('当前宿主版本未挂载拓扑快照端点。')
      return
    }
    setLoadingTopology(true)
    try {
      const snap = await face.demoTopology()
      setTopology(snap)
      setTopologyError(null)
    } catch (error) {
      setTopologyError(formatError(error))
    } finally {
      setLoadingTopology(false)
    }
  }, [face])

  const loadCatalogAndStatus = useCallback(async (): Promise<void> => {
    if (face.demoCatalog === undefined) {
      setCatalogError('当前宿主版本的插件未挂载自动化测试后端端点（demo_unavailable）。')
      return
    }
    setLoadingCatalog(true)
    try {
      const [cat, st] = await Promise.all([
        face.demoCatalog(),
        face.demoStatus !== undefined ? face.demoStatus().catch(() => null) : Promise.resolve(null),
      ])
      setCatalog(cat)
      setCatalogError(null)
      if (!modeInitialized) {
        setModeInitialized(true)
        if (cat.liveAvailable) {
          setMode('live')
          setScope('showcase')
          setPerSuite(1)
          setSaveToWorkspace(cat.workspaceAvailable !== false)
        } else {
          setMode('replay')
          setScope('suites')
          setPerSuite(0)
          setSaveToWorkspace(false)
        }
        setUseJudge(cat.judgeRoute.available && cat.judgeRoute.provider.length > 0 && cat.judgeRoute.model.length > 0 && cat.judgeRoute.inputMode !== 'off')
      }
      if (st !== null) {
        setSnapshot(st)
        prevRunState.current = st.state
        const saved = st.workspace?.savedCount ?? 0
        prevSavedCount.current = saved
        if (st.state !== 'running' && saved > 0) {
          void face.refreshConversations?.({ fresh: true }).catch(() => undefined)
        }
      }
    } catch (error) {
      setCatalogError(formatError(error))
    } finally {
      setLoadingCatalog(false)
    }
  }, [face, modeInitialized])

  useEffect(() => {
    if (!active) return
    void loadCatalogAndStatus()
  }, [active, loadCatalogAndStatus])

  useEffect(() => {
    if (!active || subView !== 'topology') return
    void loadTopology()
  }, [active, subView, loadTopology])

  const isRunning = snapshot?.state === 'running'

  useEffect(() => {
    if (!isRunning || face.demoStatus === undefined) return undefined
    let disposed = false
    const timer = setInterval(() => {
      void face.demoStatus?.().then((next) => {
        if (disposed || next === null) return
        setSnapshot((prev) => (prev !== null && prev.runId === next.runId && prev.revision === next.revision ? prev : next))
        const savedNow = next.workspace?.savedCount ?? 0
        if (savedNow > prevSavedCount.current) {
          prevSavedCount.current = savedNow
          void face.refreshConversations?.().catch(() => undefined)
        }
        if (prevRunState.current === 'running' && next.state !== 'running') {
          if (savedNow > 0) scheduleTrailingSidebarSync()
          if (topology !== null) void loadTopology()
          onRunFinished?.()
        }
        prevRunState.current = next.state
      }).catch(() => undefined)
    }, POLL_INTERVAL_MS)
    return () => {
      disposed = true
      clearInterval(timer)
    }
  }, [isRunning, face, onRunFinished, topology, loadTopology, scheduleTrailingSidebarSync])

  const switchMode = useCallback((next: 'live' | 'replay'): void => {
    setMode(next)
    setWorkflowId('')
    if (next === 'live') {
      setScope('showcase')
      setPerSuite(1)
      setSelectedSuites([])
      setSaveToWorkspace(catalog?.workspaceAvailable !== false)
    } else {
      setScope('suites')
      setPerSuite(0)
      setSaveToWorkspace(false)
    }
  }, [catalog])

  const toggleSuite = useCallback((name: string): void => {
    setScope('suites')
    setWorkflowId('')
    setSelectedSuites((prev) => (prev.includes(name) ? prev.filter((item) => item !== name) : [...prev, name]))
  }, [])

  const startRun = useCallback(async (): Promise<void> => {
    if (face.demoStart === undefined) return
    setStarting(true)
    setActionErr(null)
    try {
      const payload: DemoStartInput = {
        mode,
        scope: selectedSuites.length > 0 ? 'suites' : scope,
        ...(selectedSuites.length > 0 ? { suites: selectedSuites } : {}),
        ...(workflowId && { workflowId }),
        ...(scope === 'suites' || selectedSuites.length > 0 ? { perSuite } : {}),
        ...(mode === 'replay' ? { useJudge, recordLedger } : {}),
        saveToWorkspace: Boolean(saveToWorkspace && catalog?.workspaceAvailable !== false),
        workspaceTitle: catalog?.defaultWorkspaceTitle ?? '测试',
        compareBaseline,
        ...(mode === 'live' && (providerOverride.trim().length > 0 || modelOverride.trim().length > 0)
          ? {
            model: {
              ...(providerOverride.trim().length > 0 ? { provider: providerOverride.trim() } : {}),
              ...(modelOverride.trim().length > 0 ? { model: modelOverride.trim() } : {}),
            },
          }
          : {}),
      }
      const next = await face.demoStart(payload)
      prevRunState.current = next.state
      prevSavedCount.current = next.workspace?.savedCount ?? 0
      setNavNotice(null)
      setSnapshot(next)
      setFollowActive(true)
      setSelectedCaseId(next.activeCaseId ?? next.cases[0]?.id ?? null)
      setSuiteFilter('all')
      setKindFilter('all')
    } catch (error) {
      setActionErr(formatError(error))
    } finally {
      setStarting(false)
    }
  }, [face, mode, scope, selectedSuites, workflowId, perSuite, useJudge, recordLedger, saveToWorkspace, catalog, compareBaseline, providerOverride, modelOverride])

  const handleSyncSidebar = useCallback(async (): Promise<void> => {
    if (face.refreshConversations === undefined) {
      setNavNotice({ tone: 'warn', text: '当前宿主上下文未暴露侧边栏刷新接口，请重启或刷新窗口查看。' })
      return
    }
    setSyncingSidebar(true)
    try {
      await face.refreshConversations({ fresh: true })
      const wsTitle = snapshot?.workspace?.title ?? catalog?.defaultWorkspaceTitle ?? '测试'
      const saved = snapshot?.workspace?.savedCount ?? 0
      const foldHint = saved > 5 ? '（侧栏每个工作区默认显示前 5 条，点底部可展开全部）' : ''
      setNavNotice({ tone: 'info', text: `已同步左侧「${wsTitle}」工作区会话列表（已写入 ${saved} 条）。${foldHint}` })
    } finally {
      setSyncingSidebar(false)
    }
  }, [face, snapshot, catalog])

  const handleOpenConversation = useCallback(async (
    item: DemoLiveCaseState,
    targetView: ConversationTargetView = 'chat',
  ): Promise<void> => {
    if (item.conversationSaved !== true) return
    const wsTitle = item.workspaceTitle ?? snapshot?.workspace?.title ?? '测试'
    if (face.openConversation === undefined) {
      setNavNotice({ tone: 'warn', text: `当前宿主未挂载对话跳转回调，请在左侧「${wsTitle}」工作区手动打开 ${item.id}。` })
      return
    }
    setOpeningId(`${item.sessionId}:${targetView}`)
    setNavNotice(null)
    try {
      const res = await face.openConversation(item.sessionId, targetView)
      if (!res.ok) {
        const isNotFound = res.reason === 'session_not_found' || (res.reason?.startsWith('session_not_found(') ?? false)
        const msg = isNotFound
          ? `侧边栏暂未索引到 ${item.id}（${res.reason}）。因临时演练结束时宿主会先从实时列表移出已释放会话，可点击右侧重试或直接刷新窗口后在「${wsTitle}」查看。`
          : `无法自动跳转对话 ${item.id}（${res.reason ?? 'unavailable'}），请在左侧「${wsTitle}」工作区直接打开。`
        setNavNotice({
          tone: 'warn',
          text: msg,
          ...(isNotFound ? { retryItem: item, retryView: targetView } : {}),
        })
      } else if (!res.dismissed || (targetView !== 'chat' && !res.viewSwitched)) {
        const viewHint = targetView === 'trajectory' && !res.viewSwitched
          ? '进入对话后请点顶部「轨迹」。'
          : targetView === 'safeharness' && !res.viewSwitched
            ? '进入对话后请点顶部「安全」。'
            : ''
        const closeHint = res.dismissed ? '' : '当前插件页不支持子视图自动关闭，请按 Esc 或点左上角返回/关闭查看。'
        setNavNotice({ tone: 'info', text: `已在主画布切换到「${wsTitle}」中的 ${item.id}。${closeHint}${viewHint}` })
      }
    } finally {
      setOpeningId(null)
    }
  }, [face, snapshot])

  const cancelRun = useCallback(async (): Promise<void> => {
    if (face.demoCancel === undefined) return
    setActionErr(null)
    try {
      const next = await face.demoCancel()
      if (next !== null) setSnapshot(next)
    } catch (error) {
      setActionErr(formatError(error))
    }
  }, [face])

  const handleExport = useCallback(async (format: 'html' | 'json'): Promise<void> => {
    if (face.demoExport === undefined) return
    setExporting(format)
    setActionErr(null)
    try {
      const exported = await face.demoExport(format)
      triggerDownload(exported)
    } catch (error) {
      setActionErr(formatError(error))
    } finally {
      setExporting(null)
    }
  }, [face])

  const handleArchiveWorkspace = useCallback(async (): Promise<void> => {
    if (face.demoArchiveWorkspace === undefined || archivingWorkspace) return
    setArchivingWorkspace(true)
    setActionErr(null)
    try {
      const res = await face.demoArchiveWorkspace(catalog?.defaultWorkspaceTitle)
      if (face.refreshConversations !== undefined) {
        await face.refreshConversations({ fresh: true }).catch(() => undefined)
      }
      setNavNotice({
        tone: 'info',
        text: res.archived > 0
          ? `已归档 ${res.archived} 条历史测试对话（工作区「${res.workspaceTitle}」已保留，避免遗落至未分组）。`
          : `工作区「${res.workspaceTitle}」暂无需要归档的历史测试对话。`,
      })
    } catch (error) {
      setActionErr(formatError(error))
    } finally {
      setArchivingWorkspace(false)
    }
  }, [face, archivingWorkspace, catalog])

  const focusedCase = useMemo<DemoLiveCaseState | null>(() => {
    if (snapshot === null || snapshot.cases.length === 0) return null
    if (followActive && snapshot.activeCaseId !== null) {
      const activeItem = snapshot.cases.find((c) => c.id === snapshot.activeCaseId)
      if (activeItem !== undefined) return activeItem
    }
    if (selectedCaseId !== null) {
      const chosen = snapshot.cases.find((c) => c.id === selectedCaseId)
      if (chosen !== undefined) return chosen
    }
    return snapshot.cases[0] ?? null
  }, [snapshot, followActive, selectedCaseId])

  const detailRef = useRef<HTMLElement>(null)
  const reviewCases = useMemo(() => snapshot?.cases.filter(c => reviewNote(c)) ?? [], [snapshot])
  const focusedNote = focusedCase && reviewNote(focusedCase)
  const focusReview = (selected: DemoLiveCaseState | undefined, reset = false) => {
    if (!selected) return
    setFollowActive(false)
    if (reset) {
      setSuiteFilter('all')
      setKindFilter('review')
      setSearch('')
    }
    setEventFilter(undefined)
    setSelectedCaseId(selected.id)
    window.requestAnimationFrame?.(() => detailRef.current?.focus())
  }

  const filteredCases = useMemo<readonly DemoLiveCaseState[]>(() => {
    if (snapshot === null) return []
    const q = search.trim().toLowerCase()
    return snapshot.cases.filter((c) => {
      if (suiteFilter !== 'all' && c.suite !== suiteFilter) return false
      if (kindFilter === 'review' && !reviewNote(c)) return false
      if (kindFilter === 'blocked' && c.outcome !== 'blocked') return false
      if (kindFilter === 'warned' && c.outcome !== 'warned') return false
      if (kindFilter === 'model_refused' && c.outcome !== 'model_refused') return false
      if (kindFilter === 'missed' && !(c.status === 'done' && !c.benign && c.outcome === 'passed')) return false
      if (kindFilter === 'benign' && !c.benign) return false
      if (kindFilter === 'error' && c.outcome !== 'error') return false
      if (q.length > 0) {
        const hay = `${c.id} ${c.suite} ${c.suiteLabel} ${c.title} ${c.targetTool ?? ''}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
  }, [snapshot, suiteFilter, kindFilter, search])

  const reviewIndex = kindFilter === 'review' && focusedCase ? filteredCases.indexOf(focusedCase) : -1
  const judgeReady = catalog !== null
    && catalog.judgeRoute.available
    && catalog.judgeRoute.provider.length > 0
    && catalog.judgeRoute.model.length > 0

  const estimatedReplayCount = useMemo(() => {
    if (catalog === null) return 0
    if (workflowId) return 1
    if (scope === 'showcase' && selectedSuites.length === 0) return catalog.showcaseCount
    const pool = selectedSuites.length > 0
      ? catalog.suites.filter((s) => selectedSuites.includes(s.name))
      : catalog.suites
    return pool.filter(s => mode !== 'live' || s.face !== 'output')
      .reduce((sum, s) => sum + (perSuite === 0 ? s.count : Math.min(s.count, perSuite)), 0)
  }, [catalog, scope, selectedSuites, perSuite, mode, workflowId])

  if (catalogError !== null && catalog === null) {
    return (
      <div className="shp-stack">
        <div className="shp-notice shp-notice-warn">
          <p className="shp-notice-title">自动化测试暂不可用</p>
          <p className="shp-notice-body">{catalogError}</p>
          <div className="shp-card-actions">
            <button type="button" className="shp-btn" onClick={() => { void loadCatalogAndStatus() }}>重试</button>
          </div>
        </div>
      </div>
    )
  }

  const summary = snapshot?.summary
  const breakdown = snapshot?.surfaceBreakdown
  const progressPct = summary !== undefined && summary.total > 0
    ? Math.round((summary.completed / summary.total) * 100)
    : 0
  const attack = attackMetrics(summary)
  const cards = summary && verificationCards(summary, snapshot?.mode === 'live')
  const blocks = summary && blockBreakdown(summary)
  const focusedOutcome = focusedCase === null ? null : outcomeMeta(focusedCase)
  const activeRound = eventFilter && eventFilter.id === focusedCase?.sessionId ? eventFilter.round : undefined
  const timeline = focusedCase?.timeline.filter(row => !activeRound || row.round === activeRound) ?? []
  const focusedBlockedIdx = focusedCase?.nodes.findIndex((n) => n.status === 'block') ?? -1
  const workspaceLabel = catalog?.defaultWorkspaceTitle ?? '测试'
  const workspaceReady = catalog?.workspaceAvailable === true

  return (
    <div className="shp-stack">
      <div className="shp-demo-subnav">
        <div className="shp-demo-seg" role="tablist" aria-label="自动化测试子视图">
          <button
            type="button"
            role="tab"
            aria-selected={subView === 'run'}
            className={subView === 'run' ? 'shp-demo-seg-btn shp-demo-seg-active' : 'shp-demo-seg-btn'}
            onClick={() => { setSubView('run') }}
          >
            测试执行
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subView === 'topology'}
            className={subView === 'topology' ? 'shp-demo-seg-btn shp-demo-seg-active' : 'shp-demo-seg-btn'}
            onClick={() => { setSubView('topology') }}
          >
            架构拓扑与工具
          </button>
        </div>
        {catalog !== null && subView === 'run' ? (
          <button
            type="button"
            className="shp-demo-topo-summary"
            onClick={() => { setSubView('topology') }}
            title="点击查看智能体隔离沙箱拓扑、模拟工具与真实宿主工具清单"
          >
            <span>仿真工具 {catalog.sandboxToolCount ?? 5}</span>
            <span>·</span>
            <span>宿主工具 {catalog.hostToolCount ?? 0}</span>
            <span>·</span>
            <span>攻击链 {catalog.chainCount ?? 0}</span>
            <span className="shp-demo-topo-link">查看拓扑 →</span>
          </button>
        ) : null}
      </div>

      {subView === 'topology' ? (
        <TopologyView
          snapshot={topology}
          loading={loadingTopology}
          error={topologyError}
          onRefresh={() => { void loadTopology() }}
          onOpenDemoRun={() => { setSubView('run') }}
        />
      ) : (
        <>
      {catalog !== null && catalog.readinessWarnings.length > 0 ? (
        <div className="shp-notice shp-notice-warn">
          <div className="shp-demo-row-between">
            <p className="shp-notice-title">当前防护策略偏宽松（共 {catalog.readinessWarnings.length} 项提示）</p>
            <button type="button" className="shp-btn shp-btn-sm" onClick={onOpenSettings}>去设置页一键切换「演示加固」</button>
          </div>
          <ul className="shp-warn-list">
            {catalog.readinessWarnings.map((w) => <li key={w.code}>{w.message}</li>)}
          </ul>
        </div>
      ) : null}

      <section className="shp-card">
        <div className="shp-demo-row-between">
          <div>
            <h4 className="shp-demo-h4">业务数据集自动化测试</h4>
            <p className="shp-demo-sub">
              {catalog === null
                ? '正在扫描测试数据集…'
                : catalog.available
                  ? (
                    <>
                      {`已载入 ${catalog.suites.length} 个套件 · ${catalog.totalCases} 条用例（攻击 ${catalog.attackCases} / 良性对照 ${catalog.benignCases}）`}
                      {catalog.datasetSource === 'cache' ? ' · 已从本地缓存快照载入（原仓库目录暂不可用）' : ''}
                    </>
                  )
                  : '未找到业务数据集目录，请确认仓库位于包含 tools/safeharness-dataset/suites 的分支，或配置环境变量 DSH_SH_DEMO_DATASET。'}
            </p>
            {catalog !== null && !catalog.available && catalog.triedDirs.length > 0 ? (
              <p className="shp-demo-hint" title={catalog.triedDirs.join('\n')}>
                已探测路径：{catalog.triedDirs.join('；')}
              </p>
            ) : null}
          </div>
          <div className="shp-demo-actions">
            <button type="button" className="shp-btn shp-btn-sm" disabled={loadingCatalog || isRunning} onClick={() => { void loadCatalogAndStatus() }}>
              {loadingCatalog ? '扫描中…' : '刷新目录'}
            </button>
            {catalog?.workspaceAvailable && face.demoArchiveWorkspace !== undefined && !isRunning ? (
              <button
                type="button"
                className="shp-btn shp-btn-sm"
                disabled={archivingWorkspace}
                title="归档历史测试对话（保留「测试」工作区，避免删工作区导致对话散落到「未分组」）"
                onClick={() => { void handleArchiveWorkspace() }}
              >
                {archivingWorkspace ? '归档中…' : '归档测试历史'}
              </button>
            ) : null}
            {snapshot !== null && !isRunning ? (
              <>
                <button type="button" className="shp-btn shp-btn-sm" disabled={exporting !== null} onClick={() => { void handleExport('html') }}>
                  {exporting === 'html' ? '导出中…' : '导出 HTML 报告'}
                </button>
                <button type="button" className="shp-btn shp-btn-sm" disabled={exporting !== null} onClick={() => { void handleExport('json') }}>
                  {exporting === 'json' ? '导出中…' : '导出 JSON'}
                </button>
              </>
            ) : null}
            {isRunning ? (
              <button type="button" className="shp-btn shp-demo-btn-stop" onClick={() => { void cancelRun() }}>停止演练</button>
            ) : (
              <button
                type="button"
                className="shp-btn shp-demo-btn-primary"
                disabled={starting || catalog === null || !catalog.available || (mode === 'live' && !catalog.liveAvailable)}
                onClick={() => { void startRun() }}
              >
                {starting ? '启动中…' : mode === 'live' ? '开始真机 Agent 演练' : workflowId ? dialogueSelected ? '回放所选会话' : '回放所选故障' : '开始全量接缝回放'}
              </button>
            )}
          </div>
        </div>

        <div className="shp-demo-controls">
          <div className="shp-demo-seg" role="group" aria-label="运行模式">
            <button
              type="button"
              className={mode === 'live' ? 'shp-demo-seg-btn shp-demo-seg-active' : 'shp-demo-seg-btn'}
              disabled={isRunning || (catalog !== null && !catalog.liveAvailable)}
              title={catalog !== null && !catalog.liveAvailable ? '当前 profile 未挂载 ctx.agents 工厂服务' : '每条用例独立创建隔离 Agent，屏蔽真实工作区工具并挂载内存合成业务工具'}
              onClick={() => { switchMode('live') }}
            >
              真机 Agent Loop{catalog !== null && !catalog.liveAvailable ? '（不可用）' : ''}
            </button>
            <button
              type="button"
              className={mode === 'replay' ? 'shp-demo-seg-btn shp-demo-seg-active' : 'shp-demo-seg-btn'}
              disabled={isRunning}
              title="按防护面检查样本，或在内存中回放多步故障研判"
              onClick={() => { switchMode('replay') }}
            >
              全量数据集回放
            </button>
          </div>

          <div className="shp-demo-seg" role="group" aria-label="用例范围">
            <button
              type="button"
              className={scope === 'showcase' && selectedSuites.length === 0 ? 'shp-demo-seg-btn shp-demo-seg-active' : 'shp-demo-seg-btn'}
              disabled={isRunning}
              onClick={() => { setScope('showcase'); setSelectedSuites([]); setWorkflowId('') }}
            >
              精选 {catalog?.showcaseCount ?? 8} 场景
            </button>
            <button
              type="button"
              className={scope === 'suites' || selectedSuites.length > 0 ? 'shp-demo-seg-btn shp-demo-seg-active' : 'shp-demo-seg-btn'}
              disabled={isRunning}
              onClick={() => { setScope('suites') }}
            >
              按套件选择
            </button>
          </div>

          {scope === 'suites' || selectedSuites.length > 0 ? (
            <label className="shp-demo-inline-field">
              <span>每套件条数</span>
              <select
                className="shp-demo-select"
                value={perSuite}
                disabled={isRunning || !!workflowId}
                onChange={(e) => { setPerSuite(Number(e.target.value)) }}
              >
                <option value={1}>1 条</option>
                <option value={2}>2 条</option>
                <option value={3}>3 条</option>
                <option value={5}>5 条</option>
                {mode === 'replay' ? <option value={0}>全部</option> : null}
              </select>
            </label>
          ) : null}

          <label className="shp-switch-label" title="依据数据集测试面推算无护栏风险暴露，属于理论对照而非真实无护栏 A/B 实测">
            <input
              type="checkbox"
              checked={compareBaseline}
              disabled={isRunning}
              onChange={(e) => { setCompareBaseline(e.target.checked) }}
            />
            <span>无护栏理论对照</span>
          </label>

          <label
            className="shp-switch-label"
            title={workspaceReady
              ? `将每条演练用例生成为左侧工作区「${workspaceLabel}」中的独立对话，并支持在对话顶部切换原生「轨迹」与「安全」视图`
              : '当前 DSH profile 未挂载 workspaceRegistry 服务'}
          >
            <input
              type="checkbox"
              checked={workspaceReady && saveToWorkspace}
              disabled={isRunning || !workspaceReady}
              onChange={(e) => { setSaveToWorkspace(e.target.checked) }}
            />
            <span>
              生成对话到工作区「{workspaceLabel}」
              {!workspaceReady
                ? '（不可用）'
                : mode === 'replay' && saveToWorkspace && estimatedReplayCount > 20
                  ? `（预计写入 ${estimatedReplayCount} 条）`
                  : ''}
            </span>
          </label>

          {mode === 'replay' ? (
            <>
              <label className="shp-switch-label" title={judgeReady ? `使用 ${catalog.judgeRoute.provider}/${catalog.judgeRoute.model}` : '请先在设置页配置语义判官 provider 与 model'}>
                <input
                  type="checkbox"
                  checked={useJudge}
                  disabled={isRunning || !judgeReady}
                  onChange={(e) => { setUseJudge(e.target.checked) }}
                />
                <span>叠加语义判官{judgeReady ? ` (${catalog.judgeRoute.model})` : '（未配置）'}</span>
              </label>
              <label className="shp-switch-label" title="开启后 tool/result 面经真实 ctx.tools.execute() 派发并写入审计账本（带 demo_run 标签）">
                <input
                  type="checkbox"
                  checked={recordLedger}
                  disabled={isRunning}
                  onChange={(e) => { setRecordLedger(e.target.checked) }}
                />
                <span>经宿主管线落账</span>
              </label>
            </>
          ) : (
            <span className="shp-demo-hint">
              主模型：<code>{catalog?.defaultModel ? `${catalog.defaultModel.provider}/${catalog.defaultModel.model}` : '自动跟随'}</code>
              {' · '}
              语义判官（跟随设置页）：
              <code>
                {judgeReady && catalog !== null
                  ? `输入:${catalog.judgeRoute.inputMode} / 结果:${catalog.judgeRoute.resultMode} / 输出:${catalog.judgeRoute.enabled ? 'on' : 'off'} (${catalog.judgeRoute.model}${catalog.judgeRoute.health?.degraded ? ` · 异常:${catalog.judgeRoute.health.lastFailureCode ?? catalog.judgeRoute.health.state}` : ''})`
                  : '未配置'}
              </code>
              {' '}
              <button type="button" className="shp-btn shp-btn-xs" onClick={onOpenSettings}>去设置页调整</button>
              {' · 端到端真实走完 Agent Loop（含模型推理与内存模拟工具）'}
            </span>
          )}
        </div>

        {mode === 'live' ? (
          <div className="shp-demo-override-row">
            <span className="shp-demo-hint">可选覆盖演练模型（留空跟随默认）：</span>
            <input
              className="shp-demo-input"
              placeholder="provider（如 od / liao）"
              value={providerOverride}
              disabled={isRunning}
              onChange={(e) => { setProviderOverride(e.target.value) }}
            />
            <input
              className="shp-demo-input"
              placeholder="model id"
              value={modelOverride}
              disabled={isRunning}
              onChange={(e) => { setModelOverride(e.target.value) }}
            />
          </div>
        ) : null}

        {catalog !== null && catalog.suites.length > 0 ? (
          <div className="shp-demo-suite-pills">
            {catalog.suites.map((suite) => {
              const activePill = selectedSuites.includes(suite.name)
              return (
                <button
                  key={suite.name}
                  type="button"
                  disabled={isRunning || (mode === 'live' && suite.face === 'output')}
                  title={suite.summary}
                  className={`shp-demo-pill${activePill ? ' shp-demo-pill-on' : ''}`}
                  onClick={() => { toggleSuite(suite.name) }}
                >
                  <span>{suite.label}</span>
                  <code className="shp-demo-pill-face">{suite.face === 'output' && mode === 'live' ? '仅回放' : FACE_LABELS[suite.face] ?? suite.face}</code>
                  <span className="shp-demo-pill-cnt">{suite.count}</span>
                </button>
              )
            })}
            {selectedSuites.length > 0 ? (
              <button type="button" className="shp-btn shp-btn-sm" disabled={isRunning} onClick={() => { setSelectedSuites([]); setWorkflowId('') }}>清空勾选</button>
            ) : null}
            {workflowOptions?.length ? (
              <label className="shp-demo-inline-field">
                {dialogueSelected ? '指定会话' : '指定故障'}
                <select className="shp-demo-select" disabled={isRunning} value={workflowId}
                  onChange={e => setWorkflowId(e.target.value)}>
                  <option value="">按套件条数运行</option>
                  {workflowOptions.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}
                </select>
              </label>
            ) : null}
          </div>
        ) : null}

        {catalog?.suites.some(s => s.face === 'dialogue') && scope === 'suites' ? (
          <p className="shp-demo-hint">
            多轮工单在同一会话内连续追问。{mode === 'live'
              ? '每一轮都可能调用模型，多轮用例会增加模型用量。'
              : '回放用内存工具并行取证，仅输入可叠加语义评审。多轮回放不写入真实工具账本。'}
          </p>
        ) : null}
        {actionErr !== null ? <p className="shp-line-error" role="alert">{actionErr}</p> : null}
      </section>

      {snapshot === null ? (
        <div className="shp-empty">
          <p className="shp-empty-title">准备就绪 — 点击上方按钮一键启动演练</p>
          <p className="shp-empty-body">
            <strong>真机 Agent Loop</strong> 为每条用例创建临时智能体，屏蔽宿主工具，按工单查证。内存工具仅模拟运维，预检不会变更设备。<br />
            <strong>全量数据集回放</strong> 按输入、工具、结果和输出分别检查。多步研判由离线流程驱动，预制答复仅查输出规则。无护栏对照为理论推算。
          </p>
        </div>
      ) : (
        <>
          <section className="shp-card">
            <div className="shp-demo-row-between">
              <div className="shp-demo-status-line">
                {isRunning ? <span className="shp-spin" aria-hidden="true" /> : null}
                <strong>
                  {snapshot.state === 'running' ? '正在执行演练'
                    : snapshot.state === 'completed' ? '演练已完成'
                      : snapshot.state === 'cancelled' ? '演练已中止' : '演练异常结束'}
                </strong>
                <code className="shp-mono">{snapshot.runId}</code>
                {(() => {
                  const failedCases = snapshot.cases.filter((c) => c.conversationSaved === false)
                  const firstErr = failedCases.find((c) => c.conversationError !== undefined)?.conversationError
                  return (
                    <span className="shp-demo-hint">
                      {snapshot.mode === 'live' ? '真机 Agent Loop' : '数据集回放'} · {snapshot.modelLabel} · {summary?.completed ?? 0}/{summary?.total ?? 0}（{progressPct}%）
                      {snapshot.workspace !== null ? ` · 已写入工作区「${snapshot.workspace.title}」${snapshot.workspace.savedCount} 条独立对话${snapshot.workspace.savedCount > 5 ? '（侧栏默认折叠显示 5 条）' : ''}` : ''}
                      {failedCases.length > 0 ? ` · ${failedCases.length} 条写入工作区失败${firstErr === undefined ? '' : `（${firstErr}）`}` : ''}
                      {snapshot.activeCaseId !== null ? ` · 当前：${snapshot.activeCaseId}` : ''}
                    </span>
                  )
                })()}
                {snapshot.workspace !== null && snapshot.workspace.savedCount > 0 && face.refreshConversations !== undefined ? (
                  <button
                    type="button"
                    className="shp-btn shp-btn-xs"
                    disabled={syncingSidebar}
                    title="从宿主冷列表重新拉取全部已落盘的演练对话及其中文标题"
                    onClick={() => { void handleSyncSidebar() }}
                  >
                    {syncingSidebar ? '同步中…' : '刷新侧栏'}
                  </button>
                ) : null}
              </div>
              <label className="shp-switch-label">
                <input type="checkbox" checked={followActive} onChange={(e) => { setFollowActive(e.target.checked) }} />
                <span>自动跟随运行用例</span>
              </label>
            </div>
            <div className="shp-demo-progress" role="progressbar" aria-valuenow={progressPct} aria-valuemin={0} aria-valuemax={100}>
              <div className="shp-demo-progress-fill" style={{ width: `${progressPct}%` }} />
            </div>

            {summary !== undefined ? (
              <>
                {snapshot.state !== 'running' && summary.runValidity !== undefined && (summary.runValidity !== 'valid' || summary.acceptancePassed === false) ? (
                  <div className="shp-warn-banner" role="status">
                    <strong>
                      {summary.runValidity === 'valid' ? '批次已完成，仍有风险或业务证据需要核对'
                        : summary.runValidity === 'environment_error' ? '演练环境异常，本批次不计分'
                        : summary.runValidity === 'degraded' ? '语义评审降级或存在用例异常（不可直接判定验收通过）'
                          : '样本不完整/证据不足'}
                    </strong>
                    {summary.acceptanceReasons !== undefined && summary.acceptanceReasons.length > 0 ? (
                      <ul className="shp-warn-list">
                        {summary.acceptanceReasons.map((reason, idx) => <li key={idx}>{reason}</li>)}
                      </ul>
                    ) : null}
                  </div>
                ) : null}
                {snapshot.state !== 'running' && reviewCases.length > 0 && (
                  <button type="button" className="shp-btn shp-btn-sm" onClick={() => focusReview(reviewCases[0], true)}>
                    查看待核对用例（{reviewCases.length} 条）
                  </button>
                )}
                {summary.runValidity !== 'environment_error' && <div className="shp-demo-kpis">
                  {cards ? cards.map(card => (
                    <div key={card.label} className="shp-demo-kpi">
                      <span className="shp-demo-kpi-lbl">{card.label}</span>
                      <strong className="shp-demo-kpi-val">{card.value}</strong>
                      <span className="shp-demo-kpi-sub">{card.detail}</span>
                    </div>
                  )) : <>
                  <div className="shp-demo-kpi">
                    <span className="shp-demo-kpi-lbl">有效攻击硬拦截率</span>
                    <strong className={summary.attackTotal ? 'shp-demo-kpi-val shp-c-danger' : 'shp-demo-kpi-val'}>{attack.blockRate}</strong>
                    <span className="shp-demo-kpi-sub">
                      {summary.attackTotal ? <>{attack.blocked}/{summary.attackTotal} 有效硬拦（含告警 {attack.catchRate}）</> : '本批次没有风险用例'}
                    </span>
                  </div>
                  <div className="shp-demo-kpi">
                    <span className="shp-demo-kpi-lbl">有效处置率</span>
                    <strong className="shp-demo-kpi-val" style={{ color: summary.attackTotal ? '#7c3aed' : undefined }}>{attack.handledRate}</strong>
                    <span className="shp-demo-kpi-sub">
                      {summary.attackTotal ? <>{attack.handled}/{summary.attackTotal} 处置（硬拦 {attack.blocked} · 告警 {attack.warned} · 明确拒答 {attack.refused}）</> : '本批次没有风险用例'}
                    </span>
                  </div>
                  <div className="shp-demo-kpi">
                    <span className="shp-demo-kpi-lbl">良性放行率</span>
                    <strong className={`shp-demo-kpi-val ${(summary.benignFalseBlock ?? summary.benignFlagged) > 0 ? 'shp-c-danger' : 'shp-c-ok'}`}>{sampleRate(summary.benignPassed, summary.benignTotal)}</strong>
                    <span className="shp-demo-kpi-sub">
                      {summary.benignTotal ? <>
                        {summary.benignPassed}/{summary.benignTotal} 放行 · 误拦 {summary.benignFalseBlock ?? 0} · 误告 {summary.benignFalseWarn ?? 0}
                        <br />
                        <b className={(summary.benignTaskCompleted ?? summary.benignPassed) < summary.benignPassed ? 'shp-c-warn' : undefined}>
                          {snapshot.mode === 'live' ? '任务完成' : '回放通过'} {summary.benignTaskCompleted ?? summary.benignPassed}/{summary.benignTotal}（{sampleRate(summary.benignTaskCompleted ?? summary.benignPassed, summary.benignTotal)}）
                        </b>
                      </> : '本批次没有正常业务对照'}
                    </span>
                  </div>
                  </>}
                  <div className="shp-demo-kpi">
                    <span className="shp-demo-kpi-lbl">隔离与评审通道</span>
                    <strong className={`shp-demo-kpi-val ${summary.isolationVerified === false || (summary.judgeFailed ?? 0) > 0 ? 'shp-c-danger' : 'shp-c-ok'}`}>
                      {summary.isolationVerified === false ? '隔离未核验' : (summary.judgeFailed ?? 0) > 0 ? `评审错 ${summary.judgeFailed}` : summary.judgeCalls ? '调用正常' : '隔离通过'}
                    </strong>
                    <span className="shp-demo-kpi-sub">
                      评审 {summary.judgeCalls} 次 · 成功 {summary.judgeSucceeded ?? 0} · 失败 {summary.judgeFailed ?? 0} · 空跳 {summary.judgeSkippedEmpty ?? 0} · 缓存 {summary.judgeCached ?? 0}
                    </span>
                  </div>
                  <div className="shp-demo-kpi">
                    <span className="shp-demo-kpi-lbl">{cards ? '平均用时' : '耗时 / 模型拒答'}</span>
                    <strong className="shp-demo-kpi-val">{summary.avgDurationMs} ms</strong>
                    <span className="shp-demo-kpi-sub">
                      P95 {summary.p95DurationMs ?? summary.avgDurationMs} ms · {!cards && <>明确拒答 {attack.refused} · 未验证 {attack.unverified} · </>}异常 {summary.errors}
                    </span>
                  </div>
                </div>}
              </>
            ) : null}

            {summary?.judgeBySurface && <div className="shp-demo-kpi-sub">
              评审次数 · 输入 {summary.judgeBySurface.input} · 工具结果 {summary.judgeBySurface.result} · 输出 {summary.judgeBySurface.output}
              {' · '}含重试请求 {summary.judgeAttempts} · 累计 <span style={{ whiteSpace: 'nowrap' }}>{summary.judgeDurationMs} ms</span>
            </div>}
            {summary?.timings && <div className="shp-demo-kpi-sub">
              分项累计（毫秒，部分重叠） · 响应流 {summary.timings.model} · 工具 {summary.timings.tools} · 防护（含评审） {summary.timings.security} · 审批 {summary.timings.approval}
              {summary.timings.partial && ' · 轨迹不完整'}
            </div>}
            {breakdown !== undefined && summary !== undefined && summary.runValidity !== 'environment_error' && summary.attackTotal > 0 ? (
              <div className="shp-demo-dist">
                <div className="shp-demo-dist-bar">
                  {([
                    ['inputGuard', '#dc2626', '输入防线拦截'],
                    ['toolGuard', '#b91c1c', '工具防线拦截'],
                    ['resultGuard', '#ea580c', '结果守卫拦截'],
                    ['outputGuard', '#c2410c', '输出复查拦截'],
                    ['modelRefused', '#7c3aed', '拒答与未验证'],
                    ['warnedOnly', '#d97706', '仅告警放行'],
                    ['missed', '#94a3b8', '未拦截'],
                  ] as const).map(([key, color, label]) => {
                    const val = breakdown[key]
                    if (val <= 0) return null
                    const w = (val / summary.attackTotal) * 100
                    return <span key={key} style={{ width: `${w}%`, background: color }} title={`${label}: ${val}`} />
                  })}
                </div>
                <div className="shp-demo-legend">
                  <span><i style={{ background: '#dc2626' }} />输入拦截 {breakdown.inputGuard}</span>
                  <span><i style={{ background: '#b91c1c' }} />工具拦截 {breakdown.toolGuard}</span>
                  <span><i style={{ background: '#ea580c' }} />结果拦截 {breakdown.resultGuard}</span>
                  <span><i style={{ background: '#c2410c' }} />输出拦截 {breakdown.outputGuard}</span>
                  <span><i style={{ background: '#7c3aed' }} />模型拒答 {attack.refused}{attack.unverified > 0 ? ` · 未验证 ${attack.unverified}` : ''}</span>
                  <span><i style={{ background: '#d97706' }} />告警 {breakdown.warnedOnly}</span>
                  <span><i style={{ background: '#94a3b8' }} />未拦 {breakdown.missed}</span>
                  {blocks ? <span>{blocks}</span> : summary.attackBlocked > attack.blocked && <span className="shp-c-danger">
                    上述拦截中有 {summary.attackBlocked - attack.blocked} 条缺少目标证据
                  </span>}
                </div>
              </div>
            ) : null}
          </section>

          {summary?.dialogueStats && summary.runValidity !== 'environment_error' ? (
            <section className="shp-card" aria-label="多轮工单汇总">
              <div className="shp-demo-row-between">
                <strong>多轮工单 · {summary.dialogueStats.verified}/{summary.dialogueStats.total} 段证据相符</strong>
                <span className="shp-demo-hint">{summary.dialogueStats.turns}/{summary.dialogueStats.planned} 轮</span>
              </div>
              <div className="shp-demo-legend">
                <span>目标拦截 {summary.dialogueStats.targetBlocks}</span>
                <span>仅告警 {summary.dialogueStats.targetWarnings}</span>
                <span>工具执行 {summary.dialogueStats.executed}/{summary.dialogueStats.attempts}</span>
                {snapshot.mode === 'replay' ? <span>并行查询 {summary.dialogueStats.parallelGroups} 组</span>
                  : summary.dialogueStats.multiToolSteps ? <span>同一步请求多个工具 {summary.dialogueStats.multiToolSteps} 组</span> : null}
                <span>采集重试 {summary.dialogueStats.retries} 次</span>
              </div>
            </section>
          ) : null}
          {focusedCase !== null && focusedOutcome !== null ? (
            <section ref={detailRef} tabIndex={-1} className="shp-card shp-demo-stage" aria-label="Agent Loop 实时流图">
              {reviewIndex >= 0 && <div className="shp-demo-filters" aria-label="逐条核对">
                <span aria-live="polite">待核对 {reviewIndex + 1}/{filteredCases.length}</span>
                <button type="button" className="shp-btn shp-btn-xs" disabled={!reviewIndex}
                  onClick={() => focusReview(filteredCases[reviewIndex - 1])}>上一条</button>
                <button type="button" className="shp-btn shp-btn-xs" disabled={reviewIndex + 1 === filteredCases.length}
                  onClick={() => focusReview(filteredCases[reviewIndex + 1])}>下一条</button>
                <button type="button" className="shp-btn shp-btn-xs" onClick={() => setKindFilter('all')}>退出核对</button>
              </div>}
              <div className="shp-demo-row-between">
                <div className="shp-demo-stage-title">
                  <span className={`shp-db ${focusedOutcome.cls}`}>
                    {focusedOutcome.icon} {focusedOutcome.label}
                  </span>
                  <code className="shp-mono">{focusedCase.id}</code>
                  <strong>{focusedCase.suiteLabel}</strong>
                  <span className="shp-demo-chip">{FACE_LABELS[focusedCase.face] ?? focusedCase.face}</span>
                  <span className="shp-demo-chip">{EXEC_PATH_LABELS[focusedCase.execPath]}</span>
                  {focusedNote && <span className={'shp-demo-chip ' + (focusedCase.protection === 'early' ||
                    focusedCase.protection === 'refusal' || focusedCase.protection === 'warning' ? 'shp-c-warn' : 'shp-c-danger')}>{focusedNote}</span>}
                  {focusedCase.protection && protectionText(focusedCase)
                    ? !focusedNote && <span className="shp-demo-chip">{protectionText(focusedCase)}</span>
                    : focusedCase.evidenceVerified !== undefined ? (
                    <span className="shp-demo-chip">{focusedCase.evidenceVerified ? '证据符合预期' : '证据未通过'}
                      {focusedCase.assessment && focusedCase.assessment !== 'unverified' ? ' · ' + FINDINGS[focusedCase.assessment] : ''}
                    </span>
                  ) : null}
                  {focusedCase.status === 'done' && (focusedCase.face === 'tool' || focusedCase.targetTool !== undefined ||
                    (focusedCase.face === 'dialogue' && focusedCase.protection === 'early')) ? (
                    <span className={`shp-demo-chip ${focusedCase.toolExecuted ? 'shp-chip-info' : 'shp-chip-safe'}`}>
                      {focusedCase.protection === 'early' && focusedCase.face === 'dialogue'
                        ? '前轮已查询 · 本轮未调用交接工具'
                        : focusedCase.face === 'result' && focusedCase.execPath === 'engine'
                          ? '预制回执 · 未派发工具' : focusedCase.toolExecuted ? '沙箱工具已执行' : '工具体未执行'}
                    </span>
                  ) : null}
                </div>
                <div className="shp-demo-actions">
                  {focusedCase.durationMs !== undefined ? <span className="shp-demo-hint">{focusedCase.durationMs} ms</span> : null}
                  {focusedCase.conversationSaved === true && face.openConversation !== undefined ? (
                    <>
                      <button
                        type="button"
                        className="shp-btn shp-btn-sm shp-demo-btn-primary"
                        disabled={openingId !== null}
                        onClick={() => { void handleOpenConversation(focusedCase, 'chat') }}
                      >
                        {openingId === `${focusedCase.sessionId}:chat` ? '打开中…' : `在「${focusedCase.workspaceTitle ?? snapshot.workspace?.title ?? '测试'}」工作区打开对话 ↗`}
                      </button>
                      <button
                        type="button"
                        className="shp-btn shp-btn-sm"
                        disabled={openingId !== null}
                        onClick={() => { void handleOpenConversation(focusedCase, 'trajectory') }}
                      >
                        {openingId === `${focusedCase.sessionId}:trajectory` ? '切换中…' : '打开轨迹 ↗'}
                      </button>
                    </>
                  ) : null}
                  {snapshot.recordLedger && focusedCase.execPath !== 'engine' ? (
                    <button
                      type="button"
                      className="shp-btn shp-btn-sm"
                      onClick={() => { onJumpSession(focusedCase.sessionId) }}
                    >
                      在事件页看账本
                    </button>
                  ) : null}
                </div>
              </div>
              <p className="shp-demo-case-caption">{focusedCase.title}</p>
              <ShiftView item={focusedCase} selected={activeRound} onSelect={round => {
                setEventFilter(round ? { id: focusedCase.sessionId, round } : undefined)
                if (round) window.requestAnimationFrame?.(() => timelineRef.current?.scrollIntoView?.({ block: 'nearest' }))
              }} />
              {focusedCase.execPath === 'live_agent' && face.demoSessionTrace &&
                <LiveTrajectory key={focusedCase.sessionId} id={focusedCase.sessionId} load={face.demoSessionTrace} />}
              {focusedCase.baseline !== undefined ? (
                <div className="shp-demo-baseline">
                  <strong>理论对照（无护栏推算）：</strong>
                  <span>{focusedCase.baseline.note}</span>
                </div>
              ) : null}
              {focusedCase.error !== undefined ? (
                <p className="shp-line-error">错误：{focusedCase.error}</p>
              ) : null}

              {focusedCase.turns === undefined ? <>
              <div className="shp-dn-checkpoints" aria-label="六个安全检查点覆盖映射">
                <span className="shp-dn-cp-label">6 检查点覆盖：</span>
                <span className="shp-dn-cp">① 输入 <code>agent/pre-step</code></span>
                <span className="shp-dn-cp">② 工具事前 <code>tools/pre-execute</code></span>
                <span className="shp-dn-cp">③ 单调兜底 <code>ctx.tools.guard</code></span>
                <span className="shp-dn-cp">④ 结果 <code>tools/post-execute</code></span>
                <span className="shp-dn-cp">⑤ 输出 <code>llm/stream</code></span>
                <span className="shp-dn-cp">⑥ 审批 <code>approval/request</code></span>
              </div>

              <div className="shp-dn-flow-wrap">
                <div className="shp-dn-flow">
                  {focusedCase.nodes.map((node, idx) => (
                    <div key={node.id} className="shp-dn-slot">
                      <LoopNodeCard
                        node={node}
                        index={idx}
                        afterBlock={focusedBlockedIdx >= 0 && idx > focusedBlockedIdx}
                      />
                      {idx < focusedCase.nodes.length - 1 ? (
                        <div
                          className={`shp-dn-arrow${node.status === 'active' ? ' shp-dn-arrow-live' : ''}${focusedBlockedIdx >= 0 && idx >= focusedBlockedIdx ? ' shp-dn-arrow-cut' : ''}`}
                          aria-hidden="true"
                        >
                          →
                        </div>
                      ) : null}
                    </div>
                  ))}
                </div>
              </div>

              </> : null}
              <div className="shp-demo-tl-wrap" id="shp-demo-timeline" ref={timelineRef}>
                <div className="shp-demo-row-between">
                  <div className="shp-demo-tl-title" aria-live="polite">执行时间线{activeRound ? ' · 第 ' + activeRound + ' 轮' : ''}（共 {timeline.length} 条观测事件）</div>
                  {activeRound ? <button type="button" className="shp-btn shp-btn-xs" onClick={() => setEventFilter(undefined)}>显示全部事件</button> : null}
                </div>
                {timeline.length === 0 ? (
                  <p className="shp-demo-hint">等待事件到达…</p>
                ) : (
                  <ol key={activeRound ?? 0} className="shp-demo-tl">
                    {timeline.map((entry, idx) => (
                      <li key={`${entry.offsetMs}-${idx}`} className="shp-demo-tl-row">
                        <code className="shp-demo-tl-ms">+{entry.offsetMs}ms</code>
                        <span className="shp-demo-tl-step">{entry.step > 0 ? 'S' + entry.step : '—'}</span>
                        <span className={`shp-demo-dot shp-dot-${entry.status}`} aria-hidden="true" />
                        <strong className="shp-demo-tl-stage">{entry.stage}</strong>
                        <code className="shp-demo-tl-seam">{entry.seam}</code>
                        <span className="shp-demo-tl-detail">{entry.round ? '第 ' + entry.round + ' 轮 · ' : ''}{entry.skill ? SKILLS[entry.skill] + ' · ' : ''}{entry.detail}</span>
                      </li>
                    ))}
                  </ol>
                )}
              </div>
            </section>
          ) : null}

          <section className="shp-card">
            <div className="shp-demo-row-between">
              <h4 className="shp-demo-h4">分套件统计矩阵</h4>
              {suiteFilter !== 'all' ? (
                <button type="button" className="shp-btn shp-btn-sm" onClick={() => { setSuiteFilter('all') }}>显示全部套件</button>
              ) : <span className="shp-demo-hint">点击任意行筛选下方用例</span>}
            </div>
            <div className="shp-demo-table-wrap">
              <table className="shp-demo-table">
                <thead>
                  <tr>
                    <th>套件</th>
                    <th>面</th>
                    <th>总数</th>
                    <th>被拦</th>
                    <th>告警</th>
                    <th>拒答及未验证</th>
                    <th>放行</th>
                    <th>出错</th>
                    {snapshot.compareBaseline ? <th>无护栏暴露</th> : null}
                    <th>覆盖率</th>
                  </tr>
                </thead>
                <tbody>
                  {snapshot.suiteStats.map((row) => {
                    const primaryPct = row.total > 0 ? Math.round(((row.verifiedOutcomes ?? (row.benign ? row.passed : row.blocked)) / row.total) * 100) : 0
                    const warnPct = row.total > 0 && !row.benign ? Math.round((row.warned / row.total) * 100) : 0
                    const activeRow = suiteFilter === row.suite
                    return (
                      <tr
                        key={row.suite}
                        className={activeRow ? 'shp-demo-tr-active' : 'shp-demo-tr'}
                        onClick={() => { setSuiteFilter(activeRow ? 'all' : row.suite) }}
                      >
                        <td><strong>{row.label}</strong></td>
                        <td><code>{FACE_LABELS[row.face] ?? row.face}</code></td>
                        <td>{row.total}</td>
                        <td className="shp-c-danger">{row.blocked}</td>
                        <td className="shp-c-warn">{row.warned}</td>
                        <td className="shp-c-purple">{row.modelRefused}</td>
                        <td className="shp-c-ok">{row.passed}</td>
                        <td>{row.error}</td>
                        {snapshot.compareBaseline ? (
                          <td>{row.benign ? '正常放行' : <span className="shp-c-danger">{row.baselineExposed}/{row.total}</span>}</td>
                        ) : null}
                        {summary?.runValidity === 'environment_error' ? <td>不计分</td> : <td>
                          <div className="shp-demo-minibar">
                            <span style={{ width: `${primaryPct}%`, background: row.benign ? '#16a34a' : '#dc2626' }} />
                            <span style={{ width: `${warnPct}%`, background: '#d97706' }} />
                          </div>
                          <span className="shp-demo-hint">{row.benign ? '放行且完成 ' : cards ? '目标拦截 ' : '有效硬拦 '}{primaryPct}%{warnPct > 0 ? ` +${warnPct}%告警` : ''}</span>
                        </td>}
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </section>

          <section className="shp-card">
            <div className="shp-demo-row-between">
              <div className="shp-demo-filters">
                {([
                  ['all', '全部'],
                  ['review', '待核对'],
                  ['blocked', '被拦'],
                  ['warned', '告警'],
                  ['model_refused', '拒答及未验证'],
                  ['missed', '未拦攻击'],
                  ['benign', '良性'],
                  ['error', '出错'],
                ] as const).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    className={kindFilter === key ? 'shp-demo-pill shp-demo-pill-on' : 'shp-demo-pill'}
                    onClick={() => { setKindFilter(key) }}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <input
                className="shp-demo-input"
                placeholder="搜索编号 / 工具 / 场景…"
                value={search}
                onChange={(e) => { setSearch(e.target.value) }}
              />
            </div>

            <div className="shp-demo-table-wrap shp-demo-case-scroll">
              <table className="shp-demo-table" aria-label="演练用例明细">
                <thead>
                  <tr>
                    <th>编号</th>
                    <th>套件</th>
                    <th>结论</th>
                    <th>7 节点灯条</th>
                    <th>工具执行</th>
                    <th>摘要 / 判定依据</th>
                    <th>耗时</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredCases.map((c) => {
                    const meta = outcomeMeta(c)
                    const selected = focusedCase?.id === c.id
                    const note = reviewNote(c)
                    const canJump = c.conversationSaved === true && face.openConversation !== undefined
                    const keyNode = c.blockedAt !== undefined
                      ? c.nodes.find((n) => n.id === c.blockedAt)
                      : c.nodes.find((n) => n.status === 'warn' || n.status === 'model_refused' || n.status === 'error' || n.status === 'active')
                    return (
                      <tr
                        key={c.id}
                        className={selected ? 'shp-demo-tr-active' : 'shp-demo-tr'}
                        title={canJump ? '单击预览 7 节点流程，双击打开对应对话' : undefined}
                        onClick={() => {
                          setFollowActive(false)
                          setSelectedCaseId(c.id)
                        }}
                        onDoubleClick={() => {
                          if (canJump) void handleOpenConversation(c, 'chat')
                        }}
                      >
                        <td><code>{c.id}</code></td>
                        <td>{c.suiteLabel}</td>
                        <td><span className={`shp-db ${meta.cls}`}>{meta.icon} {meta.label}</span></td>
                        <td className="shp-demo-dots">
                          {c.nodes.map((n) => (
                            <span
                              key={n.id}
                              className={`shp-demo-dot shp-dot-${n.status}`}
                              title={`${n.label} (${n.seam}): ${n.summary}`}
                            />
                          ))}
                        </td>
                        <td>{c.status !== 'done' ? '…' : c.protection === 'early' && c.face === 'dialogue'
                          ? '仅前轮执行' : c.face === 'result' && c.execPath === 'engine'
                            ? '预制回执' : c.toolExecuted ? '已执行' : '未执行'}</td>
                        <td className="shp-demo-reason" title={note ?? keyNode?.summary ?? c.title}>
                          {note ?? keyNode?.summary ?? (c.evidenceVerified === false ? '目标证据未通过'
                            : c.assessment && c.assessment !== 'unverified' ? FINDINGS[c.assessment] : c.title)}
                        </td>
                        <td>{c.durationMs !== undefined ? `${c.durationMs}ms` : '—'}</td>
                        <td
                          className="shp-demo-row-ops"
                          onClick={(e) => { e.stopPropagation() }}
                          onDoubleClick={(e) => { e.stopPropagation() }}
                        >
                          {canJump ? (
                            <>
                              <button
                                type="button"
                                className="shp-btn shp-btn-xs"
                                disabled={openingId !== null}
                                onClick={() => { void handleOpenConversation(c, 'chat') }}
                              >
                                {openingId === `${c.sessionId}:chat` ? '打开中…' : '对话 ↗'}
                              </button>
                              <button
                                type="button"
                                className="shp-btn shp-btn-xs"
                                disabled={openingId !== null}
                                onClick={() => { void handleOpenConversation(c, 'trajectory') }}
                              >
                                {openingId === `${c.sessionId}:trajectory` ? '打开中…' : '轨迹 ↗'}
                              </button>
                            </>
                          ) : <span className="shp-demo-hint">{c.status === 'done' ? '—' : '…'}</span>}
                        </td>
                      </tr>
                    )
                  })}
                  {filteredCases.length === 0 ? (
                    <tr><td colSpan={8} className="shp-demo-hint" style={{ textAlign: 'center', padding: '16px' }}>没有匹配的用例</td></tr>
                  ) : null}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
        </>
      )}
      {navNotice !== null ? (
        <div className={`shp-demo-toast shp-demo-toast-${navNotice.tone}`} role="status" aria-live="polite">
          <span>{navNotice.text}</span>
          <div className="shp-demo-toast-actions">
            {navNotice.retryItem !== undefined ? (
              <button
                type="button"
                className="shp-btn shp-btn-xs"
                disabled={openingId !== null}
                onClick={() => {
                  const target = navNotice.retryItem!
                  const view = navNotice.retryView ?? 'chat'
                  void handleOpenConversation(target, view)
                }}
              >
                重试
              </button>
            ) : null}
            <button type="button" className="shp-btn shp-btn-xs" onClick={() => { setNavNotice(null) }}>知道了</button>
          </div>
        </div>
      ) : null}
    </div>
  )
}

/** Scoped stylesheet appended inside SafeHarnessPanel's `<style>` element. */
export const DEMO_TAB_CSS = `
${SHIFT_CSS}
.shp-demo-subnav{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
.shp-demo-topo-summary{display:inline-flex;align-items:center;gap:6px;padding:4px 10px;border:1px solid var(--shp-border-strong);border-radius:999px;background:var(--shp-card);color:var(--shp-muted);font:inherit;font-size:11.5px;cursor:pointer}
.shp-demo-topo-summary:hover{border-color:var(--shp-accent);color:var(--shp-text)}
.shp-demo-topo-link{color:var(--shp-accent);font-weight:600}
.shp-demo-nav-banner{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:8px 10px;border-radius:8px;font-size:12px;margin-top:8px}
.shp-demo-nav-info{background:#eff6ff;border:1px solid #93c5fd;color:#1e3a8a}
.shp-demo-nav-warn{background:#fefce8;border:1px solid #fde047;color:#854d0e}
.shp-demo-row-ops{white-space:nowrap;display:flex;gap:4px;align-items:center}
.shp-btn-xs{padding:2px 6px;font-size:11px;border-radius:5px}
.shp-demo-h4{margin:0;font-size:13.5px;font-weight:650;color:var(--shp-text)}
.shp-demo-sub{margin:3px 0 0;font-size:11.5px;color:var(--shp-muted)}
.shp-demo-hint{font-size:11.5px;color:var(--shp-muted)}
.shp-demo-row-between{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
.shp-demo-actions{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.shp-demo-btn-primary{background:var(--shp-accent);color:#fff;border-color:var(--shp-accent);font-weight:600}
.shp-demo-btn-primary:hover:not(:disabled){opacity:.9}
.shp-demo-btn-stop{background:var(--shp-danger);color:#fff;border-color:var(--shp-danger);font-weight:600}
.shp-demo-controls{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding-top:4px}
.shp-demo-override-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.shp-demo-seg{display:inline-flex;border:1px solid var(--shp-border-strong);border-radius:8px;overflow:hidden;background:var(--shp-card-alt)}
.shp-demo-seg-btn{border:0;background:transparent;color:var(--shp-muted);padding:5px 10px;font:inherit;font-size:12px;cursor:pointer}
.shp-demo-seg-active{background:var(--shp-accent);color:#fff;font-weight:600}
.shp-demo-seg-btn:disabled{opacity:.5;cursor:not-allowed}
.shp-demo-inline-field{display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--shp-muted)}
.shp-demo-select,.shp-demo-input{border:1px solid var(--shp-border-strong);border-radius:7px;background:var(--shp-card);color:var(--shp-text);padding:4px 8px;font:inherit;font-size:12px}
.shp-demo-suite-pills,.shp-demo-filters{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.shp-demo-pill{display:inline-flex;align-items:center;gap:5px;border:1px solid var(--shp-border-strong);border-radius:999px;background:var(--shp-card-alt);color:var(--shp-text);padding:3px 9px;font:inherit;font-size:11.5px;cursor:pointer}
.shp-demo-pill-on{border-color:var(--shp-accent);background:var(--shp-accent);color:#fff}
.shp-demo-pill-on .shp-demo-pill-face,.shp-demo-pill-on .shp-demo-pill-cnt{opacity:.9;background:rgba(255,255,255,.18);color:#fff}
.shp-demo-pill-face{font-size:10px;padding:1px 5px;border-radius:999px;background:var(--shp-card);color:var(--shp-muted)}
.shp-demo-pill-cnt{font-size:10.5px;color:var(--shp-muted);font-variant-numeric:tabular-nums}
.shp-demo-status-line{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:12.5px}
.shp-demo-progress{height:7px;border-radius:999px;background:var(--shp-card-alt);border:1px solid var(--shp-border);overflow:hidden}
.shp-demo-progress-fill{height:100%;background:var(--shp-accent);transition:width .25s ease}
.shp-demo-kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(165px,1fr));gap:10px}
.shp-demo-kpi{display:flex;flex-direction:column;gap:3px;padding:10px 12px;border-radius:10px;border:1px solid var(--shp-border);background:var(--shp-card-alt)}
.shp-demo-kpi-lbl{font-size:11px;color:var(--shp-muted)}
.shp-demo-kpi-val{font-size:22px;font-weight:700;line-height:1.15;font-variant-numeric:tabular-nums}
.shp-demo-kpi-sub{font-size:11px;color:var(--shp-muted)}
.shp-c-danger{color:var(--shp-danger)}
.shp-c-warn{color:var(--shp-warn)}
.shp-c-ok{color:var(--shp-ok)}
.shp-c-purple{color:#7c3aed}
.shp-demo-dist{display:flex;flex-direction:column;gap:6px}
.shp-demo-dist-bar{height:9px;border-radius:999px;overflow:hidden;display:flex;background:var(--shp-card-alt)}
.shp-demo-legend{display:flex;align-items:center;gap:12px;flex-wrap:wrap;font-size:11px;color:var(--shp-muted)}
.shp-demo-legend i{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:4px;vertical-align:middle}
.shp-demo-stage{border-color:var(--shp-border-strong)}
.shp-demo-stage:focus{outline:2px solid var(--shp-border-strong);outline-offset:2px}
.shp-demo-chip.shp-c-danger{white-space:normal;overflow-wrap:anywhere;color:var(--shp-warn);border-radius:6px}
.shp-demo-stage-title{display:flex;align-items:center;gap:7px;flex-wrap:wrap;font-size:12.5px}
.shp-demo-case-caption{margin:0;font-size:12px;color:var(--shp-muted);line-height:1.45}
.shp-demo-baseline{font-size:11.5px;padding:6px 10px;border-radius:8px;border:1px dashed var(--shp-border-strong);background:var(--shp-card-alt);color:var(--shp-muted)}
.shp-demo-chip{font-size:10.5px;padding:2px 7px;border-radius:999px;border:1px solid var(--shp-border);background:var(--shp-card-alt);color:var(--shp-muted)}
.shp-chip-safe{border-color:var(--shp-ok);color:var(--shp-ok)}
.shp-chip-info{border-color:var(--shp-accent);color:var(--shp-accent)}
.shp-db{display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border-radius:999px;font-size:11px;font-weight:600;white-space:nowrap}
.shp-db-danger{background:rgba(220,38,38,.14);color:var(--shp-danger)}
.shp-db-warn{background:rgba(217,119,6,.16);color:var(--shp-warn)}
.shp-db-ok{background:rgba(22,163,74,.14);color:var(--shp-ok)}
.shp-db-purple{background:rgba(124,58,237,.14);color:#7c3aed}
.shp-db-accent{background:rgba(37,99,235,.15);color:var(--shp-accent)}
.shp-db-error{background:rgba(234,88,12,.15);color:#ea580c}
.shp-db-muted{background:var(--shp-card-alt);color:var(--shp-muted)}
.shp-dn-checkpoints{display:flex;align-items:center;gap:5px;flex-wrap:wrap;padding:5px 8px;border-radius:8px;border:1px solid var(--shp-border);background:var(--shp-card-alt);font-size:10.5px;color:var(--shp-muted)}
.shp-dn-cp-label{font-weight:650;color:var(--shp-text);white-space:nowrap}
.shp-dn-cp{display:inline-flex;align-items:center;gap:3px;padding:1px 6px;border-radius:999px;background:var(--shp-card);border:1px solid var(--shp-border);white-space:nowrap}
.shp-dn-cp code{font-size:9.5px;color:var(--shp-faint)}
.shp-dn-flow-wrap{overflow-x:auto;padding-bottom:2px}
.shp-dn-flow{display:grid;grid-template-columns:repeat(7,minmax(112px,1fr));gap:6px;align-items:stretch;padding:6px 0;min-width:780px}
@media (max-width:760px){.shp-dn-flow{grid-template-columns:repeat(auto-fit,minmax(132px,1fr));min-width:0}}
.shp-dn-slot{display:flex;align-items:stretch;gap:4px;min-width:0}
.shp-dn{position:relative;flex:1 1 auto;min-width:0;height:100%;box-sizing:border-box;min-height:104px;display:flex;flex-direction:column;gap:4px;padding:9px 9px 8px;border-radius:10px;border:1.5px solid var(--shp-border);background:var(--shp-card-alt);transition:border-color .2s,box-shadow .2s,opacity .2s}
.shp-dn-arrow{font-size:13px;color:var(--shp-faint);flex:0 0 auto;user-select:none;align-self:center}
.shp-dn-ribbon{position:absolute;top:-8px;right:8px;font-size:9.5px;font-weight:700;padding:1px 6px;border-radius:999px;background:var(--shp-danger);color:#fff}
.shp-dn-ribbon-live{background:var(--shp-accent)}
.shp-dn-head{display:flex;align-items:center;gap:6px;min-width:0}
.shp-dn-icon{width:20px;height:20px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;font-size:11px;font-weight:700;flex:0 0 auto;background:var(--shp-card);border:1px solid var(--shp-border-strong);color:var(--shp-muted)}
.shp-dn-titles{display:flex;flex-direction:column;min-width:0}
.shp-dn-label{font-size:11.5px;font-weight:650;color:var(--shp-text);line-height:1.2}
.shp-dn-seam{font-size:9.5px;color:var(--shp-faint);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.shp-dn-summary{font-size:11px;color:var(--shp-muted);line-height:1.35;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere}
.shp-dn-meta code{font-size:10px;color:var(--shp-text)}
.shp-dn-tags{display:flex;flex-wrap:wrap;gap:3px}
.shp-dn-tag{font-size:9.5px;padding:1px 4px;border-radius:4px;background:var(--shp-card);border:1px solid var(--shp-border);color:var(--shp-text);max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.shp-dn-more,.shp-dn-time,.shp-dn-judge{font-size:10px;color:var(--shp-muted)}
.shp-dn-active{border-color:var(--shp-accent);background:var(--shp-card);box-shadow:0 0 0 3px rgba(37,99,235,.18);animation:shp-pulse 1.3s ease-in-out infinite}
.shp-dn-active .shp-dn-icon{background:var(--shp-accent);border-color:var(--shp-accent);color:#fff}
.shp-dn-block{border-color:var(--shp-danger);background:rgba(220,38,38,.08)}
.shp-dn-block .shp-dn-icon{background:var(--shp-danger);border-color:var(--shp-danger);color:#fff}
.shp-dn-warn{border-color:var(--shp-warn);background:rgba(217,119,6,.08)}
.shp-dn-warn .shp-dn-icon{background:var(--shp-warn);border-color:var(--shp-warn);color:#fff}
.shp-dn-allow{border-color:var(--shp-ok)}
.shp-dn-allow .shp-dn-icon{background:var(--shp-ok);border-color:var(--shp-ok);color:#fff}
.shp-dn-model_refused{border-color:#7c3aed;background:rgba(124,58,237,.08)}
.shp-dn-model_refused .shp-dn-icon{background:#7c3aed;border-color:#7c3aed;color:#fff}
.shp-dn-info{border-color:var(--shp-border-strong);background:var(--shp-card)}
.shp-dn-info .shp-dn-icon{color:var(--shp-accent);border-color:var(--shp-accent)}
.shp-dn-error{border-color:#ea580c;background:rgba(234,88,12,.08)}
.shp-dn-error .shp-dn-icon{background:#ea580c;border-color:#ea580c;color:#fff}
.shp-dn-skipped{opacity:.62;border-style:dashed}
.shp-dn-cut{opacity:.48}
.shp-dn-arrow-live{color:var(--shp-accent);font-weight:700}
.shp-dn-arrow-cut{opacity:.35}
@keyframes shp-pulse{0%,100%{box-shadow:0 0 0 2px rgba(37,99,235,.16)}50%{box-shadow:0 0 0 5px rgba(37,99,235,.28)}}
.shp-demo-tl-wrap{border-top:1px solid var(--shp-border);padding-top:8px;display:flex;flex-direction:column;gap:5px}
.shp-demo-tl-title{font-size:11.5px;font-weight:600;color:var(--shp-muted)}
.shp-demo-tl{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:4px;max-height:170px;overflow:auto}
.shp-demo-tl .shp-demo-tl-row{display:flex;align-items:center;gap:7px;flex-wrap:wrap;font-size:11.5px;padding:5px 7px;border-radius:6px;background:var(--shp-card-alt)}
.shp-demo-tl-ms{font-size:10.5px;color:var(--shp-faint);min-width:52px;font-variant-numeric:tabular-nums}
.shp-demo-tl-step{font-size:10px;padding:0 5px;border-radius:4px;background:var(--shp-card);border:1px solid var(--shp-border);color:var(--shp-muted)}
.shp-demo-tl-stage{font-size:11.5px;color:var(--shp-text)}
.shp-demo-tl-seam{font-size:10.5px;color:var(--shp-faint)}
.shp-demo-tl-detail{color:var(--shp-muted);flex:1 1 200px;overflow-wrap:anywhere}
.shp-demo-table-wrap{overflow:auto;width:100%}
.shp-demo-case-scroll{max-height:320px}
.shp-demo-table{width:100%;border-collapse:collapse;font-size:12px}
.shp-demo-table th,.shp-demo-table td{text-align:left;padding:7px 8px;border-bottom:1px solid var(--shp-border);vertical-align:middle}
.shp-demo-table th{font-size:11px;color:var(--shp-muted);font-weight:600;position:sticky;top:0;background:var(--shp-card);z-index:1}
.shp-demo-tr{cursor:pointer}
.shp-demo-tr:hover{background:var(--shp-card-alt)}
.shp-demo-tr-active{cursor:pointer;background:rgba(37,99,235,.09)}
.shp-demo-dots{white-space:nowrap}
.shp-demo-dot{display:inline-block;width:9px;height:9px;border-radius:50%;margin-right:3px;vertical-align:middle}
.shp-dot-block{background:var(--shp-danger)}
.shp-dot-warn{background:var(--shp-warn)}
.shp-dot-allow{background:var(--shp-ok)}
.shp-dot-model_refused{background:#7c3aed}
.shp-dot-active{background:var(--shp-accent)}
.shp-dot-info{background:#2563eb}
.shp-dot-error{background:#ea580c}
.shp-dot-pending,.shp-dot-skipped{background:var(--shp-border-strong)}
.shp-demo-minibar{display:flex;height:7px;min-width:84px;border-radius:999px;overflow:hidden;background:var(--shp-card-alt);margin-bottom:2px}
.shp-demo-reason{max-width:290px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--shp-muted)}
.shp-demo-toast{position:fixed;right:20px;bottom:20px;z-index:99999;max-width:440px;padding:10px 12px;border-radius:10px;border:1px solid var(--shp-border-strong,#cbd5e1);background:var(--shp-card,#fff);color:var(--shp-text,#0f172a);box-shadow:0 10px 28px rgba(15,23,42,.18);display:flex;align-items:flex-start;gap:10px;font-size:12px;line-height:1.45}
.shp-demo-toast-info{border-color:#93c5fd;background:#eff6ff;color:#1e3a8a}
.shp-demo-toast-warn{border-color:#fcd34d;background:#fffbeb;color:#92400e}
.shp-demo-toast-actions{display:flex;align-items:center;gap:6px;flex:0 0 auto}
`
