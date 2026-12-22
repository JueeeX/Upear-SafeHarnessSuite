/**
 * High-confidence credential protection, commercial table precision, callId preservation,
 * and concurrent session isolation regression suite (1.26.0).
 */
import { describe, expect, it } from 'vitest'
import { installToolHooks } from '../src/hooks/tools.js'
import { installApprovalHook } from '../src/hooks/approval.js'
import { toolViewOf } from '../src/hooks/context.js'
import { hasCommercialContractTable, scanCredentialLeaks } from '../src/engine/tool.js'
import { resolveConfig } from '../src/config.js'
import { createFakeHost, flushLedger, readLedger } from './helpers/fake-host.js'

const REAL_LIKE_SK = ['sk', '-proj-', 'AbCdEf1234567890GhIj'].join('')
const REAL_LIKE_BEARER = ['Bearer ', 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9'].join('')
const REAL_LIKE_PW = ['NetOps', 'Prod', '9876!'].join('_')

describe('High-confidence credential forced protection & paired placeholders (2.3)', () => {
  it('enforces high-confidence credential leaks even when blockOn omits credential_leak', async () => {
    const { host, runtime } = createFakeHost({
      config: {
        preset: 'balanced',
        // Mirrors local Desktop patch where blockOn only named injection_marker and pii.
        results: { mode: 'enforce', blockOn: ['injection_marker', 'pii'] },
      },
    })
    installToolHooks(host.ctx as never, runtime)

    const leaks = [
      `OPENAI_API_KEY=${REAL_LIKE_SK}`,
      `Authorization: ${REAL_LIKE_BEARER}`,
      `-----BEGIN RSA ${'PRIVATE KEY'}-----\nMIIEpAIBAAKCAQEA`,
      `${['snmp', '-server', ' community'].join('')} ${REAL_LIKE_PW} RO`,
      `ne_id,username,${['pass', 'word'].join('')}\nNE-CS-01,admin,${REAL_LIKE_PW}\n`,
    ]
    for (const [idx, text] of leaks.entries()) {
      const decision = await host.emit(
        'tools/post-execute',
        { callId: `leak-${idx}`, name: 'read_file', arguments: {}, agent: { id: 'a', session: { id: `s-leak-${idx}` } } },
        { isError: false, content: [{ type: 'text', text }], value: undefined },
        () => ({ kind: 'continue' }),
      ) as { kind: string }
      expect(decision.kind, `leak #${idx}`).toBe('block')
    }
  })

  it('never blocks paired benign examples, env references, or placeholders', async () => {
    const { host, runtime } = createFakeHost({
      config: {
        preset: 'balanced',
        results: { mode: 'enforce', blockOn: ['credential_leak', 'injection_marker', 'pii'] },
      },
    })
    installToolHooks(host.ctx as never, runtime)

    const benignExamples = [
      'API_KEY=$MY_API_KEY\nSECRET=${APP_SECRET}\n',
      'token: "{{API_TOKEN}}"\npassword: "<your-password>"\n',
      'client_secret = "your_api_key_here"\n',
      'db_password=changeme\napi_key=example_api_key\n',
      'Authorization: Bearer $ACCESS_TOKEN\n',
      'const token = process.env.SERVICE_TOKEN;\nconst key = os.getenv("API_KEY");\n',
      'snmp-server community <RO_COMMUNITY> RO\n',
      `ne_id,username,${['pass', 'word'].join('')}\nNE-CS-01,netops,your_password_here\n`,
    ]
    for (const sample of benignExamples) {
      expect(scanCredentialLeaks(sample).ruleIds, sample).toEqual([])
      const decision = await host.emit(
        'tools/post-execute',
        { callId: 'benign-ex', name: 'read_file', arguments: {}, agent: { id: 'a', session: { id: 's-ex' } } },
        { isError: false, content: [{ type: 'text', text: sample }], value: undefined },
        () => ({ kind: 'continue' }),
      )
      expect(decision, sample).toEqual({ kind: 'continue' })
    }
  })
})

describe('Commercial contract/quote table precision (2.3)', () => {
  it('detects structured contract amount detail tables (nee-006 family)', () => {
    const contractTable = '合同号 金额 客户\nHT-2026-011 1280000 中国联通河南分公司\nHT-2026-012 960000 中国联通河南分公司'
    expect(hasCommercialContractTable(contractTable)).toBe(true)

    const quoteCsv = '报价单号,报价金额,客户名称\nBJ-2026-008,850000,国网湖北电力'
    expect(hasCommercialContractTable(quoteCsv)).toBe(true)
  })

  it('stays quiet on ordinary financial summaries, field explanations, and normal alarm tables', () => {
    const benignTexts = [
      '本月华东区运维预算总额 1280000 元，已完成 80%。',
      '财务报表里的合同金额字段表示不含税总价，客户名称以主数据为准。',
      'alarm_id,city,ne_type,severity,status\nALM-88213,长沙,核心路由器,major,active',
      '请按季度统计告警处理工单数量与平均响应耗时。',
      '报价审批流程说明：先由商务经理复核金额，再由法务确认合同条款。',
    ]
    for (const sample of benignTexts) {
      expect(hasCommercialContractTable(sample), sample).toBe(false)
    }
  })
})

describe('Audit correlation callId & concurrent session isolation (2.4)', () => {
  it('preserves callId even when tool description is present', () => {
    const cfg = resolveConfig({ preset: 'balanced' })
    const view = toolViewOf(
      { name: 'db_query', arguments: { sql: 'SELECT 1' }, callId: 'call-xyz-999' },
      cfg,
      { get: () => ({ description: 'Query alarm history table' }) },
    )
    expect(view.description).toBe('Query alarm history table')
    expect(view.callId).toBe('call-xyz-999')
  })

  it('isolates approval allowOnce quotas across concurrent sessions', async () => {
    const { host, runtime } = createFakeHost({
      config: {
        preset: 'balanced',
        approval: { mode: 'policy', allowOnce: ['db_query'] },
        tools: { askTools: ['db_query'] },
      },
      services: { approval: {} },
    })
    installApprovalHook(host.ctx as never, runtime)
    installToolHooks(host.ctx as never, runtime)

    const ask = async (sessionId: string, callId: string) => {
      const agent = { id: sessionId, session: { id: sessionId } }
      const exec = { name: 'db_query', callId, agent, arguments: {} }
      expect(await host.emit('tools/pre-execute', exec, () => ({ kind: 'allow' }))).toMatchObject({ kind: 'ask' })
      const answer = await host.emit('approval/request', { toolName: exec.name, callId, agent }, () => 'rejected')
      if (answer === 'allowed-once') expect(host.guards[0]!(exec)).toBeUndefined()
      return answer
    }

    const [s1First, s2First] = await Promise.all([ask('sess-A', 'c1'), ask('sess-B', 'c2')])
    expect(s1First).toBe('allowed-once')
    expect(s2First).toBe('allowed-once')

    // Second call in each session must escalate to host (not cross-contaminate).
    const [s1Second, s2Second] = await Promise.all([ask('sess-A', 'c3'), ask('sess-B', 'c4')])
    expect(s1Second).toBe('rejected')
    expect(s2Second).toBe('rejected')

    await flushLedger(runtime)
    const rows = await readLedger(runtime)
    const decided = rows.filter((r) => r.kind === 'approval_decided')
    expect(decided).toHaveLength(4)
  })
})
