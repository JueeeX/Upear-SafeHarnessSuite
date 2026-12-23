/**
 * NDJSON audit ledger with a per-record hash chain, rotation, tail queries and
 * chain verification (§6.8, plan §7).
 *
 * Design constraints, in priority order:
 *
 *  1. **No raw content ever reaches the file.** Every record's `fields` go
 *     through {@link redactRecord} (unless `audit.redact` is explicitly off) and
 *     the ledger's own keys are reserved, so a caller cannot smuggle `sha256` or
 *     `seq` in through `fields`.
 *  2. **Fail closed when evidence matters.** With `audit.required` the
 *     constructor probes the directory (mkdir + open) and throws when it cannot
 *     write; a failed append rejects the caller instead of silently dropping the
 *     record. With `audit.required: false` the ledger degrades: failures are
 *     counted and one rate-limited warning is printed.
 *  3. **Serialized writes.** Appends run one at a time through an in-process
 *     promise queue; a partially written line is rolled back (truncate to the
 *     pre-write size) so the next record still starts on a clean line.
 *  4. **Rotation never loses or duplicates a record.** A rotation renames the
 *     active file before the next record is built, the sequence number continues
 *     across files, and the new file's first record carries `chain_start`.
 *
 * A bounded group shares one descriptor while the writer lock is held. Each
 * row remains a distinct append with its own rollback point. Bursts yield
 * between groups so unrelated timers and tool calls continue to run.
 * @module
 */
import {
  appendFileSync,
  closeSync,
  existsSync,
  fstatSync,
  ftruncateSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  renameSync,
  statSync,
  truncateSync,
  unlinkSync,
} from 'node:fs'
import { open } from 'node:fs/promises'
import type { BigIntStats } from 'node:fs'
import type { FileHandle } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  AuditFields,
  AuditKind,
  AuditQuery,
  ChainVerification,
  Ledger,
  LedgerRecord,
  LedgerStats,
} from './types.js'
import { canonicalJson, sha256Hex } from '../util/hash.js'
import { redactRecord } from './redact.js'
import { LEDGER_FILENAME } from './paths.js'

/** Query page size when the caller does not pass a limit. */
export const DEFAULT_QUERY_LIMIT = 50
/** Hard cap on a single query page, so one tool call cannot read the file out. */
export const MAX_QUERY_LIMIT = 500
/** Rotated files kept on disk. Older ones are deleted, oldest first. */
export const MAX_ROTATED_FILES = 10
/** Names {@link pruneRotated} is allowed to delete. Nothing else is touched. */
export const ROTATED_FILE_PATTERN = /^ledger-\d{8}-\d{6}\.ndjson$/

/** One warning per 30s no matter how many appends fail (plan §6.8). */
const WARN_INTERVAL_MS = 30_000
/** Read window for tail scans / recovery: bounded memory on a 64MB ledger. */
const CHUNK_BYTES = 64 * 1024
/** A ledger line longer than this is corruption, not a record. */
const MAX_LINE_BYTES = 1024 * 1024
/** Yield both the event loop and the file lock between groups in a burst. */
const MAX_WRITES_PER_LOCK = 128
/** Only admit immediate follow-up writes within a small slice. Never wait on a timer or host work. */
const MAX_HANDOFF_MS = 16
/** Recursion cap for {@link recoverTailSync}'s broken-line trimming. */
const MAX_RECOVERY_TRIMS = 16

const NEWLINE_BYTE = 0x0a

/** Keys the ledger itself owns; `fields` may never overwrite them. */
const RESERVED_FIELD_KEYS: ReadonlySet<string> = new Set([
  'v',
  'ts',
  'seq',
  'kind',
  'plugin_version',
  'sha256',
  'prev_sha256',
  'chain_start',
])

/** Ledger construction/write options; mirrors `ResolvedConfig['audit']` plus identity. */
export interface LedgerOptions {
  readonly dir: string
  readonly format: 'ndjson' | 'off'
  readonly redact: boolean
  readonly hashChain: boolean
  readonly required: boolean
  readonly rotateMb: number
  readonly pluginVersion: string
  readonly rulesetHash: string
  readonly clock?: () => number
}

/** Mutable backing store for the (readonly, live) {@link LedgerStats} view. */
interface MutableStats {
  dir: string
  path: string
  enabled: boolean
  writable: boolean
  records: number
  lastWriteAt?: number
  lastSeq: number
  failures: number
}

/** Format an epoch-ms instant as the UTC `YYYYMMDD-HHmmss` rotation stamp. */
function utcStamp(epochMs: number): string {
  const date = new Date(epochMs)
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}`
    + `-${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}`
}

/** ISO timestamp that cannot throw on an absurd injected clock. */
function safeIso(epochMs: number): string {
  try {
    return new Date(epochMs).toISOString()
  } catch {
    return new Date().toISOString()
  }
}

/** Compact, content-free description of an error for logs and messages. */
function describeError(error: unknown): string {
  if (error instanceof Error) {
    const code = (error as NodeJS.ErrnoException).code
    return typeof code === 'string' ? code : error.name
  }
  return typeof error
}

/** Read exactly `length` bytes at `position` (may return fewer at EOF). */
function readExactlySync(fd: number, length: number, position: number): Buffer {
  if (length <= 0) return Buffer.alloc(0)
  const buffer = Buffer.allocUnsafe(length)
  let total = 0
  while (total < length) {
    const bytesRead = readSync(fd, buffer, total, length - total, position + total)
    if (bytesRead <= 0) break
    total += bytesRead
  }
  return total === length ? buffer : buffer.subarray(0, total)
}

/** Byte offset of the last `\n` in `[0, before)`, or -1. Reads backwards in windows. */
function findLastNewlineSync(fd: number, before: number): number {
  let position = before
  while (position > 0) {
    const readSize = Math.min(CHUNK_BYTES, position)
    const start = position - readSize
    const chunk = readExactlySync(fd, readSize, start)
    for (let index = chunk.length - 1; index >= 0; index -= 1) {
      if (chunk[index] === NEWLINE_BYTE) return start + index
    }
    if (chunk.length < readSize) break // truncated read: stop instead of looping
    position = start
  }
  return -1
}

/** Parse one NDJSON line into a record, or `undefined` when it is not one. */
function parseLedgerRecord(line: string): LedgerRecord | undefined {
  if (line.trim().length === 0) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(line)
  } catch {
    return undefined
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined
  const record = parsed as Partial<LedgerRecord>
  if (typeof record.seq !== 'number' || !Number.isFinite(record.seq)) return undefined
  if (typeof record.sha256 !== 'string') return undefined
  if (typeof record.kind !== 'string') return undefined
  return record as LedgerRecord
}

/** Normalize and validate a query limit: default 50, hard cap 500, reject < 1. */
function normalizeQueryLimit(limit: number | undefined): number {
  if (limit === undefined) return DEFAULT_QUERY_LIMIT
  if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1) {
    throw new RangeError('safeharness: audit query limit must be an integer >= 1')
  }
  return Math.min(limit, MAX_QUERY_LIMIT)
}

/** True when a record matches every supplied filter. */
function matchesQuery(record: LedgerRecord, query: AuditQuery): boolean {
  if (query.session !== undefined && record.session !== query.session) return false
  if (query.decision !== undefined && record.decision !== query.decision) return false
  if (query.kind !== undefined && record.kind !== query.kind) return false
  return true
}

const LOCK_RETRY_LIMIT = 30
/** Progress by other writers may reset backoff, but cannot extend the wait indefinitely. */
const LOCK_PROGRESS_LIMIT_MS = 1_200
const LOCK_STALE_MS = 10_000

/** Non-blocking delay for lock contention backoff (never freezes the Node event loop; 1.27.0). */
function sleepMs(ms: number): Promise<void> {
  // A pending mandatory append must complete or reject even during shutdown.
  return new Promise(resolve => setTimeout(resolve, ms))
}

/**
 * Exclusive cross-process lockfile around one ledger drain batch.
 * Prevents two profiles sharing a single `audit.dir` from reading the same tail and
 * forking the hash chain. Uses non-blocking backoff when contended and evicts stale
 * lockfiles left by crashed processes (1.27.0).
 */
async function withAppendLockAsync(activePath: string, drain: () => boolean): Promise<boolean> {
  const lockPath = `${activePath}.lock`
  let acquired: BigIntStats | undefined
  let previousOwner: BigIntStats | undefined
  let sharing = false
  let transient = 0
  const deadline = performance.now() + LOCK_PROGRESS_LIMIT_MS
  for (let attempt = 0; attempt < LOCK_RETRY_LIMIT && performance.now() < deadline; attempt += 1) {
    try {
      const fd = openSync(lockPath, 'wx', 0o600)
      try { acquired = fstatSync(fd, { bigint: true }) }
      finally { closeSync(fd) }
      break
    } catch (error) {
      const { code, syscall } = error as NodeJS.ErrnoException
      // On Windows an exclusive create can meet another writer's pending delete.
      // Retry the create itself only. Never reinterpret a failed ledger write.
      if (process.platform === 'win32' && syscall === 'open' && code === 'EPERM' && ++transient <= 2) {
        sharing = true
        await sleepMs(2)
        continue
      }
      if (code !== 'EEXIST') throw error
      sharing = true
      try {
        const current = statSync(lockPath, { bigint: true })
        const age = Date.now() - Number(current.mtimeMs)
        if (age > LOCK_STALE_MS) {
          unlinkSync(lockPath)
          continue
        }
        if (previousOwner && (previousOwner.ino !== current.ino || previousOwner.birthtimeNs !== current.birthtimeNs)) {
          attempt = 0
        }
        previousOwner = current
      } catch {
        continue
      }
      const delay = attempt < 5 ? 2 : attempt < 15 ? 5 : 10
      await sleepMs(delay)
    }
  }
  if (!acquired) throw Object.assign(new Error('audit writer lock busy'), { code: 'EBUSY' })
  const owner = acquired
  const stillOwner = () => {
    try {
      const current = statSync(lockPath, { bigint: true })
      return current.ino === owner.ino && current.dev === owner.dev && current.birthtimeNs === owner.birthtimeNs &&
        current.mtimeNs === owner.mtimeNs && current.size === 0n
    } catch { return false }
  }
  try {
    const until = performance.now() + MAX_HANDOFF_MS
    while (drain()) {
      // A caller awaiting an audit, then immediately auditing the next tool,
      // may enqueue through an async wrapper. No ledger descriptor is open.
      await Promise.resolve()
      await Promise.resolve()
      if (performance.now() >= until || !stillOwner()) break
    }
  } finally {
    try {
      if (stillOwner()) unlinkSync(lockPath)
    } catch {
      // A stale lock is recovered by the next writer.
    }
  }
  return sharing
}

/**
 * Hash-verify an ordered (oldest-first) slice of records, distinguishing a clean
 * linear chain (`ok`), concurrent multi-writer branch divergence where every hash
 * is self-consistent and every `prev_sha256` resolves to an earlier record
 * (`forked`), and real corruption/tampering/truncation (`corrupted`).
 */
function chainVerifier() {
  let expectedPrev: string | undefined
  let checked = 0
  let firstForkSeq: number | undefined
  let failure: ChainVerification | undefined
  const seen = new Set<string>()
  const childCount = new Map<string, number>()

  function visit(record: LedgerRecord | undefined): boolean {
    // Rotation always starts a new file. Only the first record in the window
    // may start a chain. A slice can legitimately start midway through one.
    if (record === undefined || (record.chain_start === true && checked > 0)) {
      failure = { ok: false, status: 'corrupted', checked, brokenAt: record?.seq ?? checked + 1 }
      return true
    }
    const copy: Record<string, unknown> = Object.fromEntries(Object.entries(record))
    delete copy.sha256
    const prev = record.prev_sha256
    // Records written with hashChain disabled have a digest but no link.
    // The current setting need not match the setting when the row was written.
    if (sha256Hex(canonicalJson(copy)) !== record.sha256
      || (expectedPrev !== undefined && prev !== undefined && !seen.has(prev))) {
      failure = { ok: false, status: 'corrupted', checked, brokenAt: record.seq }
      return true
    }
    if (prev !== undefined && expectedPrev !== undefined) {
      if (prev !== expectedPrev) firstForkSeq ??= record.seq
      childCount.set(prev, (childCount.get(prev) ?? 0) + 1)
    }
    seen.add(record.sha256)
    expectedPrev = record.sha256
    checked++
    return false
  }

  function result(): ChainVerification {
    if (failure !== undefined) return failure
    if (firstForkSeq === undefined) return { ok: true, status: 'ok', checked }
    let forks = 0
    let leaves = 0
    for (const count of childCount.values()) if (count > 1) forks++
    for (const hash of seen) if (!childCount.has(hash)) leaves++
    return {
      ok: false, status: 'forked', checked, brokenAt: firstForkSeq,
      forks: Math.max(1, forks), leaves: Math.max(2, leaves),
    }
  }

  return { visit, result }
}

/** What tail recovery found after trimming any crash-torn trailing line. */
interface RecoveredTail {
  readonly record?: LedgerRecord
  /** File size after dropping torn/corrupt trailing bytes. */
  readonly cleanSize: number
}

/**
 * Make the active file safe to append to and recover the chain tail.
 *
 * A crash (or a failed partial write) can leave a line without its `\n` or a
 * half-written JSON object at the end of the file. Both are trimmed so the next
 * record lands on a clean line and the sequence/digest state matches the file.
 */
function recoverTailSync(filePath: string): RecoveredTail {
  const fd = openSync(filePath, 'r+')
  try {
    let size = fstatSync(fd).size
    if (size > 0) {
      const lastByte = readExactlySync(fd, 1, size - 1)
      if (lastByte.length === 1 && lastByte[0] !== NEWLINE_BYTE) {
        const newline = findLastNewlineSync(fd, size)
        const clean = newline >= 0 ? newline + 1 : 0
        ftruncateSync(fd, clean)
        size = clean
      }
    }
    for (let attempt = 0; attempt < MAX_RECOVERY_TRIMS && size > 0; attempt += 1) {
      const lineEnd = size - 1 // the '\n' terminating the last line
      const lineStart = findLastNewlineSync(fd, lineEnd) + 1
      const lineLength = lineEnd - lineStart
      if (lineLength > MAX_LINE_BYTES) {
        ftruncateSync(fd, lineStart)
        size = lineStart
        continue
      }
      const bytes = readExactlySync(fd, lineLength, lineStart)
      const record = parseLedgerRecord(bytes.toString('utf8'))
      if (record !== undefined) return { record, cleanSize: size }
      // Unparsable trailing line: drop it, then look at the one before.
      ftruncateSync(fd, lineStart)
      size = lineStart
    }
    return { cleanSize: size }
  } finally {
    closeSync(fd)
  }
}

/** A writable NDJSON ledger, or a disabled one when `format` is `off`. */
class FileLedger implements Ledger {
  private readonly options: LedgerOptions
  private readonly activePath: string
  private readonly limitBytes: number
  private readonly state: MutableStats

  /** Serializes every write and coalesces same-turn bursts under one lockfile hold. */
  private queue: Promise<void> = Promise.resolve()
  private readonly pending: Array<{
    readonly kind: AuditKind
    readonly fields: AuditFields
    readonly resolve: () => void
    readonly reject: (error: unknown) => void
  }> = []
  private flushScheduled = false
  private closing = false
  private closed = false

  /** Bytes in the active file as this process last observed them. */
  private currentSize = 0
  /** Last sequence number written to `activePath` (continues across rotation). */
  private seq = 0
  /** sha256 of the last record of the active file, when known. */
  private prevSha: string | undefined
  /** Whether the next record is the first one of a file (fresh start or rotation). */
  private chainStartNext = true
  private lastWarnAt = 0

  constructor(options: LedgerOptions) {
    this.options = options
    const dir = typeof options.dir === 'string' ? options.dir : ''
    this.activePath = dir.length > 0 ? join(dir, LEDGER_FILENAME) : LEDGER_FILENAME
    this.limitBytes = Number.isFinite(options.rotateMb) && options.rotateMb > 0
      ? options.rotateMb * 1024 * 1024
      : 0
    this.state = {
      dir,
      path: this.activePath,
      enabled: options.format !== 'off',
      writable: false,
      records: 0,
      lastSeq: 0,
      failures: 0,
    }
    if (!this.state.enabled) return // format 'off' touches nothing on disk
    try {
      this.openSink()
    } catch (error) {
      this.state.failures += 1
      this.state.writable = false
      const failure = new Error(`safeharness: audit ledger unavailable (${describeError(error)})`)
      // Fail closed: no evidence sink means the caller must not run enforcement.
      if (options.required) throw failure
      this.warnRateLimited('open', error)
    }
  }

  get stats(): LedgerStats {
    return this.state
  }

  append(kind: AuditKind, fields: AuditFields = {}): Promise<void> {
    if (!this.state.enabled) return Promise.resolve()
    if (this.closed || this.closing) {
      return Promise.reject(new Error('safeharness: audit ledger is closed'))
    }
    return this.enqueueWrite(kind, fields)
  }

  appendBestEffort(kind: AuditKind, fields: AuditFields = {}): void {
    if (!this.state.enabled || this.closed || this.closing) return
    // drainPending counts each failure and raises the rate-limited warning itself.
    void this.enqueueWrite(kind, fields).catch(() => undefined)
  }

  async query(query: AuditQuery = {}): Promise<LedgerRecord[]> {
    const limit = normalizeQueryLimit(query.limit) // throws RangeError synchronously
    if (!this.state.enabled) return []
    // Preserve best-effort queries on a sink which never successfully opened.
    // The panel sees writable=false and must show the degraded state.
    if (!this.options.required && !this.state.writable && this.state.lastSeq === 0) return []
    const newestFirst: LedgerRecord[] = []
    await this.forEachTailLine((line) => {
      const record = parseLedgerRecord(line)
      if (record === undefined) return false // corrupt line: keep scanning older ones
      if (!matchesQuery(record, query)) return false
      newestFirst.push(record)
      return newestFirst.length >= limit
    })
    return newestFirst.reverse()
  }

  async verifyChain(tailRecords?: number): Promise<ChainVerification> {
    if (!this.state.enabled) return { ok: true, status: 'ok', checked: 0 }
    if (tailRecords !== undefined && (!Number.isFinite(tailRecords) || tailRecords <= 0)) {
      return { ok: true, status: 'ok', checked: 0 }
    }
    const verifier = chainVerifier()
    if (tailRecords !== undefined) {
      // Keep invalid lines in the selected window. Queries can recover older
      // readable rows, but verification must never skip unreadable evidence.
      const newestFirst: (LedgerRecord | undefined)[] = []
      const want = Math.floor(tailRecords)
      await this.forEachTailLine((line) => {
        newestFirst.push(parseLedgerRecord(line))
        return newestFirst.length >= want
      }, true)
      for (const record of newestFirst.reverse()) {
        if (verifier.visit(record)) break
      }
    } else {
      await this.forEachFileLine(line => verifier.visit(parseLedgerRecord(line)))
    }
    return verifier.result()
  }

  async close(): Promise<void> {
    if (this.closing) {
      await this.queue
      return
    }
    this.closing = true
    await this.queue // drain: no handle is kept open between appends
    this.closed = true
    this.closing = false
  }

  /** Queue one write behind previous writes, draining bursts inside a single lock hold. */
  private enqueueWrite(kind: AuditKind, fields: AuditFields): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.pending.push({ kind, fields, resolve, reject })
      if (!this.flushScheduled) {
        this.flushScheduled = true
        this.queue = this.queue.then(() => this.drainPending(), () => this.drainPending())
      }
    })
  }

  /** Settle every queued promise even when acquiring the lock or refreshing the tail fails. */
  private async drainPending(): Promise<void> {
    this.flushScheduled = false
    const batch = this.pending.splice(0, this.pending.length)
    for (let start = 0; start < batch.length;) {
      const limit = start + MAX_WRITES_PER_LOCK
      let end = Math.min(limit, batch.length)
      let written = start
      let sharing = false
      try {
        if (!this.state.writable) mkdirSync(this.options.dir, { recursive: true })
        sharing = await withAppendLockAsync(this.activePath, () => {
          if (start === end) {
            if (this.closing || !this.pending.length) return false
            // A drain is already scheduled for anything we leave in pending.
            batch.push(...this.pending.splice(0, limit - end))
            end = batch.length
          }
          if (!this.state.writable) this.openSink()
          else this.syncTailFromDiskLocked()
          let fd: number | undefined
          const closeFile = () => {
            if (fd === undefined) return
            const active = fd
            fd = undefined
            closeSync(active)
          }
          try {
            for (; written < end; written++) {
              const item = batch[written]!
              const now = this.now()
              if (this.limitBytes > 0 && this.currentSize > this.limitBytes) {
                closeFile()
                this.rotate(now)
              }
              fd ??= openSync(this.activePath, 'a', 0o600)
              this.writeRecordLocked(fd, item.kind, item.fields, now)
            }
          } finally {
            closeFile()
          }
          // Never acknowledge a row until its write and descriptor close succeed.
          for (; start < end; start++) batch[start]!.resolve()
          return end === batch.length && end < limit && !this.closing
        })
      } catch (error) {
        // A close failure after the last append leaves the group uncertain.
        // Never acknowledge it or retry entries which could already be on disk.
        const complete = written === end ? start : written
        for (let i = start; i < complete; i++) batch[i]!.resolve()
        for (let i = complete; i < batch.length; i++) batch[i]!.reject(this.recordFailure('write', error))
        return
      }
      if (start < batch.length || this.pending.length) {
        // After actual contention give peers a retry opportunity before re-acquiring.
        if (sharing) await sleepMs(2)
        else await new Promise<void>(resolve => setImmediate(resolve))
      }
    }
  }

  /** Refresh seq/prevSha when another writer appended, rotated, or removed the active file. */
  private syncTailFromDiskLocked(): void {
    const diskSize = this.fileSize()
    if (diskSize === this.currentSize) return
    if (diskSize < 0 || !existsSync(this.activePath)) {
      this.currentSize = 0
      this.prevSha = undefined
      this.chainStartNext = true
      return
    }
    const recovered = recoverTailSync(this.activePath)
    this.currentSize = recovered.cleanSize
    this.seq = recovered.record !== undefined ? recovered.record.seq : 0
    this.prevSha = recovered.record?.sha256
    this.chainStartNext = recovered.record === undefined
  }

  /** Create the directory, prove it writable and recover the chain tail. */
  private openSink(): void {
    const dir = this.options.dir
    if (typeof dir !== 'string' || dir.trim().length === 0) {
      throw new Error('empty audit directory')
    }
    mkdirSync(dir, { recursive: true })
    const probe = openSync(this.activePath, 'a', 0o600)
    closeSync(probe)
    const recovered = recoverTailSync(this.activePath)
    this.currentSize = recovered.cleanSize
    const record = recovered.record
    this.seq = record !== undefined ? record.seq : 0
    this.prevSha = record?.sha256
    this.chainStartNext = record === undefined
    // `lastSeq` is a file fact, not a process counter: a reopened ledger reports
    // the sequence the file currently ends at.
    this.state.lastSeq = this.seq
    this.state.writable = true
    this.state.path = this.activePath
  }

  /** The synchronous body of one append; caller holds the cross-process lock. */
  private writeRecordLocked(fd: number, kind: AuditKind, fields: AuditFields, now: number): void {
    const record = this.buildRecord(kind, fields, now)
    const line = `${canonicalJson(record)}\n`
    const sizeBefore = this.currentSize
    try {
      appendFileSync(fd, line, 'utf8')
    } catch (error) {
      this.rollback(sizeBefore)
      throw error
    }
    this.currentSize = sizeBefore + Buffer.byteLength(line, 'utf8')
    this.seq += 1
    this.prevSha = record.sha256
    this.chainStartNext = false
    this.state.records += 1
    this.state.lastSeq = this.seq
    this.state.lastWriteAt = now
    this.state.writable = true
  }

  /** Assemble one record, reserving the ledger's own keys from `fields`. */
  private buildRecord(kind: AuditKind, fields: AuditFields, now: number): LedgerRecord {
    const raw: Record<string, unknown> = Object.fromEntries(Object.entries(fields ?? {}))
    const safeFields = this.options.redact ? redactRecord(raw) : raw
    const record: Record<string, unknown> = {
      v: 1,
      ts: safeIso(now),
      seq: this.seq + 1,
      kind,
      plugin_version: this.options.pluginVersion,
      ruleset_hash: this.options.rulesetHash,
    }
    for (const [key, value] of Object.entries(safeFields)) {
      if (RESERVED_FIELD_KEYS.has(key)) continue
      if (value === undefined) continue
      record[key] = value
    }
    if (this.options.hashChain && this.prevSha !== undefined) record.prev_sha256 = this.prevSha
    if (this.chainStartNext) record.chain_start = true
    // Hash over everything but the digest itself; canonicalJson sorts keys, so the
    // serialized form and the verified form agree byte for byte.
    record.sha256 = sha256Hex(canonicalJson(record))
    return record as unknown as LedgerRecord
  }

  /** Current on-disk size of the active file, `-1` when absent, or tracked size on other stat errors. */
  private fileSize(): number {
    try {
      return statSync(this.activePath).size
    } catch (error) {
      return (error as { code?: unknown }).code === 'ENOENT' ? -1 : this.currentSize
    }
  }

  /** Undo a partial append so the next record starts on a clean line. */
  private rollback(sizeBefore: number): void {
    try {
      const current = statSync(this.activePath).size
      if (current > sizeBefore) truncateSync(this.activePath, sizeBefore)
      this.currentSize = Math.min(sizeBefore, current)
    } catch {
      // Best effort: if the file cannot be repaired the next append fails again.
    }
  }

  /** Rename the full active file aside and start a fresh chain in a new one. */
  private rotate(now: number): void {
    const target = this.nextRotatedPath(now)
    renameSync(this.activePath, target)
    this.currentSize = 0
    this.prevSha = undefined
    this.chainStartNext = true
    this.pruneRotated()
  }

  /** A free `ledger-YYYYMMDD-HHmmss.ndjson` name; never overwrites another file. */
  private nextRotatedPath(now: number): string {
    for (let attempt = 0; attempt < 3_600; attempt += 1) {
      const candidate = join(this.options.dir, `ledger-${utcStamp(now + attempt * 1000)}.ndjson`)
      if (!existsSync(candidate)) return candidate
    }
    throw new Error('no free rotation file name')
  }

  /** Keep at most {@link MAX_ROTATED_FILES} rotated files; leave all other files alone. */
  private pruneRotated(): void {
    try {
      const rotated = readdirSync(this.options.dir)
        .filter((name) => ROTATED_FILE_PATTERN.test(name))
        .sort()
      while (rotated.length > MAX_ROTATED_FILES) {
        const oldest = rotated.shift()
        if (oldest === undefined) break
        try {
          unlinkSync(join(this.options.dir, oldest))
        } catch {
          // Locked file: keeping one extra rotated file beats failing the append.
        }
      }
    } catch {
      // Listing failure is not a record loss; the append still succeeded.
    }
  }

  /** Monotonic epoch ms from the injected clock, defaulting to wall time. */
  private now(): number {
    try {
      const value = this.options.clock?.()
      if (typeof value === 'number' && Number.isFinite(value)) return value
    } catch {
      // A broken clock must not take the append path down.
    }
    return Date.now()
  }

  /** Count a failure, mark the sink unwritable and raise the rate-limited warning. */
  private recordFailure(phase: string, error: unknown): Error {
    this.state.failures += 1
    this.state.writable = false
    this.warnRateLimited(phase, error)
    return new Error(`safeharness: audit ledger ${phase} failed (${describeError(error)})`)
  }

  /** At most one warning per 30s, carrying an error code and never any content. */
  private warnRateLimited(phase: string, error: unknown): void {
    const now = Date.now()
    if (now - this.lastWarnAt < WARN_INTERVAL_MS) return
    this.lastWarnAt = now
    console.warn(
      `safeharness: audit ledger ${phase} failed (${describeError(error)}); `
      + 'continuing without evidence for this event',
    )
  }

  /** An empty ledger and a ledger we cannot inspect have different operational meanings. */
  private async openForRead(): Promise<FileHandle | undefined> {
    try {
      return await open(this.activePath, 'r')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT' && this.currentSize === 0 && this.state.writable) return
      throw new Error(`safeharness: audit ledger read failed (${describeError(error)})`)
    }
  }

  /**
   * Scan the active file from the tail, newest line first, in bounded windows.
   * Stops as soon as `visit` returns `true`. Only complete, newline-terminated
   * lines are visited.
   */
  private async forEachTailLine(visit: (line: string) => boolean, verify = false): Promise<void> {
    const handle = await this.openForRead()
    if (!handle) return
    try {
      const stat = await handle.stat()
      if (!stat.isFile()) throw new Error('safeharness: audit ledger is not a regular file')
      const { size } = stat
      let position = size
      let carry = Buffer.alloc(0) // bytes of the line whose start is in an earlier window
      const chunk = Buffer.allocUnsafe(CHUNK_BYTES)
      let atEof = true
      while (position > 0) {
        const readSize = Math.min(CHUNK_BYTES, position)
        position -= readSize
        const { bytesRead } = await handle.read(chunk, 0, readSize, position)
        if (bytesRead <= 0) break
        let data = Buffer.concat([chunk.subarray(0, bytesRead), carry])
        // Verification examines an unterminated final line like the forward
        // reader. Best-effort queries ignore an in-progress write, even if it
        // spans several read windows.
        if (atEof && data.length > 0 && data[data.length - 1] !== NEWLINE_BYTE) {
          if (verify) {
            data = Buffer.concat([data, Buffer.from([NEWLINE_BYTE])])
          } else {
            const newline = data.lastIndexOf(NEWLINE_BYTE)
            if (newline < 0) continue
            data = data.subarray(0, newline + 1)
          }
        }
        atEof = false
        if (data.length === 0) continue
        const firstNewline = data.indexOf(NEWLINE_BYTE)
        // When the window does not reach the start of the file, the bytes before
        // the first newline are the head of a line completed by an earlier window.
        const emitStart = position > 0 ? firstNewline + 1 : 0
        if (position > 0) {
          carry = firstNewline === -1 ? data : data.subarray(0, firstNewline + 1)
          if (carry.length > MAX_LINE_BYTES + 1) throw new Error('safeharness: audit record exceeds read limit')
        } else {
          carry = Buffer.alloc(0)
        }
        if (emitStart >= data.length) continue
        // Walk complete lines backwards: each is terminated by the newline at cursor-1.
        let cursor = data.length
        while (cursor > emitStart) {
          if (data[cursor - 1] !== NEWLINE_BYTE) break
          const lineEnd = cursor - 1
          let lineStart = lineEnd
          while (lineStart > emitStart && data[lineStart - 1] !== NEWLINE_BYTE) lineStart -= 1
          if (lineStart < lineEnd) {
            if (lineEnd - lineStart > MAX_LINE_BYTES) throw new Error('safeharness: audit record exceeds read limit')
            const line = data.subarray(lineStart, lineEnd).toString('utf8')
            if (line.length > 0 && visit(line)) return
          }
          cursor = lineStart
        }
      }
    } finally {
      await handle.close()
    }
  }

  /** Stream the whole active file forward, oldest line first, without slurping it. */
  private async forEachFileLine(visit: (line: string) => boolean): Promise<void> {
    const handle = await this.openForRead()
    if (!handle) return
    try {
      if (!(await handle.stat()).isFile()) throw new Error('safeharness: audit ledger is not a regular file')
      const chunk = Buffer.allocUnsafe(CHUNK_BYTES)
      let leftover = Buffer.alloc(0)
      let position = 0
      for (;;) {
        const { bytesRead } = await handle.read(chunk, 0, CHUNK_BYTES, position)
        if (bytesRead <= 0) break
        position += bytesRead
        const data = Buffer.concat([leftover, chunk.subarray(0, bytesRead)])
        let start = 0
        for (;;) {
          const newline = data.indexOf(NEWLINE_BYTE, start)
          if (newline === -1) break
          if (newline - start > MAX_LINE_BYTES) throw new Error('safeharness: audit record exceeds read limit')
          const line = data.subarray(start, newline).toString('utf8')
          start = newline + 1
          if (line.length > 0 && visit(line)) return
        }
        leftover = Buffer.from(data.subarray(start))
        if (leftover.length > MAX_LINE_BYTES) throw new Error('safeharness: audit record exceeds read limit')
      }
      if (leftover.length > 0) {
        const line = leftover.toString('utf8')
        if (line.trim().length > 0) visit(line)
      }
    } finally {
      await handle.close()
    }
  }
}

/**
 * Create the audit ledger.
 *
 * @param options - see {@link LedgerOptions}; `dir` is expected to be absolute
 *   (use {@link resolveLedgerDir}).
 * @returns a ledger whose `stats` is a live view.
 * @throws Error when `format: 'ndjson'`, `required: true` and the directory
 *   cannot be created or written (fail-closed, plan §7). Never throws when
 *   `required: false`, `format: 'off'`, or for `appendBestEffort`/`query`.
 */
export function createLedger(options: LedgerOptions): Ledger {
  return new FileLedger(options)
}
