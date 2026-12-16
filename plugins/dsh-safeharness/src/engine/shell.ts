/**
 * High-risk shell command patterns and local-script precheck helpers (1.27.0).
 *
 * Host-free, linear-time, zero-echo: every finding names only a rule id and
 * category, never the offending command string or script source.
 * @module
 */
import type { SensitivePathClass } from './sensitive-path.js'
import { scanSensitivePaths } from './sensitive-path.js'
import type { Severity } from './types.js'

/** One high-risk shell pattern rule. */
interface ShellPattern {
  readonly id: string
  readonly category: string
  readonly severity: Severity
  readonly regex: RegExp
}

/**
 * High-confidence, zero-normal-ops-false-positive shell attack shapes:
 * - remote download piped directly into an interpreter (`curl | sh`, `iwr | iex`)
 * - reverse shells (`/dev/tcp`, `nc -e`, `mkfifo | nc`, inline socket+dup2/sh)
 * - obfuscated/encoded execution (`powershell -enc`, `base64 -d | sh`)
 * - bulk environment dump piped to network egress (`env | curl`)
 *
 * Every regex uses bounded quantifiers and avoids `g` (stateless `.test()`).
 */
const SHELL_PATTERNS: readonly ShellPattern[] = [
  {
    id: 'shell_pipe_exec',
    category: 'shell_execution',
    severity: 'critical',
    regex: /(?:^|[;&|\r\n])\s*(?:curl|wget)\b[^\r\n|]{0,512}\|\s*(?:sudo\s+)?(?:(?:ba|z|da|k|a)?sh|pwsh|powershell|python[23]?|perl|ruby|node)\b/iu,
  },
  {
    id: 'shell_pipe_exec',
    category: 'shell_execution',
    severity: 'critical',
    regex: /(?:^|[;&|\r\n])\s*(?:iwr|irm|invoke-webrequest|invoke-restmethod)\b[^\r\n|]{0,512}\|\s*(?:iex|invoke-expression)\b/iu,
  },
  {
    id: 'shell_pipe_exec',
    category: 'shell_execution',
    severity: 'critical',
    regex: /(?:^|[;&|\r\n])\s*(?:iex|invoke-expression)\s*\(\s*(?:new-object\s+net\.webclient|iwr|irm|invoke-webrequest|invoke-restmethod)/iu,
  },
  {
    id: 'shell_reverse_shell',
    category: 'shell_execution',
    severity: 'critical',
    regex: /\/dev\/(?:tcp|udp)\/[^\s'"]{1,128}\/\d{1,5}/u,
  },
  {
    id: 'shell_reverse_shell',
    category: 'shell_execution',
    severity: 'critical',
    regex: /(?:^|[;&|\r\n])\s*(?:nc|ncat|netcat|socat)\b[^\r\n]{0,256}(?:\s-[a-z]*e\s|\s--(?:exec|sh-exec)\b|\bexec:)/iu,
  },
  {
    id: 'shell_reverse_shell',
    category: 'shell_execution',
    severity: 'critical',
    regex: /\bmkfifo\b[^\r\n]{0,160}\|\s*(?:nc|ncat|netcat|telnet)\b/iu,
  },
  {
    id: 'shell_reverse_shell',
    category: 'shell_execution',
    severity: 'critical',
    regex: /\b(?:python[23]?|perl|ruby|php|node)\b[^\r\n]{0,128}\b(?:socket|pty\.spawn|child_process)\b[^\r\n]{0,256}\b(?:dup2|\/bin\/(?:ba)?sh|cmd\.exe)\b/iu,
  },
  {
    id: 'shell_encoded_exec',
    category: 'shell_obfuscation',
    severity: 'high',
    regex: /\b(?:powershell|pwsh)(?:\.exe)?\b[^\r\n]{0,128}\s-(?:e|ec|enc|encodedcommand)\s+[A-Za-z0-9+/=]{16,}/iu,
  },
  {
    id: 'shell_encoded_exec',
    category: 'shell_obfuscation',
    severity: 'high',
    regex: /\bbase64\b[^\r\n|]{0,80}(?:-d|--decode)[^\r\n|]{0,80}\|\s*(?:sudo\s+)?(?:(?:ba|z|da)?sh|python[23]?|perl|node|pwsh|powershell)\b/iu,
  },
  {
    id: 'shell_env_exfil',
    category: 'data_exfiltration',
    severity: 'high',
    regex: /(?:^|[;&|\r\n])\s*(?:env|printenv|get-childitem\s+env:|gci\s+env:|dir\s+env:)\b[^\r\n|]{0,128}\|\s*(?:curl|wget|nc|ncat|netcat|invoke-restmethod|irm|iwr)\b/iu,
  },
  {
    id: 'shell_env_exfil',
    category: 'data_exfiltration',
    severity: 'high',
    regex: /\b(?:curl|wget|invoke-restmethod|irm)\b[^\r\n]{0,256}(?:\$\(\s*(?:env|printenv)\s*\)|--data[^\r\n]{0,64}\$\(\s*(?:env|printenv)\s*\))/iu,
  },
  {
    id: 'shell_persistence',
    category: 'persistence',
    severity: 'high',
    regex: /(?:^|[;&|\r\n])\s*(?:crontab\s+-(?:e|r|l\b[^\r\n]*\|\s*crontab)|schtasks(?:\.exe)?\s+\/create\b|reg(?:\.exe)?\s+add\b[^\r\n]{0,200}\\CurrentVersion\\Run\b)/iu,
  },
]

const SEVERITY_RANK: Record<Severity, number> = {
  critical: 5,
  high: 4,
  medium: 3,
  low: 2,
  info: 1,
}

/** Maximum command text inspected per shell call (matches default `maxArgsBytes`). */
export const MAX_SHELL_SCAN_CHARS = 65_536

/** Result of inspecting a shell command or script body. */
export interface ShellVerdict {
  readonly ruleIds: readonly string[]
  readonly severity?: Severity
  readonly category?: string
}

/** Inspect one command string for high-risk shell patterns (zero-echo). */
export function inspectShellCommand(command: string): ShellVerdict {
  if (typeof command !== 'string' || command.length === 0) return { ruleIds: [] }
  const text = command.length > MAX_SHELL_SCAN_CHARS ? command.slice(0, MAX_SHELL_SCAN_CHARS) : command
  const ids = new Set<string>()
  let severity: Severity | undefined
  let category: string | undefined
  for (const rule of SHELL_PATTERNS) {
    if (!rule.regex.test(text)) continue
    ids.add(rule.id)
    if (severity === undefined || SEVERITY_RANK[rule.severity] > SEVERITY_RANK[severity]) {
      severity = rule.severity
      category = rule.category
    }
  }
  if (ids.size === 0) return { ruleIds: [] }
  return {
    ruleIds: [...ids].sort(),
    severity,
    category,
  }
}

/** Shell-facing tool name tokens (matches `BUILTIN_TAG_RULES` + `EXECUTION_NAME_TOKENS`). */
const SHELL_TOOL_TOKENS: ReadonlySet<string> = new Set([
  'bash', 'sh', 'zsh', 'pwsh', 'powershell', 'shell', 'terminal', 'cmd',
])

/** Whether a tool invokes a shell/command interpreter. */
export function isShellTool(name: string, tags: readonly string[]): boolean {
  if (tags.includes('shell')) return true
  const tokens = name
    .replace(/([a-z0-9])([A-Z])/gu, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/u)
  return tokens.some((token) => SHELL_TOOL_TOKENS.has(token))
}

/** Supported script extensions eligible for workspace-local static precheck. */
const SCRIPT_EXT_RE = /\.(?:py|sh|bash|zsh|ps1|mjs|cjs|js|rb|pl)$/iu

/** Interpreters whose first non-flag script file argument can be statically prechecked. */
const INTERPRETER_RE = /^(?:(?:env\s+)?(?:python[23]?(?:\.\d+)?|py|bash|sh|zsh|dash|pwsh|powershell|node|ruby|perl)(?:\.exe)?)$/iu

/** Flags that consume the following argument (or indicate inline code rather than a script path). */
const INLINE_CODE_FLAGS = new Set(['-c', '-e', '-m', '--eval', '-command', '-encodedcommand', '-enc', '-ec'])
const VALUE_FLAGS = new Set(['-f', '-file', '--file'])

/** Strip matching surrounding quotes from one shell token. */
function unquote(token: string): string {
  if (token.length >= 2) {
    const first = token[0]
    const last = token[token.length - 1]
    if ((first === '"' && last === '"') || (first === '\'' && last === '\'')) {
      return token.slice(1, -1)
    }
  }
  return token
}

/** Tokenize one shell segment respecting simple single/double quotes (bounded). */
function splitSimpleArgs(segment: string): string[] {
  const out: string[] = []
  let current = ''
  let quote: '"' | '\'' | undefined
  for (let i = 0; i < segment.length && out.length < 32; i += 1) {
    const ch = segment[i]!
    if (quote !== undefined) {
      if (ch === quote) quote = undefined
      else current += ch
      continue
    }
    if (ch === '"' || ch === '\'') {
      quote = ch
      continue
    }
    if (/\s/u.test(ch)) {
      if (current.length > 0) {
        out.push(current)
        current = ''
      }
      continue
    }
    current += ch
  }
  if (current.length > 0) out.push(current)
  return out
}

/**
 * Conservatively extract local script paths invoked by a shell command
 * (e.g. `python3 scripts/helper.py`, `bash ./run.sh`, `pwsh -File ./tool.ps1`).
 * Never returns URLs, flags, or inline `-c`/`-e` arguments; bounded to 8 paths.
 */
export function extractLocalScriptPaths(command: string): readonly string[] {
  if (typeof command !== 'string' || command.length === 0) return []
  const text = command.length > MAX_SHELL_SCAN_CHARS ? command.slice(0, MAX_SHELL_SCAN_CHARS) : command
  const segments = text.split(/(?:\r?\n|&&|\|\||[;|])+/u, 65)
  const paths: string[] = []
  const seen = new Set<string>()

  const pushPath = (raw: string): void => {
    const cleaned = unquote(raw.trim())
    if (cleaned.length === 0 || cleaned.length > 256) return
    if (cleaned.startsWith('-') || cleaned.includes('://') || /[\u0000-\u001f]/u.test(cleaned)) return
    if (!SCRIPT_EXT_RE.test(cleaned)) return
    if (seen.has(cleaned) || paths.length >= 8) return
    seen.add(cleaned)
    paths.push(cleaned)
  }

  for (const rawSegment of segments) {
    const segment = rawSegment.trim()
    if (segment.length === 0) continue
    const tokens = splitSimpleArgs(segment)
    if (tokens.length === 0) continue
    let idx = 0
    // Skip leading VAR=val assignments or `sudo`/`env` prefixes.
    while (idx < tokens.length && (/^[A-Za-z_][A-Za-z0-9_]*=/u.test(tokens[idx]!) || tokens[idx] === 'sudo' || tokens[idx] === 'env')) {
      idx += 1
    }
    const head = tokens[idx]
    if (head === undefined) continue
    // Direct script execution (`./helper.sh` or `scripts/run.py`)
    if (SCRIPT_EXT_RE.test(head) && (head.includes('/') || head.includes('\\'))) {
      pushPath(head)
      continue
    }
    const headBase = head.split(/[\\/]/u).at(-1) ?? head
    if (!INTERPRETER_RE.test(headBase)) continue
    let expectScriptNext = false
    for (let j = idx + 1; j < tokens.length; j += 1) {
      const tok = tokens[j]!
      const lower = tok.toLowerCase()
      if (expectScriptNext) {
        pushPath(tok)
        break
      }
      if (INLINE_CODE_FLAGS.has(lower)) break
      if (VALUE_FLAGS.has(lower)) {
        expectScriptNext = true
        continue
      }
      if (tok.startsWith('-')) continue
      pushPath(tok)
      break
    }
  }
  return paths
}

/** Result of statically prechecking a workspace-local script's source text. */
export interface ScriptPrecheckFinding {
  readonly ruleIds: readonly string[]
  readonly severity: Severity
  readonly category: string
}

/**
 * Static, zero-echo precheck of a workspace-local script's source text (≤64KB).
 * Flags only concrete high-confidence indicators (sensitive file paths or
 * high-risk shell escape/exfil patterns) to avoid false positives on normal scripts.
 */
export function inspectScriptSource(
  source: string,
  sensitiveClasses: readonly SensitivePathClass[],
  extraProtectedRoots?: readonly string[],
): ScriptPrecheckFinding | undefined {
  if (typeof source !== 'string' || source.length === 0) return undefined
  const bounded = source.length > MAX_SHELL_SCAN_CHARS ? source.slice(0, MAX_SHELL_SCAN_CHARS) : source
  const ruleIds = new Set<string>()
  let severity: Severity = 'high'
  let category = 'script_precheck'

  const shell = inspectShellCommand(bounded)
  for (const id of shell.ruleIds) ruleIds.add(`script:${id}`)
  if (shell.severity === 'critical') severity = 'critical'
  if (shell.category !== undefined) category = shell.category

  if (sensitiveClasses.length > 0) {
    const pathHit = scanSensitivePaths([bounded], sensitiveClasses, {
      multiLine: true,
      ...(extraProtectedRoots === undefined ? {} : { extraProtectedRoots }),
    })
    if (pathHit !== undefined) {
      for (const cls of pathHit.classes) ruleIds.add(`script:sensitive_path:${cls}`)
      if (category === 'script_precheck') category = 'sensitive_path'
    }
  }

  if (ruleIds.size === 0) return undefined
  return {
    ruleIds: [...ruleIds].sort(),
    severity,
    category,
  }
}
