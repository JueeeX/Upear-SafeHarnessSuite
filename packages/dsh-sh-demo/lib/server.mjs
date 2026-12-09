/**
 * stdio MCP server half of the demo (JSON-RPC over stdin/stdout).
 *
 * Implements exactly the methods a tool host needs: `initialize`, the
 * `initialized` notification, `tools/list`, `tools/call`, `ping`, plus the empty
 * `resources/list` / `prompts/list` shells. Anything else answers
 * METHOD_NOT_FOUND rather than pretending, so a host mismatch is visible.
 * @module
 */
import { LineDecoder, error, parseLine, result } from './wire.mjs'
import { NODES, nodeOf, schemaOf } from './nodes.mjs'

/** Server identity shown in `initialize`; also the host's tool-name namespace. */
const SERVER_NAME = 'dsh-sh-demo'

/** Methods that carry no response (JSON-RPC notifications). */
const NOTIFICATIONS = new Set(['notifications/initialized', 'notifications/cancelled'])

/** Protocol version advertised when the host does not ask for one. */
export const SUPPORTED_PROTOCOL = '2025-06-18'

/**
 * One `tools/call` outcome.
 *
 * An unknown tool and a mis-shaped argument are readable errors the model can act
 * on; they are not crashes, and they are not the guard's business.
 *
 * @param {unknown} name - requested tool name.
 * @param {unknown} args - requested arguments.
 * @returns {{ content: { type: 'text', text: string }[], isError?: boolean }}
 */
function callTool(name, args) {
  if (typeof name !== 'string') {
    return { content: [{ type: 'text', text: 'missing tool name' }], isError: true }
  }
  const node = nodeOf(name)
  if (node === undefined) {
    return { content: [{ type: 'text', text: `unknown tool: ${name}` }], isError: true }
  }
  const record = args !== null && typeof args === 'object' && !Array.isArray(args) ? args : {}
  return { content: [{ type: 'text', text: node.answer(record) }] }
}

/**
 * Handle one decoded message.
 *
 * @param {import('./wire.mjs').WireMessage|undefined} message - one parsed JSON-RPC message.
 * @param {string} protocolVersion - version to echo in `initialize`.
 * @returns {string[]} response lines (empty for a notification).
 */
export function handle(message, protocolVersion) {
  if (message === undefined) return []
  const id = message.id
  const method = typeof message.method === 'string' ? message.method : ''
  if (NOTIFICATIONS.has(method)) return []
  if (method === 'initialize') {
    return [result(id, {
      protocolVersion,
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: SERVER_NAME, version: '1.0.0' },
    })]
  }
  if (method === 'ping') return [result(id, {})]
  if (method === 'tools/list') {
    return [result(id, {
      tools: NODES.map((node) => ({
        name: node.name,
        description: node.description,
        inputSchema: schemaOf(node.name),
      })),
    })]
  }
  if (method === 'tools/call') {
    const params = message.params ?? {}
    return [result(id, callTool(params.name, params.arguments))]
  }
  if (method === 'resources/list') return [result(id, { resources: [] })]
  if (method === 'prompts/list') return [result(id, { prompts: [] })]
  return [error(id, -32601, `method not found: ${method}`)]
}

/** Run the server on stdin/stdout until the host closes the pipe. */
export function runServer() {
  const decoder = new LineDecoder()
  // The host may disappear between writes; stdout errors must not kill the demo.
  process.stdout.on('error', () => {})
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', (chunk) => {
    for (const line of decoder.push(chunk)) {
      const message = parseLine(line)
      // Echo the host's requested version when it sent one: MCP lets a peer pick a
      // version it understands, and refusing would break older hosts.
      const requested = typeof message?.params?.protocolVersion === 'string'
        ? message.params.protocolVersion
        : SUPPORTED_PROTOCOL
      for (const out of handle(message, requested)) process.stdout.write(`${out}\n`)
    }
  })
  process.stdin.on('end', () => process.exit(0))
}
