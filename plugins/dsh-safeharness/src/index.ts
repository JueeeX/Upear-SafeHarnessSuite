/**
 * Plugin entry point: `apply()` only wires (§6.1.1). Every decision lives in the
 * engine, every record shape in the ledger, every check in posture — this module
 * is the composition root and the place where fail-closed policy is decided.
 *
 * Load contract: any construction step that cannot be completed throws, which
 * refuses the plugin load (fail-closed, §6.1.1). The single exception is the
 * `observe` preset, where a broken rule file or an unwritable ledger degrades to
 * a loud warning plus an empty rule set, because observation must never take the
 * host down (§7).
 * @module
 */
import { readFileSync, watch } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import type { Context } from '@deepseek-ai/cordis'
import type { SettingsNamespace } from '@deepseek-ai/dsh-settings'
import { createEngine, type Engine } from './engine/index.js'
import { createSidecarEngine, type SidecarEngine } from './engine/sidecar-engine.js'
import { Sidecar, SidecarError } from './engine/sidecar.js'
import type { RuleSet } from './engine/types.js'
import { tryLoadRuleSet } from './engine/rules.js'
import { detectProfileNameFromPath, resolveLedgerDir, resolvePanelStatePath, resolveRulesHistoryDir, resolveSessionIndexPath } from './audit/paths.js'
import { PackManager } from './packs/manager.js'
import { createLedger } from './audit/ledger.js'
import { Config, resolveConfig, type SafeHarnessConfig, type ResolvedConfig } from './config.js'
import { createRuntime, type LoggerLike, type Runtime } from './runtime.js'
import { SessionStateStore } from './state.js'
import { installInputHook } from './hooks/input.js'
import { blocksText, sessionCreatedAtOf, sessionIdOf, sessionTitleOf, sessionWorkspaceOf } from './hooks/context.js'
import {
  observeApprovalPolicy,
  observeSandbox,
  observeSessionApproval,
  observeSessionSandbox,
  recordApprovalSwitch,
  recordSandboxSwitch,
} from './hooks/sandbox.js'
import { installToolHooks } from './hooks/tools.js'
import { installLlmHook, createJudgeFor, createDrafterFor, outputJudgeLimits } from './hooks/llm.js'
import { probeHostModelCatalog } from './judge/health.js'
import { installApprovalHook } from './hooks/approval.js'
import { runPosture, enforceLoadTimePosture, type PostureProbe } from './posture/report.js'
import { runPatrol, type PatrolProbe, type PatrolReport } from './patrol/index.js'
import { statusTool, postureTool, auditQueryTool, patrolTool, draftRuleTool, rulesCheckTool, judgeProbeTool } from './surface/tools.js'
import { registerPromptSection } from './surface/prompt.js'
import { safeharnessCommand, JUDGE_PROBE_TEXT, type JudgeCommandTarget, type DraftCommandTarget, type DemoCommandTarget } from './surface/commands.js'
import { createDemoRunManager } from './demo/manager.js'
import { registerPanelRoute } from './panel/route.js'
import { packagedRulesDir } from './util/packaged.js'
import { createPanelSettingsHost } from './panel/settings.js'
import { createRuleWriter } from './panel/rules-write.js'
import { createRuleHistory } from './panel/rules-history.js'
import { createPatrolRunner } from './panel/patrol-runner.js'
import { createPatrolScheduler } from './panel/schedule.js'
import { SAFEHARNESS_SERVICE, type HookFlags, type PluginHandle, type SafeHarnessService } from './service.js'
import { sha256Hex } from './util/hash.js'
import { VERSION } from './version.js'

export { Config }
export type { SafeHarnessConfig }
// Version and the pinned host surface are part of the package's public facts: the
// README, the compatibility matrix and tests/version.test.ts all quote them.
export { VERSION }

/** Plugin name shown in Cordis diagnostics. */
export const name = 'safeharness'

/**
 * Services this plugin cannot work without. Deliberately short: every additional
 * name is a way for the plugin to silently never start (a missing injected
 * service keeps the fiber PENDING). Optional seams (`settings`, `commands`,
 * `approval`, `llm`, `sandboxPolicy`, `loader`) are read with `ctx.get()` and
 * degrade instead.
 */
export const inject = ['tools', 'systemPrompt']

/** Settings namespace owning this plugin's user-editable config. */
const SETTINGS_NS = 'safeharness' as unknown as SettingsNamespace

/**
 * Host package versions this build has been verified against at RUNTIME — measured
 * from the RUNNING host, not from the profile tree: a DSH app resolves a plugin's
 * bare `@deepseek-ai/*` imports to its own bundled copies (0.4.0-rc.2 here), while
 * the profile's node_modules is only the build-time type source (0.2.2-rc.1).
 * `engines.dsh` is the coarse gate; this table is the
 * per-package detail `safeharness_status.host` and the posture check report.
 */
export const PINNED_VERSIONS: Readonly<Record<string, string>> = {
  '@deepseek-ai/cordis': '4.3.0',
  '@deepseek-ai/schemastery': '3.21.0',
  '@deepseek-ai/dsh-agent': '0.4.0-rc.2',
  '@deepseek-ai/dsh-commands': '0.4.0-rc.2',
  '@deepseek-ai/dsh-llm': '0.4.0-rc.2',
  '@deepseek-ai/dsh-session': '0.4.0-rc.2',
  '@deepseek-ai/dsh-settings': '0.4.0-rc.2',
  '@deepseek-ai/dsh-system-prompt': '0.4.0-rc.2',
  '@deepseek-ai/dsh-tools': '0.4.0-rc.2',
}

/**
 * Host versions this build was verified against on earlier DSH releases and still
 * accepts. DSH desktop updates arrive on the user's schedule, so a plugin release
 * has to keep working on the host it shipped with: `1.14.0` was measured on
 * `0.2.2-rc.3`, `1.14.1`–`1.26.0` on `0.2.2-rc.5`, and `1.27.0` on `0.3.0-rc.2`.
 * 1.27.2 loaded in Desktop 0.3.0-rc.3. The rc.4 and rc.5 pipelines were checked with scripts/verify-desktop.cjs.
 * Entries here are *added* only; dropping one is a breaking change.
 */
const PREVIOUSLY_VERIFIED_VERSIONS: Readonly<Record<string, readonly string[]>> = {
  '@deepseek-ai/cordis': ['4.2.1', '4.2.0', '4.1.0'],
  '@deepseek-ai/schemastery': ['3.20.1', '3.20.0', '3.19.0'],
  '@deepseek-ai/dsh-agent': ['0.3.0-rc.5', '0.3.0-rc.4', '0.3.0-rc.3', '0.3.0-rc.2', '0.2.2-rc.5', '0.2.2-rc.3'],
  '@deepseek-ai/dsh-commands': ['0.3.0-rc.5', '0.3.0-rc.4', '0.3.0-rc.3', '0.3.0-rc.2', '0.2.2-rc.5', '0.2.2-rc.3'],
  '@deepseek-ai/dsh-llm': ['0.3.0-rc.5', '0.3.0-rc.4', '0.3.0-rc.3', '0.3.0-rc.2', '0.2.2-rc.5', '0.2.2-rc.3'],
  '@deepseek-ai/dsh-session': ['0.3.0-rc.5', '0.3.0-rc.4', '0.3.0-rc.3', '0.3.0-rc.2', '0.2.2-rc.5', '0.2.2-rc.3'],
  '@deepseek-ai/dsh-settings': ['0.3.0-rc.5', '0.3.0-rc.4', '0.3.0-rc.3', '0.3.0-rc.2', '0.2.2-rc.5', '0.2.2-rc.3'],
  '@deepseek-ai/dsh-system-prompt': ['0.3.0-rc.5', '0.3.0-rc.4', '0.3.0-rc.3', '0.3.0-rc.2', '0.2.2-rc.5', '0.2.2-rc.3'],
  '@deepseek-ai/dsh-tools': ['0.3.0-rc.5', '0.3.0-rc.4', '0.3.0-rc.3', '0.3.0-rc.2', '0.2.2-rc.5', '0.2.2-rc.3'],
}

/** Every host version the posture check accepts for one package (pinned first). */
function acceptableVersions(packageName: string): readonly string[] {
  const pinned = PINNED_VERSIONS[packageName]
  if (pinned === undefined) return []
  return [pinned, ...(PREVIOUSLY_VERIFIED_VERSIONS[packageName] ?? [])]
}

/**
 * Packages whose resolved version must match exactly, because the plugin either
 * imports them at runtime or builds objects the host validates (`schemastery`
 * schemas, `cordis` services). The rest are reported for diagnosis only: an
 * optional companion (e.g. `dsh-invariants`) may legitimately resolve from the
 * profile tree and is not a contract breach.
 */
const VERSION_CRITICAL: ReadonlySet<string> = new Set([
  '@deepseek-ai/cordis',
  '@deepseek-ai/schemastery',
  '@deepseek-ai/dsh-tools',
])

/** An empty rule set for the observe-preset degrade path. */
function emptyRuleSet(reason: string): RuleSet {
  return {
    hash: sha256Hex(`empty:${reason}`),
    rules: [],
    chains: [],
    ruleCount: 0,
    chainCount: 0,
    sources: [],
    loadedAt: Date.now(),
  }
}

/** One-line summary of where the host packages came from (ledger label). */
function summarizeOrigin(surface: Record<string, HostSurfaceEntry>): string {
  const origins = new Set(Object.values(surface).map((entry) => entry.origin))
  if (origins.size === 1) return [...origins][0] ?? 'unknown'
  return 'mixed'
}

/** Human-readable surface list for the startup log (`dsh-tools=0.2.2-rc.5@app-bundle, …`). */
function describeSurface(surface: Record<string, HostSurfaceEntry>): string {
  return Object.entries(surface)
    .map(([packageName, entry]) => `${packageName.replace('@deepseek-ai/', '')}=${entry.version}@${entry.origin}`)
    .join(', ')
}

/**
 * Compact ledger labels for every host package we pin: the resolved version and
 * whether it came from the app bundle or the profile tree. One short string per
 * package keeps the whole `plugin_loaded` line small.
 */
function surfaceLabels(surface: Record<string, HostSurfaceEntry>): Record<string, string> {
  const labels: Record<string, string> = {}
  for (const [packageName, entry] of Object.entries(surface)) {
    labels[`host_${packageName.replace('@deepseek-ai/', '').replace(/-/gu, '_')}`] = `${entry.version}@${entry.origin}`
  }
  return labels
}

/** Logger adapter over Cordis's logger (which is callable and has level methods). */
function loggerOf(ctx: Context): LoggerLike {
  const logger = ctx.logger as unknown as Partial<LoggerLike> & ((message: string) => void)
  const call = (level: 'info' | 'warn' | 'error') => (message: string): void => {
    const fn = logger[level]
    if (typeof fn === 'function') fn.call(logger, message)
    else logger(message)
  }
  return { info: call('info'), warn: call('warn'), error: call('error') }
}

/** Which copy of a host package the running process actually loaded. */
export interface HostSurfaceEntry {
  readonly version: string
  /** `app-bundle` = shipped inside the DSH app bundle; `profile` = the profile's node_modules. */
  readonly origin: 'app-bundle' | 'profile' | 'other' | 'unknown'
}

/**
 * Test-only override for {@link probeHostSurface}.
 *
 * The probe answers with what the *running* process resolves, which in a unit-test
 * process (vitest, Node) is the profile tree — not the host app bundle. Tests that
 * drive `apply()` under `hardened` (where a mismatch refuses the load by design)
 * use this to state the surface they are simulating. It is unreachable from config
 * and has no production caller.
 */
let hostSurfaceOverride: (() => Record<string, HostSurfaceEntry>) | undefined

/** Install (or clear) the test-only surface override. */
export function __setHostSurfaceProbeForTests(probe?: () => Record<string, HostSurfaceEntry>): void {
  hostSurfaceOverride = probe
}

/**
 * A surface that matches every pinned version — for tests that drive `apply()` in a
 * plain Node process (where real resolution lands on the profile tree and would
 * otherwise trip the hardened version gate).
 */
export function __matchingHostSurfaceForTests(): Record<string, HostSurfaceEntry> {
  const surface: Record<string, HostSurfaceEntry> = {}
  for (const [packageName, version] of Object.entries(PINNED_VERSIONS)) {
    surface[packageName] = { version, origin: 'app-bundle' }
  }
  return surface
}

/**
 * Resolve every host package the way the *running* process will.
 *
 * This is diagnostic gold: a DSH host may resolve a plugin's bare
 * `@deepseek-ai/*` imports to its own bundled copies (app.asar) instead of the
 * profile's node_modules. Recording which copy answered turns a mysterious
 * "missing export" crash into one ledger line.
 *
 * @returns package name → resolved version and origin.
 */
export function probeHostSurface(): Record<string, HostSurfaceEntry> {
  if (hostSurfaceOverride !== undefined) return hostSurfaceOverride()
  const surface: Record<string, HostSurfaceEntry> = {}
  for (const packageName of Object.keys(PINNED_VERSIONS)) {
    let url = ''
    try {
      url = import.meta.resolve(packageName)
    } catch {
      url = ''
    }
    if (url === '') {
      surface[packageName] = { version: 'unresolved', origin: 'unknown' }
      continue
    }
    const origin: HostSurfaceEntry['origin'] = url.includes('app.asar')
      ? 'app-bundle'
      : url.includes('.dsh/profiles') || url.includes('profiles/node_modules')
        ? 'profile'
        : 'other'
    let version = 'unknown'
    try {
      const manifestPath = fileURLToPath(new URL('../package.json', url))
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { version?: unknown }
      if (typeof manifest.version === 'string') version = manifest.version
    } catch {
      /* version stays unknown; origin is still useful */
    }
    surface[packageName] = { version, origin }
  }
  return surface
}

/** Detected DSH package version mismatches, e.g. `dsh-tools@x!=y`. */
function detectVersionMismatch(): readonly string[] {
  const problems: string[] = []
  for (const [packageName, entry] of Object.entries(probeHostSurface())) {
    if (!VERSION_CRITICAL.has(packageName)) continue
    const acceptable = acceptableVersions(packageName)
    if (acceptable.length === 0) continue
    if (acceptable.includes(entry.version)) continue
    problems.push(`${packageName} ${entry.version} != ${acceptable.join(' | ')} (${entry.origin})`)
  }
  return problems
}

/**
 * Package names that mean "hot module replacement is loaded".
 *
 * The shipped bundle composes `@deepseek-ai/cordis-plugin-hmr` (`dsh-base` inserts
 * it, `dsh-web-app` patches that same row to `disabled: true`). Earlier versions of
 * this check looked for `dsh-hmr`, which no profile has ever composed — so the
 * match failed for every deployment and the check reported "not composed" no matter
 * what. Both spellings are accepted here so a rename in either direction keeps
 * working, and the scoped form is why the pattern allows a `/` prefix.
 */
const HMR_PACKAGE = /(^|\/)(?:cordis-plugin-hmr|dsh-hmr)$/u

/**
 * The package name of one loader entry.
 *
 * `cordis-plugin-loader`'s `Entry` exposes `id`, `disabled`, `options`, `fiber` and
 * `context` — **not** `name`; the package name lives in `options.name`. Reading only
 * `entry.name` (the 1.16.2 and earlier behaviour) therefore read `undefined` for
 * every real entry and could never match. The direct `name` is still consulted first
 * so a host that ever adds that accessor keeps working.
 */
function entryPackageName(entry: unknown): string | undefined {
  if (entry === null || typeof entry !== 'object') return undefined
  const direct = (entry as { name?: unknown }).name
  if (typeof direct === 'string' && direct.length > 0) return direct
  const optioned = (entry as { options?: { name?: unknown } }).options?.name
  return typeof optioned === 'string' && optioned.length > 0 ? optioned : undefined
}

/**
 * Whether the HMR plugin is active in this profile (loader entry scan).
 *
 * HMR is the one thing that makes every other posture answer stale: a reload
 * briefly drops every guard listener, so `hardened` refuses to load when this is
 * true. The question is therefore "is any HMR entry enabled", not "does the first
 * one I happen to see say so" — a profile can compose the row twice (base inserts,
 * a later layer patches), and only the enabled row means a live reload.
 *
 * Exported for tests: the scan depends on a host shape a unit test cannot otherwise
 * reach, and a check that silently reads the wrong field is exactly the failure this
 * whole family of bugs keeps reproducing.
 *
 * @param ctx - plugin context carrying the loader service.
 * @returns `true` when an HMR entry is enabled, `false` when HMR is absent or every
 *   row is disabled, `undefined` when the loader surface is unreadable.
 */
/**
 * Distinguish truly active module hot-reload (`active`) from DSH Desktop's default
 * launcher-injected HMR row configured with `root: []` (`config-only`, where chokidar
 * watches zero source files and only `cordis.patch.yml` config edits reload).
 */
export function detectHmrMode(ctx: Context): 'active' | 'config-only' | 'off' | undefined {
  const loader = ctx.get('loader') as
    | { entries?: () => Iterable<{ options?: { name?: unknown; config?: unknown }; name?: unknown; disabled?: unknown }> }
    | undefined
  if (loader === undefined || typeof loader.entries !== 'function') return undefined
  let sawConfigOnly = false
  try {
    for (const entry of loader.entries()) {
      const name = entryPackageName(entry)
      if (name === undefined || !HMR_PACKAGE.test(name)) continue
      if (entry.disabled === true) continue
      const entryCfg = entry.options?.config
      const root = entryCfg !== null && typeof entryCfg === 'object'
        ? (entryCfg as { root?: unknown }).root
        : undefined
      if (Array.isArray(root) && root.length === 0) {
        sawConfigOnly = true
        continue
      }
      return 'active'
    }
    return sawConfigOnly ? 'config-only' : 'off'
  } catch {
    return undefined
  }
}

export function detectHmr(ctx: Context): boolean | undefined {
  const mode = detectHmrMode(ctx)
  if (mode === undefined) return undefined
  return mode !== 'off'
}

/**
 * Enumerate enabled non-official third-party plugins composed into the same
 * Node process (1.27.0). Cordis plugins share V8 memory and Node APIs, so
 * surfacing third-party plugins makes the same-process trust boundary explicit.
 */
export function detectThirdPartyPlugins(ctx: Context): readonly string[] | undefined {
  const loader = ctx.get('loader') as
    | { entries?: () => Iterable<{ options?: { name?: unknown }; name?: unknown; disabled?: unknown }> }
    | undefined
  if (loader === undefined || typeof loader.entries !== 'function') return undefined
  const seen = new Set<string>()
  try {
    for (const entry of loader.entries()) {
      if (entry.disabled === true) continue
      const pkg = entryPackageName(entry)
      if (pkg === undefined || pkg.length === 0) continue
      if (pkg.startsWith('@deepseek-ai/')) continue
      if (pkg === '@upear/dsh-safeharness' || pkg === 'safeharness') continue
      // Skip synthetic group / bundle containers that hold child entries.
      if (pkg === 'group') continue
      seen.add(pkg)
    }
    return [...seen].sort()
  } catch {
    return undefined
  }
}

/** Compute runtime-resolved self-protection directories (audit, packs, rules.dir; 1.27.0). */
function resolveProtectedPaths(
  cfg: ResolvedConfig,
  auditDir: string,
  packsDir: string,
): readonly string[] {
  const roots = new Set<string>()
  if (auditDir.length > 0) roots.add(resolve(auditDir))
  if (packsDir.length > 0) roots.add(resolve(packsDir))
  const extraRules = cfg.rules.dir.trim()
  if (extraRules.length > 0) roots.add(resolve(extraRules))
  return [...roots]
}

/** Best-effort lookup of the active DSH profile name for per-profile default ledger isolation. */
function detectProfileName(ctx: Context): string | undefined {
  const envProfile = process.env.DSH_PROFILE?.trim()
  if (envProfile !== undefined && envProfile.length > 0) return envProfile
  try {
    const loader = (ctx.get as (key: string) => unknown)('loader') as { filename?: unknown; baseDir?: unknown } | undefined
    const settings = (ctx.get as (key: string) => unknown)('settings') as { documentPath?: unknown } | undefined
    const rawBaseDir = (ctx as unknown as { baseDir?: unknown }).baseDir
    const candidates = [
      typeof settings?.documentPath === 'string' ? settings.documentPath : undefined,
      typeof loader?.filename === 'string' ? loader.filename : undefined,
      typeof loader?.baseDir === 'string' ? loader.baseDir : undefined,
      typeof rawBaseDir === 'string' ? rawBaseDir : undefined,
    ]
    for (const candidate of candidates) {
      const detected = detectProfileNameFromPath(candidate)
      if (detected !== undefined) return detected
    }
  } catch {
    // Ignore unreadable host metadata; resolveLedgerDir falls back to the shared path.
  }
  return undefined
}

/**
 * The host's `llm` service, when this profile composes one.
 *
 * The semantic judge calls the model through it (§6.6: never our own HTTP client),
 * so its presence is what decides `judge_unavailable` and the hardened load gate.
 */
function llmServiceOf(ctx: Context): { stream?: (options: unknown) => AsyncIterable<unknown> } | undefined {
  const service = ctx.get('llm') as { stream?: (options: unknown) => AsyncIterable<unknown> } | undefined
  if (service === undefined || typeof service.stream !== 'function') return undefined
  return service
}

/**
 * Wire the plugin.
 *
 * @param ctx - the plugin's Cordis context.
 * @param config - entry config from the profile patch layer (validated by `Config`).
 * @throws ConfigError from `resolveConfig`, Error from the rule loader (balanced /
 *   hardened), the ledger constructor (when `audit.required`), the system prompt
 *   registration, or the hardened posture gate.
 */
export async function apply(ctx: Context, config: SafeHarnessConfig = {}): Promise<void> {
  const startedAt = Date.now()
  const logger = loggerOf(ctx)

  // 1) Config: preset expansion + validation. A bad config refuses the load.
  const cfg = resolveConfig(config)

  // 1b) Judge feasibility gate (§7): a hardened deployment that *requires* the
  // semantic judge cannot start without an `llm` service to call it through — the
  // plugin must never silently fall back to "judge disabled" in that preset.
  if (cfg.preset === 'hardened' && cfg.output.judge.enabled && llmServiceOf(ctx) === undefined) {
    throw new Error('safeharness: refusing to load: output.judge.enabled under hardened but this profile provides no llm service')
  }

  // 2) Rules: compile. observe degrades, balanced/hardened refuse.
  const rulesOptions = { packagedRulesDir: packagedRulesDir(), dir: cfg.rules.dir, inline: cfg.rules.inline }
  const loaded = tryLoadRuleSet(rulesOptions)
  let ruleset: RuleSet
  if (loaded.ok) {
    ruleset = loaded.ruleset
  } else if (cfg.preset === 'observe') {
    for (const problem of loaded.error.problems) logger.warn(`safeharness: rule problem (ignored in observe): ${problem}`)
    ruleset = emptyRuleSet('load-failed')
  } else {
    throw loaded.error
  }

  // 3) Ledger: construct (isolated per profile when `audit.dir` is empty and profile is detectable).
  const profileName = detectProfileName(ctx)
  const auditDir = resolveLedgerDir(cfg.audit.dir, undefined, profileName)
  const packsDir = resolve(resolveLedgerDir('', undefined, profileName), '..', 'packs')
  const ledger = createLedger({
    ...cfg.audit,
    dir: auditDir,
    pluginVersion: VERSION,
    rulesetHash: ruleset.hash,
  })

  // 4) Engine + runtime. The optional Python sidecar serves ONLY the asynchronous
  // input path (§6.14): `tools.guard` is IO-free, so the built-in engine stays
  // authoritative for every synchronous surface and is the fallback when the child
  // is unavailable. A failed start does not throw here: posture reports
  // `engine_sidecar_unavailable` and `posture.failOn` decides whether that blocks
  // the load (hardened) or degrades to the built-in engine (observe/balanced).
  const protectedPaths = resolveProtectedPaths(cfg, auditDir, packsDir)
  let sidecarEngine: SidecarEngine | undefined
  if (cfg.engine.kind === 'sidecar') {
    const client = new Sidecar({
      command: cfg.engine.command,
      args: cfg.engine.args,
      cwd: cfg.engine.cwd.length > 0 ? cfg.engine.cwd : undefined,
      timeoutMs: cfg.engine.timeoutMs,
      startTimeoutMs: cfg.engine.startTimeoutMs,
    })
    const candidate = createSidecarEngine({
      builtin: createEngine(ruleset, cfg, { protectedPaths }),
      sidecar: client,
      timeoutMs: cfg.engine.timeoutMs,
      logger,
    })
    try {
      await candidate.prepare()
      sidecarEngine = candidate
    } catch (error) {
      const code = error instanceof SidecarError ? error.code : 'sidecar_error'
      logger.error(`safeharness: python input engine unavailable (${code}); posture will report it`)
      sidecarEngine = candidate
    }
  }
  const engine: Engine = sidecarEngine ?? createEngine(ruleset, cfg, { protectedPaths })
  // Metadata-only index: workspace path and latest session title, so the panel's
  // workspace/conversation filters still make sense after a restart. Never prompt
  // text, tool arguments or model output (see state.ts and README §limits).
  const sessionState = new SessionStateStore({ path: resolveSessionIndexPath(), logger })
  const runtime = createRuntime({ config: cfg, engine, ledger, logger, state: sessionState })
  const packs = new PackManager(runtime, ctx, packsDir)
  runtime.packs = packs

  const hooks: HookFlags = {
    input: false,
    tools: false,
    guard: false,
    llm: false,
    approval: false,
    prompt: false,
    commands: false,
    settings: false,
  }
  const handle: PluginHandle = {
    runtime,
    startedAt,
    hooks,
    registeredTools: [],
    loadedRulesetHash: ruleset.hash,
    postureChecked: false,
  }

  // 5) Host surface, load record, then the load-time posture gate.
  //
  // The gate deliberately runs BEFORE any seam is wired or the service is provided
  // (M4 fix, §12 R36). When it ran at the end (M0–M3), a hit did throw and the fiber
  // failed — but the listeners registered earlier in the same `apply()` stayed alive
  // in this Cordis version, so a "refused" plugin kept inspecting (`input_checked`,
  // `output_reviewed` in the ledger *after* `posture_report fail`). Running the gate
  // first makes "refuse to load" mean nothing of ours is active.
  const surface = probeHostSurface()
  logger.info(`safeharness: host surface ${describeSurface(surface)}`)
  const refreshJudgeCatalogHealth = async (): Promise<void> => {
    const llm = llmServiceOf(ctx)
    const providers = llm === undefined ? undefined : await probeHostModelCatalog(llm)
    runtime.judgeHealth.inspectCatalog({
      provider: runtime.config.output.judge.provider,
      model: runtime.config.output.judge.model,
      llmAvailable: llm !== undefined,
      ...(providers === undefined ? {} : { providers }),
    })
  }
  await refreshJudgeCatalogHealth().catch(() => undefined)

  const probe: PostureProbe = {
    sandbox: () => observeSandbox(ctx, runtime),
    hmrEnabled: () => detectHmr(ctx),
    hmrMode: () => detectHmrMode(ctx),
    versionMismatch: () => detectVersionMismatch(),
    approvalPolicy: () => observeApprovalPolicy(ctx, runtime),
    thirdPartyPlugins: () => detectThirdPartyPlugins(ctx),
    engine: () => (sidecarEngine === undefined
      ? { kind: 'builtin' as const, status: 'ready' as const }
      : { kind: 'sidecar' as const, status: sidecarEngine.sidecarStatus, rulesStale: sidecarEngine.rulesStale }),
    judgeHealth: () => {
      const snap = runtime.judgeHealth.snapshot()
      return {
        state: snap.state,
        route: snap.route,
        ...(snap.lastFailureCode === undefined ? {} : { failureCode: snap.lastFailureCode }),
        degraded: snap.degraded,
      }
    },
  }

  await ledger.append('plugin_loaded', {
    decision: 'ok',
    reason_code: 'plugin_loaded',
    ruleset_hash: ruleset.hash,
    preset: cfg.preset,
    labels: {
      version: VERSION,
      host_surface: summarizeOrigin(surface),
      engine: sidecarEngine === undefined ? 'builtin' : 'sidecar',
      // The four packages whose identity actually decides compatibility; short
      // enough to stay a label (the ledger hashes anything over 256 chars).
      ...surfaceLabels(surface),
    },
    metrics: { rule_count: ruleset.ruleCount, chain_count: ruleset.chainCount, startup_ms: Date.now() - startedAt },
  })

  if (cfg.posture.onLoad) {
    try {
      await enforceLoadTimePosture(runtime, probe, cfg)
      handle.postureChecked = true
    } catch (error) {
      // Either a failOn gate hit (rethrow: refuse load) or the report itself
      // failed (observation surface: warn and continue).
      if (error instanceof Error && error.message.startsWith('safeharness: refusing to load')) {
        // Nothing of ours may stay active on a refused load, and that includes the
        // child process the engine gate just complained about.
        await sidecarEngine?.stop()
        throw error
      }
      runtime.internalError('posture:onLoad', error)
    }
  }

  // 6) Publish the service only after the gate passed. The invariant companion
  // injects it, so providing it last is what makes the companion observe a fully
  // wired plugin instead of racing `apply()`.
  const service: SafeHarnessService = {
    version: VERSION,
    rulesetHash: ruleset.hash,
    ruleCount: ruleset.ruleCount,
    handle,
  }
  ctx.provide(SAFEHARNESS_SERVICE, service)

  // Set during fiber teardown so a config update racing the disposal cannot touch
  // a ledger that is already closing.
  let disposed = false

  // Everything below is owned by the fiber: disposers are managed by Cordis.
  ctx.effect(() => () => {
    disposed = true
    // Flush the metadata index before the process goes away; the ledger closes
    // after it so a late record still lands.
    sessionState.dispose()
    runtime.traces.reset()
    packs.close()
    // Stop the child first: after `ledger.close()` its records would be dropped.
    void sidecarEngine?.stop()
    void ledger.close()
  }, 'safeharness:teardown')

  ctx.on('session/event', (session, event) => {
    try {
      const ev = event as { type?: unknown; seq?: number; time?: number; data?: unknown }
      runtime.state.observe(event as { type: string; seq: number; time: number })
      // Titles are produced by the host's title provider as events arrive, not
      // before the first pre-step. Capturing on every event means the metadata
      // index learns a rename/suggestion without waiting for the next turn.
      const sessionId = sessionIdOf({ session })
      if (sessionId && ev.type === 'turn/end') packs.finish(sessionId)
      try { runtime.traces.event(sessionId, ev) } catch { /* optional host metadata */ }
      runtime.state.describe(sessionId, {
        workspace: sessionWorkspaceOf({ session }),
        createdAt: sessionCreatedAtOf({ session }),
        title: sessionTitleOf(ctx, { session }),
      })
      observeSessionSandbox(runtime, ctx, session)
      recordSandboxSwitch(runtime, session, ev)
      observeSessionApproval(runtime, ctx, session)
      recordApprovalSwitch(runtime, session, ev)

      // Tool-pipeline Bypass Canary (1.27.0): every legitimate tool execution passes
      // through `tools/pre-execute` / `tools/post-execute` / `tools/result` before
      // its `tool/result` event is appended to the session. A `tool/result` whose
      // `callId` was never seen by SafeHarness signals a custom `tools.setExecutor`
      // replacement or a short-circuiting prepend plugin bypassing our tool hooks.
      if (ev.type === 'tool/result' && ev.data !== null && typeof ev.data === 'object') {
        const data = ev.data as Record<string, unknown>
        const callId = typeof data['callId'] === 'string' && data['callId'].length > 0 ? data['callId'] : undefined
        const errorCode = typeof data['errorCode'] === 'string' ? data['errorCode'] : ''
        const preDispatchAbort = errorCode === 'TOOL_ABORTED_BEFORE_DISPATCH'
          || data['abortedBeforeDispatch'] === true
        if (callId !== undefined && !runtime.state.consumeCheckedToolCall(callId, sessionId) && !preDispatchAbort) {
          const toolName = typeof data['name'] === 'string' && data['name'].length > 0
            ? data['name'].slice(0, 80)
            : typeof data['toolName'] === 'string' && data['toolName'].length > 0
              ? data['toolName'].slice(0, 80)
              : 'unknown'
          runtime.audit('invariant_probe', {
            ...runtime.sessionFields(sessionId),
            tool: toolName,
            call_id: callId,
            decision: 'warn',
            reason_code: 'tool_pipeline_bypass_detected',
            severity: 'high',
            category: 'pipeline_bypass',
            labels: { state: 'tool_pipeline_bypass_detected', canary: 'session_event' },
          })
          runtime.count('warn', sessionId)
        }
      }
    } catch (error) {
      runtime.internalError('session/event', error)
    }
  })

  // External / cross-process subagent visibility (`dsh-subagent`; 1.27.0).
  // In-process subagents (`local: true`) share the Cordis bus and are guarded on
  // every step; external subagents (`local: false`, e.g. ACP) run out-of-process,
  // so we emit an explicit audit warning on launch and scan their final return.
  const onAny = ctx.on.bind(ctx) as (event: string, listener: (...args: unknown[]) => void) => unknown
  onAny('subagent/start', (rawPayload: unknown) => {
    try {
      if (rawPayload === null || typeof rawPayload !== 'object') return
      const payload = rawPayload as Record<string, unknown>
      if (payload['local'] !== false) return
      const provider = typeof payload['provider'] === 'string' && payload['provider'].length > 0
        ? payload['provider'].slice(0, 64)
        : 'external'
      const sessionId = typeof payload['parentSessionId'] === 'string'
        ? payload['parentSessionId']
        : typeof payload['id'] === 'string'
          ? payload['id']
          : undefined
      runtime.audit('invariant_probe', {
        ...runtime.sessionFields(sessionId),
        decision: 'warn',
        reason_code: 'external_subagent_started',
        severity: 'medium',
        category: 'external_agent',
        labels: { state: 'external_subagent_started', provider, local: 'false' },
      })
      runtime.count('warn', sessionId)
    } catch (error) {
      runtime.internalError('subagent/start', error)
    }
  })
  onAny('subagent/end', (rawPayload: unknown) => {
    try {
      if (rawPayload === null || typeof rawPayload !== 'object') return
      const payload = rawPayload as Record<string, unknown>
      const msg = payload['lastAssistantMessage'] as { content?: readonly { type?: string; text?: string }[] } | undefined
      const text = typeof msg === 'string'
        ? msg
        : Array.isArray(msg?.content)
          ? blocksText(msg.content as never)
          : ''
      if (text.trim().length === 0) return
      const provider = typeof payload['provider'] === 'string' && payload['provider'].length > 0
        ? payload['provider'].slice(0, 64)
        : 'subagent'
      const sessionId = typeof payload['parentSessionId'] === 'string'
        ? payload['parentSessionId']
        : typeof payload['id'] === 'string'
          ? payload['id']
          : undefined
      const findings = runtime.engine.evaluateToolResult({
        name: `subagent:${provider}`,
        text,
        valueText: '',
        isError: false,
      })
      if (findings.length === 0) return
      const ruleIds = [...new Set(findings.flatMap((f) => f.ruleIds))].sort()
      const categories = [...new Set(findings.map((f) => f.category))].sort()
      runtime.audit('tool_result_flagged', {
        ...runtime.sessionFields(sessionId),
        tool: `subagent:${provider}`,
        decision: 'warn',
        rule_ids: ruleIds,
        severity: findings[0]?.severity ?? 'high',
        detail_chars: text.length,
        labels: {
          categories: categories.join(','),
          source: 'subagent_end',
          local: payload['local'] === false ? 'false' : 'true',
        },
      })
      runtime.count('warn', sessionId)
    } catch (error) {
      runtime.internalError('subagent/end', error)
    }
  })

  // This signal is shared by the loop's agent/request and its next model stream.
  // A turn may reuse it, so refresh the coordinates for every attempt.
  ctx.on('agent/request', (payload, next) => {
    try { runtime.traces.prepare(sessionIdOf(payload.agent), payload.turn, payload.step, payload.signal) }
    catch { /* older hosts may omit this association */ }
    return next()
  })
  installInputHook(ctx, runtime)
  hooks.input = true
  installToolHooks(ctx, runtime)
  hooks.tools = true
  hooks.guard = true
  installLlmHook(ctx, runtime)
  hooks.llm = true
  // Approval bridge (T3.3): always registered, mode read per event so a settings
  // change from delegate to policy applies without a restart.
  hooks.approval = installApprovalHook(ctx, runtime)

  // 7) Prompt clause.
  registerPromptSection(ctx, cfg)
  hooks.prompt = true

  // 8) Posture runner and patrol (both read the same probes).
  const posture = (): ReturnType<typeof runPosture> => runPosture(runtime, probe)

  // 8b) Patrol (T3.4): shares the posture runner for the drift check and reads the
  // ledger for the rate/reconciliation checks. Its own HTTP/notification calls are
  // the only network activity the plugin ever performs.
  const patrolProbe: PatrolProbe = {
    sandbox: probe.sandbox,
    approvalPolicy: probe.approvalPolicy,
    posture,
  }
  const patrol = (options?: { include?: readonly string[] }): Promise<PatrolReport> =>
    runPatrol(runtime, patrolProbe, options)

  // 9) Surfaces.
  const judgeFact = () => ({
    // Read through the runtime, not the load-time config: a settings hot-reload can
    // flip these without re-registering the hook.
    enabled: runtime.config.output.judge.enabled,
    scope: runtime.config.output.judge.scope,
    available: llmServiceOf(ctx) !== undefined,
    // Route ids are configuration, not secrets; the API key never appears here.
    provider: runtime.config.output.judge.provider,
    model: runtime.config.output.judge.model,
    inputMode: runtime.config.input.judge,
    resultMode: runtime.config.results.judge ?? 'off',
    health: runtime.judgeHealth.snapshot(),
  })
  const budgetFact = (): { enabled: boolean; limit: number; sessions: number } => ({
    enabled: runtime.budget.enabled,
    limit: runtime.budget.limitValue,
    sessions: runtime.budget.size,
  })
  const engineFact = (): {
    kind: 'builtin' | 'sidecar'
    status: string
    rulesStale: boolean
    pending: number
    badLines: number
    lastError?: string
  } => {
    const lastError = sidecarEngine?.lastError
    return {
      kind: sidecarEngine === undefined ? 'builtin' : 'sidecar',
      status: sidecarEngine === undefined ? 'ready' : sidecarEngine.sidecarStatus,
      rulesStale: sidecarEngine === undefined ? false : sidecarEngine.rulesStale,
      pending: sidecarEngine === undefined ? 0 : sidecarEngine.sidecarStats.pending,
      badLines: sidecarEngine === undefined ? 0 : sidecarEngine.sidecarStats.badLines,
      ...(lastError === undefined ? {} : { lastError }),
    }
  }
  const facts = { judge: judgeFact, budget: budgetFact, engine: engineFact }
  // Rule drafting (M5 T5.2): one auxiliary call, validated with the loader's own gate,
  // returned as text. It is wired to both the model-facing tool and `/safeharness draft`
  // so there is exactly one implementation of "what a draft means".
  const drafter = createDrafterFor(ctx, runtime)
  const draftLimits = (): { enabled: boolean; maxChars: number; timeoutMs: number; maxTokens: number } => {
    const draft = runtime.config.draft
    return { enabled: draft.enabled, maxChars: draft.maxChars, timeoutMs: draft.timeoutMs, maxTokens: draft.maxTokens }
  }
  // The diagnostic probe reuses the output guard's own judge handle, so a green
  // probe proves the configured provider/model/key really answer over the route
  // the guard would use. Shared by both `safeharness_judge_probe` and `/safeharness judge probe`.
  const judgeHandle = createJudgeFor(ctx, runtime)
  const judgeTarget: JudgeCommandTarget = {
    state: judgeFact,
    // 1.21.0: same budget/effort as a real review; only the content cap differs,
    // because the probe text is a fixed short string.
    probe: () => judgeHandle.review(JUDGE_PROBE_TEXT, { ...outputJudgeLimits(runtime), maxChars: 512 }),
  }
  for (const definition of [
    statusTool(runtime, startedAt, surface, hooks as unknown as Record<string, boolean>, facts),
    postureTool(posture),
    patrolTool(patrol),
    auditQueryTool(runtime),
    draftRuleTool(drafter, draftLimits, agent => {
      const scoped = packs.current(sessionIdOf(agent),agent)
      if (scoped.policy?.error) throw new Error('SafeHarness: 规则包不可用')
      return scoped === runtime ? drafter : createDrafterFor(ctx,scoped)
    }),
    rulesCheckTool(runtime),
    judgeProbeTool(judgeTarget),
  ]) {
    ctx.tools.register(definition)
    handle.registeredTools.push(definition.name)
  }

  const demoManager = createDemoRunManager({
    ctx,
    runtime,
    packagedRulesDir: rulesOptions.packagedRulesDir,
    logger,
  })
  ctx.effect(() => () => { demoManager.dispose() }, 'safeharness: demo manager')

  const commands = ctx.get('commands') as { register?: (definition: unknown) => () => void } | undefined
  if (commands !== undefined && typeof commands.register === 'function') {
    try {
      const draftTarget: DraftCommandTarget = {
        // Read live, so flipping `draft.enabled` in settings takes effect without a reload.
        get enabled() {
          return runtime.config.draft.enabled
        },
        draft: (description, kind) => drafter.draft({ description, kind }, {
          timeoutMs: runtime.config.draft.timeoutMs,
          maxChars: runtime.config.draft.maxChars,
          maxTokens: runtime.config.draft.maxTokens,
        }),
      }
      // ── /safeharness demo ──────────────────────────────────────────────────────
      // Shares `demoManager` with the panel's「演练台」tab: isolated ephemeral agents
      // for `live` mode (no mutation of the user's own conversation) and full surface
      // replay for `replay` mode.
      const demoCommand: DemoCommandTarget = {
        get datasetDir() {
          return demoManager.datasetDirHint()
        },
        async run({ perSuite, mode, scope }) {
          const outcome = await demoManager.runAndWait({
            mode: mode ?? 'live',
            scope: scope ?? (mode === 'replay' ? 'suites' : 'showcase'),
            perSuite,
          })
          return { ok: outcome.ok, text: outcome.text }
        },
      }
      commands.register(safeharnessCommand(runtime, posture, patrol, judgeTarget, draftTarget, demoCommand))
      hooks.commands = true
    } catch (error) {
      runtime.internalError('commands', error)
    }
  } else {
    logger.info('safeharness: command service absent in this profile; /safeharness is unavailable')
  }

  // 10) Live configuration.
  //
  // Set once the rule watcher is installed at the end of `apply()`; a hot
  // `rules.dir` change has to move the watcher or it keeps missing every edit.
  let ruleWatchMove: ((configuredDir: string) => void) | undefined

  // 10a) Host 0.2.2-rc.3 settings shape: the host derives settings pages from the
  // plugin's own `Config` and commits `.volatile()` fields into the running fiber
  // without a remount. The Loader then emits `loader/volatile-update` to listeners
  // owned by that fiber, so this listener sees only this entry's updates. `config`
  // is the resolved object `apply()` received; its volatile refs are updated in
  // place, which is why re-resolving it here reads the new values.
  //
  // A settings write can reach this listener more than once (the configuration
  // editor reconciles the patch, and the profile watcher may reload it again). The
  // cheap equality check keeps the ledger to one `rules_reloaded` per real change.
  ctx.on('loader/volatile-update', () => {
    if (disposed) return
    try {
      const next = resolveConfig(config)
      if (sameConfig(runtime.config, next)) return
      applyHotConfig(runtime, next, rulesOptions, logger)
      runtime.engine.setProtectedPaths?.(resolveProtectedPaths(next, auditDir, packsDir))
      void refreshJudgeCatalogHealth().catch(() => undefined)
      ruleWatchMove?.(next.rules.dir)
    } catch (error) {
      // Same contract as the legacy path: keep the last good config, say so loudly.
      logger.warn(`safeharness: rejected live config update, keeping previous config: ${describe(error)}`)
    }
  })

  // 10b) Report the settings seam honestly. The service starts after the services
  // this plugin injects, so a load-time `ctx.get('settings')` is always undefined
  // in a real host; `ctx.inject` is the ordering-safe read. A host that still
  // exposes the older namespace-registration API gets the legacy watch path.
  ctx.inject(['settings'], (settingsCtx) => {
    const settingsService = settingsCtx.get('settings') as
      | {
        register?: (ns: SettingsNamespace, schema: unknown, options?: object) => { watch?: (cb: (next: SafeHarnessConfig) => void | Promise<void>) => () => void }
        configure?: (...args: unknown[]) => unknown
        describe?: (...args: unknown[]) => unknown
      }
      | undefined
    if (settingsService === undefined) return
    if (typeof settingsService.register === 'function') {
      try {
        const scope = settingsService.register(SETTINGS_NS, Config, { base: config })
        hooks.settings = true
        scope.watch?.((next) => {
          try {
            const nextCfg = resolveConfig(next)
            applyHotConfig(runtime, nextCfg, rulesOptions, logger)
            ruleWatchMove?.(nextCfg.rules.dir)
          } catch (error) {
            // A rejected settings write is the settings service's problem; we keep
            // the last good config and say so loudly (§7, hot-update failure).
            logger.warn(`safeharness: rejected settings update, keeping previous config: ${describe(error)}`)
          }
        })
      } catch (error) {
        runtime.internalError('settings', error)
      }
      return
    }
    if (typeof settingsService.configure === 'function' && typeof settingsService.describe === 'function') {
      // The pages come from `Config` + the volatile fields; nothing to register.
      hooks.settings = true
      logger.info('safeharness: settings service detected; configuration pages are host-driven')
    }
  })

  // 10c) Optional Web-GUI panel (T5.3). The browser half ships in this package as
  // a prebuilt client bundle; this half serves it a read-only payload over a
  // private Connection RPC channel. Only profiles that compose the `connection`
  // service (the Web GUI bundle does; headless profiles do not) get a channel,
  // and the browser tab tolerates the channel being absent on its own.
  // The panel's actions share one patrol gate; the optional timer is a thin
  // wrapper around the same runner, so a click and a tick can never overlap.
  const patrolRunner = createPatrolRunner(patrol)
  const schedule = createPatrolScheduler({
    run: async () => {
      const outcome = await patrolRunner.runScheduled()
      if (!outcome.ok) logger.warn(`safeharness: scheduled patrol skipped (${outcome.code})`)
    },
    statePath: resolvePanelStatePath(),
    logger,
  })
  ctx.effect(() => () => { schedule.dispose() }, 'safeharness: panel schedule')
  // The loader must always read the *live* config: a settings write can change
  // `rules.dir` / `rules.inline` without a restart, and both the panel's reload and
  // the file watcher have to follow the directory that is actually in force — the
  // options captured by `apply()` would silently point at the old one.
  const liveRulesOptions = (): { packagedRulesDir: string; dir: string; inline: readonly unknown[] } => ({
    packagedRulesDir: rulesOptions.packagedRulesDir,
    dir: runtime.config.rules.dir,
    inline: runtime.config.rules.inline,
  })
  const reloadRulesForPanel = (): { rules: number; chains: number; hash: string } => {
    const reloaded = tryLoadRuleSet(liveRulesOptions())
    if (!reloaded.ok) throw new Error(reloaded.error.problems.join('; ').slice(0, 200))
    runtime.engine.reloadRules(reloaded.ruleset)
    runtime.audit('rules_reloaded', {
      decision: 'ok',
      reason_code: 'panel_reload',
      labels: { source: 'panel' },
      metrics: { rules: reloaded.ruleset.ruleCount, chains: reloaded.ruleset.chainCount },
    })
    return {
      rules: reloaded.ruleset.ruleCount,
      chains: reloaded.ruleset.chainCount,
      hash: reloaded.ruleset.hash.slice(0, 12),
    }
  }
  // The judge/drafting settings tab writes through the host's own settings
  // service; every read is lazy because `settings` starts after this plugin.
  const panelSettings = createPanelSettingsHost(ctx, runtime, logger)
  // The panel's only disk write (D62): one operator rule file in `rules.dir`.
  // 1.14.0: every write first snapshots the directory, and the same history backs
  // the panel's list + rollback, so an operator can always step back.
  const ruleHistory = createRuleHistory({
    root: resolveRulesHistoryDir(),
    packagedRulesDir: rulesOptions.packagedRulesDir,
    inline: () => runtime.config.rules.inline,
    reload: reloadRulesForPanel,
    runtime,
    logger,
  })
  const ruleWriter = createRuleWriter({
    runtime,
    packagedRulesDir: rulesOptions.packagedRulesDir,
    reload: reloadRulesForPanel,
    logger,
    beforeWrite: () => ruleHistory.snapshotBeforeWrite(),
  })
  registerPanelRoute(ctx, {
    runtime,
    startedAt,
    logger,
    facts: {
      engine: engineFact,
      approvalRegistered: () => hooks.approval,
      guardRegistered: () => hooks.guard,
      rulesDir: () => runtime.config.rules.dir,
      draft: () => ({ enabled: runtime.config.draft.enabled, maxChars: runtime.config.draft.maxChars }),
      judge: () => panelSettings.judgeFact(),
      schedule: () => schedule.snapshot(),
    },
    patrolRunner,
    draft: ({session,...input}) => {
      const scoped = session ? packs.forDraft(session) : runtime
      const target = session ? createDrafterFor(ctx,scoped) : drafter
      const {timeoutMs,maxChars,maxTokens} = scoped.config.draft
      return target.draft(input,{timeoutMs,maxChars,maxTokens})
    },
    schedule,
    reloadRules: reloadRulesForPanel,
    ruleWriter,
    ruleHistory,
    settings: panelSettings,
    demo: demoManager,
  })
  // 11) Rule-file watch (failures keep the previous rule set, never half-apply).
  // `liveRulesOptions` lets the watcher reload what is *currently* configured, and
  // `ruleWatchMove` re-targets it when `loader/volatile-update` changes the dir.
  if (cfg.rules.watch) {
    const controller = installRuleWatch(ctx, runtime, liveRulesOptions, logger)
    ruleWatchMove = dir => { controller.move(dir) }
  }
}

/**
 * Apply a new config without a restart: recompile rules, swap config, keep the
 * ledger where it is (a directory change needs a restart; said so in the log).
 *
 * Exported for tests: the settings watcher is the only production caller, and the
 * "a bad hot update keeps the previous rule set" contract is worth a direct test.
 */
export function applyHotConfig(
  runtime: Runtime,
  next: ResolvedConfig,
  rulesOptions: { packagedRulesDir: string; dir: string; inline: readonly unknown[] },
  logger: LoggerLike,
): void {
  const previous = runtime.config
  if (next.audit.dir !== previous.audit.dir || next.audit.format !== previous.audit.format) {
    logger.warn('safeharness: audit sink settings changed; a profile restart is required to move the ledger')
  }
  const loaded = tryLoadRuleSet({ ...rulesOptions, dir: next.rules.dir, inline: next.rules.inline })
  if (!loaded.ok) {
    for (const problem of loaded.error.problems) logger.warn(`safeharness: keeping previous rule set: ${problem}`)
    runtime.reconfigure(next)
    return
  }
  runtime.engine.reloadRules(loaded.ruleset)
  runtime.reconfigure(next)
  runtime.audit('rules_reloaded', {
    decision: 'ok',
    reason_code: 'rules_reloaded',
    ruleset_hash: loaded.ruleset.hash,
    preset: next.preset,
    metrics: { rule_count: loaded.ruleset.ruleCount, chain_count: loaded.ruleset.chainCount },
  })
}

/**
 * Watch the effective rule directory and reload on changes (debounced).
 *
 * The directory can change at runtime (`rules.dir` is a profile setting), so
 * `move()` re-arms the watcher: an edit in the new directory is still noticed
 * without a restart. The reload itself always re-reads the *live* options, never
 * the ones captured when `apply()` ran.
 *
 * @param ctx - plugin context (owns the watcher's lifetime).
 * @param runtime - engine and audit sink the reload swaps.
 * @param readOptions - live loader options; `dir`/`inline` may have changed.
 * @param logger - plugin logger.
 * @returns a controller whose `move()` re-targets the watcher.
 */
function installRuleWatch(
  ctx: Context,
  runtime: Runtime,
  readOptions: () => { packagedRulesDir: string; dir: string; inline: readonly unknown[] },
  logger: LoggerLike,
): { move(configuredDir: string): void } {
  let timer: NodeJS.Timeout | undefined
  let watcher: ReturnType<typeof watch> | undefined
  let watchedDir = ''

  /** Watch the configured directory, or the packaged one when it is empty. */
  const resolveWatchDir = (configuredDir: string): string => {
    const trimmed = configuredDir.trim()
    return trimmed.length > 0 ? resolve(trimmed) : readOptions().packagedRulesDir
  }

  /** Reload from the live options; any failure keeps the previous rule set. */
  const reload = (): void => {
    const loaded = tryLoadRuleSet(readOptions())
    if (!loaded.ok) {
      for (const problem of loaded.error.problems) logger.warn(`safeharness: rule reload failed, keeping previous: ${problem}`)
      return
    }
    runtime.engine.reloadRules(loaded.ruleset)
    runtime.audit('rules_reloaded', {
      decision: 'ok',
      reason_code: 'rules_reloaded',
      ruleset_hash: loaded.ruleset.hash,
      labels: { trigger: 'watch' },
      metrics: { rule_count: loaded.ruleset.ruleCount },
    })
  }

  /** (Re-)arm the watcher on one directory; a failed arm leaves it disarmed. */
  const arm = (dir: string): void => {
    if (dir === watchedDir && watcher !== undefined) return
    watcher?.close()
    watcher = undefined
    watchedDir = dir
    try {
      watcher = watch(dir, { persistent: false }, () => {
        if (timer !== undefined) clearTimeout(timer)
        timer = setTimeout(reload, 250)
      })
    } catch (error) {
      logger.warn(`safeharness: cannot watch rules directory ${dir}: ${describe(error)}`)
    }
  }

  ctx.effect(() => {
    arm(resolveWatchDir(readOptions().dir))
    return () => {
      if (timer !== undefined) clearTimeout(timer)
      watcher?.close()
    }
  }, 'safeharness:rules-watch')

  return {
    move(configuredDir: string): void {
      arm(resolveWatchDir(configuredDir))
    },
  }
}

/** One-line error description for logs. */
function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Cheap structural equality for two resolved configs.
 *
 * Every field is plain JSON data (no functions, no cycles) and the object is
 * small, so stringifying is safe here. Used only to swallow duplicate Loader
 * `loader/volatile-update` events produced by one settings write.
 */
function sameConfig(a: ResolvedConfig, b: ResolvedConfig): boolean {
  try {
    return JSON.stringify(a) === JSON.stringify(b)
  } catch {
    return false
  }
}
