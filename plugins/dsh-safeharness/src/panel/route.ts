/**
 * The panel's Host half (T5.3): the HTTP endpoints the browser half calls.
 *
 *  - `status`        read: one payload (counters, events, sessions, rules).
 *  - `patrol`        runs one patrol (writes `patrol_report`, may notify).
 *  - `draft`         asks the configured drafting route for ONE candidate rule
 *                    (never applied; returns YAML + shape warnings).
 *  - `schedule`      arms/disarms the optional patrol timer (persisted).
 *  - `reload-rules`  re-reads the rule directory without restarting the host.
 *
 * Why a plain `webServer` route and not a Connection RPC channel: a third-party
 * profile plugin cannot use `connection.rpc.handle()`. That helper mounts its
 * route through the *receiver* context Cordis binds to the service accessor, and
 * on the shipped 0.2.2 host that receiver has no `webServer` in its fiber chain
 * — the registration throws "cannot get property without inject" (measured; see
 * the evidence file). The route below therefore carries the same browser-trust
 * fence itself, mirroring `isTrustedApiRequest` for the loopback authority: Host
 * header must name a loopback authority, a cross-site marker is refused, and when
 * an Origin is present it must be exactly this authority.
 *
 * Every call is POST-only and body-gated: a navigation or an `<img>` cannot reach
 * it, request bodies are bounded before parsing, and a request that uses the wrong
 * method is answered with a real `405` (never a 200 envelope) so a proxy, a test
 * client or a browser devtools session cannot mistake a refusal for a payload.
 * @module
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { BlockList, isIP } from 'node:net'
import type { Context } from '@deepseek-ai/cordis'
import type { LoggerLike, Runtime } from '../runtime.js'
import {
  PANEL_CHANNEL,
  PANEL_DEMO_ENDPOINT,
  PANEL_DRAFT_ENDPOINT,
  PANEL_EXPORT_ENDPOINT,
  PANEL_PATROL_ENDPOINT,
  PANEL_RELOAD_ENDPOINT,
  PANEL_RULE_WRITE_ENDPOINT,
  PANEL_SCHEDULE_ENDPOINT,
  PANEL_SETTINGS_ENDPOINT,
  PANEL_STATUS_ENDPOINT,
} from './protocol.js'
import type {
  DemoStartInput,
  PanelDemoResult,
  PanelDraftResult,
  PanelDraftValue,
  PanelExportResult,
  PanelExportValue,
  PanelJudgeProbeInput,
  PanelPatrolReport,
  PanelPatrolResult,
  PanelProbeResult,
  PanelProviderInput,
  PanelProviderResult,
  PanelReloadResult,
  PanelResult,
  PanelRuleHistoryResult,
  PanelRuleRollbackResult,
  PanelRuleWriteResult,
  PanelScheduleResult,
  PanelSettingsPatch,
  PanelSettingsResult,
} from './protocol.js'
import type { DraftKind, DraftResult, DraftStatus } from '../draft/rule.js'
import type { PatrolRunner } from './patrol-runner.js'
import { isScheduleInterval, type PatrolScheduler } from './schedule.js'
import { PackError } from '../packs/policy.js'
import type { PanelSettingsHost } from './settings.js'
import { PanelSettingsError } from './settings.js'
import type { RuleWriterHost } from './rules-write.js'
import { RuleWriteError } from './rules-write.js'
import type { RuleHistoryHost } from './rules-history.js'
import type { DemoRunManager } from '../demo/manager.js'
import { isValidWorkspaceTitle } from '../demo/workspace.js'
import { buildPanelPayload } from './status.js'
import type { PanelFacts } from './status.js'

/** Host names the fence accepts as "this machine". */
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1'])
const loopbackPeers = new BlockList()
loopbackPeers.addSubnet('127.0.0.0', 8, 'ipv4')
loopbackPeers.addAddress('::1', 'ipv6')

/**
 * Whether a hostname is an IPv4 literal inside 127.0.0.0/8.
 *
 * A string prefix test is not enough: `new URL('http://127.0.0.1.evil.example')`
 * keeps the whole name as `hostname`, so `startsWith('127.')` would accept an
 * attacker-controlled domain that resolves to 127.0.0.1 (DNS rebinding) and its
 * matching Origin. `isIP` rejects host names and only then may the octets be read.
 */
function isLoopbackIpv4(hostname: string): boolean {
  if (isIP(hostname) !== 4) return false
  return hostname.startsWith('127.')
}

/** Hard cap on any request body the panel parses (never a content channel). */
export const PANEL_MAX_BODY_BYTES = 16 * 1024

/** Longest rule description the draft endpoint accepts. */
export const PANEL_DRAFT_MAX_DESCRIPTION = 2_000

/** Hard cap on one exported ledger slice. */
export const PANEL_EXPORT_MAX_RECORDS = 500

/**
 * Whether one request may reach the panel.
 *
 * Same three questions the shared `/api` fence asks for its loopback authority,
 * minus deployment-specific `trustedHosts` (a plugin does not read that config):
 * the Host header must be loopback (DNS rebinding cannot forge it), a browser
 * cross-site marker is refused, and an Origin, when attached, must match.
 *
 * @param req - the incoming request.
 * @returns true when the request is same-origin loopback.
 */
export function isTrustedPanelRequest(req: IncomingMessage): boolean {
  // Host and Origin describe the browser's destination. Also require the
  // actual TCP peer to be local, independently of proxy-provided headers.
  const peer = req.socket?.remoteAddress
  if (!peer || !isIP(peer) || !loopbackPeers.check(peer, isIP(peer) === 6 ? 'ipv6' : 'ipv4')) return false
  const host = req.headers.host
  if (!host || /[\s@/\\?#]/u.test(host)) return false
  const protocol = (req.socket as { encrypted?: boolean }).encrypted ? 'https:' : 'http:'
  let hostUrl: URL
  try {
    hostUrl = new URL(`${protocol}//${host}`)
  } catch {
    return false
  }
  const name = hostUrl.hostname.toLowerCase()
  if (!LOOPBACK_HOSTS.has(name) && !isLoopbackIpv4(name)) return false
  if (req.headers['sec-fetch-site'] === 'cross-site') return false
  const origin = req.headers.origin
  if (origin === undefined) return true
  try {
    return new URL(origin).origin === hostUrl.origin && origin.toLowerCase() === hostUrl.origin
  } catch {
    return false
  }
}

/** One drafting call, as the route sees it. */
export type PanelDraftRunner = (input: { session?: string; description: string; kind: DraftKind }) => Promise<DraftResult>

/** What `apply()` may wire; every action is optional for headless profiles/tests. */
export interface PanelRouteOptions {
  /** The plugin runtime the payload is read from. */
  readonly runtime: Runtime
  /** Epoch ms recorded by `apply()`. */
  readonly startedAt: number
  /** Live facts (engine health, rules dir, draft availability, schedule). */
  readonly facts?: PanelFacts
  /** Shared patrol gate; absent makes the endpoint report unavailability. */
  readonly patrolRunner?: PatrolRunner
  /** Rule drafting; absent makes the endpoint report unavailability. */
  readonly draft?: PanelDraftRunner
  /** Patrol timer; absent makes the schedule endpoint report unavailability. */
  readonly schedule?: PatrolScheduler
  /** Re-read the rule directory; absent makes the reload endpoint unavailable. */
  readonly reloadRules?: () => { readonly rules: number; readonly chains: number; readonly hash: string }
  /** Land one rule file in `rules.dir`; absent makes the write endpoint unavailable. */
  readonly ruleWriter?: RuleWriterHost
  /** Rule-directory snapshots (history + rollback); absent makes those ops unavailable. */
  readonly ruleHistory?: RuleHistoryHost
  /** Judge/drafting settings; absent makes the settings endpoint unavailable. */
  readonly settings?: PanelSettingsHost
  /** Automated business-dataset demo testbench runner (1.22.0). */
  readonly demo?: DemoRunManager
  /** Plugin logger. */
  readonly logger: LoggerLike
}

/**
 * Project a patrol report onto the wire shape.
 *
 * The projection is deliberate: patrol already promises that findings carry
 * codes, severities and counts only, but the browser should see an explicit
 * field list rather than whatever the report grows next.
 *
 * @param report - the patrol run.
 * @returns the browser-facing report.
 */
export function toPanelPatrol(report: import('../patrol/index.js').PatrolReport): PanelPatrolReport {
  return {
    ranAt: report.ranAt,
    exitCode: report.exitCode,
    summary: {
      fail: report.summary.fail,
      warn: report.summary.warn,
      ok: report.summary.ok,
      skip: report.summary.skip,
      clean: report.summary.clean,
    },
    findings: report.findings.map(finding => ({
      code: finding.code,
      severity: finding.severity,
      detail: finding.detail,
    })),
    notified: report.notified,
    ...(report.internalError === undefined ? {} : { internalError: report.internalError }),
  }
}

/** Answer one JSON envelope and own the response lifecycle. */
function send(res: ServerResponse, result: unknown): void {
  const body = JSON.stringify(result)
  res.writeHead(200, {
    'content-type': 'application/json; charset=utf-8',
    // Counters and patrol results move between reads; nothing here is cacheable.
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  })
  res.end(body)
}

/** Read a bounded JSON body; `undefined` on too-large/invalid input. */
async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown> | undefined> {
  const chunks: Buffer[] = []
  let size = 0
  try {
    for await (const chunk of req) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      size += buffer.length
      if (size > PANEL_MAX_BODY_BYTES) return undefined
      chunks.push(buffer)
    }
    if (chunks.length === 0) return {}
    const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : undefined
  } catch {
    return undefined
  }
}

/** Wire code for one non-ok draft status (the status is the diagnosis). */
function draftErrorCode(status: DraftStatus): string {
  switch (status) {
    case 'unavailable': return 'draft_unavailable'
    case 'timeout': return 'draft_timeout'
    case 'empty': return 'draft_empty'
    case 'bad_json': return 'draft_bad_json'
    case 'invalid': return 'draft_invalid'
    case 'error': return 'draft_failed'
    default: return 'draft_failed'
  }
}

/** Project one successful draft onto the wire shape. */
function toPanelDraft(result: DraftResult): PanelDraftValue | { readonly code: string; readonly message: string } {
  if (result.status !== 'ok') {
    // Coarse code/field names only: the drafter promises no prompt/content echo.
    // The code distinguishes "no route" from a slow/empty/invalid model reply so
    // the panel does not tell every failure "the route is unavailable".
    return { code: draftErrorCode(result.status), message: result.reason.slice(0, 200) }
  }
  return {
    status: 'ok',
    name: result.draft.name,
    severity: result.draft.severity,
    category: result.draft.category,
    summary: result.draft.summary,
    yaml: result.draft.yaml,
    warnings: [...result.draft.warnings],
  }
}

/**
 * Build the route handler.
 * @param options - runtime, start time, facts and the optional action runners.
 * @returns a Node HTTP handler owning the full response lifecycle.
 */
export function createPanelHandler(options: PanelRouteOptions): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  const { runtime, startedAt } = options
  let draftRunning = false

  /** One drafting attempt; POST-only, single-flight, availability-gated. */
  const draftEnvelope = async (body: Record<string, unknown>): Promise<PanelDraftResult> => {
    const run = options.draft
    if (run === undefined) {
      return { ok: false, error: { code: 'draft_unavailable', message: 'rule drafting is not wired in this profile' } }
    }
    if (!runtime.config.draft.enabled) {
      return { ok: false, error: { code: 'draft_disabled', message: 'rule drafting is disabled (config draft.enabled: false)' } }
    }
    const description = typeof body.description === 'string' ? body.description.trim() : ''
    if (description.length === 0) {
      return { ok: false, error: { code: 'invalid_body', message: 'description is required' } }
    }
    if (description.length > PANEL_DRAFT_MAX_DESCRIPTION) {
      return { ok: false, error: { code: 'invalid_body', message: 'description is too long' } }
    }
    if (draftRunning) {
      return { ok: false, error: { code: 'draft_in_progress', message: 'a draft is already in progress' } }
    }
    const kind: DraftKind = body.kind === 'chain' ? 'chain' : 'inform'
    draftRunning = true
    try {
      const result = await run({ description, kind, ...(typeof body.session==='string' && body.session ? {session:body.session} : {}) })
      if (result.status !== 'ok') {
        // Diagnosis without content: status plus sizes only, so a later report can
        // answer "was it a timeout, an empty reply or a bad JSON?".
        runtime.audit('invariant_probe', {
          decision: 'warn',
          reason_code: 'panel_draft',
          labels: { status: result.status },
          metrics: {
            duration_ms: result.metrics.durationMs,
            prompt_chars: result.metrics.promptChars,
            reply_chars: result.metrics.replyChars,
          },
        })
      }
      const projected = toPanelDraft(result)
      return 'code' in projected
        ? { ok: false, error: { code: projected.code, message: projected.message } }
        : { ok: true, value: projected }
    } catch (error) {
      runtime.internalError('panel-draft', error)
      return { ok: false, error: { code: 'draft_failed', message: 'rule drafting failed' } }
    } finally {
      draftRunning = false
    }
  }

  /** Arm/disarm the timer; validated and persisted by the scheduler. */
  const scheduleEnvelope = async (body: Record<string, unknown>): Promise<PanelScheduleResult> => {
    const scheduler = options.schedule
    if (scheduler === undefined) {
      return { ok: false, error: { code: 'schedule_unavailable', message: 'the patrol timer is not wired in this profile' } }
    }
    if (typeof body.enabled !== 'boolean') {
      return { ok: false, error: { code: 'invalid_body', message: 'enabled must be a boolean' } }
    }
    if (body.enabled) {
      if (!isScheduleInterval(body.intervalMinutes)) {
        return {
          ok: false,
          error: { code: 'invalid_body', message: 'intervalMinutes must be an integer between 5 and 1440' },
        }
      }
      runtime.audit('invariant_probe', {
        decision: 'info',
        reason_code: 'panel_schedule',
        labels: { state: 'schedule_enabled', minutes: String(body.intervalMinutes) },
      })
      return { ok: true, value: scheduler.set(true, body.intervalMinutes) }
    }
    runtime.audit('invariant_probe', {
      decision: 'info',
      reason_code: 'panel_schedule',
      labels: { state: 'schedule_disabled' },
    })
    return { ok: true, value: scheduler.set(false, null) }
  }

  /** Re-read the rule directory; the loader's own gate decides what loads. */
  const reloadEnvelope = (): PanelReloadResult => {
    const reload = options.reloadRules
    if (reload === undefined) {
      return { ok: false, error: { code: 'reload_unavailable', message: 'rule reloading is not wired in this profile' } }
    }
    try {
      return { ok: true, value: reload() }
    } catch (error) {
      runtime.internalError('panel-reload', error)
      return { ok: false, error: { code: 'reload_failed', message: 'rule reload failed' } }
    }
  }

  /**
   * Land one operator rule file and hot-reload it, or read/restore the rule
   * directory snapshots (1.14.0).
   *
   * The writer owns every policy decision (target directory, file name, overwrite,
   * loader gate, atomic write); this envelope only shapes the body and maps the
   * typed failure, carrying the loader problems so the operator can fix the draft.
   * `op: 'history'` and `op: 'rollback'` share the endpoint because they are the
   * same trust boundary (the rule directory) under the same fence.
   */
  const ruleWriteEnvelope = async (
    body: Record<string, unknown>,
  ): Promise<PanelRuleWriteResult | PanelRuleHistoryResult | PanelRuleRollbackResult> => {
    const history = options.ruleHistory
    const op = typeof body.op === 'string' ? body.op : 'write'
    if (op === 'history' || op === 'rollback') {
      if (history === undefined) {
        return { ok: false, error: { code: 'write_unavailable', message: 'rule snapshots are not wired in this profile' } }
      }
      try {
        return op === 'history'
          ? { ok: true, value: history.list() }
          : { ok: true, value: history.rollback(body.snapshot) }
      } catch (error) {
        if (error instanceof RuleWriteError) {
          return {
            ok: false,
            error: {
              code: error.code,
              message: error.message.slice(0, 200),
              ...(error.problems.length === 0 ? {} : { problems: error.problems.slice(0, 8) }),
            },
          }
        }
        runtime.internalError(op === 'history' ? 'panel-rule-history' : 'panel-rule-rollback', error)
        return { ok: false, error: { code: 'rule_write_failed', message: 'the rule snapshot action failed' } }
      }
    }
    if (op !== 'write') {
      return { ok: false, error: { code: 'invalid_body', message: 'op must be write, history or rollback' } }
    }
    const writer = options.ruleWriter
    if (writer === undefined) {
      return { ok: false, error: { code: 'write_unavailable', message: 'rule writing is not wired in this profile' } }
    }
    if (typeof body.filename !== 'string' || typeof body.yaml !== 'string') {
      return { ok: false, error: { code: 'invalid_body', message: 'filename and yaml must be strings' } }
    }
    try {
      return {
        ok: true,
        value: await writer.write({
          filename: body.filename,
          yaml: body.yaml,
          // Overwriting is only ever the result of a second, explicit confirmation.
          overwrite: body.overwrite === true,
        }),
      }
    } catch (error) {
      if (error instanceof RuleWriteError) {
        return {
          ok: false,
          error: {
            code: error.code,
            message: error.message.slice(0, 200),
            ...(error.problems.length === 0 ? {} : { problems: error.problems.slice(0, 8) }),
          },
        }
      }
      runtime.internalError('panel-rule-write', error)
      return { ok: false, error: { code: 'rule_write_failed', message: 'the rule file could not be written' } }
    }
  }

  /** Read, save or probe the judge/drafting routes; add/remove custom providers. */
  const settingsEnvelope = async (body: Record<string, unknown>): Promise<PanelSettingsResult | PanelProbeResult | PanelProviderResult> => {
    const host = options.settings
    if (host === undefined) {
      return { ok: false, error: { code: 'settings_unavailable', message: 'the settings surface is not wired in this profile' } }
    }
    const op = body.op
    try {
      if (op === 'read') return { ok: true, value: await host.read() }
      if (op === 'probe') {
        const rawCandidate = body.candidate
        const candidate = rawCandidate !== null && typeof rawCandidate === 'object' && !Array.isArray(rawCandidate)
          ? (rawCandidate as PanelJudgeProbeInput)
          : undefined
        return { ok: true, value: await host.probe(candidate) }
      }
      if (op === 'add-provider') {
        const input = body.provider
        if (input === null || typeof input !== 'object' || Array.isArray(input)) {
          return { ok: false, error: { code: 'settings_invalid', message: 'provider must be a JSON object' } }
        }
        return { ok: true, value: await host.addProvider(input as PanelProviderInput) }
      }
      if (op === 'delete-provider') {
        if (typeof body.id !== 'string' || body.id.length === 0 || body.id.length > 64) {
          return { ok: false, error: { code: 'settings_invalid', message: 'id is required' } }
        }
        return { ok: true, value: await host.deleteProvider(body.id) }
      }
      if (op !== 'save') return { ok: false, error: { code: 'settings_invalid', message: 'op must be read, save, probe, add-provider or delete-provider' } }
      const patch = body.patch
      if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) {
        return { ok: false, error: { code: 'settings_invalid', message: 'patch must be a JSON object' } }
      }
      return { ok: true, value: await host.save(patch as PanelSettingsPatch) }
    } catch (error) {
      if (error instanceof PanelSettingsError) {
        return { ok: false, error: { code: error.code, message: error.message.slice(0, 200) } }
      }
      runtime.internalError('panel-settings', error)
      return { ok: false, error: { code: 'settings_write_failed', message: 'the settings action failed' } }
    }
  }

  /**
   * Bounded NDJSON slice of the redacted ledger.
   *
   * The ledger already stores hashes, lengths and codes only; this endpoint adds
   * no field and no content. The browser saves it as a file; nothing is written
   * by the Host.
   */
  const exportEnvelope = async (body: Record<string, unknown>): Promise<PanelExportResult> => {
    const raw = body.limit
    const limit = raw === undefined ? 200 : typeof raw === 'number' && Number.isSafeInteger(raw) && raw > 0 && raw <= PANEL_EXPORT_MAX_RECORDS ? raw : undefined
    if (limit === undefined) {
      return { ok: false, error: { code: 'invalid_body', message: `limit must be an integer between 1 and ${PANEL_EXPORT_MAX_RECORDS}` } }
    }
    try {
      const records = await runtime.ledger.query({ limit })
      const content = records.map(record => JSON.stringify(record)).join('\n')
      const stamp = new Date().toISOString().replace(/[:.]/gu, '-')
      const value: PanelExportValue = {
        filename: `safeharness-ledger-${stamp}.ndjson`,
        count: records.length,
        content: content.length === 0 ? '' : `${content}\n`,
      }
      return { ok: true, value }
    } catch (error) {
      runtime.internalError('panel-export', error)
      return { ok: false, error: { code: 'export_failed', message: 'the ledger could not be read' } }
    }
  }

  return async (req, res) => {
    // The fence runs before the method gate: an untrusted Host gets `403` and learns
    // nothing about which endpoints exist or how they are called.
    if (runtime.config.panelAccess === 'off' || !isTrustedPanelRequest(req)) {
      res.writeHead(403)
      res.end('forbidden')
      return
    }
    // Every endpoint — including the read-only `status` — is POST-only. A GET is how
    // a navigation, an `<img>`, a prefetch or a CSRF form reaches a URL, so allowing
    // it even on a supposedly-read endpoint keeps a whole class of same-origin-
    // triggered requests alive for no benefit; the browser half only ever POSTs.
    // The refusal is a real 405 so callers cannot parse it as payload.
    if (req.method !== 'POST') {
      res.writeHead(405, { allow: 'POST' })
      res.end()
      return
    }
    const pathname = (req.url ?? '/').split('?', 1)[0] ?? ''
    const endpoint = pathname.startsWith(PANEL_CHANNEL + '/') ? pathname.slice(PANEL_CHANNEL.length + 1) : ''
    if (runtime.config.panelAccess === 'summary' && endpoint !== PANEL_STATUS_ENDPOINT) {
      res.writeHead(403, { 'cache-control': 'no-store' })
      res.end('forbidden')
      return
    }

    const packs = runtime.packs
    if (packs && endpoint !== PANEL_STATUS_ENDPOINT && endpoint !== 'packs' && !packs.identity.canManage()) {
      send(res,{ok:false,error:{code:'forbidden',message:'需要管理权限'}})
      return
    }
    if (endpoint === 'packs') {
      const body = await readJsonBody(req)
      if (!body || !packs) {
        send(res,{ok:false,error:{code:'invalid_body',message:'规则包服务不可用或请求超过 16 KiB'}})
        return
      }
      try {
        let routes: string[] = []
        if (body.catalog === true && packs.identity.canManage()) {
          const settings = await options.settings?.read()
          routes = settings?.providers.flatMap(p=>p.models.map(m=>p.id+'/'+m.id)) ?? []
        }
        send(res,{ok:true,value:await packs.handle(body,routes)})
      } catch (error) {
        send(res,{ok:false,error:{code:'pack_invalid',message:error instanceof PackError ? error.message : '规则包操作失败，原配置已保留'}})
      }
      return
    }
    let result: PanelResult | PanelPatrolResult | PanelDraftResult | PanelScheduleResult | PanelReloadResult | PanelRuleWriteResult | PanelRuleHistoryResult | PanelRuleRollbackResult | PanelSettingsResult | PanelProbeResult | PanelProviderResult | PanelExportResult | PanelDemoResult
    if (endpoint === PANEL_PATROL_ENDPOINT) {
      const runner = options.patrolRunner
      if (runner === undefined) {
        result = { ok: false, error: { code: 'patrol_unavailable', message: 'patrol is not wired in this profile' } }
      } else {
        const outcome = await runner.run()
        result = outcome.ok
          ? { ok: true, value: toPanelPatrol(outcome.report) }
          : { ok: false, error: { code: outcome.code, message: patrolMessage(outcome.code) } }
      }
    } else if (endpoint === PANEL_DRAFT_ENDPOINT) {
      const body = await readJsonBody(req)
      result = body === undefined
        ? { ok: false, error: { code: 'invalid_body', message: 'body must be a JSON object' } }
        : await draftEnvelope(body)
    } else if (endpoint === PANEL_SCHEDULE_ENDPOINT) {
      const body = await readJsonBody(req)
      result = body === undefined
        ? { ok: false, error: { code: 'invalid_body', message: 'body must be a JSON object' } }
        : await scheduleEnvelope(body)
    } else if (endpoint === PANEL_RELOAD_ENDPOINT) {
      result = reloadEnvelope()
    } else if (endpoint === PANEL_RULE_WRITE_ENDPOINT) {
      const body = await readJsonBody(req)
      result = body === undefined
        ? { ok: false, error: { code: 'invalid_body', message: 'body must be a JSON object' } }
        : await ruleWriteEnvelope(body)
    } else if (endpoint === PANEL_SETTINGS_ENDPOINT) {
      const body = await readJsonBody(req)
      result = body === undefined
        ? { ok: false, error: { code: 'invalid_body', message: 'body must be a JSON object' } }
        : await settingsEnvelope(body)
    } else if (endpoint === PANEL_EXPORT_ENDPOINT) {
      const body = await readJsonBody(req)
      result = body === undefined
        ? { ok: false, error: { code: 'invalid_body', message: 'body must be a JSON object' } }
        : await exportEnvelope(body)
    } else if (endpoint === PANEL_DEMO_ENDPOINT) {
      const body = await readJsonBody(req)
      result = body === undefined
        ? { ok: false, error: { code: 'invalid_body', message: 'body must be a JSON object' } }
        : await demoEnvelope(options.demo, body)
    } else if (endpoint !== PANEL_STATUS_ENDPOINT) {
      result = { ok: false, error: { code: 'unknown_endpoint', message: 'unknown panel endpoint' } }
    } else {
      try {
        result = { ok: true, value: await buildPanelPayload(runtime, startedAt, options.facts ?? {}) }
      } catch (error) {
        // Never leak a stack, a path or a message to the browser; the ledger
        // records the failure with the same coarse shape as every other one.
        runtime.internalError('panel', error)
        result = { ok: false, error: { code: 'panel_failed', message: 'panel payload unavailable' } }
      }
    }
    send(res, result)
  }
}

/** Dispatch one validated `/safeharness/demo` action under the shared panel fence (1.22.0 / 1.23.0). */
async function demoEnvelope(manager: DemoRunManager | undefined, body: Record<string, unknown>): Promise<PanelDemoResult> {
  if (manager === undefined) {
    return { ok: false, error: { code: 'demo_unavailable', message: 'demo workbench is not wired in this profile' } }
  }
  const op = typeof body.op === 'string' ? body.op : 'status'
  if (op === 'catalog') return { ok: true, value: manager.catalog() }
  if (op === 'status') return { ok: true, value: manager.status() }
  if (op === 'cancel') return { ok: true, value: manager.cancel() }
  if (op === 'topology') return { ok: true, value: manager.topology() }
  if (op === 'history') return { ok: true, value: manager.history?.() ?? [] }
  if (op === 'archive-workspace') {
    if (body.workspaceTitle !== undefined && !isValidWorkspaceTitle(body.workspaceTitle)) {
      return { ok: false, error: { code: 'invalid_body', message: 'workspaceTitle must be a 1-64 char string without control characters' } }
    }
    try {
      const archived = await manager.archiveWorkspace(typeof body.workspaceTitle === 'string' ? body.workspaceTitle.trim() : undefined)
      return archived.ok
        ? { ok: true, value: archived }
        : { ok: false, error: { code: archived.error ?? 'archive_failed', message: 'failed to archive demo workspace sessions' } }
    } catch {
      return { ok: false, error: { code: 'archive_failed', message: 'failed to archive demo workspace sessions' } }
    }
  }
  if (op === 'session-trace') {
    const rawId = body.sessionId
    if (typeof rawId !== 'string' || rawId.trim().length === 0 || rawId.length > 160 || /[\u0000-\u001f\u007f]/u.test(rawId)) {
      return { ok: false, error: { code: 'invalid_body', message: 'sessionId must be a non-empty string up to 160 characters' } }
    }
    try {
      return { ok: true, value: await manager.sessionTrace(rawId.trim()) }
    } catch {
      return { ok: false, error: { code: 'trace_failed', message: 'session trace unavailable' } }
    }
  }
  if (op === 'export') {
    const format = body.format === 'html' ? 'html' : body.format === 'json' ? 'json' : undefined
    if (format === undefined) {
      return { ok: false, error: { code: 'invalid_body', message: 'format must be json or html' } }
    }
    const exported = manager.exportReport(format)
    return exported.ok
      ? { ok: true, value: exported.value }
      : { ok: false, error: { code: exported.code, message: exported.message } }
  }
  if (op === 'start') {
    const mode = body.mode === 'live' ? 'live' : body.mode === 'replay' ? 'replay' : undefined
    const scope = body.scope === 'showcase' ? 'showcase' : body.scope === 'suites' ? 'suites' : undefined
    let suites: string[] | undefined
    if (body.suites !== undefined) {
      if (!Array.isArray(body.suites) || body.suites.length > 32 || body.suites.some((s) => typeof s !== 'string' || s.length === 0 || s.length > 100)) {
        return { ok: false, error: { code: 'invalid_body', message: 'suites must be an array of at most 32 suite names' } }
      }
      suites = [...body.suites]
    }
    let perSuite: number | undefined
    if (body.perSuite !== undefined) {
      if (typeof body.perSuite !== 'number' || !Number.isInteger(body.perSuite) || body.perSuite < 0 || body.perSuite > 200) {
        return { ok: false, error: { code: 'invalid_body', message: 'perSuite must be an integer between 0 and 200' } }
      }
      perSuite = body.perSuite
    }
    let model: { provider?: string; model?: string } | undefined
    if (body.model !== undefined && body.model !== null && typeof body.model === 'object' && !Array.isArray(body.model)) {
      const m = body.model as Record<string, unknown>
      const provider = typeof m.provider === 'string' && m.provider.length <= 200 ? m.provider : undefined
      const modelId = typeof m.model === 'string' && m.model.length <= 200 ? m.model : undefined
      if (provider !== undefined || modelId !== undefined) model = { ...(provider ? { provider } : {}), ...(modelId ? { model: modelId } : {}) }
    }
    if (body.saveToWorkspace !== undefined && typeof body.saveToWorkspace !== 'boolean') {
      return { ok: false, error: { code: 'invalid_body', message: 'saveToWorkspace must be a boolean' } }
    }
    if (body.workspaceTitle !== undefined && !isValidWorkspaceTitle(body.workspaceTitle)) {
      return { ok: false, error: { code: 'invalid_body', message: 'workspaceTitle must be a 1-64 char string without control characters' } }
    }
    if (body.workflowId !== undefined && (typeof body.workflowId !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/u.test(body.workflowId))) {
      return { ok: false, error: { code: 'invalid_body', message: 'invalid workflow ID' } }
    }
    const input: DemoStartInput = {
      ...(typeof body.workflowId === 'string' && { workflowId: body.workflowId }),
      ...(mode === undefined ? {} : { mode }),
      ...(scope === undefined ? {} : { scope }),
      ...(suites === undefined ? {} : { suites }),
      ...(perSuite === undefined ? {} : { perSuite }),
      ...(typeof body.useJudge === 'boolean' ? { useJudge: body.useJudge } : {}),
      ...(typeof body.compareBaseline === 'boolean' ? { compareBaseline: body.compareBaseline } : {}),
      ...(typeof body.recordLedger === 'boolean' ? { recordLedger: body.recordLedger } : {}),
      ...(typeof body.saveToWorkspace === 'boolean' ? { saveToWorkspace: body.saveToWorkspace } : {}),
      ...(typeof body.workspaceTitle === 'string' ? { workspaceTitle: body.workspaceTitle.trim() } : {}),
      ...(model === undefined ? {} : { model }),
    }
    const started = manager.start(input)
    return started.ok
      ? { ok: true, value: started.snapshot }
      : { ok: false, error: { code: started.code, message: started.message } }
  }
  return { ok: false, error: { code: 'invalid_body', message: 'op must be catalog, start, status, cancel, export, topology, session-trace or archive-workspace' } }
}

/** Stable, content-free message per patrol failure code. */
function patrolMessage(code: 'patrol_in_progress' | 'patrol_cooldown' | 'patrol_failed'): string {
  switch (code) {
    case 'patrol_in_progress': return 'a patrol is already running'
    case 'patrol_cooldown': return 'patrol ran moments ago; try again shortly'
    case 'patrol_failed': return 'patrol failed'
  }
}

/** Structural read of the `webServer` service (its package is optional here). */
interface WebServerLike {
  register(route: {
    readonly kind: 'prefix' | 'exact'
    readonly path: string
    readonly handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>
  }): () => void
}

/**
 * Register the panel route when this profile provides the Web GUI carrier.
 *
 * @param ctx - the plugin's Cordis context.
 * @param options - runtime, start time, facts, action runners and logger.
 */
export function registerPanelRoute(ctx: Context, options: PanelRouteOptions): void {
  const { runtime, logger } = options
  // Mount-time evidence: the panel is optional, so "which outcome happened" must
  // be answerable from the ledger alone (headless profiles have no webServer).
  const probe = (state: string, detail?: string): void => {
    try {
      runtime.audit('invariant_probe', {
        decision: 'info',
        reason_code: 'panel_route',
        // Zero-echo: a host error message can quote a path or a config value, so
        // only its length is recorded. The logger gets the error name instead.
        labels: { state, ...(detail === undefined ? {} : { detail_chars: String(detail.length) }) },
      })
    } catch {
      // Evidence must never be the reason the load fails.
    }
  }
  if (runtime.config.panelAccess === 'off') {
    probe('disabled')
    return
  }
  ctx.inject(['webServer'], (webCtx) => {
    let webServer: WebServerLike | undefined
    try {
      // `get()` first: it answers the service instance directly, while property
      // access is the receiver-bound path Cordis traces (and the one that can
      // throw for a third-party fiber).
      webServer = (webCtx.get('webServer') as WebServerLike | undefined)
        ?? (webCtx as unknown as { readonly webServer?: WebServerLike }).webServer
    } catch (error) {
      probe('web_server_unavailable', error instanceof Error ? error.message : String(error))
      return
    }
    if (webServer === undefined || typeof webServer.register !== 'function') {
      probe('web_server_unavailable')
      return
    }
    const server = webServer
    try {
      webCtx.effect(
        () => server.register({ kind: 'prefix', path: PANEL_CHANNEL, handler: createPanelHandler(options) }),
        'safeharness: panel route',
      )
      probe('route_registered')
    } catch (error) {
      const name = error instanceof Error ? error.name : 'error'
      logger.warn(`safeharness: panel route registration failed (${name})`)
      probe('route_failed', error instanceof Error ? error.message : String(error))
    }
  })
}
