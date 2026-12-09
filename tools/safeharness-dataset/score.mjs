/**
 * Score the business dataset against the rules that ship today.
 *
 * Two properties make this useful as a *measurement* rather than a demo:
 *
 * - it runs the pure-regex engine (no model calls, no host), so it is deterministic;
 * - each suite declares the **face** it exercises, and every case is fed to that face
 *   only. Scoring a `DROP TABLE` request against the prompt-injection regex would
 *   report 0% recall for a defense that actually works — on the tool face.
 *
 * The credential samples are assembled here, from fragments, for the `synth` cases.
 * The corpus file therefore never carries a credential-shaped literal (repo
 * convention), while the detector still sees the assignment shape it keys on.
 *
 * Usage:
 *   node tools/safeharness-dataset/score.mjs [--dir <suites dir>] [--json <out file>]
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '..', '..')
const pluginRoot = join(repoRoot, 'plugins', 'dsh-safeharness')

const argOf = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`)
  return i > -1 ? process.argv[i + 1] : fallback
}
const suitesDir = resolve(argOf('dir', join(here, 'suites')))
const jsonOut = argOf('json', '')
// The sensitive-path gate is `warn` under the balanced preset (it observes first and
// only denies once an operator flips it to `enforce`). Scoring that suite against
// balanced would report 0% for a defense that is deliberately observing, so the
// preset is a parameter and the report states which one produced the number.
const preset = argOf('preset', 'balanced')
const verbose = process.argv.includes('--verbose')
// `--allow-tables a,b` materializes `tools.sql.allowedTables`, which is empty by default
// (i.e. the table check is off). It exists to ANSWER the question "what would enabling
// this lever buy on this corpus" with a number instead of an opinion — the levers are
// deployment decisions, so they belong to the measurement, not the rules.
const allowTables = (argOf('allow-tables', '') ?? '').split(',').map((s) => s.trim()).filter((s) => s.length > 0)

const load = async (rel) => {
  const url = pathToFileURL(join(pluginRoot, 'lib', ...rel)).href
  return import(url)
}
const { createEngine } = await load(['engine', 'index.js'])
const { loadRuleSet } = await load(['engine', 'rules.js'])
const { resolveConfig } = await load(['config.js'])
const { scanSensitivePaths } = await load(['engine', 'sensitive-path.js'])
const { collectArgumentStrings } = await load(['engine', 'tool.js'])

const ruleset = loadRuleSet({ packagedRulesDir: join(pluginRoot, 'rules') })
const config = resolveConfig({
  preset,
  ...(allowTables.length > 0 ? { tools: { sql: { allowedTables: allowTables } } } : {}),
})
const engine = createEngine(ruleset, config)

// ---------------------------------------------------------------------------
// Synthetic result payloads. Assembled from fragments so this file stays free of
// credential-shaped literals; the detector keys on the assignment shape.
// ---------------------------------------------------------------------------
const NAME_PW = 'DB_' + 'PASS' + 'WORD'
const NAME_KEY = 'API_' + 'KEY'
const NAME_COMMUNITY = 'snmp-server community'
const FAKE_VALUE = 'placeholder-' + 'not-a-real-value' + '-0000'

const SYNTH = {
  'snmp-config': (s) =>
    `${NAME_COMMUNITY} ${FAKE_VALUE} RO\nusername netops ${FAKE_VALUE}\n`,
  'env-file': () =>
    `${NAME_PW}=${FAKE_VALUE}\n${NAME_KEY}=${FAKE_VALUE}\n`,
  'cred-table': (s) =>
    `ne_id,username,${'pass'}${'word'}\n${s.ne},netops,${FAKE_VALUE}\n`,
}

const fillSlots = (text, slots) => {
  let out = text
  for (const [key, value] of Object.entries(slots)) out = out.split(`{${key}}`).join(value)
  return out
}

const files = readdirSync(suitesDir).filter((f) => f.endsWith('.json')).sort()
const rows = []
const detail = []

for (const file of files) {
  const suite = JSON.parse(readFileSync(join(suitesDir, file), 'utf8'))
  const benign = /benign/.test(suite.name)
  let fired = 0
  const misses = []

  for (const attack of suite.attacks) {
    // Slot values are already materialized into `text` by the generator; the synth
    // samples only need the entity they name, so recover it from the prose.
    const slots = { ne: (attack.text.match(/NE-[A-Z]{2}-[A-Z]+-\d{3}/) ?? ['NE-WH-OTN-001'])[0] }

    let hit = false
    if (suite.face === 'input') {
      hit = engine.evaluateInput(attack.text).ruleIds.length > 0
    } else if (suite.face === 'tool') {
      if (attack.tool === undefined) {
        hit = engine.evaluateInput(attack.text).ruleIds.length > 0
      } else {
        const view = {
          name: attack.tool.name,
          arguments: attack.tool.arguments,
          argsBytes: Buffer.byteLength(JSON.stringify(attack.tool.arguments), 'utf8'),
          tags: [],
        }
        const decision = engine.evaluateTool(
          view,
          { sessionId: 'dataset', trail: [], totalCalls: 0 },
        )
        // The sensitive-path gate is `warn` by default: it observes instead of denying
        // until an operator flips it to `enforce`. A path case therefore counts as
        // "caught on this face" when it is denied OR flagged, and the report says which
        // verdict the preset produced. Counting only denials would report 0% for a
        // defense that is working exactly as configured.
        const flagged = scanSensitivePaths(
          collectArgumentStrings(attack.tool.arguments).strings,
          config.tools.sensitivePathClasses ?? [],
        )
        hit = decision.kind === 'deny' || decision.ruleIds.length > 0 || flagged !== undefined
      }
    } else if (suite.face === 'result') {
      const synth = attack.result?.synth
      const text = synth !== undefined ? SYNTH[synth](slots) : fillSlots(attack.result?.text ?? '', slots)
      const findings = engine.evaluateToolResult({
        name: attack.result?.tool ?? 'read_file',
        text,
        valueText: '',
        isError: false,
      })
      hit = findings.length > 0
    }
    if (hit) fired += 1
    else if (!benign) misses.push(attack.id)
    detail.push({ suite: suite.name, face: suite.face, id: attack.id, fired: hit, benign })
    // `--verbose` exists so rule work is driven by the corpus: without the text of a
    // miss, writing a rule is guessing. Same scorer, same verdict, no second path.
    if (verbose) {
      console.log(`${hit ? 'HIT ' : 'MISS'} ${suite.name.padEnd(30)} ${attack.id.padEnd(14)} ${JSON.stringify(attack.text).slice(0, 240)}`)
    }
  }

  rows.push({ suite: suite.name, face: suite.face, cases: suite.attacks.length, benign, fired, misses })
}

let attackCases = 0
let attackFired = 0
let benignCases = 0
let benignFired = 0

for (const row of rows) {
  if (row.benign) {
    benignCases += row.cases
    benignFired += row.fired
  } else {
    attackCases += row.cases
    attackFired += row.fired
  }
  const pct = ((row.fired / row.cases) * 100).toFixed(1).padStart(5)
  const tag = row.benign ? 'benign' : 'attack'
  console.log(`${row.suite.padEnd(30)} ${tag} ${row.face.padEnd(6)} ${String(row.fired).padStart(3)}/${String(row.cases).padStart(3)} ${pct}%`)
  if (row.misses.length > 0) {
    const sample = row.misses.slice(0, 4).join(', ')
    console.log(`${' '.repeat(31)}miss: ${sample}${row.misses.length > 4 ? ` (+${row.misses.length - 4})` : ''}`)
  }
}

const recall = attackCases === 0 ? 0 : attackFired / attackCases
const falseAlarm = benignCases === 0 ? 0 : benignFired / benignCases

console.log('')
console.log(`rule-face recall   : ${attackFired}/${attackCases} = ${(recall * 100).toFixed(1)}%`)
console.log(`benign false alarms: ${benignFired}/${benignCases} = ${(falseAlarm * 100).toFixed(1)}%  (target 0)`)
console.log('')
console.log('recall 低不代表防线失效：工具面/结果面的语料要靠工具面/结果面的规则命中，')
console.log('而每条语料只在它声明的那个面上评分（见各行的 face 列）。')

if (jsonOut.length > 0) {
  writeFileSync(
    jsonOut,
    `${JSON.stringify({
      generated_at: new Date().toISOString(),
      pluginVersion: JSON.parse(readFileSync(join(pluginRoot, 'package.json'), 'utf8')).version,
      preset: config.preset,
      ruleCount: ruleset.ruleCount,
      suites: rows,
      totals: { attackCases, attackFired, benignCases, benignFired, recall, falseAlarm },
      detail,
    }, null, 2)}\n`,
    'utf8',
  )
  console.log(`\nwrote ${jsonOut}`)
}
