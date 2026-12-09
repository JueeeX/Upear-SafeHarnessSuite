/**
 * JSON-RPC wire helpers shared by the demo's server and client.
 *
 * Deliberately the smallest correct implementation: one JSON object per line on
 * stdout, requests on stdin. No transports beyond stdio, no batching, and no
 * protocol feature the guard demo does not exercise — every line of this file is
 * meant to be explainable to an audience.
 * @module
 */

/**
 * One incoming JSON-RPC message.
 *
 * @typedef {object} WireMessage
 * @property {string} [jsonrpc]
 * @property {string|number} [id]
 * @property {string} [method]
 * @property {Record<string, unknown>} [params]
 * @property {unknown} [error]
 * @property {unknown} [result]
 */

/** Build a JSON-RPC success response line. */
export function result(id, value) {
  return JSON.stringify({ jsonrpc: '2.0', id: id ?? null, result: value })
}

/** Build a JSON-RPC error response line. */
export function error(id, code, message) {
  return JSON.stringify({ jsonrpc: '2.0', id: id ?? null, error: { code, message } })
}

/** Newline-delimited JSON framing over one stream. */
export class LineDecoder {
  #buffer = ''

  /**
   * Feed one chunk; return every complete line that became available.
   *
   * @param {string} chunk - text read from the transport.
   * @returns {string[]} the complete lines, in order.
   */
  push(chunk) {
    this.#buffer += chunk
    const out = []
    for (;;) {
      const newline = this.#buffer.indexOf('\n')
      if (newline < 0) break
      out.push(this.#buffer.slice(0, newline))
      this.#buffer = this.#buffer.slice(newline + 1)
    }
    return out
  }

  /** Text that has not been terminated by a newline yet. */
  get pending() {
    return this.#buffer
  }
}

/**
 * Parse one wire line, tolerating blank lines and junk.
 *
 * @param {string} line - one line as received.
 * @returns {WireMessage|undefined} the message, or `undefined` when it is not a JSON-RPC object.
 */
export function parseLine(line) {
  const trimmed = line.trim()
  if (trimmed.length === 0) return undefined
  try {
    const parsed = JSON.parse(trimmed)
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined
    return parsed
  } catch {
    return undefined
  }
}
