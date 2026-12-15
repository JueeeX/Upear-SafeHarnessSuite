// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it } from 'vitest'
import { PackPanel } from '../src/client/packs.js'
import { PackManager } from '../src/packs/manager.js'
import { createFakeHost, tempLedgerDir } from './helpers/fake-host.js'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

it('copies a template, checks, publishes, authorizes and selects it for one session', async () => {
  const { runtime } = createFakeHost({ config: { preset: 'balanced' } })
  const packs = new PackManager(
    runtime,
    { agents: { get: (id) => ({ session: { id, header: { agentPreset: 'standard' } } }) } },
    tempLedgerDir(),
  )
  const call = (body: Record<string, unknown>) => packs.handle(JSON.parse(JSON.stringify(body)))
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  const render = async (page: string, admin: boolean) =>
    act(async () => {
      root.render(<PackPanel key={page + String(admin)} call={call} page={page} admin={admin} session="test-session" />)
    })
  const click = async (label: string, index = 0) => {
    const button = [...container.querySelectorAll('button')].filter((b) => b.textContent === label)[index]
    expect(button, label).toBeDefined()
    expect(button!.disabled).toBe(false)
    await act(async () => button!.click())
  }
  try {
    await render('packs', true)
    await click('复制模板', 1)
    expect(container.querySelector<HTMLButtonElement>('.sp-primary')?.disabled).toBe(true)
    await click('校验与试算')
    expect(container.textContent).toContain('试算结果')
    await click('发布版本')
    expect(container.textContent).toContain('网络运维安全包 · 副本 v1')
    await render('bindings', true)
    await act(async () => container.querySelector<HTMLInputElement>('input[type=checkbox]')!.click())
    await click('保存绑定与授权')
    await render('packs', false)
    expect(container.textContent).not.toContain('复制模板')
    await act(async () => container.querySelectorAll<HTMLInputElement>('input[type=radio]')[1]!.click())
    await click('应用到本会话')
    expect(container.textContent).toContain('已保存，下轮生效')
    expect(container.textContent).toContain('业务场景 · 网络运维安全包')
    expect(packs.enter('test-session', undefined, 1).config.tools.askTools).toContain('mcp__sh-demo__snmp_config')
    expect(packs.enter('another-session', undefined, 1).config.tools.askTools).toEqual([])
  } finally {
    await act(async () => root.unmount())
    container.remove()
    packs.close()
    await runtime.ledger.close()
  }
})
