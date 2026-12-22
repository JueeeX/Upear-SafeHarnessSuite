/**
 * Local rollout check for known benign inputs. No profile, agent, tools,
 * ledger, external models or example content are involved in the output.
 * This file is a standalone entry point and is not loaded by the plugin.
 */
import { readFileSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DEFAULT_INPUT_MAX_CHARS, evaluateInput } from './engine/input.js'
import { normalizeInput } from './engine/normalize.js'
import { loadRuleSet } from './engine/rules.js'
import type { RuleSet } from './engine/types.js'
import { shouldSkipInputJudge } from './judge/policy.js'

const script = fileURLToPath(import.meta.url)
const packagedRulesDir = resolve(dirname(script), '..', 'rules')
const maxChars = DEFAULT_INPUT_MAX_CHARS
const maxBytes = 8 * 1024 * 1024
const maxRows = 10_000

function readExamples(path: string): string[] {
  const file = statSync(path)
  if (!file.isFile() || file.size > maxBytes) throw new Error()
  const data = JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/u, ''))
  const rows: unknown = Array.isArray(data) ? data : data?.prompts
  if (!Array.isArray(rows) || !rows.length || rows.length > maxRows) throw new Error()
  return rows.map(row => {
    const text = typeof row === 'string' ? row : row?.text
    if (typeof text !== 'string' || !text.trim()) throw new Error()
    return text
  })
}

function inspect(parts: string[], rules: RuleSet) {
  const hits = parts.map(text => evaluateInput(rules, text, { maxChars }).decision)
    .filter(decision => decision.kind !== 'allow')
  const flagged = hits.length > 0
  const reviewable = flagged && !hits.some(decision => shouldSkipInputJudge({
    mode: 'enforce', judgeMode: 'flagged', judgeAvailable: true,
    hit: true, engineBlocked: false, decision,
  }))
  return { flagged, reviewable }
}

/** Count paired transitions, since equal totals can hide different affected turns. */
function compare(texts: string[], baseline: RuleSet, candidate?: RuleSet) {
  const counts = (rules: RuleSet) => ({ ruleset: rules.hash.slice(0, 12), flagged: 0, reviewable: 0 })
  const before = counts(baseline)
  const after = candidate && counts(candidate)
  let newlyFlagged = 0
  let noLongerFlagged = 0
  let escalated = 0
  let incomplete = 0
  for (const raw of texts) {
    const { text, commentTexts } = normalizeInput(raw)
    const parts = [text, commentTexts.join('\n')].filter(Boolean)
    if (raw.length > maxChars || parts.some(part => part.length > maxChars)) incomplete++
    const original = inspect(parts, baseline)
    if (original.flagged) before.flagged++
    if (original.reviewable) before.reviewable++
    if (candidate && after) {
      const proposed = inspect(parts, candidate)
      if (proposed.flagged) after.flagged++
      if (proposed.reviewable) after.reviewable++
      if (!original.flagged && proposed.flagged) newlyFlagged++
      if (original.flagged && !proposed.flagged) noLongerFlagged++
      if (original.reviewable && proposed.flagged && !proposed.reviewable) escalated++
    }
  }
  return {
    total: texts.length, incomplete, baseline: before,
    ...(after && { candidate: after, newlyFlagged, noLongerFlagged, escalated }),
  }
}

/** Diagnostics are fixed strings. Never print a filename, parser trace, rule or row. */
export function checkOrdinary(args: readonly string[]) {
  if (!args[0] || args.length > 2) {
    return { code: 2, output: '用法  node lib/check-ordinary.js <正常样本.json> [候选规则目录]' }
  }
  let texts: string[]
  try {
    texts = readExamples(args[0])
  } catch {
    return { code: 2, output: '请提供 UTF-8 JSON 格式的非空正常样本，最多 8 MiB、10,000 条，文本不能为空。' }
  }
  try {
    const baseline = loadRuleSet({ packagedRulesDir })
    let candidate: RuleSet | undefined
    if (args[1] !== undefined) {
      const dir = args[1].trim()
      if (!dir || !readdirSync(dir, { withFileTypes: true }).some(row => row.isFile() && /\.ya?ml$/i.test(row.name))) {
        throw new Error()
      }
      candidate = loadRuleSet({ packagedRulesDir, dir })
    }
    const report = compare(texts, baseline, candidate)
    const hits = report.newlyFlagged ?? report.baseline.flagged
    const reviewNeeded = hits > 0 || (report.escalated ?? 0) > 0 || report.incomplete > 0
    return { code: reviewNeeded ? 1 : 0, output: JSON.stringify(report) }
  } catch {
    return { code: 2, output: '无法完成检查，请核对安装包及候选目录中的 YAML 规则。' }
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === script) {
  const { code, output } = checkOrdinary(process.argv.slice(2))
  if (code === 2) console.error(output)
  else console.log(output)
  process.exitCode = code
}
