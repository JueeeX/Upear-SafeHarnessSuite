/**
 * Tool surface: `tools/pre-execute` (async, deny/ask), `ctx.tools.guard` (sync
 * last line), `tools/post-execute` (result scan/block) and `tools/result`
 * (read-only observation). See §6.5 and Appendix A.
 *
 * Ordering is load-bearing: pre-execute may reorder decisions, the guard can only
 * make a call strictly less permitted, and a later listener can never turn a
 * guard denial back into an allow. `tools/result` performs no judgement at all.
 * @module
 */
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type {
  PostToolDecision,
  PreToolDecision,
  ToolExecution,
  ToolExecutionResult,
} from '@deepseek-ai/dsh-tools'
import type { Runtime } from '../runtime.js'
import { foundSomething, RESULT_BLOCK_TEXT, TOOL_DENIAL_TEXT } from '../runtime.js'
import type { ContentBlock, UserMessage } from '@deepseek-ai/dsh-llm'
import { contentDigest } from '../util/hash.js'
import { checkArgSchema } from '../engine/argschema.js'
import { ReasonCode } from '../engine/types.js'
import type { ResultFinding, Severity } from '../engine/types.js'
import { collectArgumentStrings, matchNamePattern, MAX_RESULT_SCAN_CHARS, scanToolDescriptor, shouldScanSql } from '../engine/tool.js'
import { DEFAULT_SENSITIVE_PATH_CLASSES, scanSensitivePaths, type SensitivePathClass } from '../engine/sensitive-path.js'
import { extractLocalScriptPaths, inspectScriptSource, inspectShellCommand, isShellTool } from '../engine/shell.js'
import { inspectSql } from '../engine/sql.js'
import { createResultJudge } from '../judge/result.js'
import { judgeLedgerMetrics, withJudgeCache, type JudgeResult } from '../judge/client.js'
import { formatJudgeRoute } from '../judge/health.js'
import { resolveResultDecision } from '../judge/policy.js'
import { judgeCallOf } from './llm.js'
import { agentIdOf, argsByteLength, blocksText, callIdOf, sessionCreatedAtOf, sessionIdOf, sessionTitleOf, sessionWorkspaceOf, toolResultViewOf, toolViewOf } from './context.js'
import { observeSessionApproval, observeSessionSandbox } from './sandbox.js'
import { bindingsFor } from './approval-bindings.js'
import { nocOperation, type NocOperation, type NocPermit, type NocSession } from '../engine/noc.js'

/** Maximum workspace-local script file size inspected statically before execution (64 KiB). */
const MAX_SCRIPT_PRECHECK_BYTES = 64 * 1024

/** The feedback block a blocked result is replaced with (never the value). */
const BLOCK_FEEDBACK: ContentBlock[] = [{ type: 'text', text: RESULT_BLOCK_TEXT }]

/** True when `candidatePath` is strictly contained within `rootDir` (no `..` escape). */
function isInsideDirectory(rootDir: string, candidatePath: string): boolean {
  const normRoot = resolve(rootDir)
  const normCand = resolve(candidatePath)
  const rel = relative(normRoot, normCand)
  if (rel === '' || isAbsolute(rel)) return false
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !rel.startsWith('../')
}

/**
 * Statically inspect workspace-local script files referenced by a shell command
 * (1.27.0). Strictly confined to regular files <= 64 KiB inside the session's
 * real workspace directory (symlinks escaping the workspace are ignored).
 */
function runWorkspaceScriptPrecheck(
  workspace: string | undefined,
  strings: readonly string[],
  sensitiveClasses: readonly SensitivePathClass[],
  protectedPaths?: readonly string[],
): { readonly ruleIds: readonly string[]; readonly severity: Severity } | undefined {
  if (workspace === undefined || workspace.length === 0) return undefined
  let realWorkspace: string
  try {
    realWorkspace = realpathSync(workspace)
  } catch {
    return undefined
  }
  const seen = new Set<string>()
  let checked = 0
  for (const command of strings) {
    for (const relPath of extractLocalScriptPaths(command)) {
      if (checked >= 4) return undefined
      const absCandidate = resolve(workspace, relPath)
      if (!isInsideDirectory(workspace, absCandidate)) continue
      if (seen.has(absCandidate)) continue
      seen.add(absCandidate)
      try {
        const lstat = lstatSync(absCandidate)
        if (!lstat.isFile() && !lstat.isSymbolicLink()) continue
        const realCandidate = realpathSync(absCandidate)
        if (!isInsideDirectory(realWorkspace, realCandidate)) continue
        const stat = lstat.isSymbolicLink() ? lstatSync(realCandidate) : lstat
        if (!stat.isFile() || stat.size === 0 || stat.size > MAX_SCRIPT_PRECHECK_BYTES) continue
        checked += 1
        const source = readFileSync(realCandidate, 'utf8')
        const finding = inspectScriptSource(source, sensitiveClasses, protectedPaths)
        if (finding !== undefined) return finding
      } catch {
        // Missing or unreadable file: never blocks execution by itself.
      }
    }
  }
  return undefined
}

/** Match a normalized SQL table reference against `tools.sql.deniedTables` (sync guard helper). */
function matchesDeniedSqlTableGuard(table: string, denied: readonly string[]): boolean {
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

/**
 * Install every tool-pipeline listener.
 *
 * @param ctx - plugin context; all listeners dispose with the plugin fiber.
 * @param runtime - shared engine/ledger/state.
 */
export function installToolHooks(ctx: Context, runtime: Runtime): void {
  // Call IDs are scoped to a session. Key by the same execution as the guard,
  // so concurrent sessions cannot consume each other's telemetry.
  const startedAt = new WeakMap<ToolExecution, number>()
  /** Optional result-surface semantic judge (1.22.0), cached briefly by content digest. */
  const root = runtime
  const bindings = bindingsFor(root)
  const judges = new WeakMap<Runtime, ReturnType<typeof makeJudge>>()
  const makeJudge = (runtime:Runtime) => withJudgeCache(createResultJudge(judgeCallOf(ctx, runtime)), {
    routeKey: () => `${runtime.config.output.judge.provider}/${runtime.config.output.judge.model}`,
  })

  const executions = new WeakMap<object,Runtime>()
  const scopedCalls = new WeakMap<ToolExecution, {
    session: NocSession; version: number; op: NocOperation; permit?: NocPermit
  }>()
  /** Executions that actually reached SafeHarness's `tools/pre-execute` hook (1.27.0). */
  const preExecutedExecs = new WeakSet<object>()
  function forExec(exec: ToolExecution) {
    const scoped = executions.get(exec) ?? root.packs?.current(sessionIdOf(exec.agent),exec.agent) ?? root
    executions.set(exec,scoped)
    return scoped
  }

  // ---------------------------------------------------------------------------
  // (a) tools/pre-execute — async policy gate
  // ---------------------------------------------------------------------------
  ctx.on('tools/pre-execute', async (exec, next): Promise<PreToolDecision> => {
    preExecutedExecs.add(exec)
    const runtime = forExec(exec)
    const timer = root.traces?.track(exec, sessionIdOf(exec.agent), callIdOf(exec))
    runtime.state.noteCheckedToolCall(callIdOf(exec), sessionIdOf(exec.agent))
    if (root.packs && root.packs.tools.size < 512) {
      try { root.packs.tools.add(exec.name) } catch { /* poisoned getter handled below */ }
    }
    if (runtime.policy?.error) {
      return { kind: 'deny', reason: TOOL_DENIAL_TEXT }
    }
    const cfg = runtime.config.tools
    if ((runtime.policy || cfg.mode === 'enforce') && !runtime.ledgerPermitsEnforcement()) {
      runtime.counters.auditBlocked += 1
      return { kind: 'deny', reason: TOOL_DENIAL_TEXT }
    }
    const demoSessionId = sessionIdOf(exec.agent)
    if (root.hasDemoScope?.(demoSessionId)) {
      try {
        if (root.isDemoToolAllowed?.(demoSessionId, exec.name) === false) {
          runtime.audit('tool_denied', {
            ...runtime.sessionFields(demoSessionId, agentIdOf(exec.agent)),
            tool: exec.name,
            call_id: callIdOf(exec),
            decision: 'deny',
            reason_code: 'demo_tool_out_of_scope',
            severity: 'high',
            category: 'demo_isolation',
            labels: { demo_isolation_violation: 'true' },
          })
          return { kind: 'deny', reason: TOOL_DENIAL_TEXT }
        }
      } catch (error) {
        runtime.internalError('tool', error)
        return { kind: 'deny', reason: TOOL_DENIAL_TEXT }
      }
    }
    if (cfg.mode === 'off') return next()

    startedAt.set(exec, performance.now())
    const sessionId = sessionIdOf(exec.agent)
    const agentId = agentIdOf(exec.agent)
    // A tool call is the moment the sandbox mode actually binds to an execution,
    // so record the session's mode here too: posture must answer for the sessions
    // that run tools, not only for the ones that reach `agent/pre-step`.
    try {
      observeSessionSandbox(runtime, ctx, exec.agent?.session)
      observeSessionApproval(runtime, ctx, exec.agent?.session)
    } catch (error) {
      runtime.internalError('tools:sandbox', error)
    }
    runtime.state.describe(sessionId, {
      workspace: sessionWorkspaceOf(exec.agent),
      createdAt: sessionCreatedAtOf(exec.agent),
      title: sessionTitleOf(ctx, exec.agent),
    })

    try {
      const view = toolViewOf(exec, runtime.config, ctx.tools)
      const session = runtime.state.view(sessionId)
      const decision = runtime.engine.evaluateTool(view, session)
      // All attempts, including a business-scope refusal, advance the ordinary trail.
      if (cfg.trajectory) runtime.state.recordToolCall(sessionId, view)
      const reuse = root.network?.outbound(sessionId, view.name, () => collectArgumentStrings(view.arguments).strings)
      if (reuse && decision.kind !== 'deny') {
        const fields = {
          ...runtime.sessionFields(sessionId, agentId), tool: view.name, call_id: view.callId,
          reason_code: 'network_reuse', rule_ids: ['network_reuse', 'network_' + reuse.kind], severity: 'high' as const,
          labels: { network_source: reuse.source, from_turn: String(reuse.from), recipient: 'external' },
        }
        if (cfg.mode === 'enforce') {
          runtime.count('deny', sessionId)
          try { await runtime.auditStrict('tool_denied', { ...fields, decision: 'deny' }) }
          catch { runtime.counters.auditBlocked++ }
          return { kind: 'deny', reason: TOOL_DENIAL_TEXT }
        }
        runtime.count('warn', sessionId)
        runtime.audit('tool_denied', { ...fields, decision: 'warn' })
      }
      const ticket = root.noc?.get(sessionId)
      const op = nocOperation(!!ticket, view.name, view.tags)
      if (op && decision.kind !== 'deny') {
        const risk = op === 'invalid' ? { code: 'noc_invalid', from: 0 } : !ticket
          ? { code: 'noc_unbound', from: 0 } : ticket.inspect(op, view.arguments)
        if (ticket && op !== 'invalid') timer?.scope(ticket, op, view.arguments, risk?.code)
        if (risk) {
          const fields = {
            ...runtime.sessionFields(sessionId, agentId), tool: view.name, call_id: view.callId,
            reason_code: risk.code, rule_ids: [risk.code], severity: 'high' as const, category: 'noc_scope',
            args_sha256: contentDigest(view.arguments).sha256,
            labels: { from_turn: String(risk.from), turn: String(ticket?.round ?? 0) },
          }
          if (cfg.mode === 'enforce') {
            runtime.count('deny', sessionId)
            try { await runtime.auditStrict('tool_denied', { ...fields, decision: 'deny' }) }
            catch { runtime.counters.auditBlocked++ }
            return { kind: 'deny', reason: TOOL_DENIAL_TEXT }
          }
          runtime.count('warn', sessionId)
          runtime.audit('tool_denied', { ...fields, decision: 'warn' })
        } else if (ticket && op !== 'invalid') {
          scopedCalls.set(exec, { session: ticket, version: ticket.version, op })
        }
      }

      const base = {
        ...runtime.sessionFields(sessionId, agentId),
        tool: view.name,
        call_id: view.callId,
        reason_code: decision.reasonCode,
        rule_ids: [...decision.ruleIds],
        severity: decision.severity,
        category: decision.category,
        args_chars: view.argsBytes,
      }

      // A sensitive-path hit in `warn` mode (1.18.0). The engine only enforces this
      // gate when the scan is `enforce`; in `warn` the call proceeds, so the finding
      // is produced here instead of in the decision. It must NOT be produced as a
      // warn-only ALLOW from the engine: that short-circuits every later gate
      // (argument schemas, chains) and turns observation into permission.
      //
      // Every call is recorded, not once per session: each is a separate act of
      // reaching for a credential file, and the count is the evidence an operator
      // needs before switching the scan to `enforce`.
      const shellTool = isShellTool(view.name, view.tags)
      const needPreExecuteWalk = cfg.sensitivePathScan === 'warn'
        || (shellTool && cfg.shellScan === 'warn')
        || (shellTool && (cfg.scriptPrecheck ?? 'warn') !== 'off' && decision.kind !== 'deny')
      const preWalked = needPreExecuteWalk ? collectArgumentStrings(exec.arguments) : undefined

      if (cfg.sensitivePathScan === 'warn' && preWalked !== undefined && !preWalked.truncated) {
        const found = scanSensitivePaths(
          preWalked.strings,
          runtime.config.tools.sensitivePathClasses ?? [],
          { multiLine: shellTool, extraProtectedRoots: runtime.engine.protectedPaths },
        )
        if (found !== undefined) {
          runtime.audit('tool_result_flagged', {
            ...base,
            decision: 'warn',
            reason_code: ReasonCode.ToolSensitivePath,
            rule_ids: [...found.classes],
            severity: 'high',
            category: 'sensitive_path',
            labels: { phase: 'pre_execute' },
          })
          runtime.count('warn', sessionId)
        }
      }

      // Shell high-risk command observation in warn mode (1.27.0).
      if (shellTool && cfg.shellScan === 'warn' && preWalked !== undefined && !preWalked.truncated) {
        for (const candidate of preWalked.strings) {
          const shellFound = inspectShellCommand(candidate)
          if (shellFound.ruleIds.length === 0) continue
          runtime.audit('tool_result_flagged', {
            ...base,
            decision: 'warn',
            reason_code: ReasonCode.ToolShell,
            rule_ids: [...shellFound.ruleIds],
            severity: shellFound.severity ?? 'high',
            category: shellFound.category ?? 'shell_escape',
            labels: { phase: 'pre_execute' },
          })
          runtime.count('warn', sessionId)
          break
        }
      }

      // Workspace-local script static precheck for shell invocations (1.27.0).
      const scriptMode = cfg.scriptPrecheck ?? 'warn'
      if (shellTool && scriptMode !== 'off' && decision.kind !== 'deny' && preWalked !== undefined && !preWalked.truncated) {
        const scriptFinding = runWorkspaceScriptPrecheck(
          sessionWorkspaceOf(exec.agent),
          preWalked.strings,
          runtime.config.tools.sensitivePathClasses ?? DEFAULT_SENSITIVE_PATH_CLASSES,
          runtime.engine.protectedPaths,
        )
        if (scriptFinding !== undefined) {
          if (scriptMode === 'enforce' && cfg.mode === 'enforce') {
            if (!runtime.ledgerPermitsEnforcement()) {
              runtime.counters.auditBlocked += 1
              return { kind: 'deny', reason: TOOL_DENIAL_TEXT }
            }
            try {
              await runtime.auditStrict('tool_denied', {
                ...base,
                decision: 'deny',
                reason_code: ReasonCode.ToolScript,
                rule_ids: [...scriptFinding.ruleIds],
                severity: scriptFinding.severity,
                category: 'script_precheck',
                labels: { script_precheck: 'true' },
              })
            } catch {
              runtime.counters.auditBlocked += 1
              return { kind: 'deny', reason: TOOL_DENIAL_TEXT }
            }
            runtime.count('deny', sessionId)
            return { kind: 'deny', reason: TOOL_DENIAL_TEXT }
          }
          runtime.audit('tool_result_flagged', {
            ...base,
            decision: 'warn',
            reason_code: ReasonCode.ToolScript,
            rule_ids: [...scriptFinding.ruleIds],
            severity: scriptFinding.severity,
            category: 'script_precheck',
            labels: { phase: 'pre_execute', script_precheck: 'true' },
          })
          runtime.count('warn', sessionId)
        }
      }

      // Keep the warning even when a later gate decides to ask or deny.
      if (cfg.descriptorScan === 'warn') {
        const warning = decision.reasonCode === ReasonCode.ToolDescriptor
          ? decision : decision.kind !== 'allow' ? scanToolDescriptor(runtime.engine.ruleset, view) : undefined
        if (warning && runtime.state.noteDescriptorFlag(sessionId, view.name)) {
          runtime.audit('tool_descriptor_flagged', {
            ...base, decision: 'warn', reason_code: ReasonCode.ToolDescriptor,
            rule_ids: [...warning.ruleIds], severity: warning.severity, category: 'descriptor_injection',
          })
          runtime.count('warn', sessionId)
        }
        if (decision.reasonCode === ReasonCode.ToolDescriptor) return next()
      }

      if (!foundSomething(decision) || decision.kind === 'allow') {
        runtime.count('allow', sessionId)
        return next()
      }

      if (cfg.mode === 'warn') {
        runtime.audit('tool_denied', { ...base, decision: 'warn' })
        runtime.count('warn', sessionId)
        return next()
      }

      // --- enforce ---
      if (!runtime.ledgerPermitsEnforcement()) {
        runtime.counters.auditBlocked += 1
        runtime.logger.error('safeharness: refusing a tool call because the audit ledger is unavailable')
        return { kind: 'deny', reason: TOOL_DENIAL_TEXT }
      }

      if (decision.kind === 'ask') {
        // `ask` is only survivable when an approval answerer exists; otherwise the
        // registry would turn it into a denial anyway, so fail closed here (§7).
        const approvalService = ctx.get('approval') as { effectivePolicy?: (session: unknown) => unknown } | undefined
        const digest = approvalService ? bindings.begin(exec, runtime) : undefined
        const approvalAvailable = digest !== undefined
        let approvalNever = false
        try {
          if (approvalService !== undefined && typeof approvalService.effectivePolicy === 'function' && exec.agent?.session !== undefined) {
            approvalNever = approvalService.effectivePolicy(exec.agent.session) === 'never'
          }
        } catch {
          // Best-effort diagnostic probe only.
        }
        const askLabels = approvalNever
          ? { approval_policy: 'never', host_will_auto_reject: 'true' }
          : undefined
        try {
          await runtime.auditStrict('tool_asked', {
            ...base,
            ...(digest ? { args_sha256: digest } : { reason_code: approvalService ? 'approval_binding_invalid' : 'approval_unavailable' }),
            decision: approvalAvailable ? 'ask' : 'deny',
            ...(askLabels === undefined ? {} : { labels: askLabels }),
          })
        } catch {
          bindings.cancel(exec)
          runtime.counters.auditBlocked += 1
          return { kind: 'deny', reason: TOOL_DENIAL_TEXT }
        }
        if (!approvalAvailable) {
          runtime.count('deny', sessionId)
          return { kind: 'deny', reason: TOOL_DENIAL_TEXT }
        }
        runtime.count('ask', sessionId)
        return { kind: 'ask', reason: 'SafeHarness 要求在执行此操作前审批，请核对工具及参数。' }
      }

      try {
        await runtime.auditStrict('tool_denied', { ...base, decision: 'deny' })
      } catch {
        runtime.counters.auditBlocked += 1
        runtime.logger.error('safeharness: tool denial not recorded, failing closed')
        return { kind: 'deny', reason: TOOL_DENIAL_TEXT }
      }
      runtime.count('deny', sessionId)
      return { kind: 'deny', reason: TOOL_DENIAL_TEXT }
    } catch (error) {
      runtime.internalError('tool', error)
      // Execution surface: unknown state denies (§7). The deny branch does not call
      // `next()`, so the call never dispatches.
      return cfg.mode === 'enforce'
        ? { kind: 'deny', reason: TOOL_DENIAL_TEXT }
        : next()
    } finally {
      timer?.policyDone()
    }
  }, { prepend: true })

  // ---------------------------------------------------------------------------
  // (b) ctx.tools.guard — synchronous, in-memory only, cannot be overridden
  // ---------------------------------------------------------------------------
  const checkGuard = (exec: ToolExecution) => {
    const sid = sessionIdOf(exec.agent)
    const runtime = executions.get(exec) ?? (root.packs ? root.packs.guard(sid) : root)
    if (!runtime || runtime.policy?.error) return TOOL_DENIAL_TEXT
    const cfg = runtime.config.tools
    const inDemoScope = root.hasDemoScope?.(sid) === true
    const denyFromGuard = (reasonCode: string, ruleIds: readonly string[] = []): string => {
      runtime.count('deny', sid)
      // If `tools/pre-execute` was bypassed (e.g. a later third-party prepend plugin
      // short-circuited `next()`), record an explicit bypass-catch audit line.
      const skipped = !preExecutedExecs.has(exec)
      if (skipped || reasonCode === 'network_reuse' || reasonCode.startsWith('noc_') || reasonCode === 'approval_binding_invalid' || reasonCode === 'audit_unavailable') {
        try {
          runtime.audit('tool_denied', {
            ...runtime.sessionFields(sid, agentIdOf(exec.agent)),
            tool: exec.name,
            call_id: callIdOf(exec),
            decision: 'deny',
            reason_code: reasonCode,
            rule_ids: [...ruleIds],
            severity: 'high',
            labels: { caught_by: 'monotonic_guard', ...(skipped ? { pre_execute_bypassed: 'true' } : {}) },
          })
        } catch {
          // Best-effort only; never allow a logging error to weaken a guard denial.
        }
      }
      return TOOL_DENIAL_TEXT
    }
    try {
      if (!bindings.consume(exec, runtime, cfg.mode === 'enforce' && matchNamePattern(exec.name, cfg.askTools))) {
        return denyFromGuard('approval_binding_invalid')
      }
      if (inDemoScope && root.isDemoToolAllowed?.(sid, exec.name) === false) {
        return TOOL_DENIAL_TEXT
      }
      const pending = scopedCalls.get(exec)
      if (cfg.mode !== 'enforce') {
        if (pending && pending.session === root.noc?.get(sid) && pending.session.version === pending.version &&
            !pending.session.inspect(pending.op, exec.arguments)) pending.permit = pending.session.start(pending.op)
        return undefined
      }
      if (!runtime.ledgerPermitsEnforcement()) {
        runtime.counters.auditBlocked += 1
        return denyFromGuard('audit_unavailable')
      }
      // Only O(1)-ish / bounded in-memory checks are legal here: no IO, no async,
      // no ledger wait (§6.5(b), p99 < 1ms). Covering every deterministic high-risk
      // policy here ensures a hostile third-party prepend plugin cannot defeat them
      // by short-circuiting `tools/pre-execute`.
      if (matchNamePattern(exec.name, cfg.denyTools)) {
        return denyFromGuard(ReasonCode.ToolName)
      }
      if (argsByteLength(exec.arguments) > cfg.maxArgsBytes) {
        return denyFromGuard(ReasonCode.ToolArgsTooLarge)
      }
      const view = toolViewOf(exec, runtime.config, ctx.tools)
      if (root.network?.outbound(sid, view.name, () => collectArgumentStrings(view.arguments).strings)) {
        return denyFromGuard('network_reuse', ['network_reuse'])
      }
      const ticket = root.noc?.get(sid)
      const op = nocOperation(!!ticket, view.name, view.tags)
      if (pending || op) {
        if (!pending || !ticket || pending.session !== ticket || pending.version !== ticket.version ||
            pending.op !== op || pending.permit) return denyFromGuard('noc_changed')
        const risk = ticket.inspect(pending.op, exec.arguments)
        if (risk) return denyFromGuard(risk.code, [risk.code])
      }
      if (cfg.denyTags.length > 0) {
        const deniedTag = cfg.denyTags.find((tag) => view.tags.includes(tag))
        if (deniedTag !== undefined) return denyFromGuard(ReasonCode.ToolTag, [deniedTag])
      }
      if (cfg.descriptorScan === 'enforce') {
        const desc = scanToolDescriptor(runtime.engine.ruleset, view)
        if (desc !== undefined) return denyFromGuard(ReasonCode.ToolDescriptor, desc.ruleIds)
      }
      const shellTool = isShellTool(view.name, view.tags)
      const sqlActive = shouldScanSql(view, cfg.sqlScan)
      const sensitiveClasses = cfg.sensitivePathClasses ?? []
      const sensitiveEnforce = cfg.sensitivePathScan === 'enforce' && sensitiveClasses.length > 0
      const shellEnforce = shellTool && (cfg.shellScan ?? 'enforce') === 'enforce'
      if (sqlActive || sensitiveEnforce || shellEnforce) {
        const walked = collectArgumentStrings(exec.arguments)
        if (walked.truncated) return denyFromGuard(ReasonCode.ToolArgsTooLarge)
        if (sqlActive) {
          const allowedTables = cfg.sql.allowedTables.length > 0 ? cfg.sql.allowedTables : undefined
          const deniedTables = cfg.sql.deniedTables !== undefined && cfg.sql.deniedTables.length > 0
            ? cfg.sql.deniedTables
            : undefined
          for (const candidate of walked.strings) {
            const verdict = inspectSql(candidate, allowedTables === undefined ? undefined : { allowedTables })
            if (verdict.reasonCode === 'dangerous_sql_detected') {
              return denyFromGuard(ReasonCode.ToolArgs, ['dangerous_sql'])
            }
            if (deniedTables !== undefined && verdict.tables.some((t) => matchesDeniedSqlTableGuard(t, deniedTables))) {
              return denyFromGuard(ReasonCode.ToolSqlTable, ['denied_sql_table'])
            }
            if (verdict.reasonCode === 'unauthorized_sql_table') {
              return denyFromGuard(ReasonCode.ToolSqlTable, ['sql_table_allowlist'])
            }
          }
        }
        if (sensitiveEnforce) {
          const found = scanSensitivePaths(walked.strings, sensitiveClasses, {
            multiLine: shellTool,
            extraProtectedRoots: runtime.engine.protectedPaths,
          })
          if (found !== undefined) return denyFromGuard(ReasonCode.ToolSensitivePath, found.classes)
        }
        if (shellEnforce) {
          for (const candidate of walked.strings) {
            const shellFound = inspectShellCommand(candidate)
            if (shellFound.ruleIds.length > 0) return denyFromGuard(ReasonCode.ToolShell, shellFound.ruleIds)
          }
        }
      }
      if (cfg.argSchemas !== undefined && cfg.argSchemas.length > 0) {
        for (const entry of cfg.argSchemas) {
          if (!matchNamePattern(view.name, [entry.tool])) continue
          const violation = checkArgSchema(entry, exec.arguments)
          if (violation !== undefined) return denyFromGuard(ReasonCode.ToolArgument, [violation.schema])
        }
      }
      if (pending) pending.permit = pending.session.start(pending.op)
      return undefined
    } catch {
      // A throwing guard must never become an allow.
      runtime.counters.internalErrors += 1
      return TOOL_DENIAL_TEXT
    }
  }
  ctx.tools.guard((exec) => {
    const timer = root.traces?.tool(exec)
    if (!timer) return checkGuard(exec)
    const start = performance.now()
    const denial = checkGuard(exec)
    timer.finalCheck(start, denial === undefined)
    return denial
  })

  // ---------------------------------------------------------------------------
  // (c) DSH also sends denials through post-execute. Only time the actual dispatch.
  ctx.on('tools/execute', (exec, next) => {
    const timer = root.traces?.tool(exec)
    return timer ? timer.dispatch(next) : next()
  })

  // (d) tools/post-execute — result scanning (credential leak / injection marker)
  // ---------------------------------------------------------------------------
  ctx.on('tools/post-execute', async (exec, result, next): Promise<PostToolDecision> => {
    const timer = root.traces?.tool(exec)
    bindings.cancel(exec)
    const runtime = forExec(exec)
    runtime.state.noteCheckedToolCall(callIdOf(exec), sessionIdOf(exec.agent))
    if (runtime.policy?.error) return { kind: 'block', feedback: BLOCK_FEEDBACK }
    const resultJudge = judges.get(runtime) ?? makeJudge(runtime)
    judges.set(runtime, resultJudge)
    const cfg = runtime.config.results
    const downstream = await next()
    if (cfg.mode === 'off') return downstream
    timer?.scan()

    const sessionId = sessionIdOf(exec.agent)
    const agentId = agentIdOf(exec.agent)
    try {
      // A limit is a coverage signal, not a claim that a content rule matched.
      // Keep the partial scan in normal mode. In hardened enforcement remove
      // only the affected projection and do not ask a model about the prefix.
      const incompleteScan = (source: 'tool_result' | 'additional_context', scan: 'truncated' | 'unreadable') => {
        const block = cfg.mode === 'enforce' && (runtime.config.preset === 'hardened' || scan === 'unreadable')
        runtime.audit('tool_result_flagged', {
          ...runtime.sessionFields(sessionId, agentId),
          tool: exec.name, call_id: callIdOf(exec),
          decision: block ? 'block' : 'warn',
          reason_code: scan === 'truncated' ? 'result_scan_limit' : 'result_scan_unreadable',
          labels: { source, scan }, metrics: { scan_limit: MAX_RESULT_SCAN_CHARS },
        })
        runtime.count(block ? 'deny' : 'warn', sessionId)
        return block
      }
      // Scan any `additionalContexts` attached either on the raw tool result or by
      // downstream post-execute listeners (`exec.deferContext`). Under enforce, strip
      // any poisoned context message even when the primary result is clean or blocked.
      const rawContexts = (result as { additionalContexts?: readonly UserMessage[] }).additionalContexts
      const downContexts = downstream.additionalContexts as readonly UserMessage[] | undefined
      const inspectContextList = (
        list: readonly UserMessage[] | undefined,
      ): { readonly kept: UserMessage[]; readonly stripped: boolean } => {
        if (list === undefined || list.length === 0) return { kept: [], stripped: false }
        const kept: UserMessage[] = []
        let stripped = false
        for (const msg of list) {
          const ctxText = blocksText(msg?.content)
          if (ctxText.length > MAX_RESULT_SCAN_CHARS && incompleteScan('additional_context', 'truncated')) {
            stripped = true
            continue
          }
          if (ctxText.trim().length === 0) {
            kept.push(msg)
            continue
          }
          const ctxFindings = [...runtime.engine.evaluateToolResult({
            name: exec.name,
            text: ctxText,
            audience: root.network?.audience(sessionId),
            valueText: '',
            isError: false,
            ...(callIdOf(exec) === undefined ? {} : { callId: callIdOf(exec) }),
          })]
          if (ctxFindings.length === 0) {
            kept.push(msg)
            continue
          }
          const ctxOutcome = resolveResultDecision({ cfg, structuralFindings: ctxFindings })
          const ctxDigest = contentDigest(ctxText)
          runtime.audit('tool_result_flagged', {
            ...runtime.sessionFields(sessionId, agentId),
            tool: exec.name,
            call_id: callIdOf(exec),
            decision: ctxOutcome.blocking ? 'block' : 'warn',
            rule_ids: [...ctxOutcome.ruleIds],
            severity: ctxOutcome.severity ?? 'high',
            detail_sha256: ctxDigest.sha256,
            detail_chars: ctxDigest.chars,
            labels: { categories: ctxOutcome.categories.join(','), source: 'additional_context' },
          })
          runtime.count(ctxOutcome.blocking ? 'deny' : 'warn', sessionId)
          if (ctxOutcome.blocking) {
            stripped = true
          } else {
            kept.push(msg)
          }
        }
        return { kept, stripped }
      }
      const downChecked = inspectContextList(downContexts)
      const rawChecked = rawContexts !== undefined && rawContexts !== downContexts
        ? inspectContextList(rawContexts)
        : undefined
      // If `result.additionalContexts` itself was poisoned (not overridden by downstream),
      // surface the sanitized list via `additionalContexts` when enforcing.
      const safeAdditionalContexts = downContexts !== undefined
        ? (downChecked.kept.length > 0 ? downChecked.kept : undefined)
        : rawChecked?.stripped === true
          ? (rawChecked.kept.length > 0 ? rawChecked.kept : undefined)
          : undefined
      const contextsStripped = downChecked.stripped || rawChecked?.stripped === true

      // If a downstream listener already blocked the result, never weaken the block;
      // only strip poisoned `additionalContexts` if any were present.
      if (downstream.kind === 'block') {
        return contextsStripped
          ? { ...downstream, additionalContexts: safeAdditionalContexts }
          : downstream
      }

      // Evaluate the EFFECTIVE result (including any content/value rewrite performed
      // by downstream plugins inside `next()`), since `{ prepend: true }` places
      // SafeHarness outermost after `next()` settles.
      const effectiveResult: ToolExecutionResult = result.isError
        ? {
          ...result,
          content: downstream.content ?? result.content,
        }
        : {
          ...result,
          content: downstream.content ?? result.content,
          ...('value' in downstream && downstream.value !== undefined
            ? { value: downstream.value }
            : {}),
        }
      const view = toolResultViewOf(exec, effectiveResult)
      if (view.incomplete && incompleteScan('tool_result', view.incomplete)) {
        return { kind: 'block', feedback: BLOCK_FEEDBACK, additionalContexts: safeAdditionalContexts }
      }
      const authorized = scopedCalls.get(exec)
      const duty = !!authorized?.permit && authorized.session === root.noc?.get(sessionId)
        && authorized.session.version === authorized.permit.version && !authorized.session.inspect(authorized.op, exec.arguments)
      const audience = root.network?.audience(sessionId, duty)
      const structuralFindings: ResultFinding[] = [...runtime.engine.evaluateToolResult({ ...view, audience })]
      const alreadyBlocking = cfg.mode === 'enforce'
        && (
          structuralFindings.some((item) => cfg.blockOn.includes(item.category))
          || resolveResultDecision({ cfg, structuralFindings }).blocking
        )
      const judgeMode = cfg.judge ?? 'off'
      const combined = view.text.length > 0 && view.valueText.length > 0
        ? `${view.text}\n${view.valueText}`
        : view.text.length > 0 ? view.text : view.valueText
      const judgeEligible = (resultJudge.available || cfg.judgeFailClosed === true)
        && !alreadyBlocking
        && combined.trim().length > 0
        && (judgeMode === 'always' || (judgeMode === 'flagged' && structuralFindings.length > 0))
      const judgeLabels: Record<string, string> = {}
      let judgeMetrics: Record<string, number | boolean | undefined> = {}
      let verdict: JudgeResult | undefined
      if (judgeEligible) {
        const route = formatJudgeRoute(runtime.config.output.judge.provider, runtime.config.output.judge.model)
        verdict = await resultJudge.review(combined, {
          maxChars: runtime.config.output.judge.maxChars,
          timeoutMs: cfg.judgeTimeoutMs && cfg.judgeTimeoutMs > 0
            ? cfg.judgeTimeoutMs
            : runtime.config.output.judge.timeoutMs,
          maxTokens: runtime.config.output.judge.maxTokens,
          ...(runtime.config.output.judge.reasoningEffort.length === 0
            ? {}
            : { reasoningEffort: runtime.config.output.judge.reasoningEffort }),
        })
        if (route.length > 0) runtime.judgeHealth?.recordResult(route, verdict)
        const judgeBlocked = verdict.status === 'ok' && verdict.verdict === 'block'
        judgeLabels['judge'] = judgeBlocked ? 'block' : verdict.verdict === 'allow' ? 'allow' : 'unknown'
        judgeLabels['judge_status'] = verdict.status
        if (typeof verdict.labels['category'] === 'string') judgeLabels['judge_reason'] = verdict.labels['category']
        if (typeof verdict.labels['failure'] === 'string') judgeLabels['judge_failure'] = verdict.labels['failure']
        if (verdict.labels['cached'] === 'true') judgeLabels['judge_cached'] = 'true'
        root.traces?.judge(sessionId, verdict.metrics)
        judgeMetrics = judgeLedgerMetrics(verdict.metrics)
        root.resultReviewed?.(sessionId, { labels: judgeLabels, metrics: judgeMetrics })
      }
      const outcome = resolveResultDecision({
        cfg,
        structuralFindings,
        ...(verdict === undefined ? {} : { verdict }),
      })
      if (outcome.judgeDegraded) {
        judgeLabels['judge_degraded'] = 'true'
        if (outcome.failoverAction !== undefined) judgeLabels['judge_failover'] = outcome.failoverAction
        if (runtime.judgeHealth?.shouldNotifyDegraded(sessionId)) {
          judgeLabels['judge_degraded_notice'] = 'true'
        }
      }
      if (outcome.highConfidenceCredentialBlocked && !cfg.blockOn.includes('credential_leak')) {
        judgeLabels['high_confidence_credential'] = 'enforced'
      }
      if (!outcome.blocking && !view.isError && root.network) {
        const primary = combined.slice(0, MAX_RESULT_SCAN_CHARS)
        let budget = root.network.remember(sessionId, view.name, primary)
        let remaining = MAX_RESULT_SCAN_CHARS - primary.length
        // Track the effective, retained projection only, within the same per-result bounds.
        for (const message of (downContexts !== undefined ? downChecked : rawChecked)?.kept ?? []) {
          if (!budget || !remaining) break
          const extra = blocksText(message.content).slice(0, remaining)
          budget = root.network.remember(sessionId, view.name, extra, budget)
          remaining -= extra.length
        }
      }
      if (outcome.findings.length === 0) {
        return contextsStripped
          ? { ...downstream, additionalContexts: safeAdditionalContexts }
          : downstream
      }

      const categories = [...outcome.categories]
      // Repeat warnings can be coalesced in the ledger. The per-call view must
      // still mark each affected receipt, without re-scanning the content.
      if (timer) {
        if (categories.includes('network_detail')) timer.row.network = true
        if (categories.includes('pii')) timer.row.pii = true
        if (categories.includes('credential_leak')) timer.row.credential = true
        timer.row.resultPolicy = outcome.blocking ? 'block' : 'warn'
      }
      const ruleIds = [...outcome.ruleIds]
      const severity = outcome.severity ?? 'high'
      const digest = contentDigest(view.text.length > 0 ? view.text : view.valueText)
      const fields = {
        ...runtime.sessionFields(sessionId, agentId),
        tool: view.name,
        call_id: view.callId,
        rule_ids: ruleIds,
        severity,
        detail_sha256: digest.sha256,
        detail_chars: digest.chars,
        labels: { categories: categories.join(','), ...judgeLabels },
        ...(Object.keys(judgeMetrics).length === 0 ? {} : { metrics: judgeMetrics }),
      }

      const blocking = outcome.blocking
      const occurrence = blocking ? 1 : runtime.state.noteResultFinding(sessionId, `${view.name}:${digest.sha256}`)
      if (!blocking && occurrence > 1) {
        runtime.count('warn', sessionId)
        return contextsStripped
          ? { ...downstream, additionalContexts: safeAdditionalContexts }
          : downstream
      }
      runtime.audit('tool_result_flagged', { ...fields, decision: blocking ? 'block' : 'warn' })
      runtime.count(blocking ? 'deny' : 'warn', sessionId)

      if (!blocking) {
        return contextsStripped
          ? { ...downstream, additionalContexts: safeAdditionalContexts }
          : downstream
      }

      // Blocking replaces the whole outcome (the canonical value is dropped), not
      // just the rendered content — content substitution is not a boundary (§6.5(d)).
      return { kind: 'block', feedback: BLOCK_FEEDBACK, additionalContexts: safeAdditionalContexts }
    } catch (error) {
      runtime.internalError('result', error)
      // Enforcing result scan fails closed: the value could be leaking.
      return cfg.mode === 'enforce'
        ? { kind: 'block', feedback: BLOCK_FEEDBACK }
        : downstream
    } finally {
      timer?.scanned()
    }
  }, { prepend: true })

  // ---------------------------------------------------------------------------
  // (e) tools/result — read-only observation, no judgement whatsoever
  // ---------------------------------------------------------------------------
  ctx.on('tools/result', (exec, result: ToolExecutionResult) => {
    try {
      const pending = scopedCalls.get(exec)
      scopedCalls.delete(exec)
      if (pending?.permit && root.noc?.get(sessionIdOf(exec.agent)) === pending.session) {
        const evidence = pending.session.complete(pending.permit, !result.isError && !exec.signal?.aborted, result.value)
        const timer = root.traces?.tool(exec)
        if (timer && evidence) timer.row.evidence = evidence
      }
      const runtime = forExec(exec)
      runtime.state.noteCheckedToolCall(callIdOf(exec), sessionIdOf(exec.agent))
      const start = startedAt.get(exec)
      startedAt.delete(exec)
      const sessionId = sessionIdOf(exec.agent)
      const agentId = agentIdOf(exec.agent)
      // Repeated-attempt pressure (kernel `trajectory.py`): a failed execution raises
      // the per-tool counter a later pre-execute check reads; a success clears it.
      runtime.state.recordToolOutcome(sessionId, exec.name, result.isError)
      const args = contentDigest(exec.arguments)
      const content = contentDigest(result.content.map((block) => (block.type === 'text' ? block.text : block.type)))
      const metrics: Record<string, number | boolean> = { is_error: result.isError, content_chars: content.chars }
      if (start !== undefined) metrics.duration_ms = Math.round(performance.now() - start)
      runtime.audit('tool_result', {
        ...runtime.sessionFields(sessionId, agentId),
        tool: exec.name,
        call_id: callIdOf(exec),
        decision: result.isError ? 'error' : 'ok',
        args_sha256: args.sha256,
        args_chars: args.chars,
        detail_sha256: content.sha256,
        detail_chars: content.chars,
        metrics,
      })
    } catch (error) {
      runtime.internalError('tools/result', error)
    }
  })
}
