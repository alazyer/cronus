import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  NativeDeliveryError, isRecord, parseNativePolicy, parseNativeStartPolicy, requireString
} from './contracts.js'
import type {
  NativeAction, NativeCheckRecord, NativeOutcome, NativePolicy, NativeReview,
  NativeRunState, NativeStage, NativeStart, NativeStartPolicy, NativeStatus, ReviewDimension
} from './contracts.js'
import {
  MAX_CAPTURED_OUTPUT_LENGTH, atomicJSON, baselineOutputFlags, canonicalWorktree, digest, fileDigest, inputDigest,
  readJSON, redact, scopedPath, validCheckDuration, validatePaths, within
} from './storage.js'
import { ACTIVATION_PLAN, GUARD_BLOCK_PREFIX, activationReady, createActivation, parseActivation, readInventoryOutput } from './activation.js'
import type { NATIVE_TOOLS } from './session.js'
import { KnowledgeStore } from './knowledge.js'
import type { KnowledgeSource } from './knowledge.js'
import { resolveTaste } from '../taste.js'
import { checkPlanSections, projectPlaybookView, resolvePlaybook } from '../playbook.js'
import { parseTasteProof, planDigest, tasteSubject } from './taste-proof.js'

type BoundCheckRecord = NativeCheckRecord & { artifactDigest?: string }

interface Owner {
  runId: string
  evidenceRoot: string
  token: string
  pid: number
  released: boolean
}

export interface CheckObservation {
  invocationId: string
  command: string
  cwd: string
  passed: boolean
  output: string
  outputAvailable?: boolean
  outputTruncated?: boolean
  cancelled?: boolean
  commandUnchanged?: boolean
  durationMs?: number
}

export interface HostToolAction {
  kind: 'cronus' | 'read' | 'write' | 'shell' | 'unknown'
  paths?: string[]
  recursive?: boolean
  command?: string
  cwd?: string
  background?: boolean
}

function isReadOnlyInvestigation(playbook: NativeRunState['playbook']): boolean {
  return playbook?.source === 'builtin'
    && ['runtime-trace-forensics', 'read-only-investigation'].includes(playbook.id)
}

function isMeasurementPlaybook(playbook: NativeRunState['playbook']): boolean {
  return playbook?.source === 'builtin'
    && ['performance-investigation', 'metric-improvement'].includes(playbook.id)
}

function safeRealpath(target: string): string | undefined {
  try {
    return fs.realpathSync(target)
  } catch {
    return undefined
  }
}

function enumeration<T extends string>(value: unknown, values: readonly T[], name: string): T {
  for (const candidate of values) if (value === candidate) return candidate
  throw new NativeDeliveryError('INVALID_RECORD', `Invalid ${name}`)
}

function integer(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new NativeDeliveryError('INVALID_INPUT', 'Expected a non-negative integer revision')
  }
  return value
}

function parseState(value: unknown): NativeRunState {
  if (!isRecord(value) || (value.schemaVersion !== 1 && value.schemaVersion !== 2 && value.schemaVersion !== 3 && value.schemaVersion !== 4) || !Array.isArray(value.checks)
    || !Array.isArray(value.reviews) || !Array.isArray(value.operations) || !Array.isArray(value.decisions)) {
    throw new NativeDeliveryError('INVALID_RECORD', 'Unsupported or malformed run state')
  }
  const checks = value.checks.map((v: unknown): NativeCheckRecord => {
    if (!isRecord(v)) throw new NativeDeliveryError('INVALID_RECORD', 'Invalid check record')
    const record: BoundCheckRecord = {
      id: requireString(v.id, 'check.id'),
      status: enumeration(v.status, ['pending', 'running', 'passed', 'failed', 'unverified', 'cancelled'], 'check status')
    }
    for (const key of ['invocationId', 'inputDigest', 'artifact', 'artifactDigest', 'reason'] as const) {
      if (v[key] !== undefined) record[key] = requireString(v[key], key)
    }
    if (v.durationMs !== undefined) {
      if (!validCheckDuration(v.durationMs)) {
        throw new NativeDeliveryError('INVALID_RECORD', 'Invalid saved native check durationMs')
      }
      record.durationMs = v.durationMs
    }
    return record
  })
  const reviews = value.reviews.map((v: unknown): NativeReview => {
    if (!isRecord(v) || typeof v.passed !== 'boolean') throw new NativeDeliveryError('INVALID_RECORD', 'Invalid review record')
    return {
      dimension: enumeration(v.dimension, ['requirement', 'correctness', 'security'], 'review dimension'),
      passed: v.passed,
      notes: requireString(v.notes, 'review.notes'),
      reviewer: requireString(v.reviewer, 'review.reviewer'),
      provenance: enumeration(v.provenance, ['human', 'independent-context'], 'review provenance'),
      inputDigest: requireString(v.inputDigest, 'review.inputDigest'),
      artifact: requireString(v.artifact, 'review.artifact')
    }
  })
  const state: NativeRunState = {
    schemaVersion: value.schemaVersion,
    id: requireString(value.id, 'run.id'),
    root: requireString(value.root, 'run.root'),
    evidenceRoot: requireString(value.evidenceRoot, 'run.evidenceRoot'),
    host: requireString(value.host, 'run.host'),
    sessionId: requireString(value.sessionId, 'run.sessionId'),
    level: enumeration(value.level, ['L1', 'L2'], 'level'),
    stage: enumeration<NativeStage>(value.stage, ['understand', 'plan', 'implement', 'verify', 'review', 'finalize'], 'stage'),
    outcome: enumeration<NativeOutcome>(value.outcome, ['active', 'blocked', 'failed', 'completed', 'cancelling', 'cancelled'], 'outcome'),
    revision: integer(value.revision),
    createdAt: requireString(value.createdAt, 'createdAt'),
    updatedAt: requireString(value.updatedAt, 'updatedAt'),
    policy: parseNativePolicy(value.policy),
    requirementDigest: requireString(value.requirementDigest, 'requirementDigest'),
    baselineInputDigest: requireString(value.baselineInputDigest, 'baselineInputDigest'),
    approvedCheckDigest: requireString(value.approvedCheckDigest, 'approvedCheckDigest'),
    checks,
    reviews,
    operations: value.operations.map((v: unknown) => {
      if (!isRecord(v)) throw new NativeDeliveryError('INVALID_RECORD', 'Invalid operation receipt')
      return {
        id: requireString(v.id, 'operation.id'),
        kind: requireString(v.kind, 'operation.kind'),
        revision: integer(v.revision),
        requestDigest: requireString(v.requestDigest, 'operation.requestDigest')
      }
    }),
    decisions: value.decisions.map((v: unknown) => {
      if (!isRecord(v)) throw new NativeDeliveryError('INVALID_RECORD', 'Invalid decision receipt')
      return {
        kind: requireString(v.kind, 'decision.kind'), revision: integer(v.revision),
        subjectDigest: requireString(v.subjectDigest, 'decision.subjectDigest'),
        actor: requireString(v.actor, 'decision.actor'), at: requireString(v.at, 'decision.at')
      }
    })
  }
  for (const key of ['policyPath', 'policyFileDigest', 'verifiedInputDigest', 'blocker', 'finalArtifact'] as const) {
    if (value[key] !== undefined) state[key] = requireString(value[key], key)
  }
  if (value.activation !== undefined) state.activation = parseActivation(value.activation)
  else if (state.schemaVersion !== 1) throw new NativeDeliveryError('INVALID_RECORD', 'Activation evidence is required')
  if (value.recoveryPending !== undefined) {
    if (typeof value.recoveryPending !== 'boolean') throw new NativeDeliveryError('INVALID_RECORD', 'Invalid recovery flag')
    state.recoveryPending = value.recoveryPending
  }
  if (value.plan !== undefined) {
    if (!isRecord(value.plan) || typeof value.plan.approved !== 'boolean') {
      throw new NativeDeliveryError('INVALID_RECORD', 'Invalid plan')
    }
    state.plan = {
      artifact: requireString(value.plan.artifact, 'plan.artifact'),
      digest: requireString(value.plan.digest, 'plan.digest'),
      approved: value.plan.approved
    }
  }
  parseTasteProof(value, state)
  return state
}

function parseOwner(value: unknown): Owner {
  if (!isRecord(value) || typeof value.pid !== 'number' || !Number.isInteger(value.pid)
    || value.pid <= 0 || typeof value.released !== 'boolean') {
    throw new NativeDeliveryError('INVALID_RECORD', 'Malformed worktree ownership record')
  }
  return {
    runId: requireString(value.runId, 'owner.runId'),
    evidenceRoot: requireString(value.evidenceRoot, 'owner.evidenceRoot'),
    token: requireString(value.token, 'owner.token'),
    pid: value.pid,
    released: value.released
  }
}

export function readNativePolicy(root: string, filename = 'cronus.native.json'): NativeStartPolicy {
  return parseNativeStartPolicy(readJSON(scopedPath(canonicalWorktree(root), filename)))
}

export function previewNativeStart(directory: string, filename = 'cronus.native.json') {
  const root = canonicalWorktree(directory)
  const startPolicy = readNativePolicy(root, filename)
  const policy = 'policy' in startPolicy ? startPolicy.policy : startPolicy
  const taste = resolveTaste(root, 'policy' in startPolicy ? startPolicy.taste : undefined)
  const playbook = resolvePlaybook(root, 'policy' in startPolicy && startPolicy.schemaVersion === 2 ? startPolicy.playbook : undefined)
  validatePaths(root, policy)
  return {
    policy,
    ...(taste ? { taste } : {}),
    ...(playbook ? { playbook } : {}),
    policyDigest: fileDigest(scopedPath(root, filename)),
    requirementDigest: fileDigest(scopedPath(root, policy.requirements)),
    inputDigest: inputDigest(root, policy),
    activation: ACTIVATION_PLAN,
    knowledge: { mode: policy.knowledge?.mode ?? 'off' }
  }
}

/** Host tools execute checks; only their observed, bound results become evidence. */
export class NativeDelivery {
  readonly root: string
  private readonly token = randomUUID()
  private readonly lock: string
  private owner: Owner | undefined

  constructor(directory: string) {
    this.root = canonicalWorktree(directory)
    this.lock = scopedPath(this.root, '.cronus-evidence/control/writer')
  }

  private activeOwner(): Owner {
    const owner = parseOwner(readJSON(path.join(this.lock, 'owner.json')))
    if (!/^run-[0-9a-f-]{36}$/.test(owner.runId)) throw new NativeDeliveryError('INVALID_RECORD', 'Invalid run ID')
    scopedPath(this.root, path.relative(this.root, owner.evidenceRoot))
    return owner
  }

  private filename(owner: Owner): string {
    return path.join(owner.evidenceRoot, 'runs', owner.runId, 'state.json')
  }

  private load(own = false): NativeRunState {
    const owner = this.activeOwner()
    if (own && (owner.token !== this.token || owner.released)) {
      throw new NativeDeliveryError('CONFLICT', 'Another host owns this worktree; use explicit recovery after it releases ownership')
    }
    const state = parseState(readJSON(this.filename(owner)))
    if (state.root !== this.root || state.id !== owner.runId || state.evidenceRoot !== owner.evidenceRoot) {
      throw new NativeDeliveryError('INVALID_RECORD', 'Run identity does not match this worktree')
    }
    if (validatePaths(this.root, state.policy) !== owner.evidenceRoot) {
      throw new NativeDeliveryError('INVALID_RECORD', 'Run output location changed')
    }
    if (state.taste || state.playbook) new KnowledgeStore(this.root).source({
      runId: state.id, evidenceDir: path.relative(this.root, state.evidenceRoot)
    })
    return state
  }

  private save(state: NativeRunState): void {
    const owner = this.activeOwner()
    if (owner.token !== this.token || owner.released) throw new NativeDeliveryError('CONFLICT', 'Run ownership changed')
    const previous = parseState(readJSON(this.filename(owner)))
    if (previous.revision !== state.revision) throw new NativeDeliveryError('STALE_REVISION', 'Run revision changed')
    state.revision++
    state.updatedAt = new Date().toISOString()
    atomicJSON(this.filename(owner), state)
  }

  private artifact(state: NativeRunState, kind: string, data: unknown): string {
    const filename = path.join(state.evidenceRoot, 'runs', state.id, `${kind}-${randomUUID()}.json`)
    atomicJSON(filename, data)
    const relative = path.relative(this.root, filename)
    state.activation?.generatedPaths.push(relative)
    return relative
  }

  private fresh(state: NativeRunState): void {
    const current = fileDigest(scopedPath(this.root, state.policy.requirements))
    if (current !== state.requirementDigest) {
      throw new NativeDeliveryError('STALE_REQUIREMENTS', 'Requirements changed; cancel and start a reconciled run with a new baseline')
    }
    if (state.policyPath && fileDigest(scopedPath(this.root, state.policyPath)) !== state.policyFileDigest) {
      throw new NativeDeliveryError('STALE_POLICY', 'Approved native policy changed; restart with explicit approval')
    }
  }

  private checkDigest(policy: NativePolicy): string {
    return inputDigest(this.root, { ...policy, scope: policy.checkInputs })
  }

  private decision(state: NativeRunState, kind: string, subjectDigest: string, authority: 'human' | 'agent' = 'human'): void {
    state.decisions.push({
      kind, revision: state.revision, subjectDigest,
      actor: `${authority}:${state.host}:${state.sessionId}`, at: new Date().toISOString(),
      ...(state.taste ? { tasteDigest: state.taste.digest } : {}),
      ...(state.playbook ? { playbookDigest: state.playbook.digest } : {})
    })
  }

  private autonomous(state: NativeRunState): boolean {
    return state.policy.delivery?.mode === 'autonomous'
  }

  /** Autonomous policies re-approve changed check inputs as recorded agent decisions; gated policies demand a human. */
  private ensureApprovedChecks(state: NativeRunState): void {
    if (this.checkDigest(state.policy) === state.approvedCheckDigest) return
    if (!this.autonomous(state)) {
      throw new NativeDeliveryError('CHECK_APPROVAL_REQUIRED', 'Check scripts/configuration changed; human /cronus approve-checks is required')
    }
    if (state.checks.some(c => c.status === 'running')) throw new NativeDeliveryError('BUSY', 'Checks are running')
    state.approvedCheckDigest = this.checkDigest(state.policy)
    this.decision(state, 'approve-checks', state.approvedCheckDigest, 'agent')
    state.checks = []
    state.reviews = []
    delete state.verifiedInputDigest
  }

  private reconciled(state: NativeRunState): void {
    if (!state.recoveryPending) return
    if (!this.autonomous(state)) {
      throw new NativeDeliveryError('RECOVERY_REQUIRED', 'Uncertain prior execution requires human /cronus reconcile <revision>; do not replay it automatically')
    }
    this.decision(state, 'reconcile-stopped-work-and-side-effects', inputDigest(this.root, state.policy), 'agent')
    state.recoveryPending = false
    state.blocker = 'Prior execution reconciled autonomously; request fresh verification'
    if (state.activation && !activationReady(state.activation)) state.outcome = 'active'
    this.save(state)
  }

  private activated(state: NativeRunState): void {
    if (!activationReady(state.activation)) {
      throw new NativeDeliveryError('ACTIVATION_REQUIRED', 'Native activation probes and the initial Git inventory are required before advancing')
    }
  }

  private baselineChecks(state: NativeRunState): NonNullable<NativeStatus['baseline']>['checks'] {
    return (state.baseline?.checks ?? []).map(check => {
      const filename = scopedPath(this.root, check.artifact)
      if (fileDigest(filename) !== check.artifactDigest) {
        throw new NativeDeliveryError('INVALID_EVIDENCE', 'Baseline check artifact changed')
      }
      const record = readJSON(filename)
      if (!isRecord(record) || typeof record.output !== 'string'
        || (record.outputTruncated !== undefined && typeof record.outputTruncated !== 'boolean')
        || (record.outputUnavailable !== undefined && typeof record.outputUnavailable !== 'boolean')) {
        throw new NativeDeliveryError('INVALID_EVIDENCE', 'Baseline check output is unavailable')
      }
      return {
        id: check.id, status: check.status, artifact: check.artifact, output: record.output,
        ...baselineOutputFlags(record.output, record.outputTruncated, record.outputUnavailable)
      }
    })
  }

  private baselineIssue(state: NativeRunState): string | undefined {
    const baseline = state.baseline
    if (!baseline || state.policy.checks.some(check => !baseline.checks.some(record => record.id === check.id))) {
      return 'Complete all baseline checks before editing or final verification'
    }
    const checks = this.baselineChecks(state)
    if (checks.some(check => check.outputUnavailable)) {
      return 'Baseline output unavailable; retry with cronus_implemented baseline: true and cronus_verify, or start a new run with observable approved checks'
    }
    if (checks.some(check => check.outputTruncated)) {
      return 'Baseline output truncated; retry with cronus_implemented baseline: true and cronus_verify, or start a new run with quieter approved checks'
    }
    return undefined
  }

  private executionRecords(state: NativeRunState): NativeCheckRecord[] {
    return [...state.checks, ...(state.activation?.probes ?? [])]
  }

  private revision(state: NativeRunState, expected: number): void {
    if (integer(expected) !== state.revision) throw new NativeDeliveryError('STALE_REVISION', 'Refresh status before changing this run')
    if (['completed', 'cancelled'].includes(state.outcome)) throw new NativeDeliveryError('TERMINAL_RUN', 'This run is terminal')
  }

  private receipt(state: NativeRunState, request: { kind: string; operationId: string; expectedRevision: number }): boolean {
    requireString(request.operationId, 'operationId')
    const existing = state.operations.find(op => op.id === request.operationId)
    if (existing) {
      if (existing.requestDigest !== digest(JSON.stringify(request))) {
        throw new NativeDeliveryError('OPERATION_CONFLICT', 'Operation ID was already used for a different request')
      }
      return true
    }
    this.revision(state, request.expectedRevision)
    return false
  }

  private finishOperation(state: NativeRunState, request: { kind: string; operationId: string }): NativeStatus {
    state.operations.push({
      id: request.operationId, kind: request.kind, revision: state.revision + 1,
      requestDigest: digest(JSON.stringify(request))
    })
    this.save(state)
    return this.view(state)
  }

  start(input: NativeStart): NativeStatus {
    const level = enumeration(input.level, ['L1', 'L2'], 'native level')
    const startPolicy = parseNativeStartPolicy(input.policy)
    const policy = 'policy' in startPolicy ? startPolicy.policy : startPolicy
    const taste = resolveTaste(this.root, 'policy' in startPolicy ? startPolicy.taste : undefined)
    const playbook = resolvePlaybook(this.root, 'policy' in startPolicy && startPolicy.schemaVersion === 2 ? startPolicy.playbook : undefined)
    if (playbook && playbook.minLevel === 'L2' && level !== 'L2') {
      throw new NativeDeliveryError(
        'PLAYBOOK_LEVEL_REQUIRED',
        `Playbook "${playbook.id}" requires delivery level L2`,
        'Start with /cronus start L2'
      )
    }
    const evidenceRoot = validatePaths(this.root, policy)
    const now = new Date().toISOString()
    const state: NativeRunState = {
      schemaVersion: playbook ? 4 : taste ? 3 : 2,
      ...(taste ? { taste } : {}),
      ...(playbook ? { playbook, consecutiveVerifyFailures: 0, verifyWaveFailed: false } : {}),
      id: `run-${randomUUID()}`, root: this.root, evidenceRoot,
      host: requireString(input.host, 'host'), sessionId: requireString(input.sessionId, 'sessionId'),
      level, stage: 'understand', outcome: 'active', revision: 0,
      createdAt: now, updatedAt: now, policy,
      requirementDigest: fileDigest(scopedPath(this.root, policy.requirements)),
      baselineInputDigest: inputDigest(this.root, policy),
      approvedCheckDigest: this.checkDigest(policy),
      checks: [], reviews: [], operations: [], decisions: []
    }
    state.activation = createActivation(state.baselineInputDigest)
    state.activation.generatedPaths.push(
      path.relative(this.root, path.join(state.evidenceRoot, 'runs', state.id, 'state.json')),
      path.relative(this.root, path.join(this.lock, 'owner.json'))
    )
    if (input.policyPath) {
      state.policyPath = input.policyPath
      state.policyFileDigest = fileDigest(scopedPath(this.root, input.policyPath))
    }
    this.decision(state, 'start', tasteSubject(state, 'start'))
    fs.mkdirSync(path.dirname(this.lock), { recursive: true, mode: 0o700 })
    let replacing = false
    try {
      fs.mkdirSync(this.lock, { mode: 0o700 })
    } catch (error) {
      if (isRecord(error) && error.code === 'EEXIST') {
        const previous = this.load()
        if (!['completed', 'cancelled'].includes(previous.outcome)) {
          throw new NativeDeliveryError('CONFLICT', 'A run already owns this worktree; inspect or explicitly resume it')
        }
        try {
          fs.mkdirSync(path.join(this.lock, 'recovery'))
        } catch (claimError) {
          if (isRecord(claimError) && claimError.code === 'EEXIST') {
            throw new NativeDeliveryError('CONFLICT', 'Another host is changing worktree ownership')
          }
          throw claimError
        }
        replacing = true
        if (!['completed', 'cancelled'].includes(this.load().outcome)) {
          fs.rmdirSync(path.join(this.lock, 'recovery'))
          throw new NativeDeliveryError('CONFLICT', 'Worktree ownership changed')
        }
      } else throw error
    }
    const owner: Owner = {
      runId: state.id, evidenceRoot, token: this.token, pid: process.pid, released: false
    }
    let published = false
    try {
      atomicJSON(this.filename(owner), state)
      atomicJSON(path.join(this.lock, 'owner.json'), owner, () => {
        published = true
        this.owner = owner
      })
    } catch (error) {
      if (!replacing && !published) fs.rmSync(this.lock, { recursive: true, force: true })
      throw new NativeDeliveryError('STORAGE_ERROR', `Cannot publish native run: ${String(error)}`)
    } finally {
      if (replacing) fs.rmdirSync(path.join(this.lock, 'recovery'))
    }
    return this.view(state)
  }

  status(): NativeStatus {
    return this.view(this.load())
  }

  knowledgeContext(): { source: KnowledgeSource; policy: NativePolicy } {
    const state = this.load(true)
    if (['completed', 'cancelled', 'cancelling'].includes(state.outcome)) {
      throw new NativeDeliveryError('TERMINAL_RUN', 'Knowledge access requires an active run or explicit human maintenance')
    }
    this.fresh(state)
    this.reconciled(state)
    this.activated(state)
    if (state.policy.knowledge?.mode !== 'suggest') {
      throw new NativeDeliveryError('KNOWLEDGE_DISABLED', 'Enable knowledge.mode suggest in an explicitly approved native policy')
    }
    return {
      source: { runId: state.id, evidenceDir: path.relative(this.root, state.evidenceRoot) },
      policy: state.policy
    }
  }

  knowledgeSource(expectedRevision: number, operationId: string, contentDigest: string): KnowledgeSource {
    const context = this.knowledgeContext()
    const state = this.load(true)
    const request = { kind: 'knowledge-propose', expectedRevision, operationId, contentDigest }
    if (this.receipt(state, request)) return context.source
    if (state.verifiedInputDigest !== inputDigest(this.root, state.policy)
      || state.checks.length !== state.policy.checks.length || state.checks.some(check => check.status !== 'passed')) {
      throw new NativeDeliveryError('UNVERIFIED', 'Knowledge proposals require current observed verification evidence')
    }
    return context.source
  }

  registerKnowledgeArtifact(expectedRevision: number, operationId: string, contentDigest: string): void {
    const state = this.load(true)
    const request = { kind: 'knowledge-propose', expectedRevision, operationId, contentDigest }
    if (this.receipt(state, request)) return
    const filename = '.cronus-evidence/knowledge/records.json'
    if (!state.activation?.generatedPaths.includes(filename)) {
      state.activation?.generatedPaths.push(filename)
    }
    this.finishOperation(state, request)
  }

  observeWorkflowTool(name: (typeof NATIVE_TOOLS)[number]['name']): void {
    const state = this.load(true)
    const capability = state.activation?.capabilities.find(c => c.name === 'workflow-tools')
    if (!capability || capability.status !== 'pending') return
    capability.status = 'observed'
    capability.detail = `Native workflow handler executed: ${name}`
    this.finishActivation(state)
    this.save(state)
  }

  private finishActivation(state: NativeRunState): void {
    if (!activationReady(state.activation) || state.recoveryPending) return
    if (state.stage === 'understand') state.stage = 'plan'
    state.outcome = 'active'
    delete state.blocker
  }

  advance(action: NativeAction): NativeStatus {
    const state = this.load(true)
    if (this.receipt(state, action)) return this.view(state)
    this.fresh(state)
    this.reconciled(state)
    this.activated(state)
    if (state.checks.some(c => c.status === 'running')) {
      throw new NativeDeliveryError('BUSY', 'Wait for host-owned checks to settle before changing the workflow')
    }
    switch (action.kind) {
      case 'plan': {
        requireString(action.content, 'plan')
        if (action.advisoryNotes !== undefined) requireString(action.advisoryNotes, 'plan advisoryNotes')
        if (state.playbook) {
          const missing = checkPlanSections(action.content, state.playbook.requiredPlanSections)
          if (missing.length > 0) {
            throw new NativeDeliveryError(
              'PLAN_INCOMPLETE',
              `Plan for playbook "${state.playbook.id}" is missing required non-empty sections: ${missing.map(s => `## ${s}`).join(', ')}`,
              'Add non-empty ## headings for each required playbook section and resubmit cronus_plan'
            )
          }
        }
        const context = {
          ...(state.taste ? { tasteDigest: state.taste.digest } : {}),
          ...(state.playbook ? { playbookDigest: state.playbook.digest } : {})
        }
        state.plan = {
          artifact: this.artifact(state, 'plan', {
            content: action.content,
            ...(action.advisoryNotes !== undefined ? { advisoryNotes: action.advisoryNotes } : {}),
            ...context
          }),
          digest: planDigest(action.content, action.advisoryNotes, state.taste?.digest, state.playbook?.digest), approved: false,
          ...context
        }
        if (this.autonomous(state)) {
          state.plan.approved = true
          this.decision(state, 'approve-plan', tasteSubject(state, 'approve-plan'), 'agent')
          if (state.playbook) {
            state.consecutiveVerifyFailures = 0
            state.verifyWaveFailed = false
          }
          state.stage = 'implement'
          state.outcome = 'active'
          delete state.blocker
        } else {
          state.stage = 'plan'
          state.outcome = 'blocked'
          state.blocker = 'Human approval of the current plan is required'
        }
        state.checks = []
        state.reviews = []
        if (state.baseline) state.baseline.recording = false
        delete state.verifiedInputDigest
        break
      }
      case 'implementation-complete': {
        if (!state.plan?.approved) throw new NativeDeliveryError('PLAN_NOT_APPROVED', 'The current plan has not been approved')
        if (action.baseline !== undefined && typeof action.baseline !== 'boolean') {
          throw new NativeDeliveryError('INVALID_INPUT', 'baseline must be a boolean')
        }
        if (action.baseline) {
          if (!isMeasurementPlaybook(state.playbook)) {
            throw new NativeDeliveryError('INVALID_ACTION', 'Baseline waves require a built-in performance or metric playbook')
          }
          if (inputDigest(this.root, state.policy) !== state.baselineInputDigest) {
            throw new NativeDeliveryError('INVALID_BASELINE', 'Capture the baseline before changing approved inputs')
          }
          state.baseline = {
            planDigest: state.plan.digest, inputDigest: state.baselineInputDigest,
            productDigest: inputDigest(this.root, { ...state.policy, checkInputs: [] }), recording: true, checks: []
          }
        } else if (state.baseline?.recording && state.baseline.planDigest === state.plan.digest) {
          const issue = this.baselineIssue(state)
          if (issue) throw new NativeDeliveryError('BASELINE_MISSING', issue)
          if (inputDigest(this.root, { ...state.policy, checkInputs: [] }) === state.baseline.productDigest) {
            throw new NativeDeliveryError('BASELINE_CHANGE_REQUIRED', 'Make the approved product change before final verification')
          }
          state.baseline.recording = false
        }
        state.stage = 'verify'
        state.outcome = 'active'
        state.checks = []
        state.reviews = []
        delete state.verifiedInputDigest
        delete state.blocker
        break
      }
      case 'finalize': {
        if (state.baseline && state.baseline.planDigest === state.plan?.digest) {
          const issue = this.baselineIssue(state)
          if (issue) throw new NativeDeliveryError('BASELINE_MISSING', issue)
          if (state.baseline.recording
            || inputDigest(this.root, { ...state.policy, checkInputs: [] }) === state.baseline.productDigest) {
            throw new NativeDeliveryError('BASELINE_CHANGE_REQUIRED', 'A baseline alone cannot complete the approved change')
          }
        }
        const status = this.view(state)
        if (status.criteria.some(c => c.outcome !== 'passed') || state.checks.length !== state.policy.checks.length
          || state.checks.some(c => c.status !== 'passed')) {
          throw new NativeDeliveryError('UNVERIFIED', 'Current mandatory verification and AC evidence are required')
        }
        const currentDigest = inputDigest(this.root, state.policy)
        if (state.verifiedInputDigest !== currentDigest) throw new NativeDeliveryError('STALE_EVIDENCE', 'Product inputs changed after verification')
        if (state.level === 'L2' && !this.reviewsPassed(state, currentDigest)) {
          throw new NativeDeliveryError('UNVERIFIED_REVIEW', 'Current independent/human requirement, correctness and security reviews are required')
        }
        state.stage = 'finalize'
        state.outcome = 'completed'
        delete state.blocker
        state.finalArtifact = this.artifact(state, 'signoff', {
          schemaVersion: 1, runId: state.id, root: state.root, level: state.level,
          ...(state.taste ? { tasteDigest: state.taste.digest } : {}),
          ...(state.playbook ? { playbookDigest: state.playbook.digest } : {}),
          requirementDigest: state.requirementDigest, inputDigest: currentDigest,
          achieved: state.level === 'L1' ? 'local_verified' : 'review_completed',
          criteria: status.criteria,
          checks: state.checks.map((check: BoundCheckRecord) => {
            const { artifactDigest: _artifactDigest, ...record } = check
            return record
          }),
          reviews: state.reviews,
          activation: state.activation,
          assurance: 'Local cooperative-host verification; not OS isolation or deployment authorization'
        })
        break
      }
      default:
        throw new NativeDeliveryError('INVALID_ACTION', 'Unsupported delivery action')
    }
    return this.finishOperation(state, action)
  }

  /** Call only from the host's human command/approval channel, never an agent tool. */
  approvePlan(expectedRevision: number): NativeStatus {
    const state = this.load(true)
    this.revision(state, expectedRevision)
    this.fresh(state)
    this.activated(state)
    if (!state.plan || state.stage !== 'plan') throw new NativeDeliveryError('NO_PLAN', 'Submit a plan before approving it')
    state.plan.approved = true
    this.decision(state, 'approve-plan', tasteSubject(state, 'approve-plan'))
    if (state.playbook) {
      state.consecutiveVerifyFailures = 0
      state.verifyWaveFailed = false
    }
    state.stage = 'implement'
    state.outcome = 'active'
    delete state.blocker
    this.save(state)
    return this.view(state)
  }

  approveChecks(expectedRevision: number): NativeStatus {
    const state = this.load(true)
    this.revision(state, expectedRevision)
    this.fresh(state)
    this.activated(state)
    if (state.checks.some(c => c.status === 'running')) throw new NativeDeliveryError('BUSY', 'Checks are running')
    state.approvedCheckDigest = this.checkDigest(state.policy)
    this.decision(state, 'approve-checks', state.approvedCheckDigest)
    state.checks = []
    state.reviews = []
    delete state.verifiedInputDigest
    this.save(state)
    return this.view(state)
  }

  verify(operationId: string, expectedRevision: number): NativeStatus {
    const state = this.load(true)
    const request = { kind: 'verify', operationId, expectedRevision }
    if (this.receipt(state, request)) return this.view(state)
    this.fresh(state)
    this.reconciled(state)
    this.activated(state)
    if (!state.plan?.approved || !['verify', 'review', 'finalize'].includes(state.stage)) {
      throw new NativeDeliveryError('INVALID_STAGE', 'Complete the approved implementation before verification')
    }
    if (state.checks.some(c => c.status === 'running')) throw new NativeDeliveryError('BUSY', 'A host check is still running')
    this.ensureApprovedChecks(state)
    if (state.baseline?.recording
      && (inputDigest(this.root, state.policy) !== state.baseline.inputDigest
        || inputDigest(this.root, { ...state.policy, checkInputs: [] }) !== state.baseline.productDigest)) {
      throw new NativeDeliveryError('INVALID_BASELINE', 'Baseline inputs changed before measurement')
    }
    state.stage = 'verify'
    state.outcome = 'active'
    if (state.playbook) state.verifyWaveFailed = false
    if (state.baseline?.recording) state.baseline.checks = []
    state.checks = state.policy.checks.map(c => ({ id: c.id, status: 'pending' }))
    state.reviews = []
    delete state.verifiedInputDigest
    delete state.blocker
    return this.finishOperation(state, request)
  }

  guard(action: HostToolAction): string | undefined {
    const state = this.load(true)
    if (['completed', 'cancelled'].includes(state.outcome)) return undefined
    if (action.kind === 'cronus') return undefined
    if (state.recoveryPending && action.kind !== 'read' && !this.autonomous(state)) return 'Human reconciliation of uncertain execution is required'
    if (state.outcome === 'cancelling') return 'Cronus is waiting for cancellation of host-owned checks'
    this.fresh(state)
    if (action.kind === 'unknown') return 'Unclassified tool cannot run inside a managed Cronus run'
    if (!activationReady(state.activation) && action.kind !== 'read') {
      const activation = state.activation
      if (action.kind === 'shell' && activation && state.outcome === 'active'
        && !action.background
        && (!action.cwd || safeRealpath(action.cwd) === this.root)
        && inputDigest(this.root, state.policy) === activation.baselineInputDigest) {
        const guard = activation.probes[0]!
        const inventory = activation.probes[1]!
        if (guard.status === 'pending' && action.command === guard.command) {
          return GUARD_BLOCK_PREFIX + activation.nonce + ': expected harmless activation denial'
        }
        if (guard.status === 'passed' && inventory.status === 'pending' && action.command === inventory.command) return undefined
      }
      return 'Native activation probes and the initial Git inventory are required before implementation'
    }
    if (action.kind === 'shell') {
      if (action.background) return 'Background shell execution cannot establish terminal Cronus check evidence'
      if (this.checkDigest(state.policy) !== state.approvedCheckDigest && !this.autonomous(state)) return 'Check executable inputs changed; renewed human approval required'
      if (action.cwd && safeRealpath(action.cwd) !== this.root) return 'Checks must run at the canonical worktree root'
      const approved = state.outcome === 'active' && state.stage === 'verify' && state.checks.some(c =>
        c.status === 'pending' && state.policy.checks.some(p => p.id === c.id && p.command === action.command))
      return approved ? undefined : 'Managed runs allow only the exact pending verification commands in the native shell; use scoped native editing tools'
    }
    if (action.kind === 'write' && isReadOnlyInvestigation(state.playbook)) {
      return 'This investigation playbook does not allow native file edits'
    }
    if (!action.paths?.length) return 'Native path information is required for a scoped tool'
    const protectedPaths = ['.git', '.cronus-evidence', '.env', ...(state.policy.protectedPaths ?? [])]
      .map(p => scopedPath(this.root, p))
    protectedPaths.push(state.evidenceRoot)
    for (const target of action.paths) {
      const absolute = path.isAbsolute(target) ? target : path.resolve(this.root, target)
      if (action.kind === 'read' && absolute === this.root) {
        if (action.recursive) return 'Content search overlaps protected Cronus/repository metadata; choose a narrower path'
        continue
      }
      const resolved = scopedPath(this.root, path.relative(this.root, absolute))
      if (protectedPaths.some(p => within(p, resolved)
        || (action.kind === 'read' && action.recursive === true && within(resolved, p)))) {
        return 'Tool targets protected Cronus/repository metadata'
      }
      if (action.kind === 'write') {
        if (state.baseline?.recording) {
          const issue = this.baselineIssue(state)
          if (issue) return issue
        }
        if (resolved === scopedPath(this.root, state.policy.requirements)
          || (state.policyPath && resolved === scopedPath(this.root, state.policyPath))) {
          return 'Frozen requirement/policy changes require a new approved run'
        }
        if ((state.taste && resolved === scopedPath(this.root, state.taste.catalogPath))
          || (state.playbook && resolved === scopedPath(this.root, state.playbook.catalogPath ?? 'cronus.playbooks.json'))) {
          return 'Frozen governance catalog changes require a new approved run'
        }
        if (!state.plan?.approved || state.stage === 'plan') return 'Approve the plan before editing'
        if (!state.policy.scope.some(p => within(scopedPath(this.root, p), resolved))) return 'Write is outside the approved product scope'
        if (state.checks.some(c => c.status === 'running')) return 'Do not edit product inputs while verification runs'
      }
    }
    return undefined
  }

  claimCheck(invocationId: string, command: string, cwd: string): boolean {
    const state = this.load(true)
    this.fresh(state)
    if (this.checkDigest(state.policy) !== state.approvedCheckDigest) {
      this.ensureApprovedChecks(state)
      this.save(state)
    }
    if (!activationReady(state.activation) && state.activation) {
      this.reconciled(state)
      if (safeRealpath(cwd) !== this.root || state.outcome !== 'active'
        || inputDigest(this.root, state.policy) !== state.activation.baselineInputDigest) return false
      if (state.activation.probes.some(p => p.invocationId === invocationId)) {
        throw new NativeDeliveryError('DUPLICATE_INVOCATION', 'Activation invocation was already claimed')
      }
      const probe = state.activation.probes.find(p => p.command === command && p.status === 'pending')
      if (!probe || (probe.id === 'activation-inventory' && state.activation.probes[0]?.status !== 'passed')) return false
      probe.status = 'running'
      probe.invocationId = requireString(invocationId, 'invocationId')
      probe.inputDigest = state.activation.baselineInputDigest
      this.save(state)
      return true
    }
    if (safeRealpath(cwd) !== this.root || state.stage !== 'verify' || state.outcome !== 'active') return false
    if (this.executionRecords(state).some(c => c.invocationId === invocationId)) {
      throw new NativeDeliveryError('DUPLICATE_INVOCATION', 'A native invocation may be claimed only once')
    }
    const check = state.checks.find(c => c.status === 'pending'
      && state.policy.checks.some(p => p.id === c.id && p.command === command))
    if (!check) return false
    check.status = 'running'
    check.invocationId = requireString(invocationId, 'invocationId')
    check.inputDigest = inputDigest(this.root, state.policy)
    this.save(state)
    return true
  }

  /** Only the adapter's canonical native result event may call this method. */
  observeCheck(observation: CheckObservation): NativeStatus {
    if (typeof observation.passed !== 'boolean' || typeof observation.output !== 'string'
      || (observation.outputAvailable !== undefined && typeof observation.outputAvailable !== 'boolean')
      || (observation.outputTruncated !== undefined && typeof observation.outputTruncated !== 'boolean')) {
      throw new NativeDeliveryError('INVALID_RESULT', 'Native result must contain an explicit Boolean outcome and text output')
    }
    if (observation.durationMs !== undefined && !validCheckDuration(observation.durationMs)) {
      throw new NativeDeliveryError('INVALID_RESULT', 'Native durationMs must be finite and between 0 and Number.MAX_SAFE_INTEGER')
    }
    const state = this.load(true)
    const probe = state.activation?.probes.find(p => p.invocationId === observation.invocationId)
    if (probe) return this.observeActivation(state, probe, observation)
    const check: BoundCheckRecord | undefined = state.checks.find(c => c.invocationId === observation.invocationId)
    const definition = state.policy.checks.find(c => c.id === check?.id)
    if (!check || !definition || definition.command !== observation.command
      || safeRealpath(observation.cwd) !== this.root) {
      throw new NativeDeliveryError('UNBOUND_RESULT', 'No matching native check invocation')
    }
    if (check.status !== 'running') return this.view(state)
    const currentDigest = inputDigest(this.root, state.policy)
    const requirementChanged = fileDigest(scopedPath(this.root, state.policy.requirements)) !== state.requirementDigest
    const policyChanged = Boolean(state.policyPath
      && fileDigest(scopedPath(this.root, state.policyPath)) !== state.policyFileDigest)
    check.artifact = this.artifact(state, 'check', {
      runId: state.id, checkId: check.id, invocationId: observation.invocationId,
      command: definition.command, cwd: this.root, inputDigest: check.inputDigest,
      passed: observation.passed, cancelled: observation.cancelled ?? false,
      output: redact(observation.output), observedBy: state.host,
      ...(state.baseline?.recording ? {
        baselinePlanDigest: state.baseline.planDigest, baselineProductDigest: state.baseline.productDigest,
        outputTruncated: observation.outputTruncated === true || observation.output.length > MAX_CAPTURED_OUTPUT_LENGTH,
        outputUnavailable: observation.outputAvailable === false
      } : {})
    })
    check.artifactDigest = fileDigest(scopedPath(this.root, check.artifact))
    if (observation.durationMs !== undefined) {
      check.durationMs = observation.durationMs
    }
    if (state.outcome === 'cancelling' || observation.cancelled) {
      check.status = 'cancelled'
      if (!state.checks.some(c => c.status === 'running')) state.outcome = 'cancelled'
    } else if (currentDigest !== check.inputDigest || requirementChanged || policyChanged) {
      check.status = 'unverified'
      check.reason = 'Inputs changed while the check was running'
      state.outcome = 'blocked'
      state.blocker = check.reason
    } else if (!observation.passed) {
      check.status = 'failed'
      if (state.playbook) {
        if (!state.verifyWaveFailed) {
          state.verifyWaveFailed = true
          state.consecutiveVerifyFailures = (state.consecutiveVerifyFailures ?? 0) + 1
        }
        const limit = state.playbook.maxConsecutiveVerifyFailures
        if (limit !== undefined && (state.consecutiveVerifyFailures ?? 0) >= limit) {
          state.stage = 'plan'
          state.outcome = 'blocked'
          delete state.plan
          state.blocker = `Playbook "${state.playbook.id}" stop rule triggered after ${state.consecutiveVerifyFailures} consecutive failed verification waves; revise plan via cronus_plan${this.autonomous(state) ? '' : ' and obtain human /cronus approve'}`
        } else {
          state.outcome = 'failed'
          state.blocker = `Check ${check.id} failed (${definition.command})`
        }
      } else {
        state.outcome = 'failed'
        state.blocker = `Check ${check.id} failed (${definition.command})`
      }
    } else {
      check.status = 'passed'
      if (state.checks.every(c => c.status === 'passed' && c.inputDigest === currentDigest)) {
        if (!state.baseline?.recording) state.verifiedInputDigest = currentDigest
        if (state.playbook) {
          state.consecutiveVerifyFailures = 0
          state.verifyWaveFailed = false
        }
        state.stage = state.baseline?.recording ? 'implement' : state.level === 'L2' ? 'review' : 'finalize'
      }
    }
    if (state.baseline?.recording && check.inputDigest === state.baseline.inputDigest
      && (check.status === 'passed' || check.status === 'failed') && check.artifact && check.artifactDigest) {
      state.baseline.checks = state.baseline.checks.filter(record => record.id !== check.id)
      state.baseline.checks.push({
        id: check.id, status: check.status, invocationId: observation.invocationId, host: state.host,
        artifact: check.artifact, artifactDigest: check.artifactDigest
      })
      if (state.checks.every(record => record.status === 'passed' || record.status === 'failed')) {
        state.stage = 'implement'
      }
      if (state.checks.some(record => record.status === 'pending') || state.stage === 'implement') {
        state.outcome = 'active'
        delete state.blocker
      }
    }
    this.save(state)
    return this.view(state)
  }

  private observeActivation(state: NativeRunState, probe: NonNullable<NativeRunState['activation']>['probes'][number], observation: CheckObservation): NativeStatus {
    const activation = state.activation!
    if (probe.command !== observation.command || safeRealpath(observation.cwd) !== this.root) {
      throw new NativeDeliveryError('UNBOUND_RESULT', 'No matching native activation invocation')
    }
    if (probe.status !== 'running') return this.view(state)
    probe.artifact = this.artifact(state, 'activation-probe', {
      runId: state.id, host: state.host, sessionId: state.sessionId, invocationId: observation.invocationId,
      command: probe.command, cwd: this.root, inputDigest: probe.inputDigest,
      passed: observation.passed, output: redact(observation.output)
    })
    const capability = activation.capabilities.find(c => c.name === (probe.id === 'activation-guard' ? 'blocking-guard' : 'native-shell'))!
    if (state.outcome === 'cancelling' || observation.cancelled) {
      probe.status = 'cancelled'
      state.outcome = this.executionRecords(state).some(record => record.status === 'running') ? 'cancelling' : 'cancelled'
    } else if (inputDigest(this.root, state.policy) !== probe.inputDigest
      || fileDigest(scopedPath(this.root, state.policy.requirements)) !== state.requirementDigest
      || (state.policyPath && fileDigest(scopedPath(this.root, state.policyPath)) !== state.policyFileDigest)) {
      probe.status = 'unverified'
      probe.reason = 'Approved inputs changed during native activation; cancel and start a new baseline'
    } else if (probe.id === 'activation-guard') {
      if (!observation.passed && observation.commandUnchanged !== false
        && observation.output.includes(GUARD_BLOCK_PREFIX + activation.nonce)) {
        probe.status = 'passed'
        capability.status = 'observed'
        capability.detail = 'Native pipeline stopped the harmless command after the Cronus pre-execution denial'
      } else {
        probe.status = 'unverified'
        probe.reason = 'Native pre-execution denial was not confirmed; managed implementation remains unavailable'
        capability.status = 'unsupported'
      }
    } else if (!observation.passed) {
      probe.status = 'unverified'
      probe.reason = 'Native inventory execution was denied, failed or lacked final command/cwd proof'
    } else {
      try {
        const captured = readInventoryOutput(observation.output, activation.nonce, this.root)
        const details = {
          capturedAt: captured.capturedAt, host: state.host, sessionId: state.sessionId,
          invocationId: observation.invocationId, inputDigest: probe.inputDigest!,
          entries: captured.entries.filter(entry => !activation.generatedPaths.includes(entry.path)),
          generated: captured.entries.filter(entry => activation.generatedPaths.includes(entry.path))
        }
        const snapshot = {
          ...details, artifact: this.artifact(state, 'git-inventory', { ...details, root: this.root, command: probe.command })
        }
        if (activation.initialInventory) activation.currentInventory = snapshot
        else activation.initialInventory = snapshot
        probe.status = 'passed'
        capability.status = 'observed'
        capability.detail = 'Native shell returned the frozen Git command at the canonical worktree with numeric exit zero and a complete inventory frame'
      } catch (error) {
        if (!(error instanceof NativeDeliveryError)) throw error
        probe.status = 'unverified'
        probe.reason = error.message
      }
    }
    if (probe.status === 'unverified') {
      state.outcome = 'blocked'
      state.blocker = probe.reason
    }
    capability.invocationId = observation.invocationId
    this.finishActivation(state)
    this.save(state)
    return this.view(state)
  }

  /** Only a human command or a separately constrained reviewer bridge may call this. */
  recordReview(review: Omit<NativeReview, 'artifact'>, expectedRevision: number): NativeStatus {
    return this.recordReviews([review], expectedRevision)
  }

  recordReviews(reviews: Omit<NativeReview, 'artifact'>[], expectedRevision: number): NativeStatus {
    const state = this.load(true)
    this.revision(state, expectedRevision)
    this.fresh(state)
    this.activated(state)
    const currentDigest = inputDigest(this.root, state.policy)
    if (!Array.isArray(reviews) || !reviews.length || reviews.length > 3
      || reviews.some(review => !isRecord(review))
      || new Set(reviews.map(review => review.dimension)).size !== reviews.length) {
      throw new NativeDeliveryError('INVALID_REVIEW', 'Submit one result per required review dimension')
    }
    for (const review of reviews) {
      if (Object.keys(review).some(key => ![
        'dimension', 'passed', 'notes', 'reviewer', 'provenance', 'inputDigest', 'runId', 'tasteDigest', 'playbookDigest', 'revision'
      ].includes(key))) {
        throw new NativeDeliveryError('INVALID_REVIEW', 'Unsupported review result fields')
      }
      if (state.level !== 'L2' || state.stage !== 'review' || state.verifiedInputDigest !== currentDigest
        || review.inputDigest !== currentDigest) throw new NativeDeliveryError('STALE_REVIEW', 'Review requires current completed verification')
      if (state.taste || state.playbook) {
        if (review.runId !== state.id || review.revision !== expectedRevision
          || (state.taste ? review.tasteDigest !== state.taste.digest : review.tasteDigest !== undefined)
          || (state.playbook ? review.playbookDigest !== state.playbook.digest : review.playbookDigest !== undefined)) {
          throw new NativeDeliveryError('STALE_REVIEW', 'Review requires submitted current runId, context digest(s) and revision')
        }
      } else if (review.tasteDigest !== undefined || review.playbookDigest !== undefined
        || review.runId !== undefined && review.runId !== state.id
        || review.revision !== undefined && review.revision !== expectedRevision) {
        throw new NativeDeliveryError('STALE_REVIEW', 'Review run/context/revision does not match')
      }
      enumeration(review.dimension, ['requirement', 'correctness', 'security'], 'dimension')
      enumeration(review.provenance, ['human', 'independent-context'], 'provenance')
      if (typeof review.passed !== 'boolean') throw new NativeDeliveryError('INVALID_INPUT', 'Review outcome must be explicit')
      requireString(review.notes, 'review notes')
      requireString(review.reviewer, 'reviewer')
    }
    for (const review of reviews) {
      const artifact = this.artifact(state, 'review', { ...review, runId: state.id })
      state.reviews = state.reviews.filter(r => r.dimension !== review.dimension)
      state.reviews.push({ ...review, artifact })
      if (!review.passed) state.blocker = `Unresolved ${review.dimension} review blocker`
    }
    state.outcome = state.reviews.every(review => review.passed) ? 'active' : 'blocked'
    if (state.outcome === 'active') delete state.blocker
    this.save(state)
    return this.view(state)
  }

  cancel(): NativeStatus {
    const state = this.load(true)
    if (['completed', 'cancelled'].includes(state.outcome)) return this.view(state)
    for (const check of this.executionRecords(state)) if (check.status === 'pending') check.status = 'cancelled'
    state.outcome = this.executionRecords(state).some(c => c.status === 'running') ? 'cancelling' : 'cancelled'
    state.blocker = state.outcome === 'cancelling'
      ? 'Waiting for native host cancellation/result; work is not yet confirmed stopped'
      : 'Run cancelled; developer changes preserved'
    this.save(state)
    return this.view(state)
  }

  detach(): void {
    if (!this.owner) return
    const state = this.load(true)
    if (this.executionRecords(state).some(c => c.status === 'running')) {
      throw new NativeDeliveryError('BUSY', 'Host-owned work must settle before releasing ownership')
    }
    const owner = this.activeOwner()
    owner.released = true
    atomicJSON(path.join(this.lock, 'owner.json'), owner)
    this.owner = undefined
  }

  resume(expectedRevision: number, association?: { host: string; sessionId: string }): NativeStatus {
    const recoveryLock = path.join(this.lock, 'recovery')
    try {
      fs.mkdirSync(recoveryLock)
    } catch (error) {
      if (isRecord(error) && error.code === 'EEXIST') throw new NativeDeliveryError('CONFLICT', 'Another recovery is in progress')
      throw error
    }
    try {
      const owner = this.activeOwner()
      if (!owner.released) {
        let alive = true
        try {
          process.kill(owner.pid, 0)
        } catch (error) {
          if (isRecord(error) && error.code === 'ESRCH') alive = false
          else throw error
        }
        if (alive) throw new NativeDeliveryError('CONFLICT', 'Previous owner is still live; release it before recovery')
      }
      const state = this.load()
      if (state.revision !== integer(expectedRevision)) throw new NativeDeliveryError('STALE_REVISION', 'Refresh before recovery')
      if (['completed', 'cancelled'].includes(state.outcome)) throw new NativeDeliveryError('TERMINAL_RUN', 'Completed/cancelled runs cannot resume')
      this.fresh(state)
      if (association) {
        state.host = requireString(association.host, 'host')
        state.sessionId = requireString(association.sessionId, 'sessionId')
      }
      owner.token = this.token
      owner.pid = process.pid
      owner.released = false
      atomicJSON(path.join(this.lock, 'owner.json'), owner)
      this.owner = owner
      for (const check of this.executionRecords(state)) {
        if (check.status === 'running') {
          state.recoveryPending = true
          check.status = 'unverified'
          check.reason = 'Interrupted execution needs explicit reconciliation; not replayed'
        }
      }
      state.outcome = 'blocked'
      state.blocker = state.recoveryPending
        ? 'Uncertain prior execution: human /cronus reconcile <revision> must confirm side effects and stopped work'
        : 'Recovered run; revalidate inputs and explicitly re-request verification'
      this.decision(state, 'resume', inputDigest(this.root, state.policy))
      if (state.activation) {
        const previous = state.activation
        const artifact = this.artifact(state, 'activation-resume', previous)
        state.activation = createActivation(inputDigest(this.root, state.policy))
        state.activation.generatedPaths = [...previous.generatedPaths]
        if (previous.initialInventory) state.activation.initialInventory = previous.initialInventory
        state.activation.previousArtifact = artifact
        if (!state.recoveryPending) state.outcome = 'active'
        state.blocker = state.recoveryPending ? state.blocker : 'Reprobe the current native host before continuing'
      } else {
        state.blocker = 'Legacy run has no initial activation inventory; cancel it and start a new managed run'
      }
      delete state.verifiedInputDigest
      state.reviews = []
      if (state.taste || state.playbook) state.checks = []
      if (state.playbook) state.verifyWaveFailed = false
      this.save(state)
      return this.view(state)
    } finally {
      fs.rmdirSync(recoveryLock)
    }
  }

  reconcile(expectedRevision: number): NativeStatus {
    const state = this.load(true)
    this.revision(state, expectedRevision)
    this.fresh(state)
    if (!state.recoveryPending) throw new NativeDeliveryError('INVALID_STAGE', 'No uncertain execution needs reconciliation')
    this.decision(state, 'reconcile-stopped-work-and-side-effects', inputDigest(this.root, state.policy))
    state.recoveryPending = false
    state.blocker = 'Prior execution reconciled by human; request fresh verification'
    if (state.activation && !activationReady(state.activation)) state.outcome = 'active'
    this.save(state)
    return this.view(state)
  }

  private reviewsPassed(state: NativeRunState, currentDigest: string): boolean {
    return (['requirement', 'correctness', 'security'] satisfies ReviewDimension[]).every(dimension =>
      state.reviews.some(r => r.dimension === dimension && r.passed && r.inputDigest === currentDigest))
  }

  private view(state: NativeRunState): NativeStatus {
    const currentDigest = inputDigest(this.root, state.policy)
    let stale = currentDigest !== state.verifiedInputDigest
    let blocker = state.blocker
    if (stale && state.verifiedInputDigest) blocker = 'Product inputs changed after verification'
    if (fileDigest(scopedPath(this.root, state.policy.requirements)) !== state.requirementDigest) {
      stale = true
      blocker = 'Frozen requirements changed; reconcile in a new run'
    }
    if (state.policyPath && fileDigest(scopedPath(this.root, state.policyPath)) !== state.policyFileDigest) {
      stale = true
      blocker = 'Approved native policy changed'
    }
    if (state.verifiedInputDigest) {
      try {
        for (const check of state.checks) {
          const bound: BoundCheckRecord = check
          if (check.status === 'passed' && (!check.artifact || !bound.artifactDigest
            || fileDigest(scopedPath(this.root, check.artifact)) !== bound.artifactDigest)) {
            throw new NativeDeliveryError('INVALID_EVIDENCE', 'Observed check artifact is missing or changed')
          }
        }
        new KnowledgeStore(this.root).source({
          runId: state.id, evidenceDir: path.relative(this.root, state.evidenceRoot)
        })
      } catch (error) {
        if (!(error instanceof NativeDeliveryError)
          && !(isRecord(error) && ['ENOENT', 'ENOTDIR'].includes(String(error.code)))) throw error
        stale = true
        blocker = `Required evidence is unavailable or invalid: ${String(error)}`
      }
    }
    const checks = state.checks.map(check => ({
      ...check,
      status: stale && check.status === 'passed' ? 'unverified' as const : check.status
    }))
    const criteria: NativeStatus['criteria'] = state.policy.criteria.map(c => {
      const records = c.checkIds.map(id => checks.find(check => check.id === id))
      return {
        id: c.id, description: c.description,
        outcome: state.baseline?.recording ? 'unverified'
          : records.some(r => r?.status === 'failed') ? 'failed'
          : records.every(r => r?.status === 'passed' && r.artifact) ? 'passed' : 'unverified',
        evidence: state.baseline?.recording ? [] : records.flatMap(r => r?.artifact ? [r.artifact] : [])
      }
    })
    const completedBaselineIssue = state.outcome === 'completed' && state.baseline && state.baseline.planDigest === state.plan?.digest
      ? this.baselineIssue(state) ?? (state.baseline.recording ? 'Baseline recording is incomplete' : undefined) : undefined
    if (completedBaselineIssue) blocker = completedBaselineIssue
    const success = state.outcome === 'completed' && !completedBaselineIssue && !stale && activationReady(state.activation)
      && criteria.every(c => c.outcome === 'passed')
      && (state.level === 'L1' || this.reviewsPassed(state, currentDigest))
    const next: string[] = []
    const terminal = ['completed', 'cancelled'].includes(state.outcome)
    if (completedBaselineIssue) {
      next.push('Completed run has incomplete baseline evidence; start a new managed run')
    } else if (state.outcome === 'cancelling') {
      next.push('Use native host stop and wait for terminal evidence before releasing ownership')
    } else if (state.recoveryPending && !terminal) {
      next.push(`Human: /cronus reconcile ${state.revision} after inspecting stopped work and side effects`)
    } else if (!state.activation && !terminal) {
      next.push('Legacy run has no initial activation inventory; cancel/resume only for inspection, then start a new managed run')
    } else if (state.activation && !activationReady(state.activation) && !terminal) {
      const probes = state.activation.probes
      if (state.outcome === 'blocked' || currentDigest !== state.activation.baselineInputDigest) {
        next.push('Activation is unverified; inspect the blocker, cancel/release this run and explicitly start a new managed run')
      } else if (probes.some(probe => probe.status === 'running')) {
        next.push('Wait for the native activation terminal result; do not replay pending work')
      } else {
        next.push('Complete native activation before planning/editing: request cronus_status, then follow the exact native shell work below')
        const probe = probes.find(candidate => candidate.status === 'pending')
        if (probe) next.push(`Run native shell at ${state.root}: ${probe.command}`)
      }
    } else if (activationReady(state.activation) && !terminal) {
      if (state.stage === 'plan') {
        if (state.plan) {
          next.push(`Human: /cronus approve ${state.revision} after reviewing the plan artifact`)
        } else if (state.playbook) {
          next.push(`Submit a scoped plan with cronus_plan including required sections: ${state.playbook.requiredPlanSections.map(s => `## ${s}`).join(', ')}`)
        } else {
          next.push('Submit a scoped plan with cronus_plan')
        }
      }
      if (state.stage === 'implement') {
        next.push(state.baseline?.recording
          ? this.baselineIssue(state) ?? 'Baseline recorded; make the approved product change, then call cronus_implemented and rerun checks'
          : isReadOnlyInvestigation(state.playbook)
          ? 'Complete the investigation without native file edits, then call cronus_implemented to start approved checks'
          : 'Implement using authorized native tools, then cronus_implemented')
      }
      if (state.stage === 'verify') {
        const running = checks.some(c => c.status === 'running')
        if (!running && (checks.length === 0 || state.outcome === 'failed'
          || (!checks.some(c => c.status === 'pending') && checks.some(c => ['failed', 'unverified'].includes(c.status))))) {
          next.push('Request fresh checks with cronus_verify')
        }
        if (state.outcome === 'active') {
          for (const check of checks) {
            const definition = state.policy.checks.find(c => c.id === check.id)
            if (check.status === 'pending' && definition) next.push(`Run native shell at ${state.root}: ${definition.command}`)
          }
        } else if (running) {
          next.push('Wait for running checks to finish before requesting fresh verification')
        }
      }
      if (state.stage === 'review') {
        next.push(this.autonomous(state)
          ? 'Submit current requirement, correctness and security reviews through the independent review bridge with provenance "independent-context"; three current reviews required'
          : `Human: /cronus review <requirement|correctness|security> <pass|fail> ${state.revision} <notes>; three current reviews required`)
      }
      if (state.stage === 'finalize' && !success) {
        const issue = state.baseline && state.baseline.planDigest === state.plan?.digest
          ? this.baselineIssue(state) : undefined
        next.push(issue
          ? `${issue}; restore original inputs and retry with cronus_implemented baseline: true and cronus_verify, or submit a revised plan`
          : 'Finalize current evidence with cronus_finalize')
      }
      if (blocker && !next.some(n => n.includes('blocker') || n.includes('reconcile'))) {
        next.push(`Resolve blocker: ${blocker}`)
      }
    }
    const passedCount = checks.filter(c => c.status === 'passed').length
    const totalDurationMs = checks.reduce((acc, c) => acc + (c.durationMs || 0), 0)
    const summary = `${state.stage}:${state.outcome} [${state.level}] checks=${passedCount}/${checks.length} success=${success}`
    return {
      runId: state.id, revision: state.revision, stage: state.stage, summary,
      outcome: state.outcome === 'completed' && !success ? 'blocked' : state.outcome,
      success, level: state.level, inputDigest: currentDigest, checks, criteria, next,
      ...(state.baseline ? { baseline: {
        planDigest: state.baseline.planDigest, inputDigest: state.baseline.inputDigest, recording: state.baseline.recording,
        checks: this.baselineChecks(state)
      } } : {}),
      ...(state.taste ? { taste: state.taste } : {}),
      ...(state.playbook ? { playbook: projectPlaybookView(state.playbook, state.stage, state.consecutiveVerifyFailures ?? 0, state.level === 'L1') } : {}),
      ...(state.stage === 'review' ? {
        reviewRequest: {
          runId: state.id, revision: state.revision, inputDigest: currentDigest,
          ...(state.taste ? { tasteDigest: state.taste.digest } : {}),
          ...(state.playbook ? { playbookDigest: state.playbook.digest } : {})
        }
      } : {}),
      ...(totalDurationMs > 0 ? { totalDurationMs } : {}),
      ...(state.activation ? { activation: state.activation } : {}),
      ...(blocker ? { blocker } : {}),
      ...(success ? { achieved: state.level === 'L1' ? 'local_verified' as const : 'review_completed' as const } : {}),
      ...(state.finalArtifact ? { finalArtifact: state.finalArtifact } : {}),
      ...(state.plan ? { plan: state.plan } : {}),
      ...(state.policy.knowledge?.mode === 'suggest' ? { knowledge: { mode: 'suggest' as const } } : {})
    }
  }
}

export function getActiveCheckCount(status: NativeStatus): number {
  return status.checks.filter(c => c.status === 'running' || c.status === 'pending').length
}

