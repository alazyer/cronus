import os from 'node:os'
import path from 'node:path'

export interface SkillsChannel {
  id: string
  displayName: string
  /** Skills root relative to the user's home directory. */
  homeSkillsRoot: string
  /** Environment variable overriding the skills root (tests, custom homes). */
  envVar: string
  /** Whether Cronus ships a native plugin for this host (core skills ride the plugin there). */
  pluginCapable: boolean
}

export const SKILLS_CHANNELS: readonly SkillsChannel[] = [
  { id: 'claude-code', displayName: 'Claude Code', homeSkillsRoot: '.claude/skills', envVar: 'CRONUS_SKILLS_DIR_CLAUDE_CODE', pluginCapable: false },
  { id: 'opencode', displayName: 'OpenCode', homeSkillsRoot: '.config/opencode/skill', envVar: 'CRONUS_SKILLS_DIR_OPENCODE', pluginCapable: true },
  { id: 'pi', displayName: 'Pi', homeSkillsRoot: '.pi/agent/skills', envVar: 'CRONUS_SKILLS_DIR_PI', pluginCapable: true }
]

export function resolveSkillsChannel(id: string): SkillsChannel {
  const channel = SKILLS_CHANNELS.find(candidate => candidate.id === id)
  if (!channel) {
    throw new Error(`Unknown skills channel: ${id}. Known channels: ${SKILLS_CHANNELS.map(entry => entry.id).join(', ')}`)
  }
  return channel
}

export function channelSkillsRoot(
  channel: SkillsChannel,
  env: NodeJS.ProcessEnv = process.env,
  home = os.homedir()
): string {
  return path.resolve(env[channel.envVar] ?? path.join(home, channel.homeSkillsRoot))
}
