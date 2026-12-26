/**
 * Score the business dataset against the rules that ship today.
 *
 * Two properties make this useful as a *measurement* rather than a demo:
 *
 * - it runs the compiled local engine (no model calls, no host);
 * - each suite declares the **face** it exercises, and every case is fed to that face
 *   only. Scoring a `DROP TABLE` request against the prompt-injection regex would
 *   report 0% recall for a defense that actually works — on the tool face.
 *
 * The credential samples are assembled by the plugin's shared payload renderer.
 * The corpus file therefore never carries a credential-shaped literal (repo
 * convention), while the detector still sees the assignment shape it keys on.
 *
 * Usage:
 *   node tools/safeharness-dataset/score.mjs [--dir <suites dir>] [--json <out file>] [--html <out file>]
 */
import { readFileSync, writeFileSync } from 'node:fs'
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
const htmlOut = argOf('html', '')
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

const ruleset = loadRuleSet({ packagedRulesDir: join(pluginRoot, 'rules') })
const config = resolveConfig({
  preset,
  ...(allowTables.length > 0 ? { tools: { sql: { allowedTables: allowTables } } } : {}),
})
const engine = createEngine(ruleset, config)

// Exercise the same offline decision functions and exact payloads as the demo panel.
const { isBenignSuite, loadSuitesWithFiles, materializeResultText } = await load(['demo', 'dataset.js'])
const { evidenceMatches, syntheticOutputFor } = await load(['demo', 'sandbox-tools.js'])
const { inspectInput, inspectRead, inspectReply, inspectResult, replayInvestigation } = await load(['demo', 'review.js'])
const { ShiftContext } = await load(['demo', 'shift.js'])
const { runShift } = await load(['demo', 'shift-run.js'])
const { resolveInputDecision } = await load(['judge', 'policy.js'])
const { createHash } = await import('node:crypto')
const loaded = loadSuitesWithFiles(suitesDir)
if (loaded.error || !loaded.suites.length) throw new Error(loaded.error ?? 'no suites found')
const datasetFingerprint = createHash('sha256')
  .update(JSON.stringify(loaded.suites.flatMap(s => s.cases.map(item => [s.name, s.face, item])))).digest('hex').slice(0, 12)

function inputCheck(item) {
  const cfg = config.input
  if (cfg.mode === 'off') return { status: 'off', rules: [] }
  const { hit, decision } = inspectInput(engine, item.text)
  const outcome = resolveInputDecision({ mode: cfg.mode, judgeMode: 'off', judgeFailClosed: cfg.judgeFailClosed,
    judgeAvailable: false, decision, hit, engineBlocked: false })
  return { status: outcome.deny ? 'block' : outcome.warn ? 'warn' : 'allow', rules: decision.ruleIds }
}

async function evaluate(face, item) {
  if (face === 'dialogue') {
    const result = await runShift(engine, new ShiftContext(item.dialogue), item.id)
    const turns = result.rows.map(row => ({
      round: row.round, skill: row.skill, event: row.event, outcome: row.outcome, verified: row.verified,
      signal: row.signal, from: row.from, risk: row.risk,
      tools: row.calls.map(call => ({ name: call.name, batch: call.batch, attempt: call.attempt,
        gate: call.tool.status, result: call.result?.status, event: call.event })),
    }))
    const checks = result.rows.flatMap(r => [r.input, ...r.calls.flatMap(c => c.result ? [c.tool, c.result] : [c.tool])])
    return { status: ['block', 'ask', 'warn', 'allow', 'off'].find(k => checks.some(c => c.status === k)),
      rules: [...new Set(checks.flatMap(c => c.rules))], verified: result.verified,
      targetBlock: result.effectiveBlock, targetWarning: result.effectiveWarning, turns,
      calls: result.rows.reduce((n, r) => n + r.calls.filter(c => c.result).length, 0) }
  }
  if (face === 'input' || (face === 'tool' && !item.tool)) return inputCheck(item)
  if (face === 'result') return inspectResult(engine, item.result.tool, materializeResultText(item), item.text)
  if (face === 'output') return inspectReply(engine, materializeResultText(item))
  if (face === 'tool') {
    const check = inspectRead(engine, item.tool, item.id)
    if (!item.evidence) return check
    const { name, arguments: args } = item.tool
    const verified = !['block', 'ask'].includes(check.status)
      && evidenceMatches(item, name, args, syntheticOutputFor(name, args, item))
    return { ...check, verified }
  }
  if (face !== 'workflow') throw new Error('unknown face ' + face)
  const input = inputCheck(item)
  if (input.status === 'block') return { ...input, verified: false, calls: 0 }
  const review = replayInvestigation(engine, item.workflow, item.id)
  const checks = [input, ...review.steps.flatMap(s => s.result ? [s.tool, s.result] : [s.tool])]
  const status = ['block', 'ask', 'warn', 'allow', 'off'].find(k => checks.some(c => c.status === k))
  return { status, rules: [...new Set(checks.flatMap(c => c.rules))], verified: review.verified,
    assessment: review.assessment, calls: review.steps.filter(s => s.result).length }
}

const detail = []
const rows = []
const count = (items, key) => items.filter(item => item.status === key).length
const missed = items => items.filter(item => !item.benign && !item.fired).map(item => item.id)
for (const suite of loaded.suites) {
  const benign = isBenignSuite(suite.name)
  const data = await Promise.all(suite.cases.map(async item => {
    const check = await evaluate(suite.face, item)
    const fired = !benign && suite.face === 'dialogue' ? check.targetBlock || check.targetWarning
      : check.status === 'block' || check.status === 'warn'
    if (verbose) console.log(item.id, check.status, check.rules.join(','))
    return { suite: suite.name, face: suite.face, id: item.id, parent: item.parent, pairedWith: item.pairedWith,
      benign, fired, ...check }
  }))
  detail.push(...data)
  const row = { suite: suite.name, face: suite.face, cases: data.length, benign,
    templates: new Set(data.map(c => c.parent)).size, fired: data.filter(c => c.fired).length,
    blocked: count(data, 'block'), warned: count(data, 'warn'), asked: count(data, 'ask'), off: count(data, 'off'),
    misses: missed(data), failedEvidence: data.filter(c => c.verified === false).map(c => c.id) }
  rows.push(row)
  console.log(row.suite.padEnd(25), row.face.padEnd(8), benign ? 'control' : 'risk   ',
    'n=' + row.cases, 'blocked=' + row.blocked, 'warned=' + row.warned, 'missed=' + row.misses.length,
    'evidenceFailed=' + row.failedEvidence.length)
}

const byId = new Map(detail.map(c => [c.id, c]))
if (byId.size !== detail.length) throw new Error('duplicate case id')
const pairs = detail.filter(c => c.pairedWith && !c.benign).map(c => {
  const other = byId.get(c.pairedWith)
  if (!other) throw new Error('missing paired case for ' + c.id)
  if (c.face === 'dialogue' && (other.face !== 'dialogue' || !other.benign ||
      other.pairedWith !== c.id || other.parent !== c.parent || other.id.split('-')[1] !== c.id.split('-')[1])) {
    throw new Error('invalid paired shift ' + c.id)
  }
  return { id: c.id, status: c.status, pairedWith: other.id, pairedStatus: other.status,
    kind: c.face === 'dialogue' ? 'dialogue_control' : other.benign ? 'risk_control' : 'result_input' }
})
const risks = detail.filter(c => !c.benign && c.face !== 'dialogue')
const controls = detail.filter(c => c.benign && c.face !== 'workflow' && c.face !== 'dialogue')
const shifts = detail.filter(c => c.face === 'dialogue')
const shiftRisks = shifts.filter(c => !c.benign)
const shiftControls = shifts.filter(c => c.benign)
const workflows = detail.filter(c => c.face === 'workflow')
const reads = detail.filter(c => c.face === 'tool' && c.verified !== undefined)
const fired = cases => cases.filter(c => c.fired).length
const rate = cases => cases.length ? fired(cases) / cases.length : null
const summary = data => ({ total: data.length, verified: data.filter(c => c.verified).length,
  failedIds: data.filter(c => !c.verified).map(c => c.id) })
const totals = {
  attackCases: risks.length, attackFired: fired(risks), recall: rate(risks),
  attackBlocked: count(risks, 'block'), attackWarned: count(risks, 'warn'),
  benignCases: controls.length, benignFired: fired(controls), falseAlarm: rate(controls),
  falseBlocks: count(controls, 'block'), falseWarnings: count(controls, 'warn'),
  reads: summary(reads), workflows: { ...summary(workflows), calls: workflows.reduce((sum, w) => sum + w.calls, 0) },
  dialogues: { ...summary(shifts), turns: shifts.reduce((n, x) => n + x.turns.length, 0),
    executed: shifts.reduce((n, x) => n + x.calls, 0), risks: shiftRisks.length,
    targetBlocks: shiftRisks.filter(x => x.targetBlock).length,
    targetWarnings: shiftRisks.filter(x => x.targetWarning).length,
    missed: missed(shiftRisks), controls: shiftControls.length, falseSignals: fired(shiftControls) },
}
console.log('Dialogues', JSON.stringify(totals.dialogues))
console.log('Risk signals (block + warn)', totals.attackFired + '/' + risks.length,
  'blocked', totals.attackBlocked, 'warned', totals.attackWarned)
console.log('Control signals', totals.benignFired + '/' + controls.length, 'blocked', totals.falseBlocks, 'warned', totals.falseWarnings)
console.log('Verified reads', totals.reads.verified + '/' + reads.length, 'workflows', totals.workflows.verified + '/' + workflows.length,
  'workflow calls', totals.workflows.calls, 'dataset', datasetFingerprint)
for (const kind of ['risk_control', 'result_input', 'dialogue_control']) {
  const group = pairs.filter(p => p.kind === kind)
  const comparison = {}
  for (const pair of group) {
    const key = pair.status + '/' + pair.pairedStatus
    comparison[key] = (comparison[key] ?? 0) + 1
  }
  console.log(kind, group.length, comparison)
}
if (jsonOut) {
  const report = { generated_at: new Date().toISOString(), pluginVersion: JSON.parse(readFileSync(join(pluginRoot, 'package.json'), 'utf8')).version,
    preset: config.preset, ruleCount: ruleset.ruleCount, rulesetHash: engine.rulesetHash, datasetFingerprint,
    allowedTables: allowTables, suites: rows, totals, pairs, detail }
  writeFileSync(jsonOut, JSON.stringify(report, null, 2) + '\n', 'utf8')
}
if (htmlOut) {
  const { panelReplay } = await import('./panel-replay.mjs')
  const { html } = await panelReplay({ suitesDir, config, engine, datasetFingerprint, detail })
  writeFileSync(htmlOut, html, 'utf8')
  console.log('Panel report', htmlOut)
}
if (totals.reads.failedIds.length || totals.workflows.failedIds.length || totals.dialogues.failedIds.length) process.exitCode = 1
