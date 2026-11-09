import fs from 'node:fs'
import path from 'node:path'

export interface FdeProjectConfig {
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

export const DEFAULT_FDE_CONFIG: Required<Omit<FdeProjectConfig, 'customRules'>> & { customRules: string[] } = {
  name: 'fde-project',
  version: '1.0',
  clientName: 'Enterprise Client',
  stages: ['typecheck', 'test'],
  evidenceDir: '.fde-evidence',
  protectedPaths: [],
  autoRepairMaxRetries: 3,
  llmProvider: 'auto',
  llmModel: 'deepseek-chat',
  customRules: []
}

export interface LoadedConfigResult {
  config: FdeProjectConfig
  loadedFrom?: string
  isDefault: boolean
}

/**
 * Loads FDE configuration from target directory (checks fde.config.json or .fderc.json).
 * Merges loaded config with default values.
 */
export function loadFdeConfig(targetDir: string = process.cwd()): LoadedConfigResult {
  const candidateFiles = ['fde.config.json', '.fderc.json', '.fderc']
  for (const filename of candidateFiles) {
    const fullPath = path.resolve(targetDir, filename)
    if (fs.existsSync(fullPath)) {
      try {
        const raw = fs.readFileSync(fullPath, 'utf-8')
        const parsed = JSON.parse(raw) as FdeProjectConfig
        const merged: FdeProjectConfig = {
          ...DEFAULT_FDE_CONFIG,
          ...parsed,
          name: parsed.name || path.basename(path.resolve(targetDir))
        }
        return {
          config: merged,
          loadedFrom: fullPath,
          isDefault: false
        }
      } catch (err) {
        console.warn(`[FDE Config] Warning: failed to parse ${fullPath}, using defaults: ${String(err)}`)
      }
    }
  }

  return {
    config: {
      ...DEFAULT_FDE_CONFIG,
      name: path.basename(path.resolve(targetDir))
    },
    isDefault: true
  }
}

/**
 * Saves configuration to fde.config.json in target directory.
 */
export function saveFdeConfig(targetDir: string, config: FdeProjectConfig): string {
  const configPath = path.resolve(targetDir, 'fde.config.json')
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2) + '\n', 'utf-8')
  return configPath
}

/**
 * Formats configuration object into human-readable markdown / CLI display.
 */
export function formatConfig(loaded: LoadedConfigResult): string {
  const { config, loadedFrom, isDefault } = loaded
  return [
    `# FDE Project Configuration`,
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
