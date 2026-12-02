import type { LlmProvider } from '@cronus/llm'
import type { NativeCriterion } from './native/contracts.js'
import { DecisionCardGenerator, type DecisionCard } from './decision-cards.js'

export type VerifiableType = 'machine-testable' | 'review-verifiable'

export interface AcceptanceCriterion {
  id: string
  title: string
  description: string
  sourceQuote?: string
  verifiableType: VerifiableType
  suggestedCheck?: string
}

export interface PrdAmbiguity {
  id: string
  topic: string
  question: string
  impact: string
  suggestedDefault?: string
}

export interface PrdRisk {
  dimension: 'correctness' | 'security' | 'performance'
  description: string
}

export interface DecomposedPrd {
  title: string
  summary: string
  goals: string[]
  scope: {
    inScope: string[]
    outOfScope: string[]
  }
  acceptanceCriteria: AcceptanceCriterion[]
  ambiguities: PrdAmbiguity[]
  risks: PrdRisk[]
}

export interface DecomposeOptions {
  llm?: LlmProvider
  model?: string
}

/**
 * Heuristic parser extracting structured specification from raw text/markdown
 * when LLM is unavailable or for deterministic fallback.
 */
export function heuristicDecompose(rawContent: string): DecomposedPrd {
  const lines = rawContent.split(/\r?\n/)
  let title = 'Requirement Specification'
  let summary = ''
  const goals: string[] = []
  const inScope: string[] = []
  const outOfScope: string[] = []
  const acceptanceCriteria: AcceptanceCriterion[] = []
  const ambiguities: PrdAmbiguity[] = []
  const risks: PrdRisk[] = []

  let currentSection = 'header'
  let acCounter = 1

  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!line) continue

    // Title detection
    if (line.startsWith('# ') && title === 'Requirement Specification') {
      title = line.replace(/^#\s+/, '').trim()
      continue
    }

    // Section header detection
    const lower = line.toLowerCase()
    if (/^#{2,3}\s+.*(goal|objective)/i.test(line)) {
      currentSection = 'goals'
      continue
    } else if (/^#{2,3}\s+.*(scope|boundary)/i.test(line)) {
      currentSection = 'scope'
      continue
    } else if (/^#{2,3}\s+.*(acceptance|ac|criteria|requirement)/i.test(line)) {
      currentSection = 'ac'
      continue
    } else if (/^#{2,3}\s+.*(ambiguity|open question|unknown|tbd)/i.test(line)) {
      currentSection = 'ambiguity'
      continue
    } else if (/^#{2,3}\s+.*(risk|security|edge)/i.test(line)) {
      currentSection = 'risk'
      continue
    }

    // Item extraction
    const bulletMatch = line.match(/^[-*+]\s+(?:\[[ xX]\]\s+)?(.*)$/) || line.match(/^\d+\.\s+(.*)$/)
    const text = (bulletMatch && bulletMatch[1] ? bulletMatch[1].trim() : line)

    if (currentSection === 'header' && !summary && !line.startsWith('#')) {
      summary = line
    } else if (currentSection === 'goals' && bulletMatch) {
      goals.push(text)
    } else if (currentSection === 'scope' && bulletMatch) {
      if (lower.includes('out of scope') || lower.includes('non-goal') || lower.includes('exclude')) {
        outOfScope.push(text)
      } else {
        inScope.push(text)
      }
    } else if (currentSection === 'ac' && (bulletMatch || /^ac[-_\d]/i.test(line))) {
      const acId = `AC-${String(acCounter++).padStart(2, '0')}`
      const isMachine = /(test|exit|assert|status|return|api|type|error|function|schema|cli|cmd)/i.test(text)
      const rawTitle = text.split(/[:：]/)[0] || ''
      acceptanceCriteria.push({
        id: acId,
        title: rawTitle.slice(0, 50) || `Criterion ${acCounter - 1}`,
        description: text,
        sourceQuote: text,
        verifiableType: isMachine ? 'machine-testable' : 'review-verifiable',
        suggestedCheck: isMachine ? 'pnpm test' : undefined
      })
    } else if (currentSection === 'ambiguity' && bulletMatch) {
      ambiguities.push({
        id: `AMB-${ambiguities.length + 1}`,
        topic: text.slice(0, 30),
        question: text,
        impact: 'Potential requirement drift if unspecified assumption taken.'
      })
    } else if (currentSection === 'risk' && bulletMatch) {
      const dim = /(sec|auth|credential|token|leak|vuln|permission|protect)/i.test(text)
        ? 'security'
        : /(perf|latenc|slow|memory|scale|speed)/i.test(text)
          ? 'performance'
          : 'correctness'
      risks.push({ dimension: dim, description: text })
    }
  }

  // Fallback if no explicit ACs extracted
  if (acceptanceCriteria.length === 0) {
    const rawItems = lines.filter(l => /^[-*]\s+/.test(l.trim()))
    rawItems.forEach((item, idx) => {
      const t = item.replace(/^[-*]\s+/, '').trim()
      acceptanceCriteria.push({
        id: `AC-${String(idx + 1).padStart(2, '0')}`,
        title: t.slice(0, 40),
        description: t,
        sourceQuote: t,
        verifiableType: 'review-verifiable'
      })
    })
  }

  return {
    title,
    summary: summary || title,
    goals: goals.length ? goals : [title],
    scope: { inScope, outOfScope },
    acceptanceCriteria,
    ambiguities,
    risks
  }
}

/**
 * Main decomposer: uses LLM if provided, falls back cleanly to heuristic.
 */
export async function decomposePrd(
  rawContent: string,
  options?: DecomposeOptions
): Promise<DecomposedPrd> {
  if (!options?.llm) {
    return heuristicDecompose(rawContent)
  }

  const systemPrompt = `You are an expert SDLC Specification Compiler following the Ponytail Principle (smallest complete spec, zero fluff).
Decompose the input PRD into a strict, machine-readable JSON structure.
Rules:
1. Every Acceptance Criterion (AC) MUST have a sourceQuote copied verbatim from the source text (prevents hallucination).
2. Set verifiableType to 'machine-testable' if verifiable via command/code/test, or 'review-verifiable' if requiring logical review.
3. If anything is ambiguous, conflicting, or unspecified, list it in 'ambiguities' without guessing business facts.
4. Output ONLY raw JSON matching this schema:
{
  "title": string,
  "summary": string,
  "goals": string[],
  "scope": { "inScope": string[], "outOfScope": string[] },
  "acceptanceCriteria": [{ "id": "AC-01", "title": string, "description": string, "sourceQuote": string, "verifiableType": "machine-testable" | "review-verifiable", "suggestedCheck"?: string }],
  "ambiguities": [{ "id": "AMB-1", "topic": string, "question": string, "impact": string, "suggestedDefault"?: string }],
  "risks": [{ "dimension": "correctness" | "security" | "performance", "description": string }]
}`

  try {
    const response = await options.llm.chat([
      { role: 'system', content: systemPrompt },
      { role: 'user', content: `Analyze and decompose this requirement specification:\n\n${rawContent}` }
    ], {
      model: options.model
    })

    const text = response.content.trim()
    const jsonMatch = text.match(/\{[\s\S]*\}/)
    if (!jsonMatch) {
      return heuristicDecompose(rawContent)
    }

    const parsed = JSON.parse(jsonMatch[0]) as DecomposedPrd
    if (!parsed.acceptanceCriteria || !Array.isArray(parsed.acceptanceCriteria)) {
      return heuristicDecompose(rawContent)
    }

    return parsed
  } catch {
    return heuristicDecompose(rawContent)
  }
}

/**
 * Converts DecomposedPrd acceptance criteria into native execution criteria.
 */
export function toNativeCriteria(decomposed: DecomposedPrd): NativeCriterion[] {
  return decomposed.acceptanceCriteria.map(ac => ({
    id: ac.id,
    description: `[${ac.verifiableType}] ${ac.title}: ${ac.description}${ac.sourceQuote ? ` (Quote: "${ac.sourceQuote.slice(0, 60)}")` : ''}`,
    checkIds: []
  }))
}

/**
 * Converts detected ambiguities into human-in-the-loop Decision Cards.
 */
export function toDecisionCards(decomposed: DecomposedPrd): DecisionCard[] {
  return decomposed.ambiguities.map(amb =>
    DecisionCardGenerator.createPrdAmbiguityCard({
      topic: amb.topic,
      question: amb.question,
      impact: amb.impact,
      suggestedDefault: amb.suggestedDefault
    })
  )
}

export function countAcceptanceCriteria(prd: DecomposedPrd): { total: number; machineTestable: number; reviewVerifiable: number } {
  const machineTestable = prd.acceptanceCriteria.filter(ac => ac.verifiableType === 'machine-testable').length
  const reviewVerifiable = prd.acceptanceCriteria.length - machineTestable
  return {
    total: prd.acceptanceCriteria.length,
    machineTestable,
    reviewVerifiable
  }
}

/**
 * Formats decomposed specification contract into clean Markdown evidence.
 */
export function formatPrdContractMarkdown(decomposed: DecomposedPrd): string {
  const lines: string[] = []
  lines.push(`# Specification Contract: ${decomposed.title}`)
  lines.push(`\n**Summary:** ${decomposed.summary}`)

  if (decomposed.goals.length > 0) {
    lines.push(`\n## Goals`)
    decomposed.goals.forEach(g => lines.push(`- ${g}`))
  }

  if (decomposed.scope.inScope.length > 0 || decomposed.scope.outOfScope.length > 0) {
    lines.push(`\n## Scope Boundary`)
    if (decomposed.scope.inScope.length > 0) {
      lines.push(`- **In Scope:** ${decomposed.scope.inScope.join(', ')}`)
    }
    if (decomposed.scope.outOfScope.length > 0) {
      lines.push(`- **Out of Scope:** ${decomposed.scope.outOfScope.join(', ')}`)
    }
  }

  lines.push(`\n## Acceptance Criteria (${decomposed.acceptanceCriteria.length} items)`)
  lines.push(`| ID | Type | Title | Description | Source Quote |`)
  lines.push(`| :--- | :--- | :--- | :--- | :--- |`)
  for (const ac of decomposed.acceptanceCriteria) {
    const quote = ac.sourceQuote ? `\`${ac.sourceQuote.replace(/\|/g, '\\|').slice(0, 40)}\`` : '-'
    lines.push(`| **${ac.id}** | \`${ac.verifiableType}\` | ${ac.title} | ${ac.description.replace(/\|/g, '\\|')} | ${quote} |`)
  }

  if (decomposed.ambiguities.length > 0) {
    lines.push(`\n## Open Ambiguities (${decomposed.ambiguities.length} items - Decision Cards needed)`)
    decomposed.ambiguities.forEach(a => {
      lines.push(`- **${a.id} [${a.topic}]:** ${a.question} *(Impact: ${a.impact})*`)
    })
  }

  if (decomposed.risks.length > 0) {
    lines.push(`\n## Boundary & Security Risks`)
    decomposed.risks.forEach(r => {
      lines.push(`- **[${r.dimension.toUpperCase()}]:** ${r.description}`)
    })
  }

  return lines.join('\n')
}

export function filterCriteriaByType(prd: DecomposedPrd, type: VerifiableType): AcceptanceCriterion[] {
  return prd.acceptanceCriteria.filter(ac => ac.verifiableType === type)
}

export function hasUnresolvedAmbiguities(prd: DecomposedPrd): boolean {
  return prd.ambiguities.length > 0
}

export function findCriterionById(prd: DecomposedPrd, id: string): AcceptanceCriterion | undefined {
  return prd.acceptanceCriteria.find(ac => ac.id === id)
}

export function filterRisksByDimension(prd: DecomposedPrd, dimension: PrdRisk['dimension']): PrdRisk[] {
  return prd.risks.filter(r => r.dimension === dimension)
}

export function summarizeScope(scope: DecomposedPrd['scope']): { inScopeCount: number; outOfScopeCount: number; isBounded: boolean } {
  return {
    inScopeCount: scope.inScope.length,
    outOfScopeCount: scope.outOfScope.length,
    isBounded: scope.inScope.length > 0 || scope.outOfScope.length > 0
  }
}

