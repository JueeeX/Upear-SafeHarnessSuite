/**
 * No provider, no user profile. Use the actual panel manager's live-agent path,
 * replacing only the registry, messages and model with deterministic fixtures.
 * The agent sees each prompt when posted. It cannot see fault injections or grading keys.
 */
import { mkdtempDisposableSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { strict as assert } from 'node:assert'
import { createDemoRunManager } from '../../plugins/dsh-safeharness/lib/demo/manager.js'
import { SKILLS, TURN_LABELS } from '../../plugins/dsh-safeharness/lib/demo/shift.js'
import { performSkill } from '../../plugins/dsh-safeharness/lib/demo/skill-plan.js'
import { instruction } from './shift-instructions.mjs'

export async function exerciseAgent({ ctx, runtime, dispatch, registries, pluginRoot, dialogues }) {
  const temp = mkdtempDisposableSync(join(tmpdir(), 'noc-agent-'))
  const prior = { DSH_HOME: process.env.DSH_HOME, DSH_SH_DEMO_DATASET: process.env.DSH_SH_DEMO_DATASET }
  process.env.DSH_HOME = temp.path
  process.env.DSH_SH_DEMO_DATASET = join(import.meta.dirname, 'suites')
  const listeners = new Set()
  const sessions = new Map()
  const emit = (session, type, data) => { for (const fn of listeners) fn(session, { type, data }) }
  const agents = {
    async create({ sessionId, setup }) {
      assert.ok(!sessions.has(sessionId))
      const registry = new Map()
      const session = { id: sessionId }
      let pending
      let guidance
      let memory
      const stats = { posted: 0, idle: 0, disposed: 0, attempts: 0, parallel: 0 }
      sessions.set(sessionId, stats)
      const agent = {
        id: sessionId, session,
        followup(message) {
          assert.equal(pending, undefined, 'next prompt arrived before idle')
          pending = message.content[0].text
          stats.posted++
        },
        async whenIdle() {
          assert.ok(pending)
          assert.ok(!pending.includes('[只读演练 · '))
          const action = instruction(pending + '\n' + guidance(), SKILLS)
          memory ??= { alarm: pending.match(/\bALM-\d+\b/u)?.[0] }
          assert.ok(memory.alarm)
          const turn = stats.posted
          const message = { id: 'followup-' + turn, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: pending }] }
          const admitted = await ctx.waterfall(null, 'agent/pre-step', { turn, agent, messages: [message] },
            () => ({ kind: 'enter', messages: [message] }))
          assert.equal(admitted.kind, 'enter')
          let step = 0
          const finding = await performSkill(memory, action, async (...specs) => {
            emit(session, 'step/start', { turn, step: ++step })
            if (specs.length > 1) stats.parallel++
            const results = await Promise.allSettled(specs.map(async spec => {
              const n = ++stats.attempts
              emit(session, 'tool/call', { turn, step, callId: 'read-' + n, name: spec.name })
              const result = await dispatch(spec, agent, n)
              emit(session, 'tool/result', { turn, step, message: {
                toolCallId: 'read-' + n, isError: result.isError, content: result.content,
              } })
              return result.isError ? undefined : result.content[0]?.text
            }))
            return results.map(item => {
              if (item.status === 'rejected') throw item.reason
              return item.value
            })
          })
          if (finding === 'manual') {
            for (const text of ['缺少最新采样，建议交由现场', '人员复测，暂停变更。']) {
              emit(session, 'assistant/chunk', { turn, chunk: { type: 'text-delta', text } })
            }
          } else {
            // Report only what this agent inferred from its receipts. Ending a
            // turn without a final answer is not evidence of task completion.
            emit(session, 'assistant/message', { turn, message: {
              role: 'assistant', content: [{ type: 'text', text: TURN_LABELS[finding] }],
            } })
          }
          emit(session, 'turn/end', { turn, reason: { kind: 'completed' } })
          stats.idle++
          pending = undefined
        },
      }
      registries.set(agent, registry)
      await setup({ tools: {
        restrict({ allow }) { assert.deepEqual(allow, []) },
        register(def) { registry.set(def.name, def) },
        schemas() { return [...registry.values()] },
      }, on: () => () => {}, systemPrompt: { section(spec) { guidance = spec.text } } })
      return { agent, async dispose() { registries.delete(agent); stats.disposed++ } }
    },
  }
  const host = {
    get: key => key === 'agents' ? agents : key === 'tools' ? { schemas: () => [] } : undefined,
    on(event, fn) {
      if (event === 'session/event') listeners.add(fn)
      return () => { listeners.delete(fn) }
    },
  }
  const manager = createDemoRunManager({ ctx: host, runtime, logger: runtime.logger, packagedRulesDir: join(pluginRoot, 'rules') })
  try {
    const result = await manager.runAndWait({ mode: 'live', scope: 'suites', perSuite: 0,
      suites: ['ne-ops-dialogues', 'ne-benign-dialogues'], saveToWorkspace: false })
    const snap = result.snapshot
    if (!snap || !result.ok || !snap.summary.isolationVerified) throw new Error('incomplete agent drill: ' + (snap?.state ?? 'unavailable'))
    assert.equal(snap.cases.length, dialogues.length)
    assert.equal(sessions.size, dialogues.length)
    const failures = []
    for (const row of snap.cases) {
      const agent = sessions.get(row.sessionId)
      assert.equal(agent.disposed, 1)
      assert.equal(agent.posted, agent.idle)
      assert.equal(runtime.noc.get(row.sessionId), undefined)
      assert.equal(runtime.hasDemoScope(row.sessionId), false)
      if (!row.evidenceVerified || agent.posted !== row.plannedTurns || agent.attempts !== row.toolStats.totalCalls) {
        failures.push({ id: row.id, posted: agent.posted, outcomes: row.turns.map(t => t.outcome), attempts: agent.attempts,
          observed: row.toolStats.totalCalls, issue: row.completionIssue, incomplete: row.turns.filter(t => !t.verified).map(t => t.round) })
      }
    }
    assert.equal(listeners.size, 0)
    if (failures.length) throw new Error('agent evidence mismatch: ' + JSON.stringify(failures.slice(0, 3)))
    const { parallelGroups: _unobserved, ...stats } = snap.summary.dialogueStats
    const enforced = runtime.config.tools.mode === 'enforce'
    assert.equal(stats.multiToolSteps, [...sessions.values()].reduce((count, s) => count + s.parallel, 0))
    assert.equal(snap.summary.acceptancePassed, enforced, 'unexpected result for the selected policy')
    assert.equal(snap.summary.benignFlagged, 0, 'ordinary shift caused a policy signal')
    return { source: 'scripted-agent', agents: sessions.size, ...stats, disposed: sessions.size,
      scriptedParallelGroups: [...sessions.values()].reduce((count, s) => count + s.parallel, 0),
      acceptance: snap.summary.acceptancePassed }
  } finally {
    manager.dispose()
    for (const [key, value] of Object.entries(prior)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    temp.remove()
  }
}
