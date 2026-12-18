import fs from 'node:fs'
import path from 'node:path'
import { parseNativeStartPolicy } from './native/contracts.js'

export const SETUP_HELP = `cronus setup validate [options]
  Validate Cronus native configuration in the current worktree:
  - cronus.native.json: required; missing or invalid fails the check
  --json                  Emit machine-readable JSON
The CLI verdict is deterministic; agents must rely on it instead of judging
configuration files themselves.`

export class SetupCommandError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'SetupCommandError'
    this.code = code
  }
}

export interface SetupContext {
  root?: string
}

export interface SetupFileCheck {
  file: string
  status: 'valid' | 'invalid' | 'absent'
  error?: string
}

export interface SetupValidateResult {
  ok: boolean
  action: 'validate'
  root: string
  files: SetupFileCheck[]
}

interface ParsedCommand {
  sub: 'validate'
  json: boolean
}

export function parseSetupCommand(args: string[]): ParsedCommand {
  const sub = args[0]
  if (sub !== 'validate') {
    throw new SetupCommandError('USAGE', `Expected validate\n${SETUP_HELP}`)
  }
  const parsed: ParsedCommand = { sub, json: false }
  for (let i = 1; i < args.length; i++) {
    const arg = args[i]!
    if (arg === '--json') parsed.json = true
    else throw new SetupCommandError('USAGE', `Unknown option: ${arg}\n${SETUP_HELP}`)
  }
  return parsed
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function checkNative(root: string): SetupFileCheck {
  const file = 'cronus.native.json'
  const fullPath = path.join(root, file)
  if (!fs.existsSync(fullPath)) {
    return {
      file,
      status: 'absent',
      error: 'No cronus.native.json found; Cronus requires a native policy file'
    }
  }
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(fullPath, 'utf8'))
    parseNativeStartPolicy(parsed)
    return { file, status: 'valid' }
  } catch (error) {
    return { file, status: 'invalid', error: errorMessage(error) }
  }
}

export function setupValidate(context: SetupContext = {}): SetupValidateResult {
  const root = path.resolve(context.root ?? process.cwd())
  const nativePolicy = checkNative(root)
  const files = [nativePolicy]
  const ok = nativePolicy.status === 'valid'
  return { ok, action: 'validate', root, files }
}

function formatValidate(result: SetupValidateResult): string {
  const lines = [`Cronus setup validation (${result.root})`]
  for (const file of result.files) {
    const mark = file.status === 'valid' ? '✓' : file.status === 'invalid' ? '✗' : '-'
    lines.push(`  ${mark} ${file.file} [${file.status}]${file.error ? `: ${file.error}` : ''}`)
  }
  lines.push(result.ok
    ? 'Setup valid'
    : 'Setup invalid: fix the reported files and re-run cronus setup validate')
  return lines.join('\n')
}

export function runSetupCommand(args: string[], context: SetupContext = {}): { ok: boolean; output: string } {
  try {
    const parsed = parseSetupCommand(args)
    const result = setupValidate(context)
    return { ok: result.ok, output: parsed.json ? JSON.stringify(result, null, 2) : formatValidate(result) }
  } catch (error) {
    if (error instanceof SetupCommandError) {
      return { ok: false, output: `✗ ${error.message}` }
    }
    throw error
  }
}
