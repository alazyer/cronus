import fs from 'node:fs'
import path from 'node:path'
import { isRecord } from './contracts.js'
import { KNOWLEDGE_TOOL, NATIVE_TOOLS } from './session.js'
import type { HostToolAction } from './delivery.js'

const SINGLE_PATH_KEYS = ['path', 'filePath', 'file_path', 'file'] as const
const READ_PATH_KEYS = [...SINGLE_PATH_KEYS, 'directory', 'dir'] as const
const SHELL_CWD_KEYS = ['workdir', 'cwd', 'directory', 'dir'] as const
const PATCH_KEYS = ['patch', 'patchText', 'input'] as const
const PATTERN_KEYS = ['pattern', 'patterns', 'glob', 'iglob', 'include', 'name'] as const
const RECURSIVE_READ_TOOLS = new Set(['grep', 'glob', 'find', 'view'])
const WRITE_TOOLS = new Set(['write', 'write_file', 'edit', 'edit_file', 'multiedit', 'create'])
const READ_TOOLS = new Set(['read', 'read_file', 'list', 'ls', 'glob', 'find', 'grep', 'list_directory', 'view'])

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 && !value.includes('\0') ? value : undefined
}

function hasUnsafePathSyntax(value: string): boolean {
  return value.includes('\\') || value.includes('\0') || /^[a-zA-Z]:/.test(value)
}

function collectAliasedPaths(
  source: Record<string, unknown>,
  keys: readonly string[],
  includePathsList: boolean
): { paths: string[]; invalid: boolean } {
  const paths: string[] = []
  for (const key of keys) {
    if (source[key] === undefined) continue
    const value = nonEmptyString(source[key])
    if (!value || hasUnsafePathSyntax(value)) return { paths: [], invalid: true }
    paths.push(value)
  }
  if (includePathsList && source.paths !== undefined) {
    const raw = source.paths
    if (typeof raw === 'string') {
      const value = nonEmptyString(raw)
      if (!value || hasUnsafePathSyntax(value)) return { paths: [], invalid: true }
      paths.push(value)
    } else if (Array.isArray(raw) && raw.length > 0) {
      for (const entry of raw) {
        const value = nonEmptyString(entry)
        if (!value || hasUnsafePathSyntax(value)) return { paths: [], invalid: true }
        paths.push(value)
      }
    } else {
      return { paths: [], invalid: true }
    }
  }
  return { paths, invalid: false }
}

function isUnsafePatternText(value: unknown): boolean {
  if (typeof value !== 'string') return true
  const trimmed = value.trim()
  if (!trimmed || trimmed.includes('\0') || trimmed.includes('\\')) return true
  if (trimmed.includes('..') || /\[[^\]]*\.[^\]]*\]/.test(trimmed)) return true
  return /(^|[{,!])\s*(?:\/|[a-zA-Z]:)/.test(trimmed)
}

function hasUnsafePatterns(args: Record<string, unknown>): boolean {
  for (const key of PATTERN_KEYS) {
    const value = args[key]
    if (value === undefined) continue
    if (key === 'patterns') {
      if (!Array.isArray(value) || value.length === 0 || value.some(isUnsafePatternText)) return true
    } else if (isUnsafePatternText(value)) {
      return true
    }
  }
  return false
}

const PATCH_TARGET_RE = /^\s*\*\*\*\s+(?:Add File|Update File|Delete File|Move to):(.*)$/
const PATCH_META_RE = /^\s*\*\*\*\s+(?:Begin Patch|End Patch|End of File)\s*$/
const SUSPECT_PATCH_DIRECTIVE_RE = /^(?:\s*\*\*\*|(?:---|\+\+\+)\s+\S+|(?:rename|copy)\s+to\s+\S+)/i

export function nativeToolAction(name: string, value: unknown, directory: string): HostToolAction {
  if (name === KNOWLEDGE_TOOL.name || NATIVE_TOOLS.some(tool => tool.name === name)) return { kind: 'cronus' }
  const args = isRecord(value) ? value : {}
  if (name === 'bash') {
    let resolvedCwd: string | undefined
    for (const key of SHELL_CWD_KEYS) {
      if (args[key] === undefined) continue
      const raw = nonEmptyString(args[key])
      if (!raw || hasUnsafePathSyntax(raw)) return { kind: 'unknown' }
      const candidate = path.resolve(directory, raw)
      if (resolvedCwd !== undefined && resolvedCwd !== candidate) return { kind: 'unknown' }
      resolvedCwd = candidate
    }
    const cwd = resolvedCwd ?? directory
    const background = (args.mode !== undefined && args.mode !== 'sync')
      || (args.detach !== undefined && args.detach !== false)
      || (args.run_in_background !== undefined && args.run_in_background !== false)
      || (args.background !== undefined && args.background !== false)
    return {
      kind: 'shell',
      cwd,
      ...(typeof args.command === 'string' ? { command: args.command } : {}),
      ...(background ? { background: true } : {})
    }
  }
  const canonicalDirectory = fs.realpathSync(directory)
  const normalize = (filename: string): string => {
    if (!path.isAbsolute(filename)) return path.resolve(canonicalDirectory, filename)
    if (filename === directory || filename.startsWith(directory + path.sep)) {
      return path.resolve(canonicalDirectory, path.relative(directory, filename))
    }
    return filename
  }
  if (name === 'apply_patch') {
    if (SINGLE_PATH_KEYS.some(key => args[key] !== undefined) || args.paths !== undefined) {
      return { kind: 'unknown' }
    }
    const patches: string[] = []
    for (const key of PATCH_KEYS) {
      if (args[key] === undefined) continue
      const text = nonEmptyString(args[key])
      if (!text) return { kind: 'unknown' }
      patches.push(text)
    }
    if (patches.length === 0) return { kind: 'unknown' }
    const paths: string[] = []
    for (const patch of patches) {
      let foundTarget = false
      for (const rawLine of patch.replace(/\r\n/g, '\n').split('\n')) {
        const line = rawLine.replace(/\r$/, '')
        const targetMatch = PATCH_TARGET_RE.exec(line)
        if (targetMatch) {
          const target = targetMatch[1]!.trim()
          if (!target || hasUnsafePathSyntax(target)) return { kind: 'unknown' }
          paths.push(normalize(target))
          foundTarget = true
          continue
        }
        if (PATCH_META_RE.test(line)) continue
        if (SUSPECT_PATCH_DIRECTIVE_RE.test(line)) return { kind: 'unknown' }
      }
      if (!foundTarget) return { kind: 'unknown' }
    }
    return paths.length > 0 ? { kind: 'write', paths } : { kind: 'unknown' }
  }
  if (WRITE_TOOLS.has(name)) {
    const topLevel = collectAliasedPaths(args, SINGLE_PATH_KEYS, true)
    if (topLevel.invalid) return { kind: 'unknown' }
    const paths = [...topLevel.paths]
    for (const listKey of ['edits', 'files'] as const) {
      const entries = args[listKey]
      if (entries === undefined) continue
      if (!Array.isArray(entries) || entries.length === 0) return { kind: 'unknown' }
      for (const entry of entries) {
        if (!isRecord(entry)) return { kind: 'unknown' }
        const nested = collectAliasedPaths(entry, SINGLE_PATH_KEYS, true)
        if (nested.invalid) return { kind: 'unknown' }
        if (nested.paths.length === 0 && (listKey === 'files' || topLevel.paths.length === 0)) {
          return { kind: 'unknown' }
        }
        paths.push(...nested.paths)
      }
    }
    return paths.length > 0
      ? { kind: 'write', paths: paths.map(normalize) }
      : { kind: 'unknown' }
  }
  if (READ_TOOLS.has(name)) {
    if (hasUnsafePatterns(args)) return { kind: 'unknown' }
    if (args.recursive !== undefined && typeof args.recursive !== 'boolean') return { kind: 'unknown' }
    const collected = collectAliasedPaths(args, READ_PATH_KEYS, true)
    if (collected.invalid) return { kind: 'unknown' }
    const targets = collected.paths.length > 0 ? collected.paths : ['.']
    const recursive = RECURSIVE_READ_TOOLS.has(name) || args.recursive === true
    return {
      kind: 'read',
      paths: targets.map(normalize),
      ...(recursive ? { recursive: true } : {})
    }
  }
  return { kind: 'unknown' }
}

export function nativeTextAvailable(result: unknown): boolean {
  return typeof result === 'string' || (isRecord(result) && (
    typeof result.output === 'string' || (Array.isArray(result.content)
      && result.content.some((part: unknown) => isRecord(part) && part.type === 'text' && typeof part.text === 'string'))
  ))
}

export function nativeText(result: unknown): string {
  if (typeof result === 'string') return result
  if (!isRecord(result)) return 'Native host supplied no text output'
  if (typeof result.output === 'string') return result.output
  if (!Array.isArray(result.content)) return 'Native result recorded'
  return result.content.flatMap((part: unknown) =>
    isRecord(part) && part.type === 'text' && typeof part.text === 'string' ? [part.text] : []
  ).join('\n')
}
