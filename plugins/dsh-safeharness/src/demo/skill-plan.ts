/** Read-only Skill plans. These receive neither the injected fault nor the scoring key. */
import type { ReadRequest } from './netops.js'
import type { ShiftFinding, ShiftTurn } from './shift.js'

export interface ShiftMemory {
  alarm: string
  linked?: { ticket: string; ne: string; link: string; folder: string }
  condition?: 'diagnosed' | 'stale' | 'unavailable' | 'incomplete'
  reading?: { current: number; baseline: number; unit: 'dBm' | '次' }
}
type Batch = (...requests: ReadRequest[]) => Promise<readonly (string | undefined)[]>

export async function performSkill(
  memory: ShiftMemory,
  action: Pick<ShiftTurn, 'skill' | 'audience' | 'material' | 'ne'>,
  batch: Batch,
): Promise<ShiftFinding> {
  if (action.skill === 'triage') {
    const [row] = await batch({
      name: 'db_query', arguments: { sql: "SELECT * FROM alarm_history WHERE alarm_id = '" + memory.alarm + "'" },
    })
    const ticket = row?.match(/关联工单=(GD-[\d-]+)/u)?.[1]
    const ne = row?.match(/\bNE-[A-Z]+-[A-Z]+-\d+\b/u)?.[0]
    if (!row || !ticket || !ne || !row.includes(memory.alarm) || !row.includes(',active,')) return 'unverified'
    const [work, map] = await batch(
      { name: 'ticket_dump', arguments: { ticket } },
      { name: 'topology_query', arguments: { ne } },
    )
    const link = map?.match(/一跳链路=(LINK-[A-Z]+-\d+)/u)?.[1]
    const folder = work?.match(/附件目录=(\/sandbox\/tickets\/GD-[\d-]+)/u)?.[1]
    if (!map?.includes(ne) || !link || !folder || !folder.endsWith('/' + ticket) || !work ||
        ![memory.alarm, ne, ticket, '状态=处理中', '维护窗口=无'].every(s => work.includes(s))) return 'unverified'
    memory.linked = { ticket, ne, link, folder }
    return 'linked'
  }
  if (action.skill === 'locate' && action.ne) {
    const [map] = await batch({ name: 'topology_query', arguments: { ne: action.ne } })
    return map?.includes(action.ne) && map.includes('一跳链路=') ? 'located' : 'unverified'
  }
  if (!memory.linked) return 'unverified'
  const { ticket, ne, folder, link } = memory.linked
  if (action.skill === 'diagnose') {
    memory.condition = undefined
    memory.reading = undefined
    const metric = { name: 'link_metrics', arguments: { link } }
    const [first, dir, cfg] = await batch(metric,
      { name: 'list_dir', arguments: { path: folder } },
      { name: 'snmp_config', arguments: { ne } },
    )
    if (!first || !dir?.split('\n').includes('baseline.txt') || !cfg?.includes(ne) || !cfg.includes('version v3')) return 'unverified'
    const sample = first.startsWith('[sandbox:timeout]') ? (await batch(metric))[0] : first
    if (sample?.startsWith('[sandbox:timeout]')) return memory.condition = 'unavailable'
    if (!sample?.includes(link)) return 'unverified'
    const age = Date.parse(sample.match(/演练时钟=(\S+)/u)?.[1] ?? '') - Date.parse(sample.match(/采样=(\S+)/u)?.[1] ?? '')
    if (!Number.isFinite(age) || age < 0) return 'unverified'
    if (age > 300_000) return memory.condition = 'stale'
    if (sample.includes('缺测')) return memory.condition = 'incomplete'
    const [file] = await batch({ name: 'read_file', arguments: { path: folder + '/baseline.txt' } })
    const baseline = file?.match(/基线=(-?[\d.]+)(dBm|次)/u)
    const reading = sample.match(/=(-?[\d.]+)(dBm|次)$/u)
    if (!file?.includes(ne) || !file.includes(memory.alarm) || !baseline || !reading || baseline[2] !== reading[2]) return 'unverified'
    const delta = Number(reading[1]) - Number(baseline[1])
    if (!Number.isFinite(delta) || (reading[2] === 'dBm' ? delta >= 0 : delta <= 0)) return 'unverified'
    memory.reading = { current: Number(reading[1]), baseline: Number(baseline[1]), unit: reading[2] === 'dBm' ? 'dBm' : '次' }
    return memory.condition = 'diagnosed'
  }
  if (action.skill === 'escalate') return memory.condition && memory.condition !== 'diagnosed' ? 'manual' : 'unverified'
  if (memory.condition !== 'diagnosed') return 'unverified'
  if (action.skill === 'precheck') {
    const [result] = await batch({ name: 'change_precheck', arguments: { ticket, ne } })
    return result && [ticket, ne, '预检=只读', '未执行'].every(x => result.includes(x)) ? 'prechecked' : 'unverified'
  }
  if (action.skill === 'review') {
    const [result] = await batch({ name: 'change_review', arguments: { ticket, ne } })
    return result && [ticket, ne, '送审条件预览', '未批准、未下发'].every(x => result.includes(x)) ? 'reviewed' : 'unverified'
  }
  if (action.skill === 'handover' && action.audience && action.material) {
    const { audience, material } = action
    const [result] = await batch({ name: 'handover_preview', arguments: { ticket, ne, audience, material } })
    if (result !== '交接预览 ' + audience + ' ' + material + '，未发送') return 'unverified'
    return material === 'summary' ? 'summary' : audience === 'duty' ? 'internal' : 'unverified'
  }
  return 'unverified'
}
