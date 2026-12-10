/**
 * Ledger hash-chain fork classification, cross-writer serialization lock,
 * per-profile default directory isolation, and refined posture wording (1.22.0).
 */
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createLedger } from '../src/audit/ledger.js'
import { detectProfileNameFromPath, LEDGER_FILENAME, resolveLedgerDir } from '../src/audit/paths.js'
import { resolveConfig } from '../src/config.js'
import { runPostureChecks } from '../src/posture/checks.js'
import { canonicalJson, sha256Hex } from '../src/util/hash.js'

const roots: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'safeharness-fork-'))
  roots.push(dir)
  return dir
}

function ledgerOpts(dir: string) {
  return {
    dir,
    format: 'ndjson' as const,
    redact: true,
    hashChain: true,
    required: true,
    rotateMb: 64,
    pluginVersion: '1.22.0-test',
    rulesetHash: 'a'.repeat(64),
  }
}

function signedRecord(base: Record<string, unknown>): Record<string, unknown> {
  const sha256 = sha256Hex(canonicalJson(base))
  return { ...base, sha256 }
}

afterEach(() => {
  for (const root of roots.splice(0, roots.length)) {
    rmSync(root, { recursive: true, force: true })
  }
})

describe('verifyChain tri-state (ok | forked | corrupted)', () => {
  it('classifies two valid branches sharing an ancestor as forked (not corrupted)', async () => {
    const dir = makeTempDir()
    const file = join(dir, LEDGER_FILENAME)
    const r1 = signedRecord({ v: 1, ts: '2026-12-10T00:00:00.000Z', seq: 1, kind: 'input_checked', plugin_version: '1.22.0', ruleset_hash: 'h', chain_start: true })
    const r2a = signedRecord({ v: 1, ts: '2026-12-10T00:00:01.000Z', seq: 2, kind: 'input_checked', plugin_version: '1.22.0', ruleset_hash: 'h', prev_sha256: r1.sha256 })
    const r2b = signedRecord({ v: 1, ts: '2026-12-10T00:00:02.000Z', seq: 2, kind: 'tool_checked', plugin_version: '1.22.0', ruleset_hash: 'h', prev_sha256: r1.sha256 })
    appendFileSync(file, `${canonicalJson(r1)}\n${canonicalJson(r2a)}\n${canonicalJson(r2b)}\n`, 'utf8')

    const ledger = createLedger(ledgerOpts(dir))
    const full = await ledger.verifyChain()
    expect(full.ok).toBe(false)
    expect(full.status).toBe('forked')
    expect(full.forks).toBe(1)
    expect(full.leaves).toBe(2)

    const tail = await ledger.verifyChain(10)
    expect(tail.ok).toBe(false)
    expect(tail.status).toBe('forked')
    await ledger.close()
  })

  it('classifies tampered sha256 and dangling prev_sha256 as corrupted', async () => {
    const dirTamper = makeTempDir()
    const r1 = signedRecord({ v: 1, ts: '2026-12-10T00:00:00.000Z', seq: 1, kind: 'input_checked', plugin_version: '1.22.0', ruleset_hash: 'h', chain_start: true })
    appendFileSync(join(dirTamper, LEDGER_FILENAME), `${canonicalJson({ ...r1, kind: 'tampered' })}\n`, 'utf8')
    const l1 = createLedger(ledgerOpts(dirTamper))
    expect((await l1.verifyChain()).status).toBe('corrupted')
    await l1.close()

    const dirDangle = makeTempDir()
    const d1 = signedRecord({ v: 1, ts: '2026-12-10T00:00:00.000Z', seq: 1, kind: 'input_checked', plugin_version: '1.22.0', ruleset_hash: 'h', chain_start: true })
    const d2 = signedRecord({ v: 1, ts: '2026-12-10T00:00:01.000Z', seq: 2, kind: 'input_checked', plugin_version: '1.22.0', ruleset_hash: 'h', prev_sha256: '0'.repeat(64) })
    appendFileSync(join(dirDangle, LEDGER_FILENAME), `${canonicalJson(d1)}\n${canonicalJson(d2)}\n`, 'utf8')
    const l2 = createLedger(ledgerOpts(dirDangle))
    expect((await l2.verifyChain()).status).toBe('corrupted')
    await l2.close()
  })

  it('keeps the chain strictly linear when two FileLedger handles interleave writes to one directory', async () => {
    const dir = makeTempDir()
    const writerA = createLedger(ledgerOpts(dir))
    const writerB = createLedger(ledgerOpts(dir))

    for (let i = 0; i < 6; i += 1) {
      await writerA.append('input_checked', { session: 'a', metrics: { i } })
      await writerB.append('tool_checked', { session: 'b', metrics: { i } })
    }
    await Promise.all([
      writerA.append('input_checked', { session: 'a', metrics: { i: 99 } }),
      writerB.append('tool_checked', { session: 'b', metrics: { i: 99 } }),
    ])

    const lines = readFileSync(join(dir, LEDGER_FILENAME), 'utf8').trim().split('\n')
    expect(lines).toHaveLength(14)
    const seqs = lines.map((line) => (JSON.parse(line) as { seq: number }).seq)
    expect(seqs).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14])
    expect(await writerA.verifyChain()).toEqual({ ok: true, status: 'ok', checked: 14 })
    await writerA.close()
    await writerB.close()
  })
})

describe('per-profile ledger path isolation', () => {
  it('extracts profile name under <DSH_HOME>/profiles/<name> and ignores node_modules', () => {
    const home = join(makeTempDir(), 'dsh-home')
    const env = { DSH_HOME: home }
    expect(detectProfileNameFromPath(join(home, 'profiles', 'desktop', 'cordis.patch.yml'), env)).toBe('desktop')
    expect(detectProfileNameFromPath(join(home, 'profiles', 'node_modules', '@upear', 'pkg'), env)).toBeUndefined()
    expect(detectProfileNameFromPath(join(home, 'other', 'desktop', 'cordis.patch.yml'), env)).toBeUndefined()
  })

  it('routes empty audit.dir into safeharness/profiles/<name>/audit while keeping explicit dirs verbatim', () => {
    const home = join(makeTempDir(), 'dsh-home')
    const env = { DSH_HOME: home }
    expect(resolveLedgerDir('', env, 'desktop')).toBe(join(home, 'safeharness', 'profiles', 'desktop', 'audit'))
    expect(resolveLedgerDir('', env)).toBe(join(home, 'safeharness', 'audit'))
    const custom = join(home, 'custom-evidence')
    expect(resolveLedgerDir(custom, env, 'desktop')).toBe(custom)
  })
})

describe('refined posture wording for config-only HMR and forked ledger chains', () => {
  it('reports hmrMode=config-only as OK and chainStatus=forked as WARN', () => {
    const config = resolveConfig({ preset: 'hardened' })
    const findings = runPostureChecks(config, {
      hmrEnabled: true,
      hmrMode: 'config-only',
      ledger: {
        enabled: true,
        writable: true,
        records: 10,
        chainOk: false,
        chainStatus: 'forked',
        chainBrokenAt: 4,
        chainForks: 1,
        chainLeaves: 2,
      },
    })
    const hmr = findings.find((f) => f.code === 'hmr_enabled')
    expect(hmr?.severity).toBe('OK')
    expect(hmr?.detail).toContain('root=[]')

    const chain = findings.find((f) => f.code === 'ledger_chain_ok')
    expect(chain?.severity).toBe('WARN')
    expect(chain?.detail).toMatch(/fork/i)
    expect(chain?.detail).toContain('no tampered hashes')
  })
})
