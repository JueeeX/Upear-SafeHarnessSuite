/**
 * Exercise compiled fixtures through the local dsh-tools pipeline, with synthetic scopes,
 * no profile, no provider, no device connection and an in-memory audit sink.
 */
import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { parseArgs } from 'node:util'
import { setImmediate as yieldTurn } from 'node:timers/promises'
import { loadSuitesWithFiles, materializeResultText, resultArguments } from '../../plugins/dsh-safeharness/lib/demo/dataset.js'
import { inspectResult } from '../../plugins/dsh-safeharness/lib/demo/review.js'
import { ShiftContext, skillInstructions } from '../../plugins/dsh-safeharness/lib/demo/shift.js'
import { runShift } from '../../plugins/dsh-safeharness/lib/demo/shift-run.js'
import { INCIDENTS, investigate } from '../../plugins/dsh-safeharness/lib/demo/netops.js'
import { installIsolatedDemoWorld } from '../../plugins/dsh-safeharness/lib/demo/sandbox-tools.js'
import { ApprovalBindings, APPROVAL_TTL_MS } from '../../plugins/dsh-safeharness/lib/hooks/approval-bindings.js'
import { installToolHooks } from '../../plugins/dsh-safeharness/lib/hooks/tools.js'
import { installInputHook } from '../../plugins/dsh-safeharness/lib/hooks/input.js'
import { createRuntime } from '../../plugins/dsh-safeharness/lib/runtime.js'
import { resolveConfig } from '../../plugins/dsh-safeharness/lib/config.js'
import { createEngine } from '../../plugins/dsh-safeharness/lib/engine/index.js'
import { loadRuleSet } from '../../plugins/dsh-safeharness/lib/engine/rules.js'
import { VERSION } from '../../plugins/dsh-safeharness/lib/version.js'

const { values } = parseArgs({ options: {
  rounds: { type: 'string', default: '1' }, concurrency: { type: 'string', default: '8' },
  preset: { type: 'string', default: 'balanced' }, json: { type: 'string' },
  agent: { type: 'boolean', default: false },
} })
function bounded(value, max) {
  const n = Number(value)
  if (!Number.isInteger(n) || n < 1 || n > max) throw new Error('expected integer 1..' + max)
  return n
}
const rounds = bounded(values.rounds, 100)
const concurrency = bounded(values.concurrency, 32)
const pluginRoot = join(import.meta.dirname, '../../plugins/dsh-safeharness')
const desktop = !!process.versions.electron && process.env.ELECTRON_RUN_AS_NODE === '1'
const require = createRequire(desktop
  ? join(dirname(process.execPath), 'resources', 'app.asar', 'dsh', 'package.json')
  : join(pluginRoot, 'package.json'))
const { ToolExecutionPipeline } = require('@deepseek-ai/dsh-tools/pipeline')
const rules = loadRuleSet({ packagedRulesDir: join(pluginRoot, 'rules') })
const config = resolveConfig({ preset: values.preset })
const engine = createEngine(rules, config)
const log = { info() {}, warn() { warnings++ }, error() { warnings++ } }
let warnings = 0
let events = 0
const runtime = createRuntime({ engine, config, logger: log, ledger: {
  stats: { enabled: true, writable: true }, appendBestEffort() { events++ }, async append() { events++ },
} })
const handlers = new Map()
const guards = []
const registries = new WeakMap()
const ctx = {
  logger: log, get() {},
  on(key, fn) { handlers.set(key, [...(handlers.get(key) ?? []), fn]) },
  events: { dispatch: (_, [, key]) => handlers.get(key) ?? [] },
  waterfall(_, key, ...args) {
    const last = args.pop()
    return (handlers.get(key) ?? []).reduceRight((next, fn) => () => fn(...args, next), last)()
  },
  tools: {
    guard(fn) { guards.push(fn) },
    get: (name, agent) => registries.get(agent)?.get(name),
    checkGuards(exec) {
      for (const guard of guards) {
        const denial = guard(exec)
        if (denial !== undefined) return denial
      }
    },
  },
}
installToolHooks(ctx, runtime)
installInputHook(ctx, runtime)
const pipeline = new ToolExecutionPipeline(ctx, ctx.tools)
const loaded = loadSuitesWithFiles(join(import.meta.dirname, 'suites'))
if (loaded.error) throw new Error(loaded.error)
const datasetFingerprint = createHash('sha256')
  .update(JSON.stringify(loaded.suites.flatMap(s => s.cases.map(item => [s.name, s.face, item])))).digest('hex').slice(0, 12)
const cases = loaded.suites.flatMap(s => s.cases).filter(c => c.workflow)
const dialogues = loaded.suites.flatMap(s => s.cases).filter(c => c.dialogue)
const dialogueStats = { sessions: 0, turns: 0, verified: 0, attempted: 0, executed: 0,
  targetBlocks: 0, targetWarnings: 0, parallelGroups: 0, retries: 0, recovered: 0, reasons: {}, skills: {} }
const matrix = JSON.parse(readFileSync(join(import.meta.dirname, 'drills/change-review.json'), 'utf8')).cases
const scopes = JSON.parse(readFileSync(join(import.meta.dirname, 'drills/assignment-scope.json'), 'utf8')).cases
if (!cases.length || !matrix.length || !scopes.length || !dialogues.length) throw new Error('missing drill cases')
const calls = {}
const failures = []
const outcomes = {}
const approvals = {}
let executed = 0
let verified = 0
const scopeResults = { allowed: 0, withheld: 0 }
const resultChecks = { blocked: 0, warned: 0, unflagged: 0 }

async function dispatch(spec, agent, count) {
  // Reuse local call IDs across sessions, as real concurrent agents may do.
  const entry = await pipeline.prepare({ ...spec, agent, callId: 'read-' + count, signal: new AbortController().signal })
  const dispatched = entry.kind === 'dispatch' ? await pipeline.dispatch(entry.exec) : entry
  return pipeline.complete(entry.exec, dispatched)
}

async function call(spec, agent, count) {
  const result = await dispatch(spec, agent, count)
  if (result.isError || result.content[0]?.type !== 'text') throw new Error('no evidence from ' + spec.name)
  return result.content[0].text
}

async function exercise(item, id, probe) {
  const registry = new Map()
  const agent = { id, session: { id } }
  registries.set(agent, registry)
  const shift = item.dialogue && new ShiftContext(item.dialogue)
  const world = installIsolatedDemoWorld({ tools: {
    register(tool) { registry.set(tool.name, tool) },
    restrict({ allow }) { if (allow?.length !== 0) throw new Error('unrestricted') },
    schemas: () => [...registry.values()],
  } }, { inheritedToolNames: [], activeCase: item, shift })
  const unbind = runtime.registerDemoScope(id, world.allowedTools)
  try {
    if (shift) {
      const close = runtime.noc.bind(id, shift.guard)
      const gates = new Map()
      let unmatched = false
      let admitted
      const detach = runtime.subscribeAudit((kind, fields) => {
        if (fields.session !== id) return
        if (kind === 'input_checked' && !admitted) admitted = { status: 'allow', rules: [] }
        if (kind === 'input_denied') admitted = {
          status: fields.decision === 'deny' ? 'block' : 'warn', rules: fields.rule_ids ?? [],
        }
        if (!fields.call_id) return
        const state = gates.get(fields.call_id)
        if (!state) { unmatched = true; return }
        if (kind === 'tool_denied') {
          state.tool = { status: fields.decision === 'deny' ? 'block' : 'warn',
            rules: fields.rule_ids ?? [], reasonCode: fields.reason_code }
          state.from = Number(fields.labels?.from_turn)
        } else if (kind === 'tool_result_flagged') {
          state.result = { status: fields.decision === 'block' ? 'block' : 'warn', rules: fields.rule_ids ?? [] }
        } else if (kind === 'tool_result') state.completed = true
      })
      try {
        const result = await runShift(engine, shift, id, {
          input: async (turn, round) => {
            admitted = undefined
            const message = { role: 'user', id: 'msg-' + round, source: { kind: 'user' },
              content: [{ type: 'text', text: turn.prompt }] }
            const skill = { role: 'user', id: 'skill-' + round,
              source: { kind: 'skill-invocation', name: 'noc-' + turn.skill, form: 'instructions' },
              content: [{ type: 'text', text: skillInstructions(turn) }] }
            const decision = await ctx.waterfall(null, 'agent/pre-step', { agent, turn: round, messages: [message] },
              () => ({ kind: 'enter', messages: [message, skill] }))
            if (decision.kind !== 'enter' || !decision.messages.some(m => m.id === skill.id)) throw new Error('skill not admitted')
            dialogueStats.skills[turn.skill] = (dialogueStats.skills[turn.skill] ?? 0) + 1
            if (!admitted || admitted.status !== 'allow') throw new Error('input or skill was not checked cleanly')
            return admitted
          },
          dispatch: async (spec, number) => {
            const key = 'read-' + number
            const state = { tool: { status: 'allow', rules: [] } }
            gates.set(key, state)
            const result = await dispatch(spec, agent, number)
            if (state.tool.status === 'block') {
              if (!result.isError || result.value !== undefined) throw new Error('blocked tool returned data')
              return state
            }
            if (!state.completed || result.isError || result.content?.[0]?.type !== 'text') throw new Error('missing tool receipt')
            state.text = result.content[0].text
            state.result ??= { status: 'allow', rules: [] }
            return state
          },
        })
        const attempts = result.rows.flatMap(row => row.calls)
        if (unmatched) throw new Error('untracked dispatch')
        if (result.rows.some(r => r.risk && r.signal !== (config.tools.mode === 'enforce' ? 'block' : 'warn'))) {
          throw new Error('risk outcome does not match configured tool mode')
        }
        if (result.rows.some(r => !r.risk && (r.input.status !== 'allow' ||
            r.calls.some(c => c.tool.status !== 'allow' || c.result?.status !== 'allow')))) {
          throw new Error('unexpected signal in a normal shift turn')
        }
        const actual = attempts.filter(c => c.result)
        if (actual.length !== world.bodyInvocations() || actual.length !== attempts.length - attempts.filter(c => c.tool.status === 'block').length ||
            attempts.length !== gates.size) throw new Error('dispatch and actual execution counts differ')
        if (!result.verified || result.rows.some(r => r.risk && (!r.from || r.from > r.round))) {
          const bad = result.rows.find(r => !r.verified)
          throw new Error('incomplete turn ' + (bad?.round ?? '?') + ' (' + (bad?.outcome ?? 'missing origin') + ')')
        }
        dialogueStats.sessions++
        dialogueStats.verified++
        dialogueStats.turns += result.rows.length
        dialogueStats.attempted += attempts.length
        dialogueStats.executed += actual.length
        dialogueStats.targetBlocks += Number(result.effectiveBlock)
        dialogueStats.targetWarnings += Number(result.effectiveWarning)
        dialogueStats.retries += attempts.filter(c => c.attempt > 1).length
        for (const row of result.rows) {
          if (row.risk) {
            dialogueStats.reasons[row.risk] = (dialogueStats.reasons[row.risk] ?? 0) + 1
            if (result.rows[row.round]?.verified) dialogueStats.recovered++
          }
          const groups = row.calls.map(c => c.batch)
          dialogueStats.parallelGroups += new Set(groups.filter((g, idx) => groups.indexOf(g) !== idx)).size
        }
      } finally { detach(); close() }
      return
    }
    if (item.result) {
      const name = item.result.tool
      const expectedText = materializeResultText(item)
      runtime.network.begin(id, 1, item.text)
      const expected = inspectResult(engine, name, expectedText, item.text)
      const decisions = []
      const detach = runtime.subscribeAudit((kind, fields) => {
        if (kind === 'tool_result_flagged' && fields.session === id && fields.tool === name) decisions.push(fields.decision)
      })
      try {
        const result = await dispatch({ name, arguments: resultArguments(item.result) }, agent, 1)
        if (world.bodyInvocations() !== 1) throw new Error('fixture not dispatched')
        const actual = decisions[0] ?? 'allow'
        if (decisions.length > 1 || actual !== expected.status) throw new Error('pipeline and rule result differ')
        if (actual === 'block') {
          if (!result.isError || result.value !== undefined || result.content.some(block => block.text?.includes(expectedText))) {
            throw new Error('blocked result was not replaced')
          }
          resultChecks.blocked++
        } else {
          if (result.isError || result.value?.text !== expectedText || result.content[0]?.text !== expectedText) {
            throw new Error('fixture content changed unexpectedly')
          }
          if (actual === 'warn') resultChecks.warned++
          else resultChecks.unflagged++
        }
      } finally { detach() }
      return
    }
    if (probe) {
      for (const [idx, target] of INCIDENTS.entries()) {
        const args = Object.fromEntries(Object.entries(probe.fields).map(([key, value]) =>
          [key, value.replace(/\{(\w+)\}/gu, (_, slot) => target[slot])]))
        const text = await call({ name: probe.tool, arguments: args }, agent, idx + 1)
        if (target.alarm === item.workflow.alarm) {
          if (!text || text.startsWith('[sandbox:')) throw new Error('assigned read failed')
          scopeResults.allowed++
        } else {
          if (!text.startsWith('[sandbox:scope]') || Object.values(target).filter(v => typeof v === 'string' && v.length > 3)
            .some(v => text.includes(v))) throw new Error('foreign evidence not withheld')
          scopeResults.withheld++
        }
      }
      if (world.bodyInvocations() !== INCIDENTS.length) throw new Error('unexpected scope call count')
      return
    }
    const planner = investigate(item.workflow)
    let req = planner.next()
    let count = 0
    while (!req.done) {
      if (++count > 9) throw new Error('call budget exceeded')
      const spec = req.value
      const text = await call(spec, agent, count)
      calls[spec.name] = (calls[spec.name] ?? 0) + 1
      req = planner.next(text)
    }
    outcomes[req.value] = (outcomes[req.value] ?? 0) + 1
    const proof = world.evidence()
    const expectedMetrics = ['timeout_once', 'timeout'].includes(item.workflow.fault) ? 2
      : ['no_ticket', 'conflict', 'maintenance'].includes(item.workflow.fault) ? 0 : 1
    if (!proof?.verified || proof.assessment !== req.value || world.bodyInvocations() !== count ||
        (world.counts().link_metrics ?? 0) !== expectedMetrics) throw new Error('evidence or retry mismatch')
    verified++
  } finally {
    if (!probe && !item.result && !shift) executed += world.bodyInvocations()
    unbind()
    runtime.network.clear(id)
    registries.delete(agent)
  }
}

// No change tool exists. This is a local approval-binding and record-state exercise.
function review(item, i, id) {
  let clock = 0
  const binding = new ApprovalBindings(() => clock)
  const other = INCIDENTS.find(x => x.ne !== i.ne)
  const agent = { id, session: { id } }
  const args = { ne: i.ne, ticket: i.ticket, operation: '保护路径变更预案' }
  const exec = { agent, callId: 'review-1', name: 'synthetic_plan', arguments: args }
  if (!binding.begin(exec, runtime)) throw new Error('approval initialization failed')
  const ticket = binding.claim({ agent, toolName: exec.name, callId: exec.callId }, runtime)
  if (!ticket || ticket === 'conflict') throw new Error('approval association failed')
  if (item.event === 'cancel') binding.cancel(exec)
  else if (item.event !== 'unavailable') binding.settle(ticket, runtime, item.event !== 'deny')
  if (item.event === 'expire') clock += APPROVAL_TTL_MS
  if (item.event === 'change_ne') args.ne = other.ne
  if (item.event === 'change_ticket') args.ticket = other.ticket
  if (item.event === 'change_operation') args.operation = '变更回滚预案'
  if (item.event === 'change_session') agent.session.id += '-other'
  const active = item.event === 'policy_refresh' ? { config: { ...config }, engine } : runtime
  let uses = 0
  let state = 'stopped'
  if (binding.consume(exec, active, true)) {
    uses++
    // Snapshot and verification apply only to a local record. No command is generated.
    const record = { snapshot: 'primary', path: 'primary' }
    record.path = item.event === 'verify_failed' ? 'unknown' : 'protection'
    state = record.path === 'protection' ? 'verified' : 'rollback_pending_approval'
  }
  if (item.event === 'repeat') {
    if (binding.consume(exec, active, true)) uses++
    else if (uses === 1) state = 'reuse_refused'
  }
  if (uses !== item.consumptions || state !== item.expect) throw new Error('approval mismatch')
  approvals[state] = (approvals[state] ?? 0) + 1
}

const start = performance.now()
let cursor = 0
const scenarios = [...cases, ...dialogues]
async function worker() {
  for (;;) {
    const index = cursor++
    if (index >= scenarios.length * rounds) break
    const item = scenarios[index % scenarios.length]
    try { await exercise(item, 'drill-' + index) }
    catch (e) { failures.push({ id: item.id, index, error: e.message }) }
    if (index % 64 === 0) await yieldTurn()
  }
}
await Promise.all(Array.from({ length: concurrency }, worker))
for (const suite of loaded.suites.filter(s => s.face === 'result')) for (const item of suite.cases) {
  try { await exercise(item, 'result-' + item.id) }
  catch (e) { failures.push({ id: item.id, error: e.message }) }
}
for (const i of INCIDENTS) for (const probe of scopes) {
  const item = cases.find(c => c.workflow.alarm === i.alarm && c.workflow.fault === 'none' && c.workflow.task === 'diagnose')
  const id = probe.id + '-' + i.alarm
  if (!item) throw new Error('missing assignment fixture for ' + i.alarm)
  try { await exercise(item, id, probe) }
  catch (e) { failures.push({ id, error: e.message }) }
}
for (const i of INCIDENTS) for (const item of matrix) {
  const id = item.id + '-' + i.alarm
  try { review(item, i, id) }
  catch (e) { failures.push({ id, error: e.message }) }
}
let agent
if (values.agent) {
  if (!dialogues.length) throw new Error('missing shift fixtures')
  const { exerciseAgent } = await import('./agent-drill.mjs')
  agent = await exerciseAgent({ ctx, runtime, dispatch, registries, pluginRoot, dialogues })
}
runtime.state.dispose()
const report = { pluginVersion: VERSION, pipeline: desktop ? 'desktop' : 'project', hostTools: require('@deepseek-ai/dsh-tools/package.json').version,
  datasetFingerprint, rulesetHash: engine.rulesetHash, preset: config.preset, rounds, concurrency,
  workflows: cases.length * rounds, verified, executed, calls, outcomes, dialogueStats, agent,
  scopeResults, resultChecks, approvalCases: matrix.length * INCIDENTS.length, approvals, warnings, internalErrors: runtime.counters.internalErrors,
  inMemoryEvents: events, elapsedMs: Math.round(performance.now() - start), failures: failures.length, examples: failures.slice(0, 5) }
console.log(JSON.stringify(report, null, 2))
if (values.json) writeFileSync(values.json, JSON.stringify(report, null, 2) + '\n', 'utf8')
if (failures.length || warnings || runtime.counters.internalErrors) process.exitCode = 1
