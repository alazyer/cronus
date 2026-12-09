import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const MAX_CONFIG_BYTES = 256 * 1024
const MAX_STRING_FIELD_LENGTH = 256
const MAX_ARRAY_ITEMS = 256
const MAX_ARRAY_ITEM_LENGTH = 1024
const MAX_AUTO_REPAIR_RETRIES = 20
const CANDIDATE_CONFIG_FILES = ['cronus.config.json', '.cronusrc.json', '.cronusrc'] as const
const VALID_STAGES = new Set(['typecheck', 'lint', 'test'])
const VALID_REVIEW_KEYS = new Set(['mode', 'models'])
const VALID_REVIEW_MODES = new Set(['heuristic', 'subagents', 'hybrid'])
const VALID_REVIEW_MODEL_KEYS = new Set(['requirement', 'correctness', 'security', 'defaultModel'])
const FORBIDDEN_KEYS = ['__proto__', 'constructor', 'prototype'] as const

export type AutonomyLevel = 'L1' | 'L2' | 'L3' | 'L4' | 'L5'

export interface AutonomyLevelSpec {
  level: AutonomyLevel
  title: string
  description: string
  terminalState: string
}

export const AUTONOMY_LEVELS: Record<AutonomyLevel, AutonomyLevelSpec> = {
  L1: {
    level: 'L1',
    title: 'L1 · Local Development',
    description: 'Implement code and execute local verification. Code remains local.',
    terminalState: 'local_verified'
  },
  L2: {
    level: 'L2',
    title: 'L2 · Code Review',
    description: 'L1 + Heuristic review across requirement, correctness, security dimensions; not independent agents. Remains local.',
    terminalState: 'review_completed'
  },
  L3: {
    level: 'L3',
    title: 'L3 · Local Commit / PR Preparation',
    description: 'L2 + Prepare local commit/PR metadata. No commit, push, or PR is performed. Default level.',
    terminalState: 'pr_or_push_ready'
  },
  L4: {
    level: 'L4',
    title: 'L4 · Local CI-equivalent Verification',
    description: 'L3 + Execute local quality/security checks. No remote CI, merge, or push is performed.',
    terminalState: 'ci_verified'
  },
  L5: {
    level: 'L5',
    title: 'L5 · Local Delivery Evidence Package',
    description: 'L4 + Prepare a local client evidence package; not proof of UAT, release authorization, or deployment.',
    terminalState: 'local_evidence_packaged'
  }
}

export interface ReviewSubagentModelConfig {
  requirement?: string
  correctness?: string
  security?: string
  defaultModel?: string
}

export interface ReviewConfig {
  mode?: 'heuristic' | 'subagents' | 'hybrid'
  models?: ReviewSubagentModelConfig
}

export interface CronusProjectConfig {
  name?: string
  version?: string
  clientName?: string
  level?: AutonomyLevel
  stages?: ('typecheck' | 'lint' | 'test')[]
  evidenceDir?: string
  protectedPaths?: string[]
  blockedPatterns?: string[]
  autoRepairMaxRetries?: number
  llmProvider?: string
  llmModel?: string
  customRules?: string[]
  review?: ReviewConfig
}

export const DEFAULT_CRONUS_CONFIG: Required<Omit<CronusProjectConfig, 'customRules' | 'blockedPatterns'>> & { customRules: string[] } = {
  name: 'cronus-project',
  version: '1.0',
  clientName: 'Enterprise Client',
  level: 'L3',
  stages: ['typecheck', 'test'],
  evidenceDir: '.cronus-evidence',
  protectedPaths: [],
  autoRepairMaxRetries: 3,
  llmProvider: 'auto',
  llmModel: 'deepseek-chat',
  customRules: [],
  review: {
    mode: 'heuristic'
  }
}

export interface LoadedConfigResult {
  config: CronusProjectConfig
  loadedFrom?: string
  isDefault: boolean
}

export function assertAutonomyLevel(level: unknown): asserts level is AutonomyLevel {
  if (typeof level !== 'string' || !Object.hasOwn(AUTONOMY_LEVELS, level)) {
    throw new Error(`[Cronus Config] Unknown autonomy level: ${String(level)}. Expected L1, L2, L3, L4, or L5.`)
  }
}

function assertValidTargetDir(targetDir: string): string {
  if (typeof targetDir !== 'string' || !targetDir.trim() || targetDir.includes('\0')) {
    throw new Error('[Cronus Config] targetDir must be a non-empty path without NUL bytes')
  }
  return path.resolve(targetDir)
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === null || proto === Object.prototype
}

function assertNoForbiddenKeys(obj: Record<string, unknown>, context: string): void {
  for (const key of FORBIDDEN_KEYS) {
    if (Object.hasOwn(obj, key)) {
      throw new Error(`${context} contains forbidden key "${key}"`)
    }
  }
}

function assertOptionalStringField(
  obj: Record<string, unknown>,
  field: string,
  allowEmpty = false
): void {
  if (!Object.hasOwn(obj, field) || obj[field] === undefined) return
  const val = obj[field]
  if (typeof val !== 'string' || val.includes('\0')) {
    throw new Error(`"${field}" must be a string without NUL bytes`)
  }
  if (!allowEmpty && !val.trim()) {
    throw new Error(`"${field}" must be a non-empty string`)
  }
  if (val.length > MAX_STRING_FIELD_LENGTH) {
    throw new Error(`"${field}" exceeds maximum length of ${MAX_STRING_FIELD_LENGTH}`)
  }
}

function assertOptionalStringArrayField(obj: Record<string, unknown>, field: string): void {
  if (!Object.hasOwn(obj, field) || obj[field] === undefined) return
  const val = obj[field]
  if (!Array.isArray(val)) {
    throw new Error(`"${field}" must be an array of strings`)
  }
  if (val.length > MAX_ARRAY_ITEMS) {
    throw new Error(`"${field}" exceeds maximum of ${MAX_ARRAY_ITEMS} items`)
  }
  for (const item of val) {
    if (typeof item !== 'string' || !item.trim() || item.includes('\0') || item.length > MAX_ARRAY_ITEM_LENGTH) {
      throw new Error(`"${field}" entries must be non-empty strings within ${MAX_ARRAY_ITEM_LENGTH} chars`)
    }
  }
}

function assertSafeEvidenceDir(evidenceDir: unknown, configuredRoot: string): string {
  if (typeof evidenceDir !== 'string' || !evidenceDir.trim() || evidenceDir.includes('\0') || /[\r\n]/.test(evidenceDir)) {
    throw new Error('"evidenceDir" must be a non-empty single-line path')
  }
  if (evidenceDir.length > MAX_STRING_FIELD_LENGTH) {
    throw new Error(`"evidenceDir" exceeds maximum length of ${MAX_STRING_FIELD_LENGTH}`)
  }
  if (process.platform !== 'win32' && evidenceDir.includes('\\')) {
    throw new Error('"evidenceDir" must not contain backslash characters')
  }

  const rawSegments = evidenceDir.split(/[\\/]/).filter(Boolean)
  if (rawSegments.some(seg => seg === '..' || seg === '.')) {
    throw new Error('"evidenceDir" must not contain "." or ".." path segments')
  }

  let canonicalRoot = configuredRoot
  try {
    canonicalRoot = fs.realpathSync(configuredRoot)
  } catch {
    // Directory may not exist yet during dry config loading; fall back to lexical root
  }

  const isAbsolute = path.isAbsolute(evidenceDir)
  const candidate = isAbsolute
    ? path.resolve(evidenceDir)
    : path.resolve(configuredRoot, evidenceDir)

  const isInside = (rel: string) =>
    rel !== '' &&
    rel !== '.' &&
    rel !== '..' &&
    !rel.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(rel)

  const relFromConfigured = path.relative(configuredRoot, candidate)
  let rel: string | undefined
  if (isInside(relFromConfigured)) {
    rel = relFromConfigured
  } else if (isAbsolute) {
    const relFromCanonical = path.relative(canonicalRoot, candidate)
    if (isInside(relFromCanonical)) rel = relFromCanonical
  }

  if (!rel) {
    throw new Error('"evidenceDir" must resolve inside the target project directory')
  }

  const segments = rel.split(path.sep).filter(Boolean)
  if (
    segments.some(seg => {
      const lower = seg.toLowerCase()
      return lower === '.git' || lower === '.env' || lower.startsWith('.env.')
    }) ||
    CANDIDATE_CONFIG_FILES.some(name => segments[0]?.toLowerCase() === name)
  ) {
    throw new Error('"evidenceDir" cannot target .git, .env, or Cronus config paths')
  }

  let current = canonicalRoot
  for (const segment of segments) {
    current = path.join(current, segment)
    const stat = fs.lstatSync(current, { throwIfNoEntry: false })
    if (!stat) break
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new Error(`"evidenceDir" path segment must not be a symlink or non-directory: ${segment}`)
    }
  }

  return segments.join('/')
}

function validateCronusConfig(
  raw: unknown,
  configuredRoot: string
): { config: CronusProjectConfig; normalizedEvidenceDir?: string } {
  if (!isPlainObject(raw)) {
    throw new Error('Configuration must be a JSON object')
  }
  assertNoForbiddenKeys(raw, 'Configuration')

  assertOptionalStringField(raw, 'name', true)
  assertOptionalStringField(raw, 'version')
  assertOptionalStringField(raw, 'clientName')
  assertOptionalStringField(raw, 'llmProvider')
  assertOptionalStringField(raw, 'llmModel')

  if (Object.hasOwn(raw, 'level') && raw.level !== undefined) {
    assertAutonomyLevel(raw.level)
  }

  if (Object.hasOwn(raw, 'stages') && raw.stages !== undefined) {
    if (
      !Array.isArray(raw.stages) ||
      raw.stages.length > 16 ||
      raw.stages.some(stage => typeof stage !== 'string' || !VALID_STAGES.has(stage))
    ) {
      throw new Error('Verification stages must contain only typecheck, lint, or test')
    }
  }

  let normalizedEvidenceDir: string | undefined
  if (Object.hasOwn(raw, 'evidenceDir') && raw.evidenceDir !== undefined) {
    normalizedEvidenceDir = assertSafeEvidenceDir(raw.evidenceDir, configuredRoot)
  }

  if (Object.hasOwn(raw, 'autoRepairMaxRetries') && raw.autoRepairMaxRetries !== undefined) {
    const retries = raw.autoRepairMaxRetries
    if (typeof retries !== 'number' || !Number.isInteger(retries) || retries < 0 || retries > MAX_AUTO_REPAIR_RETRIES) {
      throw new Error(`"autoRepairMaxRetries" must be an integer between 0 and ${MAX_AUTO_REPAIR_RETRIES}`)
    }
  }

  assertOptionalStringArrayField(raw, 'protectedPaths')
  assertOptionalStringArrayField(raw, 'blockedPatterns')
  assertOptionalStringArrayField(raw, 'customRules')

  if (Object.hasOwn(raw, 'review') && raw.review !== undefined) {
    if (!isPlainObject(raw.review)) {
      throw new Error('"review" must be an object')
    }
    assertNoForbiddenKeys(raw.review, '"review"')
    for (const key of Object.keys(raw.review)) {
      if (!VALID_REVIEW_KEYS.has(key)) {
        throw new Error(`"review" contains unknown key "${key}"`)
      }
    }
    if (Object.hasOwn(raw.review, 'mode') && raw.review.mode !== undefined) {
      if (typeof raw.review.mode !== 'string' || !VALID_REVIEW_MODES.has(raw.review.mode)) {
        throw new Error('"review.mode" must be heuristic, subagents, or hybrid')
      }
    }
    if (Object.hasOwn(raw.review, 'models') && raw.review.models !== undefined) {
      if (!isPlainObject(raw.review.models)) {
        throw new Error('"review.models" must be an object')
      }
      assertNoForbiddenKeys(raw.review.models, '"review.models"')
      for (const [key, value] of Object.entries(raw.review.models)) {
        if (!VALID_REVIEW_MODEL_KEYS.has(key)) {
          throw new Error(`"review.models" contains unknown key "${key}"`)
        }
        if (value !== undefined && (typeof value !== 'string' || !value.trim() || value.includes('\0') || value.length > MAX_STRING_FIELD_LENGTH)) {
          throw new Error(`"review.models.${key}" must be a non-empty string`)
        }
      }
    }
  }

  return { config: raw as CronusProjectConfig, normalizedEvidenceDir }
}

function cloneDefaultConfig(projectName: string): CronusProjectConfig {
  return {
    ...DEFAULT_CRONUS_CONFIG,
    name: projectName,
    stages: [...DEFAULT_CRONUS_CONFIG.stages],
    protectedPaths: [...DEFAULT_CRONUS_CONFIG.protectedPaths],
    customRules: [...DEFAULT_CRONUS_CONFIG.customRules],
    review: { ...DEFAULT_CRONUS_CONFIG.review }
  }
}

function findFirstConfigEntry(configuredRoot: string): { fullPath: string; stat: fs.Stats } | undefined {
  for (const filename of CANDIDATE_CONFIG_FILES) {
    const fullPath = path.join(configuredRoot, filename)
    const stat = fs.lstatSync(fullPath, { throwIfNoEntry: false })
    if (stat) return { fullPath, stat }
  }
  return undefined
}

function readBoundedRegularConfigFile(fullPath: string): string {
  const preStat = fs.lstatSync(fullPath, { throwIfNoEntry: false })
  if (!preStat || !preStat.isFile()) {
    throw new Error('Configuration path must be a regular file')
  }
  let fd: number | undefined
  try {
    const flags = fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | (fs.constants.O_NONBLOCK ?? 0)
    fd = fs.openSync(fullPath, flags)
    const stat = fs.fstatSync(fd)
    if (!stat.isFile()) {
      throw new Error('Configuration path must be a regular file')
    }
    if (stat.size > MAX_CONFIG_BYTES) {
      throw new Error(`Configuration file exceeds ${MAX_CONFIG_BYTES} bytes limit`)
    }
    const buf = Buffer.alloc(MAX_CONFIG_BYTES + 1)
    let total = 0
    while (total < buf.length) {
      const n = fs.readSync(fd, buf, total, buf.length - total, null)
      if (n === 0) break
      total += n
    }
    if (total > MAX_CONFIG_BYTES) {
      throw new Error(`Configuration file exceeds ${MAX_CONFIG_BYTES} bytes limit`)
    }
    const bytes = buf.subarray(0, total)
    const text = bytes.toString('utf-8')
    if (!Buffer.from(text, 'utf-8').equals(bytes)) {
      throw new Error('Configuration file must contain valid UTF-8')
    }
    return text
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd) } catch { /* ignore */ }
    }
  }
}

function maxBacktickRun(value: string): number {
  let max = 0
  let current = 0
  for (let i = 0; i < value.length; i++) {
    if (value[i] === '`') {
      current++
      if (current > max) max = current
    } else {
      current = 0
    }
  }
  return max
}

function formatMarkdownInline(value: string): string {
  return value.replace(/[\r\n\u2028\u2029]+/g, ' ').replace(/\|/g, '\\|')
}

function formatCodeCell(value: unknown): string {
  const safe = formatMarkdownInline(String(value ?? ''))
  if (safe.length === 0) return '` `'
  const ticks = '`'.repeat(maxBacktickRun(safe) + 1)
  const needsPad =
    safe.startsWith('`') ||
    safe.endsWith('`') ||
    (safe.startsWith(' ') && safe.endsWith(' '))
  return `${ticks}${needsPad ? ` ${safe} ` : safe}${ticks}`
}

export function getCronusConfigPath(targetDir: string = process.cwd()): string | undefined {
  const configuredRoot = assertValidTargetDir(targetDir)
  const entry = findFirstConfigEntry(configuredRoot)
  if (!entry || !entry.stat.isFile()) return undefined
  return entry.fullPath
}

/**
 * Loads Cronus configuration from target directory (checks cronus.config.json, .cronusrc.json, or .cronusrc).
 * Merges loaded config with freshly cloned default values.
 */
export function loadCronusConfig(targetDir: string = process.cwd()): LoadedConfigResult {
  const configuredRoot = assertValidTargetDir(targetDir)
  const defaultName = path.basename(configuredRoot)
  const entry = findFirstConfigEntry(configuredRoot)

  if (entry) {
    try {
      const raw = readBoundedRegularConfigFile(entry.fullPath)
      const { config: parsed, normalizedEvidenceDir } = validateCronusConfig(JSON.parse(raw), configuredRoot)
      const defaults = cloneDefaultConfig(defaultName)
      const merged: CronusProjectConfig = {
        ...defaults,
        ...parsed,
        name: (typeof parsed.name === 'string' && parsed.name.trim()) ? parsed.name : defaultName,
        ...(normalizedEvidenceDir !== undefined ? { evidenceDir: normalizedEvidenceDir } : {}),
        ...(parsed.stages !== undefined ? { stages: [...parsed.stages] } : {}),
        ...(parsed.protectedPaths !== undefined ? { protectedPaths: [...parsed.protectedPaths] } : {}),
        ...(parsed.blockedPatterns !== undefined ? { blockedPatterns: [...parsed.blockedPatterns] } : {}),
        ...(parsed.customRules !== undefined ? { customRules: [...parsed.customRules] } : {}),
        ...(parsed.review !== undefined ? {
          review: {
            ...defaults.review,
            ...parsed.review,
            ...(parsed.review.models !== undefined ? { models: { ...parsed.review.models } } : {})
          }
        } : {})
      }
      return {
        config: merged,
        loadedFrom: entry.fullPath,
        isDefault: false
      }
    } catch (err) {
      throw new Error(`[Cronus Config] Invalid configuration in ${entry.fullPath}: ${String(err)}`, { cause: err })
    }
  }

  return {
    config: cloneDefaultConfig(defaultName),
    isDefault: true
  }
}

/**
 * Validates and atomically saves configuration to cronus.config.json in target directory.
 */
export function saveCronusConfig(targetDir: string, config: CronusProjectConfig): string {
  const configuredRoot = assertValidTargetDir(targetDir)
  const dirStat = fs.statSync(configuredRoot, { throwIfNoEntry: false })
  if (!dirStat || !dirStat.isDirectory()) {
    throw new Error(`[Cronus Config] Target directory does not exist: ${configuredRoot}`)
  }

  let serialized: string
  try {
    validateCronusConfig(config, configuredRoot)
    serialized = JSON.stringify(config, null, 2) + '\n'
    if (Buffer.byteLength(serialized, 'utf-8') > MAX_CONFIG_BYTES) {
      throw new Error(`serialized config exceeds ${MAX_CONFIG_BYTES} bytes limit`)
    }
    validateCronusConfig(JSON.parse(serialized), configuredRoot)
  } catch (err) {
    throw new Error(`[Cronus Config] Invalid configuration: ${String(err)}`, { cause: err })
  }

  const configPath = path.join(configuredRoot, 'cronus.config.json')
  const existing = fs.lstatSync(configPath, { throwIfNoEntry: false })
  if (existing && !existing.isFile()) {
    throw new Error(`[Cronus Config] Refusing to overwrite non-regular config path: ${configPath}`)
  }

  const mode = existing ? (existing.mode & 0o777) : 0o644
  const tmpPath = path.join(
    configuredRoot,
    `.cronus-config-${crypto.randomBytes(6).toString('hex')}.tmp`
  )
  let fd: number | undefined
  try {
    fd = fs.openSync(
      tmpPath,
      fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW,
      mode
    )
    fs.fchmodSync(fd, mode)
    fs.writeFileSync(fd, serialized, 'utf-8')
    fs.closeSync(fd)
    fd = undefined
    fs.renameSync(tmpPath, configPath)
  } catch (err) {
    if (fd !== undefined) {
      try { fs.closeSync(fd) } catch { /* ignore */ }
    }
    try { fs.rmSync(tmpPath, { force: true }) } catch { /* ignore */ }
    throw err
  }
  return configPath
}

/**
 * Formats configuration object into human-readable markdown / CLI display.
 */
export function formatConfig(loaded: LoadedConfigResult): string {
  const { config, loadedFrom, isDefault } = loaded
  return [
    `# Cronus Project Configuration`,
    `\n**Config Source:** ${isDefault ? 'Defaults (no file found)' : formatMarkdownInline(loadedFrom ?? '')}`,
    `\n| Setting | Value |`,
    `| :--- | :--- |`,
    `| Project Name | ${formatCodeCell(config.name)} |`,
    `| Config Version | ${formatCodeCell(config.version)} |`,
    `| Client Name | ${formatCodeCell(config.clientName)} |`,
    `| Verification Stages | ${formatCodeCell(config.stages?.join(', ') ?? '')} |`,
    `| Evidence Directory | ${formatCodeCell(config.evidenceDir)} |`,
    `| Auto-Repair Max Retries | ${formatCodeCell(config.autoRepairMaxRetries)} |`,
    `| LLM Provider | ${formatCodeCell(config.llmProvider)} |`,
    `| LLM Model | ${formatCodeCell(config.llmModel)} |`,
    `| Protected Paths | ${formatCodeCell(config.protectedPaths?.length ? config.protectedPaths.join(', ') : 'None')} |`,
    ...(config.blockedPatterns?.length
      ? [`| Blocked Patterns | ${formatCodeCell(config.blockedPatterns.join(', '))} |`]
      : [])
  ].join('\n')
}

export function hasCustomConfig(targetDir: string = process.cwd()): boolean {
  return getCronusConfigPath(targetDir) !== undefined
}

function normalizeProtectedPathInput(input: string): string {
  const cleaned = input.trim().replace(/\\/g, '/')
  if (!cleaned) return ''
  const normalized = path.posix.normalize(cleaned).replace(/^(?:\.\/|\/)+/, '').replace(/\/+$/, '')
  return normalized === '.' ? '' : normalized
}

function globRuleToRegExp(rule: string): RegExp {
  let pattern = '^'
  let i = 0
  while (i < rule.length) {
    if (rule.startsWith('/**/', i)) {
      pattern += '(?:/|/.+/)'
      i += 4
    } else if (i === 0 && rule.startsWith('**/', i)) {
      pattern += '(?:.+/)?'
      i += 3
    } else if (rule.startsWith('/**', i) && i + 3 === rule.length) {
      pattern += '(?:/.*)?'
      i += 3
    } else if (rule.startsWith('**', i)) {
      pattern += '.*'
      i += 2
    } else if (rule[i] === '*') {
      pattern += '[^/]*'
      i++
    } else if (rule[i] === '?') {
      pattern += '[^/]'
      i++
    } else {
      pattern += rule[i]!.replace(/[.+^${}()|[\]\\]/g, '\\$&')
      i++
    }
  }
  pattern += '$'
  return new RegExp(pattern, 'i')
}

export function matchesConfiguredProtectedPath(
  targetPath: string,
  protectedPaths: readonly string[] = []
): string | undefined {
  if (typeof targetPath !== 'string' || !Array.isArray(protectedPaths) || protectedPaths.length === 0) {
    return undefined
  }
  const normalizedTarget = normalizeProtectedPathInput(targetPath)
  if (!normalizedTarget) return undefined
  const lowerTarget = normalizedTarget.toLowerCase()

  for (const rawRule of protectedPaths) {
    if (typeof rawRule !== 'string') continue
    const rule = normalizeProtectedPathInput(rawRule)
    if (!rule) continue
    if (!rule.includes('*') && !rule.includes('?')) {
      const lowerRule = rule.toLowerCase()
      if (lowerTarget === lowerRule || lowerTarget.startsWith(`${lowerRule}/`)) {
        return rawRule
      }
      continue
    }
    if (globRuleToRegExp(rule).test(normalizedTarget)) {
      return rawRule
    }
  }
  return undefined
}

export function filterConfiguredProtectedPaths(
  paths: readonly string[],
  protectedPaths: readonly string[] = []
): string[] {
  if (!Array.isArray(paths) || !Array.isArray(protectedPaths) || protectedPaths.length === 0) {
    return []
  }
  return paths.filter(p => matchesConfiguredProtectedPath(p, protectedPaths) !== undefined)
}

export function findConfiguredBlockedPatterns(
  content: string,
  blockedPatterns: readonly string[] = []
): string[] {
  if (typeof content !== 'string' || !content || !Array.isArray(blockedPatterns) || blockedPatterns.length === 0) {
    return []
  }
  const matched: string[] = []
  for (const rawPattern of blockedPatterns) {
    if (typeof rawPattern !== 'string') continue
    const pattern = rawPattern.trim()
    if (!pattern) continue
    if (content.includes(pattern) && !matched.includes(rawPattern)) {
      matched.push(rawPattern)
    }
  }
  return matched
}

export function extractAddedDiffContent(rawDiff: string): string {
  if (typeof rawDiff !== 'string' || !rawDiff) return ''
  const lines = rawDiff.split('\n')
  const hasDiffMarkers = lines.some(
    line => line.startsWith('diff --git ') || line.startsWith('@@') || line.startsWith('+') || line.startsWith('-')
  )
  if (!hasDiffMarkers) return rawDiff
  return lines
    .filter(line => line.startsWith('+') && !line.startsWith('+++ '))
    .map(line => line.slice(1))
    .join('\n')
}



