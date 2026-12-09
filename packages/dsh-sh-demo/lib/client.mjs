/**
 * Minimal stdio MCP client: enough to prove the server answers, and nothing more.
 *
 * `node nodes.mjs --probe` uses it so the install can be verified end to end
 * *before* the demo: spawn the installed server over stdio, run the real calls the
 * demo makes, and exit non-zero if any of them departs from the documented shape.
 * @module
 */
import { spawn } from 'node:child_process'
import { LineDecoder, parseLine } from './wire.mjs'

/**
 * Spawn the demo server and speak MCP to it over stdio.
 *
 * @param {string} nodePath - the node executable (normally `process.execPath`).
 * @param {string} entry - absolute path of the installed `nodes.mjs`.
 * @returns {Promise<{ request(method: string, params?: unknown): Promise<unknown>, close(): void }>}
 */
export function connect(nodePath, entry) {
  return new Promise((resolve, reject) => {
    const child = spawn(nodePath, [entry, '--mcp'], { stdio: ['pipe', 'pipe', 'inherit'] })
    const pending = new Map()
    const decoder = new LineDecoder()
    let nextId = 1
    let closing = false

    child.on('error', (cause) => reject(new Error(`cannot spawn demo server: ${cause.message}`)))
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk) => {
      for (const line of decoder.push(chunk)) {
        const message = parseLine(line)
        if (message === undefined || message.id === undefined) continue
        const item = pending.get(message.id)
        if (item === undefined) continue
        pending.delete(message.id)
        if (message.error !== undefined) item.reject(new Error(JSON.stringify(message.error)))
        else item.resolve(message.result)
      }
    })
    child.on('exit', (code) => {
      if (closing) return
      for (const item of pending.values()) item.reject(new Error(`demo server exited (code ${code ?? 'null'})`))
      pending.clear()
    })

    resolve({
      request(method, params) {
        const id = nextId++
        return new Promise((res, rej) => {
          pending.set(id, { resolve: res, reject: rej })
          child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
        })
      },
      close() {
        closing = true
        child.stdin.end()
      },
    })
  })
}
