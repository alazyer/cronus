import { TasteError, validateTasteSnapshot } from '../taste.js'
import { PlaybookError, validatePlaybookSnapshot } from '../playbook.js'
import { isRecord, NativeDeliveryError } from './contracts.js'
import type { NativeBaseline, NativeRunState } from './contracts.js'
import { digest } from './storage.js'

function invalid(message: string): never {
  throw new NativeDeliveryError('INVALID_RECORD', message)
}

const TASTE_KEYS = ['taste', 'tasteDigest', 'sourceTaste']
const PLAYBOOK_KEYS = ['playbook', 'playbookDigest', 'sourcePlaybook', 'consecutiveVerifyFailures', 'verifyWaveFailed', 'baseline']

export function rejectOldTaste(value: unknown): void {
  if (Array.isArray(value)) value.forEach(rejectOldTaste)
  else if (isRecord(value)) {
    if (Object.keys(value).some(key => TASTE_KEYS.includes(key) || PLAYBOOK_KEYS.includes(key))) {
      invalid('Taste- and playbook-bearing records require native schemaVersion 3 or 4')
    }
    Object.values(value).forEach(rejectOldTaste)
  }
}

function rejectOldPlaybook(value: unknown): void {
  if (Array.isArray(value)) value.forEach(rejectOldPlaybook)
  else if (isRecord(value)) {
    if (Object.keys(value).some(key => PLAYBOOK_KEYS.includes(key))) {
      invalid('Playbook-bearing records require native schemaVersion 4')
    }
    Object.values(value).forEach(rejectOldPlaybook)
  }
}

function keys(value: unknown, allowed: readonly string[], schemaVersion: 3 | 4): void {
  if (!isRecord(value) || Object.keys(value).some(key => !allowed.includes(key))) {
    invalid(`Unsupported schemaVersion ${schemaVersion} proof fields`)
  }
}

export function tasteSubject(state: NativeRunState, kind: 'start' | 'approve-plan'): string {
  const subject = kind === 'start' ? { policy: state.policy } : { planDigest: state.plan?.digest }
  if (!state.taste && !state.playbook) {
    return kind === 'start' ? digest(JSON.stringify(state.policy)) : state.plan!.digest
  }
  return digest(JSON.stringify({
    ...subject,
    ...(state.taste ? { tasteDigest: state.taste.digest } : {}),
    ...(state.playbook ? { playbookDigest: state.playbook.digest } : {})
  }))
}

export function planDigest(
  content: string,
  advisoryNotes?: string,
  tasteDigest?: string,
  playbookDigest?: string
): string {
  if (!tasteDigest && !playbookDigest) return digest(content)
  return digest(JSON.stringify({
    content,
    ...(advisoryNotes !== undefined ? { advisoryNotes } : {}),
    ...(tasteDigest ? { tasteDigest } : {}),
    ...(playbookDigest ? { playbookDigest } : {})
  }))
}

/** Attach only validated context fields; both native and knowledge readers use this linkage. */
export function parseTasteProof(value: Record<string, unknown>, state: NativeRunState): void {
  if (state.schemaVersion !== 3 && state.schemaVersion !== 4) {
    rejectOldTaste(value)
    return
  }
  const version = state.schemaVersion
  if (version === 3) {
    rejectOldPlaybook(value)
    keys(value, ['schemaVersion', 'id', 'root', 'evidenceRoot', 'host', 'sessionId', 'level',
      'stage', 'outcome', 'revision', 'createdAt', 'updatedAt', 'policy', 'policyPath',
      'policyFileDigest', 'requirementDigest', 'baselineInputDigest', 'approvedCheckDigest',
      'activation', 'verifiedInputDigest', 'plan', 'checks', 'reviews', 'blocker', 'operations',
      'decisions', 'recoveryPending', 'finalArtifact', 'taste'], 3)
    try {
      state.taste = validateTasteSnapshot(value.taste)
    } catch (error) {
      if (!(error instanceof TasteError)) throw error
      invalid('Invalid saved developer-taste snapshot')
    }
  } else {
    keys(value, ['schemaVersion', 'id', 'root', 'evidenceRoot', 'host', 'sessionId', 'level',
      'stage', 'outcome', 'revision', 'createdAt', 'updatedAt', 'policy', 'policyPath',
      'policyFileDigest', 'requirementDigest', 'baselineInputDigest', 'approvedCheckDigest',
      'activation', 'verifiedInputDigest', 'plan', 'checks', 'reviews', 'blocker', 'operations',
      'decisions', 'recoveryPending', 'finalArtifact', 'taste', 'playbook',
      'consecutiveVerifyFailures', 'verifyWaveFailed', 'baseline'], 4)
    try {
      state.playbook = validatePlaybookSnapshot(value.playbook)
    } catch (error) {
      if (!(error instanceof PlaybookError)) throw error
      invalid('Invalid saved playbook snapshot')
    }
    if (state.playbook.minLevel === 'L2' && state.level !== 'L2') {
      invalid('Saved state violates playbook minimum level requirement')
    }
    if (value.taste !== undefined) {
      try {
        state.taste = validateTasteSnapshot(value.taste)
      } catch (error) {
        if (!(error instanceof TasteError)) throw error
        invalid('Invalid saved developer-taste snapshot')
      }
    }
    if (value.consecutiveVerifyFailures !== undefined) {
      if (typeof value.consecutiveVerifyFailures !== 'number'
        || !Number.isSafeInteger(value.consecutiveVerifyFailures)
        || value.consecutiveVerifyFailures < 0
        || value.consecutiveVerifyFailures > 1000) {
        invalid('Invalid saved consecutiveVerifyFailures counter')
      }
      state.consecutiveVerifyFailures = value.consecutiveVerifyFailures
    }
    if (value.verifyWaveFailed !== undefined) {
      if (typeof value.verifyWaveFailed !== 'boolean') {
        invalid('Invalid saved verifyWaveFailed marker')
      }
      state.verifyWaveFailed = value.verifyWaveFailed
    }
    if (value.baseline !== undefined) {
      keys(value.baseline, ['planDigest', 'inputDigest', 'productDigest', 'recording', 'checks'], 4)
      const baseline = value.baseline as Record<string, unknown>
      if (state.playbook.source !== 'builtin'
        || !['performance-investigation', 'metric-improvement'].includes(state.playbook.id)
        || typeof baseline.planDigest !== 'string' || !/^[a-f0-9]{64}$/.test(baseline.planDigest)
        || baseline.inputDigest !== state.baselineInputDigest
        || typeof baseline.productDigest !== 'string' || !/^[a-f0-9]{64}$/.test(baseline.productDigest)
        || typeof baseline.recording !== 'boolean' || !Array.isArray(baseline.checks)
        || baseline.checks.length > state.policy.checks.length) {
        invalid('Invalid saved baseline')
      }
      const checks = baseline.checks.map((item: unknown): NativeBaseline['checks'][number] => {
        keys(item, ['id', 'status', 'invocationId', 'host', 'artifact', 'artifactDigest'], 4)
        const check = item as Record<string, unknown>
        if (typeof check.id !== 'string' || !state.policy.checks.some(c => c.id === check.id)
          || (check.status !== 'passed' && check.status !== 'failed')
          || typeof check.invocationId !== 'string' || !check.invocationId
          || typeof check.host !== 'string' || !check.host
          || typeof check.artifact !== 'string' || !check.artifact
          || typeof check.artifactDigest !== 'string' || !/^[a-f0-9]{64}$/.test(check.artifactDigest)) {
          invalid('Invalid saved baseline check')
        }
        return {
          id: check.id, status: check.status, invocationId: check.invocationId, host: check.host,
          artifact: check.artifact, artifactDigest: check.artifactDigest
        }
      })
      if (new Set(checks.map(check => check.id)).size !== checks.length) invalid('Duplicate saved baseline checks')
      state.baseline = {
        planDigest: baseline.planDigest, inputDigest: baseline.inputDigest,
        productDigest: baseline.productDigest, recording: baseline.recording, checks
      }
    }
  }

  const tasteContextDigest = state.taste?.digest
  const playbookContextDigest = state.playbook?.digest
  const binding = (record: unknown): Record<string, unknown> => {
    if (!isRecord(record)) invalid('Context proof linkage differs')
    if (tasteContextDigest !== undefined) {
      if (record.tasteDigest !== tasteContextDigest) invalid('Developer-taste proof linkage differs')
    } else if (record.tasteDigest !== undefined) {
      invalid('Unexpected developer-taste proof digest')
    }
    if (playbookContextDigest !== undefined) {
      if (record.playbookDigest !== playbookContextDigest) invalid('Playbook proof linkage differs')
    } else if (record.playbookDigest !== undefined) {
      invalid('Unexpected playbook proof digest')
    }
    return record
  }

  if (!state.activation) invalid('Activation evidence is required')
  if (state.plan) {
    keys(value.plan, version === 3
      ? ['artifact', 'digest', 'approved', 'tasteDigest']
      : ['artifact', 'digest', 'approved', 'tasteDigest', 'playbookDigest'], version)
    binding(value.plan)
    if (tasteContextDigest) state.plan.tasteDigest = tasteContextDigest
    if (playbookContextDigest) state.plan.playbookDigest = playbookContextDigest
  }
  if (!Array.isArray(value.reviews) || !Array.isArray(value.decisions)
    || !Array.isArray(value.checks) || !Array.isArray(value.operations)) {
    invalid(`Malformed schemaVersion ${version} proof arrays`)
  }
  const rawReviews = value.reviews
  for (const [index, review] of state.reviews.entries()) {
    const raw = binding(rawReviews[index])
    keys(raw, version === 3
      ? ['dimension', 'passed', 'notes', 'reviewer', 'provenance', 'inputDigest', 'artifact', 'runId', 'tasteDigest', 'revision']
      : ['dimension', 'passed', 'notes', 'reviewer', 'provenance', 'inputDigest', 'artifact', 'runId', 'tasteDigest', 'playbookDigest', 'revision'], version)
    if (raw.runId !== state.id || typeof raw.revision !== 'number'
      || !Number.isSafeInteger(raw.revision) || raw.revision < 0 || raw.revision >= state.revision) {
      invalid('Review run/revision linkage differs')
    }
    review.runId = state.id
    if (tasteContextDigest) review.tasteDigest = tasteContextDigest
    if (playbookContextDigest) review.playbookDigest = playbookContextDigest
    review.revision = raw.revision
  }
  if (new Set(state.reviews.map(review => review.dimension)).size !== state.reviews.length) {
    invalid(`Duplicate schemaVersion ${version} review dimensions`)
  }
  const rawDecisions = value.decisions
  for (const [index, decision] of state.decisions.entries()) {
    const raw = binding(rawDecisions[index])
    keys(raw, version === 3
      ? ['kind', 'revision', 'subjectDigest', 'actor', 'at', 'tasteDigest']
      : ['kind', 'revision', 'subjectDigest', 'actor', 'at', 'tasteDigest', 'playbookDigest'], version)
    if (decision.kind !== 'start' && decision.revision >= state.revision
      || !decision.actor.startsWith('human:')) invalid('Invalid human decision revision/actor')
    if (tasteContextDigest) decision.tasteDigest = tasteContextDigest
    if (playbookContextDigest) decision.playbookDigest = playbookContextDigest
  }
  const starts = state.decisions.filter(decision => decision.kind === 'start')
  if (starts.length !== 1 || starts[0]!.revision !== 0 || starts[0]!.subjectDigest !== tasteSubject(state, 'start')) {
    invalid('Start receipt does not bind base policy and frozen context')
  }
  if (state.plan?.approved && !state.decisions.some(decision =>
    decision.kind === 'approve-plan' && decision.subjectDigest === tasteSubject(state, 'approve-plan'))) {
    invalid('Plan lacks context-bound human approval')
  }
  for (const check of value.checks) {
    keys(check, ['id', 'status', 'invocationId', 'inputDigest', 'artifact', 'artifactDigest', 'reason', 'durationMs'], version)
  }
  for (const operation of value.operations) {
    keys(operation, ['id', 'kind', 'revision', 'requestDigest'], version)
  }
}
