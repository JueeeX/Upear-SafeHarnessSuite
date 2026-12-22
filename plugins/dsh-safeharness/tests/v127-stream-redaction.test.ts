/**
 * v1.27.0 regressions: streaming sliding-window credential redaction,
 * reasoning-delta kind preservation, enforce-buffer degraded & reasoning redaction,
 * and extended credential detectors (AWS, GitHub, Slack, DB URI).
 */
import { describe, expect, it } from 'vitest'
import type { StreamChunk } from '@deepseek-ai/dsh-llm'
import {
  CREDENTIAL_REDACTION,
  redactCredentialValues,
  redactCredentialWindow,
  scanCredentialLeaks,
} from '../src/engine/tool.js'
import { installLlmHook, REDACT_TAIL_CHARS } from '../src/hooks/llm.js'
import { createFakeHost, flushLedger, readLedger } from './helpers/fake-host.js'

const OPENAI_SECRET = ['sk', 'liveSecretToken9876543210abcdef'].join('-')
const AWS_SECRET = ['AKIA', 'IOSFODNN7EXAMPLE'].join('')
const GITHUB_SECRET = ['ghp', '1234567890abcdefghijklmnopqrstuvwxyzABCD'].join('_')
const SLACK_SECRET = ['xoxb', '123456789012', 'abcdefghijklmnopQRSTUV'].join('-')
const DB_URI_SECRET = 'postgres://svc_admin:Sup3rS3cr3tP4ss!@db.prod.internal:5432/billing'

function chunkText(text: string, step = 3): StreamChunk[] {
  const chunks: StreamChunk[] = [{ type: 'block-start', index: 0, blockType: 'text' }]
  for (let i = 0; i < text.length; i += step) {
    chunks.push({ type: 'text-delta', index: 0, text: text.slice(i, i + step) })
  }
  chunks.push({ type: 'block-end', index: 0, block: { type: 'text', text } })
  chunks.push({ type: 'finish', reason: { kind: 'stop' } })
  return chunks
}

async function collect(stream: AsyncIterable<StreamChunk>): Promise<StreamChunk[]> {
  const out: StreamChunk[] = []
  for await (const chunk of stream) out.push(chunk)
  return out
}

function joinedText(chunks: readonly StreamChunk[]): string {
  return chunks
    .filter((c): c is Extract<StreamChunk, { type: 'text-delta' }> => c.type === 'text-delta')
    .map((c) => c.text)
    .join('')
}

function joinedReasoning(chunks: readonly StreamChunk[]): string {
  return chunks
    .filter((c): c is Extract<StreamChunk, { type: 'reasoning-delta' }> => c.type === 'reasoning-delta')
    .map((c) => c.text)
    .join('')
}

describe('v1.27.0 extended credential patterns & benign placeholders', () => {
  it('detects and redacts AWS, GitHub, Slack and DB URI secrets', () => {
    const sample = [
      `aws=${AWS_SECRET}`,
      `gh=${GITHUB_SECRET}`,
      `slack=${SLACK_SECRET}`,
      `dsn=${DB_URI_SECRET}`,
    ].join('\n')
    const scan = scanCredentialLeaks(sample)
    expect(scan.ruleIds).toEqual(expect.arrayContaining([
      'credential_aws_key',
      'credential_github_token',
      'credential_slack_token',
      'credential_db_uri',
    ]))
    const redacted = redactCredentialValues(sample)
    expect(redacted.count).toBeGreaterThanOrEqual(4)
    expect(redacted.text).not.toContain(AWS_SECRET)
    expect(redacted.text).not.toContain(GITHUB_SECRET)
    expect(redacted.text).not.toContain(SLACK_SECRET)
    expect(redacted.text).not.toContain('Sup3rS3cr3tP4ss!')
    expect(redacted.text).toContain(CREDENTIAL_REDACTION)
  })

  it('does not flag benign env-var placeholders in DB URIs or assignments', () => {
    const benign = [
      'DATABASE_URL=postgres://app:${DB_PASSWORD}@localhost:5432/app',
      'REDIS_URL=redis://user:<replace_me>@127.0.0.1:6379/0',
      'Authorization: Bearer $API_TOKEN',
      'API_KEY=your_api_key_here',
    ].join('\n')
    expect(scanCredentialLeaks(benign).ruleIds).toEqual([])
    expect(redactCredentialValues(benign)).toEqual({ text: benign, count: 0 })
  })
})

describe('v1.27.0 sliding-window streaming credential redaction (P0 fix)', () => {
  it('keeps the same incremental redaction contract after a small buffer falls back to streaming', async () => {
    const { host, runtime } = createFakeHost({
      config: { preset: 'balanced', output: { mode: 'enforce-buffer', bufferMaxChars: 5, bufferOverflow: 'warn' } },
    })
    installLlmHook(host.ctx as never, runtime)
    const sample = `Report key: ${OPENAI_SECRET} end of line`
    const out = await collect(host.emitStream('llm/stream', { sessionId: 's-short' }, async function* () {
      for (const chunk of chunkText(sample, 1)) yield chunk
    }))
    const expected = redactCredentialValues(sample)
    expect(expected.count).toBe(1)
    expect(joinedText(out)).toBe(expected.text)
    expect(out.find(c => c.type === 'block-end')).toMatchObject({ block: { text: expected.text } })
    expect(JSON.stringify(out)).not.toContain(OPENAI_SECRET)
  })

  it('redacts secrets in long replies (>1000 chars) split into 3-char chunks', async () => {
    const { host, runtime } = createFakeHost({ config: { preset: 'balanced', output: { mode: 'warn' } } })
    installLlmHook(host.ctx as never, runtime)
    const prefix = 'Here is the diagnostic summary: '.repeat(12)
    const suffix = ' Trailing operational notes that exceed the tail window easily.'.repeat(14)
    const payload = `${prefix}token=${OPENAI_SECRET} and aws=${AWS_SECRET} and gh=${GITHUB_SECRET} and dsn=${DB_URI_SECRET}.${suffix}`

    const out = await collect(host.emitStream('llm/stream', { sessionId: 's-long' }, async function* () {
      for (const chunk of chunkText(payload, 3)) yield chunk
    }))
    const visible = joinedText(out)
    expect(visible).not.toContain(OPENAI_SECRET)
    expect(visible).not.toContain(AWS_SECRET)
    expect(visible).not.toContain(GITHUB_SECRET)
    expect(visible).not.toContain('Sup3rS3cr3tP4ss!')
    expect(visible).toContain(CREDENTIAL_REDACTION)
    expect(visible).toContain('Trailing operational notes')

    await flushLedger(runtime)
    const reviewed = (await readLedger(runtime)).find((r) => r.kind === 'output_reviewed')
    expect(reviewed?.labels?.['redacted']).toBe('credential')
    expect(Number(reviewed?.labels?.['redacted_count'])).toBeGreaterThanOrEqual(4)
  })

  it('holds right-edge growing credentials intact until terminated', () => {
    const pad = 'word '.repeat(Math.ceil((REDACT_TAIL_CHARS * 2 - 12) / 5))
    const growing = `${pad}sk-1234567890abcdef`
    const step1 = redactCredentialWindow(growing, REDACT_TAIL_CHARS)
    expect(step1.emitText).not.toContain('sk-1234567890')
    expect(step1.remaining).toContain('sk-1234567890abcdef')
    // Append rest of token + trailing text beyond edge guard.
    const step2 = redactCredentialWindow(`${step1.remaining}GHIJKLMN${' end'.repeat(80)}`, REDACT_TAIL_CHARS)
    expect(step2.emitText).not.toContain('1234567890abcdef')
    expect(step2.emitText).not.toContain('GHIJKLMN')
    expect(step2.emitText).toContain(`sk-${CREDENTIAL_REDACTION}`)
  })

  it('keeps reasoning-delta without block-start as reasoning-delta (never leaks into text-delta)', async () => {
    const { host, runtime } = createFakeHost({ config: { preset: 'balanced', output: { mode: 'warn', reasoningRedact: true } } })
    installLlmHook(host.ctx as never, runtime)
    const out = await collect(host.emitStream('llm/stream', { sessionId: 's-reason' }, async function* () {
      // Deliberately omit `block-start` for reasoning block 0.
      yield { type: 'reasoning-delta', index: 0, text: `Thinking about key ${OPENAI_SECRET} internally.` }
      yield { type: 'block-start', index: 1, blockType: 'text' }
      yield { type: 'text-delta', index: 1, text: 'Final safe answer.' }
      yield { type: 'block-end', index: 1, block: { type: 'text', text: 'Final safe answer.' } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }))
    expect(joinedText(out)).toBe('Final safe answer.')
    expect(joinedReasoning(out)).toContain('Thinking about key')
    expect(joinedReasoning(out)).not.toContain(OPENAI_SECRET)
    expect(joinedReasoning(out)).toContain(CREDENTIAL_REDACTION)
  })

  it('redacts credentials when enforce-buffer degrades on max_chars', async () => {
    const { host, runtime } = createFakeHost({
      config: {
        preset: 'balanced',
        output: { mode: 'enforce-buffer', bufferMaxChars: 120 },
      },
    })
    installLlmHook(host.ctx as never, runtime)
    const payload = `Start ${OPENAI_SECRET} ${'padding '.repeat(40)} tail ${AWS_SECRET} end.`
    const out = await collect(host.emitStream('llm/stream', { sessionId: 's-degrade' }, async function* () {
      for (const chunk of chunkText(payload, 5)) yield chunk
    }))
    const visible = joinedText(out)
    expect(visible).not.toContain(OPENAI_SECRET)
    expect(visible).not.toContain(AWS_SECRET)
    expect(visible).toContain(CREDENTIAL_REDACTION)
    await flushLedger(runtime)
    const reviewed = (await readLedger(runtime)).find((r) => r.kind === 'output_reviewed')
    expect(reviewed?.labels?.['buffer']).toBe('max_chars')
    expect(reviewed?.labels?.['redacted']).toBe('credential')
  })

  it('redacts reasoning credentials on allowed enforce-buffer replay while keeping clean text verbatim', async () => {
    const { host, runtime } = createFakeHost({
      config: {
        preset: 'balanced',
        output: { mode: 'enforce-buffer', reasoningRedact: true },
      },
    })
    installLlmHook(host.ctx as never, runtime)
    const out = await collect(host.emitStream('llm/stream', { sessionId: 's-buf-reason' }, async function* () {
      yield { type: 'block-start', index: 0, blockType: 'reasoning' }
      yield { type: 'reasoning-delta', index: 0, text: `Saw secret ${GITHUB_SECRET} in context` }
      yield { type: 'block-end', index: 0, block: { type: 'reasoning', text: `Saw secret ${GITHUB_SECRET} in context` } }
      yield { type: 'block-start', index: 1, blockType: 'text' }
      yield { type: 'text-delta', index: 1, text: 'Clean answer.' }
      yield { type: 'block-end', index: 1, block: { type: 'text', text: 'Clean answer.' } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }))
    expect(joinedText(out)).toBe('Clean answer.')
    expect(joinedReasoning(out)).not.toContain(GITHUB_SECRET)
    expect(joinedReasoning(out)).toContain(CREDENTIAL_REDACTION)
  })
})
