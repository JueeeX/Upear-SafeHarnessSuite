/**
 * Where the audit ledger lives on disk.
 *
 * `audit.dir` is operator-supplied config, so this module is the one place that
 * turns it into an absolute directory. Two shapes are supported (§6.8):
 *
 *  - empty `audit.dir` → `$DSH_HOME/safeharness/audit`, so a default deployment
 *    writes its evidence next to the rest of DSH's state instead of the repo;
 *  - non-empty → used verbatim after `~` expansion and `cwd` resolution, which is
 *    what an operator typing `~/.safeharness` or `./evidence` expects.
 *
 * Nothing here reads or writes the filesystem beyond `process.cwd()`, `homedir()`
 * and the `DSH_HOME` environment variable: the resolution itself must be
 * side-effect free so posture checks can call it without touching the ledger.
 * @module
 */
import { homedir } from 'node:os'
import { join, relative, resolve, sep } from 'node:path'

/** Valid single-segment DSH profile directory identifier. */
const PROFILE_NAME_RE = /^[A-Za-z0-9._-]{1,64}$/u

/** Active ledger file name inside the resolved directory. */
export const LEDGER_FILENAME = 'ledger.ndjson'

/** Plugin-owned panel state (currently the patrol schedule). */
export const PANEL_STATE_FILENAME = 'panel-state.json'

/** Plugin-owned session metadata index (workspace/title per session id). */
export const SESSION_INDEX_FILENAME = 'sessions.json'

/** Plugin-owned custom-provider index (no keys). */
export const PROVIDER_INDEX_FILENAME = 'providers.json'

/** Plugin-owned snapshots of the operator rule directory (1.14.0 rollback). */
export const RULES_HISTORY_DIRNAME = 'rules-writes'

/** Environment slice {@link resolveLedgerDir} consults (injectable for tests). */
export interface LedgerPathEnv {
  readonly DSH_HOME?: string
}

/** First non-empty string among `candidates`, or `undefined`. */
function firstNonEmpty(...candidates: readonly (string | undefined)[]): string | undefined {
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim().length > 0) return candidate
  }
  return undefined
}

/**
 * Expand a leading `~` (current user only) and resolve a relative path against
 * `process.cwd()`. `~` is not a shell concern here: an operator writing a config
 * value expects the same expansion the shell would have done.
 */
function expandHome(input: string): string {
  if (input === '~') return homedir()
  if (input.startsWith('~/') || input.startsWith('~\\')) {
    return join(homedir(), input.slice(2))
  }
  return input
}

/**
 * Derive the active DSH profile name when a loader/config file path lives inside
 * `<dshHome>/profiles/<name>/...`. Returns `undefined` for custom or unknown paths
 * (and ignores `node_modules`).
 */
export function detectProfileNameFromPath(
  configPath: string | undefined,
  env?: LedgerPathEnv,
): string | undefined {
  if (typeof configPath !== 'string' || configPath.trim().length === 0) return undefined
  const home = firstNonEmpty(env?.DSH_HOME, process.env.DSH_HOME) ?? join(homedir(), '.dsh')
  const profilesRoot = resolve(expandHome(home), 'profiles')
  const target = resolve(expandHome(configPath.trim()))
  const normRoot = process.platform === 'win32' ? profilesRoot.toLowerCase() : profilesRoot
  const normTarget = process.platform === 'win32' ? target.toLowerCase() : target
  const prefix = normRoot.endsWith(sep) ? normRoot : `${normRoot}${sep}`
  if (!normTarget.startsWith(prefix)) return undefined
  const rel = relative(profilesRoot, target)
  const first = rel.split(/[\\/]+/u)[0]
  if (first === undefined || first === '.' || first === '..' || first === 'node_modules') return undefined
  return PROFILE_NAME_RE.test(first) ? first : undefined
}

/**
 * Compute the absolute directory the ledger writes into.
 *
 * When `configuredDir` is empty and a valid `profileName` is supplied (1.22.0),
 * each profile gets its own directory under `$DSH_HOME/safeharness/profiles/<name>/audit`
 * so concurrent profiles do not fork one shared hash chain.
 *
 * @param configuredDir - `config.audit.dir` exactly as the operator supplied it.
 * @param env - optional environment override; defaults to `process.env`.
 * @param profileName - optional profile directory name derived from the host loader.
 */
export function resolveLedgerDir(
  configuredDir: string,
  env?: LedgerPathEnv,
  profileName?: string,
): string {
  const configured = typeof configuredDir === 'string' ? configuredDir.trim() : ''
  if (configured.length > 0) {
    return resolve(expandHome(configured))
  }
  const home = firstNonEmpty(env?.DSH_HOME, process.env.DSH_HOME) ?? join(homedir(), '.dsh')
  const profile = typeof profileName === 'string' ? profileName.trim() : ''
  if (profile.length > 0 && profile !== '.' && profile !== '..' && profile !== 'node_modules' && PROFILE_NAME_RE.test(profile)) {
    return join(expandHome(home), 'safeharness', 'profiles', profile, 'audit')
  }
  return join(expandHome(home), 'safeharness', 'audit')
}

/**
 * Compute the dedicated empty directory registered as the SafeHarness demo
 * workspace (displayed as「测试」in DSH's sidebar, 1.23.0).
 *
 * Uses an ASCII directory name under `$DSH_HOME/safeharness/demo-workspace` so
 * canonical `fs.realpath` comparisons stay consistent on Windows and demo
 * conversations stay isolated from the operator's real repositories.
 */
export function resolveDemoWorkspaceDir(env?: LedgerPathEnv): string {
  const home = firstNonEmpty(env?.DSH_HOME, process.env.DSH_HOME) ?? join(homedir(), '.dsh')
  return resolve(join(expandHome(home), 'safeharness', 'demo-workspace'))
}

/**
 * Compute the local out-of-repo mirror directory caching the last valid business demo
 * dataset suites (1.23.1). Stored under `$DSH_HOME/safeharness/demo-dataset-cache/suites`
 * so sibling `demo-drivers.json` aligns with {@link loadDemoDrivers} and the plugin keeps
 * working if the checkout temporarily switches branches or DSH launches from another cwd.
 */
export function resolveDemoDatasetCacheDir(env?: LedgerPathEnv): string {
  const home = firstNonEmpty(env?.DSH_HOME, process.env.DSH_HOME) ?? join(homedir(), '.dsh')
  return resolve(join(expandHome(home), 'safeharness', 'demo-dataset-cache', 'suites'))
}

/**
 * Absolute path of the plugin-owned panel state file.
 *
 * Deliberately independent of `audit.dir`: the schedule is UI state, not
 * evidence, and pointing `audit.dir` at a shared/read-only evidence volume
 * must not break the panel's timer. It lives next to the default audit
 * directory under `$DSH_HOME`.
 *
 * @param env - optional environment override; defaults to `process.env`.
 */
export function resolvePanelStatePath(env?: LedgerPathEnv): string {
  const home = firstNonEmpty(env?.DSH_HOME, process.env.DSH_HOME) ?? join(homedir(), '.dsh')
  return join(expandHome(home), 'safeharness', PANEL_STATE_FILENAME)
}

/**
 * Absolute path of the plugin-owned session metadata index.
 *
 * Like {@link resolvePanelStatePath}, deliberately independent of `audit.dir`:
 * it holds display metadata (workspace path, latest title) used to label
 * conversations in the panel after a restart, not evidence. It never holds
 * prompt text, tool arguments or model output.
 *
 * @param env - optional environment override; defaults to `process.env`.
 */
export function resolveSessionIndexPath(env?: LedgerPathEnv): string {
  const home = firstNonEmpty(env?.DSH_HOME, process.env.DSH_HOME) ?? join(homedir(), '.dsh')
  return join(expandHome(home), 'safeharness', SESSION_INDEX_FILENAME)
}

/**
 * Absolute path of the plugin-owned custom-provider index.
 *
 * It records which routes this panel added (id, display name, protocol, base
 * URL, model ids, credential reference name) so the settings tab can list and
 * remove only its own entries. It never holds an API key; keys live in the
 * host's credential store.
 *
 * @param env - optional environment override; defaults to `process.env`.
 */
export function resolveProviderIndexPath(env?: LedgerPathEnv): string {
  const home = firstNonEmpty(env?.DSH_HOME, process.env.DSH_HOME) ?? join(homedir(), '.dsh')
  return join(expandHome(home), 'safeharness', PROVIDER_INDEX_FILENAME)
}

/**
 * Absolute directory holding the operator-rule snapshots (1.14.0).
 *
 * Like the panel state, it is deliberately independent of `audit.dir`: a snapshot
 * is UI/rollback state, not evidence, and pointing the ledger at a shared volume
 * must not put rollback copies somewhere else. It lives under
 * `$DSH_HOME/safeharness/rules-writes/history/<id>/`.
 *
 * @param env - optional environment override; defaults to `process.env`.
 */
export function resolveRulesHistoryDir(env?: LedgerPathEnv): string {
  const home = firstNonEmpty(env?.DSH_HOME, process.env.DSH_HOME) ?? join(homedir(), '.dsh')
  return join(expandHome(home), 'safeharness', RULES_HISTORY_DIRNAME)
}
