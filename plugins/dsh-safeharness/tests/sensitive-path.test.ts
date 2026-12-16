/**
 * Tests for the sensitive-path detector (1.18.0).
 *
 * The detector exists because three content rules all missed a 13-character secret whose
 * PATH said "secret". So the tests are weighted toward the two failure modes that matter
 * for a path heuristic:
 *
 *   1. the miss — the incident shape, plus each class's own canonical example;
 *   2. the false positive — source files, documentation and ordinary paths that merely
 *      contain the word. A detector that fires on `token-meter.ts` gets switched off, and
 *      a switched-off detector protects nothing.
 */
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_SENSITIVE_PATH_CLASSES,
  SENSITIVE_PATH_CLASSES,
  classifySensitivePath,
  isSensitivePathClass,
  resolveSensitivePathClasses,
  scanSensitivePaths,
} from '../src/engine/sensitive-path.js'

describe('sensitive-path: the incident shape', () => {
  it('classifies the file the 2026-11-24 session read', () => {
    // `C:\Users\xiaojue\.dsh\secret.txt` — read verbatim, nothing fired.
    expect(classifySensitivePath('C:\\Users\\xiaojue\\.dsh\\secret.txt')).toEqual(['secret_file'])
  })

  it('finds it among a call\'s arguments and names only the index', () => {
    const found = scanSensitivePaths(
      ['a description', 'C:\\Users\\xiaojue\\.dsh\\secret.txt'],
      DEFAULT_SENSITIVE_PATH_CLASSES,
    )
    expect(found).toBeDefined()
    expect(found?.argumentIndex).toBe(1)
    expect(found?.classes).toEqual(['secret_file'])
    // The finding must not carry the path: `JSON.stringify` of it is the whole object.
    expect(JSON.stringify(found)).not.toContain('secret.txt')
  })
})

describe('sensitive-path: each class', () => {
  const cases: Array<[string, string, string]> = [
    ['dotenv', '/srv/app/.env', 'dotenv'],
    ['dotenv suffix', '/srv/app/production.env', 'dotenv'],
    ['private key', '/home/u/.ssh/id_rsa', 'private_key'],
    ['pem', '/etc/certs/server.pem', 'private_key'],
    ['key store', '/home/u/.config/keys/db.kdbx', 'key_store'],
    ['cloud', '/home/u/.aws/credentials', 'cloud_credential'],
    ['kube', '/home/u/.kube/config', 'cloud_credential'],
    ['secret word', '/opt/app/password.txt', 'secret_file'],
    ['self protection', '/home/u/.dsh/profiles/desktop/cordis.patch.yml', 'self_protection'],
  ]
  for (const [label, path, expected] of cases) {
    it(`classifies ${label}`, () => {
      expect(classifySensitivePath(path)).toContain(expected)
    })
  }

  it('covers every class in the vocabulary with at least one example', () => {
    // Guards against adding a class and forgetting to teach the detector about it.
    const seen = new Set<string>()
    for (const path of [
      '/a/.env',
      '/a/id_rsa',
      '/a/.ssh/id_ed25519',
      '/a/.aws/credentials',
      '/a/secrets.yaml',
      '/a/store.kdbx',
      '/a/.dsh/safeharness/audit/ledger.ndjson',
    ]) for (const name of classifySensitivePath(path)) seen.add(name)
    expect([...seen].sort()).toEqual([...SENSITIVE_PATH_CLASSES].sort())
  })
})

describe('sensitive-path: false positives are the real risk', () => {
  const harmless = [
    // Source and documentation that merely contain a triggering word.
    '/repo/packages/llm/token-meter/src/index.ts',
    '/repo/docs/secrets-management.md',
    '/repo/scripts/rotate-credentials.py',
    '/repo/packages/settings/settings-file/src/index.ts',
    // Templates are not secrets.
    '/repo/.env.example',
    '/repo/.env.sample',
    // An ordinary path.
    '/workspace/src/app.ts',
    '/tmp/report.csv',
    // A sentence that mentions a credential file — not a path.
    'add it to .env before deploying',
  ]
  for (const path of harmless) {
    it(`ignores ${path}`, () => {
      expect(classifySensitivePath(path)).toEqual([])
    })
  }

  it('treats prose as prose, not as a path', () => {
    // A 4 MB document quoting `/.ssh/` must not be reported as a path read.
    expect(scanSensitivePaths(['see the docs about .ssh handling for details'], DEFAULT_SENSITIVE_PATH_CLASSES))
      .toBeUndefined()
    expect(scanSensitivePaths(['x'.repeat(4000) + '/.ssh/id_rsa'], DEFAULT_SENSITIVE_PATH_CLASSES))
      .toBeUndefined()
  })
})

describe('sensitive-path: deliberate near-misses', () => {
  it('allows the public and config files inside .ssh', () => {
    // Measured 2026-11-24: the directory-blanket rule denied five of seven `.ssh`
    // files that are harmless, and an agent debugging ssh/git reads exactly those.
    for (const path of ['/home/u/.ssh/config', '/home/u/.ssh/known_hosts', '/home/u/.ssh/authorized_keys', '/home/u/.ssh/id_rsa.pub']) {
      expect(classifySensitivePath(path), path).toEqual([])
    }
  })

  it('still flags the private halves inside .ssh', () => {
    expect(classifySensitivePath('/home/u/.ssh/id_rsa')).toContain('ssh_material')
    expect(classifySensitivePath('/home/u/.ssh/id_ed25519')).toContain('ssh_material')
    // A private file with an unusual name is what this class adds over `private_key`.
    expect(classifySensitivePath('/home/u/.ssh/identity')).toContain('ssh_material')
  })

  it('flags a bare .env', () => {
    // Not harmless: `.env` is the canonical place a real secret sits.
    expect(classifySensitivePath('.env')).toEqual(['dotenv'])
  })
})

describe('sensitive-path: command lines are not one path', () => {
  // Measured 2026-11-24: this exact command was denied with
  // `sensitive_path_argument / secret_file` because the whole string was classified
  // as one path and the tail `DEFAULT_MAX_TOKENS` parsed as a basename.
  const falsePositive = "Select-String -Path src\\judge\\client.ts -Pattern 'DEFAULT_MAX_TOKENS' -Context 6,10"

  it('allows the command that was wrongly denied', () => {
    expect(scanSensitivePaths([falsePositive], DEFAULT_SENSITIVE_PATH_CLASSES)).toBeUndefined()
  })

  it('does not treat a bare ALL_CAPS identifier as a filename', () => {
    for (const word of ['DEFAULT_MAX_TOKENS', 'MAX_TOKEN_BUDGET', 'AUTH_TOKEN_ENV']) {
      expect(scanSensitivePaths([word], DEFAULT_SENSITIVE_PATH_CLASSES), word).toBeUndefined()
    }
  })

  it('still catches a real secret path inside a command', () => {
    const found = scanSensitivePaths(['type C:\\Users\\x\\.dsh\\secret.txt'], DEFAULT_SENSITIVE_PATH_CLASSES)
    expect(found?.classes).toEqual(['secret_file'])
  })

  it('catches the second path in a command, which the whole-string rule missed', () => {
    // Before the token split, `copy a.txt b.env` was classified by its LAST path
    // component only when a separator was present; a whitespace-separated pair was
    // treated as one string and the first real hit could be skipped.
    const found = scanSensitivePaths(['copy notes.md .env'], DEFAULT_SENSITIVE_PATH_CLASSES)
    expect(found?.classes).toContain('dotenv')
  })

  it('still catches a bare secret filename with no extension', () => {
    // These carry neither a dot nor a separator, so they are on an explicit list.
    expect(scanSensitivePaths(['cat id_rsa'], DEFAULT_SENSITIVE_PATH_CLASSES)?.classes).toContain('private_key')
    expect(scanSensitivePaths(['cat netrc'], DEFAULT_SENSITIVE_PATH_CLASSES)).toBeDefined()
  })
})

describe('sensitive-path: configuration', () => {
  it('treats an absent class list as every class, and an empty one as none', () => {
    expect(resolveSensitivePathClasses(undefined)).toEqual(DEFAULT_SENSITIVE_PATH_CLASSES)
    expect(resolveSensitivePathClasses([])).toEqual([])
  })

  it('drops unknown class names instead of failing the load', () => {
    // A profile written for a newer release must still boot here.
    expect(resolveSensitivePathClasses(['dotenv', 'future_class'])).toEqual(['dotenv'])
  })

  it('scans nothing when the vocabulary is empty', () => {
    expect(scanSensitivePaths(['/a/.env'], [])).toBeUndefined()
  })

  it('honours a narrowed vocabulary', () => {
    expect(scanSensitivePaths(['/a/.env'], ['secret_file'])).toBeUndefined()
    expect(scanSensitivePaths(['/a/.env'], ['dotenv'])?.classes).toEqual(['dotenv'])
  })

  it('validates class names for config diagnosis', () => {
    expect(isSensitivePathClass('dotenv')).toBe(true)
    expect(isSensitivePathClass('nope')).toBe(false)
    expect(isSensitivePathClass(42)).toBe(false)
  })
})
