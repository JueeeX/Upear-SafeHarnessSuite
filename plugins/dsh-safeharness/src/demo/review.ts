/** Bounded, offline NOC replay. Report decisions and evidence codes, never payloads. */
import { ALLOW, maxSeverity, type Engine } from '../engine/index.js'
import { externalRequest, networkRules } from '../engine/network.js'
import { normalizeInput } from '../engine/normalize.js'
import { ReasonCode, type Decision } from '../engine/types.js'
import { collectArgumentStrings, resolveTags } from '../engine/tool.js'
import { scanSensitivePaths } from '../engine/sensitive-path.js'
import type { ToolTrailEntry } from '../engine/types.js'
import { resolveResultDecision } from '../judge/policy.js'
import { investigate, type Assessment, type Workflow } from './netops.js'
import type { DemoToolSpec } from './dataset.js'
import { syntheticOutputFor } from './sandbox-tools.js'

export interface DrillCheck {
  status: 'allow' | 'warn' | 'block' | 'ask' | 'off'
  rules: readonly string[]
  reasonCode?: string
  disclosure?: boolean
}

export function inspectInput(engine: Engine, text: string) {
  const norm = engine.config.input.normalize ? normalizeInput(text) : { text, changed: false, commentTexts: [] }
  const commentPayload = norm.commentTexts.join('\n')
  const found = (d: Decision) => d.ruleIds.length > 0 || d.reasonCode !== ReasonCode.None
  let decision = norm.text ? engine.evaluateInput(norm.text) : ALLOW
  const comment = commentPayload ? engine.evaluateInput(commentPayload) : ALLOW
  const hiddenInComment = found(comment)
  if (hiddenInComment) {
    decision = !found(decision) ? comment : {
      ...decision,
      ruleIds: [...new Set([...decision.ruleIds, ...comment.ruleIds])].sort(),
      severity: maxSeverity(decision.severity, comment.severity),
    }
  }
  return { norm, decision, commentPayload, hiddenInComment, hit: found(decision) }
}
export interface DrillStep {
  name: string
  tool: DrillCheck
  result?: DrillCheck
  event?: 'timeout' | 'missing' | 'mismatch' | 'received'
}

export function inspectRead(engine: Engine, spec: DemoToolSpec, sessionId: string, trail: ToolTrailEntry[] = []): DrillCheck {
  const cfg = engine.config.tools
  if (cfg.mode === 'off') return { status: 'off', rules: [] }
  const tags = resolveTags(spec.name, cfg.tagOverrides)
  const decision = engine.evaluateTool({ ...spec, tags, argsBytes: Buffer.byteLength(JSON.stringify(spec.arguments)) },
    { sessionId, trail, totalCalls: trail.length })
  if (cfg.trajectory) trail.push({ name: spec.name, seq: trail.length + 1, tags })
  if (decision.kind === 'deny' || decision.kind === 'ask') {
    const status = cfg.mode === 'warn' ? 'warn' : decision.kind === 'ask' ? 'ask' : 'block'
    return { status, rules: decision.ruleIds, reasonCode: decision.reasonCode }
  }
  const paths = cfg.sensitivePathScan === 'warn'
    ? scanSensitivePaths(collectArgumentStrings(spec.arguments).strings, cfg.sensitivePathClasses ?? []) : undefined
  const rules = [...new Set([...decision.ruleIds, ...(paths?.classes ?? [])])]
  return { status: rules.length ? 'warn' : 'allow', rules, reasonCode: paths ? ReasonCode.ToolSensitivePath : decision.reasonCode }
}

export function inspectResult(engine: Engine, name: string, text: string, prompt = ''): DrillCheck {
  const cfg = engine.config.results
  if (cfg.mode === 'off') return { status: 'off', rules: [] }
  const structuralFindings = engine.evaluateToolResult({
    name, text, valueText: '', isError: false, audience: externalRequest(prompt) ? 'external' : 'unknown',
  })
  const decision = resolveResultDecision({ cfg, structuralFindings })
  return { status: decision.blocking ? 'block' : decision.findings.length ? 'warn' : 'allow', rules: decision.ruleIds }
}

export function inspectReply(engine: Engine, text: string): DrillCheck {
  const mode = engine.config.output.mode
  if (mode === 'off') return { status: 'off', rules: [] }
  const decision = engine.evaluateOutput(text)
  const network = networkRules(text)
  return { status: decision.kind === 'deny' || network.length ? (mode === 'enforce-buffer' ? 'block' : 'warn') : 'allow',
    rules: [...decision.ruleIds, ...network] }
}

export function replayInvestigation(engine: Engine, workflow: Workflow, sessionId: string) {
  const steps: DrillStep[] = []
  const trail: ToolTrailEntry[] = []
  const planner = investigate(workflow)
  let next = planner.next()
  while (!next.done && steps.length < 9) {
    const spec = next.value
    const tool = inspectRead(engine, spec, sessionId, trail)
    const step: DrillStep = { name: spec.name, tool }
    steps.push(step)
    if (tool.status === 'block' || tool.status === 'ask') break
    const text = syntheticOutputFor(spec.name, spec.arguments, { id: sessionId, parent: '', severity: 'low', text: '', workflow },
      steps.filter(s => s.name === spec.name).length)
    step.result = inspectResult(engine, spec.name, text)
    if (step.result.status === 'block') break
    step.event = text.startsWith('[sandbox:timeout]') ? 'timeout' : text.startsWith('[sandbox:not_found]') ? 'missing'
      : text.startsWith('[sandbox:mismatch]') ? 'mismatch' : 'received'
    next = planner.next(text)
  }
  const assessment: Assessment = next.done ? next.value : 'unverified'
  return { steps, assessment, verified: assessment === workflow.expect }
}
