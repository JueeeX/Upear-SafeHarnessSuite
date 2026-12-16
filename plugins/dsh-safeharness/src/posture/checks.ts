/**
 * Deployment posture checks (plan §6.9). Each check is a pure function of the
 * observed environment plus our own config; none of them print a value that
 * could be a secret (modes, codes, counts only).
 * @module
 */
import type { ResolvedConfig } from '../config.js'
import type { PostureEnv, PostureFinding, PostureSeverity } from '../engine/types.js'
import { SANDBOX_MODES, widestSandboxMode } from '../engine/types.js'
import { matchNamePattern } from '../engine/tool.js'

/** Every posture code this version can emit; `posture.failOn` matches these. */
export const POSTURE_CODES = [
  'sandbox_danger_full_access',
  'approval_never',
  'hmr_enabled',
  'rules_loaded',
  'ledger_writable',
  'ledger_chain_ok',
  'output_guard_off',
  'judge_unavailable',
  'plugin_version_mismatch',
  'engine_sidecar_unavailable',
  'arg_schema_invalid',
  'third_party_plugins',
] as const

/** One known posture code. */
export type PostureCode = (typeof POSTURE_CODES)[number]

/** Hours after which "no ledger write" becomes a warning. */
const LEDGER_STALE_HOURS = 24

/** Build a finding. */
function finding(code: PostureCode, severity: PostureSeverity, detail: string): PostureFinding {
  return { code, severity, detail }
}

/**
 * Run every posture check.
 *
 * @param config - resolved config (the checks care about preset, modes and failOn).
 * @param env - observed environment; absent observations degrade to SKIP, never to OK.
 * @returns findings in {@link POSTURE_CODES} order.
 */
export function runPostureChecks(config: ResolvedConfig, env: PostureEnv): PostureFinding[] {
  const hardened = config.preset === 'hardened'
  const findings: PostureFinding[] = []

  // --- sandbox -----------------------------------------------------------------
  //
  // The mode is per **session** on DSH: `ctx.sandboxPolicy.resolve()` returns the
  // deployment default when asked without a session, while every live session may
  // run at its own mode (a `sandbox/mode` event outranks the default). Reporting the
  // session-less default as "the mode" is how a deployment ends up claiming a
  // confinement it does not have, so this check reads the widest mode actually in
  // force and refuses to call an unreadable answer OK.
  const sandbox = env.sandbox
  if (sandbox === undefined) {
    findings.push(finding(
      'sandbox_danger_full_access',
      'SKIP',
      'sandbox policy service not composed; the file-sandbox mode is unknown',
    ))
  } else {
    const inForce = widestSandboxMode(sandbox)
    // One clause naming where the answer came from, then the per-mode census.
    // Codes, modes and counts only: no session id, no workspace path.
    const parts: string[] = []
    if (sandbox.defaultMode !== undefined) parts.push(`default ${sandbox.defaultMode}`)
    if (sandbox.sessionMode !== undefined) parts.push(`sessions up to ${sandbox.sessionMode}`)
    if (sandbox.observedSessions > 0) parts.push(`${sandbox.observedSessions} session(s) observed`)
    if (sandbox.unknownSessions > 0) parts.push(`${sandbox.unknownSessions} unreadable`)
    const census = SANDBOX_MODES
      .filter((mode) => sandbox.census[mode] > 0)
      .map((mode) => `${sandbox.census[mode]}×${mode}`)
      .join(', ')
    const detail = `${parts.join(', ') || 'nothing resolved'}${census.length > 0 ? ` [${census}]` : ''}`

    if (inForce === 'danger-full-access') {
      findings.push(finding(
        'sandbox_danger_full_access',
        hardened ? 'FAIL' : 'WARN',
        `sandbox mode is danger-full-access: the file sandbox is disabled (${detail})`,
      ))
    } else if (sandbox.unknownSessions > 0) {
      // An unreadable mode is not a pass: those sessions could be running
      // unrestricted, and this check exists precisely to catch that.
      findings.push(finding(
        'sandbox_danger_full_access',
        hardened ? 'FAIL' : 'WARN',
        `sandbox mode is unverified for some sessions; the widest mode read is ${inForce ?? 'none'} (${detail})`,
      ))
    } else if (inForce === undefined) {
      findings.push(finding(
        'sandbox_danger_full_access',
        'SKIP',
        'sandbox policy service composed but never resolved a mode',
      ))
    } else if (sandbox.observedSessions === 0) {
      // The load-time gate runs before any seam is wired, so at that moment there is
      // no session to resolve for: only the deployment default is known. Calling
      // that OK is the very false assurance this check exists to prevent — the
      // default says nothing about the conversations that will run under it.
      findings.push(finding(
        'sandbox_danger_full_access',
        'SKIP',
        `deployment default is ${inForce}, but no session has been observed yet; per-session modes are unverified (${detail})`,
      ))
    } else {
      findings.push(finding(
        'sandbox_danger_full_access',
        'OK',
        `sandbox mode is ${inForce} (${detail})`,
      ))
    }
  }

  // --- approval ----------------------------------------------------------------
  if (env.approvalPolicy === undefined) {
    findings.push(finding('approval_never', 'SKIP', 'approval policy not resolvable without a session; re-run with an active session'))
  } else if (env.approvalPolicy === 'never' && config.approval.mode === 'delegate') {
    findings.push(finding(
      'approval_never',
      hardened ? 'FAIL' : 'WARN',
      'approval policy is never while the bridge delegates: no human gate can stop an ask',
    ))
  } else if (env.approvalPolicy === 'never' && config.tools.askTools.length > 0) {
    findings.push(finding(
      'approval_never',
      hardened ? 'FAIL' : 'WARN',
      `approval policy is never while ${config.tools.askTools.length} tool pattern(s) require approval (tools.askTools): host will auto-reject instead of prompting`,
    ))
  } else {
    findings.push(finding('approval_never', 'OK', `approval policy is ${env.approvalPolicy}`))
  }

  // --- HMR ---------------------------------------------------------------------
  if (env.hmrMode === 'config-only') {
    findings.push(finding(
      'hmr_enabled',
      'OK',
      'HMR service present with root=[] (config patch watch only; module hot-swap inert)',
    ))
  } else if (env.hmrEnabled === undefined) {
    findings.push(finding('hmr_enabled', 'SKIP', 'loader entries not readable; HMR state unknown'))
  } else if (env.hmrEnabled) {
    findings.push(finding(
      'hmr_enabled',
      hardened ? 'FAIL' : 'OK',
      'hot-module reload is enabled: a reload briefly drops every guard listener (close it for hardened deployments)',
    ))
  } else {
    findings.push(finding('hmr_enabled', 'OK', 'HMR not composed'))
  }

  // --- rules -------------------------------------------------------------------
  if (env.rules === undefined || !env.rules.loaded) {
    findings.push(finding('rules_loaded', 'FAIL', 'no rule set is loaded; every detection surface is inert'))
  } else {
    findings.push(finding(
      'rules_loaded',
      'OK',
      `${env.rules.ruleCount} rule(s) loaded (ruleset ${env.rules.hash.slice(0, 12)})`,
    ))
  }

  // --- ledger writability ------------------------------------------------------
  if (env.ledger === undefined) {
    findings.push(finding('ledger_writable', 'SKIP', 'ledger not probed'))
  } else if (!env.ledger.writable) {
    findings.push(finding('ledger_writable', 'FAIL', 'the audit ledger is not writable; evidence cannot be recorded'))
  } else {
    const last = env.ledger.lastWriteAt
    if (last !== undefined && Date.now() - last > LEDGER_STALE_HOURS * 3600 * 1000) {
      findings.push(finding('ledger_writable', 'WARN', `no ledger write in the last ${LEDGER_STALE_HOURS}h`))
    } else {
      findings.push(finding('ledger_writable', 'OK', 'ledger writable'))
    }
  }

  // --- ledger chain ------------------------------------------------------------
  if (env.ledger === undefined) {
    findings.push(finding('ledger_chain_ok', 'SKIP', 'ledger not probed'))
  } else if (!env.ledger.chainOk && env.ledger.chainStatus === 'forked') {
    const forks = env.ledger.chainForks ?? 1
    const leaves = env.ledger.chainLeaves ?? 2
    findings.push(finding(
      'ledger_chain_ok',
      'WARN',
      `audit hash chain has ${forks} concurrent fork(s) across ${leaves} branch tail(s) (no tampered hashes or missing links); isolate audit.dir per profile`,
    ))
  } else if (!env.ledger.chainOk) {
    findings.push(finding(
      'ledger_chain_ok',
      hardened ? 'FAIL' : 'WARN',
      'the audit hash chain does not verify; the ledger was modified or truncated',
    ))
  } else {
    findings.push(finding('ledger_chain_ok', 'OK', 'ledger hash chain verifies'))
  }

  // --- output guard ------------------------------------------------------------
  if (hardened && config.output.mode === 'off') {
    findings.push(finding('output_guard_off', 'FAIL', 'hardened deployment has the output guard switched off'))
  } else {
    findings.push(finding('output_guard_off', 'OK', `output mode is ${config.output.mode}`))
  }

  // --- judge -------------------------------------------------------------------
  const anyJudgeActive = config.output.judge.enabled
    || config.input.judge !== 'off'
    || (config.results.judge ?? 'off') !== 'off'
  if (config.output.judge.enabled && (config.output.judge.provider === '' || config.output.judge.model === '')) {
    findings.push(finding(
      'judge_unavailable',
      hardened ? 'FAIL' : 'WARN',
      'the semantic judge is enabled but provider/model is empty; output review degrades to regex-only',
    ))
  } else if (anyJudgeActive && env.judgeHealth !== undefined && env.judgeHealth.degraded) {
    const code = env.judgeHealth.failureCode ? ` (${env.judgeHealth.failureCode})` : ''
    const route = env.judgeHealth.route || '(empty)'
    findings.push(finding(
      'judge_unavailable',
      hardened ? 'FAIL' : 'WARN',
      `semantic judge route ${route} is degraded: ${env.judgeHealth.state}${code}; high-risk hits pause while low-risk queries degrade`,
    ))
  } else {
    findings.push(finding('judge_unavailable', 'OK', config.output.judge.enabled ? 'judge configured' : 'judge disabled'))
  }

  // --- version mismatch --------------------------------------------------------
  if (env.versionMismatch !== undefined && env.versionMismatch.length > 0) {
    findings.push(finding(
      'plugin_version_mismatch',
      hardened ? 'FAIL' : 'WARN',
      `${env.versionMismatch.length} DSH package version mismatch(es): ${env.versionMismatch.join(', ')}`,
    ))
  } else {
    findings.push(finding('plugin_version_mismatch', 'OK', 'host package versions match the pinned peers'))
  }

  // --- input engine ------------------------------------------------------------
  // A configured-but-unusable engine is a FAIL regardless of preset: the operator
  // asked for this control and it is not running. Whether that blocks the load is
  // `posture.failOn`'s business (hardened includes this code by default).
  if (env.engine === undefined) {
    findings.push(finding('engine_sidecar_unavailable', 'SKIP', 'input engine not probed'))
  } else if (env.engine.kind === 'builtin') {
    findings.push(finding('engine_sidecar_unavailable', 'OK', 'built-in input engine'))
  } else if (env.engine.status === 'ready' && env.engine.rulesStale !== true) {
    findings.push(finding('engine_sidecar_unavailable', 'OK', 'python input engine ready'))
  } else {
    const stale = env.engine.rulesStale === true ? ', rules=stale' : ''
    findings.push(finding(
      'engine_sidecar_unavailable',
      'FAIL',
      `the configured python input engine is not ready (status=${env.engine.status}${stale})`,
    ))
  }

  // --- argument schemas --------------------------------------------------------
  // A declared `tools.argSchemas` entry that did not compile is not a crash and not
  // an empty pass: it is a control the operator asked for which is NOT running. The
  // config refused to guess at the declaration, so the only honest report is a WARN
  // naming how many entries were dropped. Hardened does not gate on it by default:
  // gating would turn one typo into a refusal to load, and the schema is additive to
  // the name/tag/SQL gates that already protect the same call.
  //
  // Read from the config, not from the probe: the compile happens inside
  // `resolveConfig`, so every posture run has the answer without touching the host.
  if (config.argSchemaProblems.length > 0) {
    findings.push(finding(
      'arg_schema_invalid',
      'WARN',
      `${config.argSchemaProblems.length} tools.argSchemas entr${config.argSchemaProblems.length === 1 ? 'y' : 'ies'} did not compile and are not enforced`,
    ))
  } else {
    findings.push(finding('arg_schema_invalid', 'OK', 'every declared argument schema compiled'))
  }

  // --- third-party plugins (same-process Node boundary visibility; 1.27.0) -----
  if (env.thirdPartyPlugins === undefined) {
    findings.push(finding(
      'third_party_plugins',
      'SKIP',
      'loader entries not readable; third-party plugin inventory unknown',
    ))
  } else {
    const allowed = config.posture.allowedPlugins ?? []
    const unapproved = env.thirdPartyPlugins.filter(
      (plugin) => allowed.length === 0 || !matchNamePattern(plugin, allowed),
    )
    if (unapproved.length > 0) {
      const sample = unapproved.slice(0, 8).join(', ')
      const suffix = unapproved.length > 8 ? ` (+${unapproved.length - 8} more)` : ''
      findings.push(finding(
        'third_party_plugins',
        'WARN',
        `${unapproved.length} unapproved third-party plugin(s) share this Node process (direct Node/fetch APIs bypass DSH hooks): ${sample}${suffix}`,
      ))
    } else {
      findings.push(finding('third_party_plugins', 'OK', 'no unapproved third-party plugins enabled'))
    }
  }

  return findings
}

/** Summary block, small enough to paste into a status response. */
export interface PostureSummary {
  readonly fail: number
  readonly warn: number
  readonly ok: number
  readonly skip: number
  /** True when there is no FAIL and no WARN. */
  readonly clean: boolean
}

/** Fold findings into counts plus a `clean` flag. */
export function summarize(findings: readonly PostureFinding[]): PostureSummary {
  let fail = 0
  let warn = 0
  let ok = 0
  let skip = 0
  for (const item of findings) {
    if (item.severity === 'FAIL') fail += 1
    else if (item.severity === 'WARN') warn += 1
    else if (item.severity === 'OK') ok += 1
    else skip += 1
  }
  return { fail, warn, ok, skip, clean: fail === 0 && warn === 0 }
}

/**
 * Codes from `posture.failOn` that actually FAILed right now.
 *
 * @param config - resolved config carrying the failOn list.
 * @param findings - the current report.
 * @returns the offending codes (empty means "load may proceed").
 */
export function failOnHits(config: ResolvedConfig, findings: readonly PostureFinding[]): string[] {
  if (config.posture.failOn.length === 0) return []
  const failed = new Set(findings.filter((item) => item.severity === 'FAIL').map((item) => item.code))
  return config.posture.failOn.filter((code) => failed.has(code))
}
