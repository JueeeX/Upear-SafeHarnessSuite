/**
 * Offline settings round trip for Desktop 0.4. Run with ELECTRON_RUN_AS_NODE=1.
 * Boot an empty temporary profile using Desktop's own loader, settings and
 * config editor. There are no credentials, provider adapters or real tools.
 */
const assert = require('node:assert/strict')
const { cpSync, mkdirSync, mkdtempDisposableSync, writeFileSync } = require('node:fs')
const { createRequire, registerHooks } = require('node:module')
const { tmpdir } = require('node:os')
const { dirname, join, resolve } = require('node:path')
const { pathToFileURL } = require('node:url')

async function verify(source, home) {
  process.env.DSH_HOME = home
  const anchor = join(dirname(process.execPath), 'resources', 'app.asar', 'dsh', 'package.json')
  const host = createRequire(anchor)
  const mod = name => host('@deepseek-ai/dsh-' + name)
  const boot = mod('app-boot')
  const profileDir = join(home, 'profiles', 'test')
  const id = '@upear/dsh-safeharness'
  const bundle = join(profileDir, 'node_modules', id)
  mkdirSync(bundle, { recursive: true })
  for (const entry of ['package.json', 'cordis.patch.yml', 'lib', 'rules']) {
    cpSync(join(source, entry), join(bundle, entry), { recursive: true })
  }
  const prefix = pathToFileURL(join(bundle, 'lib')).href + '/'
  const hooks = registerHooks({
    resolve(name, context, next) {
      if (name === id) return next(prefix + 'index.js', context)
      if (name.startsWith('@deepseek-ai/') && context.parentURL?.startsWith(prefix)) {
        return next(name, { ...context, parentURL: pathToFileURL(anchor).href })
      }
      return next(name, context)
    },
  })
  let app
  try {
    boot.initProfile(profileDir, [id])
    const file = join(profileDir, 'cordis.yml')
    const profile = {
      home, dir: profileDir, patchPath: join(profileDir, 'cordis.patch.yml'),
      installAnchor: anchor, overlayPaths: [], telemetryDisabledEnv: true,
    }
    const baseline = {
      preset: 'balanced', rules: { watch: false }, audit: { dir: join(home, 'audit') },
      input: { mode: 'enforce', judge: 'flagged' },
      results: { mode: 'enforce', judge: 'off', blockOn: ['credential_leak'] },
      tools: { descriptorScan: 'warn', sensitivePathScan: 'warn', askTools: ['demo_safe_read'] },
      output: { mode: 'warn', judge: { enabled: true, provider: 'local-test', model: 'offline', scope: 'flagged' } },
    }
    writeFileSync(file, '[]\n')
    writeFileSync(profile.patchPath, JSON.stringify([{ id: 'safeharness', config: baseline }], null, 2) + '\n')
    app = await boot.boot('dsh', file, boot.readProfilePatches('dsh', profile), async ctx => {
      ctx.provide('profileContext', profile)
      await ctx.plugin(mod('llm').LlmRuntime)
      const { ArraySessionData, SessionDataService } = mod('session-data')
      class Local extends SessionDataService {
        async createData(header) {
          return new ArraySessionData({ header, events: [], inheritedEventCount: 0 }, this)
        }
      }
      await ctx.plugin(Local)
      for (const name of ['session-store', 'session-projection', 'system-prompt', 'agent', 'tools',
        'tool-registry-native', 'agent-loop', 'config-editor', 'settings']) {
        const service = mod(name)
        await ctx.plugin(service.default ?? service, {})
      }
    }, pathToFileURL(anchor).href)

    const { createPanelSettingsHost } = await import(prefix + 'panel/settings.js')
    const current = () => createPanelSettingsHost(app, app.safeharness.handle.runtime, app.logger)
    const panel = current()
    const before = await panel.read()
    assert.equal(before.judge.configurable, true)
    const change = {
      expectedRevision: before.revision,
      inputJudge: { mode: 'always' }, resultJudge: { mode: 'always' }, judge: { scope: 'always' },
      toolDetection: { descriptorScan: 'enforce', sensitivePathScan: 'enforce' },
      lists: { blockOn: ['credential_leak', 'injection_marker', 'pii'] },
    }
    // blockOn requires a full reload. Its first response may belong to the previous fiber.
    const response = await panel.save(change)
    await app.loader.await()
    const effective = await current().read()
    const disk = boot.composeEntries([boot.readProfilePatches('dsh', profile)]).find(row => row.id === 'safeharness').config
    const modes = value => [value.inputJudge.mode, value.resultJudge.mode, value.judge.scope]
    assert.deepEqual(modes(effective), ['always', 'always', 'always'])
    assert.equal(effective.toolDetection.sensitivePathScan, 'enforce')
    assert.equal(effective.toolDetection.descriptorScan, 'enforce')
    assert.deepEqual(disk.results.blockOn, change.lists.blockOn)
    assert.deepEqual(disk.tools.askTools, baseline.tools.askTools)
    assert.equal(disk.preset, baseline.preset)

    // An input-only edit uses the host's volatile update path instead.
    await current().save({ expectedRevision: effective.revision, inputJudge: { mode: 'flagged' } })
    await app.loader.await()
    const final = await current().read()
    assert.deepEqual(modes(final), ['flagged', 'always', 'always'])
    console.log(JSON.stringify({
      host: mod('settings/package.json').version, before: modes(before), response: modes(response),
      reloaded: modes(effective), volatile: modes(final), preserved: true,
    }))
  } finally {
    try { await app?.fiber.dispose() } finally { hooks.deregister() }
  }
}

async function main() {
  if (!process.versions.electron || process.env.ELECTRON_RUN_AS_NODE !== '1') throw new Error('Run with Desktop in Node mode.')
  const home = mkdtempDisposableSync(join(tmpdir(), 'safeharness-settings-'))
  try {
    await verify(resolve(process.argv[2] ?? join(__dirname, '..')), home.path)
  } finally {
    home.remove()
  }
}

main().catch(error => { console.error(error); process.exitCode = 1 })
