import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { PathProtector } from '@cronus/guard/path-protector'
import { SecretRedactor } from '@cronus/guard/secret-redactor'
import { NativeDeliveryError } from './contracts.js'
import type { NativePolicy } from './contracts.js'

const guardPathProtector = new PathProtector()
const guardSecretRedactor = new SecretRedactor()

export function isGuardProtectedPath(relativePath: string): boolean {
  return guardPathProtector.isProtected(relativePath.replaceAll(path.sep, '/'))
}

export function validCheckDuration(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
    && value >= 0 && value <= Number.MAX_SAFE_INTEGER
}

export function canonicalWorktree(directory: string): string {
  let current = fs.realpathSync(directory)
  while (!fs.existsSync(path.join(current, '.git'))) {
    const parent = path.dirname(current)
    if (parent === current) throw new NativeDeliveryError('INVALID_ROOT', 'Native delivery requires a Git worktree')
    current = parent
  }
  return current
}

export function within(root: string, target: string): boolean {
  return target === root || target.startsWith(root + path.sep)
}

export function scopedPath(root: string, relative: string): string {
  if (path.isAbsolute(relative) || relative.includes('\0')) {
    throw new NativeDeliveryError('INVALID_PATH', `Expected a worktree-relative path: ${relative}`)
  }
  const resolved = path.resolve(root, relative)
  if (!within(root, resolved) || resolved === root) {
    throw new NativeDeliveryError('INVALID_PATH', `Path escapes or covers the entire worktree: ${relative}`)
  }
  let current = root
  for (const segment of path.relative(root, resolved).split(path.sep)) {
    current = path.join(current, segment)
    if (fs.lstatSync(current, { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw new NativeDeliveryError('INVALID_PATH', `Symlinked native-delivery paths are unsupported: ${relative}`)
    }
  }
  return resolved
}

export function productInputPath(root: string, relative: string): string {
  const resolved = scopedPath(root, relative)
  if (path.relative(root, resolved).split(path.sep).some(segment =>
    segment === '.git' || segment === '.cronus-evidence'
  )) {
    throw new NativeDeliveryError('PROTECTED_INPUT', 'Product inputs cannot be Git or Cronus evidence files')
  }
  return resolved
}

export function digest(data: string | Buffer): string {
  return createHash('sha256').update(data).digest('hex')
}

export function fileDigest(filename: string): string {
  return digest(fs.readFileSync(filename))
}

export function validatePaths(root: string, policy: NativePolicy): string {
  const output = scopedPath(root, policy.evidenceDir ?? '.cronus-evidence')
  const control = scopedPath(root, '.cronus-evidence')
  const inputs = [policy.requirements, ...policy.scope, ...policy.checkInputs].map(p => scopedPath(root, p))
  for (const input of inputs) {
    if (within(input, output) || within(output, input) || within(input, control) || within(control, input)) {
      throw new NativeDeliveryError('INVALID_PATH', 'Evidence/control paths must not overlap product inputs')
    }
    if (within(path.join(root, '.git'), input)) throw new NativeDeliveryError('INVALID_PATH', 'Git metadata is not a product input')
  }
  for (const protectedPath of policy.protectedPaths ?? []) scopedPath(root, protectedPath)
  return output
}

export function inputDigest(root: string, policy: NativePolicy): string {
  const hash = createHash('sha256')
  const visited = new Set<string>()
  const executableInputs = policy.checkInputs.map(p => scopedPath(root, p))
  const protectedPaths = ['.git', '.cronus-evidence', '.env', ...(policy.protectedPaths ?? [])]
    .map(p => scopedPath(root, p))
  const visit = (relative: string): void => {
    const filename = scopedPath(root, relative)
    if (visited.has(filename)) return
    visited.add(filename)
    if (protectedPaths.some(p => within(p, filename)) || isGuardProtectedPath(path.relative(root, filename))) {
      throw new NativeDeliveryError('PROTECTED_INPUT', `Input scope contains a protected path: ${relative}`)
    }
    hash.update(JSON.stringify(relative.replaceAll(path.sep, '/')))
    if (!fs.existsSync(filename)) {
      hash.update('absent')
      return
    }
    const stat = fs.lstatSync(filename)
    if (stat.isDirectory()) {
      hash.update('directory')
      for (const name of fs.readdirSync(filename).sort()) visit(path.join(relative, name))
    } else if (stat.isFile()) {
      if (stat.size > 10 * 1024 * 1024) throw new NativeDeliveryError('INPUT_TOO_LARGE', `Input exceeds 10 MiB: ${relative}`)
      hash.update('file').update(fileDigest(filename))
      if (executableInputs.some(p => within(p, filename)) && (stat.mode & 0o111)) {
        hash.update(`executable:${stat.mode & 0o111}`)
      }
    } else {
      throw new NativeDeliveryError('INVALID_INPUT', `Unsupported input: ${relative}`)
    }
  }
  for (const relative of [...new Set([...policy.scope, ...policy.checkInputs])].sort()) visit(relative)
  return hash.digest('hex')
}

export function atomicJSON(filename: string, data: unknown, published?: () => void): void {
  fs.mkdirSync(path.dirname(filename), { recursive: true, mode: 0o700 })
  const temp = `${filename}.${randomUUID()}.tmp`
  const fd = fs.openSync(temp, 'wx', 0o600)
  try {
    fs.writeFileSync(fd, JSON.stringify(data, null, 2) + '\n')
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
  fs.renameSync(temp, filename)
  published?.()
  const directory = fs.openSync(path.dirname(filename), 'r')
  try {
    fs.fsyncSync(directory)
  } finally {
    fs.closeSync(directory)
  }
}

export function readJSON(filename: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(filename, 'utf8')) as unknown
  } catch {
    throw new NativeDeliveryError('INVALID_RECORD', `Cannot read ${filename}: invalid or unreadable JSON record`)
  }
}

export const MAX_CAPTURED_OUTPUT_LENGTH = 64_000

export function baselineOutputFlags(output: string, truncated?: boolean, unavailable?: boolean): {
  outputTruncated: boolean; outputUnavailable: boolean
} {
  return {
    outputTruncated: truncated ?? output.length >= MAX_CAPTURED_OUTPUT_LENGTH,
    outputUnavailable: unavailable
      ?? ['Native shell result recorded', 'Native result recorded', 'Native host supplied no text output'].includes(output)
  }
}

export function redact(output: string): string {
  return guardSecretRedactor.redact(output).text.slice(0, MAX_CAPTURED_OUTPUT_LENGTH)
}
