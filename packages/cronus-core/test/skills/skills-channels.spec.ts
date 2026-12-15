import { expect, it } from 'vitest'
import path from 'node:path'
import { channelSkillsRoot, resolveSkillsChannel, SKILLS_CHANNELS } from '../../src/skills-channels.js'

it('resolves known channels and fails closed on unknown ones', () => {
  expect(SKILLS_CHANNELS.map(channel => channel.id)).toEqual(['claude-code', 'opencode', 'pi'])
  expect(resolveSkillsChannel('opencode').displayName).toBe('OpenCode')
  expect(() => resolveSkillsChannel('codex')).toThrow(/Unknown skills channel: codex/)
})

it('marks plugin-capable channels: opencode and pi yes, claude-code no', () => {
  const capable = Object.fromEntries(SKILLS_CHANNELS.map(channel => [channel.id, channel.pluginCapable]))
  expect(capable).toEqual({ 'claude-code': false, opencode: true, pi: true })
})

it('joins the default skills root under the user home; the env override wins', () => {
  const channel = resolveSkillsChannel('claude-code')
  expect(channelSkillsRoot(channel, {}, '/home/alice')).toBe(path.join('/home/alice', '.claude/skills'))
  expect(channelSkillsRoot(channel, { CRONUS_SKILLS_DIR_CLAUDE_CODE: '/tmp/elsewhere' }, '/home/alice')).toBe('/tmp/elsewhere')
})
