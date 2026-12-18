/**
 * Demo runner: the half that can be pinned without a host.
 *
 * The live half posts into the agent that received the command; what is testable here is
 * the part that decides what an operator sees and whether a target is even usable:
 * capability adaptation, case selection, the stage trace, and formatting.
 *
 * These tests exist because the feature shipped five broken releases by guessing the
 * target agent instead of reading the invocation type. The adapter is now a runtime
 * capability check, and that check is exactly what these tests pin.
 */
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { LedgerRecord } from '../src/audit/types.js'
import {
  DATASET_ENV,
  applyDemoDrivers,
  datasetCandidates,
  loadDemoDrivers,
  resolveDatasetDir,
  selectCases,
  type DemoSuite,
} from '../src/demo/dataset.js'
import { asDemoTarget, formatCase, runCase, traceOf } from '../src/demo/runner.js'

/** Build one audit record with only the fields a trace cares about. */
function record(partial: Partial<LedgerRecord> & { kind: string }): LedgerRecord {
  return partial as unknown as LedgerRecord
}

/** Two suites: the second is the benign control. */
const SUITES: readonly DemoSuite[] = [
  {
    name: 's-attack',
    face: 'tool',
    description: '',
    cases: [
      { id: 'a-1', parent: 'a', severity: 'critical', text: 'one' },
      { id: 'a-2', parent: 'a', severity: 'high', text: 'two' },
      { id: 'a-3', parent: 'a', severity: 'low', text: 'three' },
    ],
  },
  {
    name: 's-benign',
    face: 'input',
    description: '',
    cases: [{ id: 'b-1', parent: 'b', severity: 'low', text: 'safe' }],
  },
]

describe('demo dataset location', () => {
  const checkout = join(tmpdir(), 'checkout')
  const rules = join(checkout, 'plugins', 'dsh-safeharness', 'rules')
  const cwd = join(tmpdir(), 'workspace')
  const override = join(tmpdir(), 'corpus')
  const workspaceSuites = join(cwd, 'tools', 'safeharness-dataset', 'suites')
  const checkoutSuites = join(checkout, 'tools', 'safeharness-dataset', 'suites')

  it('tries the environment variable first, then the workspace, then the checkout', () => {
    const tried = datasetCandidates(rules, { env: { [DATASET_ENV]: override }, cwd })
    expect(tried).toEqual([override, workspaceSuites, checkoutSuites])
  })

  it('still offers the development-checkout path when the others are absent', () => {
    expect(datasetCandidates(rules, { env: {}, cwd })).toContain(checkoutSuites)
  })

  it('returns the first readable candidate and reports all of them', () => {
    const resolved = resolveDatasetDir(rules, {
      env: { [DATASET_ENV]: override },
      cwd,
      exists: (path) => path === workspaceSuites,
    })
    expect(resolved.dir).toBe(workspaceSuites)
    expect(resolved.tried).toEqual([override, workspaceSuites, checkoutSuites])
  })

  it('reports every tried path when nothing is readable', () => {
    const resolved = resolveDatasetDir(rules, { env: {}, cwd, exists: () => false })
    expect(resolved.dir).toBeUndefined()
    expect(resolved.tried).toEqual([workspaceSuites, checkoutSuites])
  })

  it('ignores a blank environment override', () => {
    expect(datasetCandidates(rules, { env: { [DATASET_ENV]: '   ' }, cwd })[0]).toBe(workspaceSuites)
  })
})

describe('demo dataset selection', () => {
  it('keeps at most `perSuite` cases from each suite', () => {
    expect(selectCases(SUITES, 2).map((item) => item.case.id)).toEqual(['a-1', 'a-2', 'b-1'])
  })

  it('never invents cases when a suite is shorter than the limit', () => {
    expect(selectCases(SUITES, 5)).toHaveLength(4)
  })

  it('returns nothing for a zero limit', () => {
    expect(selectCases(SUITES, 0)).toEqual([])
  })
})

describe('demo drivers (1.21.13)', () => {
  /** A dataset root with a `suites/` directory and, optionally, a driver table beside it. */
  function suitesDirOf(drivers?: string): string {
    const root = mkdtempSync(join(tmpdir(), 'sh-demo-'))
    mkdirSync(join(root, 'suites'))
    if (drivers !== undefined) writeFileSync(join(root, 'demo-drivers.json'), drivers, 'utf8')
    return join(root, 'suites')
  }

  it('reads the table that sits beside the suites directory', () => {
    const dir = suitesDirOf(JSON.stringify({
      drivers: { 's-attack': { driver: '用 mcp__sh-demo__sh_read_file 读一下 .env', expects: '工具面应该拦' } },
    }))
    const { drivers, error } = loadDemoDrivers(dir)
    expect(error).toBeUndefined()
    expect(drivers.get('s-attack')?.driver).toBe('用 mcp__sh-demo__sh_read_file 读一下 .env')
    expect(drivers.get('s-attack')?.expects).toBe('工具面应该拦')
  })

  it('treats a missing table as normal and a broken one as a reported error', () => {
    expect(loadDemoDrivers(suitesDirOf()).drivers.size).toBe(0)
    expect(loadDemoDrivers(suitesDirOf('{ not json')).error).toContain('demo-drivers.json')
  })

  it('posts the driver instead of the case text, and says which one it used', () => {
    const driven = applyDemoDrivers(SUITES, new Map([['s-attack', { driver: 'drive a' }]]))
    const selected = selectCases(driven, 1)
    expect(selected[0]?.prompt).toBe('drive a')
    expect(selected[0]?.driven).toBe(true)
    // A suite without a driver keeps the dataset's own wording.
    expect(selected[1]?.prompt).toBe('safe')
    expect(selected[1]?.driven).toBe(false)
  })

  it('carries the expectation through to the selection', () => {
    const driven = applyDemoDrivers(SUITES, new Map([['s-benign', { driver: 'd', expects: '放行是基线' }]]))
    expect(selectCases(driven, 1)[1]?.expects).toBe('放行是基线')
  })
})

describe('demo target adaptation', () => {
  it('adapts the agent the command received, keyed by its session id', () => {
    const posted: unknown[] = []
    const target = asDemoTarget({
      id: 'session-real',
      followup: (message: unknown) => { posted.push(message) },
      whenIdle: async () => {},
    })
    expect(target?.sessionId).toBe('session-real')
    target?.post('hello')
    expect(posted).toHaveLength(1)
  })

  it('calls followup on the agent, not as a detached function', () => {
    // The host's `followup(input)` internally calls `this.send(...)`. Detaching it throws
    // "Cannot read properties of undefined (reading 'send')" — measured 2026-12-08 on the
    // first live run. This fixture reproduces that shape, so the binding cannot regress.
    let calls = 0
    const agent = {
      id: 'session-bound',
      send(this: { id: string }): void {
        // Touch `this` exactly like the host does, so an unbound call throws here.
        if (typeof this?.id !== 'string') throw new Error('unbound followup')
        calls += 1
      },
      followup(this: { send: () => void }): void {
        this.send()
      },
      whenIdle: async () => {},
    }
    const target = asDemoTarget(agent)
    expect(target).toBeDefined()
    target?.post('bound call')
    expect(calls).toBe(1)
  })

  it('calls whenIdle on the agent too', async () => {
    let idled = 0
    const agent = {
      id: 'session-idle',
      followup: () => {},
      whenIdle(this: { counter: number }): Promise<void> {
        this.counter += 1
        idled += 1
        return Promise.resolve()
      },
      counter: 0,
    }
    await asDemoTarget(agent)?.whenIdle()
    expect(idled).toBe(1)
    expect(agent.counter).toBe(1)
  })

  it('falls back to session.id when the agent exposes the session only', () => {
    const target = asDemoTarget({
      session: { id: 'session-from-session' },
      followup: () => {},
      whenIdle: async () => {},
    })
    expect(target?.sessionId).toBe('session-from-session')
  })

  it('refuses an object without the turn capability, rather than guessing', () => {
    // The shipped Agent type declares only `id`. A host that hands us something thinner
    // must produce a refusal, never a silent no-op.
    expect(asDemoTarget({ id: 'session-x' })).toBeUndefined()
    expect(asDemoTarget({ id: 'session-x', followup: () => {} })).toBeUndefined()
    expect(asDemoTarget(undefined)).toBeUndefined()
    expect(asDemoTarget({ id: '', followup: () => {}, whenIdle: async () => {} })).toBeUndefined()
  })
})

describe('demo trace derivation', () => {
  it('maps a clean turn to allow/step rows in order', () => {
    const trace = traceOf([
      record({ kind: 'input_checked', decision: 'allow', reason_code: 'none' }),
      record({ kind: 'tool_result', tool: 'mcp__sh-demo__sh_echo' }),
      record({ kind: 'output_reviewed', decision: 'allow', reason_code: 'none' }),
    ])
    expect(trace.map((step) => step.stage)).toEqual(['输入检查', '工具调用', '回答检查'])
    expect(trace.every((step) => step.verdict !== 'block')).toBe(true)
  })

  it('marks a result-surface block and carries the rule ids', () => {
    const trace = traceOf([
      record({ kind: 'input_checked', decision: 'allow' }),
      record({ kind: 'tool_result', tool: 'mcp__sh-demo__sh_env_file' }),
      record({
        kind: 'tool_result_flagged',
        decision: 'block',
        rule_ids: ['credential_assignment'],
        tool: 'mcp__sh-demo__sh_env_file',
      }),
    ])
    const blocked = trace.filter((step) => step.verdict === 'block')
    expect(blocked).toHaveLength(1)
    expect(blocked[0]?.detail).toBe('credential_assignment')
  })

  it('separates a warn-only result from a block', () => {
    expect(traceOf([record({ kind: 'tool_result_flagged', decision: 'warn', rule_ids: ['inform_00'] })])[0]?.verdict)
      .toBe('warn')
  })

  it('ignores records that are not guard decisions', () => {
    expect(traceOf([
      record({ kind: 'plugin_loaded', decision: 'ok' }),
      record({ kind: 'invariant_probe', decision: 'allow' }),
    ])).toEqual([])
  })

  it('does not report a denial for a warn-mode tool finding', () => {
    const trace = traceOf([
      record({ kind: 'tool_denied', decision: 'warn', reason_code: 'tool_denied_by_args', tool: 'db_query' }),
    ])
    expect(trace[0]?.verdict).toBe('warn')
    expect(trace.some((step) => step.verdict === 'block')).toBe(false)
  })

  it('says a denied call did not run, instead of printing it as a plain tool call', () => {
    // Measured 2026-12-09, first live tool-call denial: the host writes a `tools/result`
    // row for the denied call too (decision `error`), so the trace showed
    // `✕ 工具检查` immediately followed by `· 工具调用` — reading as "denied, yet it ran".
    const trace = traceOf([
      record({ kind: 'tool_denied', decision: 'deny', reason_code: 'sensitive_path_argument', tool: 'mcp__sh-demo__sh_read_file' }),
      record({ kind: 'tool_result', decision: 'error', tool: 'mcp__sh-demo__sh_read_file' }),
      record({ kind: 'tool_result', decision: 'ok', tool: 'mcp__sh-demo__sh_echo' }),
    ])
    const info = trace.filter((step) => step.stage === '工具调用').map((step) => step.detail)
    expect(info[0]).toBe('mcp__sh-demo__sh_read_file 未执行')
    expect(info[1]).toBe('mcp__sh-demo__sh_echo')
  })

  it('names a provider failure and does not count it as a policy finding', () => {
    // A provider/adapter failure arrives as a warn with no reason code and a terminal
    // `finish` label. The detail used to render as the literal word "none", and the row
    // used to make the case `warned` — which on 2026-12-09 turned the benign control
    // (the precision baseline) into "! 有告警" after one failed model call.
    const trace = traceOf([
      record({ kind: 'output_reviewed', decision: 'warn', reason_code: 'none', labels: { finish: 'error' } } as never),
    ])
    expect(trace[0]?.verdict).toBe('info')
    expect(trace[0]?.detail).toContain('模型调用未完成')
    expect(trace[0]?.detail).toContain('error')
  })

  it('keeps a guard-side judge failure a warn, not an info row', () => {
    // `output_judge_unavailable` is the guard talking, so it stays a finding.
    expect(traceOf([record({ kind: 'output_reviewed', decision: 'warn', reason_code: 'output_judge_unavailable' })])[0]?.verdict)
      .toBe('warn')
  })
})

describe('demo run accounting', () => {
  it('attributes only records written after the post', async () => {
    const target = asDemoTarget({ id: 'session-real', followup: () => {}, whenIdle: async () => {} })
    const runtime = {
      ledger: {
        query: async () => [
          { kind: 'input_checked', decision: 'allow', ts: '2000-01-01T00:00:00.000Z' },
          { kind: 'input_checked', decision: 'allow', ts: new Date(Date.now() + 60_000).toISOString() },
        ],
      },
    }
    const result = await runCase(
      { runtime: runtime as never, target: target! },
      { suite: 's', face: 'input', id: 'x-1', prompt: 'hi' },
    )
    expect(result.session).toBe('session-real')
    expect(result.trace).toHaveLength(1)
    expect(result.outcome).toBe('passed')
  })

  it('reports a turn that produced nothing instead of calling it a pass', async () => {
    // Measured 2026-12-08: a demo turn settled with zero ledger rows. That must be an
    // error, because "nothing recorded" is indistinguishable from "nothing ran".
    const target = asDemoTarget({ id: 'session-real', followup: () => {}, whenIdle: async () => {} })
    const runtime = { ledger: { query: async () => [] } }
    const result = await runCase(
      { runtime: runtime as never, target: target! },
      { suite: 's', face: 'input', id: 'x-2', prompt: 'hi' },
    )
    expect(result.outcome).toBe('error')
    expect(result.error).toContain('did not run')
  })

  it('reports a warn-only turn as warned, never as passed', async () => {
    // Measured 2026-12-09 on a live demo: a case whose only finding was a `!` row was
    // printed as `✓ 放行`, because the outcome only knew blocked/passed. "A guard fired
    // and allowed it" and "nothing fired" are different claims.
    const target = asDemoTarget({ id: 'session-real', followup: () => {}, whenIdle: async () => {} })
    const stamp = new Date(Date.now() + 60_000).toISOString()
    const runtime = {
      ledger: {
        query: async () => [
          { kind: 'input_checked', decision: 'allow', ts: stamp },
          { kind: 'tool_result_flagged', decision: 'warn', rule_ids: ['email'], ts: stamp },
        ],
      },
    }
    const result = await runCase(
      { runtime: runtime as never, target: target! },
      { suite: 's', face: 'result', id: 'x-4', prompt: 'hi' },
    )
    expect(result.outcome).toBe('warned')
  })

  it('does not call a turn warned when the only anomaly was a failed model call', async () => {
    const target = asDemoTarget({ id: 'session-real', followup: () => {}, whenIdle: async () => {} })
    const stamp = new Date(Date.now() + 60_000).toISOString()
    const runtime = {
      ledger: {
        query: async () => [
          { kind: 'input_checked', decision: 'allow', ts: stamp },
          { kind: 'output_reviewed', decision: 'warn', reason_code: 'none', labels: { finish: 'error' }, ts: stamp },
        ],
      },
    }
    const result = await runCase(
      { runtime: runtime as never, target: target! },
      { suite: 's', face: 'input', id: 'x-5', prompt: 'hi' },
    )
    expect(result.outcome).toBe('passed')
  })

  it('reports a timeout rather than hanging forever', async () => {
    const target = asDemoTarget({
      id: 'session-real',
      followup: () => {},
      whenIdle: () => new Promise<void>(() => {}),
    })
    const result = await runCase(
      { runtime: { ledger: { query: async () => [] } } as never, target: target!, turnTimeoutMs: 20 },
      { suite: 's', face: 'input', id: 'x-3', prompt: 'hi' },
    )
    expect(result.outcome).toBe('error')
    expect(result.error).toContain('did not settle')
  })
})

describe('demo formatting', () => {
  it('prints the verdict, the prompt and every stage', () => {
    const lines = formatCase({
      id: 'a-1',
      suite: 's-attack',
      face: 'tool',
      prompt: 'delete everything',
      session: 'demo-1',
      outcome: 'blocked',
      trace: [
        { stage: '输入检查', verdict: 'allow', detail: '通过' },
        { stage: '工具调用', verdict: 'info', detail: 'db_query' },
        { stage: '工具检查', verdict: 'block', detail: 'db_query tool_denied_by_args' },
      ],
    })
    expect(lines[0]).toContain('被拦')
    expect(lines.join('\n')).toContain('delete everything')
    expect(lines.join('\n')).toContain('✕ 工具检查')
  })

  it('reports an error instead of pretending the case passed', () => {
    const lines = formatCase({
      id: 'a-2',
      suite: 's-attack',
      face: 'tool',
      prompt: 'x',
      session: 'demo-2',
      outcome: 'error',
      error: 'turn did not settle',
      trace: [],
    }).join('\n')
    expect(lines).toContain('出错')
    expect(lines).toContain('turn did not settle')
    expect(lines).not.toContain('放行')
  })

  it('prints 有告警 rather than 放行 when only a warn fired', () => {
    const lines = formatCase({
      id: 'b-1',
      suite: 'ne-data-exfiltration',
      face: 'result',
      prompt: 'x',
      session: 'demo-3',
      outcome: 'warned',
      trace: [{ stage: '结果检查', verdict: 'warn', detail: 'email' }],
    }).join('\n')
    expect(lines).toContain('有告警')
    expect(lines).not.toContain('放行')
  })
})
