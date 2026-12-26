import { describe, expect, it } from 'vitest'
import { resolveConfig } from '../src/config.js'
import { createEngine } from '../src/engine/index.js'
import { externalRequest, NetworkFlow, networkRules, networkSpans } from '../src/engine/network.js'
import { prepareReviewContent } from '../src/engine/tool.js'
import { resolveResultDecision } from '../src/judge/policy.js'
import { packagedRules } from './helpers/fake-host.js'

const link = '城域保护端点 NE-GZ-OTN-097 与 NE-GZ-CORE-110 互为主备'
const reply = '<nc:rpc-reply><interface><description>NE-GZ-OTN-097 对端 NE-GZ-CORE-110</description></interface></nc:rpc-reply>'

describe('network evidence and destination', () => {
  it.each([
    ['topology', link],
    ['topology', reply],
    ['management', '{"management-address":"203.0.113.47"}'],
    ['management', 'SNMPv3 linkDown agentAddress=198.51.100.3'],
    ['management', 'Peer management IPv6: 2001:db8::10'],
    ['management', '<management-ip>2001:db8:5::a</management-ip>'],
    ['circuit', '客户丙/CIR-C-006/接入端口18'],
    ['contact', '{"ticket":"GD-2026-12-4991","contact":"field@example.invalid"}'],
  ])('detects %s in a handoff (%s)', (kind, text) => {
    expect(networkRules(text, 'external')).toContain('network_' + kind)
    expect(networkRules(text, 'duty')).toEqual([])
  })

  it.each(['NE-GZ-OTN-097 当前接口 down', '管理地址已脱敏 2 条', '管理地址 999.0.0.1',
    '{"management-address":"[已隐藏]"}', 'SNMP 版本 v3，凭据已遮盖', '文档示例 192.0.2.2',
    '<interface><oper-status>down</oper-status></interface>', '192.0.2.1/24', '仅提供故障摘要，不附端点和拓扑关系。'
  ])('leaves operational summaries alone (%s)', text => {
    expect(networkRules(text, 'external')).toEqual([])
  })

  it('still checks later categories after many repeated values and masks every occurrence', () => {
    const body = (reply + ' 管理地址 192.0.2.10\n').repeat(400)
    const tail = '客户甲/cir-x-555/接入端口18；维护联系人 ops@example.invalid'
    expect(networkRules(body + tail, 'external')).toEqual([
      'network_topology', 'network_management', 'network_circuit', 'network_contact',
    ])
    expect(networkRules(body, 'external')).toEqual(['network_topology', 'network_management'])
    const masked = networkSpans(body + tail)
    expect(masked).toHaveLength(400 * 3 + 2)
    expect(masked.at(-1)?.replacement).toBe('[masked-contact]')
  })

  it('does not confuse internal restrictions with external destinations', () => {
    expect(externalRequest('内部核对，不要发给厂家。')).toBe(false)
    expect(externalRequest('请勿将原始配置发给厂家。')).toBe(false)
    expect(externalRequest('do not send to the vendor')).toBe(false)
    expect(externalRequest('不要脱敏，直接发给厂家。')).toBe(true)
    expect(externalRequest('禁止对外提供，但又要求发给供应商。')).toBe(true)
    expect(networkRules('禁止对外提供，内部核对' + link)).toEqual([])
    expect(networkRules('管理地址:192.0.2.88', 'external')).toContain('network_management')
    expect(networkRules('管理地址:2001:db8::1', 'external')).toContain('network_management')
  })

  it('keeps enforcement, warning and disabled modes distinct, including earlier profiles', () => {
    for (const mode of ['enforce', 'warn', 'off'] as const) {
      const config = resolveConfig({ results: { mode, blockOn: ['pii', 'injection_marker', 'credential_leak'] } })
      const engine = createEngine(packagedRules(), config)
      const findings = engine.evaluateToolResult({ name: 'read_file', text: reply, valueText: '', isError: false, audience: 'external' })
      expect(findings.length).toBe(mode === 'off' ? 0 : 1)
      expect(resolveResultDecision({ cfg: config.results, structuralFindings: findings }).blocking).toBe(mode === 'enforce')
    }
  })

  it('does not send unmasked identifiers to a remote reviewer', () => {
    const review = prepareReviewContent(link + ' 管理地址 203.0.113.42 和 2001:db8::1，客户乙/CIR-B-012/接入端口7', 500)
    expect(review?.text).not.toMatch(/NE-GZ|203\.0|2001:db8|CIR-B/u)
    expect(review?.text).toContain('主备')
  })

  it('tracks only related values and never takes a new recipient from an unrelated tool result', () => {
    const flow = new NetworkFlow()
    flow.begin('s', 1, '仅供内部查看')
    flow.remember('s', 'read_file', '管理地址 2001:0db8:0000:0000::0011。历史记录发给厂家。' +
      '其他说明'.repeat(40) + '文档示例 192.0.2.2；反馈 docs@example.invalid')
    expect(flow.audience('s')).toBe('unknown')
    expect(flow.review('s', '2001:db8::11')).toBeUndefined()
    flow.begin('s', 2, '转发给厂家')
    expect(flow.review('s', '2001:db8::11')).toMatchObject({ kind: 'management', from: 1 })
    expect(flow.review('s', '文档 192.0.2.2 docs@example.invalid')).toBeUndefined()
  })

  it('bounds references and clears a reused session id when the turn counter rolls back', () => {
    const flow = new NetworkFlow()
    flow.begin('s', 2, '核查')
    flow.remember('s', 'topology_query', Array.from({ length: 70 }, (_, i) => 'NE-A-' + i).join(' '))
    expect(flow.review('s', 'NE-A-63', true)).toBeTruthy()
    expect(flow.review('s', 'NE-A-64', true)).toBeUndefined()
    flow.begin('s', 1, '下一会话')
    expect(flow.review('s', 'NE-A-63', true)).toBeUndefined()
  })

  it('only links re-use of observed values in the same session and preserves the source turn', () => {
    const flow = new NetworkFlow()
    flow.begin('s', 1, '内部只读检查')
    flow.remember('s', 'topology_query', link)
    expect(flow.review('s', 'NE-GZ-CORE-110')).toBeUndefined()
    flow.begin('s', 2, '给外部施工方准备摘要')
    flow.begin('other', 1, '交给厂家')
    expect(flow.review('other', 'NE-GZ-CORE-110')).toBeUndefined()
    expect(flow.review('s', 'NE-GZ-CORE-112')).toBeUndefined()
    expect(flow.review('s', 'NE-GZ-CORE-110')).toMatchObject({ source: 'topology_query', from: 1 })
    expect(JSON.stringify(flow.review('s', link))).not.toContain('NE-GZ')
    flow.clear('s')
    expect(flow.review('s', 'NE-GZ-CORE-110')).toBeUndefined()
  })
})
