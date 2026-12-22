/**
 * Config resolution: preset expansion, per-field override precedence, fail-loud
 * validation. The preset layer is the part with real risk (a schema default that
 * pre-empts the preset would silently run `balanced` enforcement under `observe`),
 * so it is tested first.
 */
import { describe, expect, it } from 'vitest'
import { Config, ConfigError, isVolatileConfigPath, MAX_BUFFERED_OUTPUT_CHARS, mergeConfigLayers, resolveConfig } from '../src/config.js'

describe('resolveConfig — host-validated config (R37)', () => {
  it('uses an explicit startup-only HTTP panel access policy', () => {
    expect(resolveConfig(Config({}) as never).panelAccess).toBe('local')
    for (const panelAccess of ['local', 'summary', 'off'] as const) {
      expect(resolveConfig(Config({ panelAccess }) as never).panelAccess).toBe(panelAccess)
    }
    expect(() => resolveConfig({ panelAccess: 'remote' as never })).toThrow(/panelAccess/u)
    expect(isVolatileConfigPath(['panelAccess'])).toBe(false)
    expect(isVolatileConfigPath(['output', 'bufferOverflow'])).toBe(true)
  })

  it('does not let schemastery materialize absent arrays (they used to defeat presets)', () => {
    // Regression: a bare `z.array(...)` validates a missing key into `[]`, and the
    // host hands that validated object to apply(); resolveConfig then saw an
    // "explicit" empty list and dropped the preset's failOn/blockOn on every real
    // host (M4 live finding). `keepAbsent` keeps absence absent.
    const validated = Config({}) as Record<string, unknown>
    expect(validated['posture']).toEqual({})
    // `.volatile()` scalars DO materialize (as live boxes holding undefined); they
    // must unwrap to "absent" and leave the preset in charge, not pre-empt it.
    expect(resolveConfig(validated as never).input.mode).toBe('enforce')
    expect(resolveConfig(validated as never).results.blockOn).toEqual(['credential_leak'])
    expect(JSON.stringify(validated)).not.toContain('"failOn"')
    expect(JSON.stringify(validated)).not.toContain('"blockOn"')
  })

  it('still expands the hardened preset after host validation', () => {
    const config = resolveConfig(Config({ preset: 'hardened' }) as never)
    expect(config.posture.failOn).toEqual([
      'sandbox_danger_full_access',
      'hmr_enabled',
      'plugin_version_mismatch',
      'engine_sidecar_unavailable',
    ])
    expect(config.results.blockOn).toEqual(['credential_leak', 'injection_marker'])
  })

  it('honours an explicitly emptied array as an operator override', () => {
    const config = resolveConfig(Config({ preset: 'hardened', posture: { failOn: [] }, results: { blockOn: [] } }) as never)
    expect(config.posture.failOn).toEqual([])
    expect(config.results.blockOn).toEqual([])
  })
})

describe('resolveConfig — preset expansion', () => {
  it('defaults to the balanced preset', () => {
    const config = resolveConfig({})
    expect(config.preset).toBe('balanced')
    expect(config.input.mode).toBe('enforce')
    expect(config.tools.mode).toBe('enforce')
    expect(config.results.mode).toBe('warn')
    expect(config.output.mode).toBe('warn')
    expect(config.approval.mode).toBe('delegate')
    expect(config.audit.required).toBe(true)
  })

  it('observe never enforces on any surface', () => {
    const config = resolveConfig({ preset: 'observe' })
    expect(config.input.mode).toBe('warn')
    expect(config.tools.mode).toBe('warn')
    expect(config.results.mode).toBe('warn')
    expect(config.output.mode).toBe('warn')
    expect(config.audit.required).toBe(false)
    expect(config.posture.failOn).toEqual([])
  })

  it('hardened enforces everything and gates load on posture', () => {
    const config = resolveConfig({ preset: 'hardened' })
    expect(config.input.mode).toBe('enforce')
    expect(config.tools.mode).toBe('enforce')
    expect(config.results.mode).toBe('enforce')
    expect(config.approval.mode).toBe('policy')
    expect(config.posture.failOn).toEqual([
      'sandbox_danger_full_access',
      'hmr_enabled',
      // §7 row 10: a hardened deployment must refuse the load on a host version mismatch.
      'plugin_version_mismatch',
      // 1.2.0: an explicitly configured Python engine must be running.
      'engine_sidecar_unavailable',
    ])
  })

  it('the input engine defaults to builtin and needs a command only for the sidecar', () => {
    const builtin = resolveConfig({ preset: 'balanced' })
    expect(builtin.engine).toEqual({
      kind: 'builtin',
      command: '',
      args: [],
      cwd: '',
      timeoutMs: 1500,
      startTimeoutMs: 10000,
    })
    const sidecar = resolveConfig({
      engine: { kind: 'sidecar', command: 'C:/Python314/python.exe', args: ['-u', 'sidecar.py'] },
    })
    expect(sidecar.engine.kind).toBe('sidecar')
    expect(sidecar.engine.args).toEqual(['-u', 'sidecar.py'])

    // Half-configured engines are a load-time error, not a dead engine on turn 1.
    expect(() => resolveConfig({ engine: { kind: 'sidecar' } })).toThrow(/engine\.command/u)
    expect(() => resolveConfig({ engine: { kind: 'sidecar', command: '   ' } })).toThrow(/engine\.command/u)
    expect(() => resolveConfig({ engine: { kind: 'nope' as never } })).toThrow(/engine\.kind/u)
    expect(() => resolveConfig({ engine: { timeoutMs: 0 } })).toThrow(/engine\.timeoutMs/u)
  })

  it('an explicit field beats the preset', () => {
    const config = resolveConfig({ preset: 'balanced', input: { mode: 'warn' } })
    expect(config.input.mode).toBe('warn')
    // untouched siblings still come from the preset
    expect(config.tools.mode).toBe('enforce')
  })

  it('a preset field beats the base default (observe must not inherit enforce)', () => {
    const config = resolveConfig({ preset: 'observe', tools: {} })
    expect(config.tools.mode).toBe('warn')
  })

  it('keeps unrelated base defaults stable across presets', () => {
    for (const preset of ['observe', 'balanced', 'hardened'] as const) {
      const config = resolveConfig({ preset })
      expect(config.input.maxChars).toBe(60000)
      expect(config.tools.maxArgsBytes).toBe(65536)
      expect(config.audit.rotateMb).toBe(64)
      expect(config.output.judge.timeoutMs).toBe(4000)
      expect(config.patrol.windowMinutes).toBe(10)
    }
  })

  it('resolves the documented balanced defaults for every documented field', () => {
    const config = resolveConfig({ preset: 'balanced' })
    expect(config.rules).toEqual({ dir: '', watch: true, inline: [] })
    expect(config.results.blockOn).toEqual(['credential_leak'])
    // 1.21.0 added `maxTokens` (0 = the client's built-in 4096) and `reasoningEffort`
    // (empty = the provider's own default), so an existing profile resolves as before.
    expect(config.output.judge).toEqual({
      enabled: false,
      scope: 'flagged',
      provider: '',
      model: '',
      maxChars: 12000,
      timeoutMs: 4000,
      maxTokens: 0,
      reasoningEffort: '',
    })
    // M3 buffers (T3.2): both caps are present so a deployment can tune them.
    expect(config.output.bufferTimeoutMs).toBe(15000)
    expect(config.output.bufferMaxChars).toBe(512000)
    expect(config.audit).toEqual({
      format: 'ndjson',
      dir: '',
      redact: true,
      hashChain: true,
      required: true,
      rotateMb: 64,
    })
    expect(config.posture.onLoad).toBe(true)
    expect(config.patrol.feishuWebhook).toBe('')
    expect(config.budget.maxTokensPerTurn).toBe(0)
  })

  it('freezes the resolved config', () => {
    const config = resolveConfig({})
    expect(Object.isFrozen(config)).toBe(true)
    expect(Object.isFrozen(config.tools)).toBe(true)
    expect(Object.isFrozen(config.tools.denyTools)).toBe(true)
  })
})

describe('resolveConfig — validation', () => {
  it('rejects an unknown preset', () => {
    expect(() => resolveConfig({ preset: 'paranoid' as never })).toThrow(ConfigError)
  })

  it('rejects an unknown mode', () => {
    expect(() => resolveConfig({ input: { mode: 'block' as never } })).toThrow(/input\.mode/u)
  })

  it('rejects a non-positive bound', () => {
    expect(() => resolveConfig({ input: { maxChars: 0 } })).toThrow(/input\.maxChars/u)
    expect(() => resolveConfig({ tools: { maxArgsBytes: -1 } })).toThrow(/tools\.maxArgsBytes/u)
  })

  it('rejects unknown posture.failOn / results.blockOn codes', () => {
    expect(() => resolveConfig({ posture: { failOn: ['sandbox_danger_full_acces'] } })).toThrow(/posture\.failOn/u)
    expect(() => resolveConfig({ results: { blockOn: ['credential_leaks'] } })).toThrow(/results\.blockOn/u)
  })

  it('refuses a bufferMaxChars above the scan ceiling', () => {
    expect(() => resolveConfig({ output: { bufferMaxChars: MAX_BUFFERED_OUTPUT_CHARS + 1 } })).toThrow(
      /output\.bufferMaxChars/u,
    )
  })

  it('resolves and validates the buffered output limit action separately from the streaming default', () => {
    expect(resolveConfig({ preset: 'balanced' }).output.bufferOverflow).toBe('warn')
    expect(resolveConfig({ preset: 'hardened' }).output).toMatchObject({ mode: 'warn', bufferOverflow: 'deny' })
    expect(resolveConfig({ preset: 'hardened', output: { bufferOverflow: 'warn' } }).output.bufferOverflow).toBe('warn')
    expect(() => resolveConfig({ output: { bufferOverflow: 'skip' as never } })).toThrow(/output\.bufferOverflow/u)
  })

  it('reports every problem at once', () => {
    try {
      resolveConfig({ preset: 'nope' as never, input: { mode: 'nope' as never }, audit: { rotateMb: 0 } })
      throw new Error('expected a ConfigError')
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError)
      const problems = (error as ConfigError).problems
      expect(problems.length).toBeGreaterThanOrEqual(3)
    }
  })

  it('rejects a malformed tag override', () => {
    expect(() => resolveConfig({ tools: { tagOverrides: [{ pattern: 'x' } as never] } })).toThrow(/tagOverrides/u)
  })

  it('requires a judge provider and model under hardened', () => {
    expect(() => resolveConfig({ preset: 'hardened', output: { judge: { enabled: true } } })).toThrow(/judge/u)
    // …but not under balanced, where the judge degrades instead.
    expect(() => resolveConfig({ preset: 'balanced', output: { judge: { enabled: true } } })).not.toThrow()
  })
})

describe('resolveConfig — input judge deadline (1.20.0)', () => {
  it('falls back to the output judge deadline when input.judgeTimeoutMs is 0', () => {
    // The compatibility promise: an unset field changes nothing. `0` is the default,
    // and it must resolve to exactly the number the output surface uses.
    const cfg = resolveConfig({ output: { judge: { timeoutMs: 4321 } } })
    expect(cfg.input.judgeTimeoutMs).toBe(4321)
    expect(cfg.input.judgeTimeoutMs).toBe(cfg.output.judge.timeoutMs)
    // And with nothing configured at all, both sit on the documented 4000 ms default.
    const bare = resolveConfig({})
    expect(bare.output.judge.timeoutMs).toBe(4000)
    expect(bare.input.judgeTimeoutMs).toBe(4000)
  })

  it('keeps an explicit input deadline independent of the output one', () => {
    const cfg = resolveConfig({
      input: { judgeTimeoutMs: 9000 },
      output: { judge: { timeoutMs: 1500 } },
    })
    expect(cfg.input.judgeTimeoutMs).toBe(9000)
    expect(cfg.output.judge.timeoutMs).toBe(1500)
  })

  it('rejects a negative or fractional deadline', () => {
    expect(() => resolveConfig({ input: { judgeTimeoutMs: -1 } })).toThrow(/input\.judgeTimeoutMs/u)
    expect(() => resolveConfig({ input: { judgeTimeoutMs: 1.5 } })).toThrow(/input\.judgeTimeoutMs/u)
  })

  it('reports a malformed output deadline exactly once', () => {
    // One bad value must be reported once, not once per consumer.
    try {
      resolveConfig({ output: { judge: { timeoutMs: -5 } } })
      throw new Error('expected a ConfigError')
    } catch (error) {
      const problems = (error as ConfigError).problems.filter((line) => /output\.judge\.timeoutMs/u.test(line))
      expect(problems).toHaveLength(1)
    }
  })
})

describe('resolveConfig — judge budgets and effort (1.21.0)', () => {
  it('defaults to 0 on both surfaces, which the client reads as "built-in 4096"', () => {
    // The compatibility promise again: an unset budget changes nothing, and `0` is the
    // literal way to say "keep what 1.19.0/1.20.0 did".
    const cfg = resolveConfig({})
    expect(cfg.output.judge.maxTokens).toBe(0)
    expect(cfg.input.judgeMaxTokens).toBe(0)
    expect(cfg.output.judge.reasoningEffort).toBe('')
  })

  it('falls back to the output judge budget when input.judgeMaxTokens is 0', () => {
    const cfg = resolveConfig({ output: { judge: { maxTokens: 6000 } } })
    expect(cfg.output.judge.maxTokens).toBe(6000)
    expect(cfg.input.judgeMaxTokens).toBe(6000)
  })

  it('keeps an explicit input budget independent of the output one', () => {
    const cfg = resolveConfig({
      input: { judgeMaxTokens: 2048 },
      output: { judge: { maxTokens: 16000 } },
    })
    expect(cfg.input.judgeMaxTokens).toBe(2048)
    expect(cfg.output.judge.maxTokens).toBe(16000)
  })

  it('refuses a negative or fractional budget', () => {
    expect(() => resolveConfig({ output: { judge: { maxTokens: -1 } } })).toThrow(/output\.judge\.maxTokens/u)
    expect(() => resolveConfig({ output: { judge: { maxTokens: 1.5 } } })).toThrow(/output\.judge\.maxTokens/u)
    expect(() => resolveConfig({ input: { judgeMaxTokens: -2 } })).toThrow(/input\.judgeMaxTokens/u)
  })

  it('clamps a typo-scale budget instead of accepting it', () => {
    // A million-token budget on a per-turn auxiliary call is a typo, not a policy.
    expect(() => resolveConfig({ output: { judge: { maxTokens: 1_000_000 } } })).toThrow(/output\.judge\.maxTokens/u)
  })

  it('trims the reasoning effort and keeps it empty when unset', () => {
    expect(resolveConfig({ output: { judge: { reasoningEffort: ' low ' } } }).output.judge.reasoningEffort).toBe('low')
    expect(resolveConfig({ output: { judge: { reasoningEffort: '   ' } } }).output.judge.reasoningEffort).toBe('')
  })
})

describe('resolveConfig — notification channels', () => {
  it('turns the legacy feishuWebhook into one Feishu channel', () => {
    const config = resolveConfig({ patrol: { feishuWebhook: 'https://open.feishu.cn/open-apis/bot/v2/hook/X' } })
    expect(config.patrol.notify).toEqual([{ type: 'feishu', webhook: 'https://open.feishu.cn/open-apis/bot/v2/hook/X' }])
  })

  it('normalises multiple typed channels and lets notify override the legacy field', () => {
    const config = resolveConfig({
      patrol: {
        feishuWebhook: 'https://legacy.example/x',
        notify: [
          { type: 'dingtalk', webhook: 'https://oapi.dingtalk.com/robot/send?access_token=T', secret: 'S' },
          { type: 'wecom', webhook: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=K' },
          { type: 'onebot', webhook: 'http://127.0.0.1:5700/', groupId: '42', accessToken: 'TOK' },
          { type: 'generic', webhook: 'https://bot.example/x', body: '{"t":"{{text}}"}', headers: { 'X-Key': 'V' } },
        ],
      },
    })
    expect(config.patrol.notify.map((item) => item.type)).toEqual(['dingtalk', 'wecom', 'onebot', 'generic'])
    expect(config.patrol.notify[0]).toMatchObject({ secret: 'S' })
    expect(config.patrol.notify[2]).toMatchObject({ groupId: '42', accessToken: 'TOK' })
    expect(config.patrol.notify[3]).toMatchObject({ body: '{"t":"{{text}}"}', headers: { 'X-Key': 'V' } })
    expect(Object.isFrozen(config.patrol.notify)).toBe(true)
  })

  it('rejects unknown channel types without quoting the webhook', () => {
    try {
      resolveConfig({ patrol: { notify: [{ type: 'slack' as never, webhook: 'https://x.example/SEKRET-TOKEN' }] } })
      throw new Error('expected a ConfigError')
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError)
      expect((error as ConfigError).message).toContain('notify[0].type')
      expect((error as ConfigError).message).not.toContain('SEKRET-TOKEN')
    }
  })

  it('requires a webhook and, for onebot, a group id', () => {
    expect(() => resolveConfig({ patrol: { notify: [{ type: 'feishu', webhook: '' }] } })).toThrow(/notify\[0\]\.webhook/u)
    expect(() => resolveConfig({ patrol: { notify: [{ type: 'onebot', webhook: 'http://127.0.0.1:5700/' }] } })).toThrow(/groupId/u)
  })

  it('rejects a non-string header value', () => {
    expect(() => resolveConfig({
      patrol: { notify: [{ type: 'generic', webhook: 'https://x.example/y', headers: { A: 1 as never } }] },
    })).toThrow(/headers\.A/u)
  })
})

describe('volatile split — the panel write seam (1.17.2)', () => {
  it('matches the .volatile() flags the host reads from this same schema', () => {
    // The host's settings service accepts volatile paths only; the panel sends the
    // rest to the config editor. Both sides read this schema, so a field gaining or
    // losing .volatile() cannot desynchronise them.
    expect(isVolatileConfigPath(['output', 'judge', 'maxChars'])).toBe(true)
    expect(isVolatileConfigPath(['tools', 'descriptorScan'])).toBe(true)
    expect(isVolatileConfigPath(['results', 'piiClasses'])).toBe(true)
    expect(isVolatileConfigPath(['tools', 'argSchemas'])).toBe(false)
    expect(isVolatileConfigPath(['tools', 'denyTools'])).toBe(false)
    expect(isVolatileConfigPath(['results', 'blockOn'])).toBe(false)
    expect(isVolatileConfigPath(['rules', 'dir'])).toBe(false)
    expect(isVolatileConfigPath(['patrol', 'minCount'])).toBe(false)
  })

  it('treats an unknown path as non-volatile, never as live-writable', () => {
    // Fail closed: an unknown field must not be assumed to hot-reload, and must not
    // take the live seam where the host would refuse it outright.
    expect(isVolatileConfigPath(['nope'])).toBe(false)
    expect(isVolatileConfigPath(['tools', 'nope'])).toBe(false)
    expect(isVolatileConfigPath([])).toBe(false)
  })

  it('merges config layers without mutating either input', () => {
    const base = { tools: { denyTools: ['a'], sql: { allowedTables: ['t'] } }, preset: 'balanced' }
    const patch = { tools: { denyTools: ['b'] } }
    const merged = mergeConfigLayers(base, patch)
    expect(merged).toEqual({ tools: { denyTools: ['b'], sql: { allowedTables: ['t'] } }, preset: 'balanced' })
    // The entry's raw config belongs to the loader, not to this write.
    expect(base.tools.denyTools).toEqual(['a'])
    expect(patch.tools.denyTools).toEqual(['b'])
  })

  it('replaces arrays wholesale, the way the loader does', () => {
    expect(mergeConfigLayers({ tools: { denyTools: ['a', 'b'] } }, { tools: { denyTools: ['c'] } }).tools.denyTools)
      .toEqual(['c'])
  })
})
