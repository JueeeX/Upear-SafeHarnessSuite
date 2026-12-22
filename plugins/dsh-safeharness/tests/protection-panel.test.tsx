// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { SafeHarnessPanel, ProtectionSummary, type SafeHarnessPanelProps } from '../src/client/panel.js'
import { PackManager } from '../src/packs/manager.js'
import { buildPanelPayload } from '../src/panel/status.js'
import { createFakeHost, tempLedgerDir } from './helpers/fake-host.js'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
const facts = { approvalRegistered: () => true, guardRegistered: () => true }

it('mounts no administrative modules and only offers refresh in summary mode', async () => {
  const { runtime } = createFakeHost({ config: { preset: 'balanced', panelAccess: 'summary' } })
  await runtime.auditStrict('approval_decided', { decision: 'rejected' })
  const payload = await buildPanelPayload(runtime, Date.now(), facts)
  const container = document.createElement('div')
  const root = createRoot(container)
  const face = { load: vi.fn(async () => payload), packs: vi.fn(), readSettings: vi.fn(), demoCatalog: vi.fn() }
  try {
    await act(async () => root.render(<SafeHarnessPanel {...face as unknown as SafeHarnessPanelProps} />))
    expect(container.textContent).toContain('仅显示汇总数据')
    expect(container.textContent).not.toContain('切换到管理')
    expect([...container.querySelectorAll('button')].map(node => node.textContent)).toEqual(['刷新'])
    await act(async () => container.querySelector('button')!.click())
    expect(face.load).toHaveBeenCalledTimes(2)
    for (const op of [face.packs, face.readSettings, face.demoCatalog]) expect(op).not.toHaveBeenCalled()
  } finally {
    await act(async () => root.unmount())
    await runtime.ledger.close()
  }
})

it('shows the scanned approval outcomes and opens the filtered timeline from the ordinary overview', async () => {
  const { runtime } = createFakeHost({ config: { preset: 'balanced' } })
  const packs = new PackManager(runtime, {}, tempLedgerDir())
  const fields = { tool: 'review', session: 'session-synthetic', args_sha256: 'a'.repeat(64) }
  for (const [index, decision] of ['allowed-once', 'allowed-once', 'rejected', 'cancelled', 'unavailable'].entries()) {
    const row = { ...fields, call_id: 'c' + index }
    await runtime.auditStrict('tool_asked', { ...row, decision: 'ask' })
    await runtime.auditStrict('approval_decided', {
      ...row, decision, reason_code: decision === 'allowed-once' ? 'approval_allowed_once' : 'approval_not_granted',
      labels: { decided_by: index === 1 ? 'plugin' : 'host' },
    })
  }
  await runtime.auditStrict('input_denied', { decision: 'deny' })
  const payload = await buildPanelPayload(runtime, Date.now(), facts)
  expect(payload.protection?.approvals).toMatchObject({
    matched: 5, hostAllowed: 1, policyAllowed: 1, rejected: 1, cancelled: 1, unavailable: 1,
  })
  expect(JSON.stringify(payload.protection)).not.toContain('synthetic')
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  try {
    const face = { load: async () => payload, packs: vi.fn((body: Record<string, unknown>) => packs.handle(body)) }
    await act(async () => root.render(<SafeHarnessPanel {...face as unknown as SafeHarnessPanelProps} />))
    const overview = container.querySelector('[aria-label="插件基础防护"]')
    expect(overview?.textContent).toContain('逐次核对参数')
    expect(overview?.textContent).toContain('自动同意 1')
    expect(overview?.textContent).toContain('宿主同意 1')
    expect(container.textContent).toContain('原始结果仍可能传给主模型')
    await act(async () => overview!.querySelector('button')!.click())
    expect(face.packs).toHaveBeenCalledTimes(1)
    expect(container.querySelector('.sh-pack input[type=number]')).toBeNull()
    expect(container.querySelector('.shp-chip[aria-pressed=true]')?.textContent).toContain('审批10')
    expect(container.textContent).toContain('执行结果以工具返回为准')
    const rows = [...container.querySelectorAll('.shp-tl-item')]
    expect(rows).toHaveLength(10)
    const text = rows.map(row => row.textContent).join('|')
    expect(text).toContain('宿主返回允许一次')
    expect(text).toContain('插件策略自动允许一次')
    expect(text).toContain('已取消')
    expect(text).toContain('已拒绝')
    expect(text).toContain('审批不可用')
    expect(text).not.toContain('a'.repeat(64))
    const clickTab = async (label: string) => {
      const tab = [...container.querySelectorAll<HTMLButtonElement>('[role=tab]')].find(el => el.textContent?.startsWith(label))
      await act(async () => tab!.click())
    }
    await clickTab('规则包')
    const draft = container.querySelector<HTMLInputElement>('.sh-pack input[type=number]')!
    const calls = face.packs.mock.calls.length
    await clickTab('安全事件')
    await clickTab('规则包')
    expect(face.packs).toHaveBeenCalledTimes(calls)
    expect(draft).toBeTruthy()
    expect(container.querySelector('.sh-pack input[type=number]')).toBe(draft)
  } finally {
    await act(async () => root.unmount())
    container.remove()
    packs.close()
    await runtime.ledger.close()
  }
})

it('distinguishes unreadable evidence and unavailable hooks from a clean ledger', async () => {
  const { runtime } = createFakeHost({ config: { preset: 'balanced' } })
  vi.spyOn(runtime.ledger, 'query').mockRejectedValue(new Error('synthetic-private-path'))
  const payload = await buildPanelPayload(runtime, Date.now(), { ...facts, approvalRegistered: () => false })
  const html = renderToStaticMarkup(<ProtectionSummary payload={payload} onApprovals={() => {}} />)
  expect(html).toContain('事件读取失败')
  expect(html).toContain('检查未注册')
  expect(html).not.toContain('synthetic-private-path')
  expect(html).not.toContain('逐次核对参数')
  expect(renderToStaticMarkup(<ProtectionSummary payload={{ ...payload, protection: undefined }} onApprovals={() => {}} />)).toBe('')
  await runtime.ledger.close()
})
