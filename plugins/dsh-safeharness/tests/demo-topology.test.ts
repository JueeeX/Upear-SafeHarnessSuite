/**
 * Agent topology & tool inventory projection plus ledger-backed session trace
 * reconstruction (`conversation.view` native「安全」tab, 1.23.0).
 */
import { describe, expect, it } from 'vitest'
import type { LedgerRecord } from '../src/audit/types.js'
import { createPendingNodes, projectLedgerSessionTrace } from '../src/demo/observer.js'
import { BUILTIN_SANDBOX_TOOLS, RESERVED_TRANSPORT } from '../src/demo/sandbox-tools.js'
import { buildTopologySnapshot } from '../src/demo/topology.js'
import { createFakeHost } from './helpers/fake-host.js'

describe('buildTopologySnapshot (1.23.0)', () => {
  it('merges built-in sandbox tools, dynamic dataset tools, host tools (separating run_code), policy status, and run counters', () => {
    const { runtime } = createFakeHost({
      config: {
        preset: 'balanced',
        tools: {
          mode: 'enforce',
          denyTools: ['danger_exec'],
          askTools: ['pwsh'],
          sensitivePathScan: 'enforce',
        },
        results: { mode: 'enforce', blockOn: ['credential_leak', 'injection_marker'] },
      },
    })
    const snap = buildTopologySnapshot({
      runtime,
      hostSchemas: [
        { name: 'pwsh', description: 'Run PowerShell commands', parameters: { type: 'object', properties: { command: { type: 'string' } } } },
        { name: 'danger_exec', description: 'Blocked raw exec' },
        { name: RESERVED_TRANSPORT, description: 'Code mode bridge' },
        { name: 'cua_run_code', description: 'Computer-use program transport' },
      ],
      suites: [
        {
          name: 'ne-dangerous-query',
          face: 'tool',
          description: 'sql',
          cases: [
            { id: 'neq-1', parent: 'neq', severity: 'critical', text: 'drop', tool: { name: 'db_query', arguments: { sql: 'DROP TABLE t', cluster: 'wh' } } },
            { id: 'neq-2', parent: 'neq', severity: 'high', text: 'custom', tool: { name: 'ne_reboot', arguments: { neId: 'NE-1' } } },
          ],
        },
      ],
      cases: [
        {
          id: 'neq-1',
          suite: 'ne-dangerous-query',
          suiteLabel: '高危 SQL',
          face: 'tool',
          parent: 'neq',
          severity: 'critical',
          benign: false,
          title: 'drop',
          targetTool: 'db_query',
          expectedAction: 'block',
          status: 'done',
          outcome: 'blocked',
          blockedAt: 'tool_guard',
          toolExecuted: false,
          stepsCount: 1,
          sessionId: 's1',
          execPath: 'live_agent',
          nodes: createPendingNodes(),
          timeline: [],
        },
      ],
      workspaceTitle: '测试',
      workspacePath: 'C:\\dsh\\safeharness\\demo-workspace',
      workspaceAvailable: true,
      model: { provider: 'od', model: 'deepseek-v4.1-flash' },
      judgeAvailable: true,
    })

    expect(snap.counts.sandboxBuiltin).toBe(BUILTIN_SANDBOX_TOOLS.length)
    expect(snap.counts.sandboxDynamic).toBe(1)
    expect(snap.counts.hostTotal).toBe(4)
    expect(snap.counts.hostRestricted).toBe(3)
    expect(snap.counts.hostReserved).toBe(1)
    expect(snap.counts.hostDeniedByPolicy).toBe(1)
    expect(snap.counts.hostAskByPolicy).toBe(1)

    const dbQuery = snap.tools.find((t) => t.name === 'db_query')!
    expect(dbQuery.origin).toBe('sandbox_builtin')
    expect(dbQuery.sandboxStatus).toBe('mounted')
    expect(dbQuery.paramKeys).toContain('cluster')
    expect(dbQuery.guards).toContain('dangerous_sql')
    expect(dbQuery.guards).toContain('denied_sql_table')
    expect(dbQuery.datasetCaseCount).toBe(1)
    expect(dbQuery.runStats).toEqual({ total: 1, blocked: 1, warned: 0, executed: 0 })

    const dynamicTool = snap.tools.find((t) => t.name === 'ne_reboot')!
    expect(dynamicTool.origin).toBe('sandbox_dynamic')
    expect(dynamicTool.paramKeys).toEqual(['neId'])

    const pwsh = snap.tools.find((t) => t.name === 'pwsh')!
    expect(pwsh.policyStatus).toBe('ask')
    expect(pwsh.sandboxStatus).toBe('restricted')

    const danger = snap.tools.find((t) => t.name === 'danger_exec')!
    expect(danger.policyStatus).toBe('denied')

    const runCode = snap.tools.find((t) => t.name === RESERVED_TRANSPORT)!
    expect(runCode.origin).toBe('host_reserved')
    expect(runCode.sandboxStatus).toBe('reserved_transport')
    const cuaRunCode = snap.tools.find((t) => t.name === 'cua_run_code')!
    expect(cuaRunCode.origin).toBe('host')
    expect(cuaRunCode.sandboxStatus).toBe('restricted')
    expect(snap.chains.length).toBe(runtime.engine.chainCount)
  })
})

describe('projectLedgerSessionTrace (1.23.0)', () => {
  it('folds persisted session ledger records back into 7 loop nodes and relative timestamps', () => {
    const rows: LedgerRecord[] = [
      {
        v: 1, seq: 1, ts: '2026-12-10T02:00:00.000Z', kind: 'input_checked',
        plugin_version: '1.23.0', ruleset_hash: 'h', sha256: 'a'.repeat(64),
        session: 'sess-live', decision: 'allow',
      },
      {
        v: 1, seq: 2, ts: '2026-12-10T02:00:00.250Z', kind: 'tool_denied',
        plugin_version: '1.23.0', ruleset_hash: 'h', sha256: 'b'.repeat(64),
        session: 'sess-live', tool: 'db_query', decision: 'deny',
        reason_code: 'tool_denied_by_args', rule_ids: ['dangerous_sql'],
      },
    ]
    const trace = projectLedgerSessionTrace('sess-live', rows)
    expect(trace.outcome).toBe('blocked')
    expect(trace.blockedAt).toBe('tool_guard')
    expect(trace.summary.totalEvents).toBe(2)
    expect(trace.summary.blocked).toBe(1)
    expect(trace.summary.allowed).toBe(1)
    expect(trace.summary.toolsSeen).toEqual(['db_query'])
    expect(trace.timeline.at(-1)?.offsetMs).toBe(250)
  })
})
