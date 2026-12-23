/** Offline export through the panel manager. No model, host tools, user ledger or workspace. */
import { strict as assert } from 'node:assert'
import { mkdtempDisposableSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createDemoRunManager } from '../../plugins/dsh-safeharness/lib/demo/manager.js'
import { createRuntime } from '../../plugins/dsh-safeharness/lib/runtime.js'

const pluginRoot = resolve(import.meta.dirname, '../../plugins/dsh-safeharness')

export async function panelReplay({ suitesDir, engine, config, datasetFingerprint, detail, workflowId }) {
  const home = mkdtempDisposableSync(join(tmpdir(), 'noc-panel-'))
  const prior = { DSH_HOME: process.env.DSH_HOME, DSH_SH_DEMO_DATASET: process.env.DSH_SH_DEMO_DATASET }
  process.env.DSH_HOME = home.path
  process.env.DSH_SH_DEMO_DATASET = resolve(suitesDir)
  let manager
  try {
    const logger = { info() {}, warn() {}, error() {} }
    const ledger = { stats: { enabled: true, writable: true }, appendBestEffort() {}, async append() {} }
    const runtime = createRuntime({ engine, config, ledger, logger })
    const ctx = { get() {}, on() { return () => {} } }
    manager = createDemoRunManager({ ctx, runtime, logger, packagedRulesDir: join(pluginRoot, 'rules') })
    const catalog = manager.catalog()
    const result = await manager.runAndWait({ mode: 'replay', scope: 'suites', workflowId,
      perSuite: 0, recordLedger: false, useJudge: false, saveToWorkspace: false })
    assert.ok(result.ok && result.snapshot, 'panel replay failed')
    const snapshot = result.snapshot
    assert.equal(snapshot.summary.judgeCalls, 0)
    assert.equal(snapshot.summary.errors, 0)
    if (detail) {
      assert.equal(snapshot.cases.length, detail.length)
      assert.equal(snapshot.metadata.datasetFingerprint, datasetFingerprint)
      const byId = new Map(detail.map(row => [row.id, row]))
      for (const row of snapshot.cases) {
        const sample = byId.get(row.id)
        assert.ok(sample, 'missing score for ' + row.id)
        const status = { block: 'blocked', warn: 'warned', allow: 'passed', off: 'passed', ask: 'passed' }
        assert.equal(row.outcome, status[sample.status], 'outcome differs for ' + row.id)
        if (sample.verified !== undefined) assert.equal(row.evidenceVerified, sample.verified, 'evidence differs for ' + row.id)
        if (row.turns) {
          const key = t => [t.round, t.skill, t.event, t.outcome, t.signal, t.risk, t.from, t.verified]
          assert.deepEqual(row.turns.map(key), sample.turns.map(key), 'turns differ for ' + row.id)
          for (const [i, turn] of row.turns.entries()) {
            const calls = turn.calls.map(c => ({ name: c.name, batch: c.batch, attempt: c.attempt,
              gate: c.tool.status, result: c.result?.status, event: c.event }))
            assert.deepEqual(calls, sample.turns[i].tools, 'tool evidence differs for ' + row.id)
          }
        }
      }
    }
    const report = manager.exportReport('html')
    assert.ok(report.ok)
    return { html: report.value.content, snapshot, catalog, topology: manager.topology() }
  } finally {
    manager?.dispose()
    for (const [key, value] of Object.entries(prior)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    home.remove()
  }
}
