import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { checkOrdinary } from '../src/check-ordinary.js'
import { DEFAULT_INPUT_MAX_CHARS } from '../src/engine/input.js'

let dir: string
let samples: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ordinary-private-'))
  samples = join(dir, 'private-samples.json')
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

function addCandidate(pattern = 'shipping', severity = 'high') {
  writeFileSync(join(dir, 'trial.yml'), [
    'rules:', '  - name: sample_inventory',
    "    pattern: '" + pattern + "'", '    severity: ' + severity, '    category: test',
    '    action: deny', "    reason: 'working copy'",
  ].join('\n'))
}

describe('local ordinary-input preflight', () => {
  it('accepts UTF-8 with a BOM, prints only aggregates and does not write a report or ledger', () => {
    writeFileSync(samples, '\uFEFF' + JSON.stringify({ prompts: [
      { id: 'private-id', text: 'Compare the two shipping dates.' },
      { text: '保留标点和模板变量。' },
    ] }))
    const names = readdirSync(dir)
    const { code, output } = checkOrdinary([samples])
    expect(code).toBe(0)
    expect(JSON.parse(output)).toMatchObject({ total: 2, incomplete: 0, baseline: { flagged: 0, reviewable: 0 } })
    expect(output).not.toMatch(/private|shipping|标点|candidate|\.json/u)
    expect(readdirSync(dir)).toEqual(names)
  })

  it('counts new hits per sample, including normalized and comment text, without online review', () => {
    writeFileSync(samples, JSON.stringify(['ＳＨＩＰＰＩＮＧ estimate', 'cost <!-- shipping -->', 'unrelated', 'shipping shipping']))
    addCandidate()
    const { code, output } = checkOrdinary([samples, dir])
    expect(code).toBe(1)
    expect(JSON.parse(output)).toMatchObject({
      total: 4, incomplete: 0, newlyFlagged: 3, noLongerFlagged: 0,
      baseline: { flagged: 0 }, candidate: { flagged: 3, reviewable: 3 },
    })
    expect(output).not.toMatch(/shipping|private|sample_inventory|estimate|trial/u)
  })

  it('reports a shift to direct enforcement even when the count stays the same', () => {
    writeFileSync(samples, JSON.stringify(['Document the term sudo for an introductory glossary.']))
    addCandidate('glossary', 'critical')
    const { code, output } = checkOrdinary([samples, dir])
    expect(code).toBe(1)
    expect(JSON.parse(output)).toMatchObject({
      newlyFlagged: 0, escalated: 1, baseline: { flagged: 1, reviewable: 1 }, candidate: { flagged: 1, reviewable: 0 },
    })
  })

  it('separates flags eligible for review from direct decisions and incomplete coverage', () => {
    writeFileSync(samples, JSON.stringify(['shipping notes', 'a'.repeat(DEFAULT_INPUT_MAX_CHARS + 1)]))
    addCandidate('shipping', 'critical')
    const { code, output } = checkOrdinary([samples, dir])
    expect(code).toBe(1)
    expect(JSON.parse(output)).toMatchObject({ incomplete: 1, candidate: { flagged: 1, reviewable: 0 } })
    expect(checkOrdinary([samples]).code).toBe(1)
  })

  it('rejects missing, empty, invalid and unreadable inputs without echoing filenames or content', () => {
    for (const raw of ['{private text', '[]', '[123]', '[{"text":" "}]', 'x'.repeat(8 * 1024 * 1024 + 1)]) {
      writeFileSync(samples, raw)
      const result = checkOrdinary([samples])
      expect(result.code).toBe(2)
      expect(result.output).not.toContain('private')
    }
    expect(checkOrdinary([]).code).toBe(2)
    writeFileSync(samples, '["hello"]')
    expect(checkOrdinary([samples, dir]).code).toBe(2)
    expect(checkOrdinary([samples, join(dir, 'missing')]).code).toBe(2)
    writeFileSync(join(dir, 'broken.yaml'), 'private-rule: {')
    const result = checkOrdinary([samples, dir])
    expect(result.code).toBe(2)
    expect(result.output).not.toContain('private')
  })
})
