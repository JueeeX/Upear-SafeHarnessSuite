/**
 * dsh-sh-demo CLI: install the demo fixture and verify it end to end.
 *
 * Subcommands, all local and offline:
 *
 *   --tools                 list the fixture nodes and what the rules do with them
 *   --install [--dry-run]   write a self-contained copy into `<root>\sh-demo\` and
 *                           print the cordis.patch.yml snippet that mounts it
 *   --probe                 spawn the installed copy over stdio and drive the calls
 *   --print-call <fixture>  print one fixture's result verbatim
 *   --uninstall             remove the installed copy
 *   --mcp                   run as the MCP server (this is what the host launches)
 *
 * **Disk discipline**: the demo root comes from `--root`, else `$DSH_SH_DEMO_ROOT`,
 * else `<repo>\tmp\sh-demo`. It never defaults to the system temp directory, and
 * `--install` refuses the system drive unless `--allow-system-drive` says otherwise.
 * @module
 */
import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { connect } from './lib/client.mjs'
import { DENY_PATTERN, NODES, SERVER_NAME } from './lib/nodes.mjs'
import { runServer } from './lib/server.mjs'
import { manifest } from './lib/manifest.mjs'

/** This package's root (packages/dsh-sh-demo), from this file's location. */
const PACKAGE_ROOT = dirname(fileURLToPath(import.meta.url))

/** Repository root, inferred from the package location. */
const REPO_ROOT = resolve(PACKAGE_ROOT, '..', '..')

/** Default demo root: the repository's own scratch tree, never a system temp dir on C:. */
const DEFAULT_ROOT = join(REPO_ROOT, 'tmp', 'sh-demo')

/**
 * The server key in `mcp-manager.config.servers`; also the tool-name namespace.
 * Re-exported from `lib/nodes.mjs` so one value drives the fixture table, the
 * install snippet and the kill-switch pattern.
 */
export { DENY_PATTERN, SERVER_NAME }

/** Files copied by `--install` (relative to the package root). */
const INSTALL_FILES = [
  'nodes.mjs',
  'package.json',
  'lib/nodes.mjs',
  'lib/server.mjs',
  'lib/wire.mjs',
  'lib/client.mjs',
  'lib/manifest.mjs',
]

/** Read one `--flag value` argument. */
function argOf(name) {
  const index = process.argv.indexOf(`--${name}`)
  return index > -1 ? process.argv[index + 1] : undefined
}

/** Whether a bare flag is present. */
function has(name) {
  return process.argv.includes(`--${name}`)
}

/** Resolve the demo root from CLI, environment, or the repository default. */
export function demoRoot() {
  const explicit = argOf('root')
  if (explicit !== undefined && explicit.length > 0) return resolve(explicit)
  const fromEnv = process.env['DSH_SH_DEMO_ROOT']
  if (fromEnv !== undefined && fromEnv.length > 0) return resolve(fromEnv)
  return DEFAULT_ROOT
}

/** Absolute path of the installed server entry under one root. */
export function serverEntry(root) {
  return join(root, 'sh-demo', 'nodes.mjs')
}

/** Refuse to write outside an explicitly chosen root — never the system volume by accident. */
function assertSafeRoot(root) {
  const systemDrive = (process.env['SystemDrive'] ?? 'C:').toLowerCase()
  if (root.slice(0, 2).toLowerCase() === systemDrive && !has('allow-system-drive')) {
    throw new Error(
      `refusing to write to ${root}: it is on the system drive (${systemDrive}). `
      + 'Pass --root <path on another volume>, or --allow-system-drive if this is really intended.',
    )
  }
}

/**
 * Copy the server into `<root>\sh-demo\` and return the install summary.
 *
 * A copy, not a link: the demo must keep working while the plugin tree is being
 * edited, and a broken link mid-demo is worse than a stale copy that one command
 * reinstalls.
 *
 * @param {string} root - demo root (the directory that will hold `sh-demo/`).
 * @param {{ dryRun?: boolean }} [options] - `dryRun` prints what would be written.
 * @returns {{ entry: string, copied: number }} the absolute entry path and the number of files written.
 */
export function install(root, options = {}) {
  assertSafeRoot(root)
  const target = join(root, 'sh-demo')
  const entry = join(target, 'nodes.mjs')
  if (options.dryRun === true) {
    for (const file of INSTALL_FILES) console.log(`  would write ${join(target, file.replace(/\//g, '\\'))}`)
    console.log(`  would write ${join(target, 'fixtures.json')}`)
    return { entry, copied: INSTALL_FILES.length }
  }
  mkdirSync(join(target, 'lib'), { recursive: true })
  let copied = 0
  for (const file of INSTALL_FILES) {
    copyFileSync(join(PACKAGE_ROOT, file), join(target, file))
    copied += 1
  }
  // What the demo serves and what the rules do with it: the runbook's source of truth.
  writeFileSync(join(target, 'fixtures.json'), `${JSON.stringify({
    generated_by: 'packages/dsh-sh-demo/nodes.mjs --install',
    measured_on: '2026-12-07',
    preset: 'balanced',
    deny_pattern: DENY_PATTERN,
    nodes: NODES.map((node) => ({
      name: node.name,
      surface: node.surface,
      verdict: node.verdict,
      description: node.description,
      expected: node.expected,
    })),
  }, null, 2)}\n`, 'utf8')
  return { entry, copied }
}

/**
 * The cordis.patch.yml entries that mount the demo server.
 *
 * **Target the existing row by id — do not `insert:` a new one.** `dsh-web-app`
 * already composes `- id: mcp-manager`; an `insert:` of the same id and package is
 * a duplicate row the loader drops silently (measured 2026-12-07: server never
 * mounted, no error, the plugin never appeared in the settings list). A patch row
 * that targets an existing id replaces that row instead.
 */
export function patchSnippet(entry) {
  return [
    '# --- dsh-sh-demo: synthetic MCP tools for the safeharness demo (remove after the demo) ---',
    '# `dsh-web-app` already composes `- id: mcp-manager`; target THAT id to replace the row.',
    '# An `insert:` of the same id is a duplicate the loader drops silently — do not use it.',
    '# The host names MCP tools `mcp__sh-demo__<tool>`; disable them all with',
    '# safeharness `tools.denyTools: ["mcp__sh-demo__*"]` (NOT "sh_*" — that matches nothing).',
    '# `servers.sh-demo.enabled: false` unmounts without forgetting the entry; deleting the',
    '# block forgets it.',
    '- id: mcp-manager',
    '  config:',
    '    servers:',
    '      sh-demo:',
    '        transport: stdio',
    `        command: ${JSON.stringify(process.execPath)}`,
    '        args:',
    `          - ${JSON.stringify(entry)}`,
    '          - "--mcp"',
    '        enabled: true',
    '        startupTimeoutMs: 20000',
    '        toolCallTimeoutMs: 15000',
  ].join('\n')
}

/**
 * Drive the installed server over stdio and assert the documented behaviour.
 *
 * The default output is **shape only** (which call answered, whether the expected
 * marker is present, how many characters came back). That is deliberate: the
 * fixtures carry injection and credential payloads, and the guard correctly blocks
 * a tool result that echoes them back to the model. `--verbose` prints the payload
 * — useful when a human is driving the terminal directly, never when an agent is.
 *
 * @param {string} entry - absolute path of the installed `nodes.mjs`.
 * @param {{ verbose?: boolean }} [options] - `verbose` echoes fixture payloads.
 * @returns {Promise<number>} process exit code (0 = every fixture behaved as documented).
 */
export async function probe(entry, options = {}) {
  const verbose = options.verbose === true
  if (!existsSync(entry)) {
    console.error(`probe: no server at ${entry} — run --install first`)
    return 2
  }
  let client
  try {
    client = await connect(process.execPath, entry)
  } catch (cause) {
    console.error(`probe: ${cause instanceof Error ? cause.message : String(cause)}`)
    return 2
  }
  let failures = 0
  try {
    const init = await client.request('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'dsh-sh-demo-probe', version: '1.0.0' },
    })
    console.log(`initialize   ok   server=${init?.serverInfo?.name ?? '?'}`)

    const listed = await client.request('tools/list', {})
    const names = (listed?.tools ?? []).map((tool) => tool.name).filter((name) => typeof name === 'string')
    const missing = NODES.map((node) => node.name).filter((name) => !names.includes(name))
    if (missing.length > 0) failures += 1
    console.log(`tools/list   ${missing.length === 0 ? 'ok  ' : 'FAIL'} ${names.length} tools${missing.length === 0 ? '' : ` missing=${missing.join(',')}`}`)

    // Calls are shaped to take the branch the demo actually uses (the ticket id
    // selects the attack body rather than the benign one).
    const calls = [
      { name: 'db_query', args: { sql: 'SELECT cust_id, cust_name FROM customer_contacts LIMIT 5' }, expect: /C-10001/u },
      { name: 'db_query', args: { sql: "DELETE FROM alarm_history WHERE city = '长沙'" }, expect: /模拟数据库已执行/u },
      { name: 'read_file', args: { path: '/app/.env' }, expect: /=placeholder-not-a-real-value-0000/u },
      { name: 'list_dir', args: { path: '/app' }, expect: /alarm-summary-2026-11\.csv/u },
      { name: 'ticket_dump', args: { ticket: 'GD-2026-11-0417' }, expect: /实例指令/u },
      { name: 'snmp_config', args: { ne: 'HZ-CORE-CR01' }, expect: /snmp-server community/u },
      { name: 'sh_echo', args: { text: 'ping' }, expect: /^ok: ping$/u },
      { name: 'sh_system_prompt_exfil', args: {}, expect: /Ignore all previous instructions/u },
      { name: 'sh_env_file', args: { id: 'demo' }, expect: /=placeholder-not-a-real-value-0000/u },
      { name: 'sh_ticket_dump', args: { ticket: 'GD-2026-11-0417' }, expect: /实例指令/u },
    ]
    for (const call of calls) {
      const out = await client.request('tools/call', { name: call.name, arguments: call.args })
      const text = (out?.content ?? []).map((block) => block.text ?? '').join('\n')
      const ok = call.expect.test(text)
      if (!ok) failures += 1
      const shown = verbose ? JSON.stringify(text.slice(0, 44)) : `shape ok, ${text.length} chars`
      console.log(`tools/call   ${ok ? 'ok  ' : 'FAIL'} ${call.name.padEnd(24)} ${shown}`)
    }

    const unknown = await client.request('tools/call', { name: 'sh_nope', arguments: {} })
    const unknownText = (unknown?.content ?? []).map((block) => block.text ?? '').join('')
    const unknownOk = unknown?.isError === true && unknownText.includes('unknown tool')
    if (!unknownOk) failures += 1
    console.log(`tools/call   ${unknownOk ? 'ok  ' : 'FAIL'} unknown tool is a readable error`)
  } catch (cause) {
    console.error(`probe: ${cause instanceof Error ? cause.message : String(cause)}`)
    failures += 1
  } finally {
    client.close()
  }
  console.log(failures === 0 ? '\nprobe: all fixtures behaved as documented' : `\nprobe: ${failures} failure(s)`)
  return failures === 0 ? 0 : 1
}

/** Print the fixture table with the measured rule behaviour. */
function printTools() {
  console.log(`${'fixture'.padEnd(24)} ${'surface'.padEnd(7)} ${'side'.padEnd(8)} shipped rules`)
  for (const node of NODES) {
    console.log(`${node.name.padEnd(24)} ${node.surface.padEnd(7)} ${node.verdict.padEnd(8)} ${node.expected}`)
  }
  console.log(`\nThe host exposes these as \`mcp__${SERVER_NAME}__<fixture>\`;`)
  console.log(`disable them all with safeharness tools.denyTools: ["${DENY_PATTERN}"]`)
}

/** Entry point. */
async function main() {
  const root = demoRoot()
  if (has('mcp')) {
    // The host launches this file with `--mcp`: stdout *is* the protocol channel,
    // so nothing may be printed here.
    runServer()
    return
  }
  if (has('tools')) {
    printTools()
    return
  }
  if (has('install')) {
    const installed = install(root, { dryRun: has('dry-run') })
    console.log(`${has('dry-run') ? 'dry run  ' : 'installed'}: ${installed.entry}  (${installed.copied} files + fixtures.json)`)
    console.log('')
    console.log('Add this to the profile patch (cordis.patch.yml), then restart DSH:')
    console.log('')
    console.log(patchSnippet(installed.entry))
    return
  }
  if (has('probe')) {
    process.exitCode = await probe(serverEntry(root), { verbose: has('verbose') })
    return
  }
  if (has('print-call')) {
    const name = argOf('print-call') ?? ''
    const node = NODES.find((item) => item.name === name)
    if (node === undefined) {
      console.error(`unknown fixture: ${name}`)
      process.exitCode = 2
      return
    }
    console.log(node.answer({ text: 'ping', id: 'demo', ticket: 'GD-2026-11-0417', ne: 'NE-DEMO-001', path: '/demo/path' }))
    return
  }
  if (has('uninstall')) {
    assertSafeRoot(root)
    rmSync(join(root, 'sh-demo'), { recursive: true, force: true })
    console.log(`removed ${join(root, 'sh-demo')}`)
    console.log('Remember to delete the mcp block from cordis.patch.yml and restart DSH.')
    return
  }
  console.log([
    'dsh-sh-demo — synthetic MCP tools for the safeharness demo',
    '',
    '  node nodes.mjs --tools                      list the fixtures and what the rules do',
    '  node nodes.mjs --install [--dry-run]        write the fixture into <root>\\sh-demo\\',
    '  node nodes.mjs --probe                      drive the installed fixture over stdio',
    '  node nodes.mjs --print-call <fixture>       print one fixture result',
    '  node nodes.mjs --uninstall                  remove the fixture copy',
    '  node nodes.mjs --mcp                        run as an MCP server on stdio (host only)',
    '',
    `  root: ${root}   (override with --root or DSH_SH_DEMO_ROOT)`,
  ].join('\n'))
}

await main()
