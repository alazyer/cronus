import fs from 'node:fs'
import path from 'node:path'
import { isRecord } from './contracts.js'
import { KNOWLEDGE_TOOL, NATIVE_TOOLS } from './session.js'
import type { HostToolAction } from './delivery.js'

export function nativeToolAction(name: string, value: unknown, directory: string): HostToolAction {
  if (name === KNOWLEDGE_TOOL.name || NATIVE_TOOLS.some(tool => tool.name === name)) return { kind: 'cronus' }
  const args = isRecord(value) ? value : {}
  const cwd = typeof args.workdir === 'string' ? path.resolve(directory, args.workdir) : directory
  if (name === 'bash') return {
    kind: 'shell', cwd, ...(typeof args.command === 'string' ? { command: args.command } : {})
  }
  const inputPath = args.path ?? args.filePath ?? args.file_path ?? args.file
  const canonicalDirectory = fs.realpathSync(directory)
  const normalize = (filename: string): string => {
    if (!path.isAbsolute(filename)) return path.resolve(canonicalDirectory, filename)
    if (filename === directory || filename.startsWith(directory + path.sep)) {
      return path.resolve(canonicalDirectory, path.relative(directory, filename))
    }
    return filename
  }
  if (name === 'apply_patch') {
    const patch = args.patch ?? args.patchText ?? args.input
    if (typeof patch !== 'string') return { kind: 'unknown' }
    const paths = [...patch.matchAll(/^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/gm)].map(m => normalize(m[1]!))
    return paths.length > 0 ? { kind: 'write', paths } : { kind: 'unknown' }
  }
  if (['write', 'write_file', 'edit', 'edit_file', 'multiedit', 'create'].includes(name)) {
    return typeof inputPath === 'string' ? { kind: 'write', paths: [normalize(inputPath)] } : { kind: 'unknown' }
  }
  if (['read', 'read_file', 'list', 'ls', 'glob', 'find', 'grep', 'list_directory', 'view'].includes(name)) {
    return {
      kind: 'read', paths: [normalize(typeof inputPath === 'string' ? inputPath : '.')],
      ...(name === 'grep' ? { recursive: true } : {})
    }
  }
  return { kind: 'unknown' }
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
