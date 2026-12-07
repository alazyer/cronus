import { TasteError, validateTasteSnapshot } from '../taste.js'
import { isRecord, NativeDeliveryError } from './contracts.js'
import type { NativeRunState } from './contracts.js'
import { digest } from './storage.js'

function invalid(message: string): never {
  throw new NativeDeliveryError('INVALID_RECORD', message)
}

export function rejectOldTaste(value: unknown): void {
  if (Array.isArray(value)) value.forEach(rejectOldTaste)
  else if (isRecord(value)) {
    if (Object.keys(value).some(key => ['taste', 'tasteDigest', 'sourceTaste'].includes(key))) {
      invalid('Taste-bearing records require native schemaVersion 3')
    }
    Object.values(value).forEach(rejectOldTaste)
  }
}

function keys(value: unknown, allowed: readonly string[]): void {
  if (!isRecord(value) || Object.keys(value).some(key => !allowed.includes(key))) {
    invalid('Unsupported schemaVersion 3 proof fields')
  }
}

export function tasteSubject(state: NativeRunState, kind: 'start' | 'approve-plan'): string {
  const subject = kind === 'start' ? { policy: state.policy } : { planDigest: state.plan?.digest }
  return state.taste ? digest(JSON.stringify({ ...subject, tasteDigest: state.taste.digest }))
    : kind === 'start' ? digest(JSON.stringify(state.policy)) : state.plan!.digest
}

export function planDigest(content: string, advisoryNotes?: string, tasteDigest?: string): string {
  return tasteDigest ? digest(JSON.stringify({
    content, ...(advisoryNotes !== undefined ? { advisoryNotes } : {}), tasteDigest
  })) : digest(content)
}

/** Attach only validated context fields; both native and knowledge readers use this linkage. */
export function parseTasteProof(value: Record<string, unknown>, state: NativeRunState): void {
  if (state.schemaVersion !== 3) {
    rejectOldTaste(value)
    return
  }
  keys(value, ['schemaVersion', 'id', 'root', 'evidenceRoot', 'host', 'sessionId', 'level',
    'stage', 'outcome', 'revision', 'createdAt', 'updatedAt', 'policy', 'policyPath',
    'policyFileDigest', 'requirementDigest', 'baselineInputDigest', 'approvedCheckDigest',
    'activation', 'verifiedInputDigest', 'plan', 'checks', 'reviews', 'blocker', 'operations',
    'decisions', 'recoveryPending', 'finalArtifact', 'taste'])
  try {
    state.taste = validateTasteSnapshot(value.taste)
  } catch (error) {
    if (!(error instanceof TasteError)) throw error
    invalid('Invalid saved developer-taste snapshot')
  }
  const contextDigest = state.taste.digest
  const binding = (record: unknown): Record<string, unknown> => {
    if (!isRecord(record) || record.tasteDigest !== contextDigest) invalid('Developer-taste proof linkage differs')
    return record
  }
  if (!state.activation) invalid('Activation evidence is required')
  if (state.plan) {
    keys(value.plan, ['artifact', 'digest', 'approved', 'tasteDigest'])
    state.plan.tasteDigest = String(binding(value.plan).tasteDigest)
  }
  if (!Array.isArray(value.reviews) || !Array.isArray(value.decisions)
    || !Array.isArray(value.checks) || !Array.isArray(value.operations)) invalid('Malformed schemaVersion 3 proof arrays')
  const rawReviews = value.reviews
  for (const [index, review] of state.reviews.entries()) {
    const raw = binding(rawReviews[index])
    keys(raw, ['dimension', 'passed', 'notes', 'reviewer', 'provenance', 'inputDigest',
      'artifact', 'runId', 'tasteDigest', 'revision'])
    if (raw.runId !== state.id || typeof raw.revision !== 'number'
      || !Number.isSafeInteger(raw.revision) || raw.revision < 0 || raw.revision >= state.revision) {
      invalid('Review run/revision linkage differs')
    }
    review.runId = state.id
    review.tasteDigest = contextDigest
    review.revision = raw.revision
  }
  if (new Set(state.reviews.map(review => review.dimension)).size !== state.reviews.length) {
    invalid('Duplicate schemaVersion 3 review dimensions')
  }
  const rawDecisions = value.decisions
  for (const [index, decision] of state.decisions.entries()) {
    const raw = binding(rawDecisions[index])
    keys(raw, ['kind', 'revision', 'subjectDigest', 'actor', 'at', 'tasteDigest'])
    if (decision.kind !== 'start' && decision.revision >= state.revision
      || !decision.actor.startsWith('human:')) invalid('Invalid human decision revision/actor')
    decision.tasteDigest = contextDigest
  }
  const starts = state.decisions.filter(decision => decision.kind === 'start')
  if (starts.length !== 1 || starts[0]!.revision !== 0 || starts[0]!.subjectDigest !== tasteSubject(state, 'start')) {
    invalid('Start receipt does not bind base policy and developer taste')
  }
  if (state.plan?.approved && !state.decisions.some(decision =>
    decision.kind === 'approve-plan' && decision.subjectDigest === tasteSubject(state, 'approve-plan'))) {
    invalid('Plan lacks developer-taste-bound human approval')
  }
  for (const check of value.checks) {
    keys(check, ['id', 'status', 'invocationId', 'inputDigest', 'artifact', 'artifactDigest', 'reason', 'durationMs'])
  }
  for (const operation of value.operations) {
    keys(operation, ['id', 'kind', 'revision', 'requestDigest'])
  }
}
