/**
 * Configuration surface of `@upear/dsh-safeharness`.
 *
 * Two-layer design:
 *
 *  1. `Config` — the schemastery schema DSH validates a profile's entry config
 *     with, and the schema a deployed settings namespace resolves through. Every
 *     field is OPTIONAL here: a preset must be able to supply the value, so the
 *     schema must not silently inject a `balanced` default before `preset` has been
 *     read. Validating "present at all" is `resolveConfig`'s job, not schemastery's.
 *  2. `resolveConfig(raw)` — pure, total, fail-loud: base defaults, then the
 *     selected preset's override table, then the operator's own fields, then
 *     validation. The result is a fully-populated, deep-frozen `ResolvedConfig`.
 *
 * Precedence is therefore: explicit operator field > preset table > base default.
 * `apply()` calls {@link resolveConfig} exactly once; nothing re-reads the preset
 * tables at runtime.
 * @module
 */
import z from '@deepseek-ai/schemastery'
import type { NotifyChannel, NotifyChannelType } from './notify/channels.js'
import { POSTURE_CODES } from './posture/checks.js'
import { PII_CLASS_NAMES } from './engine/pii.js'
import { DEFAULT_INPUT_MAX_CHARS } from './engine/input.js'
import { compileArgSchemas, type ArgSchemaDeclaration } from './engine/argschema.js'
import type { CompiledArgSchema } from './engine/argschema.js'
import {
  DEFAULT_SENSITIVE_PATH_CLASSES,
  resolveSensitivePathClasses,
  type SensitivePathClass,
} from './engine/sensitive-path.js'

/** Deployment posture preset. */
export type PresetId = 'observe' | 'balanced' | 'hardened'

/**
 * Which implementation judges the input surface.
 *
 * `builtin` (the default) is the pure TypeScript engine. `sidecar` adds an
 * asynchronous decision path served by a Python child process; it never changes
 * the synchronous surfaces (`tools.guard` stays IO-free).
 */
export type EngineKind = 'builtin' | 'sidecar'
/** Enforcement mode for one detection surface. */
export type EnforcementMode = 'off' | 'warn' | 'enforce'
/** Output surface mode; `enforce-buffer` trades streaming for a veto window. */
export type OutputMode = 'off' | 'warn' | 'enforce-buffer'

/**
 * Hard ceiling on buffered output characters (and therefore on the text one
 * answer review can scan). Buffering more than the review sees would let the
 * unscanned tail through under `enforce-buffer`, so both limits share this value.
 */
export const MAX_BUFFERED_OUTPUT_CHARS = 512 * 1024

/** Categories `results.blockOn` may name (mirrors `ResultFinding['category']`). */
const RESULT_CATEGORIES = ['credential_leak', 'injection_marker', 'pii', 'network_detail'] as const
/** Approval bridge mode: delegate everything, or apply our coarse policy. */
export type ApprovalMode = 'delegate' | 'policy'
/** When the semantic judge runs: only on structurally flagged output, or always. */
export type JudgeScope = 'flagged' | 'always'
/**
 * When the input semantic judge runs.
 *
 * `off` never calls it; `flagged` (default) only when the structural rules already
 * hit — a precision check that adds one call per suspicious turn; `always` judges
 * every user turn.
 */
export type InputJudgeScope = 'off' | 'flagged' | 'always'
/**
 * Which tool arguments are inspected for dangerous SQL (R42).
 *
 * `execution` (default since 1.2.2) scans only tools that can execute what they
 * receive, plus tools this plugin cannot positively classify; `all` restores the
 * pre-1.2.2 "every string argument of every tool" behaviour.
 */
export type SqlScanScope = 'execution' | 'all'
/**
 * What to do when a tool's own description (or name) matches an injection rule
 * (kernel `mcp_guard` descriptor scan).
 *
 * `off` skips the scan; `warn` (default) records the hit and runs the call;
 * `enforce` denies the call. The DSH tool registry has no seam to drop a tool from
 * the model's list, so enforcement is per call rather than per surface.
 */
export type DescriptorScanScope = 'off' | 'warn' | 'enforce'

/**
 * Sensitive-path argument scan scope (1.18.0).
 *
 * `warn` records the finding and lets the call proceed; `enforce` denies it. It is a
 * separate switch from `tools.mode` because the two answer different questions: the
 * mode says whether findings are enforced at all, this says whether path intent
 * participates. Keeping them separate lets a deployment enforce argument shapes and
 * sensitive paths while leaving, say, entropy alone.
 */
export type SensitivePathScanScope = 'off' | 'warn' | 'enforce'
/** Policy for uninspected multimodal (image/file) input attachments (1.27.0). */
export type MultimodalPolicy = 'observe' | 'warn' | 'deny-uninspected'
/** High-risk shell command scan scope (1.27.0). */
export type ShellScanScope = 'off' | 'warn' | 'enforce'
/** Static precheck scope for workspace-local scripts invoked via shell (1.27.0). */
export type ScriptPrecheckScope = 'off' | 'warn' | 'enforce'

/**
 * Reasoning-text handling (1.18.0).
 *
 * `off` restores the pre-1.18 behaviour (reasoning passes through untouched and
 * unrecorded). `observe` records its length and hash in the ledger — evidence that a
 * model reasoned, without storing what it reasoned about. `judge` additionally sends
 * it to the semantic judge, which is an external model call: an operator has to choose
 * that deliberately, so it is not the default.
 */
export type ReasoningHandling = 'off' | 'observe' | 'judge'

/**
 * One operator-written notification destination.
 *
 * Every field is optional at the schema layer so `resolveConfig` can report every
 * problem at once; the resolved form (`NotifyChannel`) always has a type and a
 * non-empty webhook.
 */
export interface NotifyChannelConfig {
  type?: NotifyChannelType
  webhook?: string
  /** DingTalk signing secret; never logged. */
  secret?: string
  /** Extra request headers (a value here is treated as a credential). */
  headers?: Record<string, string>
  /** `generic` body template; `{{text}}` is replaced by the JSON-escaped sentence. */
  body?: string
  /** `onebot` group id. */
  groupId?: string
  /** `onebot` bearer token, when the bridge requires one. */
  accessToken?: string
}

/** Raw (operator-supplied) config: every field optional, presets fill the rest. */
export interface SafeHarnessConfig {
  preset?: PresetId
  /** Startup policy for the local HTTP panel. It cannot grant itself more access. */
  panelAccess?: 'local' | 'summary' | 'off'
  /**
   * Optional Python input engine. Absent means `builtin`, i.e. the behaviour of
   * every release before 1.2.0 is unchanged.
   */
  engine?: {
    kind?: EngineKind
    /** Executable to spawn (required for `sidecar`, e.g. `C:/Python314/python.exe`). */
    command?: string
    /** Arguments (e.g. `['-u','scripts/safeharness_sidecar.py']`). */
    args?: string[]
    /** Working directory of the child. */
    cwd?: string
    /** Per-input deadline in milliseconds. */
    timeoutMs?: number
    /** Handshake deadline in milliseconds. */
    startTimeoutMs?: number
  }
  rules?: {
    /** Extra rule directory. Empty means "the rules shipped inside the package". */
    dir?: string
    /** Recompile on rule-file mtime change. */
    watch?: boolean
    /** Inline rule objects; highest precedence, override files of the same name. */
    inline?: unknown[]
  }
  input?: {
    mode?: EnforcementMode
    /** User text longer than this is truncated before matching (and reported). */
    maxChars?: number
    /**
     * Normalize before matching: NFKC, zero-width removal, HTML-comment removal.
     * Clean formatting can be preserved after both forms pass the built-in rules.
     */
    normalize?: boolean
    /**
     * Input semantic judge: `off`, `flagged` (only when a structural rule already
     * hit, a precision control) or `always` (every user turn).
     */
    judge?: InputJudgeScope
    /** Treat "no usable verdict" as a denial instead of keeping the structural decision. */
    judgeFailClosed?: boolean
      /**
       * Wall-clock budget for ONE input-judge call, in milliseconds; `0` (the default)
       * reuses `output.judge.timeoutMs`.
       *
       * Separate from the output budget because the two surfaces fail in opposite
       * directions: a slow output judge only records a warning, while a slow input judge
       * under `judgeFailClosed` rejects the whole turn. Measured 2026-11-25: one
       * 102-character user message spent the shared 6000 ms and the turn was denied.
       */
      judgeTimeoutMs?: number
      /**
       * Completion budget for ONE input-judge attempt; `0` (default) reuses
       * `output.judge.maxTokens` (1.21.0). Same split rationale as the deadline: a
       * truncating budget costs the output surface a warning and the input surface a
       * whole turn.
       */
      judgeMaxTokens?: number
      /** How to handle non-text (image/file) input attachments (1.27.0). */
      multimodalPolicy?: MultimodalPolicy
    }
  tools?: {
    mode?: EnforcementMode
    denyTools?: string[]
    askTools?: string[]
    denyTags?: string[]
    maxArgsBytes?: number
    /**
     * Which tool arguments get the dangerous-SQL scan (R42). Absent means
     * `execution`; `all` restores the pre-1.2.2 behaviour.
     */
    sqlScan?: SqlScanScope
    /**
     * SQL table policy for scanned arguments. `allowedTables` (empty = unrestricted)
     * mirrors kernel `SqlGuardPolicy`; `deniedTables` (1.22.0) blocks well-known
     * database credential catalogs even when no allowlist is configured.
     */
    sql?: { allowedTables?: string[]; deniedTables?: string[] }
    /**
     * Tool-descriptor injection scan (kernel `mcp_guard`): `off`, `warn` (record
     * the hit and run the call) or `enforce` (deny the call).
     */
    descriptorScan?: DescriptorScanScope
    /** Deny a tool that already failed this many times in the session (0 = off). */
    repeatedAttemptThreshold?: number
    /** Deny a string argument whose Shannon entropy (bits/char) reaches this (0 = off). */
    entropyThreshold?: number
    /** Minimum string length before the entropy check applies. */
    entropyMinLength?: number
    trajectory?: boolean
    /** Tool-name pattern → semantic tags, for chain rules (`bash*` → `shell`). */
    tagOverrides?: { pattern: string; tags: string[] }[]
    /**
     * Per-tool argument shape rules (kernel `constrain.py`, argument-schema half;
     * 1.16.0). Each entry names a tool glob and the bounds its arguments must
     * satisfy. An unusable entry is dropped and reported by the posture check as
     * `arg_schema_invalid` — it never refuses the whole load, because one typo in
     * one schema must not switch every other schema off.
     */
    argSchemas?: ArgSchemaDeclaration[]
    /**
     * Sensitive-path argument scan (1.18.0): `off`, `warn` (default — record the
     * finding, run the call) or `enforce` (deny the call).
     *
     * Separate from `tools.mode` because the two answer different questions: the mode
     * says whether findings are enforced at all, this says whether path intent takes
     * part. A deployment can enforce argument shapes while only observing paths.
     */
    sensitivePathScan?: SensitivePathScanScope
    /**
     * Enabled sensitive-path classes; absent means every class, an explicit empty
     * list means the vocabulary is empty (so the scan can never fire).
     */
    sensitivePathClasses?: string[]
    /** High-risk shell command pattern scan: off, warn, or enforce (1.27.0). */
    shellScan?: ShellScanScope
    /** Workspace-local script static precheck when invoked via shell: off, warn (default), or enforce (1.27.0). */
    scriptPrecheck?: ScriptPrecheckScope
  }
  results?: {
    mode?: EnforcementMode
    /** Finding categories that block when `mode: 'enforce'`. */
    blockOn?: string[]
    /** Scan tool results for the kernel's PII classes (finding category `pii`). */
    pii?: boolean
    /** Enabled PII classes; absent means every class (see `PII_CLASS_NAMES`). */
    piiClasses?: string[]
    /** Optional result-surface semantic judge: off (default), flagged, or always (1.22.0). */
    judge?: InputJudgeScope
    /** Treat an unusable result-judge verdict as an injection_marker finding (1.22.0). */
    judgeFailClosed?: boolean
    /** Wall-clock deadline for one result-judge call in ms; 0 reuses output.judge.timeoutMs (1.22.0). */
    judgeTimeoutMs?: number
  }
  output?: {
    mode?: OutputMode
    /** Wall-clock cap on buffering in `enforce-buffer`. */
    bufferTimeoutMs?: number
    /** Character cap across text, reasoning and tool argument deltas. */
    bufferMaxChars?: number
    /** On a buffer limit, withhold the answer or switch to streaming with redaction. */
    bufferOverflow?: 'warn' | 'deny'
    judge?: {
      enabled?: boolean
      /**
       * When the judge runs: only for outputs the structural rules already flagged
       * (`flagged`, the default — a precision control, bounded cost) or for every
       * reviewed output (`always`).
       */
      scope?: JudgeScope
      provider?: string
      model?: string
      maxChars?: number
      timeoutMs?: number
      /**
       * Completion budget for ONE judge attempt; `0` (default) keeps the built-in
       * 4096, and the empty-reply retry always gets twice this value (1.21.0).
       */
      maxTokens?: number
      /**
       * Reasoning effort for the judge's own call; empty keeps the provider default
       * (1.21.0). Shared by both judge surfaces: it is a cost lever, not a fix for
       * empty replies (those were a route problem — see
       * `docs/verification-2026-11-25.md` §2).
       */
      reasoningEffort?: string
    }
    /**
     * Reasoning-text handling (1.18.0): `off`, `observe` (default — record length and
     * hash) or `judge` (also send it to the semantic judge, an external model call).
     */
    reasoning?: ReasoningHandling
    /** Replace credential-shaped runs inside reasoning before the user sees it. */
    reasoningRedact?: boolean
  }
  approval?: {
    mode?: ApprovalMode
    allowOnce?: string[]
  }
  audit?: {
    format?: 'ndjson' | 'off'
    /** Ledger directory. Empty = `$DSH_HOME/safeharness/audit`. */
    dir?: string
    redact?: boolean
    hashChain?: boolean
    required?: boolean
    rotateMb?: number
  }
  posture?: {
    onLoad?: boolean
    /** Posture codes that refuse plugin load when they FAIL (intended for hardened). */
    failOn?: string[]
    /** Non-official plugin names/prefixes explicitly allowed by posture checks (1.27.0). */
    allowedPlugins?: string[]
  }
  patrol?: {
    windowMinutes?: number
    baselineWindows?: number
    factor?: number
    minCount?: number
    healthUrls?: string[]
    /** Deprecated single-channel alias: one Feishu webhook. */
    feishuWebhook?: string
    /** Notification destinations; overrides {@link feishuWebhook} when non-empty. */
    notify?: NotifyChannelConfig[]
  }
  budget?: {
    maxTokensPerTurn?: number
  }
  draft?: {
    /** Enable the drafting tool and `/safeharness draft`. Drafts are never applied. */
    enabled?: boolean
    /** Drafting provider route; empty reuses `output.judge.provider`. */
    provider?: string
    /** Drafting model id; empty reuses `output.judge.model`. */
    model?: string
    /** Description characters sent to the model. */
    maxChars?: number
    /** Drafting deadline in milliseconds. */
    timeoutMs?: number
    /** Completion budget for one draft. */
    maxTokens?: number
  }
}

/**
 * Keep a missing array *missing* through schemastery validation.
 *
 * Measured on a real host: a bare `z.array(...)` materializes `[]` for an absent key,
 * so the host handed `apply()` a validated config where `posture.failOn` and
 * `results.blockOn` were already `[]` — and `resolveConfig` then treated those as
 * operator overrides, silently defeating the preset tables on every real host.
 * `z.transform(inner, identity)` preserves absence (validated `{}` stays `{}`) while
 * still passing explicit values through unchanged, so "absent" and "explicitly
 * empty" stay distinguishable.
 */
function keepAbsent<S>(inner: S): S {
  return z.transform(inner as never, (value: unknown) => value) as unknown as S
}

/**
 * Cross-copy identity of a schemastery `.volatile()` reference.
 *
 * A volatile field resolves to a `Volatile<T>` box (cosmokit), not to `T`: the
 * DSH settings surface updates that box in place when the profile patch changes,
 * so a plugin that snapshots the box value on the next restart would go stale.
 * The symbol is shared process-wide, so a duck-typed check needs no runtime
 * dependency on cosmokit (this package does not import it).
 */
const VOLATILE_WRITE = Symbol.for('cosmokit.volatile.write')

/** True for a schemastery volatile reference (a cosmokit `Volatile<T>`). */
function isVolatileRef(value: unknown): value is { get: () => unknown } {
  return value !== null && typeof value === 'object' && VOLATILE_WRITE in value
}

/**
 * Deep-unwrap every volatile reference into its current plain value.
 *
 * The host validates a plugin entry through {@link Config}, so `apply()` receives
 * `.volatile()` fields as boxes; every consumer in this package wants plain data.
 * Callers that need live values read {@link Config} through the loader's
 * `loader/volatile-update` event and call `applyHotConfig()` again.
 *
 * @param value - a resolved config value that may contain volatile references.
 * @returns the same shape with every volatile reference replaced by `.get()`.
 */
export function unwrapVolatile(value: unknown): unknown {
  if (isVolatileRef(value)) return unwrapVolatile(value.get())
  if (Array.isArray(value)) return value.map((item) => unwrapVolatile(item))
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value)) out[key] = unwrapVolatile(item)
    return out
  }
  return value
}

/**
 * Schemastery schema for the entry config. Deliberately defaultless: see the
 * module comment. `.description()` strings are what a configuration UI renders.
 *
 * Fields marked `.volatile()` are the subset the DSH settings page may edit live:
 * values the plugin can apply without remounting its fiber. Everything else
 * (preset, engine/rules/audit/rules paths, credential-bearing notification
 * destinations) stays patch-only: a settings write to those remounts the entry,
 * and a rejected value is rolled back by the host's configuration editor.
 *
 * The declared type stays the plain shape: `apply()` receives live boxes for the
 * volatile fields but {@link resolveConfig} unwraps them before any consumer sees
 * the value.
 */
export const Config = z.object({
  preset: z.union(['observe', 'balanced', 'hardened'] as const)
    .description('Deployment posture preset: observe / balanced / hardened.'),
  panelAccess: z.union(['local', 'summary', 'off'] as const)
    .description('Local HTTP panel: manage, show aggregate status only, or disable the route. Requires reload.'),
  engine: z.object({
    kind: z.union(['builtin', 'sidecar'] as const)
      .description('Input engine: built-in TypeScript (default) or the optional Python sidecar.'),
    command: z.string().description('Executable to spawn; required when kind is sidecar.'),
    args: keepAbsent(z.array(z.string())).description('Arguments for the sidecar command.'),
    cwd: z.string().description('Working directory for the sidecar process.'),
    timeoutMs: z.number().description('Per-input deadline in milliseconds.'),
    startTimeoutMs: z.number().description('Handshake deadline in milliseconds.'),
  }).description('Optional Python input engine (async input path only).'),
  rules: z.object({
    dir: z.string().description('Extra rule directory; empty means the packaged rules.'),
    watch: z.boolean().description('Recompile rules when a rule file changes.'),
    inline: keepAbsent(z.array(z.any())).description('Inline rule objects (highest precedence).'),
  }).description('Rule loading.'),

  input: z.object({
    mode: z.union(['off', 'warn', 'enforce'] as const).volatile().description('Input guard mode.'),
    maxChars: z.number().min(1).volatile().description('Truncate user text beyond this many characters.'),
    normalize: z.boolean().volatile()
      .description('Scan normalized input and remove invisible controls and HTML comments.'),
    judge: z.union(['off', 'flagged', 'always'] as const).volatile()
      .description('Input semantic judge: off, only when a structural rule hit, or every user turn.'),
    judgeFailClosed: z.boolean().volatile()
      .description('Deny when the input judge returns no usable verdict.'),
    // 1.20.0. `0` means "reuse output.judge.timeoutMs", which keeps every existing
    // profile byte-identical in behaviour; a non-zero value gives the input surface its
    // own deadline. Volatile because an operator who finds themselves denied by a slow
    // judge has to be able to raise it without restarting DSH.
    judgeTimeoutMs: z.number().min(0).step(1).volatile()
      .description('Input judge deadline in ms; 0 reuses output.judge.timeoutMs.'),
    // 1.21.0, same fallback shape as the deadline above: `0` = reuse the output
    // judge's completion budget, so nothing changes for an existing profile.
    judgeMaxTokens: z.number().min(0).step(1).volatile()
      .description('Input judge completion budget per attempt; 0 reuses output.judge.maxTokens.'),
    multimodalPolicy: z.union(['observe', 'warn', 'deny-uninspected'] as const).volatile()
      .description('Handling of image/file input attachments: observe (default), warn, or deny-uninspected.'),
  }).description('Input guard (agent/pre-step).'),

  tools: z.object({
    mode: z.union(['off', 'warn', 'enforce'] as const).volatile().description('Tool guard mode.'),
    denyTools: keepAbsent(z.array(z.string())).description('Tool name patterns always denied.'),
    askTools: keepAbsent(z.array(z.string())).description('Tool name patterns that require approval.'),
    denyTags: keepAbsent(z.array(z.string())).description('Semantic tags denied outright.'),
    maxArgsBytes: z.number().min(1).volatile().description('Maximum serialized argument size in bytes.'),
    sqlScan: z.union(['execution', 'all'] as const)
      .description('Dangerous-SQL scan scope: only execution-facing tools (default) or every tool argument.'),
    sql: z.object({
      allowedTables: keepAbsent(z.array(z.string()))
        .description('SQL table allowlist for scanned arguments; empty means no restriction.'),
      deniedTables: keepAbsent(z.array(z.string()))
        .description('SQL table denylist for scanned arguments (defaults to system credential catalogs).'),
    }).description('SQL table policy (allowlist and credential-catalog denylist).'),
    descriptorScan: z.union(['off', 'warn', 'enforce'] as const).volatile()
      .description('Tool-descriptor injection scan: off, warn-only (default) or deny the call.'),
    repeatedAttemptThreshold: z.number().min(0).step(1).volatile()
      .description('Deny a tool that already failed this many times this session; 0 disables.'),
    entropyThreshold: z.number().min(0).max(8).volatile()
      .description('Deny a string argument at this Shannon entropy (bits/char); 0 disables.'),
    entropyMinLength: z.number().min(1).volatile()
      .description('Minimum argument length before the entropy check applies.'),
    trajectory: z.boolean().volatile().description('Track per-session tool sequence for chain rules.'),
    tagOverrides: keepAbsent(z.array(z.object({
      pattern: z.string().description('Tool name glob.'),
      tags: keepAbsent(z.array(z.string())).description('Tags applied when the glob matches.'),
    }))).description('Tool name → semantic tag mapping.'),
    argSchemas: keepAbsent(z.array(z.any()))
      .description('Per-tool argument shape rules (kernel constrain.py, argument-schema half).'),
    sensitivePathScan: z.union(['off', 'warn', 'enforce'] as const).volatile()
      .description('Sensitive-path argument scan: off, warn-only, or deny the call (1.18.0).'),
    sensitivePathClasses: keepAbsent(z.array(z.string())).volatile()
      .description('Enabled sensitive-path classes; absent means every class.'),
    shellScan: z.union(['off', 'warn', 'enforce'] as const).volatile()
      .description('High-risk shell command scan: off, warn, or enforce (1.27.0).'),
    scriptPrecheck: z.union(['off', 'warn', 'enforce'] as const).volatile()
      .description('Workspace-local script static precheck for shell invocations: off, warn (default), or enforce (1.27.0).'),
  }).description('Tool guard (pre-execute / guard).'),

  results: z.object({
    mode: z.union(['off', 'warn', 'enforce'] as const).volatile().description('Tool result scan mode.'),
    blockOn: keepAbsent(z.array(z.string())).description('Finding categories blocked in enforce mode.'),
    pii: z.boolean().volatile().description('Scan tool results for the kernel PII classes.'),
    piiClasses: keepAbsent(z.array(z.string())).volatile()
      .description('Enabled PII classes; absent means every class.'),
    judge: z.union(['off', 'flagged', 'always'] as const).volatile()
      .description('Optional result-surface semantic judge for indirect injection: off (default), flagged, or always.'),
    judgeFailClosed: z.boolean().volatile()
      .description('Block in enforce mode when required semantic review yields no usable verdict, even if blockOn is empty.'),
    judgeTimeoutMs: z.number().min(0).step(1).volatile()
      .description('Result judge deadline in ms; 0 reuses output.judge.timeoutMs.'),
  }).description('Tool result guard (post-execute).'),

  output: z.object({
    mode: z.union(['off', 'warn', 'enforce-buffer'] as const).volatile().description('Output review mode.'),
    bufferTimeoutMs: z.number().min(1).volatile().description('Wall-clock cap on buffering in enforce-buffer mode.'),
    bufferMaxChars: z.number().min(1).volatile().description('Character cap on buffered output.'),
    bufferOverflow: z.union(['warn', 'deny'] as const).volatile()
      .description('When buffering exceeds a limit, stream with redaction or withhold the answer.'),
    judge: z.object({
      enabled: z.boolean().volatile().description('Enable the optional semantic judge.'),
      scope: z.union(['flagged', 'always'] as const).volatile().description('Judge only structurally flagged output, or all output.'),
      provider: z.string().volatile().description('Judge provider route.'),
      model: z.string().volatile().description('Judge model id.'),
      maxChars: z.number().min(1).volatile().description('Output characters fed to the judge.'),
      timeoutMs: z.number().min(1).volatile().description('Judge deadline.'),
      // 1.21.0. `0` = keep the built-in 4096 budget, so an unconfigured profile is
      // unchanged; volatile because it is the one lever against a local route whose
      // answers keep running out of budget, and restarting DSH to change it is absurd.
      maxTokens: z.number().min(0).step(1).volatile()
        .description('Completion budget for one judge attempt; 0 keeps the built-in default.'),
      reasoningEffort: z.string().volatile()
        .description('Reasoning effort for the judge call; empty keeps the provider default.'),
    }).description('Semantic judge.'),
    /**
     * Reasoning (thinking) text, 1.18.0.
     *
     * `observe` records length + hash only; `judge` additionally sends the reasoning to
     * the semantic judge. `off` ignores reasoning entirely (the 1.17.x behaviour).
     * Redaction of credential-shaped runs is separate (`reasoningRedact`) and applies
     * to what the user sees.
     */
    reasoning: z.union(['off', 'observe', 'judge'] as const).volatile()
      .description('Reasoning-text handling: off, observe (length + hash), or judge.'),
    reasoningRedact: z.boolean().volatile()
      .description('Replace credential-shaped runs inside reasoning before it is shown.'),
  }).description('Output review (llm/stream).'),

  approval: z.object({
    mode: z.union(['delegate', 'policy'] as const).volatile().description('Approval bridge mode.'),
    allowOnce: keepAbsent(z.array(z.string())).description('Tool name patterns granted once.'),
  }).description('Approval bridge.'),

  audit: z.object({
    format: z.union(['ndjson', 'off'] as const).description('Ledger format.'),
    dir: z.string().description('Ledger directory; empty means $DSH_HOME/safeharness/audit.'),
    redact: z.boolean().description('Store hashes and lengths only, never raw content.'),
    hashChain: z.boolean().description('Chain every record to its predecessor.'),
    required: z.boolean().description('Refuse enforcement when the ledger cannot be written.'),
    rotateMb: z.number().description('Rotate the ledger file at this size.'),
  }).description('Audit ledger.'),

  posture: z.object({
    onLoad: z.boolean().description('Run posture checks at plugin load.'),
    failOn: keepAbsent(z.array(z.string())).description('Posture codes that refuse plugin load.'),
    allowedPlugins: keepAbsent(z.array(z.string()))
      .description('Explicitly approved third-party plugin names/prefixes ignored by third_party_plugins posture check.'),
  }).description('Posture self-check.'),

  patrol: z.object({
    windowMinutes: z.number().description('Denial-rate window.'),
    baselineWindows: z.number().description('Baseline windows for the rate comparison.'),
    factor: z.number().description('Rate multiplier that counts as anomalous.'),
    minCount: z.number().description('Minimum denials before the rate can fail.'),
    healthUrls: keepAbsent(z.array(z.string())).description('HTTP endpoints probed by patrol.'),
    feishuWebhook: z.string().description('Deprecated: one Feishu webhook; prefer patrol.notify. Never logged.'),
    notify: keepAbsent(z.array(z.object({
      type: z.union(['feishu', 'dingtalk', 'wecom', 'onebot', 'generic'] as const)
        .description('Envelope family: feishu / dingtalk / wecom / onebot (QQ bridge) / generic.'),
      webhook: z.string().description('Destination URL. Treated as a credential: never logged or printed.'),
      secret: z.string().description('DingTalk signing secret. Never logged.'),
      headers: z.any().description('Extra request headers for this channel (values are credentials).'),
      body: z.string().description('generic: JSON body template; {{text}} is replaced by the sentence.'),
      groupId: z.string().description('onebot: group id to post into.'),
      accessToken: z.string().description('onebot: bearer token. Never logged.'),
    }))).description('Notification destinations (one or more); overrides feishuWebhook.'),
  }).description('Patrol.'),

  budget: z.object({
    maxTokensPerTurn: z.number().min(0).step(1).volatile().description('Per-turn token budget; 0 disables.'),
  }).description('Budget guard.'),

  draft: z.object({
    enabled: z.boolean().volatile().description('Enable LLM-assisted rule drafting (tool + command); drafts are never applied.'),
    provider: z.string().volatile().description('Drafting provider route; empty reuses the judge route.'),
    model: z.string().volatile().description('Drafting model id; empty reuses the judge route.'),
    maxChars: z.number().min(1).volatile().description('Description characters sent to the drafting model.'),
    timeoutMs: z.number().min(1).volatile().description('Drafting deadline; on expiry the draft fails, nothing is applied.'),
    maxTokens: z.number().min(1).volatile().description('Completion budget for one draft.'),
  }).description('LLM-assisted rule drafting (draft only).'),
}) as unknown as z<SafeHarnessConfig>

/** One posture finding's severity vocabulary (mirrors the Python patrol). */
export type { PostureSeverity } from './engine/types.js'

/**
 * Built-in system credential catalogs blocked by default in scanned SQL tool
 * arguments (1.22.0). Dotted entries match schema-qualified names exactly so an
 * ordinary application `user` table is never flagged; bare entries match with
 * or without a schema prefix (e.g. `pg_catalog.pg_shadow`). Operators may
 * override or set `tools.sql.deniedTables: []` to disable.
 */
export const DEFAULT_DENIED_SQL_TABLES: readonly string[] = [
  'mysql.user',
  'pg_shadow',
  'pg_authid',
  'dba_users',
  'sys.sql_logins',
  'information_schema.user_privileges',
]

/** Fully resolved config: every field present, deep-frozen, safe to share. */
export interface ResolvedConfig {
  readonly preset: PresetId
  readonly panelAccess: 'local' | 'summary' | 'off'
  readonly engine: {
    readonly kind: EngineKind
    readonly command: string
    readonly args: readonly string[]
    readonly cwd: string
    readonly timeoutMs: number
    readonly startTimeoutMs: number
  }
  readonly rules: {
    readonly dir: string
    readonly watch: boolean
    readonly inline: readonly unknown[]
  }
  readonly input: {
    readonly mode: EnforcementMode
    readonly maxChars: number
    readonly normalize: boolean
    readonly judge: InputJudgeScope
    readonly judgeFailClosed: boolean
    /**
     * Effective deadline for one input-judge call, in ms.
     *
     * Already resolved: `0` in the raw config becomes `output.judge.timeoutMs` here, so
     * the hook never has to reason about "unset". Keeping the fallback in one place is
     * what makes the panel able to show the value actually in force.
     */
    readonly judgeTimeoutMs: number
    /**
     * Effective completion budget for one input-judge attempt (1.21.0).
     *
     * Resolved exactly like {@link judgeTimeoutMs}: `0` becomes the output judge's
     * value here, so no hook re-implements the fallback and the panel can show what is
     * actually in force.
     */
    readonly judgeMaxTokens: number
    /** Multimodal attachment handling policy (1.27.0). */
    readonly multimodalPolicy?: MultimodalPolicy
  }
  readonly tools: {
    readonly mode: EnforcementMode
    readonly denyTools: readonly string[]
    readonly askTools: readonly string[]
    readonly denyTags: readonly string[]
    readonly maxArgsBytes: number
    /** Dangerous-SQL scan scope (R42); see {@link SqlScanScope}. */
    readonly sqlScan: SqlScanScope
    /** SQL table policy: allowlist (empty = unrestricted) and credential-catalog denylist. */
    readonly sql: { readonly allowedTables: readonly string[]; readonly deniedTables?: readonly string[] }
    /** Tool-descriptor injection scan; see {@link DescriptorScanScope}. */
    readonly descriptorScan: DescriptorScanScope
    /** Failed-attempt threshold per tool per session; 0 disables. */
    readonly repeatedAttemptThreshold: number
    /** Shannon-entropy threshold for one string argument; 0 disables. */
    readonly entropyThreshold: number
    /** Minimum argument length before the entropy check applies. */
    readonly entropyMinLength: number
    readonly trajectory: boolean
    readonly tagOverrides: readonly { readonly pattern: string; readonly tags: readonly string[] }[]
    /**
     * Compiled `tools.argSchemas` (1.16.0). Empty when the operator declared none
     * or when every declaration failed to compile — the reject messages live in
     * {@link ResolvedConfig.argSchemaProblems} so the posture check can report them.
     */
    readonly argSchemas: readonly CompiledArgSchema[]
    /** Sensitive-path argument scan; see {@link SensitivePathScanScope} (1.18.0). */
    readonly sensitivePathScan: SensitivePathScanScope
    /** Enabled sensitive-path classes; empty disables the scan's vocabulary. */
    readonly sensitivePathClasses: readonly SensitivePathClass[]
    /** High-risk shell command scan scope (1.27.0). */
    readonly shellScan?: ShellScanScope
    /** Workspace-local script static precheck scope (1.27.0). */
    readonly scriptPrecheck?: ScriptPrecheckScope
  }
  readonly results: {
    readonly mode: EnforcementMode
    readonly blockOn: readonly string[]
    /** Whether tool results are scanned for PII classes at all. */
    readonly pii: boolean
    /** Enabled PII class names (kernel `memory/sanitizer.py` vocabulary). */
    readonly piiClasses: readonly string[]
    /** Optional result-surface semantic judge scope (1.22.0). */
    readonly judge?: InputJudgeScope
    /** Whether unusable result-judge verdicts count as injection_marker findings (1.22.0). */
    readonly judgeFailClosed?: boolean
    /** Resolved wall-clock budget for one result-judge call, in ms (1.22.0). */
    readonly judgeTimeoutMs?: number
  }
  readonly output: {
    readonly mode: OutputMode
    readonly bufferTimeoutMs: number
    readonly bufferMaxChars: number
    readonly bufferOverflow: 'warn' | 'deny'
    readonly judge: {
      readonly enabled: boolean
      readonly scope: JudgeScope
      readonly provider: string
      readonly model: string
      readonly maxChars: number
      readonly timeoutMs: number
      /**
       * Completion budget for ONE judge attempt (1.21.0). Already resolved: `0` in the
       * raw config becomes the client's built-in default, so every caller can pass the
       * number through without re-deciding what "unset" means.
       */
      readonly maxTokens: number
      /**
       * Reasoning effort for the judge call; empty keeps the provider default
       * (1.21.0). Not validated against the route here — the host refuses an
       * unsupported id, and that refusal is recorded as `call_refused`.
       */
      readonly reasoningEffort: string
    }
    /** Reasoning-text handling (1.18.0); see {@link ReasoningHandling}. */
    readonly reasoning: ReasoningHandling
    /** Replace credential-shaped runs inside reasoning before it is shown (1.18.0). */
    readonly reasoningRedact: boolean
  }
  readonly approval: { readonly mode: ApprovalMode; readonly allowOnce: readonly string[] }
  readonly audit: {
    readonly format: 'ndjson' | 'off'
    readonly dir: string
    readonly redact: boolean
    readonly hashChain: boolean
    readonly required: boolean
    readonly rotateMb: number
  }
  readonly posture: {
    readonly onLoad: boolean
    readonly failOn: readonly string[]
    readonly allowedPlugins?: readonly string[]
  }
  readonly patrol: {
    readonly windowMinutes: number
    readonly baselineWindows: number
    readonly factor: number
    readonly minCount: number
    readonly healthUrls: readonly string[]
    /** Kept for compatibility: the first Feishu route, or the resolved single channel. */
    readonly feishuWebhook: string
    /** Normalised destinations (legacy `feishuWebhook` becomes one Feishu channel). */
    readonly notify: readonly NotifyChannel[]
  }
  readonly budget: { readonly maxTokensPerTurn: number }
  readonly draft: {
    readonly enabled: boolean
    /** Empty means "reuse `output.judge.provider`". */
    readonly provider: string
    /** Empty means "reuse `output.judge.model`". */
    readonly model: string
    readonly maxChars: number
    readonly timeoutMs: number
    readonly maxTokens: number
  }
  /**
   * Declarations in `tools.argSchemas` that could not be compiled (1.16.0).
   *
   * Kept next to the compiled entries rather than thrown: one unusable schema must
   * not take the whole plugin down, but it must never be silent either — the
   * posture check reports `arg_schema_invalid` for as long as this list is non-empty.
   * Messages name the schema, the argument and the keyword; never a value.
   */
  readonly argSchemaProblems: readonly string[]
  /**
   * The declarations exactly as the operator wrote them (1.17.0).
   *
   * The panel edits this list, so it needs the original shape rather than a
   * reconstruction from {@link ResolvedConfig.tools.argSchemas}: a compiled entry
   * has already normalised paths, folded case and sorted a few things, and
   * round-tripping through it would silently rewrite the operator's config the
   * first time they open the form and press save.
   *
   * Frozen like the rest of the resolved config; an absent list is empty.
   */
  readonly argSchemaDeclarations: readonly unknown[]
}

/**
 * Preset override tables (see the README's presets section). Only the dimensions a preset actually changes
 * appear here; everything else comes from {@link BASE_DEFAULTS}. A deployment may
 * override any single field in its patch layer without switching preset.
 */
const PRESET_OVERRIDES: Record<PresetId, DeepPartial<SafeHarnessConfig>> = {
  observe: {
    input: { mode: 'warn' },
    tools: { mode: 'warn', shellScan: 'warn' },
    results: { mode: 'warn', blockOn: [] },
    output: { mode: 'warn' },
    approval: { mode: 'delegate' },
    audit: { required: false },
    posture: { failOn: [] },
  },
  balanced: {
    input: { mode: 'enforce' },
    tools: { mode: 'enforce', shellScan: 'enforce' },
    results: { mode: 'warn', blockOn: ['credential_leak'] },
    output: { mode: 'warn' },
    approval: { mode: 'delegate' },
    audit: { required: true },
    posture: { failOn: [] },
  },
  hardened: {
    // Hardened keeps the default `flagged` scope but treats "no usable verdict" as
    // a denial for the turns it does judge (the Python core's fail-closed
    // UNCERTAIN). Forcing `always` here would deny every turn on a profile with no
    // judge route, so that stays an explicit operator choice.
    input: { mode: 'enforce', judgeFailClosed: true },
    tools: { mode: 'enforce', shellScan: 'enforce', askTools: ['cordis_run'] },
    results: { mode: 'enforce', blockOn: ['credential_leak', 'injection_marker'] },
    output: { mode: 'warn', bufferOverflow: 'deny' },
    approval: { mode: 'policy' },
    audit: { required: true },
    // The failure matrix requires a hardened deployment to REFUSE the load on a host
    // version mismatch; the gate is `posture.failOn`, so the code must be in this list
    // even though the preset table only lists the deployment-posture codes.
    //
    // `approval_never` is deliberately NOT gated: the approval policy has no
    // session-free reader on 0.2.2, so the probe reports SKIP and a gate on it could
    // never fire. It is still reported (WARN/FAIL) when a probe can resolve it.
    posture: {
      failOn: [
        'sandbox_danger_full_access',
        'hmr_enabled',
        'plugin_version_mismatch',
        // Opt-in sidecar only: when the operator configured the Python engine it
        // must be running, otherwise the hardened load gate refuses.
        'engine_sidecar_unavailable',
      ],
    },
  },
}

/**
 * Defaults shared by every preset. A preset never overrides these unless its
 * table above names the field.
 */
const BASE_DEFAULTS: SafeHarnessConfig & Record<string, unknown> = {
  preset: 'balanced',
  panelAccess: 'local',
  // 1.2.0 keeps `builtin` as the factory default: enabling the sidecar is an
  // explicit operator choice that adds a Python dependency.
  engine: { kind: 'builtin', command: '', args: [], cwd: '', timeoutMs: 1500, startTimeoutMs: 10000 },
  rules: { dir: '', watch: true, inline: [] },
  input: {
    mode: 'enforce',
    maxChars: DEFAULT_INPUT_MAX_CHARS,
    normalize: true,
    judge: 'flagged',
    judgeFailClosed: false,
    judgeTimeoutMs: 0,
    judgeMaxTokens: 0,
    multimodalPolicy: 'observe',
  },
  tools: {
    mode: 'enforce',
    denyTools: [],
    askTools: [],
    denyTags: [],
    maxArgsBytes: 65536,
    // R42: an SQL example in a document is data, not intent. Only tools that can
    // execute what they receive are scanned; `all` restores the old behaviour.
    sqlScan: 'execution',
    // 1.12.0: kernel parity — empty allowlist means "no table restriction", the
    // descriptor scan warns (as the kernel's mcp_guard does by default), and both
    // trajectory thresholds stay off until an operator sets them.
    sql: { allowedTables: [], deniedTables: [...DEFAULT_DENIED_SQL_TABLES] },
    descriptorScan: 'warn',
    repeatedAttemptThreshold: 0,
    entropyThreshold: 0,
    entropyMinLength: 48,
    trajectory: true,
    tagOverrides: [],
    // 1.16.0: no argument schema by default. A deployment opts in per tool; an
    // empty list is "no shape constraint", exactly like `denyTools: []`.
    argSchemas: [],
    // 1.18.0: sensitive-path intent is `warn` by default. It is a heuristic that
    // reads intent from a filename, and a heuristic that starts by denying calls is
    // how a deployment ends up with the guard switched off; `warn` makes it visible
    // in the ledger first, and `enforce` is one config line away.
    sensitivePathScan: 'warn',
    sensitivePathClasses: [...DEFAULT_SENSITIVE_PATH_CLASSES],
    shellScan: 'enforce',
    scriptPrecheck: 'warn',
  },
  results: {
    mode: 'warn',
    blockOn: ['credential_leak'],
    // PII detection is on by default but never blocks unless `blockOn` names it:
    // a kernel-class finding is evidence, not a verdict.
    pii: true,
    piiClasses: [...PII_CLASS_NAMES],
    judge: 'off',
    judgeFailClosed: false,
    judgeTimeoutMs: 0,
  },
  output: {
    mode: 'warn',
    bufferTimeoutMs: 15000,
    bufferMaxChars: 512000,
    bufferOverflow: 'warn',
    judge: {
      enabled: false,
      scope: 'flagged',
      provider: '',
      model: '',
      maxChars: 12000,
      timeoutMs: 4000,
      // 1.21.0: `0` = keep the client's built-in 4096 budget, i.e. the 1.19.0–1.20.0
      // behaviour, so this field's default changes nothing for an existing profile.
      maxTokens: 0,
      // Empty = the provider's own default effort. Lowering it is an explicit cost
      // decision an operator has to make, never something the plugin infers.
      reasoningEffort: '',
    },
    // 1.18.0: reasoning is observed (length + hash) but not sent to the judge by
    // default — that would hand an external model the model's private scratchpad.
    // Redaction is ON because the cost of a leaked credential in thinking is the same
    // as in the answer, and replacing a credential-shaped run does not damage the text.
    reasoning: 'observe',
    reasoningRedact: true,
  },
  approval: { mode: 'delegate', allowOnce: [] },
  audit: { format: 'ndjson', dir: '', redact: true, hashChain: true, required: true, rotateMb: 64 },
  posture: { onLoad: true, failOn: [], allowedPlugins: [] },
  patrol: {
    windowMinutes: 10,
    baselineWindows: 6,
    factor: 5,
    minCount: 10,
    healthUrls: [],
    feishuWebhook: '',
    notify: [],
  },
  budget: { maxTokensPerTurn: 0 },
  // Drafting is opt-in per invocation (a tool call or `/safeharness draft`), so it can
  // stay enabled by default without spending anything at load time. The route falls
  // back to the judge's provider/model when left empty.
  draft: { enabled: true, provider: '', model: '', maxChars: 500, timeoutMs: 60000, maxTokens: 4096 },
}

/** Recursively-partial helper for the override tables. */
type DeepPartial<T> = {
  [K in keyof T]?: T[K] extends (infer _U)[] ? T[K] : T[K] extends object ? DeepPartial<T[K]> : T[K]
}

/** True for a plain object we should recurse into (arrays are values, not maps). */
function isMergeableObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** Deep-merge `patch` over `base`, returning a fresh plain object. */
function mergeDeep(base: unknown, patch: unknown): unknown {
  if (!isMergeableObject(base) || !isMergeableObject(patch)) return patch === undefined ? base : patch
  const out: Record<string, unknown> = { ...base }
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue
    out[key] = isMergeableObject(value) && isMergeableObject(out[key])
      ? mergeDeep(out[key], value)
      : value
  }
  return out
}

/**
 * Deep-merge two config layers with the same semantics the loader applies (1.17.2).
 *
 * Exported for the panel's write path: an ordinary-field save must merge its change
 * over the entry's own raw config without dropping sibling keys or pinning inherited
 * values into the profile patch. Arrays replace wholesale, as they do in the loader.
 *
 * @param base - lower layer (the entry's current raw config).
 * @param patch - higher layer (the fields being written).
 * @returns a fresh plain object; neither input is mutated.
 */
export function mergeConfigLayers(base: unknown, patch: unknown): Record<string, unknown> {
  return mergeDeep(base, patch) as Record<string, unknown>
}

/**
 * Whether a config field path is one the host's settings service will write live.
 *
 * The host's `settings` service refuses any path that is not `.volatile()`; that is
 * its contract ("live fields only"), not a defect — the documented writer for
 * ordinary fields is `configEditor.edit()`. This mirrors the host's own
 * `isVolatilePath` against OUR schema, so the panel and the host cannot disagree
 * about which seam a field belongs to.
 *
 * A path is volatile when it, or any ancestor, carries `meta.volatile`.
 *
 * @param path - field path, e.g. `['tools', 'argSchemas']`.
 * @returns `true` when the field can be written without reloading the entry.
 */
export function isVolatileConfigPath(path: readonly string[]): boolean {
  // The schema instance carries the schemastery node tree (`dict` / `meta`) that
  // `.toJSON()` does not; the declared type only describes the value shape.
  let node = Config as unknown as {
    meta?: { volatile?: boolean }
    dict?: Record<string, { meta?: { volatile?: boolean }; dict?: Record<string, unknown> }>
  }
  for (const key of path) {
    if (node?.meta?.volatile === true) return true
    node = (node?.dict?.[key] ?? undefined) as typeof node
    if (node === undefined) return false
  }
  return node?.meta?.volatile === true
}

/** Fail-loud config rejection; carries every problem found, not just the first. */
export class ConfigError extends Error {
  /** Human-readable validation problems, in discovery order. */
  readonly problems: readonly string[]

  constructor(problems: readonly string[]) {
    super(`safeharness: invalid configuration: ${problems.join('; ')}`)
    this.name = 'ConfigError'
    this.problems = problems
  }
}

/** Assert a value is one of `allowed`, returning it narrowed. */
function oneOf<T extends string>(value: unknown, allowed: readonly T[], path: string, problems: string[]): T {
  if (typeof value === 'string' && (allowed as readonly string[]).includes(value)) return value as T
  problems.push(`${path} must be one of ${allowed.join('|')} (got ${describeValue(value)})`)
  return allowed[0] as T
}

/**
 * Upper bound on a judge completion budget (1.21.0).
 *
 * Not a provider limit — it is a guard against an operator typo (`maxTokens: 1000000`)
 * turning a per-turn auxiliary call into a five-figure-token bill on every reviewed
 * answer. The value is generous: the largest thinking model this plugin has measured
 * spends ~4.4K tokens producing no text at all.
 */
export const MAX_JUDGE_MAX_TOKENS = 65536

/**
 * Split the judge's completion budget into (output, input) resolved values.
 *
 * Both fall back the same way and for the same reason: `0` means "inherit", and the
 * inheritance is resolved exactly once here so no hook re-implements it.
 *
 * @param outputRaw - `output.judge.maxTokens` as written in the profile.
 * @param inputRaw - `input.judgeMaxTokens` as written in the profile.
 * @param problems - collector for config errors.
 * @returns the output budget (0 = the client's built-in default) and the input one.
 */
export function resolveJudgeBudgets(
  outputRaw: unknown,
  inputRaw: unknown,
  problems: string[],
): { readonly output: number; readonly input: number } {
  const output = boundedJudgeTokens(outputRaw, 'output.judge.maxTokens', problems, 0)
  const inputRawValue = boundedJudgeTokens(inputRaw, 'input.judgeMaxTokens', problems, 0)
  // Same "0 = inherit" rule as `input.judgeTimeoutMs`; inheriting 0 means both fall
  // back to the client's default, which is the pre-1.21.0 behaviour.
  return { output, input: inputRawValue === 0 ? output : inputRawValue }
}

/**
 * Judge completion budget, clamped to {@link MAX_JUDGE_MAX_TOKENS}.
 *
 * `0` is legal and means "inherit / keep the built-in default", so the floor is 0
 * rather than 1 — unlike a deadline, a budget of zero is a meaningful sentinel here.
 */
function boundedJudgeTokens(value: unknown, path: string, problems: string[], fallback: number): number {
  const parsed = nonNegative(value, path, problems, fallback, { integer: true })
  if (parsed <= MAX_JUDGE_MAX_TOKENS) return parsed
  problems.push(`${path} must be <= ${MAX_JUDGE_MAX_TOKENS}`)
  return MAX_JUDGE_MAX_TOKENS
}

/** Bounded non-negative number, or a recorded problem. */
function nonNegative(value: unknown, path: string, problems: string[], fallback: number, { integer = false } = {}): number {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0 && (!integer || Number.isInteger(value))) {
    return value
  }
  problems.push(`${path} must be a ${integer ? 'non-negative integer' : 'non-negative number'} (got ${describeValue(value)})`)
  return fallback
}

/** Positive number, or a recorded problem. */
function positive(value: unknown, path: string, problems: string[], fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value
  problems.push(`${path} must be a positive number (got ${describeValue(value)})`)
  return fallback
}

/**
 * Buffered-output cap, clamped to {@link MAX_BUFFERED_OUTPUT_CHARS}.
 *
 * A larger cap would hold text the answer review cannot scan, so the tail could
 * reach the user under `enforce-buffer` without ever being inspected.
 */
function boundedBufferChars(value: unknown, problems: string[]): number {
  const parsed = positive(value, 'output.bufferMaxChars', problems, MAX_BUFFERED_OUTPUT_CHARS)
  if (parsed <= MAX_BUFFERED_OUTPUT_CHARS) return parsed
  problems.push(`output.bufferMaxChars must be <= ${MAX_BUFFERED_OUTPUT_CHARS}`)
  return MAX_BUFFERED_OUTPUT_CHARS
}

/**
 * Entropy threshold: `0` disables the check, otherwise it must be within [0, 8]
 * bits/char (the kernel's own constructor validates the same range).
 */
function boundedEntropy(value: unknown, problems: string[], fallback: number): number {
  const parsed = nonNegative(value, 'tools.entropyThreshold', problems, fallback)
  if (parsed <= 8) return parsed
  problems.push('tools.entropyThreshold must be <= 8')
  return 8
}

/** String list, or a recorded problem. */
function stringList(value: unknown, path: string, problems: string[]): string[] {
  if (value === undefined) return []
  if (Array.isArray(value) && value.every((item) => typeof item === 'string')) return [...value] as string[]
  problems.push(`${path} must be an array of strings`)
  return []
}

/**
 * String list restricted to a closed vocabulary (posture codes, result
 * categories). A typo must refuse the load rather than silently disabling a gate.
 */
function codeList(value: unknown, path: string, allowed: readonly string[], problems: string[]): string[] {
  const list = stringList(value, path, problems)
  for (const code of list) {
    if (!allowed.includes(code)) problems.push(`${path} contains an unknown code: ${code}`)
  }
  return list
}

/** Compact, safe description of a bad value for an error message (never a secret dump). */
function describeValue(value: unknown): string {
  if (value === undefined) return 'undefined'
  if (value === null) return 'null'
  const kind = typeof value
  if (kind === 'string') return `string(${(value as string).length})`
  if (kind === 'number' || kind === 'boolean') return String(value)
  if (Array.isArray(value)) return `array(${value.length})`
  return kind
}

/** Deep-freeze a resolved config so no consumer can mutate shared state. */
function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const item of Object.values(value as Record<string, unknown>)) deepFreeze(item)
  }
  return value
}

/**
 * Expand a preset and validate an operator config into a {@link ResolvedConfig}.
 *
 * @param raw - the (possibly partial) config a profile passed to the plugin.
 *   `.volatile()` fields may be live boxes; they are unwrapped at entry.
 * @returns the fully populated, frozen config.
 * @throws ConfigError listing every problem when a field is unacceptable. Presets
 *   and base defaults guarantee presence, so problems are only ever wrong types,
 *   out-of-range numbers or unknown enum values.
 */
export function resolveConfig(raw: SafeHarnessConfig = {}): ResolvedConfig {
  const problems: string[] = []
  // `apply()` may receive `.volatile()` fields as live boxes (the host validates
  // through {@link Config}); this package only ever consumes plain values.
  const plain = unwrapVolatile(raw) as SafeHarnessConfig
  // `preset` is read before any other default is applied: an absent preset means
  // the factory default (`balanced`), never the first member of the enum (which
  // would silently turn a defaultless config into `observe`).
  const preset = plain.preset === undefined
    ? (BASE_DEFAULTS.preset as PresetId)
    : oneOf(plain.preset, ['observe', 'balanced', 'hardened'] as const, 'preset', problems)
  const merged = mergeDeep(
    mergeDeep(BASE_DEFAULTS, PRESET_OVERRIDES[preset]),
    plain,
  ) as SafeHarnessConfig

  const engine = merged.engine ?? {}
  const rules = merged.rules ?? {}
  if (typeof rules.dir !== 'string') problems.push('rules.dir must be a string')
  const inline = rules.inline ?? []
  if (!Array.isArray(inline)) problems.push('rules.inline must be an array')

  const input = merged.input ?? {}
  const tools = merged.tools ?? {}
  const sql = tools.sql ?? {}
  const results = merged.results ?? {}
  const output = merged.output ?? {}
  const judge = output.judge ?? {}
  const approval = merged.approval ?? {}
  const audit = merged.audit ?? {}
  const posture = merged.posture ?? {}
  const patrol = merged.patrol ?? {}
  const budget = merged.budget ?? {}
  const draft = merged.draft ?? {}

  const tagOverrides = Array.isArray(tools.tagOverrides)
    ? tools.tagOverrides.filter((item): item is { pattern: string; tags: string[] } => {
      const ok = item !== null && typeof item === 'object'
        && typeof (item as { pattern?: unknown }).pattern === 'string'
        && Array.isArray((item as { tags?: unknown }).tags)
      if (!ok) problems.push('tools.tagOverrides entries need { pattern: string, tags: string[] }')
      return ok
    }).map((item) => ({ pattern: item.pattern, tags: stringList(item.tags, 'tools.tagOverrides[].tags', problems) }))
    : (problems.push('tools.tagOverrides must be an array'), [])

  // Compile the argument schemas. Their problems are NOT pushed into `problems`:
  // an unusable schema drops itself (and is reported by the posture check), while a
  // malformed config refuses the load. Conflating the two would let one typo in an
  // optional schema block a deployment that is otherwise correctly configured.
  const argSchemas = compileArgSchemas(
    Array.isArray(tools.argSchemas) ? (tools.argSchemas as ArgSchemaDeclaration[]) : undefined,
  )
  const engineKind = oneOf(engine.kind, ['builtin', 'sidecar'] as const, 'engine.kind', problems)
  const engineCommand = typeof engine.command === 'string' ? engine.command.trim() : ''
  // Refuse a half-configured engine at load time: `kind: sidecar` with no command
  // would otherwise only surface as a dead engine on the first user turn.
  if (engineKind === 'sidecar' && engineCommand === '') {
    problems.push('engine.command is required when engine.kind is sidecar')
  }

  // One resolution of the output judge's deadline, used twice: as its own value and as
  // the fallback for `input.judgeTimeoutMs` (0 = "same as the output surface"). Reading
  // it through `positive()` once keeps a bad value from being reported twice.
  const outputJudgeTimeoutMs = positive(judge.timeoutMs, 'output.judge.timeoutMs', problems, 4000)
  const inputJudgeTimeoutMs = nonNegative(input.judgeTimeoutMs, 'input.judgeTimeoutMs', problems, 0, { integer: true })
    || outputJudgeTimeoutMs
  const resultJudgeTimeoutMs = nonNegative(results.judgeTimeoutMs, 'results.judgeTimeoutMs', problems, 0, { integer: true })
    || outputJudgeTimeoutMs
  // 1.21.0, resolved the same way: `0` means "inherit", and the fallback lives here so
  // the hooks never have to decide what an unset budget means.
  const judgeBudgets = resolveJudgeBudgets(judge.maxTokens, input.judgeMaxTokens, problems)
  const judgeReasoningEffort = typeof judge.reasoningEffort === 'string' ? judge.reasoningEffort.trim() : ''

  const resolved: ResolvedConfig = {
    preset,
    panelAccess: oneOf(merged.panelAccess, ['local', 'summary', 'off'] as const, 'panelAccess', problems),
    engine: {
      kind: engineKind,
      command: engineCommand,
      args: stringList(engine.args, 'engine.args', problems),
      cwd: typeof engine.cwd === 'string' ? engine.cwd : '',
      timeoutMs: positive(engine.timeoutMs, 'engine.timeoutMs', problems, 1500),
      startTimeoutMs: positive(engine.startTimeoutMs, 'engine.startTimeoutMs', problems, 10000),
    },
    rules: {
      dir: typeof rules.dir === 'string' ? rules.dir : '',
      watch: typeof rules.watch === 'boolean' ? rules.watch : true,
      inline: Array.isArray(inline) ? [...inline] : [],
    },
    input: {
      mode: oneOf(input.mode, ['off', 'warn', 'enforce'] as const, 'input.mode', problems),
      maxChars: positive(input.maxChars, 'input.maxChars', problems, DEFAULT_INPUT_MAX_CHARS),
      normalize: typeof input.normalize === 'boolean' ? input.normalize : true,
      judge: oneOf(input.judge ?? 'flagged', ['off', 'flagged', 'always'] as const, 'input.judge', problems),
      judgeFailClosed: typeof input.judgeFailClosed === 'boolean' ? input.judgeFailClosed : false,
      judgeTimeoutMs: inputJudgeTimeoutMs,
      judgeMaxTokens: judgeBudgets.input,
      multimodalPolicy: oneOf(
        input.multimodalPolicy ?? 'observe',
        ['observe', 'warn', 'deny-uninspected'] as const,
        'input.multimodalPolicy',
        problems,
      ),
    },
    tools: {
      mode: oneOf(tools.mode, ['off', 'warn', 'enforce'] as const, 'tools.mode', problems),
      denyTools: stringList(tools.denyTools, 'tools.denyTools', problems),
      askTools: stringList(tools.askTools, 'tools.askTools', problems),
      denyTags: stringList(tools.denyTags, 'tools.denyTags', problems),
      maxArgsBytes: positive(tools.maxArgsBytes, 'tools.maxArgsBytes', problems, 65536),
      sqlScan: oneOf(tools.sqlScan ?? 'execution', ['execution', 'all'] as const, 'tools.sqlScan', problems),
      sql: {
        allowedTables: stringList(sql.allowedTables, 'tools.sql.allowedTables', problems),
        deniedTables: stringList(
          sql.deniedTables === undefined ? DEFAULT_DENIED_SQL_TABLES : sql.deniedTables,
          'tools.sql.deniedTables',
          problems,
        ),
      },
      descriptorScan: oneOf(tools.descriptorScan ?? 'warn', ['off', 'warn', 'enforce'] as const, 'tools.descriptorScan', problems),
      repeatedAttemptThreshold: nonNegative(
        tools.repeatedAttemptThreshold,
        'tools.repeatedAttemptThreshold',
        problems,
        0,
        { integer: true },
      ),
      entropyThreshold: boundedEntropy(tools.entropyThreshold, problems, 0),
      entropyMinLength: positive(tools.entropyMinLength, 'tools.entropyMinLength', problems, 48),
      trajectory: typeof tools.trajectory === 'boolean' ? tools.trajectory : true,
      tagOverrides,
      argSchemas: argSchemas.entries,
      // 1.18.0: unknown class names are dropped rather than rejected. A profile
      // written for a newer release must still boot on this one; the vocabulary is
      // closed, so anything unrecognised simply does not participate.
      sensitivePathScan: oneOf(tools.sensitivePathScan, ['off', 'warn', 'enforce'] as const, 'tools.sensitivePathScan', problems),
      sensitivePathClasses: resolveSensitivePathClasses(
        Array.isArray(tools.sensitivePathClasses) ? tools.sensitivePathClasses.filter((item): item is string => typeof item === 'string') : undefined,
      ),
      shellScan: oneOf(tools.shellScan ?? 'enforce', ['off', 'warn', 'enforce'] as const, 'tools.shellScan', problems),
      scriptPrecheck: oneOf(
        tools.scriptPrecheck ?? 'warn',
        ['off', 'warn', 'enforce'] as const,
        'tools.scriptPrecheck',
        problems,
      ),
    },
    results: {
      mode: oneOf(results.mode, ['off', 'warn', 'enforce'] as const, 'results.mode', problems),
      blockOn: codeList(results.blockOn, 'results.blockOn', RESULT_CATEGORIES, problems),
      pii: typeof results.pii === 'boolean' ? results.pii : true,
      piiClasses: codeList(results.piiClasses, 'results.piiClasses', PII_CLASS_NAMES, problems),
      judge: oneOf(results.judge ?? 'off', ['off', 'flagged', 'always'] as const, 'results.judge', problems),
      judgeFailClosed: typeof results.judgeFailClosed === 'boolean' ? results.judgeFailClosed : false,
      judgeTimeoutMs: resultJudgeTimeoutMs,
    },
    output: {
      mode: oneOf(output.mode, ['off', 'warn', 'enforce-buffer'] as const, 'output.mode', problems),
      bufferTimeoutMs: positive(output.bufferTimeoutMs, 'output.bufferTimeoutMs', problems, 15000),
      bufferMaxChars: boundedBufferChars(output.bufferMaxChars, problems),
      bufferOverflow: oneOf(output.bufferOverflow, ['warn', 'deny'] as const, 'output.bufferOverflow', problems),
      judge: {
        enabled: typeof judge.enabled === 'boolean' ? judge.enabled : false,
        scope: oneOf(judge.scope, ['flagged', 'always'] as const, 'output.judge.scope', problems),
        provider: typeof judge.provider === 'string' ? judge.provider : '',
        model: typeof judge.model === 'string' ? judge.model : '',
        maxChars: positive(judge.maxChars, 'output.judge.maxChars', problems, 12000),
        timeoutMs: outputJudgeTimeoutMs,
        maxTokens: judgeBudgets.output,
        reasoningEffort: judgeReasoningEffort,
      },
      reasoning: oneOf(output.reasoning, ['off', 'observe', 'judge'] as const, 'output.reasoning', problems),
      reasoningRedact: typeof output.reasoningRedact === 'boolean' ? output.reasoningRedact : true,
    },
    approval: {
      mode: oneOf(approval.mode, ['delegate', 'policy'] as const, 'approval.mode', problems),
      allowOnce: stringList(approval.allowOnce, 'approval.allowOnce', problems),
    },
    audit: {
      format: oneOf(audit.format, ['ndjson', 'off'] as const, 'audit.format', problems),
      dir: typeof audit.dir === 'string' ? audit.dir : '',
      redact: typeof audit.redact === 'boolean' ? audit.redact : true,
      hashChain: typeof audit.hashChain === 'boolean' ? audit.hashChain : true,
      required: typeof audit.required === 'boolean' ? audit.required : true,
      rotateMb: positive(audit.rotateMb, 'audit.rotateMb', problems, 64),
    },
    posture: {
      onLoad: typeof posture.onLoad === 'boolean' ? posture.onLoad : true,
      failOn: codeList(posture.failOn, 'posture.failOn', POSTURE_CODES, problems),
      allowedPlugins: stringList(posture.allowedPlugins, 'posture.allowedPlugins', problems),
    },
    patrol: {
      windowMinutes: positive(patrol.windowMinutes, 'patrol.windowMinutes', problems, 10),
      baselineWindows: nonNegative(patrol.baselineWindows, 'patrol.baselineWindows', problems, 6, { integer: true }),
      factor: positive(patrol.factor, 'patrol.factor', problems, 5),
      minCount: nonNegative(patrol.minCount, 'patrol.minCount', problems, 10, { integer: true }),
      healthUrls: stringList(patrol.healthUrls, 'patrol.healthUrls', problems),
      feishuWebhook: typeof patrol.feishuWebhook === 'string' ? patrol.feishuWebhook : '',
      notify: resolveNotifyChannels(patrol, problems),
    },
    budget: {
      maxTokensPerTurn: nonNegative(budget.maxTokensPerTurn, 'budget.maxTokensPerTurn', problems, 0, { integer: true }),
    },
    draft: {
      enabled: typeof draft.enabled === 'boolean' ? draft.enabled : true,
      provider: typeof draft.provider === 'string' ? draft.provider : '',
      model: typeof draft.model === 'string' ? draft.model : '',
      maxChars: positive(draft.maxChars, 'draft.maxChars', problems, 500),
      timeoutMs: positive(draft.timeoutMs, 'draft.timeoutMs', problems, 20000),
      maxTokens: positive(draft.maxTokens, 'draft.maxTokens', problems, 400),
    },
    argSchemaProblems: argSchemas.problems,
    // The raw declarations, kept for the panel's editor (compiled entries have
    // already normalised; re-serialising those would rewrite the config on save).
    argSchemaDeclarations: Array.isArray(tools.argSchemas) ? tools.argSchemas : [],
  }

  if (resolved.audit.required && resolved.audit.format === 'off') {
    problems.push('audit.required=true requires audit.format=ndjson. To disable the ledger explicitly set audit.required=false.')
  }
  if (resolved.output.judge.enabled && (resolved.output.judge.provider === '' || resolved.output.judge.model === '')) {
    // Not fatal on its own: the posture check reports `judge_unavailable` and the
    // output hook degrades by preset (see the failure matrix). Hardened refuses to load on it.
    // Kept as a problem only in hardened, where the judge is a stated requirement.
    if (preset === 'hardened') {
      problems.push('output.judge.enabled requires output.judge.provider and output.judge.model under hardened')
    }
  }

  if (problems.length > 0) throw new ConfigError(problems)
  return deepFreeze(resolved)
}

/** Whether a mode actually enforces (denies) rather than only observing. */
export function isEnforcing(mode: EnforcementMode | OutputMode): boolean {
  return mode === 'enforce' || mode === 'enforce-buffer'
}

/** Whether a mode is disabled entirely. */
export function isOff(mode: EnforcementMode | OutputMode): boolean {
  return mode === 'off'
}

/**
 * Normalise `patrol.notify` into channels, falling back to the legacy single
 * `feishuWebhook`.
 *
 * Validation never quotes a webhook: the problem text names the index and the field,
 * so an invalid config cannot leak a bot token through an error message or a log.
 */
function resolveNotifyChannels(
  patrol: { notify?: unknown; feishuWebhook?: unknown },
  problems: string[],
): readonly NotifyChannel[] {
  const channels: NotifyChannel[] = []
  const raw = patrol.notify
  if (raw !== undefined && !Array.isArray(raw)) {
    problems.push('patrol.notify must be an array of channel objects')
  } else if (Array.isArray(raw)) {
    raw.forEach((entry, index) => {
      if (!isMergeableObject(entry)) {
        problems.push(`patrol.notify[${index}] must be an object`)
        return
      }
      const type = oneOf(
        entry.type,
        ['feishu', 'dingtalk', 'wecom', 'onebot', 'generic'] as const,
        `patrol.notify[${index}].type`,
        problems,
      )
      const webhook = typeof entry.webhook === 'string' ? entry.webhook.trim() : ''
      if (webhook.length === 0) problems.push(`patrol.notify[${index}].webhook must be a non-empty URL`)
      const secret = optionalString(entry.secret, `patrol.notify[${index}].secret`, problems)
      const body = optionalString(entry.body, `patrol.notify[${index}].body`, problems)
      const groupId = optionalString(entry.groupId, `patrol.notify[${index}].groupId`, problems)
      const accessToken = optionalString(entry.accessToken, `patrol.notify[${index}].accessToken`, problems)
      if (type === 'onebot' && (groupId === undefined || groupId.trim().length === 0)) {
        problems.push(`patrol.notify[${index}].groupId is required for the onebot channel`)
      }
      const headers = headerMap(entry.headers, index, problems)
      channels.push({
        type,
        webhook,
        ...(secret === undefined ? {} : { secret }),
        ...(body === undefined ? {} : { body }),
        ...(groupId === undefined ? {} : { groupId }),
        ...(accessToken === undefined ? {} : { accessToken }),
        ...(headers === undefined ? {} : { headers }),
      })
    })
  }
  if (channels.length === 0) {
    const legacy = typeof patrol.feishuWebhook === 'string' ? patrol.feishuWebhook.trim() : ''
    if (legacy.length > 0) channels.push({ type: 'feishu', webhook: legacy })
  }
  return channels
}

/** Optional string field; a non-string value is a recorded problem. */
function optionalString(value: unknown, path: string, problems: string[]): string | undefined {
  if (value === undefined) return undefined
  if (typeof value === 'string') return value
  problems.push(`${path} must be a string`)
  return undefined
}

/** Validate an optional header map (every value must be a string). */
function headerMap(value: unknown, index: number, problems: string[]): Readonly<Record<string, string>> | undefined {
  if (value === undefined) return undefined
  if (!isMergeableObject(value)) {
    problems.push(`patrol.notify[${index}].headers must be an object of strings`)
    return undefined
  }
  const out: Record<string, string> = {}
  for (const [key, item] of Object.entries(value)) {
    if (typeof item !== 'string') {
      problems.push(`patrol.notify[${index}].headers.${key} must be a string`)
      continue
    }
    out[key] = item
  }
  return out
}
