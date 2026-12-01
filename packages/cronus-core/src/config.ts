import fs from 'node:fs'
import path from 'node:path'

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
  autoRepairMaxRetries?: number
  llmProvider?: string
  llmModel?: string
  customRules?: string[]
  review?: ReviewConfig
}

export const DEFAULT_CRONUS_CONFIG: Required<Omit<CronusProjectConfig, 'customRules'>> & { customRules: string[] } = {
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

export function getCronusConfigPath(targetDir: string = process.cwd()): string | undefined {
  const candidateFiles = ['cronus.config.json', '.cronusrc.json', '.cronusrc']
  for (const filename of candidateFiles) {
    const fullPath = path.resolve(targetDir, filename)
    if (fs.existsSync(fullPath)) return fullPath
  }
  return undefined
}

/**
 * Loads Cronus configuration from target directory (checks cronus.config.json or .cronusrc.json).
 * Merges loaded config with default values.
 */
export function loadCronusConfig(targetDir: string = process.cwd()): LoadedConfigResult {
  const fullPath = getCronusConfigPath(targetDir)
  if (fullPath) {
    try {
      const raw = fs.readFileSync(fullPath, 'utf-8')
      const parsed = JSON.parse(raw) as CronusProjectConfig
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Configuration must be a JSON object')
      }
      if (Object.hasOwn(parsed, 'level')) assertAutonomyLevel(parsed.level)
      if (Object.hasOwn(parsed, 'stages') && (
        !Array.isArray(parsed.stages) ||
        parsed.stages.some(stage => !['typecheck', 'lint', 'test'].includes(stage))
      )) {
        throw new Error('Verification stages must contain only typecheck, lint, or test')
      }
      const merged: CronusProjectConfig = {
        ...DEFAULT_CRONUS_CONFIG,
        ...parsed,
        name: parsed.name || path.basename(path.resolve(targetDir))
      }
      return {
        config: merged,
        loadedFrom: fullPath,
        isDefault: false
      }
    } catch (err) {
      throw new Error(`[Cronus Config] Invalid configuration in ${fullPath}: ${String(err)}`, { cause: err })
    }
  }

  return {
    config: {
      ...DEFAULT_CRONUS_CONFIG,
      name: path.basename(path.resolve(targetDir))
    },
    isDefault: true
  }
}

/**
 * Saves configuration to cronus.config.json in target directory.
 */
export function saveCronusConfig(targetDir: string, config: CronusProjectConfig): string {
  const configPath = path.resolve(targetDir, 'cronus.config.json')
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2) + '\n', 'utf-8')
  return configPath
}

/**
 * Formats configuration object into human-readable markdown / CLI display.
 */
export function formatConfig(loaded: LoadedConfigResult): string {
  const { config, loadedFrom, isDefault } = loaded
  return [
    `# Cronus Project Configuration`,
    `\n**Config Source:** ${isDefault ? 'Defaults (no file found)' : loadedFrom}`,
    `\n| Setting | Value |`,
    `| :--- | :--- |`,
    `| Project Name | \`${config.name}\` |`,
    `| Config Version | \`${config.version}\` |`,
    `| Client Name | \`${config.clientName}\` |`,
    `| Verification Stages | \`${config.stages?.join(', ')}\` |`,
    `| Evidence Directory | \`${config.evidenceDir}\` |`,
    `| Auto-Repair Max Retries | \`${config.autoRepairMaxRetries}\` |`,
    `| LLM Provider | \`${config.llmProvider}\` |`,
    `| LLM Model | \`${config.llmModel}\` |`,
    `| Protected Paths | \`${config.protectedPaths?.length ? config.protectedPaths.join(', ') : 'None'}\` |`
  ].join('\n')
}

export function hasCustomConfig(targetDir: string = process.cwd()): boolean {
  return getCronusConfigPath(targetDir) !== null
}

