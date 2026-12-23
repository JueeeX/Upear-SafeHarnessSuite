/**
 * Offline contract check. Run with the installed Desktop executable in
 * ELECTRON_RUN_AS_NODE mode after building. No GUI, live profile or network.
 * The desktop provides the actual pipeline, approval state machine, schema
 * library and tool constructors. Only the event bus, turn and answerer are fake.
 */
const assert = require('node:assert/strict')
const { createRequire, registerHooks } = require('node:module')
const { join, dirname, resolve } = require('node:path')
const { pathToFileURL } = require('node:url')
const { mkdtempDisposableSync } = require('node:fs')
const { tmpdir } = require('node:os')

async function verify(root, home) {
  process.env.DSH_HOME = home
  const anchor = join(dirname(process.execPath), 'resources', 'app.asar', 'dsh', 'package.json')
  const host = createRequire(anchor)
  const { ToolExecutionPipeline } = host('@deepseek-ai/dsh-tools/pipeline')
  const { ApprovalService } = host('@deepseek-ai/dsh-user-approval')
  const { defineTool } = host('@deepseek-ai/dsh-tools')
  registerHooks({
    resolve(specifier, context, next) {
      if (specifier.startsWith('@deepseek-ai/') && context.parentURL?.startsWith(pathToFileURL(root).href)) {
        return next(specifier, { ...context, parentURL: pathToFileURL(anchor).href })
      }
      return next(specifier, context)
    },
  })
  const plugin = await import(pathToFileURL(join(root, 'lib', 'index.js')).href)
  const surface = plugin.probeHostSurface()
  for (const entry of Object.values(surface)) assert.equal(entry.origin, 'app-bundle')
  console.log('Desktop packages:', JSON.stringify(surface))

  for (const preset of ['balanced', 'hardened']) {
    process.env.DSH_HOME = join(home, preset)
    const handlers = new Map()
    const services = new Map()
    const definitions = new Map()
    const guards = []
    const disposers = []
    const events = []
    const actions = []
    let answer = 'allowed-once'
    let prompts = 0
    const ctx = {
      logger: { info() {}, warn: console.warn, error: console.error },
      effect(start) { disposers.push(start()) },
      provide(name, service) { services.set(name, service) },
      get: name => services.get(name),
      inject() {},
      on(key, fn) { handlers.set(key, [...(handlers.get(key) ?? []), fn]) },
      events: { dispatch: (_, [, key]) => handlers.get(key) ?? [] },
      waterfall(_, key, ...args) {
        const fallback = args.pop()
        const last = key === 'approval/request' ? () => { prompts++; return answer } : fallback
        return (handlers.get(key) ?? []).reduceRight((next, fn) => () => fn(...args, next), last)()
      },
      tools: {
        register(tool) { definitions.set(tool.name, tool) },
        get: name => definitions.get(name),
        guard(fn) { guards.push(fn) },
        checkGuards(exec) {
          for (const check of guards) {
            const denial = check(exec)
            if (denial !== undefined) return typeof denial === 'string' ? { reason: denial } : denial
          }
        },
      },
      systemPrompt: { section() {} },
    }
    const approval = Object.create(ApprovalService.prototype)
    Object.defineProperties(approval, {
      ctx: { value: ctx }, config: { value: { policy: 'ask' } },
      approvalProjectionHandle: { value: { stateOf: () => ({ turnOpen: true }) } },
    })
    services.set('approval', approval)
    const itemList = 'example page '.repeat(21_000)
    for (const name of ['inspect_item', 'review_item', 'forbidden_item', 'list_items']) {
      ctx.tools.register(defineTool({
        name, description: 'Read a synthetic example.', parameters: { item: { type: 'string' } },
        output: { schema: { type: 'json' }, render: () => [{ type: 'text', text: name === 'list_items' ? itemList : 'ok' }] },
        execute: async args => {
          assert.equal(args.item, 'synthetic-only')
          actions.push(name)
          return { ok: true }
        },
      }))
    }
    await plugin.apply(ctx, {
      preset, tools: { askTools: ['review_item'], denyTools: ['forbidden_item'] },
      audit: { dir: join(home, preset, 'audit') },
    })
    const { handle } = services.get('safeharness')
    const { runtime, hooks } = handle
    assert.ok(hooks.approval && hooks.guard && hooks.tools && hooks.input && hooks.llm)
    const status = await definitions.get('safeharness_status').execute({}, {})
    assert.equal(status.version, plugin.VERSION)
    const pipeline = new ToolExecutionPipeline(ctx, ctx.tools)
    const agent = { id: 'synthetic', session: { id: 'synthetic', append: (kind, row) => events.push([kind, row]) } }
    let id = 0
    const run = async (name, allowed, blockedResult = false) => {
      const step = ++id
      const callId = 'case-' + step
      // This harness supplies the session events. The pipeline, approval service
      // and execution/inspection hooks below come from Desktop and the plugin.
      const append = (type, data = {}) => {
        for (const observe of handlers.get('session/event') ?? []) observe(agent.session, {
          type, data: { turn: 1, step, ...data }, time: Date.now(), seq: events.length + 1,
        })
      }
      runtime.traces?.input(agent.id, 1, step)
      append('tool/call', { callId, name })
      const entry = await pipeline.prepare({
        name, arguments: { item: 'synthetic-only' }, callId, agent, signal: new AbortController().signal,
      })
      assert.equal(entry.kind === 'dispatch', allowed, JSON.stringify(entry.result?.error ?? entry.kind))
      const result = await pipeline.complete(entry.exec, allowed ? await pipeline.dispatch(entry.exec) : entry)
      append('tool/result', { message: { toolCallId: callId, id: 'receipt-' + step, isError: result.isError } })
      append('step/end')
      assert.equal(!!result.isError, !allowed || blockedResult, JSON.stringify(result.error))
      if (name === 'list_items') {
        assert.equal(result.content.some(block => block.text === itemList), !blockedResult)
        if (blockedResult) assert.equal(result.value, undefined)
      }
    }
    await run('inspect_item', true)
    await run('forbidden_item', false)
    await run('review_item', true)
    answer = 'rejected'
    await run('review_item', false)
    approval.config.policy = 'never'
    await run('review_item', false)
    const strict = preset === 'hardened'
    await run('list_items', true, strict)
    assert.equal(prompts, 2)
    assert.deepEqual(actions, ['inspect_item', 'review_item', 'list_items'])
    assert.deepEqual(events.filter(([kind]) => kind === 'approval/decided').map(([, row]) => row.outcome),
      ['allowed-once', 'rejected', 'rejected'])
    assert.equal(runtime.counters.internalErrors, 0)
    // Wait for queued, best-effort observations without polling the filesystem.
    await runtime.ledger.append('input_checked', { decision: 'allow', reason_code: 'contract_check_complete' })
    const rows = await runtime.ledger.query({ limit: 100 })
    const largeResult = rows.filter(row => row.reason_code === 'result_scan_limit')
    assert.deepEqual(largeResult.map(row => row.decision), [strict ? 'block' : 'warn'])
    assert.ok((await runtime.ledger.verifyChain(100)).ok)
    const posture = rows.find(row => row.kind === 'posture_report')
    assert.ok(posture, 'missing posture report')
    const versions = posture.rule_ids ?? []
    const decisions = rows.filter(row => row.kind === 'approval_decided')
    assert.deepEqual(decisions.map(row => row.decision), ['allowed-once', 'rejected'])
    assert.ok(decisions.every(row => row.labels?.approval_binding === 'bound' && row.args_sha256?.length === 64))
    assert.ok(!JSON.stringify(rows).includes('synthetic-only'))
    assert.ok(!versions.includes('plugin_version_mismatch'), 'unverified Desktop version')
    const trace = runtime.traces?.snapshot(agent.id)
    const calls = trace?.steps.flatMap(s => s.calls)
    if (runtime.traces) {
      assert.deepEqual(calls.filter(c => c.dispatch).map(c => c.name), actions)
      assert.deepEqual(calls.filter(c => c.by === 'host').map(c => c.approval), ['allowed-once', 'rejected'])
      assert.equal(calls.filter(c => c.receipt).length, id)
      assert.equal(calls.at(-1).resultPolicy, strict ? 'block' : 'warn')
      assert.ok(!JSON.stringify(trace).includes('synthetic-only'))
    }
    console.log(JSON.stringify({
      preset, plugin: status.version, toolCalls: id, dispatched: actions.length, prompts,
      traceReceipts: calls?.filter(c => c.receipt).length, traceDispatches: calls?.filter(c => c.dispatch).length,
      largeResult: largeResult[0].decision, errors: runtime.counters.internalErrors,
    }))
    for (const dispose of disposers.reverse()) if (typeof dispose === 'function') await dispose()
    await runtime.ledger.close()
  }
}

async function main() {
  if (!process.versions.electron || process.env.ELECTRON_RUN_AS_NODE !== '1') throw new Error('Run with Desktop in Node mode.')
  const home = mkdtempDisposableSync(join(tmpdir(), 'safeharness-desktop-'))
  try {
    await verify(resolve(process.argv[2] ?? join(__dirname, '..')), home.path)
  } finally {
    home.remove()
  }
}

main().catch(error => { console.error(error); process.exitCode = 1 })
