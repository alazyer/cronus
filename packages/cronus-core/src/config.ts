import fs from 'node:fs'
import path from 'node:path'

export interface CronusProjectConfig {
  name?: string
  version?: string
  clientName?: string
  stages?: ('typecheck' | 'lint' | 'test')[]
  evidenceDir?: string
  protectedPaths?: string[]
  autoRepairMaxRetries?: number
  llmProvider?: string
  llmModel?: string
  customRules?: string[]
}

export const DEFAULT_CRONUS_CONFIG: Required<Omit<CronusProjectConfig, 'customRules'>> & { customRules: string[] } = {
  name: 'cronus-project',
  version: '1.0',
  clientName: 'Enterprise Client',
  stages: ['typecheck', 'test'],
  evidenceDir: '.cronus-evidence',
  protectedPaths: [],
  autoRepairMaxRetries: 3,
  llmProvider: 'auto',
  llmModel: 'deepseek-chat',
  customRules: []
}

export interface LoadedConfigResult {
  config: CronusProjectConfig
  loadedFrom?: string
  isDefault: boolean
}

/**
 * Loads Cronus configuration from target directory (checks cronus.config.json or .cronusrc.json).
 * Merges loaded config with default values.
 */
export function loadCronusConfig(targetDir: string = process.cwd()): LoadedConfigResult {
  const candidateFiles = ['cronus.config.json', '.cronusrc.json', '.cronusrc']
  for (const filename of candidateFiles) {
    const fullPath = path.resolve(targetDir, filename)
    if (fs.existsSync(fullPath)) {
      try {
        const raw = fs.readFileSync(fullPath, 'utf-8')
        const parsed = JSON.parse(raw) as CronusProjectConfig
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
        console.warn(`[Cronus Config] Warning: failed to parse ${fullPath}, using defaults: ${String(err)}`)
      }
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
