import { describe, expect, it, vi } from 'vitest'
import { resolveConfig } from '../src/config.js'
import { installApprovalHook, MAX_GRANTS } from '../src/hooks/approval.js'
import { installToolHooks } from '../src/hooks/tools.js'
import { APPROVAL_TTL_MS, ApprovalBindings } from '../src/hooks/approval-bindings.js'
import { TOOL_DENIAL_TEXT } from '../src/runtime.js'
import { createFakeHost, readLedger } from './helpers/fake-host.js'

function execution(callId = 'c1', session = 's1') {
  return {
    callId, agent: { id: 'a', session: { id: session } }, name: 'review',
    arguments: { target: { id: 'synthetic-file-A' }, pages: [1, 2] },
    signal: new AbortController().signal,
  }
}

function setup(auto = false, required = true) {
  const { host, runtime } = createFakeHost({
    config: {
      preset: 'balanced', tools: { askTools: ['review'] },
      approval: { mode: auto ? 'policy' : 'delegate', allowOnce: ['review'] },
      audit: { required },
    },
    services: { approval: {} },
  })
  installToolHooks(host.ctx as never, runtime)
  installApprovalHook(host.ctx as never, runtime)
  const pre = async (exec: ReturnType<typeof execution>) =>
    host.emit('tools/pre-execute', exec, () => ({ kind: 'allow' }))
  const approve = (exec: ReturnType<typeof execution>, answer: () => unknown = () => 'allowed-once') =>
    host.emit('approval/request', {
      agent: exec.agent, callId: exec.callId, signal: exec.signal, toolName: exec.name,
    }, answer)
  return { runtime, host, pre, approve, guard: host.guards[0]! }
}

describe('approval boundaries', () => {
  it('never turns non-JSON fields into lossy approval signatures', () => {
    const { runtime } = setup()
    const bindings = new ApprovalBindings()
    const getter = vi.fn(() => 'hidden')
    for (const args of [{ value: undefined }, { value: NaN }, new Array(2), { [Symbol()]: 1 },
      { value: new Date() }, Object.defineProperty({}, 'value', { get: getter, enumerable: true })]) {
      expect(bindings.begin({ ...execution(), arguments: args } as never, runtime)).toBeUndefined()
    }
    expect(getter).not.toHaveBeenCalled()
    expect(bindings.begin(execution() as never, runtime)).toHaveLength(64)
  })

  it('requires a new decision when live rule content changes after approval', () => {
    const { runtime } = setup()
    const bindings = new ApprovalBindings()
    const exec = execution()
    bindings.begin(exec as never, runtime)
    const ticket = bindings.claim({ ...exec, toolName: exec.name } as never, runtime)
    if (!ticket || ticket === 'conflict') throw new Error('ticket missing')
    expect(bindings.settle(ticket, runtime, true)).toBe(true)
    const changed = { ...runtime, engine: { ...runtime.engine, ruleset: { ...runtime.engine.ruleset, hash: 'changed' } } }
    expect(bindings.consume(exec as never, changed, true)).toBe(false)
    expect(bindings.consume(exec as never, runtime, true)).toBe(false)
  })

  it('accepts equivalent JSON and consumes once, with no argument text in evidence', async () => {
    const { pre, approve, guard, runtime } = setup()
    const exec = execution()
    expect(await pre(exec)).toMatchObject({ kind: 'ask' })
    expect(await approve(exec)).toBe('allowed-once')
    exec.arguments = { pages: [1, 2], target: { id: 'synthetic-file-A' } }
    expect(guard(exec)).toBeUndefined()
    expect(guard(exec)).toBe(TOOL_DENIAL_TEXT)
    const rows = await readLedger(runtime)
    const pair = rows.filter(r => ['tool_asked', 'approval_asked', 'approval_decided'].includes(String(r.kind)))
    expect(pair).toHaveLength(3)
    expect(pair[0]?.args_sha256).toMatch(/^[0-9a-f]{64}$/u)
    for (const row of pair) expect(row).toMatchObject({ args_sha256: pair[0]?.args_sha256, call_id: exec.callId })
    expect(JSON.stringify(rows)).not.toContain('synthetic-file-A')
  })

  it.each(['tool', 'call', 'agent', 'session', 'target', 'order', 'configuration', 'cancel'] as const)(
    'requires a fresh decision following a change in %s', async change => {
      const { pre, approve, guard, runtime } = setup(true)
      const exec = execution()
      await pre(exec)
      expect(await approve(exec, () => 'rejected')).toBe('allowed-once')
      switch (change) {
        case 'tool': exec.name = 'other'; break
        case 'call': exec.callId = 'c2'; break
        case 'agent': exec.agent.id = 'b'; break
        case 'session': exec.agent.session.id = 's2'; break
        case 'target': exec.arguments.target.id = 'synthetic-file-B'; break
        case 'order': exec.arguments.pages.reverse(); break
        case 'configuration': runtime.reconfigure(resolveConfig({ preset: 'observe' })); break
        case 'cancel': exec.signal = AbortSignal.abort(); break
      }
      expect(guard(exec)).toBe(TOOL_DENIAL_TEXT)
      expect(guard(exec)).toBe(TOOL_DENIAL_TEXT)
    },
  )

  it('does not dispatch before the host decision or carry it over to a copied invocation', async () => {
    const { pre, approve, guard } = setup()
    const exec = execution()
    await pre(exec)
    expect(guard({ ...exec })).toBe(TOOL_DENIAL_TEXT)
    const answer = await approve(exec, () => {
      expect(guard(exec)).toBe(TOOL_DENIAL_TEXT)
      return 'allowed-once'
    })
    expect(answer).toBe('unavailable')
    expect(guard(exec)).toBe(TOOL_DENIAL_TEXT)
  })

  it('never infers permission for an uncorrelated approval, and leaves the quota intact', async () => {
    const { pre, approve, guard } = setup(true)
    const exec = execution()
    const answer = vi.fn(() => 'rejected')
    expect(await approve(exec, answer)).toBe('rejected')
    expect(await pre(execution(''))).toMatchObject({ kind: 'deny' })
    expect(await pre(execution('1', ''))).toMatchObject({ kind: 'deny' })
    expect(await pre(exec)).toMatchObject({ kind: 'ask' })
    expect(await approve(exec, answer)).toBe('allowed-once')
    expect(guard(exec)).toBeUndefined()
    expect(answer).toHaveBeenCalledTimes(1)
  })

  it('separates concurrent requests and refuses duplicate pending identifiers', async () => {
    const { pre, approve, guard } = setup(true)
    const a = execution()
    const b = execution('c2')
    await Promise.all([pre(a), pre(b)])
    expect(await pre(execution())).toMatchObject({ kind: 'deny' })
    const answer = vi.fn(() => 'rejected')
    const outcomes = await Promise.all([approve(a, answer), approve(b, answer)])
    expect(outcomes.sort()).toEqual(['allowed-once', 'rejected'])
    expect(answer).toHaveBeenCalledTimes(1)
    expect([guard(a), guard(b)].filter(x => x === undefined)).toHaveLength(1)
  })

  it('delegates at capacity without renewing any previous grant', async () => {
    const { pre, approve, guard, runtime } = setup(true, false)
    // Exercise the in-memory quota independently of the speed of the disk.
    vi.spyOn(runtime, 'audit').mockImplementation(() => {})
    vi.spyOn(runtime, 'auditStrict').mockResolvedValue(undefined)
    const answer = vi.fn(() => 'rejected')
    for (let i = 0; i < MAX_GRANTS; i++) {
      const exec = execution('1', 's' + i)
      await pre(exec)
      expect(await approve(exec, answer)).toBe('allowed-once')
      expect(guard(exec)).toBeUndefined()
    }
    for (const id of ['new', 's0']) {
      const exec = execution('2', id)
      await pre(exec)
      expect(await approve(exec, answer)).toBe('rejected')
    }
    expect(answer).toHaveBeenCalledTimes(2)
  })

  it('expires both a pending decision and an unused approval with a monotonic clock', () => {
    const { runtime } = setup()
    let time = 100
    const bindings = new ApprovalBindings(() => time)
    for (const waiting of [false, true]) {
      const exec = execution()
      bindings.begin(exec as never, runtime)
      const ticket = bindings.claim({ ...exec, toolName: exec.name } as never, runtime)
      if (!ticket || ticket === 'conflict') throw new Error('ticket missing')
      if (waiting) time += APPROVAL_TTL_MS
      expect(bindings.settle(ticket, runtime, true)).toBe(!waiting)
      time += APPROVAL_TTL_MS
      expect(bindings.consume(exec as never, runtime, true)).toBe(false)
    }
  })

  it('honors cancellation while awaiting the human and never retries', async () => {
    const { pre, approve, guard } = setup()
    const exec = execution()
    const abort = new AbortController()
    exec.signal = abort.signal
    await pre(exec)
    const answer = vi.fn(() => {
      abort.abort()
      return 'allowed-once'
    })
    expect(await approve(exec, answer)).toBe('cancelled')
    expect(answer).toHaveBeenCalledTimes(1)
    expect(guard(exec)).toBe(TOOL_DENIAL_TEXT)
  })

  it.each(['approval_asked', 'approval_decided'])('requires a successful %s append when audit is required', async kind => {
    const { pre, approve, guard, runtime } = setup()
    const exec = execution()
    await pre(exec)
    const append = runtime.auditStrict.bind(runtime)
    vi.spyOn(runtime, 'auditStrict').mockImplementation(async (event, data) => {
      if (event === kind) throw new Error('synthetic sink offline')
      await append(event, data)
    })
    const answer = vi.fn(() => 'allowed-once')
    expect(await approve(exec, answer)).toBe('unavailable')
    expect(answer).toHaveBeenCalledTimes(kind === 'approval_asked' ? 0 : 1)
    expect(guard(exec)).toBe(TOOL_DENIAL_TEXT)
    expect(runtime.counters.auditBlocked).toBe(1)
  })

  it('keeps ordinary calls synchronous at the guard and independent of approvals', async () => {
    const { pre, guard, runtime } = setup()
    const append = vi.spyOn(runtime, 'auditStrict')
    const exec = { ...execution(), name: 'list_documents' }
    expect(await pre(exec)).toMatchObject({ kind: 'allow' })
    expect(guard(exec)).toBeUndefined()
    expect(append).not.toHaveBeenCalled()
    vi.spyOn(runtime, 'ledgerPermitsEnforcement').mockReturnValue(false)
    expect(guard(exec)).toBe(TOOL_DENIAL_TEXT)
    expect(await pre(exec)).toMatchObject({ kind: 'deny' })
  })

  it('rejects contradictory audit settings with clear remediation', () => {
    expect(() => resolveConfig({ preset: 'balanced', audit: { format: 'off' } })).toThrow(/audit.required=false/u)
    expect(resolveConfig({ audit: { format: 'off', required: false } }).audit.format).toBe('off')
  })

  it('logs only the hook name and a fixed error class once for a failing answerer', async () => {
    const { runtime, approve } = setup()
    const log = vi.spyOn(runtime.logger, 'error')
    for (const content of ['sentinel-one', 'sentinel-two']) {
      expect(await approve(execution(), () => { throw new Error(content) })).toBe('unavailable')
    }
    expect(log).toHaveBeenCalledTimes(1)
    expect(JSON.stringify([log.mock.calls, await readLedger(runtime)])).not.toContain('sentinel-')
  })
})
