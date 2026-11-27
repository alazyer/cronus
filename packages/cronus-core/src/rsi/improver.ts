import { RsiTriageReport, RsiProposal, RsiDefectGroup } from './types.js'
import { CronusProjectConfig } from '../config.js'

export class RsiImproverEngine {
  /**
   * Generates a concrete evolution proposal based on triaged defects and active config.
   */
  generateProposal(report: RsiTriageReport, currentConfig: CronusProjectConfig, nextVersion: number = 1): RsiProposal | null {
    if (report.defects.length === 0) {
      return null
    }

    // Sort defects by priority: review_blocker > verification_failure > repair_churn > decision_card_escalation
    const priorityOrder = ['review_blocker', 'verification_failure', 'repair_churn', 'decision_card_escalation']
    const sortedDefects = [...report.defects].sort((a, b) => {
      const pA = priorityOrder.indexOf(a.signalKind)
      const pB = priorityOrder.indexOf(b.signalKind)
      if (pA !== pB) return pA - pB
      return b.count - a.count
    })

    const primaryDefect = sortedDefects[0]
    if (!primaryDefect) return null
    return this.createProposalForDefect(primaryDefect, report, currentConfig, nextVersion)
  }

  private createProposalForDefect(
    defect: RsiDefectGroup,
    report: RsiTriageReport,
    currentConfig: CronusProjectConfig,
    version: number
  ): RsiProposal {
    const proposalId = `rsi-prop-v${version}-${Date.now().toString(36)}`
    const evidenceRunIds = Array.from(new Set(
      report.signals
        .filter(s => s.kind === defect.signalKind && s.sourceRunId)
        .map(s => s.sourceRunId!)
    ))

    switch (defect.suggestedTarget) {
      case 'guard_rule': {
        const existingProtected = currentConfig.protectedPaths || []
        const newProtected: string[] = []
        const candidates = ['.env*', 'deploy/secrets/**', 'credentials/**', 'config/production.*']
        for (const cand of candidates) {
          if (!existingProtected.includes(cand)) {
            newProtected.push(cand)
          }
        }

        return {
          id: proposalId,
          version,
          title: `Fortify Guard Boundaries against ${defect.title}`,
          rationale: `Detected ${defect.count} occurrences of security or boundary issues. Fortifying protected paths in Cronus Guard prevents synthesizing into sensitive configuration.`,
          target: 'guard_rule',
          mutation: {
            guardRules: {
              protectedPaths: newProtected.length > 0 ? newProtected : ['**/*.key', '**/*.pem'],
              blockedPatterns: ['API_SECRET=', 'PRIVATE_KEY=', 'BEGIN RSA PRIVATE KEY']
            }
          },
          evidenceRunIds,
          status: 'draft',
          createdAt: new Date().toISOString()
        }
      }

      case 'config_check': {
        const existingStages = currentConfig.stages || ['typecheck', 'test']
        const missingStages: ('typecheck' | 'lint' | 'test')[] = []
        if (!existingStages.includes('typecheck')) missingStages.push('typecheck')
        if (!existingStages.includes('test')) missingStages.push('test')

        return {
          id: proposalId,
          version,
          title: `Mandate Verification Gates for ${defect.title}`,
          rationale: `Encountered ${defect.count} verification failures in history. Ensuring all standard quality stages (typecheck, test) run before signoff.`,
          target: 'config_check',
          mutation: {
            additionalStages: missingStages.length > 0 ? missingStages : ['typecheck', 'test']
          },
          evidenceRunIds,
          status: 'draft',
          createdAt: new Date().toISOString()
        }
      }

      case 'prompt_spec':
      default: {
        const promptLines = [
          `\n### Learned Guideline (RSI v${version} · ${new Date().toISOString().split('T')[0]})`,
          `- **Observed Defect:** ${defect.title} (${defect.count} historical signals).`,
          `- **Synthesis Rule:** Always verify type contracts and error boundaries before submitting changes.`,
          `- **TDD Enforcement:** Write targeted integration/unit test assertions before modifying domain logic to prevent regression.`
        ].join('\n')

        return {
          id: proposalId,
          version,
          title: `Append Defensive Coding Guidance for ${defect.title}`,
          rationale: `Identified ${defect.count} repair churn iterations. Injecting learned guidelines into project specifications guides subagents to avoid recurring synthesis mistakes.`,
          target: 'prompt_spec',
          mutation: {
            promptGuidance: promptLines
          },
          evidenceRunIds,
          status: 'draft',
          createdAt: new Date().toISOString()
        }
      }
    }
  }
}
