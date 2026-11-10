import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  NativeDeliveryError, isRecord, parseNativePolicy, requireString
} from './contracts.js'
import type {
  NativeAction, NativeCheckRecord, NativeOutcome, NativePolicy, NativeReview,
  NativeRunState, NativeStage, NativeStart, NativeStatus, ReviewDimension
} from './contracts.js'
import {
  atomicJSON, canonicalWorktree, digest, fileDigest, inputDigest,
  readJSON, redact, scopedPath, validatePaths, within
} from './storage.js'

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
  cancelled?: boolean
}

export interface HostToolAction {
  kind: 'cronus' | 'read' | 'write' | 'shell' | 'unknown'
  paths?: string[]
  recursive?: boolean
  command?: string
  cwd?: string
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
  if (!isRecord(value) || value.schemaVersion !== 1 || !Array.isArray(value.checks)
    || !Array.isArray(value.reviews) || !Array.isArray(value.operations) || !Array.isArray(value.decisions)) {
    throw new NativeDeliveryError('INVALID_RECORD', 'Unsupported or malformed run state')
  }
  const checks = value.checks.map((v: unknown): NativeCheckRecord => {
    if (!isRecord(v)) throw new NativeDeliveryError('INVALID_RECORD', 'Invalid check record')
    const record: NativeCheckRecord = {
      id: requireString(v.id, 'check.id'),
      status: enumeration(v.status, ['pending', 'running', 'passed', 'failed', 'unverified', 'cancelled'], 'check status')
    }
    for (const key of ['invocationId', 'inputDigest', 'artifact', 'reason'] as const) {
      if (v[key] !== undefined) record[key] = requireString(v[key], key)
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
    schemaVersion: 1,
    id: requireString(value.id, 'run.id'),
    root: requireString(value.root, 'run.root'),
    evidenceRoot: requireString(value.evidenceRoot, 'run.evidenceRoot'),
    host: requireString(value.host, 'run.host'),
    sessionId: requireString(value.sessionId, 'run.sessionId'),
    level: enumeration(value.level, ['L1', 'L2'], 'level'),
    stage: enumeration<NativeStage>(value.stage, ['plan', 'implement', 'verify', 'review', 'finalize'], 'stage'),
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
  if (value.plan !== undefined) {
    if (!isRecord(value.plan) || typeof value.plan.approved !== 'boolean') {
      throw new NativeDeliveryError('INVALID_RECORD', 'Invalid plan')
    }
    if (value.recoveryPending !== undefined) {
      if (typeof value.recoveryPending !== 'boolean') throw new NativeDeliveryError('INVALID_RECORD', 'Invalid recovery flag')
      state.recoveryPending = value.recoveryPending
    }
    state.plan = {
      artifact: requireString(value.plan.artifact, 'plan.artifact'),
      digest: requireString(value.plan.digest, 'plan.digest'),
      approved: value.plan.approved
    }
  }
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

export function readNativePolicy(root: string, filename = 'cronus.native.json'): NativePolicy {
  return parseNativePolicy(readJSON(scopedPath(canonicalWorktree(root), filename)))
}

export function previewNativeStart(directory: string, filename = 'cronus.native.json') {
  const root = canonicalWorktree(directory)
  const policy = readNativePolicy(root, filename)
  validatePaths(root, policy)
  return {
    policy,
    policyDigest: fileDigest(scopedPath(root, filename)),
    requirementDigest: fileDigest(scopedPath(root, policy.requirements)),
    inputDigest: inputDigest(root, policy)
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
    return path.relative(this.root, filename)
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

  private decision(state: NativeRunState, kind: string, subjectDigest: string): void {
    state.decisions.push({
      kind, revision: state.revision, subjectDigest,
      actor: `human:${state.host}:${state.sessionId}`, at: new Date().toISOString()
    })
  }

  private reconciled(state: NativeRunState): void {
    if (state.recoveryPending) {
      throw new NativeDeliveryError('RECOVERY_REQUIRED', 'Uncertain prior execution requires human /cronus reconcile <revision>; do not replay it automatically')
    }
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
    const policy = parseNativePolicy(input.policy)
    const evidenceRoot = validatePaths(this.root, policy)
    const now = new Date().toISOString()
    const state: NativeRunState = {
      schemaVersion: 1, id: `run-${randomUUID()}`, root: this.root, evidenceRoot,
      host: requireString(input.host, 'host'), sessionId: requireString(input.sessionId, 'sessionId'),
      level, stage: 'plan', outcome: 'active', revision: 0,
      createdAt: now, updatedAt: now, policy,
      requirementDigest: fileDigest(scopedPath(this.root, policy.requirements)),
      baselineInputDigest: inputDigest(this.root, policy),
      approvedCheckDigest: this.checkDigest(policy),
      checks: [], reviews: [], operations: [], decisions: []
    }
    if (input.policyPath) {
      state.policyPath = input.policyPath
      state.policyFileDigest = fileDigest(scopedPath(this.root, input.policyPath))
    }
    this.decision(state, 'start', digest(JSON.stringify(policy)))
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
    try {
      atomicJSON(this.filename(owner), state)
      atomicJSON(path.join(this.lock, 'owner.json'), owner)
      this.owner = owner
    } finally {
      if (replacing) fs.rmdirSync(path.join(this.lock, 'recovery'))
    }
    return this.view(state)
  }

  status(): NativeStatus {
    return this.view(this.load())
  }

  advance(action: NativeAction): NativeStatus {
    const state = this.load(true)
    if (this.receipt(state, action)) return this.view(state)
    this.fresh(state)
    this.reconciled(state)
    if (state.checks.some(c => c.status === 'running')) {
      throw new NativeDeliveryError('BUSY', 'Wait for host-owned checks to settle before changing the workflow')
    }
    switch (action.kind) {
      case 'plan': {
        requireString(action.content, 'plan')
        state.plan = {
          artifact: this.artifact(state, 'plan', { content: action.content }),
          digest: digest(action.content), approved: false
        }
        state.stage = 'plan'
        state.outcome = 'blocked'
        state.blocker = 'Human approval of the current plan is required'
        state.checks = []
        state.reviews = []
        delete state.verifiedInputDigest
        break
      }
      case 'implementation-complete':
        if (!state.plan?.approved) throw new NativeDeliveryError('PLAN_NOT_APPROVED', 'The current plan has not been approved')
        state.stage = 'verify'
        state.outcome = 'active'
        state.checks = []
        state.reviews = []
        delete state.verifiedInputDigest
        delete state.blocker
        break
      case 'finalize': {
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
          requirementDigest: state.requirementDigest, inputDigest: currentDigest,
          achieved: state.level === 'L1' ? 'local_verified' : 'review_completed',
          criteria: status.criteria, checks: state.checks, reviews: state.reviews,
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
    if (!state.plan || state.stage !== 'plan') throw new NativeDeliveryError('NO_PLAN', 'Submit a plan before approving it')
    state.plan.approved = true
    this.decision(state, 'approve-plan', state.plan.digest)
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
    if (!state.plan?.approved || !['verify', 'review', 'finalize'].includes(state.stage)) {
      throw new NativeDeliveryError('INVALID_STAGE', 'Complete the approved implementation before verification')
    }
    if (state.checks.some(c => c.status === 'running')) throw new NativeDeliveryError('BUSY', 'A host check is still running')
    if (this.checkDigest(state.policy) !== state.approvedCheckDigest) {
      throw new NativeDeliveryError('CHECK_APPROVAL_REQUIRED', 'Check scripts/configuration changed; human /cronus approve-checks is required')
    }
    state.stage = 'verify'
    state.outcome = 'active'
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
    if (state.recoveryPending && action.kind !== 'read') return 'Human reconciliation of uncertain execution is required'
    if (state.outcome === 'cancelling') return 'Cronus is waiting for cancellation of host-owned checks'
    this.fresh(state)
    if (action.kind === 'shell') {
      if (this.checkDigest(state.policy) !== state.approvedCheckDigest) return 'Check executable inputs changed; renewed human approval required'
      if (action.cwd && fs.realpathSync(action.cwd) !== this.root) return 'Checks must run at the canonical worktree root'
      const approved = state.outcome === 'active' && state.stage === 'verify' && state.checks.some(c =>
        ['pending', 'running'].includes(c.status) && state.policy.checks.some(p => p.id === c.id && p.command === action.command))
      return approved ? undefined : 'Managed runs allow only the exact pending verification commands in the native shell; use scoped native editing tools'
    }
    if (action.kind === 'unknown') return 'Unclassified tool cannot run inside a managed Cronus run'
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
        if (resolved === scopedPath(this.root, state.policy.requirements)
          || (state.policyPath && resolved === scopedPath(this.root, state.policyPath))) {
          return 'Frozen requirement/policy changes require a new approved run'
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
      throw new NativeDeliveryError('CHECK_APPROVAL_REQUIRED', 'Check executable inputs changed')
    }
    if (fs.realpathSync(cwd) !== this.root || state.stage !== 'verify' || state.outcome !== 'active') return false
    if (state.checks.some(c => c.invocationId === invocationId)) {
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
    if (typeof observation.passed !== 'boolean' || typeof observation.output !== 'string') {
      throw new NativeDeliveryError('INVALID_RESULT', 'Native result must contain an explicit Boolean outcome and text output')
    }
    const state = this.load(true)
    const check = state.checks.find(c => c.invocationId === observation.invocationId)
    const definition = state.policy.checks.find(c => c.id === check?.id)
    if (!check || !definition || definition.command !== observation.command
      || fs.realpathSync(observation.cwd) !== this.root) {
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
      output: redact(observation.output), observedBy: state.host
    })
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
      state.outcome = 'failed'
      state.blocker = `Check ${check.id} failed`
    } else {
      check.status = 'passed'
      if (state.checks.every(c => c.status === 'passed' && c.inputDigest === currentDigest)) {
        state.verifiedInputDigest = currentDigest
        state.stage = state.level === 'L2' ? 'review' : 'finalize'
      }
    }
    this.save(state)
    return this.view(state)
  }

  /** Only a human command or a separately constrained reviewer bridge may call this. */
  recordReview(review: Omit<NativeReview, 'artifact'>, expectedRevision: number): NativeStatus {
    const state = this.load(true)
    this.revision(state, expectedRevision)
    this.fresh(state)
    const currentDigest = inputDigest(this.root, state.policy)
    if (state.level !== 'L2' || state.stage !== 'review' || state.verifiedInputDigest !== currentDigest
      || review.inputDigest !== currentDigest) throw new NativeDeliveryError('STALE_REVIEW', 'Review requires current completed verification')
    enumeration(review.dimension, ['requirement', 'correctness', 'security'], 'dimension')
    enumeration(review.provenance, ['human', 'independent-context'], 'provenance')
    if (typeof review.passed !== 'boolean') throw new NativeDeliveryError('INVALID_INPUT', 'Review outcome must be explicit')
    requireString(review.notes, 'review notes')
    requireString(review.reviewer, 'reviewer')
    const artifact = this.artifact(state, 'review', { ...review, runId: state.id })
    state.reviews = state.reviews.filter(r => r.dimension !== review.dimension)
    state.reviews.push({ ...review, artifact })
    state.outcome = review.passed ? 'active' : 'blocked'
    if (!review.passed) state.blocker = `Unresolved ${review.dimension} review blocker`
    else if (state.reviews.every(r => r.passed)) delete state.blocker
    this.save(state)
    return this.view(state)
  }

  cancel(): NativeStatus {
    const state = this.load(true)
    if (['completed', 'cancelled'].includes(state.outcome)) return this.view(state)
    for (const check of state.checks) if (check.status === 'pending') check.status = 'cancelled'
    state.outcome = state.checks.some(c => c.status === 'running') ? 'cancelling' : 'cancelled'
    state.blocker = state.outcome === 'cancelling'
      ? 'Waiting for native host cancellation/result; work is not yet confirmed stopped'
      : 'Run cancelled; developer changes preserved'
    this.save(state)
    return this.view(state)
  }

  detach(): void {
    if (!this.owner) return
    const state = this.load(true)
    if (state.checks.some(c => c.status === 'running')) {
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
      for (const check of state.checks) {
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
      delete state.verifiedInputDigest
      state.reviews = []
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
    const checks = state.checks.map(check => ({
      ...check,
      status: stale && check.status === 'passed' ? 'unverified' as const : check.status
    }))
    const criteria: NativeStatus['criteria'] = state.policy.criteria.map(c => {
      const records = c.checkIds.map(id => checks.find(check => check.id === id))
      return {
        id: c.id, description: c.description,
        outcome: records.some(r => r?.status === 'failed') ? 'failed'
          : records.every(r => r?.status === 'passed' && r.artifact) ? 'passed' : 'unverified',
        evidence: records.flatMap(r => r?.artifact ? [r.artifact] : [])
      }
    })
    const success = state.outcome === 'completed' && !stale
      && criteria.every(c => c.outcome === 'passed')
      && (state.level === 'L1' || this.reviewsPassed(state, currentDigest))
    const next: string[] = []
    if (state.stage === 'plan') next.push(state.plan ? `Human: /cronus approve ${state.revision} after reviewing the plan artifact` : 'Submit a scoped plan with cronus_plan')
    if (state.stage === 'implement') next.push('Implement using authorized native tools, then cronus_implemented')
    if (state.stage === 'verify') {
      if (checks.length === 0 || checks.some(c => ['failed', 'unverified'].includes(c.status))) next.push('Request fresh checks with cronus_verify')
      for (const check of checks) {
        const definition = state.policy.checks.find(c => c.id === check.id)
        if (check.status === 'pending' && definition) next.push(`Run native shell at ${state.root}: ${definition.command}`)
      }
    }
    if (state.stage === 'review') next.push(`Human: /cronus review <requirement|correctness|security> <pass|fail> ${state.revision} <notes>; three current reviews required`)
    if (state.stage === 'finalize' && !success) next.push('Finalize current evidence with cronus_finalize')
    return {
      runId: state.id, revision: state.revision, stage: state.stage,
      outcome: state.outcome === 'completed' && !success ? 'blocked' : state.outcome,
      success, level: state.level, inputDigest: currentDigest, checks, criteria, next,
      ...(blocker ? { blocker } : {}),
      ...(success ? { achieved: state.level === 'L1' ? 'local_verified' as const : 'review_completed' as const } : {}),
      ...(state.finalArtifact ? { finalArtifact: state.finalArtifact } : {}),
      ...(state.plan ? { plan: state.plan } : {})
    }
  }
}
