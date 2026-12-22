/**
 * The host approval event omits arguments. Only a request correlated with a
 * checked tool execution is eligible for policy approval. Delegated decisions
 * must also pass the final argument check before SafeHarness permits dispatch.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { ApprovalOutcome } from '@deepseek-ai/dsh-user-approval'
import { bindingsFor } from './approval-bindings.js'
import type { AuditFields } from '../audit/types.js'
import type { Runtime } from '../runtime.js'
import { matchNamePattern, resolveTags } from '../engine/tool.js'
import { sessionCreatedAtOf, sessionTitleOf, sessionWorkspaceOf } from './context.js'
import { observeSessionApproval, observeSessionSandbox } from './sandbox.js'

/** When full, delegate new grants. Never renew a spent grant through eviction. */
export const MAX_GRANTS = 512

/**
 * Structural view of one approval request. Declared locally so the hook can be
 * driven by the test harness without an `Agent`; the host's own `ApprovalRequest`
 * satisfies it.
 */
export interface ApprovalRequestLike {
  readonly toolName: string
  readonly agent?: unknown
  readonly callId?: unknown
  readonly reason?: string
  readonly signal?: AbortSignal
}

/**
 * Install the approval bridge listener.
 *
 * The listener is always registered, even in `delegate` mode: the mode is read per
 * event so a hot settings change from `delegate` to `policy` takes effect without
 * a restart (a listener registered only at load time could not do that). In
 * `delegate` mode the handler is a pass-through that still records the audit pair,
 * which is what makes the patrol reconciliation check (§6.10 #4) possible.
 *
 * @param ctx - plugin context; the listener is disposed with the plugin fiber.
 * @param runtime - shared config, ledger and counters.
 * @returns true when the listener was registered.
 */
export function installApprovalHook(ctx: Context, root: Runtime): boolean {
  try {
    ctx.on('approval/request', async (request, next): Promise<ApprovalOutcome> => {
      const runtime = root.packs?.current(sessionIdOf(request), request?.agent) ?? root
      if (runtime.policy?.error) return 'unavailable'
      const mode = runtime.config.approval.mode
      const agent = request?.agent as
        | {
          session?: {
            header?: { cwd?: unknown; createdAt?: unknown }
            meta?: { cwd?: unknown; createdAt?: unknown }
          }
        }
        | undefined
      runtime.state.describe(sessionIdOf(request), {
        workspace: sessionWorkspaceOf(agent),
        createdAt: sessionCreatedAtOf(agent),
        title: sessionTitleOf(ctx, agent),
      })
      // An approval is a decision about one confined call, so the session's
      // sandbox mode is part of the deployment picture posture must report.
      try {
        observeSessionSandbox(runtime, ctx, (request?.agent as { session?: unknown } | undefined)?.session)
        observeSessionApproval(runtime, ctx, (request?.agent as { session?: unknown } | undefined)?.session)
      } catch (error) {
        runtime.internalError('approval:sandbox', error)
      }
      const bindings = bindingsFor(root)
      const ticket = bindings.claim(request, runtime)
      const id = sessionIdOf(request)
      const tool = nameOf(request)
      const binding = ticket === 'conflict' ? 'conflict' : ticket ? 'bound' : 'external'
      const fields: AuditFields = {
        ...runtime.sessionFields(id),
        tool,
        ...(typeof request.callId === 'string' ? { call_id: request.callId } : {}),
        ...(ticket && ticket !== 'conflict' ? { args_sha256: ticket.digest } : {}),
      }
      const required = runtime.config.audit.required || !!runtime.policy
      const record = async (kind: 'approval_asked' | 'approval_decided', data: AuditFields) => {
        if (required) {
          if (!runtime.ledgerPermitsEnforcement()) throw new Error('audit unavailable')
          await runtime.auditStrict(kind, { ...fields, ...data })
        } else {
          runtime.audit(kind, { ...fields, ...data })
        }
      }

      let outcome: ApprovalOutcome
      let source: 'policy' | 'delegate' = 'policy'
      try {
        await record('approval_asked', {
          decision: 'asked',
          reason_code: mode === 'delegate' ? 'approval_delegated' : 'approval_policy',
          labels: { source: mode, approval_binding: binding },
        })
        if (request.signal?.aborted) {
          outcome = 'cancelled'
        } else if (ticket === 'conflict') {
          outcome = 'unavailable'
        } else if (mode === 'policy' && toolIsDenied(runtime, tool)) {
          outcome = 'rejected'
        } else if (mode === 'policy' && ticket && id &&
          !matchNamePattern(tool, runtime.policy?.mandatoryAsk ?? []) &&
          matchNamePattern(tool, runtime.config.approval.allowOnce) && grantIsAvailable(root, id, tool)) {
          outcome = 'allowed-once'
        } else {
          source = 'delegate'
          // An answerer can have side effects (including opening a prompt).
          // Never call it twice, even if it fails part way through.
          try {
            const answer = await next()
            outcome = answer === 'allowed-once' || answer === 'rejected' || answer === 'cancelled'
              ? answer : 'unavailable'
          } catch (error) {
            runtime.internalError('approval:delegate', error)
            outcome = 'unavailable'
          }
        }
        if (request.signal?.aborted) outcome = 'cancelled'
        if (ticket && ticket !== 'conflict' && outcome === 'allowed-once' &&
            !bindings.valid(ticket, runtime)) outcome = 'unavailable'
        await record('approval_decided', {
          decision: outcome,
          reason_code: outcome === 'allowed-once' ? 'approval_allowed_once'
            : outcome === 'rejected' ? 'approval_rejected' : 'approval_not_granted',
          detail_chars: typeof request.reason === 'string' ? request.reason.length : 0,
          labels: { source, decided_by: source === 'delegate' ? 'host' : 'plugin', approval_binding: binding },
        })
      } catch (error) {
        runtime.counters.auditBlocked += 1
        runtime.internalError('approval:audit', error)
        outcome = 'unavailable'
      }
      if (request.signal?.aborted) outcome = 'cancelled'
      if (ticket && ticket !== 'conflict') {
        const granted = bindings.settle(ticket, runtime, outcome === 'allowed-once')
        if (outcome === 'allowed-once' && !granted) outcome = 'unavailable'
      }
      runtime.count(outcome === 'allowed-once' ? 'allow' : 'deny', id)
      return outcome
    }, { prepend: true })
    return true
  } catch (error) {
    root.internalError('approval:register', error)
    return false
  }
}

/** Tool name of a request, defensively (a malformed event must not throw). */
function nameOf(request: ApprovalRequestLike | undefined): string {
  const name = request?.toolName
  return typeof name === 'string' && name.length > 0 ? name : 'unknown'
}

/** Session id carried by the request's agent, when the host provided one. */
function sessionIdOf(request: ApprovalRequestLike | undefined): string | undefined {
  const agent = request?.agent as { session?: { id?: unknown } } | undefined
  const id = agent?.session?.id
  return typeof id === 'string' && id.length > 0 ? id : undefined
}

/** Whether this (session, tool) pair still holds an unused one-time grant. */
function grantIsAvailable(runtime: Runtime, session: string, toolName: string): boolean {
  const grants = grantsOf(runtime)
  const key = JSON.stringify([session, toolName])
  if (grants.size >= MAX_GRANTS || grants.has(key)) return false
  grants.add(key)
  return true
}

/**
 * Per-runtime grant memory.
 *
 * Keyed by runtime identity so two plugin instances in one process (tests do
 * this) cannot share grants, and so the set is released with the runtime.
 */
const GRANT_SETS = new WeakMap<Runtime, Set<string>>()

/** Get (or create) the grant set of one runtime. */
function grantsOf(runtime: Runtime): Set<string> {
  let grants = GRANT_SETS.get(runtime)
  if (grants === undefined) {
    grants = new Set<string>()
    GRANT_SETS.set(runtime, grants)
  }
  return grants
}

/** Whether the deployment's tool policy already refuses this tool by name or tag. */
function toolIsDenied(runtime: Runtime, toolName: string): boolean {
  const cfg = runtime.config.tools
  if (matchNamePattern(toolName, cfg.denyTools)) return true
  if (cfg.denyTags.length === 0) return false
  const tags = resolveTags(toolName, cfg.tagOverrides)
  return tags.some((tag) => cfg.denyTags.includes(tag))
}
