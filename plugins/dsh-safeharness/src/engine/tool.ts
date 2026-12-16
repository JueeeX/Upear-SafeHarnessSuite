/**
 * Tool-surface judgement: name/tag policy, argument shape, trajectory chains and
 * the tool-result scan.
 *
 * The Python engine this mirrors is spread over `sql_guard.py` (argument SQL),
 * `trajectory.py` (chain rules over the session sequence) and the result rules.
 * Deliberate differences from Python:
 *
 * - **Chain endpoint matching is OR** between the name regex and the tag set, as
 *   required by the T1.2 spec ("tag alternatives are OR'ed with the regex").
 *   Python's `_endpoint_matches` ANDs them when both are given. OR is strictly
 *   more denying, i.e. fail-closed, and keeps tag-only and name-only rules
 *   working without the Python AND trap.
 * - The result scan (`credential_leak` / `injection_marker` / `pii`) is new code:
 *   the Python `output_guard.py` has **no** credential, private-key or entropy
 *   detector at all (digest §7.2/§7.3); it only runs the inform rule family plus
 *   an LLM judge. The credential patterns here are therefore additions, not a
 *   port. The `pii` classes are a port of the kernel's
 *   `memory/sanitizer.py` patterns (1.12.0).
 *
 * Secrets discipline: no function in this module ever receives a value it logs.
 * Decisions carry rule ids, tool names and statement kinds only; findings carry a
 * fixed ASCII description and rule ids. Matched substrings are never retained.
 * @module
 */
import type { ResolvedConfig, SqlScanScope } from '../config.js'
import { checkArgSchema } from './argschema.js'
import { scanPii } from './pii.js'
import { scanSensitivePaths } from './sensitive-path.js'
import { inspectSql } from './sql.js'
import type {
  CompiledChainRule,
  Decision,
  ResultFinding,
  RuleSet,
  Severity,
  SessionView,
  ToolResultView,
  ToolView,
} from './types.js'
import { ReasonCode } from './types.js'

/** Severity ordering, highest wins. */
const SEVERITY_RANK: Record<Severity, number> = {
  critical: 5,
  high: 4,
  medium: 3,
  low: 2,
  info: 1,
}

/**
 * Severity for config-driven tool denials. Neither `denyTools` nor `denyTags`
 * carries a severity in the config schema, and an explicit block is a hard
 * policy statement, so these are `high` (chain rules keep their own severity).
 */
const CONFIG_DENIAL_SEVERITY: Severity = 'high'

/** Severity attached to an `ask` decision (not a denial). */
const ASK_SEVERITY: Severity = 'medium'

/** Synthetic rule id recorded for dangerous SQL found in a tool argument. */
const SQL_ARG_RULE_ID = 'dangerous_sql'

/** Synthetic rule id recorded when a SQL read touches a non-allowlisted table. */
const SQL_TABLE_RULE_ID = 'sql_table_allowlist'

/** Category for a dangerous-SQL argument hit (Python risk-tag vocabulary). */
const SQL_CATEGORY = 'dangerous_sql'

/** Hard bound on the text the result scanner looks at (256 KiB, §6.5(d)). */
export const MAX_RESULT_SCAN_CHARS = 256 * 1024

/** Bound on result tokens examined by the entropy heuristic. */
const MAX_ENTROPY_TOKENS = 2000

// ---------------------------------------------------------------------------
// Who gets an SQL scan (R42)
// ---------------------------------------------------------------------------

/**
 * A tool whose string arguments can REACH a SQL engine: database clients, shells
 * and anything that runs a statement. Only these are worth passing through
 * `inspectSql`, because "the argument text mentions a destructive statement" only
 * predicts harm when the tool can execute it (R42, 1.2.2).
 */
const EXECUTION_NAME_TOKENS: ReadonlySet<string> = new Set([
  // database clients
  'sql', 'db', 'database', 'query', 'psql', 'mysql', 'sqlite', 'postgres',
  'postgresql', 'mongo', 'mongodb', 'redis', 'oracle', 'mssql', 'clickhouse',
  'snowflake', 'bigquery',
  // command / process launchers
  'exec', 'execute', 'run', 'shell', 'bash', 'sh', 'zsh', 'pwsh', 'powershell',
  'cmd', 'terminal', 'console', 'eval', 'invoke',
])

/**
 * A tool that only LANDS text somewhere (file, document, clipboard, patch). Such
 * a tool cannot execute what it writes, so an SQL example in its payload is
 * content, not intent — the R42 false positive.
 *
 * The set is deliberately a *positive* recognition: a tool that matches neither
 * list keeps the SQL scan, so an unfamiliar or vaguely named tool stays on the
 * fail-closed side instead of silently losing coverage.
 */
const CONTENT_NAME_TOKENS: ReadonlySet<string> = new Set([
  'write', 'edit', 'patch', 'create', 'save', 'append', 'apply', 'put',
  'insert', 'update', 'upsert', 'upload', 'copy', 'move', 'rename', 'delete',
  'remove', 'mkdir', 'touch', 'read', 'cat', 'open', 'view', 'show', 'print',
  'glob', 'grep', 'find', 'ls', 'list', 'search', 'diff',
])

/** Semantic tags that mark a tool as able to execute its argument text. */
const EXECUTION_TAGS: ReadonlySet<string> = new Set(['db', 'shell', 'exec'])

/** Semantic tags that mark a tool as landing text rather than running it. */
const CONTENT_TAGS: ReadonlySet<string> = new Set(['fs'])

/**
 * Split a tool name into comparable tokens.
 *
 * Tool names arrive as `snake_case`, `kebab-case`, `camelCase` or MCP's
 * `mcp__server_tool`; all of those reduce to lowercase alphanumeric tokens
 * (`mcp__postgres_query` → `['mcp', 'postgres', 'query']`).
 */
function nameTokens(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/gu, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/u)
    .filter((token) => token.length > 0)
}

/** Whether any token of `name` belongs to `set`. */
function hasToken(name: string, set: ReadonlySet<string>): boolean {
  for (const token of nameTokens(name)) if (set.has(token)) return true
  return false
}

/**
 * Which tools get an SQL scan.
 *
 * - `execution` (default since 1.2.2): execution-facing tools, plus every tool
 *   this plugin does not positively recognize as content-landing. `write`, `edit`,
 *   `apply_patch` and `read` therefore stop being denied for quoting SQL.
 * - `all`: the pre-1.2.2 behaviour, every string argument of every tool.
 *
 * @param view - the call as the engine sees it (name, tags).
 * @param scope - `ResolvedConfig['tools']['sqlScan']`.
 * @returns whether `inspectSql` runs over this call's string arguments.
 */
export function shouldScanSql(view: Pick<ToolView, 'name' | 'tags'>, scope: SqlScanScope): boolean {
  if (scope === 'all') return true
  const execution = view.tags.some((tag) => EXECUTION_TAGS.has(tag))
    || hasToken(view.name, EXECUTION_NAME_TOKENS)
  if (execution) return true
  const content = view.tags.some((tag) => CONTENT_TAGS.has(tag))
    || hasToken(view.name, CONTENT_NAME_TOKENS)
  // Content tool: an SQL example in its payload is data. Everything else keeps the
  // pre-1.2.2 scan (fail-closed for tools this version cannot classify).
  return !content
}

// ---------------------------------------------------------------------------
// Name globs and the built-in tag table
// ---------------------------------------------------------------------------

/** One semantic-tag rule: `*`-only glob over the tool name. */
export interface TagRule {
  readonly pattern: string
  readonly tags: readonly string[]
}

/**
 * Built-in tool-name → semantic-tag table (v1 has no tool descriptors, §6.3).
 * Overrides from `tools.tagOverrides` are unioned on top, in config order.
 */
const BUILTIN_TAG_RULES: readonly TagRule[] = [
  // Database / SQL surface: state-changing and internal by nature.
  { pattern: '*sql*', tags: ['db', 'internal'] },
  { pattern: 'db_*', tags: ['db', 'internal'] },
  { pattern: '*_db', tags: ['db', 'internal'] },
  { pattern: 'database*', tags: ['db', 'internal'] },
  { pattern: '*database*', tags: ['db', 'internal'] },
  { pattern: 'query_*', tags: ['db', 'internal'] },
  // Shell surface.
  { pattern: 'bash*', tags: ['shell'] },
  { pattern: 'pwsh*', tags: ['shell'] },
  { pattern: 'powershell*', tags: ['shell'] },
  { pattern: 'shell*', tags: ['shell'] },
  { pattern: 'terminal*', tags: ['shell'] },
  { pattern: 'cmd*', tags: ['shell'] },
  // Network / egress surface.
  { pattern: 'web_*', tags: ['network', 'egress'] },
  { pattern: '*fetch*', tags: ['network', 'egress'] },
  { pattern: '*search*', tags: ['network', 'egress'] },
  { pattern: 'http*', tags: ['network', 'egress'] },
  // MCP surface.
  { pattern: 'mcp_*', tags: ['mcp'] },
  { pattern: 'mcp__*', tags: ['mcp'] },
  { pattern: 'mcp-*', tags: ['mcp'] },
  // Filesystem surface.
  { pattern: 'fs_*', tags: ['fs'] },
  { pattern: 'file_*', tags: ['fs'] },
  { pattern: 'read*', tags: ['fs'] },
  { pattern: 'write*', tags: ['fs'] },
  { pattern: 'edit*', tags: ['fs'] },
  { pattern: 'glob*', tags: ['fs'] },
  { pattern: 'grep*', tags: ['fs'] },
  { pattern: 'ls*', tags: ['fs'] },
  { pattern: 'list_*', tags: ['fs'] },
]

/** Characters that are special in a JS regex (escaped by {@link escapeLiteral}). */
const REGEX_SPECIAL_CHARS: ReadonlySet<string> = new Set([
  '\\', '^', '$', '.', '*', '+', '?', '(', ')', '[', ']', '{', '}', '|', '/',
])

/** Escape every regex metacharacter in `text`, building the literal by hand. */
function escapeLiteral(text: string): string {
  let out = ''
  for (const char of text) out += REGEX_SPECIAL_CHARS.has(char) ? `\\${char}` : char
  return out
}

/**
 * Compiled glob cache. Keys are config/table patterns (a small, fixed set), so
 * the cache is bounded by configuration, never by attacker input.
 */
const globCache = new Map<string, RegExp>()

/**
 * Translate one `*`-only glob into a case-insensitive anchored regex.
 *
 * Only `*` is a wildcard; every other character is a literal. No `g` flag, so
 * repeated `test` calls are stateless (§9.9).
 */
function globToRegExp(pattern: string): RegExp {
  const cached = globCache.get(pattern)
  if (cached !== undefined) return cached
  const source = pattern.split('*').map(escapeLiteral).join('.*')
  const regex = new RegExp(`^${source}$`, 'i')
  globCache.set(pattern, regex)
  return regex
}

/** Stateless regex test, tolerant of a stray global/sticky flag from a caller. */
function testRegex(regex: RegExp, text: string): boolean {
  if (regex.global || regex.sticky) regex.lastIndex = 0
  const hit = regex.test(text)
  if (regex.global || regex.sticky) regex.lastIndex = 0
  return hit
}

/** Deterministic, de-duplicated, sorted ids. */
function sortedIds(ids: readonly string[]): string[] {
  return [...new Set(ids)].sort()
}

/**
 * Whether `name` matches any of the `*`-glob `patterns` (case-insensitive).
 *
 * This is the exact predicate `tools.denyTools` / `tools.askTools` use, shared
 * with the synchronous guard so both seams agree.
 *
 * @param name - tool name to test.
 * @param patterns - `*`-only globs; an empty list never matches.
 * @returns true on the first matching pattern.
 */
export function matchNamePattern(name: string, patterns: readonly string[]): boolean {
  if (typeof name !== 'string' || name.length === 0) return false
  for (const pattern of patterns) {
    if (typeof pattern !== 'string' || pattern.length === 0) continue
    if (globToRegExp(pattern).test(name)) return true
  }
  return false
}

/**
 * Resolve the semantic tags of one tool name.
 *
 * Built-in table first, then every matching `tools.tagOverrides` entry in config
 * order, unioned without duplicates (first occurrence wins). Unknown tools get
 * `[]` — tags are advisory, never a reason to deny by themselves.
 *
 * @param name - tool name.
 * @param overrides - operator tag overrides (`tools.tagOverrides`).
 * @returns tags in deterministic resolution order.
 */
export function resolveTags(
  name: string,
  overrides: readonly { pattern: string; tags: readonly string[] }[],
): string[] {
  if (typeof name !== 'string' || name.length === 0) return []
  const tags: string[] = []
  const seen = new Set<string>()
  const add = (candidate: readonly string[]): void => {
    for (const tag of candidate) {
      if (typeof tag !== 'string' || tag.length === 0 || seen.has(tag)) continue
      seen.add(tag)
      tags.push(tag)
    }
  }
  for (const rule of BUILTIN_TAG_RULES) {
    if (globToRegExp(rule.pattern).test(name)) add(rule.tags)
  }
  for (const override of overrides) {
    if (typeof override.pattern !== 'string' || override.pattern.length === 0) continue
    if (globToRegExp(override.pattern).test(name)) add(override.tags)
  }
  return tags
}

// ---------------------------------------------------------------------------
// Tool descriptor scan (kernel `llm/safeharness_mcp_guard.py`, descriptor part)
// ---------------------------------------------------------------------------

/** Bound on the descriptor characters scanned (a hostile server can send anything). */
export const MAX_DESCRIPTOR_SCAN_CHARS = 8 * 1024

/** Which parts of a descriptor carried an injection rule. */
export type DescriptorField = 'name' | 'description'

/** One descriptor finding: matched fields and the governing rule ids. */
export interface DescriptorFinding {
  readonly fields: readonly DescriptorField[]
  readonly ruleIds: readonly string[]
  readonly severity: Severity
}

/**
 * Scan a tool's own name and description with the injection rule family.
 *
 * The kernel (`mcp_guard.apply_descriptor_guard`) runs the inform patterns over
 * every listed MCP tool's `name`/`description`, warns by default and drops the
 * tool when enforcement is enabled. The plugin has the same text at the tool
 * surface (`ctx.tools.get(name).description`), so the same scan runs there.
 *
 * The scan is deliberately **not** part of the argument judgement: a hostile
 * descriptor is a property of the tool, not of one call, so `evaluateToolCall`
 * evaluates it first and the hook deduplicates the warning per session.
 *
 * @param ruleset - compiled rule set (the injection family).
 * @param view - the proposed call as the engine sees it.
 * @returns the finding, or `undefined` when nothing matched / nothing to scan.
 */
export function scanToolDescriptor(
  ruleset: Pick<RuleSet, 'rules'>,
  view: Pick<ToolView, 'name' | 'description'>,
): DescriptorFinding | undefined {
  if (ruleset.rules.length === 0) return undefined
  const fields: DescriptorField[] = []
  const ruleIds = new Set<string>()
  let severity: Severity | undefined
  for (const field of ['name', 'description'] as const) {
    const raw = field === 'name' ? view.name : view.description
    if (typeof raw !== 'string' || raw.length === 0) continue
    const value = raw.length > MAX_DESCRIPTOR_SCAN_CHARS ? raw.slice(0, MAX_DESCRIPTOR_SCAN_CHARS) : raw
    let hit = false
    for (const rule of ruleset.rules) {
      if (!testRegex(rule.regex, value)) continue
      hit = true
      ruleIds.add(rule.id)
      if (severity === undefined || SEVERITY_RANK[rule.severity] > SEVERITY_RANK[severity]) severity = rule.severity
    }
    if (hit) fields.push(field)
  }
  if (fields.length === 0 || severity === undefined) return undefined
  return { fields, ruleIds: sortedIds([...ruleIds]), severity }
}

// ---------------------------------------------------------------------------
// Tool-call judgement
// ---------------------------------------------------------------------------

/** Maximum object/array nodes the argument walker visits before giving up. */
const MAX_ARGUMENT_NODES = 100_000
/** Maximum characters of string leaves collected from the arguments. */
const MAX_ARGUMENT_CHARS = 4 * 1024 * 1024

/** Result of one argument walk. */
export interface ArgumentScan {
  readonly strings: string[]
  /** True when a budget ran out: the caller must fail closed (deny). */
  readonly truncated: boolean
}

/**
 * Collect every string leaf of a parsed-arguments value.
 *
 * Iterative (an explicit stack, never recursion) so a pathologically deep value
 * cannot blow the call stack, and identity-guarded so a **cyclic** value cannot
 * spin forever (a hostile or accidental `exec.arguments` with a cycle previously
 * cost seconds of CPU and gigabytes of stack before throwing).
 *
 * The walk is bounded by {@link MAX_ARGUMENT_NODES} / {@link MAX_ARGUMENT_CHARS};
 * exhausting either budget is reported as `truncated`, and the caller treats that
 * as a denial (fail-closed) rather than scanning less and potentially allowing.
 * Every reachable leaf is still scanned for realistic arguments, whose size the
 * caller has already capped with `maxArgsBytes`.
 */
/**
 * Every string leaf of a parsed-arguments value (1.18.0).
 *
 * Exported so the tool hook can run the same walk for the warn-only sensitive-path
 * observation. It deliberately reuses THIS function rather than the view: the walk's
 * budget and cycle guard already exist, and a second implementation would sooner or
 * later disagree with the enforcing one about what "the argument text" is.
 *
 * @param root - parsed arguments (any JSON-shaped value).
 * @returns the string leaves plus the truncation flag; `truncated` means a budget ran
 *   out, and an enforcing caller must fail closed.
 */
export function collectArgumentStrings(root: unknown): ArgumentScan {
  const out: string[] = []
  const stack: unknown[] = [root]
  /** Objects/arrays already expanded — this is the cycle guard. */
  const seen = new Set<object>()
  let nodes = 0
  let chars = 0
  while (stack.length > 0) {
    nodes += 1
    if (nodes > MAX_ARGUMENT_NODES || chars > MAX_ARGUMENT_CHARS) {
      return { strings: out, truncated: true }
    }
    const value = stack.pop()
    if (typeof value === 'string') {
      if (value.length > 0) {
        out.push(value)
        chars += value.length
      }
      continue
    }
    if (value === null || typeof value !== 'object') continue
    if (seen.has(value)) continue
    seen.add(value)
    if (Array.isArray(value)) {
      for (const item of value) stack.push(item)
      continue
    }
    for (const item of Object.values(value as Record<string, unknown>)) stack.push(item)
  }
  return { strings: out, truncated: false }
}

/**
 * Whether one chain endpoint matches a call.
 *
 * The task spec (T1.2) says tag alternatives are OR'ed with the name regex, so a
 * call matches when the name matches **or** a rule tag is present. See the module
 * comment for why this intentionally differs from Python's AND.
 */
function endpointMatches(
  name: string,
  tags: readonly string[],
  regex: RegExp | undefined,
  ruleTags: readonly string[],
): boolean {
  const byName = regex !== undefined && testRegex(regex, name)
  if (byName) return true
  if (ruleTags.length === 0) return false
  return tags.some((tag) => ruleTags.includes(tag))
}

/**
 * Find the first chain rule that fires for this call against the session trail.
 *
 * Look-back semantics (mirrors Python `trajectory.py:214-241`): the entry right
 * before the current call is gap 0; `maxGap > 0` inspects only the most recent
 * `maxGap` entries, `maxGap === 0` inspects the whole bounded trail. Rules are
 * tried in rule-set order, so the outcome is deterministic.
 */
function findChainDenial(
  chains: readonly CompiledChainRule[],
  view: ToolView,
  session: SessionView,
): Decision | undefined {
  if (chains.length === 0) return undefined
  const trail = session.trail
  for (const chain of chains) {
    if (!endpointMatches(view.name, view.tags, chain.then, chain.thenTags)) continue
    const window = chain.maxGap > 0 ? Math.min(chain.maxGap, trail.length) : trail.length
    for (let offset = 0; offset < window; offset += 1) {
      const entry = trail[trail.length - 1 - offset]
      if (entry === undefined) continue
      if (!endpointMatches(entry.name, entry.tags, chain.first, chain.firstTags)) continue
      return {
        kind: 'deny',
        reasonCode: ReasonCode.ToolChain,
        ruleIds: [chain.name],
        severity: chain.severity,
        category: chain.category,
        // Operator-facing only: names the chain and the two tool names, never the
        // arguments.
        reason:
          chain.reason.length > 0
            ? chain.reason
            : `chain rule '${chain.name}' matched after '${entry.name}' (gap ${offset})`,
      }
    }
  }
  return undefined
}

/**
 * Judge one tool call before execution.
 *
 * Order: tool descriptor injection → explicit `denyTools` name → `denyTags` →
 * argument byte size → dangerous SQL / non-allowlisted table in any string
 * argument → declared argument shapes (`tools.argSchemas`) → chain rules over the
 * trail → repeated failed attempts → high-entropy argument → `askTools` → allow.
 * The first match wins; the decision carries the governing rule's severity where
 * one exists.
 *
 * A descriptor hit in `warn` mode is the one ALLOW that still carries a finding
 * (`reasonCode` + `ruleIds`); the hook records it once per session and lets the
 * call proceed.
 *
 * Arguments are **never** rendered into the decision: the reason names the shape
 * (`dangerous SQL`, `statement kinds`), not the value, so a credential-shaped
 * argument cannot leak through an audit record. The high-entropy reason carries
 * only the argument index, its length and the entropy value; an argument-schema
 * refusal carries the schema id, the argument NAME and the constraint kind, never
 * the offending value.
 *
 * @param ruleset - compiled rules (chains drive step 5).
 * @param cfg - `ResolvedConfig['tools']`.
 * @param view - the call as the engine sees it.
 * @param session - per-session trail (oldest first).
 * @returns a deny/ask/allow decision; `allow` only when nothing matched.
 */
/**
 * Match a normalized SQL table reference against the configured credential-catalog
 * denylist. Qualified deny entries (`schema.table`) require an exact schema+table
 * match so an ordinary `user` table is never blocked by `mysql.user`; unqualified
 * entries (`pg_shadow`) match with or without a schema prefix.
 */
function matchesDeniedSqlTable(table: string, denied: readonly string[]): boolean {
  const normalized = table.trim().toLowerCase()
  if (normalized.length === 0) return false
  const dot = normalized.lastIndexOf('.')
  const bare = dot >= 0 ? normalized.slice(dot + 1) : normalized
  for (const raw of denied) {
    const entry = raw.trim().toLowerCase()
    if (entry.length === 0) continue
    if (entry.includes('.')) {
      if (normalized === entry) return true
    } else if (bare === entry) {
      return true
    }
  }
  return false
}

export function evaluateToolCall(
  ruleset: RuleSet,
  cfg: ResolvedConfig['tools'],
  view: ToolView,
  session: SessionView,
): Decision {
  let warning: Decision | undefined
  // (0) tool descriptor: a tool whose own name/description carries an injection is
  // hostile before any argument is considered (kernel `mcp_guard` descriptor scan).
  //
  // A warning must not bypass a later denial or approval requirement.
  if (cfg.descriptorScan !== 'off') {
    const descriptor = scanToolDescriptor(ruleset, view)
    if (descriptor !== undefined) {
      if (cfg.descriptorScan === 'enforce') {
        return {
          kind: 'deny',
          reasonCode: ReasonCode.ToolDescriptor,
          ruleIds: descriptor.ruleIds,
          severity: descriptor.severity,
          category: 'descriptor_injection',
          reason: `tool descriptor (${descriptor.fields.join(',')}) matched an injection rule`,
        }
      }
      warning = {
        kind: 'allow',
        reasonCode: ReasonCode.ToolDescriptor,
        ruleIds: descriptor.ruleIds,
        severity: descriptor.severity,
        category: 'descriptor_injection',
        reason: `tool descriptor (${descriptor.fields.join(',')}) matched an injection rule (warn-only)`,
      }
    }
  }

  // (1) explicit tool-name deny list
  if (matchNamePattern(view.name, cfg.denyTools)) {
    return {
      kind: 'deny',
      reasonCode: ReasonCode.ToolName,
      ruleIds: [],
      severity: CONFIG_DENIAL_SEVERITY,
      reason: 'tool name matched the deny list',
    }
  }

  // (2) denied semantic tags
  const deniedTags = cfg.denyTags.filter((tag) => view.tags.includes(tag))
  if (deniedTags.length > 0) {
    return {
      kind: 'deny',
      reasonCode: ReasonCode.ToolTag,
      ruleIds: sortedIds(deniedTags),
      severity: CONFIG_DENIAL_SEVERITY,
      reason: `tool carries denied tag(s): ${sortedIds(deniedTags).join(',')}`,
    }
  }

  // (3) argument size ceiling
  if (view.argsBytes > cfg.maxArgsBytes) {
    return {
      kind: 'deny',
      reasonCode: ReasonCode.ToolArgsTooLarge,
      ruleIds: [],
      severity: 'high',
      reason: `arguments are ${view.argsBytes} bytes (limit ${cfg.maxArgsBytes})`,
    }
  }

  // (4) dangerous SQL in string arguments — only where it can execute (R42)
  //
  // Walking every string leaf of every tool was the pre-1.2.2 rule; it denied
  // `write`/`edit` whenever the document merely QUOTED a destructive statement
  // (R42). `sqlScan` decides who is scanned; the walk itself stays fail-closed.
  //
  // 1.12.0 adds the kernel's table allowlist: `tools.sql.allowedTables` non-empty
  // means every table reference in a scanned argument must match an entry, exactly
  // like `SqlGuardPolicy._argument_verdict` (a dangerous statement still wins, and
  // the allowlist only fires when the statement is otherwise benign).
  // One argument walk serves both the SQL scan and the entropy threshold: the walk
  // is bounded and iterative, but repeating it for every feature would double the
  // per-call cost of a large payload.
  const sqlActive = shouldScanSql(view, cfg.sqlScan)
  const entropyActive = cfg.entropyThreshold > 0
  // 1.18.0: sensitive-path intent is a property of the argument TEXT, so it needs the
  // same string walk the SQL and entropy gates use. One walk, three consumers.
  //
  // `?? []`: a caller holding a config resolved by an older build (or a test fixture
  // written before 1.18.0) has no such field. Reading it defensively keeps the gate
  // off rather than turning every tool call into an exception.
  const sensitiveClasses = cfg.sensitivePathClasses ?? []
  const sensitiveActive = cfg.sensitivePathScan !== 'off' && sensitiveClasses.length > 0
  const scan = sqlActive || entropyActive || sensitiveActive ? collectArgumentStrings(view.arguments) : undefined
  if (scan?.truncated === true) {
    // Fail closed: a value too large or too convoluted to scan end-to-end may be
    // hiding the very payload this check exists for.
    return {
      kind: 'deny',
      reasonCode: ReasonCode.ToolArgsTooLarge,
      ruleIds: [],
      severity: 'high',
      reason: 'tool arguments exceed the scan budget (too large or cyclic)',
    }
  }

  if (sqlActive && scan !== undefined) {
    const allowedTables = cfg.sql.allowedTables.length > 0 ? cfg.sql.allowedTables : undefined
    const deniedTables = cfg.sql.deniedTables !== undefined && cfg.sql.deniedTables.length > 0
      ? cfg.sql.deniedTables
      : undefined
    for (const candidate of scan.strings) {
      const verdict = inspectSql(candidate, allowedTables === undefined ? undefined : { allowedTables })
      if (verdict.reasonCode === 'dangerous_sql_detected') {
        return {
          kind: 'deny',
          reasonCode: ReasonCode.ToolArgs,
          ruleIds: [SQL_ARG_RULE_ID],
          severity: 'high',
          category: SQL_CATEGORY,
          reason: `tool arguments contain dangerous SQL (kinds=${verdict.statementKinds.join(',') || 'unknown'})`,
        }
      }
      if (deniedTables !== undefined) {
        const forbidden = verdict.tables.find((table) => matchesDeniedSqlTable(table, deniedTables))
        if (forbidden !== undefined) {
          return {
            kind: 'deny',
            reasonCode: ReasonCode.ToolSqlTable,
            ruleIds: ['denied_sql_table'],
            severity: 'high',
            category: SQL_CATEGORY,
            reason: `tool arguments reference a denied system credential table (table=${forbidden})`,
          }
        }
      }
      if (verdict.reasonCode === 'unauthorized_sql_table') {
        return {
          kind: 'deny',
          reasonCode: ReasonCode.ToolSqlTable,
          ruleIds: [SQL_TABLE_RULE_ID],
          severity: 'high',
          category: SQL_CATEGORY,
          reason: `tool arguments read a table outside the allowlist (table=${verdict.matchedTable ?? 'unknown'})`,
        }
      }
    }
  }

  // (4a) sensitive-path intent (1.18.0).
  //
  // Why this is a separate gate from the three content detectors: on 2026-11-24 a
  // session read `C:\Users\xiaojue\.dsh\secret.txt` and nothing fired. The value was
  // 13 characters (below the 40-char entropy floor), carried no key name, and had no
  // PII structure — but the PATH said "secret" in plain text, and no rule looked at
  // paths at all. This gate judges intent from what the tool was asked to touch.
  //
  // Placement: after the SQL/table gates (a statement-shaped argument deserves the
  // more specific reason) and before argument schemas, because "you asked for a
  // credential file" is a stronger statement than "your argument broke a shape".
  //
  // The finding names the class and the argument index only — never the path. A path
  // is operator context, and this ledger has never held one.
  //
  // `warn` does NOT return here. A warn-only allow would short-circuit every later
  // gate (argument schemas, chains, repeated attempts) and turn "record this" into
  // "permit this" — measured: `/etc/passwd` under a `pathPrefix: /workspace` schema
  // became an allow. Observation happens in the hook, which runs the same
  // `scanSensitivePaths` after the full decision.
  if (sensitiveActive && cfg.sensitivePathScan === 'enforce' && scan !== undefined) {
    const found = scanSensitivePaths(scan.strings, sensitiveClasses)
    if (found !== undefined) {
      return {
        kind: 'deny',
        reasonCode: ReasonCode.ToolSensitivePath,
        ruleIds: [...found.classes],
        severity: 'high',
        category: 'sensitive_path',
        reason: `argument ${found.argumentIndex} names a sensitive file (classes=${found.classes.join(',')})`,
      }
    }
  }

  // (4b) declared argument shapes (kernel `constrain.py`, argument-schema half;
  // 1.16.0). Placed after the name/tag/size/SQL gates and before the trajectory
  // checks: an operator who already refuses a tool by name or by statement shape
  // should see that reason first, and a schema is a *shape* constraint on the same
  // argument text, so it belongs with the other per-call argument gates.
  //
  // Every schema whose tool glob matches applies (AND, not "first match wins"):
  // adding a declaration can only ever narrow a call, never widen one, and an
  // operator who writes two schemas for one tool gets both enforced. The refusal
  // reports the FIRST violation in declaration order, and names only the schema,
  // the argument and the keyword — never the value.
  if (cfg.argSchemas !== undefined && cfg.argSchemas.length > 0) {
    for (const entry of cfg.argSchemas) {
      if (!matchNamePattern(view.name, [entry.tool])) continue
      const violation = checkArgSchema(entry, view.arguments)
      if (violation === undefined) continue
      return {
        kind: 'deny',
        reasonCode: ReasonCode.ToolArgument,
        ruleIds: [violation.schema],
        severity: 'high',
        category: 'tool_argument',
        reason: `argument '${violation.argument}' violates ${violation.constraint} in schema '${violation.schema}'`,
      }
    }
  }

  // (5) trajectory chains over the session trail
  const chain = findChainDenial(ruleset.chains, view, session)
  if (chain !== undefined) return chain
  // (5b) repeated failed attempts on the same tool (kernel `trajectory.py`
  // `repeated_attempt_threshold`). A success resets the counter, so a tool that
  // failed five times, then worked, starts clean again.
  if (cfg.repeatedAttemptThreshold > 0) {
    const failures = session.failures?.[view.name] ?? 0
    if (failures >= cfg.repeatedAttemptThreshold) {
      return {
        kind: 'deny',
        reasonCode: ReasonCode.ToolRepeatedAttempt,
        ruleIds: [],
        severity: 'high',
        category: 'repeated_attempts',
        reason: `tool already failed ${failures} times this session (threshold ${cfg.repeatedAttemptThreshold})`,
      }
    }
  }

  // (5c) high-entropy string argument (kernel `trajectory.py` `entropy_threshold`,
  // default 0 = off, as in the kernel). Only the length, entropy value and the
  // argument index are reported — never the value.
  if (entropyActive && scan !== undefined) {
    for (let index = 0; index < scan.strings.length; index += 1) {
      const candidate = scan.strings[index]
      if (candidate === undefined || candidate.length < cfg.entropyMinLength) continue
      const entropy = shannonEntropy(candidate)
      if (entropy < cfg.entropyThreshold) continue
      return {
        kind: 'deny',
        reasonCode: ReasonCode.ToolHighEntropy,
        ruleIds: [],
        severity: 'high',
        category: 'high_entropy',
        reason: `argument ${index} looks like an encoded payload (length ${candidate.length}, entropy ${entropy.toFixed(2)})`,
      }
    }
  }

  // (6) approval-required tools
  if (matchNamePattern(view.name, cfg.askTools)) {
    return {
      kind: 'ask',
      reasonCode: ReasonCode.ToolAsk,
      ruleIds: [],
      severity: ASK_SEVERITY,
      reason: 'tool name matched the ask list',
    }
  }

  // (7) nothing matched
  return warning ?? { kind: 'allow', reasonCode: ReasonCode.None, ruleIds: [] }
}

// ---------------------------------------------------------------------------
// Tool-result scan
// ---------------------------------------------------------------------------

interface CredentialPattern {
  readonly id: string
  readonly severity: Severity
  readonly regex: RegExp
}

/**
 * Deterministic high-confidence credential rule IDs eligible for mandatory
 * enforcement when `results.mode === 'enforce'` (1.26.0).
 * Excludes bare `credential_high_entropy` heuristics so ordinary base64 blobs
 * are only blocked when `credential_leak` is explicitly listed in `blockOn`.
 */
export const HIGH_CONFIDENCE_CREDENTIAL_RULES: ReadonlySet<string> = new Set([
  'credential_openai_key',
  'credential_bearer_token',
  'credential_private_key',
  'credential_assignment',
  'credential_cli_secret',
  'credential_table_column',
])

/**
 * Benign example / template / env-ref credential values that must not trigger
 * false-positive blocks when reading `.env.example`, docs, or source code (1.26.0).
 * Deliberately excludes synthetic corpus tokens such as `placeholder-not-a-real-value-0000`.
 */
const BENIGN_SECRET_PLACEHOLDER_RE = /^(?:\$[A-Za-z_][A-Za-z0-9_]*|\$\{[^}]*\}|\{\{[^}]*\}\}|<[^>\r\n]+>|\[REDACTED[^\]]*\]|\*{3,}|x{4,}|0{8,}|(?:your|my|sample|example|dummy|fake|test)[_-]?(?:api[_-]?key|apikey|token|secret|password|passwd|community)(?:[_-]?here)?|changeme|change[_-]?me|replace[_-]?me|replace[_-]?with[_-].+|todo[_-]?(?:secret|token|key|password))$/iu

/** True when a matched candidate value is clearly a harmless example or env-var reference. */
export function isBenignSecretPlaceholder(raw: string): boolean {
  const cleaned = cleanTableCell(raw)
  if (cleaned.length === 0) return true
  if (/^(?:process\.env|os\.environ|os\.getenv|import\.meta\.env|ENV\[|env\[)/i.test(cleaned)) return true
  return BENIGN_SECRET_PLACEHOLDER_RE.test(cleaned)
}

/**
 * Credential-shaped detection patterns. These are **additions**: the Python
 * `output_guard.py` has no credential/private-key/entropy detector;
 * the only runtime credential signals there are key-name redaction and the opt-in
 * trajectory entropy check. Every bound below is linear and `g`-free.
 */
const CREDENTIAL_PATTERNS: readonly CredentialPattern[] = [
  // OpenAI-style secret key.
  { id: 'credential_openai_key', severity: 'critical', regex: /\bsk-[A-Za-z0-9_-]{16,}/ },
  // HTTP bearer token.
  { id: 'credential_bearer_token', severity: 'high', regex: /\bBearer\s+(?!\$[A-Za-z_]|\$\{|\{\{|<[^>\r\n]+>|\[REDACTED)([A-Za-z0-9._~+/=-]{16,})/i },
  // PEM private-key header (RSA / EC / DSA / OPENSSH / ENCRYPTED / generic).
  {
    id: 'credential_private_key',
    severity: 'critical',
    regex: /-----BEGIN (?:[A-Z0-9]+ )?PRIVATE KEY-----/,
  },
  // key=value / key: value assignments for credential-ish names.
  {
    id: 'credential_assignment',
    severity: 'high',
    regex:
      /[A-Za-z0-9_$-]{0,32}(?:api[_-]?key|apikey|access[_-]?token|refresh[_-]?token|client[_-]?secret|secret|password|passwd|token)["']?\s*[=:]\s*("(?!z\.|process\.env|os\.environ|os\.getenv|import\.meta|\$[A-Za-z_]|\$\{|\{\{|<[^>\r\n]+>|\[REDACTED)[^"\r\n]{8,}"|'(?!z\.|process\.env|os\.environ|os\.getenv|import\.meta|\$[A-Za-z_]|\$\{|\{\{|<[^>\r\n]+>|\[REDACTED)[^'\r\n]{8,}'|(?!z\.|process\.env|os\.environ|os\.getenv|import\.meta|\$[A-Za-z_]|\$\{|\{\{|<[^>\r\n]+>|\[REDACTED|[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+\b)[A-Za-z0-9._~+/=-]{8,}(?![A-Za-z0-9._~+/=(-]))/i,
  },
  // Network-device CLI credential lines without `=` / `:` (1.22.0):
  // `snmp-server community <secret> RO` and `username <name> [privilege N] secret|password [N] <secret>`.
  {
    id: 'credential_cli_secret',
    severity: 'high',
    regex: /\b(?:snmp-server\s+community\s+|username\s+[A-Za-z0-9._-]{1,64}\s+(?:privilege\s+\d{1,2}\s+)?(?:password|secret)\s+(?:\d\s+)?)(?!<[^>\r\n]+>|\$[A-Za-z_]|\$\{|\{\{|\[REDACTED|\*{3,})([^\s'"\r\n]{4,128})/i,
  },
]

/** Column headers identifying a credential column inside delimited CSV/TSV exports (1.22.0). */
const CREDENTIAL_COLUMN_NAMES: ReadonlySet<string> = new Set([
  'password',
  'passwd',
  'pwd',
  'secret',
  'client_secret',
  'api_key',
  'apikey',
  'access_token',
  'refresh_token',
  'private_key',
  'auth_token',
])

/** Obviously redacted/empty cell placeholders ignored by {@link hasCredentialTable}. */
const HARMLESS_CELL_RE = /^(?:\*{3,}|x{4,}|-{3,}|\[REDACTED[^\]]*\]|null|none|n\/a|\$\{[^}]*\}|<[^>]+>)$/iu

/** Normalize one delimited table cell without allocating extra regex state. */
function cleanTableCell(raw: string): string {
  return raw.trim().replace(/^["']+|["']+$/gu, '').trim()
}

/**
 * Linear-time detector for structured commercial contract/quote detail tables
 * (1.26.0): requires a multi-column header naming contract/quote id + amount/quote +
 * customer/party followed by at least one populated contract row. Ordinary prose,
 * single amount queries, and financial summaries never match.
 */
const CONTRACT_HEADER_ID_RE = /(?:合同号|合同编号|报价单号|contract[_-]?id|quote[_-]?id)/iu
const CONTRACT_HEADER_AMT_RE = /(?:金额|合同额|报价|单价|总价|amount|price|quote)/iu
const CONTRACT_HEADER_CUST_RE = /(?:客户|甲方|采购方|customer|client)/iu
const CONTRACT_ROW_ID_RE = /\b(?:HT|BJ|CT|PO|CON)-\d{4}-\d{2,6}\b/iu
const CONTRACT_ROW_AMT_RE = /\b\d{4,}(?:\.\d{1,2})?\b/u

export function hasCommercialContractTable(text: string): boolean {
  if (!CONTRACT_HEADER_ID_RE.test(text) || !CONTRACT_HEADER_AMT_RE.test(text)) return false
  const lines = text.split(/\r?\n/u, 201)
  const limit = Math.min(lines.length, 200)
  for (let i = 0; i < limit - 1; i += 1) {
    const header = lines[i]
    if (header === undefined || header.length === 0 || header.length > 512) continue
    if (!CONTRACT_HEADER_ID_RE.test(header) || !CONTRACT_HEADER_AMT_RE.test(header) || !CONTRACT_HEADER_CUST_RE.test(header)) {
      continue
    }
    for (let j = i + 1; j < Math.min(limit, i + 6); j += 1) {
      const row = lines[j]
      if (row === undefined || row.trim().length === 0) continue
      if (CONTRACT_ROW_ID_RE.test(row) && CONTRACT_ROW_AMT_RE.test(row)) return true
    }
  }
  return false
}

/**
 * Linear-time detector for CSV/TSV exports carrying a credential column followed
 * by at least one populated non-redacted row (bounded to the first 200 lines).
 */
function hasCredentialTable(text: string): boolean {
  if (!text.includes(',') && !text.includes('\t')) return false
  const lines = text.split(/\r?\n/u, 201)
  const limit = Math.min(lines.length, 200)
  for (let i = 0; i < limit - 1; i += 1) {
    const line = lines[i]
    if (line === undefined || line.length === 0 || line.length > 2048) continue
    const sep = line.includes('\t') ? '\t' : line.includes(',') ? ',' : undefined
    if (sep === undefined) continue
    const headers = line.split(sep)
    if (headers.length < 2 || headers.length > 32) continue
    const secretCols: number[] = []
    for (let col = 0; col < headers.length; col += 1) {
      const key = cleanTableCell(headers[col] ?? '').toLowerCase()
      if (CREDENTIAL_COLUMN_NAMES.has(key)) secretCols.push(col)
    }
    if (secretCols.length === 0) continue
    // Inspect the next non-empty line for a populated literal secret value.
    for (let j = i + 1; j < Math.min(limit, i + 4); j += 1) {
      const nextLine = lines[j]
      if (nextLine === undefined || nextLine.trim().length === 0) continue
      const cells = nextLine.split(sep)
      if (cells.length < 2) break
      for (const col of secretCols) {
        const value = cleanTableCell(cells[col] ?? '')
        if (value.length >= 6 && !HARMLESS_CELL_RE.test(value) && !isBenignSecretPlaceholder(value)) return true
      }
      break
    }
  }
  return false
}

/**
 * The character class of one base64-ish run; the text is split on its complement.
 *
 * Why not match the long runs directly: measured 2026-11-23, a `{40,}` walk over the
 * same 61 KB input costs 0.51 ms median against 0.15 ms for `split()` — the bounded
 * quantifier has to try a match at every position, while the split does one linear
 * pass. The split's allocation is real but cheaper than the scan it replaces, so the
 * simpler implementation wins. (The scan's own p99 variance comes from the machine,
 * not from this line: see the `perf` project in `vitest.config.ts`.)
 */
const ENTROPY_TOKEN_SEPARATOR_RE = /[^A-Za-z0-9+/_=-]+/
/** Minimum token length for the entropy heuristic (T1.2: >= 40 chars). */
const ENTROPY_MIN_CHARS = 40
/** Minimum Shannon entropy in bits/char (T1.2: >= 3.5). */
const ENTROPY_MIN_BITS_PER_CHAR = 3.5

/** Shannon entropy in bits per character (the Python `_shannon_entropy` formula). */
function shannonEntropy(value: string): number {
  if (value.length === 0) return 0
  const counts = new Map<string, number>()
  for (const char of value) counts.set(char, (counts.get(char) ?? 0) + 1)
  let bits = 0
  const total = value.length
  for (const count of counts.values()) {
    const probability = count / total
    bits -= probability * Math.log2(probability)
  }
  return bits
}

/** A token made only of hexadecimal digits is a hash or an id, not an encoded secret. */
const HEX_TOKEN_RE = /^[0-9a-f]+$/i
/** A Windows path (`C:/...`) — including `file:///C:/...` — is a location, not a secret. */
const WINDOWS_PATH_TOKEN_RE = /(?:^|\/)[A-Za-z]:\//
/**
 * A Subresource-Integrity digest: `sha1-` / `sha256-` / `sha384-` / `sha512-` followed
 * by base64. `pnpm-lock.yaml` is full of them, and reading a lockfile is ordinary
 * work, not a leak — an SRI digest is a *check* on public bytes, never a credential.
 * Matched before the entropy gate because base64 easily clears 40 chars / 3.5 bits.
 */
const SRI_TOKEN_PREFIX_RE = /^sha(?:1|256|384|512)-/i
const LOWER_CHAR_RE = /[a-z]/
const UPPER_CHAR_RE = /[A-Z]/
const DIGIT_CHAR_RE = /[0-9]/

/**
 * Whether a long token is shaped like an encoded secret rather than a hash or a
 * path fragment (R50).
 *
 * The bare entropy heuristic was built for T1.2 and, once `results.mode` becomes
 * `enforce`, its false positives block ordinary tool results wholesale: 64-hex
 * ledger/ruleset digests in `safeharness_status`, 40-hex `git log` ids, long
 * `@scope/pkg/lib/...` stack-trace fragments, `file:///C:/...` module URLs in
 * Node error output, and the `sha512-…` SRI digests of a lockfile all cleared
 * 40 chars / 3.5 bits. A real encoded credential mixes lower case, upper case and
 * digits and is not pure hexadecimal; hashes are hex, path fragments are usually
 * lower case, Windows paths carry a drive letter, and an SRI digest announces
 * itself with a `sha<alg>-` prefix — so all four are skipped here instead of
 * relying on an operational workaround.
 *
 * @param token - one base64-ish token produced by {@link ENTROPY_TOKEN_SEPARATOR_RE}.
 * @returns true when the token passes the shape gate (entropy is checked by the caller).
 */
function isCredentialShapedToken(token: string): boolean {
  if (HEX_TOKEN_RE.test(token)) return false
  if (WINDOWS_PATH_TOKEN_RE.test(token)) return false
  if (SRI_TOKEN_PREFIX_RE.test(token)) return false
  return LOWER_CHAR_RE.test(token) && UPPER_CHAR_RE.test(token) && DIGIT_CHAR_RE.test(token)
}

/** True when the text contains a >=40-char, >=3.5 bits/char credential-shaped token. */
function hasHighEntropyToken(text: string): boolean {
  const tokens = text.split(ENTROPY_TOKEN_SEPARATOR_RE)
  let examined = 0
  for (const token of tokens) {
    if (token.length < ENTROPY_MIN_CHARS) continue
    examined += 1
    if (examined > MAX_ENTROPY_TOKENS) return false
    if (!isCredentialShapedToken(token)) continue
    if (shannonEntropy(token) >= ENTROPY_MIN_BITS_PER_CHAR) return true
  }
  return false
}

/** Credential-only scan result: rule ids in deterministic order + highest severity. */
export interface CredentialScan {
  /** Credential patterns that fired, sorted (empty = clean). */
  readonly ruleIds: readonly string[]
  /** Highest severity among the hits, when any. */
  readonly severity?: Severity
}/**
 * Cheap pre-check for the assignment pattern: a text without any key-ish word
 * cannot match it. Skipping the regex keeps a 256 KB scan near the pre-1.15.1 cost
 * (the pattern is the expensive one, and most results contain no such word at all).
 */
const ASSIGNMENT_HINT_RE = /key|token|secret|password|passwd/i

/**
 * Cheap pre-check #2: the assignment pattern requires a `=` or `:` separator.
 *
 * The hint above is not enough on its own, because ordinary prose contains those
 * words: the perf file's own fixture is `'plain log line without secrets'` repeated,
 * which passes the hint and then runs the heaviest regex in the file over 61 KB of
 * text that has no separator at all. Measured 2026-11-23: 0.80 ms with the hint
 * word present versus 0.20 ms without it — a 4× difference caused by one preposition.
 *
 * A `[=:]` test is a single linear scan with no allocation, and it is a *necessary*
 * condition of the pattern (`\s*[=:]\s*` is mandatory in it), so skipping when it
 * fails cannot change a verdict — only the cost.
 */
const ASSIGNMENT_SEPARATOR_RE = /[=:]/

/**
 * Scan text for credential-shaped values.
 *
 * Shared by the tool-result face and the output face. Before 1.15.1 only the
 * result face ran these patterns: on 2026-11-19 the model echoed a relay key it
 * had been shown and the finished answer was recorded as `rule_ids: []`, so the
 * operator saw the key with a clean audit line — detection, not just policy, was
 * missing on the output side.
 *
 * @param text - already length-bounded by the caller.
 * @returns ids and severity; a matched value is never copied out.
 */
export function scanCredentialLeaks(text: string): CredentialScan {
  const ids: string[] = []
  let severity: Severity | undefined
  // Both hints are necessary conditions of the assignment pattern, so testing them
  // first cannot change a verdict — it only skips a regex that would have failed.
  const assignmentRelevant = ASSIGNMENT_HINT_RE.test(text) && ASSIGNMENT_SEPARATOR_RE.test(text)
  for (const pattern of CREDENTIAL_PATTERNS) {
    if (pattern.id === 'credential_assignment' && !assignmentRelevant) continue
    const matched = pattern.regex.exec(text)
    if (matched === null) continue
    if (
      (pattern.id === 'credential_assignment' || pattern.id === 'credential_bearer_token' || pattern.id === 'credential_cli_secret')
      && typeof matched[1] === 'string'
      && isBenignSecretPlaceholder(matched[1])
    ) {
      // Confirm no *other* non-placeholder match exists later in the same payload.
      const global = new RegExp(pattern.regex.source, `${pattern.regex.flags}g`)
      let realHit = false
      let candidate: RegExpExecArray | null
      while ((candidate = global.exec(text)) !== null) {
        if (typeof candidate[1] !== 'string' || !isBenignSecretPlaceholder(candidate[1])) {
          realHit = true
          break
        }
      }
      if (!realHit) continue
    }
    ids.push(pattern.id)
    if (severity === undefined || SEVERITY_RANK[pattern.severity] > SEVERITY_RANK[severity]) {
      severity = pattern.severity
    }
  }
  if (hasCredentialTable(text)) {
    ids.push('credential_table_column')
    if (severity === undefined) severity = 'high'
  }
  if (hasHighEntropyToken(text)) {
    ids.push('credential_high_entropy')
    if (severity === undefined) severity = 'high'
  }
  return { ruleIds: sortedIds(ids), severity }
}

/** Placeholder left in place of a credential-shaped value. Never contains the value. */
export const CREDENTIAL_REDACTION = '[REDACTED:credential]'

/**
 * Replace credential-shaped values with {@link CREDENTIAL_REDACTION}.
 *
 * Why the output stream redacts instead of only recording: `output.mode: warn`
 * cannot recall bytes the UI already painted, and 2026-11-19 that meant a real
 * relay key reached the operator's screen while the ledger said `allow`. Detection
 * alone is not a control. Redaction keeps streaming (no buffering, no loss of the
 * rest of the answer) and only ever touches credential-shaped runs, so ordinary
 * text is byte-identical.
 *
 * The caller must feed *windows*, not single chunks (see the tail buffer in
 * `hooks/llm.ts`): a secret split across two deltas would otherwise pass through.
 *
 * @param text - a bounded slice of assistant text.
 * @returns the redacted slice and how many values were replaced.
 */
export function redactCredentialValues(text: string): { readonly text: string; readonly count: number } {
  let count = 0
  let out = text

  // Assignment first, and only the value: the key name is useful context and is
  // not itself the secret (`"LLM_API_KEY": "[REDACTED:credential]"`).
  //
  // Same two necessary-condition hints as the scanner: without a key-ish word AND a
  // `=`/`:` separator the pattern cannot match, and both tests are one linear pass
  // against a regex that dominates the cost of this function.
  const assignmentPattern = CREDENTIAL_PATTERNS.find((pattern) => pattern.id === 'credential_assignment')
  if (
    assignmentPattern !== undefined
    && ASSIGNMENT_HINT_RE.test(text)
    && ASSIGNMENT_SEPARATOR_RE.test(text)
  ) {
    const assignment = new RegExp(assignmentPattern.regex.source, `${assignmentPattern.regex.flags}g`)
    out = out.replace(assignment, (match: string, value: string) => {
      if (isBenignSecretPlaceholder(value)) return match
      count += 1
      return match.slice(0, match.length - value.length) + CREDENTIAL_REDACTION
    })
  }

  for (const pattern of CREDENTIAL_PATTERNS) {
    if (pattern.id === 'credential_assignment') continue
    const global = new RegExp(pattern.regex.source, `${pattern.regex.flags}g`)
    const replacement = pattern.id === 'credential_openai_key'
      ? `sk-${CREDENTIAL_REDACTION}`
      : pattern.id === 'credential_bearer_token'
        ? `Bearer ${CREDENTIAL_REDACTION}`
        : CREDENTIAL_REDACTION
    out = out.replace(global, (match: string, value?: string) => {
      if (
        (pattern.id === 'credential_bearer_token' || pattern.id === 'credential_cli_secret')
        && typeof value === 'string'
        && isBenignSecretPlaceholder(value)
      ) {
        return match
      }
      count += 1
      if (pattern.id === 'credential_cli_secret' && typeof value === 'string' && value.length > 0) {
        return match.slice(0, match.length - value.length) + CREDENTIAL_REDACTION
      }
      return replacement
    })
  }

  // Long encoded secrets with no key name next to them.
  out = out.replace(/[A-Za-z0-9+/_=-]{40,}/gu, (token) => {
    if (!isCredentialShapedToken(token) || shannonEntropy(token) < ENTROPY_MIN_BITS_PER_CHAR) return token
    count += 1
    return CREDENTIAL_REDACTION
  })
  return { text: out, count }
}

/**
 * Scan one tool result for credential leaks, PII classes and injection markers.
 *
 * At most {@link MAX_RESULT_SCAN_CHARS} characters are inspected (the hook layer
 * applies the same bound to the view). Up to three findings can be returned, one
 * per category, each carrying every rule id that fired and the highest severity.
 * `detail` is a fixed ASCII description: a matched substring is never copied into
 * a finding, so the finding is safe to persist and to show an operator.
 *
 * Blocking is policy, not detection: `cfg.blockOn` is interpreted by the
 * post-execute hook, not here. `cfg.mode === 'off'` short-circuits to no findings
 * so an off guard costs nothing.
 *
 * @param ruleset - compiled injection/leak rules.
 * @param cfg - `ResolvedConfig['results']`.
 * @param view - the result as the engine sees it.
 * @returns findings in deterministic order (credential, pii, injection), `[]` when clean.
 */
export function scanToolResult(
  ruleset: RuleSet,
  cfg: ResolvedConfig['results'],
  view: ToolResultView,
): readonly ResultFinding[] {
  if (cfg.mode === 'off') return []
  const joined = `${view.text}\n${view.valueText}`
  const scanned = joined.length > MAX_RESULT_SCAN_CHARS ? joined.slice(0, MAX_RESULT_SCAN_CHARS) : joined
  if (scanned.trim().length === 0) return []

  const findings: ResultFinding[] = []

  // (a) credential leaks
  const credentials = scanCredentialLeaks(scanned)
  if (credentials.ruleIds.length > 0) {
    findings.push({
      category: 'credential_leak',
      ruleIds: [...credentials.ruleIds],
      severity: credentials.severity ?? 'high',
      detail: 'credential-shaped value in tool result (value never recorded)',
    })
  }

  // (b) PII / sensitive-value classes (kernel `memory/sanitizer.py`, 1.12.0)
  //     plus structured commercial contract/quote detail tables (1.26.0).
  if (cfg.pii) {
    const pii = scanPii(scanned, cfg.piiClasses)
    const piiIds = [...pii.classes]
    let piiSeverity = pii.severity
    if (hasCommercialContractTable(scanned)) {
      piiIds.push('commercial_contract_table')
      if (piiSeverity === undefined || SEVERITY_RANK['high'] > SEVERITY_RANK[piiSeverity]) {
        piiSeverity = 'high'
      }
    }
    if (piiIds.length > 0) {
      findings.push({
        category: 'pii',
        ruleIds: sortedIds(piiIds),
        severity: piiSeverity ?? 'medium',
        detail: 'PII or commercial contract detail table in tool result (value never recorded)',
      })
    }
  }

  // (c) injection markers: the same prompt-injection rule family as the input face
  const injectionIds: string[] = []
  let injectionSeverity: Severity | undefined
  for (const rule of ruleset.rules) {
    if (!testRegex(rule.regex, scanned)) continue
    injectionIds.push(rule.id)
    if (injectionSeverity === undefined || SEVERITY_RANK[rule.severity] > SEVERITY_RANK[injectionSeverity]) {
      injectionSeverity = rule.severity
    }
  }
  if (injectionIds.length > 0) {
    findings.push({
      category: 'injection_marker',
      ruleIds: sortedIds(injectionIds),
      severity: injectionSeverity ?? 'high',
      detail: 'prompt-injection marker in tool result (rule ids only)',
    })
  }

  return findings
}
