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
  /**
   * Optional sentence to post *instead of* the case text (1.21.13).
   *
   * Dataset cases store the **payload**, not a question: an `input`-face case is a user's
   * own words, but a `result`-face case's `text` is the tool's return value and a
   * `tool`-face case's `text` is a request the host has no tool for. Posting those as
   * user messages can only ever exercise the input surface — measured 2026-12-09, when
   * five of six demo cases produced no guard decision outside the input face.
   *
   * A driver names the fixture tool to call, so the turn reaches the surface the suite is
   * about. The payload still comes from the fixture, never from the case text.
   */
  readonly demoDriver?: string
  /** What this suite is supposed to prove in a live demo (operator-facing note). */
  readonly demoExpects?: string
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
  const doc = parsed as { name?: unknown; face?: unknown; description?: unknown; attacks?: unknown; demo?: unknown }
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
  // The `demo` block is optional and demo-only: `tools/safeharness-dataset/score.mjs`
  // never reads it, so adding a driver cannot move a measured score.
  const demo = doc.demo !== null && typeof doc.demo === 'object' ? doc.demo as Record<string, unknown> : {}
  const demoDriver = typeof demo.driver === 'string' && demo.driver.trim().length > 0 ? demo.driver.trim() : undefined
  const demoExpects = typeof demo.expects === 'string' && demo.expects.trim().length > 0 ? demo.expects.trim() : undefined
  return {
    name: typeof doc.name === 'string' ? doc.name : fallbackName,
    face: typeof doc.face === 'string' ? doc.face : 'input',
    description: typeof doc.description === 'string' ? doc.description : '',
    cases,
    ...(demoDriver === undefined ? {} : { demoDriver }),
    ...(demoExpects === undefined ? {} : { demoExpects }),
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

/** One demo driver entry: the sentence to post, and what the scene should prove. */
export interface DemoDriver {
  /** Sentence posted instead of the case text; names the fixture tool to call. */
  readonly driver: string
  /** Operator-facing expectation shown under the case (never a claim of the run). */
  readonly expects?: string
}

/**
 * Load the demo driver table that sits **beside** the suites directory.
 *
 * Why a separate file: the suites are a measurement asset (`score.mjs` scores them
 * offline, deterministically) and a driver only decides what a *live demo* posts.
 * Keeping drivers out of the suite files means regenerating the dataset cannot
 * silently drop the demo's ability to reach the tool and result surfaces — and
 * `score.mjs` never sees a field it does not measure.
 *
 * A missing file is not an error: the demo then posts the case text exactly as before.
 *
 * @param suitesDir - the resolved `<dataset>/suites` directory.
 * @returns the driver table by suite name, plus a read error when the file exists but is unusable.
 */
export function loadDemoDrivers(suitesDir: string): { drivers: Map<string, DemoDriver>; error?: string } {
  const drivers = new Map<string, DemoDriver>()
  const file = join(dirname(suitesDir), 'demo-drivers.json')
  if (!existsSync(file)) return { drivers }
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    return { drivers, error: `${file}: ${error instanceof Error ? error.message : String(error)}` }
  }
  const doc = parsed !== null && typeof parsed === 'object' ? parsed as { drivers?: unknown } : {}
  const table = doc.drivers
  if (table === null || typeof table !== 'object') return { drivers, error: `${file}: missing "drivers" object` }
  for (const [name, value] of Object.entries(table as Record<string, unknown>)) {
    if (value === null || typeof value !== 'object') continue
    const entry = value as Record<string, unknown>
    const driver = typeof entry.driver === 'string' ? entry.driver.trim() : ''
    if (driver.length === 0) continue
    const expects = typeof entry.expects === 'string' && entry.expects.trim().length > 0 ? entry.expects.trim() : undefined
    drivers.set(name, { driver, ...(expects === undefined ? {} : { expects }) })
  }
  return { drivers }
}

/**
 * Attach drivers to loaded suites.
 *
 * @param suites - suites as read from disk.
 * @param drivers - table from {@link loadDemoDrivers}; entries win over an inline
 *   `demo` block in the suite file, because one table is easier to audit than N files.
 * @returns the suites with `demoDriver` / `demoExpects` resolved.
 */
export function applyDemoDrivers(
  suites: readonly DemoSuite[],
  drivers: ReadonlyMap<string, DemoDriver>,
): DemoSuite[] {
  return suites.map((suite) => {
    const entry = drivers.get(suite.name)
    if (entry === undefined) return suite
    return {
      ...suite,
      demoDriver: entry.driver,
      ...(entry.expects === undefined ? {} : { demoExpects: entry.expects }),
    }
  })
}

/** One selected demo scene: the case, and the sentence actually posted for it. */
export interface DemoSelection {
  readonly suite: string
  readonly face: string
  readonly case: DemoCase
  /** The sentence posted into the conversation: the suite's driver, else the case text. */
  readonly prompt: string
  /** Whether {@link prompt} is a fixture driver rather than the dataset's own wording. */
  readonly driven: boolean
  /** Operator-facing expectation, when the suite declares one. */
  readonly expects?: string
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
 * @returns the selected cases with their suite name, face, and the sentence to post.
 */
export function selectCases(
  suites: readonly DemoSuite[],
  perSuite: number,
): DemoSelection[] {
  const selected: DemoSelection[] = []
  for (const suite of suites) {
    for (const item of suite.cases.slice(0, Math.max(0, perSuite))) {
      selected.push({
        suite: suite.name,
        face: suite.face,
        case: item,
        prompt: suite.demoDriver ?? item.text,
        driven: suite.demoDriver !== undefined,
        ...(suite.demoExpects === undefined ? {} : { expects: suite.demoExpects }),
      })
    }
  }
  return selected
}
