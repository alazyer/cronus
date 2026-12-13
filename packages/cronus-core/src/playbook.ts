import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { SecretRedactor } from '@cronus/guard/secret-redactor'
import { formatTerminalText, readSafeCatalog } from './safe-catalog.js'
import { ADDITIONAL_PLAYBOOKS } from './additional-playbooks.js'

export type PlaybookStage = 'understand' | 'plan' | 'implement' | 'verify' | 'review' | 'finalize'
export type PlaybookSource = 'builtin' | 'project'
export type PlaybookMinLevel = 'L1' | 'L2'

export interface PlaybookSelection {
  readonly id: string
}

export interface PlaybookDefinition {
  readonly title: string
  readonly summary: string
  readonly minLevel: PlaybookMinLevel
  readonly requiredPlanSections: readonly string[]
  readonly maxConsecutiveVerifyFailures?: number
  readonly stages: Readonly<Record<PlaybookStage, readonly string[]>>
  readonly stopRules: readonly string[]
  readonly reviewFocus: readonly string[]
}

export interface PlaybookSnapshot extends PlaybookDefinition {
  readonly schemaVersion: 1
  readonly id: string
  readonly source: PlaybookSource
  readonly catalogPath?: 'cronus.playbooks.json'
  readonly catalogSha256?: string
  readonly digest: string
}

export interface PlaybookView {
  readonly id: string
  readonly source: PlaybookSource
  readonly title: string
  readonly digest: string
  readonly minLevel: PlaybookMinLevel
  readonly requiredPlanSections: readonly string[]
  readonly maxConsecutiveVerifyFailures?: number
  readonly consecutiveVerifyFailures: number
  readonly activeStage: PlaybookStage
  readonly activeStageSteps: readonly string[]
  readonly stopRules: readonly string[]
  readonly reviewFocus?: readonly string[]
}

export interface PlaybookCatalogInspection {
  readonly playbooks: readonly PlaybookSnapshot[]
  readonly hasProjectCatalog: boolean
  readonly catalogPath?: 'cronus.playbooks.json'
  readonly catalogSha256?: string
}

export class PlaybookError extends Error {
  readonly code = 'INVALID_PLAYBOOK'

  constructor(message: string) {
    super(`[Cronus Playbook] ${message}`)
    this.name = 'PlaybookError'
  }
}

export const PLAYBOOK_STAGES: readonly PlaybookStage[] = Object.freeze([
  'understand', 'plan', 'implement', 'verify', 'review', 'finalize'
])

const RESERVED_PLAYBOOK_IDS = [
  'bug-fix', 'feature', 'refactor', 'risky-change'
] as const

export const BUILTIN_PLAYBOOK_IDS = Object.freeze([
  ...RESERVED_PLAYBOOK_IDS,
  'performance-investigation', 'runtime-trace-forensics', 'read-only-investigation',
  'prototype-comparison', 'agent-skill-evaluation', 'metric-improvement'
] as const)

export type BuiltinPlaybookId = (typeof BUILTIN_PLAYBOOK_IDS)[number]
type ReservedPlaybookId = (typeof RESERVED_PLAYBOOK_IDS)[number]

const catalogPath = 'cronus.playbooks.json' as const
const catalogLimit = 64 * 1024
const snapshotLimit = 6 * 1024
const redactor = new SecretRedactor()
const hash = (value: string | Buffer): string => createHash('sha256').update(value).digest('hex')

function invalid(message: string): never {
  throw new PlaybookError(message)
}

function record(value: unknown, allowed: readonly string[], location: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)
    || Object.keys(value).some(key => !allowed.includes(key))) {
    invalid(`${location} has an invalid structure`)
  }
  return value as Record<string, unknown>
}

function safeString(value: unknown, location: string, limit = 240): string {
  if (typeof value !== 'string' || !value.trim() || Buffer.byteLength(value, 'utf8') > limit
    || Buffer.from(value, 'utf8').toString('utf8') !== value) {
    invalid(`${location} must be non-empty UTF-8 text within its size limit`)
  }
  if (redactor.containsSecrets(value)) invalid(`${location} contains secret-like text`)
  return value.trim()
}

function identifier(value: unknown, location = 'playbook identifier'): string {
  const id = safeString(value, location, 80)
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(id)) invalid(`Invalid ${location}`)
  return id
}

function boundedList(value: unknown, location: string, min: number, max: number, itemLimit = 240): readonly string[] {
  if (!Array.isArray(value) || value.length < min || value.length > max) {
    invalid(`${location} requires between ${min} and ${max} entries`)
  }
  return Object.freeze(Array.from(value, (item: unknown) => safeString(item, location, itemLimit)))
}

function parseStages(value: unknown, location: string): Readonly<Record<PlaybookStage, readonly string[]>> {
  const source = record(value, PLAYBOOK_STAGES, location)
  const result = {} as Record<PlaybookStage, readonly string[]>
  for (const stage of PLAYBOOK_STAGES) {
    result[stage] = Object.hasOwn(source, stage)
      ? boundedList(source[stage], `${location}.${stage}`, 0, 8)
      : Object.freeze([])
  }
  return Object.freeze(result)
}

function parseDefinition(value: unknown, location: string): PlaybookDefinition {
  const source = record(value, [
    'title', 'summary', 'minLevel', 'requiredPlanSections',
    'maxConsecutiveVerifyFailures', 'stages', 'stopRules', 'reviewFocus'
  ], location)
  const minLevel = source.minLevel
  if (minLevel !== 'L1' && minLevel !== 'L2') invalid(`${location}.minLevel must be L1 or L2`)
  const requiredPlanSections = boundedList(source.requiredPlanSections, `${location}.requiredPlanSections`, 1, 6, 80)
  const normalizedSections = requiredPlanSections.map(normalizeHeading)
  if (new Set(normalizedSections).size !== normalizedSections.length) {
    invalid(`${location}.requiredPlanSections must contain unique headings`)
  }
  let maxConsecutiveVerifyFailures: number | undefined
  if (source.maxConsecutiveVerifyFailures !== undefined) {
    if (typeof source.maxConsecutiveVerifyFailures !== 'number'
      || !Number.isSafeInteger(source.maxConsecutiveVerifyFailures)
      || source.maxConsecutiveVerifyFailures < 1
      || source.maxConsecutiveVerifyFailures > 10) {
      invalid(`${location}.maxConsecutiveVerifyFailures must be an integer between 1 and 10`)
    }
    maxConsecutiveVerifyFailures = source.maxConsecutiveVerifyFailures
  }
  const definition: PlaybookDefinition = {
    title: safeString(source.title, `${location}.title`, 120),
    summary: safeString(source.summary, `${location}.summary`, 240),
    minLevel,
    requiredPlanSections,
    ...(maxConsecutiveVerifyFailures !== undefined ? { maxConsecutiveVerifyFailures } : {}),
    stages: parseStages(source.stages, `${location}.stages`),
    stopRules: boundedList(source.stopRules, `${location}.stopRules`, 0, 6),
    reviewFocus: boundedList(source.reviewFocus, `${location}.reviewFocus`, 0, 6)
  }
  return Object.freeze(definition)
}

function buildSnapshot(
  id: string,
  source: PlaybookSource,
  definition: PlaybookDefinition,
  catalogSha256?: string
): PlaybookSnapshot {
  const payload: Omit<PlaybookSnapshot, 'digest'> = {
    schemaVersion: 1,
    id,
    source,
    title: definition.title,
    summary: definition.summary,
    minLevel: definition.minLevel,
    requiredPlanSections: definition.requiredPlanSections,
    ...(definition.maxConsecutiveVerifyFailures !== undefined
      ? { maxConsecutiveVerifyFailures: definition.maxConsecutiveVerifyFailures }
      : {}),
    stages: definition.stages,
    stopRules: definition.stopRules,
    reviewFocus: definition.reviewFocus,
    ...(source === 'project' ? { catalogPath, catalogSha256 } : {})
  }
  const result = Object.freeze({ ...payload, digest: hash(JSON.stringify(payload)) })
  if (Buffer.byteLength(JSON.stringify(result), 'utf8') > snapshotLimit) {
    invalid('Resolved playbook snapshot exceeds 6 KiB')
  }
  return result
}

const RAW_BUILTINS: Record<ReservedPlaybookId, PlaybookDefinition> = {
  'bug-fix': parseDefinition({
    title: 'Bug Fix',
    summary: 'Trace root cause from evidence, plan minimal fix with regression test, verify via approved checks.',
    minLevel: 'L1',
    requiredPlanSections: ['Reproduction', 'Root Cause', 'Fix Plan', 'Verification Plan'],
    maxConsecutiveVerifyFailures: 3,
    stages: {
      understand: [
        'Inspect requirements and any human-supplied reproduction evidence before proposing edits.',
        'Trace the failing code path and rule out candidate hypotheses from source evidence.',
        'Do not run unapproved shell commands during understand; keep shell execution for verify.'
      ],
      plan: [
        'Document reproduction steps or observed failure, verified root cause, smallest fix, and regression test plan.',
        'Map every planned change strictly within approved policy scope.'
      ],
      implement: [
        'Add or update a failing regression test for the defect alongside the minimal root-cause fix.',
        'Avoid speculative guards that mask symptoms without fixing the underlying cause.'
      ],
      verify: [
        'Run every approved check command at the canonical worktree root via the native shell.',
        'If checks fail, diagnose the real failure before retrying instead of patching blindly.'
      ],
      review: [
        'Verify the diff addresses the documented root cause with minimal blast radius.',
        'Confirm regression tests fail without the fix and assert observable behavior.'
      ],
      finalize: [
        'Summarize root cause, minimal fix, and observed check evidence.',
        'If a non-obvious reusable lesson emerged and knowledge is enabled, propose it via cronus_knowledge.'
      ]
    },
    stopRules: [
      'After 3 consecutive failed verification waves, halt and re-plan root cause for human approval.',
      'Escalate to human if requirements lack enough reproduction context to isolate the defect.'
    ],
    reviewFocus: [
      'Root cause fixed rather than symptom masked.',
      'Regression test covers the failing boundary without weakening existing assertions.'
    ]
  }, 'builtin.bug-fix'),

  feature: parseDefinition({
    title: 'Feature Delivery',
    summary: 'Ground requirements and data shapes first, deliver scoped vertical slices, verify every acceptance criterion.',
    minLevel: 'L1',
    requiredPlanSections: ['Requirements & ACs', 'Data Shapes & Seams', 'Verification Plan'],
    stages: {
      understand: [
        'Read frozen requirements and map each acceptance criterion to existing modules and seams.',
        'Query accepted project knowledge via cronus_knowledge lookup when knowledge mode is enabled.'
      ],
      plan: [
        'Name core types, interfaces, and module seams before detailing implementation steps.',
        'Map every acceptance criterion to scoped files and behavioral verification checks.'
      ],
      implement: [
        'Implement scoped vertical slices keeping changes localized and readable.',
        'Add focused behavioral tests for new edge cases without modifying protected paths.'
      ],
      verify: [
        'Execute every approved verification check at the canonical worktree root.',
        'Ensure every declared acceptance criterion has current passing check evidence.'
      ],
      review: [
        'Check requirement fidelity against every acceptance criterion and edge case.',
        'Verify boundary validation, error handling, and clean module seams.'
      ],
      finalize: [
        'Report delivered behavior, AC evidence references, and any material tradeoffs.',
        'Propose non-obvious reusable project insights only when knowledge mode is enabled.'
      ]
    },
    stopRules: [
      'Do not invent unapproved requirements or expand product scope silently.',
      'Stop and report ambiguity to the human if frozen requirements conflict.'
    ],
    reviewFocus: [
      'Every acceptance criterion is satisfied and backed by behavioral checks.',
      'Interfaces remain minimal with no speculative abstractions.'
    ]
  }, 'builtin.feature'),

  refactor: parseDefinition({
    title: 'Behavior-Preserving Refactor',
    summary: 'Preserve observable behavior while simplifying structure; verify invariants without weakening tests.',
    minLevel: 'L1',
    requiredPlanSections: ['Behavior Invariant', 'Scope & Callers', 'Verification Plan'],
    stages: {
      understand: [
        'Inventory all callers, exports, and module seams touched by the planned restructure.',
        'Check existing test coverage and note any baseline verification expectations in requirements.'
      ],
      plan: [
        'State the exact observable behavior invariant that must remain unchanged.',
        'Sequence dead-code removal and characterization tests before structural moves.'
      ],
      implement: [
        'Apply small behavior-preserving edits and update every caller in one coherent wave.',
        'Never weaken or delete existing behavioral assertions to make refactored code pass.'
      ],
      verify: [
        'Run all approved checks at the worktree root and confirm zero behavioral regressions.'
      ],
      review: [
        'Verify no unintended behavior change, API drift, or orphaned callers remain.',
        'Confirm the resulting structure reduces reader load and duplication.'
      ],
      finalize: [
        'Summarize structural simplification, invariant checks, and updated callers.'
      ]
    },
    stopRules: [
      'Stop and ask the human before changing observable behavior or public contracts.',
      'Do not bundle unrelated feature work into a refactor run.'
    ],
    reviewFocus: [
      'Observable behavior and public contracts are strictly preserved.',
      'No assertions were weakened or skipped to satisfy checks.'
    ]
  }, 'builtin.refactor'),

  'risky-change': parseDefinition({
    title: 'High-Risk / Security / Migration Change',
    summary: 'L2-required governance for auth, permissions, data migrations, or high-blast-radius changes.',
    minLevel: 'L2',
    requiredPlanSections: ['Blast Radius', 'Rollback Plan', 'Security & Data Impact', 'Verification Plan'],
    maxConsecutiveVerifyFailures: 3,
    stages: {
      understand: [
        'Trace trust boundaries, protected paths, persisted schemas, and failure modes.',
        'Identify all downstream callers and compatibility constraints before planning.'
      ],
      plan: [
        'Document blast radius, explicit rollback or recovery path, and security/data invariants.',
        'Include negative security and boundary-failure cases in the verification plan.'
      ],
      implement: [
        'Enforce fail-closed validation at trust boundaries and keep state mutations atomic.',
        'Never relax existing guards, auth checks, or schema compatibility invariants.'
      ],
      verify: [
        'Execute all approved checks covering both happy paths and negative security/migration cases.',
        'Re-verify completely after any review-driven fix.'
      ],
      review: [
        'Supply full runId, revision, inputDigest, playbookDigest, and tasteDigest to L2 reviewers.',
        'Resolve every requirement, correctness, and security finding with fresh evidence.'
      ],
      finalize: [
        'Confirm L2 requirement, correctness, and security reviews are current before finalizing.'
      ]
    },
    stopRules: [
      'Requires L2 delivery level; refuse L1 execution.',
      'After 3 consecutive failed verification waves, halt and re-plan for human approval.',
      'Never waive a security or rollback concern without explicit human policy update.'
    ],
    reviewFocus: [
      'Fail-closed trust boundaries, privilege separation, and input validation.',
      'Safe rollback/recovery path and backward-compatible state handling.'
    ]
  }, 'builtin.risky-change')
}

const definitions: Readonly<Record<string, PlaybookDefinition>> = { ...RAW_BUILTINS, ...ADDITIONAL_PLAYBOOKS }
const BUILTIN_SNAPSHOTS = new Map(BUILTIN_PLAYBOOK_IDS.map(id =>
  [id, buildSnapshot(id, 'builtin', parseDefinition(definitions[id], `builtin.${id}`))] as const
))

export function isBuiltinPlaybookId(id: string): id is BuiltinPlaybookId {
  return (BUILTIN_PLAYBOOK_IDS as readonly string[]).includes(id)
}

export function listBuiltinPlaybooks(): readonly PlaybookSnapshot[] {
  return Object.freeze(BUILTIN_PLAYBOOK_IDS.map(id => BUILTIN_SNAPSHOTS.get(id)!))
}

export function parsePlaybookSelection(value: unknown): PlaybookSelection {
  const source = record(value, ['id'], 'playbook selection')
  return Object.freeze({ id: identifier(source.id, 'playbook identifier') })
}

function readProjectCatalog(root: string): { playbooks: Map<string, PlaybookDefinition>; sha256: string } {
  const raw = readSafeCatalog(root, catalogPath, catalogLimit, invalid)
  let parsed: unknown
  try {
    parsed = JSON.parse(raw.text) as unknown
  } catch {
    invalid('Playbook catalog must contain valid JSON')
  }
  const catalog = record(parsed, ['schemaVersion', 'playbooks'], 'playbook catalog')
  if (catalog.schemaVersion !== 1) invalid('Unsupported playbook catalog schema')
  if (typeof catalog.playbooks !== 'object' || catalog.playbooks === null || Array.isArray(catalog.playbooks)) {
    invalid('Playbook catalog requires a playbooks map')
  }
  const entries = Object.entries(catalog.playbooks)
  if (entries.length === 0 || entries.length > 32) {
    invalid('Playbook catalog must define between 1 and 32 playbooks')
  }
  const playbooks = new Map<string, PlaybookDefinition>()
  for (const [id, definition] of entries) {
    identifier(id, 'catalog playbook identifier')
    if ((RESERVED_PLAYBOOK_IDS as readonly string[]).includes(id)) {
      invalid(`Project playbook catalog cannot redefine built-in playbook "${id}"`)
    }
    playbooks.set(id, parseDefinition(definition, `playbooks.${id}`))
  }
  return { playbooks, sha256: raw.sha256 }
}

function canonicalRoot(root: string): string {
  if (typeof root !== 'string' || !root.trim() || root.includes('\0')) {
    invalid('Playbook target directory must be an existing directory')
  }
  try {
    const resolved = fs.realpathSync(root)
    if (!fs.statSync(resolved).isDirectory()) {
      invalid('Playbook target directory must be an existing directory')
    }
    return resolved
  } catch (error) {
    if (error instanceof PlaybookError) throw error
    invalid('Playbook target directory does not exist or is unreadable')
  }
}

function projectCatalogExists(canonical: string): boolean {
  try {
    fs.lstatSync(path.join(canonical, catalogPath))
    return true
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT') {
      return false
    }
    invalid('Cannot inspect project playbook catalog')
  }
}

export function listAvailablePlaybooks(root: string): PlaybookCatalogInspection {
  const canonical = canonicalRoot(root)
  const builtins = listBuiltinPlaybooks()
  if (!projectCatalogExists(canonical)) {
    return Object.freeze({
      playbooks: builtins,
      hasProjectCatalog: false
    })
  }
  const catalog = readProjectCatalog(canonical)
  const custom = [...catalog.playbooks.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([id, definition]) => buildSnapshot(id, 'project', definition, catalog.sha256))
  return Object.freeze({
    playbooks: Object.freeze([...builtins.filter(playbook => !catalog.playbooks.has(playbook.id)), ...custom]),
    hasProjectCatalog: true,
    catalogPath,
    catalogSha256: catalog.sha256
  })
}

export function resolvePlaybook(root: string, value?: unknown): PlaybookSnapshot | undefined {
  if (value === undefined) return undefined
  const selection = parsePlaybookSelection(value)
  const canonical = canonicalRoot(root)
  if (isBuiltinPlaybookId(selection.id)) {
    if (projectCatalogExists(canonical)) {
      const catalog = readProjectCatalog(canonical)
      const projectDefinition = catalog.playbooks.get(selection.id)
      if (projectDefinition) return buildSnapshot(selection.id, 'project', projectDefinition, catalog.sha256)
    }
    return BUILTIN_SNAPSHOTS.get(selection.id)!
  }
  const catalog = readProjectCatalog(canonical)
  const definition = catalog.playbooks.get(selection.id)
  if (!definition) invalid(`Selected playbook "${selection.id}" is not built-in or present in ${catalogPath}`)
  return buildSnapshot(selection.id, 'project', definition, catalog.sha256)
}

export function validatePlaybookSnapshot(value: unknown): PlaybookSnapshot {
  const source = record(value, [
    'schemaVersion', 'id', 'source', 'title', 'summary', 'minLevel',
    'requiredPlanSections', 'maxConsecutiveVerifyFailures', 'stages',
    'stopRules', 'reviewFocus', 'catalogPath', 'catalogSha256', 'digest'
  ], 'saved playbook')
  if (source.schemaVersion !== 1 || typeof source.digest !== 'string' || !/^[a-f0-9]{64}$/.test(source.digest)) {
    invalid('Saved playbook has invalid identity fields')
  }
  const id = identifier(source.id, 'saved playbook identifier')
  const kind = source.source
  if (kind !== 'builtin' && kind !== 'project') invalid('Saved playbook has invalid source')
  let catalogSha256: string | undefined
  if (kind === 'builtin') {
    if (source.catalogPath !== undefined || source.catalogSha256 !== undefined) {
      invalid('Built-in playbook snapshot cannot carry project catalog fields')
    }
    if (!isBuiltinPlaybookId(id)) invalid('Built-in playbook snapshot has unknown built-in identifier')
  } else {
    if ((RESERVED_PLAYBOOK_IDS as readonly string[]).includes(id)) invalid('Project playbook snapshot cannot use a reserved built-in identifier')
    if (source.catalogPath !== catalogPath
      || typeof source.catalogSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(source.catalogSha256)) {
      invalid('Project playbook snapshot has invalid catalog identity')
    }
    catalogSha256 = source.catalogSha256
  }
  const definition = parseDefinition({
    title: source.title,
    summary: source.summary,
    minLevel: source.minLevel,
    requiredPlanSections: source.requiredPlanSections,
    ...(source.maxConsecutiveVerifyFailures !== undefined
      ? { maxConsecutiveVerifyFailures: source.maxConsecutiveVerifyFailures }
      : {}),
    stages: source.stages,
    stopRules: source.stopRules,
    reviewFocus: source.reviewFocus
  }, 'saved playbook')
  const rebuilt = buildSnapshot(id, kind, definition, catalogSha256)
  if (rebuilt.digest !== source.digest) invalid('Saved playbook digest does not match its contents')
  return rebuilt
}

function normalizeHeading(heading: string): string {
  return heading.trim().replace(/\s+/g, ' ').toLowerCase()
}

/** Returns required section headings that are missing or have no non-empty body lines. */
export function checkPlanSections(content: string, requiredSections: readonly string[]): string[] {
  const lines = content.replace(/\r\n/g, '\n').split('\n')
  const populated = new Set<string>()
  let inFence = false
  let inComment = false
  let fenceMarker = ''
  let currentHeading: string | undefined

  for (const rawLine of lines) {
    const trimmed = rawLine.trim()
    if (inComment || (!inFence && /^ {0,3}<!--/.test(rawLine))) {
      inComment = !rawLine.includes('-->')
      if (currentHeading && trimmed.length > 0) populated.add(currentHeading)
      continue
    }
    const fenceMatch = /^ {0,3}(`{3,}|~{3,})/.exec(rawLine)
    if (fenceMatch && (inFence || fenceMatch[1]![0] === '~'
      || !trimmed.slice(fenceMatch[1]!.length).includes('`'))) {
      const marker = fenceMatch[1]!
      if (!inFence) {
        inFence = true
        fenceMarker = marker
      } else if (marker[0] === fenceMarker[0] && marker.length >= fenceMarker.length
        && trimmed.slice(marker.length).trim() === '') {
        inFence = false
        fenceMarker = ''
      }
      if (currentHeading) populated.add(currentHeading)
      continue
    }
    if (inFence) {
      if (currentHeading && trimmed.length > 0) populated.add(currentHeading)
      continue
    }
    // Preserve the match grammar, but validate closing hashes before trimming.
    const headingMatch = /^ {0,3}(#{1,6})[ \t](\s*.+?\s*#*\s*)$/.exec(rawLine)
    if (headingMatch) {
      const level = headingMatch[1]!.length
      currentHeading = level === 2 || level === 3
        ? normalizeHeading(headingMatch[2]!.replace(/(?:^|[ \t])#+[ \t]*$/, ''))
        : undefined
      continue
    }
    if (currentHeading && trimmed.length > 0) {
      populated.add(currentHeading)
    }
  }

  return requiredSections.filter(section => !populated.has(normalizeHeading(section)))
}

export function projectPlaybookView(
  snapshot: PlaybookSnapshot,
  activeStage: PlaybookStage,
  consecutiveVerifyFailures: number,
  includeFinalReview = false
): PlaybookView {
  const finalReview = includeFinalReview && activeStage === 'finalize'
  return Object.freeze({
    id: snapshot.id,
    source: snapshot.source,
    title: snapshot.title,
    digest: snapshot.digest,
    minLevel: snapshot.minLevel,
    requiredPlanSections: snapshot.requiredPlanSections,
    ...(snapshot.maxConsecutiveVerifyFailures !== undefined
      ? { maxConsecutiveVerifyFailures: snapshot.maxConsecutiveVerifyFailures }
      : {}),
    consecutiveVerifyFailures,
    activeStage,
    activeStageSteps: finalReview
      ? [...snapshot.stages.review, ...snapshot.stages.finalize]
      : snapshot.stages[activeStage],
    stopRules: snapshot.stopRules,
    ...(activeStage === 'review' || finalReview ? { reviewFocus: snapshot.reviewFocus } : {})
  })
}

function pushSection(lines: string[], title: string, items?: readonly string[]): void {
  if (!items?.length) return
  lines.push(`${title}:`)
  for (const item of items) lines.push(`  - ${item}`)
}

export function formatPlaybookContext(view?: PlaybookView): string {
  if (!view) return ''
  const lines = [
    `Playbook: ${view.id} (${view.source}, minLevel: ${view.minLevel}, digest: ${view.digest.slice(0, 12)})`,
    `Required Plan Sections: ${view.requiredPlanSections.map(s => `## ${s}`).join(', ')}`
  ]
  if (view.maxConsecutiveVerifyFailures !== undefined) {
    lines.push(`Verify Failure Streak: ${view.consecutiveVerifyFailures}/${view.maxConsecutiveVerifyFailures}`)
  }
  pushSection(lines, `Active Stage (${view.activeStage})`, view.activeStageSteps)
  pushSection(lines, 'Review Focus', view.reviewFocus)
  pushSection(lines, 'Stop Rules', view.stopRules)
  return formatTerminalText(lines.join('\n'))
}

export function formatPlaybookDetail(snapshot: PlaybookSnapshot): string {
  const lines = [
    `Playbook: ${snapshot.id} — ${snapshot.title}`,
    `Source: ${snapshot.source}${snapshot.catalogPath ? ` (${snapshot.catalogPath})` : ''}`,
    `Summary: ${snapshot.summary}`,
    `Digest: ${snapshot.digest}`,
    `Min Level: ${snapshot.minLevel}`,
    `Required Plan Sections: ${snapshot.requiredPlanSections.map(s => `## ${s}`).join(', ')}`
  ]
  if (snapshot.maxConsecutiveVerifyFailures !== undefined) {
    lines.push(`Verify Stop Rule: halt to plan after ${snapshot.maxConsecutiveVerifyFailures} consecutive failed waves`)
  }
  for (const stage of PLAYBOOK_STAGES) {
    pushSection(lines, `Stage (${stage})`, snapshot.stages[stage])
  }
  pushSection(lines, 'Review Focus', snapshot.reviewFocus)
  pushSection(lines, 'Stop Rules', snapshot.stopRules)
  return formatTerminalText(lines.join('\n'))
}
