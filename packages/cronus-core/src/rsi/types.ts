export type RsiSignalKind =
  | 'repair_churn'
  | 'review_blocker'
  | 'verification_failure'
  | 'decision_card_escalation'

export interface RsiSignal {
  id: string
  kind: RsiSignalKind
  severity: 'low' | 'medium' | 'high'
  detail: string
  sourceRunId?: string
  timestamp: string
  affectedFiles?: string[]
}

export interface RsiDefectGroup {
  id: string
  title: string
  signalKind: RsiSignalKind
  count: number
  sampleDetails: string[]
  suggestedAction: string
  suggestedTarget: 'guard_rule' | 'prompt_spec' | 'config_check'
}

export interface RsiTriageReport {
  totalRunsAnalyzed: number
  problemRunsCount: number
  problemRatePercent: number
  signals: RsiSignal[]
  defects: RsiDefectGroup[]
  recommendation: 'stable' | 'evolve_recommended' | 'critical_action_required'
  timestamp: string
}

export interface RsiMutation {
  guardRules?: {
    blockedPatterns?: string[]
    protectedPaths?: string[]
  }
  promptGuidance?: string
  additionalStages?: ('typecheck' | 'lint' | 'test')[]
}

export interface RsiProposal {
  id: string
  version: number
  title: string
  rationale: string
  target: 'guard_rule' | 'prompt_spec' | 'config_check'
  mutation: RsiMutation
  evidenceRunIds: string[]
  status: 'draft' | 'replay_passed' | 'replay_failed' | 'applied' | 'rejected' | 'rolled_back'
  createdAt: string
  verifiedAt?: string
  replayNotes?: string
}

export interface RsiRevision {
  version: number
  proposalId: string
  appliedAt: string
  /** null proves prior absence; undefined supports historical revisions only. */
  previousConfigSnapshot?: string | null
  previousAgentsMdSnapshot?: string | null
  appliedConfigSnapshot?: string
  appliedAgentsMdSnapshot?: string
  /** Archived revisions retain restoration material but are no longer active. */
  rolledBackAt?: string
  mutation: RsiMutation
}

export interface RsiState {
  currentVersion: number
  revisions: RsiRevision[]
  proposals: RsiProposal[]
  lastTriageAt?: string
}

export function isProposalActionable(proposal: RsiProposal): boolean {
  return Boolean(
    proposal.mutation.guardRules ||
    proposal.mutation.promptGuidance ||
    (proposal.mutation.additionalStages && proposal.mutation.additionalStages.length > 0)
  )
}

export function isHighSeveritySignal(signal: RsiSignal): boolean {
  return signal.severity === 'high'
}

export function isProposalTerminal(status: RsiProposal['status']): boolean {
  return status === 'applied' || status === 'rejected' || status === 'rolled_back'
}


