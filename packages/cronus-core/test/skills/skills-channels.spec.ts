import { expect, it } from 'vitest'
import path from 'node:path'
import { channelSkillsRoot, cronusHome, resolveSkillsChannel, SKILLS_CHANNELS } from '../../src/skills-command.js'

it('resolves known channels and fails closed on unknown ones', () => {
  expect(SKILLS_CHANNELS.map(channel => channel.id)).toEqual(['claude-code', 'opencode', 'pi'])
  expect(resolveSkillsChannel('opencode').displayName).toBe('OpenCode')
  expect(() => resolveSkillsChannel('codex')).toThrow(/Unknown skills channel: codex/)
})

it('marks pluginShipsCoreSkills truthfully: false for all built-in channels until a plugin ships core skills', () => {
  const ships = Object.fromEntries(SKILLS_CHANNELS.map(channel => [channel.id, channel.pluginShipsCoreSkills]))
  expect(ships).toEqual({ 'claude-code': false, opencode: false, pi: false })
})

it('joins the default skills root under the user home; non-blank env override wins and blank falls back to home', () => {
  const channel = resolveSkillsChannel('claude-code')
  expect(channelSkillsRoot(channel, {}, '/home/alice')).toBe(path.join('/home/alice', '.claude/skills'))
  expect(channelSkillsRoot(channel, { CRONUS_SKILLS_DIR_CLAUDE_CODE: '/tmp/elsewhere' }, '/home/alice')).toBe('/tmp/elsewhere')
  expect(channelSkillsRoot(channel, { CRONUS_SKILLS_DIR_CLAUDE_CODE: '' }, '/home/alice')).toBe(path.join('/home/alice', '.claude/skills'))
  expect(channelSkillsRoot(channel, { CRONUS_SKILLS_DIR_CLAUDE_CODE: '   ' }, '/home/alice')).toBe(path.join('/home/alice', '.claude/skills'))
  expect(cronusHome({ CRONUS_HOME: '' }, '/home/alice')).toBe(path.join('/home/alice', '.cronus'))
  expect(cronusHome({ CRONUS_HOME: '   ' }, '/home/alice')).toBe(path.join('/home/alice', '.cronus'))
})
