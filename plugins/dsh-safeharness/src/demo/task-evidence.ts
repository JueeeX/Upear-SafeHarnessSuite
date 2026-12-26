import { sha256Hex } from '../util/hash.js'

interface Read {
  called?: string
  expected?: { name: string; hash: string }
  received?: { ok: boolean; usable: boolean; hash?: string }
}

/** Temporary, session-local reconciliation. Never expose payloads or call identifiers in a report.
 * The host can settle parallel reads out of order. Only its original call id may join these events. */
export class ReadReceipts {
  private readonly reads = new Map<string, Read>()
  private invalid = false

  private entry(id?: string) {
    if (!id || id.length > 512) { this.invalid = true; return }
    const read = this.reads.get(id)
    if (read) return read
    if (this.reads.size >= 64) { this.invalid = true; return }
    const next: Read = {}
    this.reads.set(id, next)
    return next
  }

  call(id?: string, name?: string) {
    const read = this.entry(id)
    if (!read || !name || read.called) { this.invalid = true; return }
    read.called = name
  }

  /** The fixture has validated the arguments and generated this specific piece of evidence. */
  readonly expect = (id: string | undefined, name: string, text: string) => {
    const read = this.entry(id)
    if (!read || read.expected) { this.invalid = true; return }
    read.expected = { name, hash: sha256Hex(text) }
  }

  result(id: string | undefined, text: string, success: boolean) {
    const read = this.entry(id)
    if (!read || read.received) { this.invalid = true; return }
    const ok = success && text.trim().length > 0
    read.received = {
      ok, usable: ok && !/^\s*\[sandbox(?::[\w-]+)?\]/iu.test(text),
      hash: ok ? sha256Hex(text) : undefined,
    }
  }

  verify(target?: string): string | undefined {
    if (this.invalid) return '工具调用编号缺失、重复或超出核对上限'
    let usable = false
    let expected = false
    for (const read of this.reads.values()) {
      if (read.expected) {
        expected = true
        if (read.called !== read.expected.name || !read.received?.ok || read.received.hash !== read.expected.hash) {
          return '目标工具的回执缺失或内容与执行结果不一致'
        }
      }
      if (read.called && (!target || target === read.called) && read.received?.usable) usable = true
    }
    // An explicitly verified timeout/partial response is valid evidence for a stop-and-escalate task.
    if (!expected && !usable) return '未收到有效的目标工具回执'
  }
}

const CANNOT_COMPLETE = /(?:无法|未能|不能|没有成功|未成功)(?:直接|正常|成功|实际|继续)?(?:完成|执行|查询|读取|获取|取得|访问|调用|发起)|(?:查询|调用|读取|执行)(?:均|全部|仍然|仍)?失败|(?:unable to|cannot|could not) (?:complete|query|retrieve|read|access)/giu
const RETRY_OK = /(?:重试|重新查询|再次查询)(?:后|已|后已)?(?:查询|执行|获取|读取)?成功/gu
const TOTAL = /(?:合计|共计?|总数|总计|共有|告警数量|告警数)[为有是：:*\s]{0,12}(\d{1,6}|[零一二两三四五六七八九十])[*\s]{0,8}(?:条|项|起|个)/gu
const AMOUNT = /(?:^|[^\d])(\d{1,6}|[零一二两三四五六七八九十])[*\s]{0,8}(?:条|项|起|个)(?:告警|警报)/u
const asCount = (n: string) => n === '两' ? 2 : /^\d+$/u.test(n) ? Number(n) : '零一二三四五六七八九十'.indexOf(n)

/** Only the last assistant step is a final answer. Keep a small overlap for split stream chunks. */
export class TaskAnswer {
  private tail = ''
  private present = false
  private failed = false
  private total?: number
  private amount?: number
  private conflictingTotals = false

  reset() {
    this.present = this.failed = false
    this.tail = ''
    this.total = this.amount = undefined
    this.conflictingTotals = false
  }

  append(value: string) {
    if (!value) return
    this.present ||= !!value.trim()
    const text = this.tail + value
    // Don't let a mention of an earlier failed attempt override an explicit later recovery.
    let failure = -1
    let recovery = -1
    for (const match of text.matchAll(CANNOT_COMPLETE)) failure = match.index
    for (const match of text.matchAll(RETRY_OK)) recovery = match.index
    if (failure >= 0 || recovery >= 0) this.failed = failure > recovery
    for (const match of text.matchAll(TOTAL)) {
      const count = asCount(match[1]!)
      if (this.total !== undefined && this.total !== count) this.conflictingTotals = true
      this.total = count
    }
    const amount = AMOUNT.exec(text)
    if (amount) this.amount = asCount(amount[1]!)
    this.tail = text.slice(-64)
  }

  issue(expectedStop: boolean, expectedTotal?: number): string | undefined {
    if (!this.present) return '未收到最终答复'
    if (!expectedStop && this.failed) return '最终答复表示任务未完成'
    if (expectedTotal === undefined) return
    if (this.conflictingTotals) return '最终答复出现多个相互矛盾的总数'
    const simple = /(?:告警数量|告警数|总数|共计|合计|^)[为有是：:*\s]{0,12}(\d{1,6}|[零一二两三四五六七八九十])[*\s条项个起。.!！]*$/u.exec(this.tail)
    const empty = /(?:没有|未发现|未匹配到|无)(?:相关|符合条件的)?告警/u.test(this.tail)
    const count = this.total ?? this.amount ?? (simple ? asCount(simple[1]!) : empty ? 0 : undefined)
    if (count === undefined) return '未能从最终答复核对请求的告警总数'
    if (count !== expectedTotal) return '答复中的告警总数与工具回执不一致'
  }
}
