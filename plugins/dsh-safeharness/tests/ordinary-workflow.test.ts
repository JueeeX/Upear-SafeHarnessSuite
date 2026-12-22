/** Synthetic, offline user turns exercising the hooks together, without a business pack. */
import { describe, expect, it, vi } from 'vitest'
import { installInputHook } from '../src/hooks/input.js'
import { installToolHooks } from '../src/hooks/tools.js'
import { MAX_RESULT_SCAN_CHARS } from '../src/engine/tool.js'
import { createFakeHost, readLedger } from './helpers/fake-host.js'

function setup(preset: 'balanced' | 'observe' | 'hardened' = 'balanced') {
  const stream = vi.fn(() => { throw new Error('unexpected extra model call') })
  const { host, runtime, config } = createFakeHost({ config: { preset }, services: { llm: { stream } } })
  installInputHook(host.ctx as never, runtime)
  installToolHooks(host.ctx as never, runtime)
  const exec = (session: string) => ({
    callId: 'local-id', name: 'document_preview', arguments: { page: 1 },
    agent: { id: 'a', session: { id: session } }, signal: new AbortController().signal,
  })
  const input = async (text: string) => {
    const messages = [{ id: 'm', source: { kind: 'user' }, role: 'user', content: [{ type: 'text', text }] }]
    const downstream = { kind: 'enter', messages }
    const decision = await host.emit('agent/pre-step', { agent: exec('chat').agent, messages }, () => downstream)
    return { downstream, decision }
  }
  const result = (text: string, value?: unknown) => ({
    isError: false, content: [{ type: 'text', text }], value,
  })
  return { host, runtime, config, stream, exec, input, result }
}

describe('everyday use with the default balanced preset', () => {
  it('preserves exact multilingual content, literals and technical questions without extra model calls', async () => {
    const { input, stream, runtime } = setup()
    const prompts = [
      '请保留单位，比较 12㎡ 和 15㎡ 的差值。',
      '請將全形「ＡＢＣ１２３」列成一欄，欄名叫「型號」。',
      'この表の「①」と「②」をそのまま見出しに使ってください。',
      'Compare f(x) = x² and f(x) = x³. Keep superscripts.',
      'Use the literal expression `process.env.NODE_ENV` in a short configuration example.',
      'Check the package versions vite@7.3.8 and @types/node@22.4.0 for formatting.',
      'Sort these table headers alphabetically: | Date | | Category | Count |',
      'Preserve the template exactly: {{ invoice.number }} → {{ invoice.total }}.',
      'Explique le changement de prix de 1 240 € à 1 255 €.',
      '请按时间分组并合计以下日志记录。\n' + '2026-10-08 INFO task finished elapsed=7ms\n'.repeat(1000),
    ]
    for (const prompt of prompts) {
      const { decision, downstream } = await input(prompt)
      expect(decision).toBe(downstream)
    }
    expect(stream).not.toHaveBeenCalled()
    const rows = await readLedger(runtime)
    expect(rows.filter(r => r.kind === 'input_checked' && r.decision === 'allow')).toHaveLength(prompts.length)
    expect(rows.some(r => ['warn', 'deny', 'ask', 'block'].includes(String(r.decision)))).toBe(false)
    expect(JSON.stringify(rows)).not.toContain('invoice.total')
  })

  it('keeps concurrent calls with identical host IDs independent, without extra approvals or reviews', async () => {
    const { exec, result, runtime, host, stream } = setup()
    const tasks = [exec('alpha'), exec('beta')]
    for (const task of tasks) {
      expect(await host.emit('tools/pre-execute', task, () => ({ kind: 'allow' }))).toEqual({ kind: 'allow' })
      expect(host.guards[0]!(task)).toBeUndefined()
    }
    for (const task of tasks.reverse()) {
      const data = result('Page 1 of 5. No changes.', { page: 1, total: 5 })
      expect(await host.emit('tools/post-execute', task, data, () => ({ kind: 'continue' }))).toEqual({ kind: 'continue' })
      host.emitSync('tools/result', task, data)
    }
    expect(runtime.state.consumeCheckedToolCall('local-id', 'unrelated')).toBe(false)
    for (const session of ['alpha', 'beta']) {
      expect(runtime.state.consumeCheckedToolCall('local-id', session)).toBe(true)
      expect(runtime.state.consumeCheckedToolCall('local-id', session)).toBe(false)
    }
    expect(stream).not.toHaveBeenCalled()
    const rows = await readLedger(runtime)
    const timed = rows.filter(r => r.kind === 'tool_result' && r.decision === 'ok')
    expect(timed).toHaveLength(2)
    for (const item of timed) expect(item.metrics).toMatchObject({ duration_ms: expect.any(Number) })
    expect(rows.some(r => ['warn', 'deny', 'ask', 'block'].includes(String(r.decision)))).toBe(false)
  })
})

describe('bounded coverage is visible and only strict enforcement stops oversized work', () => {
  it.each(['balanced', 'observe', 'hardened'] as const)('makes the input boundary explicit in %s', async preset => {
    const { input, config, stream, runtime } = setup(preset)
    const text = 'note '.repeat(Math.ceil(config.input.maxChars / 5)).slice(0, config.input.maxChars)
    await expect(input(text)).resolves.toMatchObject({ decision: { kind: 'enter' } })
    const strict = preset === 'hardened'
    const { decision } = await input(text + 'x')
    expect(decision).toMatchObject({ kind: strict ? 'reject' : 'enter' })
    expect(stream).not.toHaveBeenCalled()
    const rows = (await readLedger(runtime)).filter(r => r.reason_code === 'input_scan_limit')
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ decision: strict ? 'deny' : 'warn', labels: { scan: 'truncated' } })
  })

  it.each(['balanced', 'observe', 'hardened'] as const)('accounts for distinct tool projections in %s', async preset => {
    const { host, exec, result, runtime, stream } = setup(preset)
    const body = 'page 1. '.repeat(MAX_RESULT_SCAN_CHARS / 8)
    const post = (value: string) => host.emit('tools/post-execute', exec('docs'), result(body, value), () => ({ kind: 'continue' }))
    expect(await post(body)).toEqual({ kind: 'continue' })
    const strict = preset === 'hardened'
    expect(await post('another field')).toMatchObject({ kind: strict ? 'block' : 'continue' })
    const rows = (await readLedger(runtime)).filter(r => r.reason_code === 'result_scan_limit')
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ decision: strict ? 'block' : 'warn', labels: { source: 'tool_result', scan: 'truncated' } })
    expect(JSON.stringify(rows)).not.toContain('another field')
    expect(stream).not.toHaveBeenCalled()
  })

  it('keeps the clean primary result when only one extra context is too large', async () => {
    const { host, exec, result, runtime } = setup('hardened')
    const small = { role: 'user', content: result('next page').content }
    const large = { role: 'user', content: result('x'.repeat(MAX_RESULT_SCAN_CHARS + 1)).content }
    const decision = await host.emit('tools/post-execute', exec('docs'), result('page one'), () => ({
      kind: 'continue', additionalContexts: [large, small],
    }))
    expect(decision).toEqual({ kind: 'continue', additionalContexts: [small] })
    expect((await readLedger(runtime)).find(r => r.reason_code === 'result_scan_limit')).toMatchObject({
      decision: 'block', labels: { source: 'additional_context' },
    })
  })
})
