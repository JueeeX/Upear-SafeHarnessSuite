/**
 * Semantic judge route health tracker and catalog validator (1.26.0).
 *
 * Separates "LLM service exists" from "the configured judge route is actually valid
 * and answering", tracks health per `(route, configVersion)` so config changes
 * invalidate stale verdicts immediately, and deduplicates per-session degradation
 * notices (clearing automatically when the route recovers).
 *
 * Zero-echo: stores only provider/model identifiers, coarse status codes, and timestamps.
 * @module
 */
import type { JudgeResult, JudgeStatus } from './client.js'

/** Fine-grained health states for the configured semantic judge route. */
export type JudgeHealthState =
  | 'unconfigured'
  | 'unverified'
  | 'healthy'
  | 'unknown_model'
  | 'timeout'
  | 'bad_response'
  | 'unavailable'

/** Minimal model catalog entry shape read defensively from the host `llm` service. */
export interface JudgeCatalogProvider {
  readonly id: string
  readonly name?: string
  readonly models: readonly { readonly id: string; readonly name?: string }[]
}

/** Sanitized judge health projection shared by overview, settings, patrol, posture, and demo. */
export interface JudgeHealthSnapshot {
  readonly state: JudgeHealthState
  readonly route: string
  readonly provider: string
  readonly model: string
  readonly llmAvailable: boolean
  /** True only when the host exposed an enumerable model catalog; false prevents false `unknown_model`. */
  readonly catalogChecked: boolean
  readonly routeInCatalog?: boolean
  /** Authorized candidate routes (`provider/model`) discovered in the host catalog. */
  readonly candidates: readonly string[]
  readonly lastCheckedAt: number | null
  readonly lastFailureCode?: string
  readonly lastStatus?: JudgeStatus
  readonly configVersion: number
  /** True when the route is known broken (`unknown_model` / `timeout` / `bad_response` / `unavailable`). */
  readonly degraded: boolean
}

const MAX_CANDIDATES = 24
const UNKNOWN_MODEL_RE = /unknown_model|model_not_found|invalid_model|no_such_model|model.*not.*found/i

/** Build the canonical `provider/model` string (empty when incomplete). */
export function formatJudgeRoute(provider: string, model: string): string {
  const p = provider.trim()
  const m = model.trim()
  return p.length > 0 && m.length > 0 ? `${p}/${m}` : ''
}

/** True when a health state represents an active failure/degradation. */
export function isDegradedJudgeState(state: JudgeHealthState): boolean {
  return state === 'unknown_model' || state === 'timeout' || state === 'bad_response' || state === 'unavailable'
}

/** Classify a {@link JudgeResult} into a {@link JudgeHealthState} and coarse failure code. */
export function classifyJudgeResult(result: JudgeResult): {
  readonly state: JudgeHealthState
  readonly failureCode?: string
} {
  if (result.status === 'ok') return { state: 'healthy' }
  if (result.status === 'timeout') return { state: 'timeout', failureCode: 'timeout' }
  if (result.status === 'bad_json' || result.status === 'empty') {
    const reason = result.labels['reason']
    return { state: 'bad_response', failureCode: typeof reason === 'string' && reason.length > 0 ? reason : result.status }
  }
  if (result.status === 'unavailable') {
    const reason = result.labels['reason']
    return { state: 'unavailable', failureCode: typeof reason === 'string' && reason.length > 0 ? reason : 'unavailable' }
  }
  const failure = result.labels['failure'] ?? result.labels['reason'] ?? 'error'
  if (typeof failure === 'string' && UNKNOWN_MODEL_RE.test(failure)) {
    return { state: 'unknown_model', failureCode: failure.slice(0, 64) }
  }
  return {
    state: 'unavailable',
    failureCode: typeof failure === 'string' && failure.length > 0 ? failure.slice(0, 64) : 'error',
  }
}

/** Collect bounded, deduplicated `provider/model` candidates from an enumerated host catalog. */
export function collectCatalogCandidates(providers: readonly JudgeCatalogProvider[]): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const provider of providers) {
    const pid = typeof provider.id === 'string' ? provider.id.trim() : ''
    if (pid.length === 0) continue
    for (const model of provider.models ?? []) {
      const mid = typeof model.id === 'string' ? model.id.trim() : ''
      if (mid.length === 0) continue
      const route = `${pid}/${mid}`
      if (seen.has(route)) continue
      seen.add(route)
      out.push(route)
      if (out.length >= MAX_CANDIDATES) return out
    }
  }
  return out
}

/**
 * Stateful per-runtime health tracker keyed by `(route, configVersion)`.
 *
 * Invalidating on any config/route change prevents stale `healthy` or stale failure
 * badges from outliving a settings edit.
 */
export class JudgeHealthTracker {
  private readonly now: () => number
  private configVersion = 1
  private provider = ''
  private model = ''
  private route = ''
  private llmAvailable = false
  private catalogChecked = false
  private routeInCatalog: boolean | undefined = undefined
  private candidates: string[] = []
  private state: JudgeHealthState = 'unconfigured'
  private lastCheckedAt: number | null = null
  private lastFailureCode: string | undefined = undefined
  private lastStatus: JudgeStatus | undefined = undefined
  /** Per-session deduplication map: `sessionId -> "<configVersion>:<route>:<state>"`. */
  private readonly notified = new Map<string, string>()

  constructor(options: { readonly provider?: string; readonly model?: string; readonly now?: () => number } = {}) {
    this.now = options.now ?? Date.now
    this.setRoute(options.provider ?? '', options.model ?? '', false)
  }

  /** Current route key (`provider/model` or `''`). */
  get currentRoute(): string {
    return this.route
  }

  /** Monotonic config version incremented on every route/config invalidation. */
  get version(): number {
    return this.configVersion
  }

  /**
   * Update the active route (e.g. on startup or `reconfigure`).
   * Changing the route or forcing invalidation immediately resets cached health and
   * clears per-session degradation dedup keys.
   */
  setRoute(provider: string, model: string, forceInvalidate = false): void {
    const p = provider.trim()
    const m = model.trim()
    const nextRoute = formatJudgeRoute(p, m)
    if (!forceInvalidate && p === this.provider && m === this.model && nextRoute === this.route) {
      return
    }
    this.configVersion += 1
    this.provider = p
    this.model = m
    this.route = nextRoute
    this.catalogChecked = false
    this.routeInCatalog = undefined
    this.lastFailureCode = undefined
    this.lastStatus = undefined
    this.lastCheckedAt = null
    this.state = nextRoute.length === 0 ? 'unconfigured' : 'unverified'
    this.notified.clear()
  }

  /**
   * Reconcile the configured route against the host `llm` service and optional model catalog.
   *
   * When `providers` is `undefined` (the host does not support enumerating models),
   * a configured route stays `unverified` (or keeps its live `healthy`/failure state)
   * and is NEVER misclassified as `unknown_model`.
   */
  inspectCatalog(options: {
    readonly provider: string
    readonly model: string
    readonly llmAvailable: boolean
    readonly providers?: readonly JudgeCatalogProvider[]
  }): JudgeHealthSnapshot {
    this.setRoute(options.provider, options.model, false)
    this.llmAvailable = options.llmAvailable

    if (!options.llmAvailable) {
      this.catalogChecked = false
      this.routeInCatalog = undefined
      this.candidates = []
      this.state = this.route.length === 0 ? 'unconfigured' : 'unavailable'
      this.lastFailureCode = this.route.length === 0 ? undefined : 'llm_service_unavailable'
      this.lastCheckedAt = this.now()
      return this.snapshot()
    }

    if (this.route.length === 0) {
      this.catalogChecked = options.providers !== undefined
      this.routeInCatalog = undefined
      this.candidates = options.providers === undefined ? [] : collectCatalogCandidates(options.providers)
      this.state = 'unconfigured'
      this.lastFailureCode = undefined
      this.lastCheckedAt = this.now()
      return this.snapshot()
    }

    if (options.providers === undefined) {
      this.catalogChecked = false
      this.routeInCatalog = undefined
      if (this.state === 'unconfigured') this.state = 'unverified'
      if (this.lastCheckedAt === null) this.lastCheckedAt = this.now()
      return this.snapshot()
    }

    const candidates = collectCatalogCandidates(options.providers)
    this.catalogChecked = true
    this.candidates = candidates
    const inCatalog = candidates.includes(this.route)
    this.routeInCatalog = inCatalog
    this.lastCheckedAt = this.now()

    if (!inCatalog && candidates.length > 0) {
      this.state = 'unknown_model'
      this.lastFailureCode = 'UNKNOWN_MODEL'
    } else if (this.state === 'unknown_model' && inCatalog) {
      // The model reappeared in the catalog: drop stale unknown_model and await live probe.
      this.state = 'unverified'
      this.lastFailureCode = undefined
      this.notified.clear()
    } else if (this.state === 'unconfigured') {
      this.state = 'unverified'
    }
    return this.snapshot()
  }

  /**
   * Fold a live review or probe outcome for `route` into the tracker.
   * Outcomes for an older/different route (e.g. testing an unsaved draft) are ignored
   * so probing a candidate never corrupts the active route's health state.
   */
  recordResult(route: string, result: JudgeResult): JudgeHealthSnapshot {
    const normalized = route.trim()
    if (normalized.length === 0 || normalized !== this.route ||
        result.status === 'withheld' || result.labels['cached'] === 'true') {
      return this.snapshot()
    }
    this.llmAvailable = result.status !== 'unavailable' || result.labels['reason'] !== 'no_judge_call'
    this.lastCheckedAt = this.now()
    this.lastStatus = result.status
    const classified = classifyJudgeResult(result)
    const prevDegraded = isDegradedJudgeState(this.state)
    this.state = classified.state
    this.lastFailureCode = classified.failureCode
    if (classified.state === 'healthy' && prevDegraded) {
      // Route recovered: clear deduplication memory so a future relapse surfaces cleanly.
      this.notified.clear()
    }
    return this.snapshot()
  }

  /**
   * Session- and state-deduplicated degradation notice gate.
   * Returns true on the first degraded event for `(sessionId, route, state)` and false
   * for repeats; resets automatically upon recovery or route change.
   */
  shouldNotifyDegraded(sessionId: string | undefined): boolean {
    if (!isDegradedJudgeState(this.state)) {
      if (sessionId !== undefined) this.notified.delete(sessionId)
      return false
    }
    const key = sessionId && sessionId.length > 0 ? sessionId : '__global__'
    const token = `${this.configVersion}:${this.route}:${this.state}`
    if (this.notified.get(key) === token) return false
    this.notified.set(key, token)
    if (this.notified.size > 512) {
      const oldest = this.notified.keys().next()
      if (!oldest.done) this.notified.delete(oldest.value)
    }
    return true
  }

  /** Return an immutable snapshot safe for RPC / ledger / UI rendering. */
  snapshot(): JudgeHealthSnapshot {
    return {
      state: this.state,
      route: this.route,
      provider: this.provider,
      model: this.model,
      llmAvailable: this.llmAvailable,
      catalogChecked: this.catalogChecked,
      ...(this.routeInCatalog === undefined ? {} : { routeInCatalog: this.routeInCatalog }),
      candidates: [...this.candidates],
      lastCheckedAt: this.lastCheckedAt,
      ...(this.lastFailureCode === undefined ? {} : { lastFailureCode: this.lastFailureCode }),
      ...(this.lastStatus === undefined ? {} : { lastStatus: this.lastStatus }),
      configVersion: this.configVersion,
      degraded: isDegradedJudgeState(this.state),
    }
  }
}

/**
 * Inspect the host `ctx.get('llm')` service defensively to enumerate available providers/models.
 * Returns `undefined` when the host does not expose catalog enumeration (never throws).
 */
export async function probeHostModelCatalog(
  llmService: unknown,
): Promise<readonly JudgeCatalogProvider[] | undefined> {
  if (llmService === null || typeof llmService !== 'object') return undefined
  const svc = llmService as {
    listProviders?: () => readonly Record<string, unknown>[]
    listModels?: (providerId: string) => Promise<readonly Record<string, unknown>[]> | readonly Record<string, unknown>[]
    providers?: () => readonly Record<string, unknown>[]
    models?: (providerId?: string) => Promise<readonly Record<string, unknown>[]> | readonly Record<string, unknown>[]
  }
  const listProvidersFn = typeof svc.listProviders === 'function'
    ? () => svc.listProviders!()
    : typeof svc.providers === 'function'
      ? () => svc.providers!()
      : undefined
  if (listProvidersFn === undefined) return undefined

  let rawProviders: readonly Record<string, unknown>[]
  try {
    rawProviders = listProvidersFn()
  } catch {
    return undefined
  }
  if (!Array.isArray(rawProviders)) return undefined

  const listModelsFn = typeof svc.listModels === 'function'
    ? (pid: string) => svc.listModels!(pid)
    : typeof svc.models === 'function'
      ? (pid: string) => svc.models!(pid)
      : undefined

  const textField = (...values: readonly unknown[]): string | undefined => {
    for (const value of values) {
      if (typeof value === 'string' && value.trim().length > 0) return value.trim()
    }
    return undefined
  }

  const out: JudgeCatalogProvider[] = []
  for (const provider of rawProviders.slice(0, 64)) {
    if (provider === null || typeof provider !== 'object') continue
    const pid = textField(provider['id'], provider['provider'])
    if (pid === undefined) continue
    const pname = textField(provider['displayName'], provider['name'], provider['label'], pid)
    let rawModels = Array.isArray(provider['models']) ? (provider['models'] as readonly Record<string, unknown>[]) : undefined
    if ((rawModels === undefined || rawModels.length === 0) && listModelsFn !== undefined) {
      try {
        const fetched = await listModelsFn(pid)
        if (Array.isArray(fetched)) rawModels = fetched
      } catch {
        rawModels = []
      }
    }
    const models: { readonly id: string; readonly name?: string }[] = []
    for (const m of (rawModels ?? []).slice(0, 128)) {
      if (m === null || typeof m !== 'object') continue
      const mid = textField(m['id'], m['model'])
      if (mid === undefined) continue
      const mname = textField(m['name'], m['displayName'], mid)
      models.push({ id: mid, ...(mname === undefined ? {} : { name: mname }) })
    }
    out.push({ id: pid, ...(pname === undefined ? {} : { name: pname }), models })
  }
  return out
}
