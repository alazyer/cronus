import { DeliveryHistoryTracker, DeliveryRunRecord } from '../history.js'
import { RsiSignal, RsiDefectGroup, RsiTriageReport } from './types.js'

export class RsiTriageEngine {
  /**
   * Scans historical run records and extracts actionable failure signals.
   */
  triage(targetDir: string = process.cwd(), customRecords?: DeliveryRunRecord[]): RsiTriageReport {
    const records = customRecords ?? DeliveryHistoryTracker.getRecords(targetDir)
    const totalRuns = records.length

    if (totalRuns === 0) {
      return {
        totalRunsAnalyzed: 0,
        problemRunsCount: 0,
        problemRatePercent: 0,
        signals: [],
        defects: [],
        recommendation: 'stable',
        timestamp: new Date().toISOString()
      }
    }

    const signals: RsiSignal[] = []
    let problemRunsCount = 0

    records.forEach((record, idx) => {
      let runHasProblem = false

      // 1. Repair churn signal
      if (record.autoRepaired) {
        runHasProblem = true
        signals.push({
          id: `sig-repair-${record.id}-${idx}`,
          kind: 'repair_churn',
          severity: 'medium',
          detail: `Run "${record.goal}" required auto-repair during delivery.`,
          sourceRunId: record.id,
          timestamp: record.timestamp
        })
      }

      // 2. Verification failure signal
      if (!record.passed || record.tsErrorsCount > 0 || record.testFailuresCount > 0) {
        runHasProblem = true
        const severity = !record.passed ? 'high' : 'medium'
        const details = [
          record.tsErrorsCount > 0 ? `${record.tsErrorsCount} TypeScript errors` : '',
          record.testFailuresCount > 0 ? `${record.testFailuresCount} test failures` : '',
          !record.passed ? 'failed delivery signoff' : ''
        ].filter(Boolean).join(', ')

        signals.push({
          id: `sig-verify-${record.id}-${idx}`,
          kind: 'verification_failure',
          severity,
          detail: `Run "${record.goal}" encountered: ${details || 'verification failure'}`,
          sourceRunId: record.id,
          timestamp: record.timestamp
        })
      }

      // 3. Extended record attributes (if available in historical payload)
      const extendedRecord = record as DeliveryRunRecord & {
        decisionCardReason?: string
        blockers?: string[]
      }

      if (extendedRecord.decisionCardReason) {
        runHasProblem = true
        signals.push({
          id: `sig-decision-${record.id}-${idx}`,
          kind: 'decision_card_escalation',
          severity: 'high',
          detail: `Run "${record.goal}" escalated decision card for reason: ${extendedRecord.decisionCardReason}`,
          sourceRunId: record.id,
          timestamp: record.timestamp
        })
      }

      if (extendedRecord.blockers && extendedRecord.blockers.length > 0) {
        runHasProblem = true
        signals.push({
          id: `sig-review-${record.id}-${idx}`,
          kind: 'review_blocker',
          severity: 'high',
          detail: `Run "${record.goal}" hit review blockers: ${extendedRecord.blockers.join('; ')}`,
          sourceRunId: record.id,
          timestamp: record.timestamp
        })
      }

      if (runHasProblem) {
        problemRunsCount++
      }
    })

    const defects = this.groupSignalsIntoDefects(signals)
    const problemRatePercent = Math.round((problemRunsCount / totalRuns) * 100)

    let recommendation: RsiTriageReport['recommendation'] = 'stable'
    if (problemRatePercent >= 40 || signals.some(s => s.severity === 'high')) {
      recommendation = 'critical_action_required'
    } else if (problemRunsCount > 0) {
      recommendation = 'evolve_recommended'
    }

    return {
      totalRunsAnalyzed: totalRuns,
      problemRunsCount,
      problemRatePercent,
      signals,
      defects,
      recommendation,
      timestamp: new Date().toISOString()
    }
  }

  private groupSignalsIntoDefects(signals: RsiSignal[]): RsiDefectGroup[] {
    const defects: RsiDefectGroup[] = []

    const repairSignals = signals.filter(s => s.kind === 'repair_churn')
    if (repairSignals.length > 0) {
      defects.push({
        id: 'defect-repair-churn',
        title: 'Frequent code generation & auto-repair churn',
        signalKind: 'repair_churn',
        count: repairSignals.length,
        sampleDetails: repairSignals.slice(-3).map(s => s.detail),
        suggestedAction: 'Enforce stricter synthesis guidelines and deep module patterns in project instructions.',
        suggestedTarget: 'prompt_spec'
      })
    }

    const reviewBlockerSignals = signals.filter(s => s.kind === 'review_blocker')
    if (reviewBlockerSignals.length > 0) {
      defects.push({
        id: 'defect-review-blockers',
        title: 'Adversarial review security or boundary violations',
        signalKind: 'review_blocker',
        count: reviewBlockerSignals.length,
        sampleDetails: reviewBlockerSignals.slice(-3).map(s => s.detail),
        suggestedAction: 'Fortify Cronus Guard protected paths and blocked patterns to reject violations early.',
        suggestedTarget: 'guard_rule'
      })
    }

    const verificationSignals = signals.filter(s => s.kind === 'verification_failure')
    if (verificationSignals.length > 0) {
      defects.push({
        id: 'defect-verification-failures',
        title: 'Recurring compiler or test suite verification failures',
        signalKind: 'verification_failure',
        count: verificationSignals.length,
        sampleDetails: verificationSignals.slice(-3).map(s => s.detail),
        suggestedAction: 'Mandate strict typecheck and pre-flight verification checks in stages.',
        suggestedTarget: 'config_check'
      })
    }

    const decisionSignals = signals.filter(s => s.kind === 'decision_card_escalation')
    if (decisionSignals.length > 0) {
      defects.push({
        id: 'defect-decision-escalations',
        title: 'Repeated human intervention escalations (Decision Cards)',
        signalKind: 'decision_card_escalation',
        count: decisionSignals.length,
        sampleDetails: decisionSignals.slice(-3).map(s => s.detail),
        suggestedAction: 'Expand AGENTS.md requirements and boundary constraints to reduce ambiguity.',
        suggestedTarget: 'prompt_spec'
      })
    }

    return defects
  }
}

export function filterHighSeveritySignals(report: RsiTriageReport): RsiSignal[] {
  return report.signals.filter(s => s.severity === 'high')
}

export function calculateDefectFrequency(defects: RsiDefectGroup[]): Record<string, number> {
  const freq: Record<string, number> = {}
  for (const d of defects) {
    freq[d.signalKind] = (freq[d.signalKind] || 0) + d.count
  }
  return freq
}

