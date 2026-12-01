export type DecisionReason =
  | 'exhausted_repair'
  | 'review_impasse'
  | 'spec_drift'
  | 'destructive_action'
  | 'unmapped_ac'
  | 'prd_ambiguity'
  | 'rsi_evolution'

export interface DecisionOption {
  id: string
  label: string
  description: string
  actionPayload?: string
}

export interface DecisionCard {
  id: string
  topic: string
  reason: DecisionReason
  situation: string
  impact: string
  recommendedOptionId: string
  recommendationReason: string
  options: [DecisionOption, DecisionOption, DecisionOption]
  allowFreeform: boolean
  formattedMarkdown: string
}

export class DecisionCardGenerator {
  /**
   * Helper to format card into standardized human-in-the-loop decision card Markdown.
   */
  private static formatCardMarkdown(card: Omit<DecisionCard, 'formattedMarkdown'>): string {
    const lines: string[] = []
    lines.push(`=============================================================`)
    lines.push(`❓ [Cronus Decision Card] ${card.topic} (${card.id})`)
    lines.push(`=============================================================`)
    lines.push(`\n**Situation:** ${card.situation}`)
    lines.push(`**Impact:** ${card.impact}`)
    lines.push(`\n**Recommended Option:** Option ${card.options.findIndex(o => o.id === card.recommendedOptionId) + 1} (\`${card.recommendedOptionId}\`)`)
    lines.push(`*Reason:* ${card.recommendationReason}`)
    lines.push(`\n**Options (Pick one or enter freeform text):**`)

    card.options.forEach((opt, idx) => {
      const isRec = opt.id === card.recommendedOptionId ? ' [RECOMMENDED ⭐]' : ''
      lines.push(`${idx + 1}. **${opt.label}** (\`${opt.id}\`)${isRec}`)
      lines.push(`   ${opt.description}`)
    })

    if (card.allowFreeform) {
      lines.push(`\n⌨️  **Quick Input:** Press \`1\`, \`2\`, \`3\` or type your custom decision directly.`)
    } else {
      lines.push(`\n⌨️  **Quick Input:** Select \`1\`, \`2\`, or \`3\`.`)
    }

    return lines.join('\n')
  }

  /**
   * Generates a Decision Card when the automated repair loop exhausts all retry attempts.
   */
  static createExhaustedRepairCard(context: {
    targetDir: string
    retriesExhausted: number
    tsErrorsCount: number
    testFailuresCount: number
    lastErrorMessage?: string
  }): DecisionCard {
    const cardData: Omit<DecisionCard, 'formattedMarkdown'> = {
      id: `decision-repair-${Date.now().toString(36)}`,
      topic: 'Autonomous Auto-Repair Retries Exhausted',
      reason: 'exhausted_repair',
      situation: `Auto-repair loop executed ${context.retriesExhausted} iterations without achieving 100% green verification (${context.tsErrorsCount} TS errors, ${context.testFailuresCount} test failures remaining).`,
      impact: 'Pipeline cannot proceed to Gate 4 signoff or PR creation while compilation/tests fail.',
      recommendedOptionId: 'revert_and_halt',
      recommendationReason: 'Cleanly reverting synthetic repair patches prevents poisoned working tree state.',
      options: [
        {
          id: 'revert_and_halt',
          label: 'Revert Patches & Halt for Inspection',
          description: 'Revert unverified repair changes and halt delivery pipeline, providing detailed diagnostics to developer.'
        },
        {
          id: 'escalate_budget',
          label: 'Escalate Retry Budget (+2 Retries)',
          description: 'Grant additional retry iterations with relaxed diagnostics filtering to attempt surgical repair.'
        },
        {
          id: 'preserve_and_halt',
          label: 'Preserve Working Tree & Halt',
          description: 'Keep current uncommitted synthetic edits in workspace so human developer can finish fixing manually.'
        }
      ],
      allowFreeform: true
    }

    return {
      ...cardData,
      formattedMarkdown: this.formatCardMarkdown(cardData)
    }
  }

  /**
   * Generates a Decision Card when adversarial code review detects security or boundary blockers.
   */
  static createReviewImpasseCard(context: {
    blockersCount: number
    warningsCount: number
    firstBlockerMessage: string
  }): DecisionCard {
    const cardData: Omit<DecisionCard, 'formattedMarkdown'> = {
      id: `decision-review-${Date.now().toString(36)}`,
      topic: 'Adversarial Review Blockers Detected',
      reason: 'review_impasse',
      situation: `Adversarial code review identified ${context.blockersCount} blocker(s) and ${context.warningsCount} warning(s): "${context.firstBlockerMessage}".`,
      impact: 'L2+ delivery requires passing adversarial review before PR readiness or environment deployment.',
      recommendedOptionId: 'remedy_blockers',
      recommendationReason: 'Remediating security and correctness blockers ensures zero-defect client delivery.',
      options: [
        {
          id: 'remedy_blockers',
          label: 'Fix Review Blockers Automatically',
          description: 'Dispatch targeted coder subagent to resolve reported review blockers and re-verify.'
        },
        {
          id: 'acknowledge_and_downgrade',
          label: 'Acknowledge Risk & Downgrade to L1',
          description: 'Keep local changes verified by compiler/tests but skip PR readiness and deployment.'
        },
        {
          id: 'abort_delivery',
          label: 'Abort Delivery Run',
          description: 'Halt pipeline immediately and output adversarial critique report.'
        }
      ],
      allowFreeform: true
    }

    return {
      ...cardData,
      formattedMarkdown: this.formatCardMarkdown(cardData)
    }
  }

  /**
   * Generates a Decision Card when spec freshness engine detects specification or AST drift.
   */
  static createSpecDriftCard(context: {
    driftedFiles: string[]
    topologyDrifted: boolean
  }): DecisionCard {
    const cardData: Omit<DecisionCard, 'formattedMarkdown'> = {
      id: `decision-drift-${Date.now().toString(36)}`,
      topic: 'Specification / Architecture Drift Detected',
      reason: 'spec_drift',
      situation: `Workspace specification altered mid-flight (${context.driftedFiles.join(', ')}). Topology drift: ${context.topologyDrifted ? 'YES' : 'NO'}.`,
      impact: 'Active implementation plan may conflict with updated contract or architectural routes.',
      recommendedOptionId: 're_ground_and_replan',
      recommendationReason: 'Re-grounding aligns implementation directly with current specification truth.',
      options: [
        {
          id: 're_ground_and_replan',
          label: 'Re-Ground and Re-Plan',
          description: 'Re-read updated specification files, formulate revised ADR, and update tasks.'
        },
        {
          id: 'proceed_with_baseline',
          label: 'Proceed with Original Baseline',
          description: 'Ignore detected specification drift and complete delivery against initial plan.'
        },
        {
          id: 'halt_for_clarification',
          label: 'Halt for Manual Clarification',
          description: 'Stop execution and present diff between baseline and drifted specification.'
        }
      ],
      allowFreeform: true
    }

    return {
      ...cardData,
      formattedMarkdown: this.formatCardMarkdown(cardData)
    }
  }

  /**
   * Generates a Decision Card when a destructive operation or protected path change is attempted.
   */
  static createDestructiveActionCard(context: {
    actionDescription: string
    blockedPaths: string[]
  }): DecisionCard {
    const cardData: Omit<DecisionCard, 'formattedMarkdown'> = {
      id: `decision-guard-${Date.now().toString(36)}`,
      topic: 'Irreversible / Destructive Operation Intercepted',
      reason: 'destructive_action',
      situation: `Attempted irreversible action on protected resources: ${context.actionDescription} (Paths: ${context.blockedPaths.join(', ')}).`,
      impact: 'Execution blocked by cronus-guard policy. Destructive actions cannot be executed autonomously.',
      recommendedOptionId: 'deny_and_sanitize',
      recommendationReason: 'Enforcing guard policy protects client credentials and repo integrity.',
      options: [
        {
          id: 'deny_and_sanitize',
          label: 'Deny Action & Sanitize Scope',
          description: 'Block the destructive command, drop protected files from change set, and continue.'
        },
        {
          id: 'grant_one_time_bypass',
          label: 'Grant Explicit Single-Use Bypass',
          description: 'Authorize this specific operation once under audited operator signoff.'
        },
        {
          id: 'abort_and_lock',
          label: 'Abort Pipeline Immediately',
          description: 'Immediately terminate run and flag security incident in delivery history.'
        }
      ],
      allowFreeform: true
    }

    return {
      ...cardData,
      formattedMarkdown: this.formatCardMarkdown(cardData)
    }
  }

  /**
   * Generates a Decision Card when a PRD ambiguity or open unknown cannot be resolved autonomously.
   */
  static createPrdAmbiguityCard(context: {
    topic: string
    question: string
    impact: string
    suggestedDefault?: string
  }): DecisionCard {
    const defaultVal = context.suggestedDefault || 'adopt engineering default'
    const cardData: Omit<DecisionCard, 'formattedMarkdown'> = {
      id: `decision-prd-${Date.now().toString(36)}`,
      topic: `PRD Ambiguity: ${context.topic}`,
      reason: 'prd_ambiguity',
      situation: context.question,
      impact: context.impact,
      recommendedOptionId: 'adopt_default',
      recommendationReason: `Safe conventional default: ${defaultVal}`,
      options: [
        {
          id: 'adopt_default',
          label: 'Adopt Recommended Default',
          description: `Proceed with assumption: ${defaultVal}`
        },
        {
          id: 'defer_scope',
          label: 'Defer / Scope Out',
          description: 'Mark this requirement as out of scope for the current delivery cycle.'
        },
        {
          id: 'clarify_custom',
          label: 'Provide Custom Decision',
          description: 'Specify exact business rule in freeform input before proceeding.'
        }
      ],
      allowFreeform: true
    }

    return {
      ...cardData,
      formattedMarkdown: this.formatCardMarkdown(cardData)
    }
  }

  /**
   * Generates a Decision Card when RSI proposes an autonomous evolution patch.
   */
  static createRsiEvolutionCard(context: {
    proposalId: string
    title: string
    target: string
    rationale: string
    replayPassed: boolean
  }): DecisionCard {
    const cardData: Omit<DecisionCard, 'formattedMarkdown'> = {
      id: `decision-rsi-${context.proposalId}`,
      topic: `RSI Self-Evolution Proposal: ${context.title}`,
      reason: 'rsi_evolution',
      situation: `RSI analyzed historical delivery traces and verified candidate patch (${context.target}). Replay verification: ${context.replayPassed ? 'PASSED ✅' : 'FAILED ❌'}.`,
      impact: `Applying this patch will fortify ${context.target} to prevent recurring faults without breaking existing baseline.`,
      recommendedOptionId: context.replayPassed ? 'apply_rsi_proposal' : 'reject_proposal',
      recommendationReason: context.replayPassed
        ? 'Proposal passed replay holdout with zero regressions.'
        : 'Proposal failed holdout verification; rejection recommended.',
      options: [
        {
          id: 'apply_rsi_proposal',
          label: 'Apply Evolution Patch',
          description: `Activate this proposal and increment Cronus RSI version.`
        },
        {
          id: 'defer_proposal',
          label: 'Defer Proposal for Later Review',
          description: 'Keep proposal in draft state without applying mutations.'
        },
        {
          id: 'reject_proposal',
          label: 'Reject and Discard Proposal',
          description: 'Mark proposal as rejected and do not prompt again for this defect.'
        }
      ],
      allowFreeform: true
    }

    return {
      ...cardData,
      formattedMarkdown: this.formatCardMarkdown(cardData)
    }
  }

  /**
   * Renders a compact summary line for terminal logs or status output.
   */
  static renderSummary(card: DecisionCard): string {
    return `[${card.id}] ${card.topic} -> Recommended: ${card.recommendedOptionId}`
  }

  /**
   * Renders a Markdown table summarizing multiple decision cards.
   */
  static renderMarkdownTable(cards: DecisionCard[]): string {
    if (cards.length === 0) return 'No pending decision cards.'
    const lines = [
      '| ID | Topic | Reason | Recommended Option |',
      '| :--- | :--- | :--- | :--- |'
    ]
    for (const c of cards) {
      lines.push(`| \`${c.id}\` | ${c.topic} | \`${c.reason}\` | **${c.recommendedOptionId}** |`)
    }
    return lines.join('\n')
  }
}


