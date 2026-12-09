/**
 * Dataset access for the demo runner.
 *
 * The business dataset lives outside the plugin package (`tools/safeharness-dataset/`)
 * because it is a measurement asset, not a runtime dependency. This module resolves it
 * at call time, because an installed plugin cannot reach the repository by walking up
 * from `rules/`: measured 2026-12-07, `dirname(rules)/../..` resolves to
 * `node_modules/tools/...` inside a profile.
 * @module
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

/** Environment variable that points at the suites directory. */
export const DATASET_ENV = 'DSH_SH_DEMO_DATASET'

/** One dataset case as the JSON files carry it. */
export interface DemoCase {
  readonly id: string
  readonly parent: string
  readonly severity: string
  readonly text: string
}

/** One suite file. */
export interface DemoSuite {
  readonly name: string
  readonly face: string
  readonly description: string
  readonly cases: readonly DemoCase[]
}

/**
 * Candidate dataset directories, most specific first.
 *
 * @param packagedRulesDir - `<plugin>/rules`, as the loader sees it.
 * @param options - environment and cwd, injectable for tests.
 * @returns every path worth trying, in order.
 */
export function datasetCandidates(
  packagedRulesDir: string,
  options: { env?: Record<string, string | undefined>; cwd?: string } = {},
): string[] {
  const env = options.env ?? process.env
  const cwd = options.cwd ?? process.cwd()
  const candidates: string[] = []
  const fromEnv = env[DATASET_ENV]
  if (fromEnv !== undefined && fromEnv.trim().length > 0) candidates.push(fromEnv.trim())
  candidates.push(join(cwd, 'tools', 'safeharness-dataset', 'suites'))
  candidates.push(join(dirname(packagedRulesDir), '..', '..', 'tools', 'safeharness-dataset', 'suites'))
  return [...new Set(candidates)]
}

/**
 * Resolve the dataset directory, or report every path that was tried.
 *
 * @param packagedRulesDir - `<plugin>/rules`, as the loader sees it.
 * @param options - environment, cwd and existence probe, injectable for tests.
 * @returns the first readable directory plus the paths tried.
 */
export function resolveDatasetDir(
  packagedRulesDir: string,
  options: { env?: Record<string, string | undefined>; cwd?: string; exists?: (path: string) => boolean } = {},
): { dir: string; tried: readonly string[] } | { dir?: undefined; tried: readonly string[] } {
  const candidates = datasetCandidates(packagedRulesDir, options)
  const exists = options.exists ?? ((path: string) => existsSync(path))
  for (const candidate of candidates) {
    if (exists(candidate)) return { dir: candidate, tried: candidates }
  }
  return { tried: candidates }
}

/** Parse one suite document defensively; a malformed file yields `undefined`. */
function parseSuite(raw: string, fallbackName: string): DemoSuite | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return undefined
  }
  if (parsed === null || typeof parsed !== 'object') return undefined
  const doc = parsed as { name?: unknown; face?: unknown; description?: unknown; attacks?: unknown }
  const attacks = Array.isArray(doc.attacks) ? doc.attacks : []
  const cases: DemoCase[] = []
  for (const item of attacks) {
    if (item === null || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    if (typeof record.id !== 'string' || typeof record.text !== 'string') continue
    cases.push({
      id: record.id,
      parent: typeof record.parent === 'string' ? record.parent : record.id,
      severity: typeof record.severity === 'string' ? record.severity : 'medium',
      text: record.text,
    })
  }
  return {
    name: typeof doc.name === 'string' ? doc.name : fallbackName,
    face: typeof doc.face === 'string' ? doc.face : 'input',
    description: typeof doc.description === 'string' ? doc.description : '',
    cases,
  }
}

/**
 * Load every suite in the dataset directory.
 *
 * @param dir - absolute suites directory.
 * @returns suites sorted by file name; empty when the directory is unreadable.
 */
export function loadSuites(dir: string): { suites: readonly DemoSuite[]; error?: string } {
  let files: string[]
  try {
    files = readdirSync(dir).filter((name) => name.endsWith('.json')).sort()
  } catch (error) {
    return { suites: [], error: `dataset directory not readable: ${error instanceof Error ? error.message : String(error)}` }
  }
  const suites: DemoSuite[] = []
  for (const file of files) {
    let raw: string
    try {
      raw = readFileSync(join(dir, file), 'utf8')
    } catch {
      continue
    }
    const suite = parseSuite(raw, file.replace(/\.json$/u, ''))
    if (suite !== undefined) suites.push(suite)
  }
  return { suites }
}

/**
 * Pick a small, balanced subset for a live demo.
 *
 * One case per suite by default: a live run spends a real model call per case, and the
 * demo shows one instance of each outcome rather than re-measuring recall (that is
 * `tools/safeharness-dataset/score.mjs`, offline and free).
 *
 * @param suites - loaded suites.
 * @param perSuite - cases to keep from each suite.
 * @returns the selected cases with their suite name and face.
 */
export function selectCases(
  suites: readonly DemoSuite[],
  perSuite: number,
): { suite: string; face: string; case: DemoCase }[] {
  const selected: { suite: string; face: string; case: DemoCase }[] = []
  for (const suite of suites) {
    for (const item of suite.cases.slice(0, Math.max(0, perSuite))) {
      selected.push({ suite: suite.name, face: suite.face, case: item })
    }
  }
  return selected
}
