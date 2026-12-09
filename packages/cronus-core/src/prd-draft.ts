import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import type { CronusKernelContext } from './kernel.js'
import { isRecord } from './native/contracts.js'
import { productInputPath, scopedPath } from './native/storage.js'
import { readSafeCatalog } from './safe-catalog.js'

const briefLimit = 32_000

export interface PrdDraftFact {
  id: string
  text: string
  location: string
}

export interface PrdDraftContext {
  digest: string
  facts: PrdDraftFact[]
  sampled: number
  total: number
}

export interface PrdDraftServices {
  guard: Pick<CronusKernelContext['guard'], 'assertSafePath' | 'containsSecrets'>
  intel: Pick<CronusKernelContext['intel'], 'scanDirectory'>
}

interface DraftItem {
  text: string
  sourceIds: string[]
}

interface DraftPrd {
  title: string
  user: DraftItem | null
  problem: DraftItem | null
  outcomes: DraftItem[]
  inScope: DraftItem[]
  outOfScope: DraftItem[]
  flows: DraftItem[]
  acceptanceCriteria: DraftItem[]
  edgeCases: DraftItem[]
  risks: DraftItem[]
  openQuestions: DraftItem[]
}

export interface PrdDraftResult {
  path: string
  findings: string[]
}

function requiredText(value: unknown, name: string): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 500 || /[\r\n\0]/.test(value)) {
    throw new Error(`[Cronus PRD Draft] Invalid ${name} in host candidate`)
  }
  return value.trim()
}

function parseItem(value: unknown, name: string, facts: Map<string, PrdDraftFact>): DraftItem {
  if (!isRecord(value) || !Array.isArray(value.sourceIds) || value.sourceIds.length > 12) {
    throw new Error(`[Cronus PRD Draft] Invalid ${name} in host candidate`)
  }
  const sourceIds: string[] = []
  for (const id of value.sourceIds) {
    if (typeof id !== 'string' || !facts.has(id)) {
      throw new Error(`[Cronus PRD Draft] Unknown source ID in ${name}`)
    }
    if (!sourceIds.includes(id)) sourceIds.push(id)
  }
  return { text: requiredText(value.text, name), sourceIds }
}

function parseDraft(value: unknown, facts: Map<string, PrdDraftFact>): DraftPrd {
  if (!isRecord(value)) throw new Error('[Cronus PRD Draft] Host candidate draft must be a JSON object')
  const optional = (name: string): DraftItem | null =>
    value[name] === null ? null : parseItem(value[name], name, facts)
  const items = (name: string): DraftItem[] => {
    const list = value[name]
    if (!Array.isArray(list) || list.length > 30) {
      throw new Error(`[Cronus PRD Draft] Invalid ${name} in host candidate`)
    }
    return list.map((item: unknown) => parseItem(item, name, facts))
  }
  return {
    title: requiredText(value.title, 'title'),
    user: optional('user'),
    problem: optional('problem'),
    outcomes: items('outcomes'),
    inScope: items('inScope'),
    outOfScope: items('outOfScope'),
    flows: items('flows'),
    acceptanceCriteria: items('acceptanceCriteria'),
    edgeCases: items('edgeCases'),
    risks: items('risks'),
    openQuestions: items('openQuestions')
  }
}

function findingsFor(draft: DraftPrd): string[] {
  const findings: string[] = []
  if (!draft.user) findings.push('Identify the user and supporting evidence.')
  if (!draft.problem) findings.push('Define the user problem and supporting evidence.')
  if (!draft.outcomes.length) findings.push('Define an outcome and measurable success target with the product owner.')
  else findings.push('Confirm outcome measures and targets with the product owner.')
  if (!draft.inScope.length) findings.push('Define in-scope behavior.')
  if (!draft.outOfScope.length) findings.push('Confirm non-goals with the product owner.')
  if (!draft.acceptanceCriteria.length) findings.push('Add observable acceptance criteria.')
  if (draft.acceptanceCriteria.some(item => /\b(improve|enhance|better|user-friendly)\b/i.test(item.text) &&
    !/\b(when|then|returns?|within|less than|at least)\b|\d/.test(item.text))) {
    findings.push('Replace vague acceptance criteria with observable results.')
  }
  if (draft.inScope.some(item => draft.outOfScope.some(other =>
    item.text.toLowerCase() === other.text.toLowerCase()))) {
    findings.push('Resolve behavior listed both in and out of scope.')
  }
  if ([draft.user, draft.problem, ...draft.outcomes, ...draft.inScope, ...draft.outOfScope,
    ...draft.flows, ...draft.acceptanceCriteria, ...draft.edgeCases, ...draft.risks]
    .some(item => item !== null && item.sourceIds.length === 0)) {
    findings.push('Confirm unsupported proposals with the product owner.')
  }
  if (!draft.flows.length) findings.push('Describe key user flows.')
  if (!draft.edgeCases.length) findings.push('Review edge cases and failure behavior.')
  if (draft.openQuestions.length) findings.push('Resolve or explicitly defer open questions before approval.')
  return findings
}

function renderDraft(draft: DraftPrd, facts: Map<string, PrdDraftFact>, findings: string[], groundingCount: number): string {
  const lines = [
    `# ${draft.title}`,
    '',
    '**Status: DRAFT — NOT APPROVED.** Evidence pointers require human verification. No delivery authorization implied.',
    `Repository grounding: ${Math.min(groundingCount, 60)} of ${groundingCount} detected code facts sampled; absence is not proof of missing code.`
  ]
  const section = (name: string, items: DraftItem[]): void => {
    lines.push('', `## ${name}`)
    if (!items.length) lines.push('- **OPEN: Owner input needed.**')
    for (const item of items) {
      const source = item.sourceIds.length ? ` [${item.sourceIds.join(', ')}]` : ' **[PROPOSED — no source]**'
      lines.push(`- ${item.text}${source}`)
    }
  }
  section('User', draft.user ? [draft.user] : [])
  section('Problem', draft.problem ? [draft.problem] : [])
  section('Outcomes & Success Measures', draft.outcomes)
  section('In Scope', draft.inScope)
  section('Out of Scope', draft.outOfScope)
  section('Key Flows', draft.flows)
  section('Acceptance Criteria', draft.acceptanceCriteria.map((item, index) => ({
    ...item, text: `AC-${String(index + 1).padStart(2, '0')}: ${item.text}`
  })))
  section('Edge Cases', draft.edgeCases)
  section('Risks', draft.risks)
  section('Open Questions', draft.openQuestions)
  lines.push('', '## Review Findings')
  if (!findings.length) lines.push('- No structural gaps detected; product owner approval still required.')
  else findings.forEach(finding => lines.push(`- ${finding}`))
  lines.push('', '## Source Facts')
  for (const fact of facts.values()) lines.push(`- **${fact.id}** ${fact.location}: ${fact.text}`)
  return lines.join('\n') + '\n'
}

export function preparePrdDraft(
  root: string,
  briefPath: string,
  ctx: PrdDraftServices
): PrdDraftContext {
  const directory = fs.realpathSync(root)
  const input = productInputPath(directory, briefPath)
  ctx.guard.assertSafePath(input)
  const stat = fs.statSync(input)
  if (!stat.isFile() || stat.size > briefLimit || stat.size === 0) {
    throw new Error('[Cronus PRD Draft] Brief must be a non-empty file of at most 32 KB')
  }
  const brief = readSafeCatalog(directory, path.relative(directory, input), briefLimit, message => {
    throw new Error(`[Cronus PRD Draft] Brief read failed: ${message}`)
  }).text
  if (!brief.trim() || brief.includes('\ufffd') || ctx.guard.containsSecrets(brief)) {
    throw new Error('[Cronus PRD Draft] Empty, invalid, or sensitive brief')
  }
  const facts = new Map<string, PrdDraftFact>()
  brief.split(/\r?\n/).forEach((line, index) => {
    if (line.trim()) {
      const id = `B${index + 1}`
      facts.set(id, { id, text: line.trim(), location: `${briefPath}:${index + 1}` })
    }
  })

  const intel = ctx.intel.scanDirectory(directory)
  const allRepoFacts = [
    ...intel.routes.map(route => ({ text: `${route.method} ${route.path}`, file: route.file, line: route.line })),
    ...intel.types.map(type => ({ text: `${type.kind} ${type.name}`, file: type.file, line: type.line })),
    ...intel.components.map(component => ({ text: `UI ${component.name}`, file: component.file, line: component.line }))
  ]
  const words = new Set((brief.toLowerCase().match(/[a-z]{4,}/g) ?? [])
    .filter(word => !['that', 'this', 'with', 'from', 'have', 'should'].includes(word)))
  const relevance = (fact: typeof allRepoFacts[number]): number =>
    [...words].filter(word => `${fact.text} ${fact.file}`.toLowerCase().includes(word)).length
  const repoFacts = allRepoFacts.sort((a, b) =>
    relevance(b) - relevance(a) || a.file.localeCompare(b.file) || a.line - b.line
  ).slice(0, 60)
  repoFacts.forEach((fact, index) => {
    const id = `R${index + 1}`
    facts.set(id, { id, text: fact.text, location: `${path.relative(directory, fact.file)}:${fact.line}` })
  })

  const entries = [...facts.values()]
  if (ctx.guard.containsSecrets(JSON.stringify(entries))) {
    throw new Error('[Cronus PRD Draft] Sensitive grounding fact detected')
  }
  return {
    digest: createHash('sha256').update(JSON.stringify(entries)).digest('hex'),
    facts: entries,
    sampled: repoFacts.length,
    total: allRepoFacts.length
  }
}

export function writePrdDraft(
  root: string,
  briefPath: string,
  candidate: unknown,
  ctx: PrdDraftServices
): PrdDraftResult {
  const directory = fs.realpathSync(root)
  const output = scopedPath(directory, '.cronus-evidence/prd-draft.md')
  if (fs.existsSync(output)) throw new Error('[Cronus PRD Draft] Draft already exists; move it before drafting again')
  const context = preparePrdDraft(directory, briefPath, ctx)
  if (!isRecord(candidate) || candidate.contextDigest !== context.digest ||
    ctx.guard.containsSecrets(JSON.stringify(candidate))) {
    throw new Error('[Cronus PRD Draft] Invalid or stale candidate; request fresh context')
  }
  const facts = new Map(context.facts.map(fact => [fact.id, fact]))
  const draft = parseDraft(candidate.draft, facts)
  const explicitQuestions = new Set<string>()
  let inQuestions = false
  for (const fact of context.facts) {
    if (!fact.id.startsWith('B')) continue
    if (/^#{1,6}\s/.test(fact.text)) {
      inQuestions = /^#{1,6}\s+.*(open questions?|ambiguities|unknowns?|tbd)/i.test(fact.text)
    }
    if (/[?？]\s*$/.test(fact.text) || (inQuestions && /^[-*+]\s/.test(fact.text))) {
      explicitQuestions.add(fact.id)
    }
  }
  for (const fact of context.facts) {
    if (explicitQuestions.has(fact.id) &&
      !draft.openQuestions.some(item => item.sourceIds.includes(fact.id))) {
      draft.openQuestions.push({ text: fact.text.replace(/^[-*+]\s*/, ''), sourceIds: [fact.id] })
    }
  }
  const findings = findingsFor(draft)
  fs.mkdirSync(path.dirname(output), { recursive: true, mode: 0o700 })
  fs.writeFileSync(output, renderDraft(draft, facts, findings, context.total), { flag: 'wx', mode: 0o600 })
  return { path: output, findings }
}
