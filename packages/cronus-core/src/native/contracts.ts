import { parseTasteSelection } from '../taste.js'
import type { TasteSelection, TasteSnapshot } from '../taste.js'
import { parsePlaybookSelection } from '../playbook.js'
import type { PlaybookSelection, PlaybookSnapshot, PlaybookView } from '../playbook.js'

export type NativeLevel = 'L1' | 'L2'
export type NativeStage = 'understand' | 'plan' | 'implement' | 'verify' | 'review' | 'finalize'
export type NativeOutcome = 'active' | 'blocked' | 'failed' | 'completed' | 'cancelling' | 'cancelled'
export type ReviewDimension = 'requirement' | 'correctness' | 'security'

export interface NativeCheck {
  id: string
  description: string
  command: string
}

export interface NativeCriterion {
  id: string
  description: string
  checkIds: string[]
}

export interface NativePolicy {
  requirements: string
  scope: string[]
  checks: NativeCheck[]
  checkInputs: string[]
  criteria: NativeCriterion[]
  protectedPaths?: string[]
  evidenceDir?: string
  knowledge?: { mode: 'off' | 'suggest' }
  delivery?: { mode: 'gated' | 'autonomous' }
}

export interface NativeStart {
  level: NativeLevel
  policy: NativeStartPolicy
  policyPath?: string
  host: string
  sessionId: string
}

export type NativeStartPolicy = NativePolicy | {
  schemaVersion: 1
  policy: NativePolicy
  taste: TasteSelection
} | {
  schemaVersion: 2
  policy: NativePolicy
  playbook?: PlaybookSelection
  taste?: TasteSelection
}

export interface NativeCheckRecord {
  id: string
  status: 'pending' | 'running' | 'passed' | 'failed' | 'unverified' | 'cancelled'
  invocationId?: string
  inputDigest?: string
  artifact?: string
  reason?: string
  durationMs?: number
}

export interface NativeBaseline {
  planDigest: string
  inputDigest: string
  productDigest: string
  recording: boolean
  checks: {
    id: string
    status: 'passed' | 'failed'
    invocationId: string
    host: string
    artifact: string
    artifactDigest: string
  }[]
}

export interface NativeReview {
  dimension: ReviewDimension
  passed: boolean
  notes: string
  reviewer: string
  provenance: 'human' | 'independent-context'
  inputDigest: string
  artifact: string
  runId?: string
  tasteDigest?: string
  playbookDigest?: string
  revision?: number
}

export interface NativeGitEntry {
  status: string
  path: string
  originalPath?: string
}

export interface NativeInventory {
  capturedAt: string
  entries: NativeGitEntry[]
  generated: NativeGitEntry[]
  artifact: string
  host: string
  sessionId: string
  invocationId: string
  inputDigest: string
}

export interface NativeActivation {
  schemaVersion: 1
  nonce: string
  baselineInputDigest: string
  capabilities: {
    name: 'human-control' | 'workflow-tools' | 'blocking-guard' | 'native-shell'
    status: 'pending' | 'observed' | 'unsupported'
    detail: string
    invocationId?: string
  }[]
  limitations: string[]
  probes: (NativeCheckRecord & { command: string })[]
  generatedPaths: string[]
  initialInventory?: NativeInventory
  currentInventory?: NativeInventory
  previousArtifact?: string
}

export interface NativeRunState {
  schemaVersion: 1 | 2 | 3 | 4
  taste?: TasteSnapshot
  playbook?: PlaybookSnapshot
  consecutiveVerifyFailures?: number
  verifyWaveFailed?: boolean
  id: string
  root: string
  evidenceRoot: string
  host: string
  sessionId: string
  level: NativeLevel
  stage: NativeStage
  outcome: NativeOutcome
  revision: number
  createdAt: string
  updatedAt: string
  policy: NativePolicy
  policyPath?: string
  policyFileDigest?: string
  requirementDigest: string
  baselineInputDigest: string
  baseline?: NativeBaseline
  approvedCheckDigest: string
  activation?: NativeActivation
  verifiedInputDigest?: string
  plan?: { artifact: string; digest: string; approved: boolean; tasteDigest?: string; playbookDigest?: string }
  checks: NativeCheckRecord[]
  reviews: NativeReview[]
  blocker?: string
  operations: { id: string; kind: string; revision: number; requestDigest: string }[]
  decisions: { kind: string; revision: number; subjectDigest: string; actor: string; at: string; tasteDigest?: string; playbookDigest?: string }[]
  recoveryPending?: boolean
  finalArtifact?: string
}

export interface NativeStatus {
  runId: string
  revision: number
  stage: NativeStage
  outcome: NativeOutcome
  success: boolean
  level: NativeLevel
  taste?: TasteSnapshot
  playbook?: PlaybookView
  reviewRequest?: {
    runId: string
    revision: number
    inputDigest: string
    tasteDigest?: string
    playbookDigest?: string
  }
  summary?: string
  totalDurationMs?: number
  achieved?: 'local_verified' | 'review_completed'
  inputDigest?: string
  baseline?: {
    planDigest: string
    inputDigest: string
    recording: boolean
    checks: {
      id: string; status: 'passed' | 'failed'; artifact: string; output: string
      outputTruncated: boolean; outputUnavailable: boolean
    }[]
  }
  finalArtifact?: string
  plan?: { artifact: string; digest: string; approved: boolean; tasteDigest?: string; playbookDigest?: string }
  blocker?: string
  checks: NativeCheckRecord[]
  criteria: { id: string; description: string; outcome: 'passed' | 'failed' | 'unverified'; evidence: string[] }[]
  next: string[]
  activation?: NativeActivation
  knowledge?: { mode: 'suggest' }
}

export type NativeAction =
  | { kind: 'plan'; content: string; advisoryNotes?: string; operationId: string; expectedRevision: number }
  | { kind: 'implementation-complete'; baseline?: boolean; operationId: string; expectedRevision: number }
  | { kind: 'finalize'; operationId: string; expectedRevision: number }

export class NativeDeliveryError extends Error {
  constructor(readonly code: string, message: string, readonly hint?: string) {
    super(hint ? `${message} (Hint: ${hint})` : message)
    this.name = 'NativeDeliveryError'
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function requireString(value: unknown, name: string): string {
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > 200_000) {
    throw new NativeDeliveryError('INVALID_INPUT', `${name} must be a non-empty string`)
  }
  return value
}

function strings(value: unknown, name: string): string[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new NativeDeliveryError('INVALID_INPUT', `${name} must be a non-empty array`)
  }
  return value.map((item: unknown) => requireString(item, name))
}

function identifier(value: unknown, name: string): string {
  const result = requireString(value, name)
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(result)) {
    throw new NativeDeliveryError('INVALID_INPUT', `${name} must be an identifier`)
  }
  return result
}

export function parseNativePolicy(value: unknown): NativePolicy {
  if (isRecord(value) && ('taste' in value || 'tasteDigest' in value || 'playbook' in value || 'playbookDigest' in value)) {
    throw new NativeDeliveryError('INVALID_INPUT', 'Taste and playbook require a versioned policy envelope')
  }
  if (!isRecord(value) || !Array.isArray(value.checks) || !Array.isArray(value.criteria)) {
    throw new NativeDeliveryError('INVALID_INPUT', 'Native policy requires checks and criteria arrays')
  }
  const checks = value.checks.map((check: unknown): NativeCheck => {
    if (!isRecord(check)) throw new NativeDeliveryError('INVALID_INPUT', 'Invalid check')
    return {
      id: identifier(check.id, 'check.id'),
      description: requireString(check.description, 'check.description'),
      command: requireString(check.command, 'check.command')
    }
  })
  if (checks.length === 0 || new Set(checks.map(c => c.id)).size !== checks.length) {
    throw new NativeDeliveryError('INVALID_INPUT', 'Checks must be non-empty with unique IDs')
  }
  const criteria = value.criteria.map((criterion: unknown): NativeCriterion => {
    if (!isRecord(criterion)) throw new NativeDeliveryError('INVALID_INPUT', 'Invalid criterion')
    const checkIds = strings(criterion.checkIds, 'criterion.checkIds')
    if (checkIds.some(id => !checks.some(c => c.id === id))) {
      throw new NativeDeliveryError('INVALID_INPUT', 'Criterion references an unknown check')
    }
    return {
      id: identifier(criterion.id, 'criterion.id'),
      description: requireString(criterion.description, 'criterion.description'),
      checkIds
    }
  })
  if (criteria.length === 0 || new Set(criteria.map(c => c.id)).size !== criteria.length) {
    throw new NativeDeliveryError('INVALID_INPUT', 'Criteria must be non-empty with unique IDs')
  }
  const result: NativePolicy = {
    requirements: requireString(value.requirements, 'requirements'),
    scope: strings(value.scope, 'scope'),
    checks,
    checkInputs: strings(value.checkInputs, 'checkInputs'),
    criteria
  }
  if (value.protectedPaths !== undefined) {
    if (!Array.isArray(value.protectedPaths)) throw new NativeDeliveryError('INVALID_INPUT', 'Invalid protectedPaths')
    result.protectedPaths = value.protectedPaths.map((v: unknown) => requireString(v, 'protectedPaths'))
  }
  if (value.evidenceDir !== undefined) result.evidenceDir = requireString(value.evidenceDir, 'evidenceDir')
  if (value.knowledge !== undefined) {
    if (!isRecord(value.knowledge) || Object.keys(value.knowledge).some(key => key !== 'mode')
      || (value.knowledge.mode !== 'off' && value.knowledge.mode !== 'suggest')) {
      throw new NativeDeliveryError('INVALID_INPUT', 'Knowledge policy requires mode off or suggest')
    }
    result.knowledge = { mode: value.knowledge.mode }
  }
  if (value.delivery !== undefined) {
    if (!isRecord(value.delivery) || Object.keys(value.delivery).some(key => key !== 'mode')
      || (value.delivery.mode !== 'gated' && value.delivery.mode !== 'autonomous')) {
      throw new NativeDeliveryError('INVALID_INPUT', 'Delivery policy requires mode gated or autonomous')
    }
    result.delivery = { mode: value.delivery.mode }
  }
  return result
}

export function parseNativeStartPolicy(value: unknown): NativeStartPolicy {
  if (isRecord(value) && 'policy' in value) {
    if (value.schemaVersion === 1) {
      if (!Object.hasOwn(value, 'taste')
        || Object.keys(value).some(key => !['schemaVersion', 'policy', 'taste'].includes(key))) {
        throw new NativeDeliveryError('INVALID_INPUT', 'Invalid native policy/taste envelope')
      }
      return { schemaVersion: 1, policy: parseNativePolicy(value.policy), taste: parseTasteSelection(value.taste) }
    }
    if (value.schemaVersion === 2) {
      if (Object.keys(value).some(key => !['schemaVersion', 'policy', 'playbook', 'taste'].includes(key))
        || (value.playbook === undefined && value.taste === undefined)) {
        throw new NativeDeliveryError('INVALID_INPUT', 'Invalid schemaVersion 2 native policy envelope')
      }
      return {
        schemaVersion: 2,
        policy: parseNativePolicy(value.policy),
        ...(value.playbook !== undefined ? { playbook: parsePlaybookSelection(value.playbook) } : {}),
        ...(value.taste !== undefined ? { taste: parseTasteSelection(value.taste) } : {})
      }
    }
    throw new NativeDeliveryError('INVALID_INPUT', 'Invalid native policy envelope')
  }
  return parseNativePolicy(value)
}

export function isTerminalOutcome(outcome: NativeOutcome): boolean {
  return outcome === 'completed' || outcome === 'failed' || outcome === 'cancelled'
}

export function isCheckTerminal(status: NativeCheckRecord['status']): boolean {
  return status === 'passed' || status === 'failed' || status === 'cancelled'
}


