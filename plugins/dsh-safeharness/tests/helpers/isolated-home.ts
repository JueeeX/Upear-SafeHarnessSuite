import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll } from 'vitest'

// An explicit audit.dir isolates only the ledger. apply() still discovers rule packs
// under DSH_HOME. Each test file needs an empty profile before its first import.
const base = realpathSync(tmpdir())
const home = mkdtempSync(join(base, 'safeharness-test-home-'))
const previous = { DSH_HOME: process.env.DSH_HOME, DSH_PROFILE: process.env.DSH_PROFILE,
  DSH_SH_DEMO_DATASET: process.env.DSH_SH_DEMO_DATASET }
process.env.DSH_HOME = home
delete process.env.DSH_PROFILE
delete process.env.DSH_SH_DEMO_DATASET

afterAll(() => {
  for (const [key, value] of Object.entries(previous)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  if (dirname(home) !== base || realpathSync(home) !== home) throw new Error('Unexpected test home path')
  rmSync(home, { recursive: true, force: true, maxRetries: 3 })
})
