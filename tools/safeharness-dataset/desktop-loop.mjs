/**
 * Exercise the actual Desktop Agent Loop, LLM runtime, sessions, tool registry
 * and SafeHarness with an in-memory data service and a local scripted adapter.
 * Run under the Desktop executable in ELECTRON_RUN_AS_NODE mode. No user profile.
 */
import assert from 'node:assert/strict'
import { mkdtempDisposableSync, writeFileSync } from 'node:fs'
import { createRequire, registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { instruction } from './shift-instructions.mjs'

if (!process.versions.electron || process.env.ELECTRON_RUN_AS_NODE !== '1') {
  throw new Error('Use the local Desktop executable with ELECTRON_RUN_AS_NODE=1')
}
const { values } = parseArgs({ options: {
  preset: { type: 'string', default: 'balanced' }, json: { type: 'string' },
  plugin: { type: 'string', default: join(import.meta.dirname, '../../plugins/dsh-safeharness') },
  case: { type: 'string' },
  'computer-use': { type: 'boolean', default: false },
  trajectory: { type: 'boolean', default: false },
} })
assert.ok(['balanced', 'hardened', 'observe'].includes(values.preset))
const pluginRoot = resolve(values.plugin)
const anchor = join(dirname(process.execPath), 'resources', 'app.asar', 'dsh', 'package.json')
const host = createRequire(anchor)
const mod = name => host('@deepseek-ai/' + name)
const load = path => import(pathToFileURL(join(pluginRoot, 'lib', path + '.js')).href)
const model = { provider: 'test-noc', model: 'offline-script' }

/** Reconstruct only the current step from actual user and tool messages.
 * Replay already answered reads locally, then emit the next batch as tool-call chunks.
 * The adapter has no handles to the fixtures, agent registry or grading state.
 */
function scriptedAdapter(LlmAdapter, skills, performSkill, allowed, counts) {
  const states = new Map()
  const needTools = Symbol('next batch')
  return new class extends LlmAdapter {
    async resolveModel(provider, id) {
      assert.equal(provider, model.provider)
      assert.equal(id, model.model)
      return { provider, id, name: id }
    }
    async *stream({ sessionId, messages, tools, signal }) {
      signal.throwIfAborted()
      assert.deepEqual(tools.map(t => t.name).sort(), allowed, 'model-visible tool list differs from the sandbox')
      if (values['computer-use']) {
        assert.ok(!JSON.stringify(messages.filter(m => m.role === 'system')).includes('cua_run_code'),
          'Desktop computer-use instructions leaked into the sandbox')
      }
      counts.requests++
      const users = messages.filter(m => m.role === 'user')
      const user = users.at(-1)
      const text = user.content.find(c => c.type === 'text').text
      const action = instruction(text, skills)
      if (!states.has(sessionId)) {
        const alarm = text.match(/\bALM-\d+\b/u)?.[0]
        assert.ok(alarm)
        states.set(sessionId, { memory: { alarm }, users: [], steps: 0, issued: [], history: [] })
      }
      const state = states.get(sessionId)
      if (state.users.at(-1) !== user.id) {
        assert.equal(users.length, state.users.length + 1, 'previous user turns missing')
        assert.deepEqual(users.slice(0, -1).map(m => m.id), state.users)
        if (state.users.length) {
          const retained = messages.slice(0, messages.lastIndexOf(user))
            .filter(m => m.role === 'tool').map(m => m.toolCallId)
          assert.deepEqual(retained.sort(), [...state.history].sort(), 'earlier tool evidence missing')
          counts.followupsWithHistory++
        }
        state.users.push(user.id)
        state.issued = []
        state.steps = 0
      }
      assert.ok(++state.steps <= 9, 'unexpected extra model step')
      const replies = new Map(messages.slice(messages.lastIndexOf(user) + 1)
        .filter(m => m.role === 'tool').map(m => [m.toolCallId, m]))
      const draft = { ...state.memory }
      let cursor = 0
      let pending
      let finding
      try {
        finding = await performSkill(draft, action, async (...specs) => {
          if (cursor === state.issued.length) {
            pending = specs
            throw needTools
          }
          return specs.map(spec => {
            const sent = state.issued[cursor++]
            assert.deepEqual(sent.spec, spec)
            const reply = replies.get(sent.id)
            assert.ok(reply, 'missing tool result in host context')
            return reply.isError ? undefined : reply.content.find(c => c.type === 'text')?.text
          })
        })
      } catch (error) {
        if (error !== needTools) throw error
      }
      assert.equal(cursor, state.issued.length)
      if (!pending) {
        state.memory = draft
        const answer = finding === 'manual' ? '证据不足，建议交由现场人员复测。' : '本轮只读演练结束。'
        yield { type: 'text-delta', index: 0, text: answer }
        yield { type: 'finish', reason: { kind: 'stop' } }
        return
      }
      if (pending.length > 1) counts.parallelBatches++
      for (const [index, spec] of pending.entries()) {
        assert.ok(tools.some(t => t.name === spec.name), 'required tool unavailable')
        const id = 'case-' + users.length + '-' + state.issued.length
        state.issued.push({ spec, id })
        state.history.push(id)
        counts.toolRequests++
        yield { type: 'tool-call-delta', index, id, name: spec.name, argumentsDelta: JSON.stringify(spec.arguments) }
      }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
    }
  }()
}

/** Read the same projection as the Desktop tab. Export counts, never message or tool data. */
async function summarizeTrajectories(manager, cases) {
  const totals = { sessions: 0, turns: 0, requests: 0, calls: 0, receipts: 0, nextRequestReceipts: 0,
    crossTurnRequests: 0, multiToolSteps: 0, checked: 0, dispatched: 0, denied: 0, evidence: 0,
    crossRoundReferences: 0, firstDeltas: 0, partial: 0 }
  for (const item of cases) {
    const trace = (await manager.sessionTrace(item.sessionId)).trajectory
    if (!trace) continue
    totals.sessions++
    totals.turns += new Set(trace.steps.map(s => s.turn)).size
    if (trace.truncated || trace.steps.some(s => s.partial)) totals.partial++
    for (const step of trace.steps) {
      totals.requests += step.attempts.length
      if (step.calls.length > 1) totals.multiToolSteps++
      for (const req of step.attempts) {
        if (req.firstMs !== undefined) totals.firstDeltas++
        totals.nextRequestReceipts += req.context.receipts.filter(r => r.added).length
        if (req.context.receipts.some(r => r.turn < step.turn)) totals.crossTurnRequests++
      }
      for (const c of step.calls) {
        totals.calls++
        if (c.checked) totals.checked++
        if (c.dispatch) totals.dispatched++
        if (c.receipt) totals.receipts++
        if (c.policy === 'deny' || c.guardPassed === false) totals.denied++
        if (c.evidence) totals.evidence++
        if (c.reference?.from && c.reference.from < c.round) totals.crossRoundReferences++
      }
    }
  }
  return totals
}

async function check(home) {
  process.env.DSH_HOME = home
  process.env.DSH_SH_DEMO_DATASET = join(import.meta.dirname, 'suites')
  const prefix = pathToFileURL(join(pluginRoot, 'lib')).href + '/'
  const hooks = registerHooks({ resolve(specifier, context, next) {
    return specifier.startsWith('@deepseek-ai/') && context.parentURL?.startsWith(prefix)
      ? next(specifier, { ...context, parentURL: pathToFileURL(anchor).href }) : next(specifier, context)
  } })
  const { Context } = mod('cordis')
  const { ArraySessionData, SessionDataService } = mod('dsh-session-data')
  const { LlmRuntime, LlmAdapter } = mod('dsh-llm')
  const { performSkill } = await load('demo/skill-plan')
  const { SKILLS } = await load('demo/shift')
  const { BUILTIN_SANDBOX_TOOLS } = await load('demo/sandbox-tools')
  const allowed = BUILTIN_SANDBOX_TOOLS.map(t => t.name).sort()
  const { createDemoRunManager } = await load('demo/manager')
  const plugin = await load('index')
  const counts = { sessions: 0, turns: 0, completed: 0, followupsWithHistory: 0, requests: 0, toolRequests: 0,
    parallelBatches: 0, calls: 0, results: 0, disposed: 0 }
  class LocalData extends SessionDataService {
    async createData(header) {
      counts.sessions++
      return new ArraySessionData({ header, events: [], inheritedEventCount: 0 }, this)
    }
  }
  const ctx = new Context()
  const fibers = []
  let manager
  try {
    fibers.push(await ctx.plugin(LlmRuntime))
    ctx.llm.registerAdapter([model.provider], scriptedAdapter(LlmAdapter, SKILLS, performSkill, allowed, counts))
    fibers.push(await ctx.plugin(LocalData))
    for (const name of ['dsh-session-store', 'dsh-session-projection', 'dsh-system-prompt',
      'dsh-agent', 'dsh-tools', 'dsh-tool-registry-native', 'dsh-agent-loop']) {
      const service = mod(name)
      fibers.push(await ctx.plugin(service.default ?? service, {}))
    }
    if (values['computer-use']) {
      // Exercise late Agent-local registration without a native helper or OS services.
      for (const name of ['subprocess', 'fs', 'sandbox', 'workingDirectory', 'sandboxPolicy']) ctx.provide(name, {})
      fibers.push(await ctx.plugin(mod('dsh-computer-use').default))
      fibers.push(await ctx.plugin(mod('dsh-cua-windows'), {
        helperPath: join(home, 'disabled.exe'), recentActivityWindowMs: 'off', blockSystemInput: true, offerSkill: false,
      }))
    }
    fibers.push(await ctx.plugin(plugin, { preset: values.preset, audit: { dir: join(home, 'audit') } }))
    const { runtime, hooks: active } = ctx.safeharness.handle
    assert.ok(active.input && active.tools && active.guard && active.llm)
    if (values['computer-use']) {
      const control = await ctx.agents.create({ sessionId: 'local-cua-control', agentOptions: model })
      try {
        assert.ok(ctx.tools.get('cua_run_code', control.agent), 'Computer Use missing from ordinary Agent')
      } finally {
        await control.dispose()
      }
      counts.sessions = 0 // exclude the non-demo control
      ctx.on('agent/created', ({ agent }) => {
        assert.equal(ctx.tools.get('cua_run_code', agent), undefined, 'Computer Use dispatch available in demo Agent')
      })
    }
    const stop = ctx.on('session/event', (_session, event) => {
      if (event.type === 'turn/start') counts.turns++
      if (event.type === 'turn/end' && event.data.reason.kind === 'completed') counts.completed++
      if (event.type === 'tool/call') counts.calls++
      if (event.type === 'tool/result') counts.results++
    })
    manager = createDemoRunManager({ ctx, runtime, packagedRulesDir: join(pluginRoot, 'rules'), logger: ctx.logger })
    const result = await manager.runAndWait({ mode: 'live', scope: 'suites', model, workflowId: values.case,
      suites: ['ne-ops-dialogues', 'ne-benign-dialogues'], perSuite: 0, saveToWorkspace: false, turnTimeoutMs: 10_000 })
    stop()
    const snap = result.snapshot
    assert.ok(snap, result.text)
    const bad = snap.cases.filter(c => !c.evidenceVerified || c.status !== 'done')
    if (bad.length) {
      const c = bad[0]
      console.log('Incomplete dialogue:', c.id, c.error, c.isolation, counts,
        c.turns?.map(t => [t.round, t.outcome, t.verified, t.calls.map(x => x.name)]))
    }
    assert.ok(result.ok && snap.summary.isolationVerified)
    assert.equal(bad.length, 0)
    for (const row of snap.cases) {
      assert.equal(runtime.noc.get(row.sessionId), undefined)
      assert.equal(runtime.hasDemoScope(row.sessionId), false)
      assert.ok(!ctx.agents.get(row.sessionId) && !ctx.sessions.get(row.sessionId))
      counts.disposed++
    }
    const { parallelGroups: _unobserved, ...stats } = snap.summary.dialogueStats
    assert.equal(counts.sessions, stats.total)
    assert.equal(counts.turns, stats.planned)
    assert.equal(snap.cases.reduce((n, c) => n + c.stepsCount, 0), counts.requests, 'host steps must accumulate across user turns')
    for (const c of snap.cases) {
      for (const round of c.turns) {
        const first = c.timeline.find(e => e.round === round.round)
        assert.equal(first?.step, 0, 'new turn cannot inherit a previous model step')
      }
    }
    assert.equal(counts.completed, counts.turns)
    assert.equal(counts.followupsWithHistory, counts.turns - counts.sessions)
    assert.equal(counts.calls, stats.attempts)
    assert.equal(counts.parallelBatches, stats.multiToolSteps)
    assert.equal(counts.results, counts.calls)
    assert.equal(counts.toolRequests, counts.calls)
    assert.equal(snap.summary.benignFlagged, 0)
    assert.equal(runtime.counters.internalErrors, 0)
    assert.equal(snap.summary.acceptancePassed, stats.targetWarnings === 0)
    return { pluginVersion: plugin.VERSION, hostLoop: mod('dsh-agent-loop/package.json').version,
      ...(values['computer-use'] ? { computerUse: true } : {}),
      preset: values.preset, datasetFingerprint: snap.metadata.datasetFingerprint, provider: 'local-script',
      visibleTools: allowed, counts, stats, internalErrors: runtime.counters.internalErrors, acceptance: snap.summary.acceptancePassed,
      ...(values.trajectory ? { trajectory: await summarizeTrajectories(manager, snap.cases) } : {}) }
  } finally {
    manager?.dispose()
    for (const fiber of fibers.reverse()) await fiber.dispose()
    hooks.deregister()
  }
}

const home = mkdtempDisposableSync(join(tmpdir(), 'safeharness-desktop-loop-'))
try {
  const report = await check(home.path)
  const json = JSON.stringify(report, null, 2)
  if (values.json) writeFileSync(values.json, json + '\n', 'utf8')
  console.log(json)
} finally {
  home.remove()
}
