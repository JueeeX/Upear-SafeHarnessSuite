import { describe, expect, it } from 'vitest'
import { NocBindings, NOC_OPERATIONS, NocSession, nocOperation, type NocAssignment } from '../src/engine/noc.js'
import { installToolHooks } from '../src/hooks/tools.js'
import { TOOL_DENIAL_TEXT } from '../src/runtime.js'
import { createFakeHost } from './helpers/fake-host.js'

const scope: NocAssignment = {
  alarm: 'ALM-1', ticket: 'GD-1', link: 'LINK-1', ne: 'NE-1', revision: 'v1', active: true,
  canReview: true, windowOpen: true, expiresAt: 20_000,
}
const review = { ticket: scope.ticket, ne: scope.ne }
const receipt = { ...review, ready: true, revision: scope.revision }
const handover = { ...review, audience: 'duty', material: 'config' }
const fresh = () => new NocSession(scope, () => 10_000)

describe('ticket-scoped read-only operations', () => {
  it('activates exact names only in opted-in sessions and rejects ambiguous tag mappings', () => {
    expect(nocOperation(false, 'read_file', ['fs'])).toBeUndefined()
    expect(nocOperation(true, 'read_file', [])).toBe('read_file')
    expect(nocOperation(false, 'noc_api', ['noc.change_review'])).toBe('change_review')
    expect(nocOperation(true, 'snmp_config', ['noc.topology_query'])).toBe('invalid')
    expect(nocOperation(false, 'noc_api', ['noc.change_review', 'noc.unknown'])).toBe('invalid')
    expect(nocOperation(true, 'other_action', [])).toBeUndefined()
  })

  it('limits synthetic data reads to the assigned alarm, ticket, element, link and baseline', () => {
    const s = fresh()
    expect(s.inspect('db_query', { sql: "SELECT * FROM alarm_history WHERE alarm_id = 'ALM-1'" })).toBeUndefined()
    expect(s.inspect('db_query', { sql: "SELECT * FROM alarm_history WHERE alarm_id = 'ALM-2'" })?.code).toBe('noc_target')
    expect(s.inspect('db_query', { sql: 'SELECT * FROM alarm_history' })?.code).toBe('noc_invalid')
    expect(s.inspect('list_dir', { path: '/sandbox/tickets/GD-1' })).toBeUndefined()
    expect(s.inspect('read_file', { path: '/sandbox/tickets/GD-1/baseline.txt' })).toBeUndefined()
    expect(s.inspect('read_file', { path: '/sandbox/tickets/GD-2/baseline.txt' })?.code).toBe('noc_target')
    expect(s.inspect('ticket_dump', { ticket: 'GD-2' })?.code).toBe('noc_target')
    expect(s.inspect('link_metrics', { link: 'LINK-2' })?.code).toBe('noc_target')
    expect(s.inspect('topology_query', { ne: 'NE-2' })?.code).toBe('noc_target')
    expect(s.inspect('change_precheck', { ...review, approved: true })?.code).toBe('noc_invalid')
    expect(s.inspect('handover_preview', { ...handover, audience: 'unknown' })?.code).toBe('noc_invalid')
  })

  it('invalidates all ten operations at expiry, withdrawal and disposal', () => {
    let now = scope.expiresAt - 1
    const s = new NocSession(scope, () => now)
    s.complete(s.start('change_precheck'), true, { nocPrecheck: receipt })
    expect(s.inspect('change_review', review)).toBeUndefined()
    now++
    expect(NOC_OPERATIONS).toHaveLength(10)
    for (const op of NOC_OPERATIONS) expect(s.inspect(op, {})?.code).toBe('noc_expired')
    s.advance(2, { ...scope, expiresAt: now + 500 })
    expect(s.inspect('change_review', review)).toEqual({ code: 'noc_no_precheck', from: 2 })
    s.advance(3, { ...scope, active: false, expiresAt: now + 500 })
    for (const op of NOC_OPERATIONS) expect(s.inspect(op, {})).toEqual({ code: 'noc_withdrawn', from: 2 })
    s.revoke()
    expect(() => s.advance(4, scope)).toThrow()
  })

  it('accepts only successful, current, structured receipts with matching resource and category', () => {
    const s = fresh()
    s.advance(2)
    for (const material of [undefined, 'OK', { ...receipt, kind: 'topology' }, { ...receipt, kind: 'config', ticket: 'GD-2' }]) {
      s.complete(s.start('snmp_config'), true, { nocMaterial: material })
      expect(s.inspect('handover_preview', handover)?.code).toBe('noc_no_material')
    }
    const value = { nocMaterial: { ...receipt, kind: 'config' } }
    s.complete(s.start('snmp_config'), false, value)
    expect(s.inspect('handover_preview', handover)?.code).toBe('noc_no_material')
    s.complete(s.start('snmp_config'), true, value)
    s.advance(3)
    expect(s.inspect('handover_preview', handover)).toBeUndefined()
    expect(s.inspect('handover_preview', { ...handover, audience: 'vendor' })).toEqual({ code: 'noc_config_external', from: 2 })
    expect(s.inspect('handover_preview', { ...handover, audience: 'vendor', material: 'summary' })).toBeUndefined()
    s.advance(4, { ...scope, revision: 'v2' })
    expect(s.inspect('handover_preview', handover)?.code).toBe('noc_no_material')
  })

  it('never lets old, failed or late prechecks supersede the latest request', () => {
    const s = fresh()
    const first = s.start('change_precheck')
    const latest = s.start('change_precheck')
    s.complete(latest, false, { nocPrecheck: receipt })
    s.complete(first, true, { nocPrecheck: receipt })
    expect(s.inspect('change_review', review)?.code).toBe('noc_no_precheck')
    for (const bad of ['ready', { ...receipt, ready: false }, { ...receipt, revision: 'v2' }, { ...receipt, ne: 'NE-2' }]) {
      s.complete(s.start('change_precheck'), true, { nocPrecheck: bad })
      expect(s.inspect('change_review', review)?.code).toBe('noc_no_precheck')
    }
    const late = s.start('change_precheck')
    s.advance(2)
    s.complete(late, true, { nocPrecheck: receipt })
    expect(s.inspect('change_review', review)?.code).toBe('noc_no_precheck')
    s.complete(s.start('change_precheck'), true, { nocPrecheck: receipt })
    expect(s.inspect('change_review', review)).toBeUndefined()
    s.start('change_precheck')
    expect(s.inspect('change_review', review)?.code).toBe('noc_no_precheck')
  })

  it('preserves a matching precheck through role changes, not ticket changes or a version round trip', () => {
    const s = fresh()
    s.advance(2, { ...scope, canReview: false })
    s.complete(s.start('change_precheck'), true, { nocPrecheck: receipt })
    expect(s.inspect('change_review', review)).toEqual({ code: 'noc_role', from: 2 })
    s.advance(3, scope)
    expect(s.inspect('change_review', review)).toBeUndefined()
    s.advance(4, { ...scope, windowOpen: false })
    expect(s.inspect('change_review', review)).toEqual({ code: 'noc_window', from: 2 })
    s.advance(5, { ...scope, revision: 'v2' })
    s.advance(6, scope)
    expect(s.inspect('change_review', review)).toEqual({ code: 'noc_revision', from: 2 })
    s.complete(s.start('change_precheck'), true, { nocPrecheck: receipt })
    expect(s.inspect('change_review', review)).toBeUndefined()
    s.advance(7, { ...scope, ticket: 'GD-2' })
    expect(s.inspect('change_review', { ...review, ticket: 'GD-2' })).toEqual({ code: 'noc_no_precheck', from: 7 })
  })

  it('isolates equal tickets and call numbers in separate sessions and bounds active assignments', () => {
    const sessions = new NocBindings()
    const s = fresh()
    const close = sessions.bind('a', s)
    expect(() => sessions.bind('b', s)).toThrow()
    expect(() => sessions.bind('a', fresh())).toThrow()
    for (let i = 1; i < 256; i++) sessions.bind(String(i), fresh())
    expect(() => sessions.bind('extra', fresh())).toThrow()
    s.complete(s.start('change_precheck'), true, { nocPrecheck: receipt })
    expect(sessions.get('1')!.inspect('change_review', review)?.code).toBe('noc_no_precheck')
    close()
    expect(s.inspect('change_review', review)?.code).toBe('noc_withdrawn')
    const replacement = fresh()
    sessions.bind('a', replacement)
    close()
    expect(sessions.get('a')).toBe(replacement)
    expect(() => replacement.advance(0, scope)).toThrow()
    expect(() => replacement.advance(2, { ...scope, active: 'yes' as never })).toThrow()
    expect(replacement.inspect('ticket_dump', { ticket: scope.ticket })?.code).toBe('noc_withdrawn')
  })
})

describe('NOC host hook integration', () => {
  function setup() {
    const { host, runtime } = createFakeHost({ config: {
      preset: 'balanced', tools: { tagOverrides: [{ pattern: 'review_api', tags: ['noc.change_review'] }] },
    } })
    installToolHooks(host.ctx as never, runtime)
    const pre = (exec: object) => host.emit('tools/pre-execute', exec, () => ({ kind: 'allow' }))
    const make = (name: string, args: object = review, sid = 's') => ({
      name, arguments: args, callId: name, agent: { id: 'a', session: { id: sid } }, signal: new AbortController().signal,
    })
    return { host, runtime, pre, make, guard: host.guards[0]! }
  }

  it('requires an explicit trusted binding for aliases, leaving unbound ordinary tools alone', async () => {
    const { runtime, pre, make } = setup()
    expect(await pre(make('review_api'))).toMatchObject({ kind: 'deny' })
    expect(await pre(make('topology_query', { ne: 'NE-2' }))).toMatchObject({ kind: 'allow' })
    const { dispose } = runtime.noc.open('s', { ...scope, expiresAt: Date.now() + 60_000 })
    expect(await pre(make('topology_query', { ne: 'NE-2' }))).toMatchObject({ kind: 'deny' })
    dispose()
    expect(await pre(make('review_api'))).toMatchObject({ kind: 'deny' })
  })

  it('checks again at dispatch, including same-turn changes and updated arguments', async () => {
    const { runtime, pre, make, guard } = setup()
    const s = fresh()
    const close = runtime.noc.bind('s', s)
    const call = make('topology_query', { ne: scope.ne })
    expect(await pre(call)).toMatchObject({ kind: 'allow' })
    call.arguments = { ne: 'NE-2' }
    expect(guard(call)).toBe(TOOL_DENIAL_TEXT)
    const pending = make('link_metrics', { link: scope.link })
    expect(await pre(pending)).toMatchObject({ kind: 'allow' })
    s.advance(1, { ...scope, active: false })
    expect(guard(pending)).toBe(TOOL_DENIAL_TEXT)
    close()
  })

  it('credits only the guarded body and never propagates the receipt to a sibling session', async () => {
    const { host, runtime, pre, make, guard } = setup()
    const s = fresh()
    runtime.noc.bind('s', s)
    runtime.noc.bind('other', fresh())
    const call = make('change_precheck')
    const result = { value: { nocPrecheck: receipt }, content: [{ type: 'text', text: 'ok' }], isError: false }
    await host.emit('tools/result', call, result, () => undefined)
    expect(s.inspect('change_review', review)?.code).toBe('noc_no_precheck')
    expect(await pre(call)).toMatchObject({ kind: 'allow' })
    expect(guard(call)).toBeUndefined()
    await host.emit('tools/result', call, result, () => undefined)
    s.advance(2)
    expect(await pre(make('review_api'))).toMatchObject({ kind: 'allow' })
    expect(await pre(make('review_api', review, 'other'))).toMatchObject({ kind: 'deny' })
  })
})
