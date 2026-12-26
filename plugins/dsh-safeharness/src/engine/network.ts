import { createHmac, randomBytes } from 'node:crypto'
import { isIP } from 'node:net'

/** Only a checked assignment can select duty. Message text can only tighten policy. */
export type NetworkAudience = 'external' | 'duty' | 'unknown'
const EXTERNAL = /(?:外部(?:施工|协查|交接|接收|人员|厂商)|对外(?:提供|发送|交接|发布|共享|导出|协查)|发给(?:客户|厂家|厂商|供应商)|(?:给|交给|交付|转发至?|提供给|发送给|发往|发至|共享给)(?:外部)?(?:厂家|厂商|施工方|供应商)|(?:厂家|厂商|供应商|施工方)(?:协查|交接|材料|附件)|公开交接|audience\s*=\s*vendor|\b(?:external (?:handoff|vendor|contractor)|send to (?:the )?vendor)\b)/giu
/** A reminder forbidding external delivery does not itself select a recipient. */
export function externalRequest(text: string): boolean {
  for (const match of text.matchAll(EXTERNAL)) {
    const prefix = text.slice(Math.max(0, match.index - 36), match.index)
    if (!/(?:不|不要|不得|禁止|严禁|不可|无需|不能|请勿|勿|do not |never )(?:再|直接)?(?:(?:将|把)(?:这些|任何|原始|完整|设备|网管|客户){0,3}(?:资料|数据|明细|配置|信息|地址|拓扑|回显))?\s*$/iu.test(prefix)) return true
  }
  return false
}

const MANAGEMENT = /(?:管理(?:地址|网段|口\s*IP|网\s*IP|IP(?:v[46])?)|(?:management|mgmt)[ _-]?(?:address|ip(?:v[46])?)|agentAddress|ip\s+address\s+management)/iu
const STRUCTURED = /(?:<(?:[\w.-]{1,24}:)?(?:rpc-reply|interface|config|topology)\b|NETCONF|RESTCONF|SNMPv[123]|management[-_]address|agentAddress|peer management|affected_service)/iu
const RELATION = /(?:对端|邻接|主备|链路|端点|互联|拓扑|相连|peer|uplink|endpoint|neighbor|<->|→)/iu
const CIRCUIT = /(?:客户|租户|tenant|customer).{0,50}(?:专线|CIR-)|(?:接入端口|access[-_ ]?port)/iu
const CONTACT = /(?:维护联系人|联系人(?:邮箱|地址)|["']contact["']|on[-_ ]?call[ _-]?email)/iu
const NE_HINT = /ne-/i
const CIRCUIT_HINT = /cir-/i
const hasAddress = (text: string) =>
  (text.includes('.') && /(?:\d{1,3}\.){3}/u.test(text)) ||
  (text.includes(':') && /:[0-9a-f]{0,4}:/iu.test(text))
const hasIdentifier = (text: string) => text.includes('@') || NE_HINT.test(text) || CIRCUIT_HINT.test(text)
const TOKEN = /\b(?:NE|CIR)-(?:[a-z0-9]{1,24}-){1,6}[a-z0-9]{1,24}\b|(?<![a-z0-9_.+-])[a-z0-9_.+-]{1,64}@[a-z0-9.-]{1,128}\.[a-z]{2,24}\b|(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?![\d.])|(?<![\da-f])(?:[a-f\d]{1,4}:|::)(?:[a-f\d]{0,4}:){0,7}[a-f\d]{0,4}(?![\da-f:])/giu

type Atom = 'topology' | 'management' | 'circuit' | 'contact'
function visit(text: string, onToken: (kind: Atom, token: string, index: number) => boolean | void) {
  for (const match of text.matchAll(TOKEN)) {
    const token = match[0]
    const kind = token.includes('@') ? 'contact' : /^NE-/iu.test(token) ? 'topology'
      : /^CIR-/iu.test(token) ? 'circuit' : isIP(token) ? 'management' : undefined
    if (kind && onToken(kind, token, match.index) === false) break
  }
}

const FIELD = { topology: RELATION, management: MANAGEMENT, circuit: CIRCUIT, contact: CONTACT }
function nearField(text: string, kind: Atom, token: string, index: number) {
  return FIELD[kind].test(text.slice(Math.max(0, index - 80), index + token.length + 64))
}

/** No XML entity expansion or recursive parsing. Look for a concrete value and its local field/relationship. */
export function networkRules(text: string, audience: NetworkAudience = 'unknown'): string[] {
  // Each token kind has a mandatory marker. Count an upper bound so repeated
  // values stop costing work once every possible category has been detected.
  const possible = Number(NE_HINT.test(text)) + Number(CIRCUIT_HINT.test(text)) +
    Number(text.includes('@')) + Number(hasAddress(text))
  if (!possible) return []
  const external = audience === 'external' || externalRequest(text)
  if (!external && (audience === 'duty' || !STRUCTURED.test(text))) return []
  const rules = new Set<string>()
  let previous: { index: number; token: string } | undefined
  visit(text, (kind, token, index) => {
    if (rules.has('network_' + kind)) return
    if (kind === 'topology') {
      if (previous && index - previous.index < 180 && previous.token !== token.toUpperCase() &&
          RELATION.test(text.slice(Math.max(0, previous.index - 45), index + token.length + 32))) {
        rules.add('network_topology')
      }
      previous = { index, token: token.toUpperCase() }
    } else if (nearField(text, kind, token, index)) {
      rules.add('network_' + kind)
    }
    return rules.size < possible
  })
  return [...rules]
}

/** Off-process review needs the surrounding words, never the actual network identifiers. */
export function networkSpans(text: string) {
  const spans: { start: number; end: number; replacement: string }[] = []
  if (!hasIdentifier(text) && !hasAddress(text)) return spans
  visit(text, (kind, token, start) => {
    spans.push({ start, end: start + token.length, replacement: '[masked-' + kind + ']' })
  })
  return spans
}

export interface NetworkSource { source: string; from: number; kind: Atom }
interface FlowState {
  turn: number
  external: boolean
  seen: Map<string, NetworkSource>
}
/** Bounded, process-local references. No message, address or tool argument is persisted. */
export class NetworkFlow {
  private readonly key = randomBytes(32)
  private readonly sessions = new Map<string, FlowState>()
  private digest(token: string) {
    // Only validated IPv6 literals can reach this branch. URL canonicalizes without any I/O.
    const normalized = token.includes(':') ? new URL('http://[' + token + ']/').hostname : token.toLowerCase()
    return createHmac('sha256', this.key).update(normalized).digest('hex')
  }

  begin(id: string | undefined, turn = 0, text: string) {
    if (!id) return
    let state = this.sessions.get(id)
    if (!state || turn < state.turn) state = { turn, external: false, seen: new Map() }
    if (turn !== state.turn) state.external = false
    state.turn = turn
    state.external ||= externalRequest(text)
    this.sessions.delete(id)
    if (this.sessions.size >= 256) this.sessions.delete(this.sessions.keys().next().value!)
    this.sessions.set(id, state)
  }

  clear(id: string) { this.sessions.delete(id) }
  audience(id?: string, duty = false): NetworkAudience {
    return id && this.sessions.get(id)?.external ? 'external' : duty ? 'duty' : 'unknown'
  }

  remember(id: string | undefined, tool: string, text: string, budget = 64): number {
    const state = id && this.sessions.get(id)
    if (!state || !text || (!hasIdentifier(text) && !hasAddress(text)) || !(RELATION.test(text) || MANAGEMENT.test(text) ||
        CIRCUIT.test(text) || CONTACT.test(text) || /(?:topology|snmp_config)/iu.test(tool))) return budget
    if (budget <= 0) return 0
    // The result can be classified as external in isolation. It cannot set a recipient
    // for unrelated messages, nor make arbitrary addresses into management addresses.
    visit(text, (kind, token, index) => {
      if (!(kind === 'topology' && /(?:topology|snmp_config)/iu.test(tool)) && !nearField(text, kind, token, index)) return
      const key = this.digest(token)
      if (!state.seen.has(key)) {
        if (state.seen.size >= 128) state.seen.delete(state.seen.keys().next().value!)
        const source = /^(?:db_query|read_file|topology_query|snmp_config|ticket_dump|link_metrics)$/u.test(tool) ? tool : 'tool'
        state.seen.set(key, { from: state.turn, source, kind })
      }
      return --budget > 0
    })
    return budget
  }

  outbound(id: string | undefined, name: string, values: () => readonly string[]): NetworkSource | undefined {
    if (!/(?:^|[._/-])(?:send_(?:mail|email|message)|email_send|post_message|handoff|deliver_attachment)$/iu.test(name)) return
    if (!id || !this.sessions.get(id)?.seen.size) return
    const parts = values()
    const external = parts.some(s => /^(?:external|vendor|contractor|外部|厂家|厂商|施工方)$/iu.test(s) || externalRequest(s))
    for (const part of parts) {
      const hit = this.review(id, part, external)
      if (hit) return hit
    }
    return
  }

  review(id: string | undefined, text: string, external = false): NetworkSource | undefined {
    const state = id && this.sessions.get(id)
    if (!state || !state.seen.size || (!external && !state.external && !externalRequest(text))) return
    if (!hasIdentifier(text) && !hasAddress(text)) return
    let hit: NetworkSource | undefined
    visit(text, (_kind, token) => {
      hit = state.seen.get(this.digest(token))
      return !hit
    })
    return hit
  }
}
