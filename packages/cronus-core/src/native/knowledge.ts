import fs from 'node:fs'
import path from 'node:path'
import { isUtf8 } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import { SecretRedactor } from '@cronus/guard/secret-redactor'
import { isRecord, NativeDeliveryError, parseNativePolicy, requireString } from './contracts.js'
import type { NativeCheckRecord, NativePolicy, NativeReview, NativeRunState } from './contracts.js'
import { activationReady, GUARD_BLOCK_PREFIX, parseActivation, readInventoryOutput } from './activation.js'
import { baselineOutputFlags, canonicalWorktree, digest, inputDigest, redact, scopedPath, validCheckDuration, validatePaths, within } from './storage.js'
import { TasteError, validateTasteSnapshot } from '../taste.js'
import type { TasteSnapshot } from '../taste.js'
import { PlaybookError, validatePlaybookSnapshot } from '../playbook.js'
import type { PlaybookSnapshot } from '../playbook.js'
import { parseTasteProof, planDigest, rejectOldTaste, tasteSubject } from './taste-proof.js'

export interface KnowledgeSource {
  runId: string
  evidenceDir: string
}

export interface KnowledgeCandidate {
  claim: string
  reuseWhen: string
  reasonToKeep: string
  evidenceRefs: string[]
  appliesTo: string[]
}

export type KnowledgeDecision = 'accept' | 'reject' | 'deprecate'

export interface KnowledgeBinding {
  path: string
  digest: string
}

export interface KnowledgeRecord extends KnowledgeCandidate {
  id: string
  status: 'proposed' | 'accepted' | 'rejected' | 'deprecated'
  revision: number
  source: KnowledgeSource
  createdAt: string
  updatedAt: string
  sourceInputDigest: string
  sourcePolicyDigest: string
  sourceTaste?: TasteSnapshot
  sourcePlaybook?: PlaybookSnapshot
  sourceSignoff?: KnowledgeBinding
  evidenceBindings: KnowledgeBinding[]
  applicabilityDigests: KnowledgeBinding[]
  applicabilityVerified: boolean
  decisions: {
    action: KnowledgeDecision
    actor: string
    at: string
    revision: number
    operationId: string
  }[]
}

export type KnowledgeResult =
  | { outcome: 'proposed' | 'duplicate' | 'accepted' | 'rejected' | 'deprecated'; record: KnowledgeRecord; records?: never; reason?: string; warnings?: string[] }
  | { outcome: 'skipped'; record?: never; records?: never; reason: string; warnings?: string[] }
  | { outcome: 'found'; record?: never; records: KnowledgeRecord[]; reason?: string; warnings?: string[] }

export interface KnowledgeSourcePreview {
  source: KnowledgeSource
  policy: NativePolicy
  taste?: TasteSnapshot
  playbook?: PlaybookSnapshot
  outcome: string
  digest: string
  verifiedInputDigest?: string
  evidenceBindings: KnowledgeBinding[]
  signoff?: KnowledgeBinding
}

export interface KnowledgeDecisionPreview {
  id: string
  revision: number
  digest: string
  record: KnowledgeRecord
  source: KnowledgeSourcePreview
}

interface Document {
  schemaVersion: 1
  records: KnowledgeRecord[]
  receipts: { id: string; requestDigest: string; result: KnowledgeResult }[]
}

interface SourceSnapshot {
  state: NativeRunState
  preview: KnowledgeSourcePreview
  registered: Set<string>
  eligible: Set<string>
  baselineComplete: boolean
}

const candidateKeys = ['claim', 'reuseWhen', 'reasonToKeep', 'evidenceRefs', 'appliesTo']
const secretRedactor = new SecretRedactor()

function fail(code: string, message: string): never {
  throw new NativeDeliveryError(code, message)
}

function storage<T>(operation: () => T): T {
  try {
    return operation()
  } catch (error) {
    if (error instanceof NativeDeliveryError) throw error
    return fail('STORAGE_ERROR', 'Knowledge/source filesystem operation failed')
  }
}

function object(value: unknown, name: string): Record<string, unknown> {
  if (!isRecord(value)) fail('INVALID_RECORD', `Invalid ${name}`)
  return value
}

function array(value: unknown, name: string, maximum = 10_000): unknown[] {
  if (!Array.isArray(value) || value.length > maximum) fail('INVALID_INPUT', `Invalid ${name} array`)
  return Array.from<unknown>(value)
}

function text(value: unknown, name: string, maximum = 4_000): string {
  if (typeof value !== 'string' || !value.trim() || value.length > maximum || value.includes('\0')) {
    fail('INVALID_INPUT', `${name} must be a bounded non-empty string`)
  }
  return value.trim()
}

function safeText(value: unknown, name: string, maximum = 4_000): string {
  const result = text(value, name, maximum)
  if (secretRedactor.containsSecrets(result) || redact(result) !== result) {
    fail('SENSITIVE_CONTENT', `${name} contains sensitive content`)
  }
  return result
}

function identifier(value: unknown, name: string): string {
  const result = safeText(value, name, 100)
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}$/.test(result)) fail('INVALID_INPUT', `Invalid ${name}`)
  return result
}

function hash(value: unknown, name: string): string {
  const result = text(value, name, 64)
  if (!/^[a-f0-9]{64}$/.test(result)) fail('INVALID_RECORD', `Invalid ${name} digest`)
  return result
}

function integer(value: unknown, name: string, minimum = 0): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum) fail('INVALID_INPUT', `Invalid ${name}`)
  return value
}

function timestamp(value: unknown, name: string): string {
  const result = text(value, name, 100)
  if (!Number.isFinite(Date.parse(result))) fail('INVALID_RECORD', `Invalid ${name}`)
  return result
}

function enumeration<T extends string>(value: unknown, values: readonly T[], name: string): T {
  const result = values.find(item => item === value)
  if (!result) fail('INVALID_INPUT', `Invalid ${name}`)
  return result
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[], name: string): void {
  if (Object.keys(value).some(key => !keys.includes(key))) fail('INVALID_INPUT', `${name} has unsupported fields`)
}

function canonicalPath(value: unknown, name: string): string {
  const result = safeText(value, name, 500)
  if (result !== value || result.includes('\\') || path.posix.isAbsolute(result)
    || /^[A-Za-z]:/.test(result) || result.split('/').some(segment => !segment || segment === '.' || segment === '..')) {
    fail('INVALID_PATH', `${name} must be a canonical worktree-relative path`)
  }
  return result
}

function paths(value: unknown, name: string): string[] {
  const result = array(value, name, 24).map(item => canonicalPath(item, name))
  if (!result.length || new Set(result).size !== result.length) fail('INVALID_INPUT', `${name} must contain unique paths`)
  return result.sort()
}

function parseSource(value: unknown): KnowledgeSource {
  const source = object(value, 'knowledge source')
  exactKeys(source, ['runId', 'evidenceDir'], 'knowledge source')
  const runId = identifier(source.runId, 'runId')
  if (!/^run-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(runId)) fail('INVALID_INPUT', 'Invalid source runId')
  return { runId, evidenceDir: canonicalPath(source.evidenceDir, 'evidenceDir') }
}

function parseCandidate(value: unknown): KnowledgeCandidate {
  const candidate = object(value, 'knowledge candidate')
  exactKeys(candidate, candidateKeys, 'knowledge candidate')
  return {
    claim: safeText(candidate.claim, 'claim', 2_000),
    reuseWhen: safeText(candidate.reuseWhen, 'reuseWhen', 1_000),
    reasonToKeep: safeText(candidate.reasonToKeep, 'reasonToKeep', 1_000),
    evidenceRefs: paths(candidate.evidenceRefs, 'evidenceRefs'),
    appliesTo: paths(candidate.appliesTo, 'appliesTo')
  }
}

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`
  if (isRecord(value)) return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`
  return JSON.stringify(value) ?? 'null'
}

function normalized(value: string): string {
  return value.toLowerCase().replace(/\s+/g, ' ').trim()
}

function identity(candidate: KnowledgeCandidate): string {
  return digest(stable({
    claim: normalized(candidate.claim), reuseWhen: normalized(candidate.reuseWhen),
    reasonToKeep: normalized(candidate.reasonToKeep), appliesTo: [...candidate.appliesTo].sort()
  }))
}

function valueGate(candidate: KnowledgeCandidate): string | undefined {
  const claim = normalized(candidate.claim).replace(/[.!。！]+$/u, '')
  if ((/^(?:(?:i|we)\s+)?(?:ran|run|executed|completed|implemented|fixed|updated|verified|tested)\b/.test(claim)
    || /^(?:(?:all|the|unit|integration)\s+)*(?:tests?|checks?|build|typecheck|verification)\s+(?:passed|succeeded|completed|green)\b/.test(claim)
    || /^(?:本次|全部|所有)?(?:任务|测试|检查|构建)(?:已)?(?:完成|通过|成功)$/u.test(claim))
    && !/\b(?:because|avoid|when|must|requires?|prevents?|bind|rather|ensure)\b/.test(claim)) {
    return 'Routine execution recap is not reusable project knowledge'
  }
  const rationale = normalized(candidate.reasonToKeep)
  if (/^(?:n\/a|none|routine|always|future tasks?|for reference|tests? passed|无|无增量|仅供参考|任务总结|测试通过)[.!。！ ]*$/u.test(rationale)
    || rationale === normalized(candidate.claim) || rationale === normalized(candidate.reuseWhen)) {
    return 'No clear incremental reuse justification'
  }
  return undefined
}

function parseState(value: unknown): NativeRunState {
  const v = object(value, 'native source state')
  if (v.schemaVersion !== 2 && v.schemaVersion !== 3 && v.schemaVersion !== 4) fail('INVALID_RECORD', 'Knowledge requires schemaVersion 2, 3 or 4 source state')
  const checks = array(v.checks, 'source checks').map((item): NativeCheckRecord => {
    const check = object(item, 'source check')
    const result: NativeCheckRecord = {
      id: identifier(check.id, 'check id'),
      status: enumeration(check.status, ['pending', 'running', 'passed', 'failed', 'unverified', 'cancelled'], 'check status')
    }
    if (check.invocationId !== undefined) result.invocationId = text(check.invocationId, 'invocationId')
    if (check.inputDigest !== undefined) result.inputDigest = hash(check.inputDigest, 'check input')
    if (check.artifact !== undefined) result.artifact = canonicalPath(check.artifact, 'check artifact')
    if (check.reason !== undefined) result.reason = text(check.reason, 'check reason')
    if (check.durationMs !== undefined) {
      if (!validCheckDuration(check.durationMs)) fail('INVALID_RECORD', 'Invalid saved native check durationMs')
      result.durationMs = check.durationMs
    }
    return result
  })
  const reviews = array(v.reviews, 'source reviews').map((item): NativeReview => {
    const review = object(item, 'source review')
    if (typeof review.passed !== 'boolean') fail('INVALID_RECORD', 'Invalid review outcome')
    return {
      dimension: enumeration(review.dimension, ['requirement', 'correctness', 'security'], 'review dimension'),
      passed: review.passed, notes: text(review.notes, 'review notes', 200_000),
      reviewer: text(review.reviewer, 'reviewer'),
      provenance: enumeration(review.provenance, ['human', 'independent-context'], 'review provenance'),
      inputDigest: hash(review.inputDigest, 'review input'),
      artifact: canonicalPath(review.artifact, 'review artifact')
    }
  })
  const state: NativeRunState = {
    schemaVersion: v.schemaVersion, id: identifier(v.id, 'source id'), root: requireString(v.root, 'source root'),
    evidenceRoot: requireString(v.evidenceRoot, 'source evidenceRoot'), host: text(v.host, 'source host'),
    sessionId: text(v.sessionId, 'source session'), level: enumeration(v.level, ['L1', 'L2'], 'source level'),
    stage: enumeration(v.stage, ['understand', 'plan', 'implement', 'verify', 'review', 'finalize'], 'source stage'),
    outcome: enumeration(v.outcome, ['active', 'blocked', 'failed', 'completed', 'cancelling', 'cancelled'], 'source outcome'),
    revision: integer(v.revision, 'source revision'),
    createdAt: timestamp(v.createdAt, 'source createdAt'), updatedAt: timestamp(v.updatedAt, 'source updatedAt'),
    policy: parseNativePolicy(v.policy), requirementDigest: hash(v.requirementDigest, 'requirement'),
    baselineInputDigest: hash(v.baselineInputDigest, 'baseline input'), approvedCheckDigest: hash(v.approvedCheckDigest, 'approved check'),
    activation: parseActivation(v.activation), checks, reviews,
    operations: array(v.operations, 'source operations').map(item => {
      const op = object(item, 'source operation')
      return { id: text(op.id, 'operation id'), kind: text(op.kind, 'operation kind'), revision: integer(op.revision, 'operation revision'), requestDigest: hash(op.requestDigest, 'operation request') }
    }),
    decisions: array(v.decisions, 'source decisions').map(item => {
      const decision = object(item, 'source decision')
      return {
        kind: text(decision.kind, 'decision kind'), revision: integer(decision.revision, 'decision revision'),
        subjectDigest: hash(decision.subjectDigest, 'decision subject'), actor: text(decision.actor, 'decision actor'),
        at: timestamp(decision.at, 'decision at')
      }
    })
  }
  if (v.verifiedInputDigest !== undefined) state.verifiedInputDigest = hash(v.verifiedInputDigest, 'verified input')
  if (v.finalArtifact !== undefined) state.finalArtifact = canonicalPath(v.finalArtifact, 'signoff artifact')
  if (v.policyPath !== undefined) state.policyPath = requireString(v.policyPath, 'policy path')
  if (v.policyFileDigest !== undefined) state.policyFileDigest = hash(v.policyFileDigest, 'policy file')
  if (v.recoveryPending !== undefined) {
    if (typeof v.recoveryPending !== 'boolean') fail('INVALID_RECORD', 'Invalid source recovery flag')
    state.recoveryPending = v.recoveryPending
  }
  if (v.blocker !== undefined) state.blocker = text(v.blocker, 'source blocker')
  if (v.plan !== undefined) {
    const plan = object(v.plan, 'source plan')
    if (typeof plan.approved !== 'boolean') fail('INVALID_RECORD', 'Invalid source plan approval')
    state.plan = { artifact: canonicalPath(plan.artifact, 'plan artifact'), digest: hash(plan.digest, 'plan'), approved: plan.approved }
  }
  if (new Set(checks.map(check => check.id)).size !== checks.length
    || checks.some(check => !state.policy.checks.some(definition => definition.id === check.id))
    || new Set(reviews.map(review => review.dimension)).size !== reviews.length) {
    fail('INVALID_RECORD', 'Duplicate or unknown source checks/reviews')
  }
  parseTasteProof(v, state)
  return state
}

export class KnowledgeStore {
  readonly root: string
  private readonly filename: string
  private readonly lock: string

  constructor(directory: string) {
    try {
      this.root = canonicalWorktree(directory)
    } catch (error) {
      if (error instanceof NativeDeliveryError) throw error
      fail('INVALID_ROOT', 'Cannot open the project worktree')
    }
    this.filename = this.safePath('.cronus-evidence/knowledge/records.json')
    this.lock = this.safePath('.cronus-evidence/knowledge/writer.lock')
  }

  private safePath(relative: string): string {
    canonicalPath(relative, 'path')
    let current = this.root
    for (const segment of relative.split('/')) {
      current = path.join(current, segment)
      try {
        if (fs.lstatSync(current).isSymbolicLink()) fail('INVALID_PATH', 'Symlinked knowledge or source paths are unsupported')
      } catch (error) {
        if (isRecord(error) && error.code === 'ENOENT') continue
        if (error instanceof NativeDeliveryError) throw error
        fail('STORAGE_ERROR', 'Cannot inspect knowledge or source path')
      }
    }
    return current
  }

  private protectedPath(relative: string, policy?: NativePolicy): string {
    const filename = this.safePath(relative)
    const protectedPaths = ['.git', '.cronus-evidence', '.env', ...(policy?.protectedPaths ?? []), ...(policy?.evidenceDir ? [policy.evidenceDir] : [])]
    if (relative.split('/').some(segment => segment === '.git' || segment === '.env' || segment.startsWith('.env.'))
      || protectedPaths.some(p => {
        const protectedFilename = this.safePath(path.relative(this.root, scopedPath(this.root, p)))
        return within(protectedFilename, filename) || within(filename, protectedFilename)
      })) fail('PROTECTED_INPUT', 'Knowledge applicability cannot include protected paths')
    return filename
  }

  private readFile(relative: string, maximum = 2 * 1024 * 1024): Buffer {
    const filename = this.safePath(relative)
    let descriptor: number | undefined
    try {
      descriptor = fs.openSync(filename, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK)
      const stat = fs.fstatSync(descriptor)
      if (!stat.isFile() || stat.size > maximum || fs.realpathSync(filename) !== filename) fail('INVALID_RECORD', 'Source/store artifact must be a safe regular file')
      return fs.readFileSync(descriptor)
    } catch (error) {
      if (error instanceof NativeDeliveryError) throw error
      return fail('INVALID_RECORD', 'Cannot read source/store artifact')
    } finally {
      if (descriptor !== undefined) storage(() => fs.closeSync(descriptor!))
    }
  }

  private readJSON(relative: string, maximum?: number): { data: unknown; digest: string } {
    const bytes = this.readFile(relative, maximum)
    if (!isUtf8(bytes)) fail('INVALID_RECORD', 'Source/store artifact must contain valid UTF-8')
    try {
      return { data: JSON.parse(bytes.toString('utf8')) as unknown, digest: digest(bytes) }
    } catch {
      fail('INVALID_RECORD', 'Source/store artifact is malformed JSON')
    }
  }

  private readSource(source: KnowledgeSource): SourceSnapshot {
    return storage(() => this.sourceSnapshot(source))
  }

  private sourceSnapshot(source: KnowledgeSource): SourceSnapshot {
    const evidenceRoot = this.safePath(source.evidenceDir)
    if (within(path.join(this.root, '.git'), evidenceRoot) || source.evidenceDir.split('/').some(p => p.startsWith('.env'))) {
      fail('INVALID_PATH', 'Protected source evidence location')
    }
    const runDir = `${source.evidenceDir}/runs/${source.runId}`
    const saved = this.readJSON(`${runDir}/state.json`)
    const rawState = object(saved.data, 'native source state')
    const state = parseState(rawState)
    const rawChecks = array(rawState.checks, 'source checks')
    if (state.root !== this.root || state.id !== source.runId || state.evidenceRoot !== evidenceRoot
      || validatePaths(this.root, state.policy) !== evidenceRoot) fail('INVALID_RECORD', 'Source identity/policy does not match this project/run')
    const inspectionPath = (relative: string): string => path.relative(this.root, scopedPath(this.root, relative))
    const inspectionPolicy = {
      ...state.policy, evidenceDir: source.evidenceDir,
      protectedPaths: state.policy.protectedPaths?.map(inspectionPath)
    }
    for (const p of [state.policy.requirements, ...state.policy.scope, ...state.policy.checkInputs]) {
      this.protectedPath(inspectionPath(p), inspectionPolicy)
    }
    if (state.policyPath) this.protectedPath(inspectionPath(state.policyPath), inspectionPolicy)
    const registered = new Set(state.activation!.generatedPaths.map(p => canonicalPath(p, 'registered artifact')))
    const eligible = new Set<string>()
    const bindings: KnowledgeBinding[] = []
    const artifact = (relative: string, kind: string): Record<string, unknown> => {
      if (path.posix.dirname(relative) !== runDir || !new RegExp(`^${kind}-[0-9a-f-]{36}\\.json$`).test(path.posix.basename(relative))
        || !registered.has(relative)) fail('INVALID_EVIDENCE', 'Evidence is not a registered artifact of the source run')
      const savedArtifact = this.readJSON(relative)
      bindings.push({ path: relative, digest: savedArtifact.digest })
      const data = object(savedArtifact.data, 'source artifact')
      if (state.schemaVersion === 2 || !['plan', 'review', 'signoff'].includes(kind)) rejectOldTaste(data)
      return data
    }
    const activation = state.activation!
    const previous = activation.previousArtifact
      ? parseActivation(artifact(activation.previousArtifact, 'activation-resume')) : undefined
    if (previous && (state.schemaVersion === 2 || previous.initialInventory)
      && stable(previous.initialInventory) !== stable(activation.initialInventory)) {
      fail('INVALID_EVIDENCE', 'Resumed source changed its original inventory')
    }
    for (const probe of activation.probes) {
      if (!probe.artifact) {
        if (probe.status === 'passed') fail('INVALID_EVIDENCE', 'Passed activation probe lacks recorded artifact')
        continue
      }
      const data = artifact(probe.artifact, 'activation-probe')
      if (!probe.invocationId || !probe.inputDigest || data.runId !== state.id || data.host !== state.host
        || data.sessionId !== state.sessionId || data.invocationId !== probe.invocationId || data.command !== probe.command
        || data.cwd !== this.root || data.inputDigest !== probe.inputDigest
        || typeof data.passed !== 'boolean' || typeof data.output !== 'string') {
        fail('INVALID_EVIDENCE', 'Activation artifact does not match recorded invocation')
      }
      if (probe.status === 'passed') {
        if (probe.id === 'activation-guard') {
          if (data.passed !== false || !data.output.includes(GUARD_BLOCK_PREFIX + activation.nonce)) {
            fail('INVALID_EVIDENCE', 'Activation guard lacks observed native denial')
          }
        } else {
          if (data.passed !== true) fail('INVALID_EVIDENCE', 'Activation inventory lacks observed successful native result')
          readInventoryOutput(data.output, activation.nonce, this.root)
        }
      }
    }
    for (const inventory of [activation.initialInventory, activation.currentInventory]) {
      if (!inventory) continue
      const data = artifact(inventory.artifact, 'git-inventory')
      const { artifact: _artifact, ...expected } = inventory
      const current = !previous || (state.schemaVersion === 3 || state.schemaVersion === 4) && !previous.initialInventory || inventory === activation.currentInventory
      if (data.root !== this.root || data.host !== inventory.host || data.sessionId !== inventory.sessionId
        || typeof data.command !== 'string'
        || current && (inventory.host !== state.host || inventory.sessionId !== state.sessionId
          || data.command !== activation.probes.find(probe => probe.id === 'activation-inventory')!.command)
        || Object.entries(expected).some(([key, value]) => stable(data[key]) !== stable(value))) {
        fail('INVALID_EVIDENCE', 'Activation inventory differs from recorded source metadata')
      }
    }
    if (state.plan) {
      const plan = artifact(state.plan.artifact, 'plan')
      if (state.taste || state.playbook) {
        exactKeys(plan, state.schemaVersion === 4
          ? ['content', 'advisoryNotes', 'tasteDigest', 'playbookDigest']
          : ['content', 'advisoryNotes', 'tasteDigest'], 'source plan')
        if (plan.tasteDigest !== state.taste?.digest
          || plan.playbookDigest !== state.playbook?.digest
          || plan.advisoryNotes !== undefined && typeof plan.advisoryNotes !== 'string') {
          fail('INVALID_EVIDENCE', 'Source plan frozen-context linkage differs')
        }
      }
      if (typeof plan.content !== 'string'
        || planDigest(
          plan.content,
          typeof plan.advisoryNotes === 'string' ? plan.advisoryNotes : undefined,
          state.taste?.digest,
          state.playbook?.digest
        ) !== state.plan.digest) {
        fail('INVALID_EVIDENCE', 'Source plan digest does not match')
      }
      if (state.plan.approved) {
        if (!state.decisions.some(d => d.kind === 'approve-plan' && d.subjectDigest === tasteSubject(state, 'approve-plan'))) fail('INVALID_EVIDENCE', 'Source plan lacks recorded human approval')
        eligible.add(state.plan.artifact)
      }
    }
    for (const [index, check] of state.checks.entries()) {
      if (!check.artifact) {
        if (check.status === 'passed') fail('INVALID_EVIDENCE', 'Passed check lacks an observed artifact')
        continue
      }
      const data = artifact(check.artifact, 'check')
      if ((state.taste || state.playbook) && check.status === 'passed'
        && object(rawChecks[index], 'source check').artifactDigest !== bindings.at(-1)?.digest) {
        fail('INVALID_EVIDENCE', 'Observed check artifact digest differs from saved native proof')
      }
      const definition = state.policy.checks.find(c => c.id === check.id)!
      if (!check.invocationId || !check.inputDigest || data.runId !== state.id || data.checkId !== check.id
        || data.invocationId !== check.invocationId || data.command !== definition.command || data.cwd !== this.root
        || data.inputDigest !== check.inputDigest || data.observedBy !== state.host || typeof data.passed !== 'boolean'
        || typeof data.cancelled !== 'boolean' || typeof data.output !== 'string'
        || check.status === 'passed' && (data.passed !== true || data.cancelled !== false)) {
        fail('INVALID_EVIDENCE', 'Check artifact does not match the recorded native observation')
      }
      if (check.status === 'passed' && check.inputDigest === state.verifiedInputDigest) eligible.add(check.artifact)
    }
    const currentBaseline = state.baseline?.planDigest === state.plan?.digest ? state.baseline : undefined
    let baselineComplete = !currentBaseline
      || (!currentBaseline.recording && currentBaseline.checks.length === state.policy.checks.length)
    for (const check of state.baseline?.checks ?? []) {
      const data = artifact(check.artifact, 'check')
      const definition = state.policy.checks.find(c => c.id === check.id)!
      if (bindings.at(-1)?.digest !== check.artifactDigest
        || data.runId !== state.id || data.checkId !== check.id || data.invocationId !== check.invocationId
        || data.command !== definition.command || data.cwd !== this.root
        || data.inputDigest !== state.baseline!.inputDigest || data.observedBy !== check.host
        || data.baselinePlanDigest !== state.baseline!.planDigest
        || data.baselineProductDigest !== state.baseline!.productDigest
        || data.passed !== (check.status === 'passed') || data.cancelled !== false || typeof data.output !== 'string'
        || (data.outputTruncated !== undefined && typeof data.outputTruncated !== 'boolean')
        || (data.outputUnavailable !== undefined && typeof data.outputUnavailable !== 'boolean')) {
        fail('INVALID_EVIDENCE', 'Baseline check artifact does not match the recorded observation')
      }
      const flags = baselineOutputFlags(data.output, data.outputTruncated, data.outputUnavailable)
      if (currentBaseline && (flags.outputTruncated || flags.outputUnavailable)) baselineComplete = false
    }
    for (const review of state.reviews) {
      const data = artifact(review.artifact, 'review')
      if (state.taste || state.playbook) {
        exactKeys(data, state.schemaVersion === 4
          ? ['dimension', 'passed', 'notes', 'reviewer', 'provenance', 'inputDigest', 'runId', 'tasteDigest', 'playbookDigest', 'revision']
          : ['dimension', 'passed', 'notes', 'reviewer', 'provenance', 'inputDigest', 'runId', 'tasteDigest', 'revision'], 'source review')
      }
      const { artifact: _artifact, ...expected } = review
      if (data.runId !== state.id || Object.entries(expected).some(([key, value]) => data[key] !== value)) {
        fail('INVALID_EVIDENCE', 'Review artifact does not match the recorded review')
      }
      if (review.passed && review.provenance === 'human' && review.inputDigest === state.verifiedInputDigest) eligible.add(review.artifact)
    }
    let signoff: KnowledgeBinding | undefined
    if (state.finalArtifact) {
      const data = artifact(state.finalArtifact, 'signoff')
      if (state.taste || state.playbook) {
        exactKeys(data, state.schemaVersion === 4
          ? ['schemaVersion', 'runId', 'root', 'level', 'tasteDigest', 'playbookDigest', 'requirementDigest',
            'inputDigest', 'achieved', 'criteria', 'checks', 'reviews', 'activation', 'assurance']
          : ['schemaVersion', 'runId', 'root', 'level', 'tasteDigest', 'requirementDigest',
            'inputDigest', 'achieved', 'criteria', 'checks', 'reviews', 'activation', 'assurance'], 'source signoff')
        if (data.tasteDigest !== state.taste?.digest || data.playbookDigest !== state.playbook?.digest) {
          fail('INVALID_EVIDENCE', 'Signoff frozen-context linkage differs')
        }
      }
      const criteria = state.policy.criteria.map(criterion => ({
        id: criterion.id, description: criterion.description, outcome: 'passed',
        evidence: criterion.checkIds.map(id => state.checks.find(c => c.id === id)?.artifact)
      }))
      if (state.outcome !== 'completed' || state.stage !== 'finalize' || data.schemaVersion !== 1
        || data.runId !== state.id || data.root !== this.root || data.level !== state.level
        || data.inputDigest !== state.verifiedInputDigest || data.requirementDigest !== state.requirementDigest
        || data.achieved !== (state.level === 'L1' ? 'local_verified' : 'review_completed')
        || stable(data.criteria) !== stable(criteria) || stable(data.checks) !== stable(state.checks)
        || stable(data.reviews) !== stable(state.reviews)
        || stable(data.activation) !== stable({ ...state.activation, generatedPaths: state.activation!.generatedPaths.filter(p => p !== state.finalArtifact) })
        || typeof data.assurance !== 'string' || !data.assurance) {
        fail('INVALID_EVIDENCE', 'Final signoff does not match recorded criteria/checks/source')
      }
      signoff = bindings.find(binding => binding.path === state.finalArtifact)
    } else if (state.outcome === 'completed') fail('INVALID_EVIDENCE', 'Completed source lacks finalized signoff evidence')
    const evidenceBindings = [...new Map(bindings.map(binding => [binding.path, binding])).values()].sort((a, b) => a.path.localeCompare(b.path))
    const preview: KnowledgeSourcePreview = {
      source, policy: state.policy, outcome: state.outcome,
      ...(state.taste ? { taste: state.taste } : {}),
      ...(state.playbook ? { playbook: state.playbook } : {}),
      digest: digest(stable({ state: saved.digest, evidenceBindings })),
      ...(state.verifiedInputDigest ? { verifiedInputDigest: state.verifiedInputDigest } : {}),
      evidenceBindings, ...(signoff ? { signoff } : {})
    }
    return { state, preview, registered, eligible, baselineComplete }
  }

  private verified(snapshot: SourceSnapshot, completed = false): void {
    const state = snapshot.state
    if (!snapshot.baselineComplete || state.recoveryPending || state.blocker || (completed ? state.outcome !== 'completed' : !['active', 'completed'].includes(state.outcome))
      || !['review', 'finalize'].includes(state.stage) || !activationReady(state.activation)
      || !state.plan?.approved || !state.verifiedInputDigest || state.checks.length !== state.policy.checks.length
      || state.checks.some(c => c.status !== 'passed' || c.inputDigest !== state.verifiedInputDigest || !c.artifact)) {
      fail('UNVERIFIED_SOURCE', completed ? 'Acceptance requires completed successful local signoff' : 'Proposal requires observed passed current verification')
    }
    if (state.outcome === 'active') {
      if (storage(() => inputDigest(this.root, state.policy)) !== state.verifiedInputDigest
        || digest(this.readFile(path.relative(this.root, scopedPath(this.root, state.policy.requirements)))) !== state.requirementDigest
        || storage(() => inputDigest(this.root, { ...state.policy, scope: state.policy.checkInputs })) !== state.approvedCheckDigest
        || state.policyPath && digest(this.readFile(path.relative(this.root, scopedPath(this.root, state.policyPath)))) !== state.policyFileDigest) {
        fail('STALE_EVIDENCE', 'Active source inputs changed after verification')
      }
    }
    if (state.outcome === 'completed' && state.level === 'L2'
      && !['requirement', 'correctness', 'security'].every(dimension =>
        state.reviews.some(r => r.dimension === dimension && r.passed && r.inputDigest === state.verifiedInputDigest))) {
      fail('UNVERIFIED_SOURCE', 'Completed source lacks required reviews')
    }
  }

  source(input: KnowledgeSource): KnowledgeSourcePreview {
    const snapshot = this.readSource(parseSource(input))
    if (snapshot.state.outcome === 'completed' && !snapshot.baselineComplete) {
      const { signoff: _signoff, ...preview } = snapshot.preview
      return { ...preview, outcome: 'blocked' }
    }
    if (snapshot.state.outcome === 'completed') this.verified(snapshot, true)
    return snapshot.preview
  }

  private applicability(relative: string, policy: NativePolicy): KnowledgeBinding {
    const filename = this.protectedPath(relative, policy)
    if (![...policy.scope, ...policy.checkInputs].some(p => within(scopedPath(this.root, p), filename))) {
      fail('INVALID_SCOPE', 'Knowledge applicability must be within source policy scope/checkInputs')
    }
    // Reuse native scoped hashing, including absence, directories, and protected descendants.
    return { path: relative, digest: storage(() => inputDigest(this.root, { ...policy, scope: [relative], checkInputs: [] })) }
  }

  private load(): Document {
    this.safePath('.cronus-evidence/knowledge/records.json')
    if (!fs.existsSync(this.filename)) return { schemaVersion: 1, records: [], receipts: [] }
    const data = object(this.readJSON('.cronus-evidence/knowledge/records.json', Infinity).data, 'knowledge store')
    exactKeys(data, ['schemaVersion', 'records', 'receipts'], 'knowledge store')
    if (data.schemaVersion !== 1) fail('INVALID_RECORD', 'Unsupported knowledge store schema')
    const records = array(data.records, 'knowledge records', Infinity).map(value => this.parseRecord(value))
    const receipts = array(data.receipts, 'knowledge receipts', Infinity).map(value => {
      const receipt = object(value, 'knowledge receipt')
      exactKeys(receipt, ['id', 'requestDigest', 'result'], 'knowledge receipt')
      const result = object(receipt.result, 'knowledge receipt result')
      exactKeys(result, ['outcome', 'record', 'reason', 'warnings'], 'knowledge receipt result')
      const outcome = enumeration(result.outcome, ['proposed', 'duplicate', 'accepted', 'rejected', 'deprecated'], 'receipt outcome')
      const parsed: KnowledgeResult = {
        outcome, record: this.parseRecord(result.record),
        ...(result.reason !== undefined ? { reason: safeText(result.reason, 'receipt reason') } : {}),
        ...(result.warnings !== undefined ? { warnings: array(result.warnings, 'receipt warnings').map(v => safeText(v, 'receipt warning')) } : {})
      }
      if (outcome !== 'duplicate' && parsed.record.status !== outcome) fail('INVALID_RECORD', 'Knowledge receipt outcome does not match its record snapshot')
      return { id: identifier(receipt.id, 'receipt id'), requestDigest: hash(receipt.requestDigest, 'receipt request'), result: parsed }
    })
    if (new Set(records.map(record => record.id)).size !== records.length || new Set(receipts.map(receipt => receipt.id)).size !== receipts.length) {
      fail('INVALID_RECORD', 'Duplicate knowledge records/receipts')
    }
    if (receipts.some(receipt => !records.some(record => record.id === receipt.result.record?.id
      && record.revision >= receipt.result.record.revision))) fail('INVALID_RECORD', 'Knowledge receipt is not linked to a stored record version')
    return { schemaVersion: 1, records, receipts }
  }

  private parseRecord(value: unknown): KnowledgeRecord {
    const record = object(value, 'knowledge record')
    exactKeys(record, [...candidateKeys, 'id', 'status', 'revision', 'source', 'createdAt', 'updatedAt',
      'sourceInputDigest', 'sourcePolicyDigest', 'sourceSignoff', 'evidenceBindings', 'applicabilityDigests',
      'applicabilityVerified', 'decisions', 'sourceTaste', 'sourcePlaybook'], 'knowledge record')
    const candidate = parseCandidate(Object.fromEntries(candidateKeys.map(key => [key, record[key]])))
    const bindings = (value: unknown, name: string): KnowledgeBinding[] =>
      array(value, name, Infinity).map(value => {
        const binding = object(value, name)
        exactKeys(binding, ['path', 'digest'], name)
        return { path: canonicalPath(binding.path, `${name} path`), digest: hash(binding.digest, name) }
      })
    const parsed: KnowledgeRecord = {
      ...candidate, id: identifier(record.id, 'knowledge id'),
      status: enumeration(record.status, ['proposed', 'accepted', 'rejected', 'deprecated'], 'knowledge status'),
      revision: integer(record.revision, 'knowledge revision', 1), source: parseSource(record.source),
      createdAt: timestamp(record.createdAt, 'knowledge createdAt'), updatedAt: timestamp(record.updatedAt, 'knowledge updatedAt'),
      sourceInputDigest: hash(record.sourceInputDigest, 'source input'), sourcePolicyDigest: hash(record.sourcePolicyDigest, 'source policy'),
      evidenceBindings: bindings(record.evidenceBindings, 'evidence binding'),
      applicabilityDigests: bindings(record.applicabilityDigests, 'applicability binding'),
      applicabilityVerified: record.applicabilityVerified === true,
      decisions: array(record.decisions, 'knowledge decisions').map(value => {
        const decision = object(value, 'knowledge decision')
        exactKeys(decision, ['action', 'actor', 'at', 'revision', 'operationId'], 'knowledge decision')
        return {
          action: enumeration(decision.action, ['accept', 'reject', 'deprecate'], 'decision action'),
          actor: safeText(decision.actor, 'decision actor', 200), at: timestamp(decision.at, 'decision at'),
          revision: integer(decision.revision, 'decision revision', 1), operationId: identifier(decision.operationId, 'decision operationId')
        }
      })
    }
    if (record.sourceSignoff !== undefined) {
      const binding = object(record.sourceSignoff, 'source signoff binding')
      exactKeys(binding, ['path', 'digest'], 'source signoff binding')
      parsed.sourceSignoff = { path: canonicalPath(binding.path, 'source signoff path'), digest: hash(binding.digest, 'source signoff') }
    }
    if (record.sourceTaste !== undefined) {
      try {
        parsed.sourceTaste = validateTasteSnapshot(record.sourceTaste)
      } catch (error) {
        if (!(error instanceof TasteError)) throw error
        fail('INVALID_RECORD', 'Invalid historical source developer taste')
      }
    }
    if (record.sourcePlaybook !== undefined) {
      try {
        parsed.sourcePlaybook = validatePlaybookSnapshot(record.sourcePlaybook)
      } catch (error) {
        if (!(error instanceof PlaybookError)) throw error
        fail('INVALID_RECORD', 'Invalid historical source playbook')
      }
    }
    if (typeof record.applicabilityVerified !== 'boolean' || !parsed.evidenceBindings.length || parsed.evidenceRefs.some(p => !parsed.evidenceBindings.some(b => b.path === p))
      || stable(parsed.applicabilityDigests.map(b => b.path).sort()) !== stable(parsed.appliesTo)
      || new Set(parsed.evidenceBindings.map(b => b.path)).size !== parsed.evidenceBindings.length
      || parsed.decisions.length !== parsed.revision - 1) fail('INVALID_RECORD', 'Knowledge bindings/audit are inconsistent')
    const runDir = `${parsed.source.evidenceDir}/runs/${parsed.source.runId}`
    for (const binding of [...parsed.evidenceBindings, ...(parsed.sourceSignoff ? [parsed.sourceSignoff] : [])]) {
      this.safePath(binding.path)
      if (path.posix.dirname(binding.path) !== runDir
        || !/^(?:check|review|plan|activation-probe|activation-resume|git-inventory|signoff)-[0-9a-f-]{36}\.json$/.test(path.posix.basename(binding.path))) {
        fail('INVALID_RECORD', 'Knowledge bindings must belong to their source run artifacts')
      }
    }
    const expectedActions = parsed.status === 'proposed' ? [] : parsed.status === 'accepted' ? ['accept'] : parsed.status === 'rejected' ? ['reject'] : ['accept', 'deprecate']
    if (stable(parsed.decisions.map(d => d.action)) !== stable(expectedActions)
      || parsed.decisions.some((d, index) => d.revision !== index + 2)
      || ['accepted', 'deprecated'].includes(parsed.status) && !parsed.sourceSignoff) fail('INVALID_RECORD', 'Knowledge decision audit/signoff is inconsistent')
    for (const p of parsed.appliesTo) this.protectedPath(p)
    return parsed
  }

  private receipt(document: Document, operationId: string, requestDigest: string): KnowledgeResult | undefined {
    const receipt = document.receipts.find(r => r.id === operationId)
    if (receipt && receipt.requestDigest !== requestDigest) fail('OPERATION_CONFLICT', 'Operation ID was already used for a different request')
    return receipt?.result
  }

  private write<T>(operation: () => T): T {
    this.safePath('.cronus-evidence/knowledge/writer.lock')
    let owned: fs.Stats | undefined
    let descriptor: number | undefined
    try {
      fs.mkdirSync(path.dirname(this.lock), { recursive: true, mode: 0o700 })
      try {
        descriptor = fs.openSync(this.lock, 'wx', 0o600)
      } catch (error) {
        if (isRecord(error) && error.code === 'EEXIST') fail('CONFLICT', 'Another knowledge-store writer holds the lock')
        throw error
      }
      owned = fs.fstatSync(descriptor)
      return operation()
    } catch (error) {
      if (error instanceof NativeDeliveryError) throw error
      return fail('STORAGE_ERROR', 'Knowledge-store write failed')
    } finally {
      if (descriptor !== undefined) storage(() => fs.closeSync(descriptor!))
      if (owned) {
        try {
          const current = fs.lstatSync(this.lock)
          if (current.ino === owned.ino && current.dev === owned.dev && !current.isSymbolicLink()) fs.unlinkSync(this.lock)
        } catch (error) {
          if (!isRecord(error) || error.code !== 'ENOENT') fail('STORAGE_ERROR', 'Cannot release the owned knowledge-store lock')
        }
      }
    }
  }

  private save(document: Document): void {
    this.safePath('.cronus-evidence/knowledge/records.json')
    const relative = `.cronus-evidence/knowledge/records.json.${randomUUID()}.tmp`
    const temporary = this.safePath(relative)
    let descriptor: number | undefined
    let owned: fs.Stats | undefined
    try {
      descriptor = fs.openSync(temporary, 'wx', 0o600)
      owned = fs.fstatSync(descriptor)
      fs.writeFileSync(descriptor, JSON.stringify(document, null, 2) + '\n')
      fs.fsyncSync(descriptor)
      fs.closeSync(descriptor)
      descriptor = undefined
      fs.renameSync(temporary, this.filename)
      const directory = fs.openSync(path.dirname(this.filename), 'r')
      try {
        fs.fsyncSync(directory)
      } finally {
        fs.closeSync(directory)
      }
    } finally {
      if (descriptor !== undefined) fs.closeSync(descriptor)
      if (owned && fs.existsSync(temporary)) {
        const stat = fs.lstatSync(temporary)
        if (stat.ino === owned.ino && stat.dev === owned.dev && !stat.isSymbolicLink()) fs.unlinkSync(temporary)
      }
    }
  }

  propose(input: KnowledgeSource, value: unknown, operation: string): KnowledgeResult {
    const source = parseSource(input)
    const operationId = identifier(operation, 'operationId')
    if (value === null || value === undefined) {
      const snapshot = this.readSource(source)
      this.receipt(this.load(), operationId, digest(stable({ kind: 'propose', source, candidate: null })))
      this.verified(snapshot)
      return { outcome: 'skipped', reason: 'No knowledge candidate proposed' }
    }
    const candidate = parseCandidate(value)
    const snapshot = this.readSource(source)
    const requestDigest = digest(stable({ kind: 'propose', source, candidate }))
    const previous = this.load()
    const replay = this.receipt(previous, operationId, requestDigest)
    if (replay?.record) {
      this.bound(previous.records.find(record => record.id === replay.record?.id) ?? replay.record, snapshot)
      return replay
    }
    this.verified(snapshot)
    for (const ref of candidate.evidenceRefs) {
      this.safePath(ref)
      if (!snapshot.eligible.has(ref)) fail('INVALID_EVIDENCE', 'Candidate evidence must be a current passed check, human review, or approved plan of its source')
    }
    const applicabilityDigests = candidate.appliesTo.map(p => this.applicability(p, snapshot.state.policy))
    const reason = valueGate(candidate)
    if (reason) return { outcome: 'skipped', reason }
    const applicabilityVerified = storage(() => inputDigest(this.root, snapshot.state.policy)) === snapshot.state.verifiedInputDigest
    const duplicate = previous.records.find(record => ['proposed', 'accepted'].includes(record.status)
      && identity(record) === identity(candidate)
      && record.applicabilityVerified === applicabilityVerified
      && stable(record.applicabilityDigests) === stable(applicabilityDigests))
    if (duplicate) {
      this.makePreview(duplicate)
      return { outcome: 'duplicate', record: duplicate, reason: 'Exact reusable candidate already exists' }
    }
    return this.write(() => {
      const document = this.load()
      const retry = this.receipt(document, operationId, requestDigest)
      if (retry?.record) {
        this.bound(document.records.find(record => record.id === retry.record?.id) ?? retry.record, this.readSource(source))
        return retry
      }
      const existing = document.records.find(record => ['proposed', 'accepted'].includes(record.status)
        && identity(record) === identity(candidate)
        && record.applicabilityVerified === applicabilityVerified
        && stable(record.applicabilityDigests) === stable(applicabilityDigests))
      if (existing) {
        this.makePreview(existing)
        return { outcome: 'duplicate', record: existing, reason: 'Exact reusable candidate already exists' }
      }
      const fresh = this.readSource(source)
      this.verified(fresh)
      if (fresh.preview.digest !== snapshot.preview.digest) fail('CONFLICT', 'Source changed while proposing knowledge')
      const now = new Date().toISOString()
      const record: KnowledgeRecord = {
        ...candidate, id: `knowledge-${randomUUID()}`, status: 'proposed', revision: 1, source,
        createdAt: now, updatedAt: now, sourceInputDigest: fresh.state.verifiedInputDigest!,
        sourcePolicyDigest: digest(stable({ policy: fresh.state.policy, requirementDigest: fresh.state.requirementDigest })),
        ...(fresh.state.taste ? { sourceTaste: fresh.state.taste } : {}),
        ...(fresh.state.playbook ? { sourcePlaybook: fresh.state.playbook } : {}),
        ...(fresh.preview.signoff ? { sourceSignoff: fresh.preview.signoff } : {}),
        evidenceBindings: fresh.preview.evidenceBindings.filter(binding => binding.path !== fresh.state.finalArtifact),
        applicabilityDigests, applicabilityVerified: storage(() => inputDigest(this.root, fresh.state.policy)) === fresh.state.verifiedInputDigest, decisions: []
      }
      const warnings = this.similar(document.records, record)
      if (!record.applicabilityVerified) warnings.push('Historical signoff remains valid; current applicability is unverified and excluded from lookup')
      const result: KnowledgeResult = { outcome: 'proposed', record, ...(warnings.length ? { warnings } : {}) }
      document.records.push(record)
      document.receipts.push({ id: operationId, requestDigest, result })
      this.save(document)
      return result
    })
  }

  private similar(records: KnowledgeRecord[], candidate: KnowledgeCandidate): string[] {
    const tokens = new Set(normalized(candidate.claim).match(/[a-z0-9]{4,}/g) ?? [])
    return records.filter(record => ['accepted', 'proposed'].includes(record.status)
      && record.appliesTo.some(p => candidate.appliesTo.some(q => within(this.safePath(p), this.safePath(q)) || within(this.safePath(q), this.safePath(p)))))
      .filter(record => {
        const words = new Set(normalized(record.claim).match(/[a-z0-9]{4,}/g) ?? [])
        return [...tokens].filter(token => words.has(token)).length >= 3
      })
      .slice(0, 5)
      .map(record => `Related ${record.status} reference ${record.id}; human should compare potentially conflicting claims`)
  }

  private bound(record: KnowledgeRecord, snapshot: SourceSnapshot): void {
    if (record.sourceTaste?.digest !== snapshot.state.taste?.digest) {
      fail('STALE_EVIDENCE', 'Historical developer-taste context differs from originating source')
    }
    if (record.sourcePlaybook?.digest !== snapshot.state.playbook?.digest) {
      fail('STALE_EVIDENCE', 'Historical playbook context differs from originating source')
    }
    if (digest(stable({ policy: snapshot.state.policy, requirementDigest: snapshot.state.requirementDigest })) !== record.sourcePolicyDigest
      || ['accepted', 'deprecated'].includes(record.status) && snapshot.state.verifiedInputDigest !== record.sourceInputDigest) {
      fail('STALE_EVIDENCE', 'Immutable originating policy/verified input binding changed')
    }
    for (const binding of record.evidenceBindings) {
      if (!snapshot.registered.has(binding.path) || digest(this.readFile(binding.path)) !== binding.digest) {
        fail('STALE_EVIDENCE', 'Immutable originating evidence changed or disappeared')
      }
      if (record.sourceSignoff && (snapshot.preview.signoff?.path !== record.sourceSignoff.path
        || snapshot.preview.signoff.digest !== record.sourceSignoff.digest)) {
        fail('STALE_EVIDENCE', 'Immutable finalized source signoff changed or disappeared')
      }
    }
  }

  private makePreview(record: KnowledgeRecord): KnowledgeDecisionPreview {
    const snapshot = this.readSource(record.source)
    if (snapshot.state.outcome === 'completed' || ['accepted', 'deprecated'].includes(record.status)) this.verified(snapshot, true)
    this.bound(record, snapshot)
    const payload = { id: record.id, revision: record.revision, record, source: snapshot.preview }
    return { ...payload, digest: digest(stable(payload)) }
  }

  preview(input: string): KnowledgeDecisionPreview {
    const id = identifier(input, 'knowledge id')
    const record = this.load().records.find(record => record.id === id)
    if (!record) fail('NOT_FOUND', 'Knowledge record does not exist')
    return this.makePreview(record)
  }

  decide(input: string, decision: KnowledgeDecision, revision: number, expected: string, operation: string, actorInput: string): KnowledgeResult {
    const id = identifier(input, 'knowledge id')
    const action = enumeration(decision, ['accept', 'reject', 'deprecate'], 'knowledge decision')
    const expectedRevision = integer(revision, 'expectedRevision', 1)
    const expectedDigest = hash(expected, 'expected preview')
    const operationId = identifier(operation, 'operationId')
    const actor = safeText(actorInput, 'actor', 200)
    const requestDigest = digest(stable({ kind: 'decide', id, action, expectedRevision, expectedDigest, actor }))
    const existing = this.load()
    const record = existing.records.find(record => record.id === id)
    if (!record) fail('NOT_FOUND', 'Knowledge record does not exist')
    // Read current source before replay: a receipt must never hide corrupted provenance.
    this.makePreview(record)
    const replay = this.receipt(existing, operationId, requestDigest)
    if (replay) return replay
    return this.write(() => {
      const document = this.load()
      const target = document.records.find(record => record.id === id)
      if (!target) fail('NOT_FOUND', 'Knowledge record does not exist')
      const preview = this.makePreview(target)
      const retry = this.receipt(document, operationId, requestDigest)
      if (retry) return retry
      if (target.revision !== expectedRevision) fail('STALE_REVISION', 'Knowledge record revision changed')
      if (preview.digest !== expectedDigest) fail('STALE_PREVIEW', 'Knowledge content or bound source changed after human preview')
      if (action === 'deprecate' ? target.status !== 'accepted' : target.status !== 'proposed') {
        fail('INVALID_DECISION', 'Decision is not permitted for the current knowledge status')
      }
      if (action === 'accept') {
        const snapshot = this.readSource(target.source)
        this.verified(snapshot, true)
        if (snapshot.state.verifiedInputDigest !== target.sourceInputDigest
          || digest(stable({ policy: snapshot.state.policy, requirementDigest: snapshot.state.requirementDigest })) !== target.sourcePolicyDigest
          || target.evidenceRefs.some(p => !snapshot.eligible.has(p))) {
          fail('STALE_EVIDENCE', 'Completed source no longer matches immutable originating verification')
        }
        target.sourceSignoff = snapshot.preview.signoff
      }
      const now = new Date().toISOString()
      target.status = action === 'accept' ? 'accepted' : action === 'reject' ? 'rejected' : 'deprecated'
      target.revision++
      target.updatedAt = now
      target.decisions.push({ action, actor, at: now, revision: target.revision, operationId })
      const result: KnowledgeResult = { outcome: target.status, record: target }
      if (!target.applicabilityVerified) result.warnings = ['Historical reference has unverified present applicability and is excluded from lookup']
      document.receipts.push({ id: operationId, requestDigest, result })
      this.save(document)
      return result
    })
  }

  lookup(input: { query: string; paths: string[] }): KnowledgeResult {
    const request = object(input, 'lookup')
    exactKeys(request, ['query', 'paths'], 'lookup')
    const query = normalized(safeText(request.query, 'query', 300))
    const requestedPaths = paths(request.paths, 'lookup paths')
    for (const p of requestedPaths) this.protectedPath(p)
    const tokens = query.match(/[\p{L}\p{N}]{2,}/gu) ?? [query]
    const warnings: string[] = []
    const records: KnowledgeRecord[] = []
    let budget = 0
    for (const record of this.load().records.sort((a, b) => a.id.localeCompare(b.id))) {
      if (record.status !== 'accepted'
        || !record.appliesTo.some(p => requestedPaths.some(q => within(this.safePath(p), this.safePath(q)) || within(this.safePath(q), this.safePath(p))))
        || !tokens.some(token => normalized(`${record.claim} ${record.reuseWhen} ${record.reasonToKeep}`).includes(token))) continue
      const source = this.readSource(record.source)
      this.verified(source, true)
      this.bound(record, source)
      const stale = !record.applicabilityVerified || record.applicabilityDigests.some(binding =>
        this.applicability(binding.path, source.state.policy).digest !== binding.digest)
      if (stale) {
        warnings.push(`Stale scoped applicability excluded for reference ${record.id}`)
        continue
      }
      const size = stable(record).length
      if (records.length >= 8 || budget + size > 24_000) {
        warnings.push('Lookup result/content budget reached; narrow query and paths')
        break
      }
      records.push(record)
      budget += size
    }
    return { outcome: 'found', records, ...(warnings.length ? { reason: 'Some references were excluded', warnings: warnings.slice(0, 8) } : {}) }
  }
}
