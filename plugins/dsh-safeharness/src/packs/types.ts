import type { ArgSchemaDeclaration } from '../engine/argschema.js'

/** Portable, additive controls. Host credentials and filesystem paths have no representation. */
export interface Controls {
  denyTools?: string[]
  askTools?: string[]
  denyTags?: string[]
  allowedTables?: string[]
  deniedTables?: string[]
  models?: string[]
  judgeRoute?: string
  draftRoute?: string
  notifications?: string[]
  notifyOn?: ('deny' | 'warn' | 'ask' | 'block')[]
  minSeverity?: 'info' | 'low' | 'medium' | 'high' | 'critical'
  auditTargets?: string[]
  requireAudit?: boolean
  maxTokens?: number
  enforceBudget?: boolean
  maxArgsBytes?: number
  repeatLimit?: number
  entropyThreshold?: number
  sensitivePaths?: boolean
  descriptors?: boolean
  enforceInput?: boolean
  normalize?: boolean
  inputReview?: 'flagged' | 'always'
  resultReview?: 'flagged' | 'always'
  outputReview?: 'flagged' | 'always'
  failClosed?: boolean
  blockOn?: ('pii' | 'credential_leak' | 'injection_marker' | 'network_detail')[]
  bufferOutput?: boolean
  patterns?: { name: string; pattern: string }[]
  argSchemas?: ArgSchemaDeclaration[]
}
export interface RulePack {
  schemaVersion: 1
  id: string
  name: string
  description: string
  author: string
  controls: Controls
}
export interface Release {
  pack: RulePack
  version: number
  hash: string
}
export interface PackBinding {
  base: string
  agents: Record<string, string>
  scenes: string[]
}
export interface SessionOverride {
  scene: string
  askTools: string[]
  denyTools: string[]
  maxTokens: number
}
export interface PackState {
  schemaVersion: 1
  revision: number
  published: Release[]
  drafts: RulePack[]
  history: Release[]
  bindings: PackBinding
  sessions: Record<string, SessionOverride>
  resources: { routes: string[]; audits: string[] }
}
export interface PolicyInfo {
  hash: string
  packs: string[]
  mandatoryAsk: string[]
  models: string[]
  enforceBudget: boolean
  auditTargets: string[]
  error?: string
}
export interface PackView extends PackState {
  templates: RulePack[]
  tools: string[]
  agents: string[]
  routes: string[]
  channels: string[]
  sessionsSeen: { id: string; title: string; preset: string }[]
  session: string
  preset: string
  approval: string
  effective: PolicyInfo & {
    askTools: readonly string[]
    denyTools: readonly string[]
    maxTokens: number
    input: string
    tools: string
    results: string
    output: string
    judge: string
    draft: string
    allowedTables: readonly string[]
    blockOn: readonly string[]
    notices: string[]
  }
  preview?: { decision: string; reason: string; rules: string[]; changes: string[]; impact: string[] }
}
export type PackCall = (body: Record<string, unknown>) => Promise<PackView>
/** Host identity is deliberately not inferred from a tab, an HTTP header, or a request body. */
export interface IdentityProvider {
  canManage(): boolean
  canUseSession(session: string): boolean
}
