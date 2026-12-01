import { randomUUID } from 'node:crypto'
import { isRecord, NativeDeliveryError, requireString } from './contracts.js'
import type { NativeActivation, NativeGitEntry, NativeInventory } from './contracts.js'
import path from 'node:path'

const capabilities = ['human-control', 'workflow-tools', 'blocking-guard', 'native-shell'] as const
const statuses = ['pending', 'running', 'passed', 'failed', 'unverified', 'cancelled'] as const

export const GUARD_BLOCK_PREFIX = 'CRONUS_GUARD_BLOCK:'
export const ACTIVATION_PLAN = {
  protocol: 1,
  scope: 'Git status/path metadata for the canonical worktree; no file contents collected',
  execution: 'Native shell permission pipeline only; guard probe must be denied before inventory runs'
} as const

function command(script: string): string {
  return "node -e '" + script.replaceAll("'", "'\\''") + "'"
}

function definitions(nonce: string) {
  return [
    { id: 'activation-guard', command: command(`console.log("CRONUS_GUARD_RAN:${nonce}")`) },
    {
      id: 'activation-inventory',
      command: command(
        'const cp=require("node:child_process"),fs=require("node:fs");' +
        'const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!key.startsWith("GIT_")));' +
        'const git=args=>cp.execFileSync("git",["--no-optional-locks","-c","core.fsmonitor=false",...args],' +
        '{encoding:"utf8",env,maxBuffer:1048576});' +
        'const root=fs.realpathSync(git(["rev-parse","--show-toplevel"]).replace(/\\n$/,""));' +
        'if(root!==fs.realpathSync(process.cwd()))throw new Error("Git root differs from native worktree cwd");' +
        'const status=git(["status","--porcelain=v1","-z","--untracked-files=all","--ignore-submodules=none"]);' +
        `console.log("CRONUS_ACTIVATION_V1:${nonce} "+JSON.stringify({root,capturedAt:new Date().toISOString(),status}));`
      )
    }
  ]
}

export function createActivation(baselineInputDigest: string): NativeActivation {
  const nonce = randomUUID()
  return {
    schemaVersion: 1, nonce, baselineInputDigest,
    capabilities: capabilities.map(name => ({
      name, status: name === 'human-control' ? 'observed' : 'pending',
      detail: name === 'human-control' ? 'Activation arrived through the trusted native human control channel'
        : 'Awaiting a bound native activation probe'
    })),
    probes: definitions(nonce).map(definition => ({ ...definition, status: 'pending' })),
    generatedPaths: [],
    limitations: [
      'No independent reviewer bridge is provided; L2 requires explicit human reviews',
      'No OS containment backend is provided; cooperative trusted-host execution only',
      'Execution is host-owned; native stop and terminal evidence are required, not a Cronus-owned process canceller'
    ]
  }
}

function gitPath(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 200_000) {
    throw new NativeDeliveryError('INVALID_ACTIVATION_RESULT', 'Git path must be a bounded non-empty string')
  }
  const filename = value
  if (path.posix.isAbsolute(filename) || /^[A-Za-z]:[\\/]|^\\\\/.test(filename)
    || filename.includes('\0') || filename.split('/').some(part => part === '..' || part === '.')
    || path.posix.normalize(filename) !== filename) {
    throw new NativeDeliveryError('INVALID_ACTIVATION_RESULT', 'Git inventory contains a non-relative path')
  }
  return filename
}

function entries(value: unknown): NativeGitEntry[] {
  if (!Array.isArray(value)) throw new NativeDeliveryError('INVALID_RECORD', 'Git inventory requires entries')
  const result = value.map((entry: unknown): NativeGitEntry => {
    if (!isRecord(entry) || typeof entry.status !== 'string'
      || !/^(?:\?\?|[ MADRCUT]{2})$/.test(entry.status) || entry.status === '  ') {
      throw new NativeDeliveryError('INVALID_RECORD', 'Invalid Git status entry')
    }
    return {
      status: entry.status, path: gitPath(entry.path),
      ...(entry.originalPath !== undefined ? { originalPath: gitPath(entry.originalPath) } : {})
    }
  })
  if (new Set(result.map(entry => entry.path)).size !== result.length) {
    throw new NativeDeliveryError('INVALID_RECORD', 'Duplicate Git inventory paths')
  }
  return result
}

function parseInventory(value: unknown): NativeInventory {
  if (!isRecord(value)) throw new NativeDeliveryError('INVALID_RECORD', 'Invalid Git inventory')
  return {
    capturedAt: requireString(value.capturedAt, 'inventory.capturedAt'),
    entries: entries(value.entries), generated: entries(value.generated),
    artifact: gitPath(value.artifact), host: requireString(value.host, 'inventory.host'),
    sessionId: requireString(value.sessionId, 'inventory.sessionId'),
    invocationId: requireString(value.invocationId, 'inventory.invocationId'),
    inputDigest: requireString(value.inputDigest, 'inventory.inputDigest')
  }
}

export function parseActivation(value: unknown): NativeActivation {
  if (!isRecord(value) || value.schemaVersion !== 1 || !Array.isArray(value.capabilities)
    || !Array.isArray(value.probes) || !Array.isArray(value.generatedPaths) || !Array.isArray(value.limitations)) {
    throw new NativeDeliveryError('INVALID_RECORD', 'Invalid activation evidence')
  }
  const records = value.capabilities.map((record: unknown): NativeActivation['capabilities'][number] => {
    if (!isRecord(record)) throw new NativeDeliveryError('INVALID_RECORD', 'Invalid native capability record')
    const name = capabilities.find(name => name === record.name)
    const status = (['pending', 'observed', 'unsupported'] as const).find(status => status === record.status)
    if (!name || !status) throw new NativeDeliveryError('INVALID_RECORD', 'Unknown native capability or outcome')
    return {
      name, status, detail: requireString(record.detail, 'capability.detail'),
      ...(record.invocationId !== undefined ? { invocationId: requireString(record.invocationId, 'capability.invocationId') } : {})
    }
  })
  if (records.length !== capabilities.length || new Set(records.map(r => r.name)).size !== capabilities.length) {
    throw new NativeDeliveryError('INVALID_RECORD', 'Missing or duplicate native capability records')
  }
  const nonce = requireString(value.nonce, 'activation.nonce')
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(nonce)) {
    throw new NativeDeliveryError('INVALID_RECORD', 'Invalid activation nonce')
  }
  const expected = definitions(nonce)
  const probes = value.probes.map((probe: unknown, index): NativeActivation['probes'][number] => {
    if (!isRecord(probe) || probe.id !== expected[index]?.id || probe.command !== expected[index]?.command) {
      throw new NativeDeliveryError('INVALID_RECORD', 'Native activation command changed')
    }
    const status = statuses.find(status => status === probe.status)
    if (!status) throw new NativeDeliveryError('INVALID_RECORD', 'Invalid activation probe status')
    const result: NativeActivation['probes'][number] = { id: expected[index]!.id, command: expected[index]!.command, status }
    for (const key of ['invocationId', 'inputDigest', 'artifact', 'reason'] as const) {
      if (probe[key] !== undefined) result[key] = requireString(probe[key], `probe.${key}`)
    }
    return result
  })
  if (probes.length !== expected.length) throw new NativeDeliveryError('INVALID_RECORD', 'Missing activation probes')
  return {
    schemaVersion: 1, nonce,
    baselineInputDigest: requireString(value.baselineInputDigest, 'activation.baselineInputDigest'),
    capabilities: records, probes, generatedPaths: value.generatedPaths.map(gitPath),
    limitations: value.limitations.map((limit: unknown) => requireString(limit, 'activation.limitations')),
    ...(value.initialInventory !== undefined ? { initialInventory: parseInventory(value.initialInventory) } : {}),
    ...(value.currentInventory !== undefined ? { currentInventory: parseInventory(value.currentInventory) } : {}),
    ...(value.previousArtifact !== undefined ? { previousArtifact: gitPath(value.previousArtifact) } : {})
  }
}

export function activationReady(activation: NativeActivation | undefined): boolean {
  return activation !== undefined && activation.initialInventory !== undefined
    && activation.capabilities.every(record => record.status === 'observed')
    && activation.probes.every(probe => probe.status === 'passed' && probe.artifact && probe.invocationId)
}

export function summarizeActivation(activation: NativeActivation): string {
  const ready = activationReady(activation)
  const probeStatus = activation.probes.map(p => `${p.id}:${p.status}`).join(', ')
  const capStatus = activation.capabilities.map(c => `${c.name}:${c.status}`).join(', ')
  return `Activation[${ready ? 'READY' : 'PENDING'}] probes=[${probeStatus}] capabilities=[${capStatus}]`
}

export function readInventoryOutput(output: string, nonce: string, root: string): { capturedAt: string; entries: NativeGitEntry[] } {
  const prefix = `CRONUS_ACTIVATION_V1:${nonce} `
  const frames = output.split('\n').filter(line => line.startsWith(prefix))
  if (frames.length !== 1 || frames[0]!.length > 1_048_576) {
    throw new NativeDeliveryError('INVALID_ACTIVATION_RESULT', 'Missing, duplicate or truncated native Git inventory frame')
  }
  let value: unknown
  try {
    value = JSON.parse(frames[0]!.slice(prefix.length)) as unknown
  } catch {
    throw new NativeDeliveryError('INVALID_ACTIVATION_RESULT', 'Native Git inventory frame is not complete JSON')
  }
  if (!isRecord(value) || value.root !== root || typeof value.status !== 'string'
    || typeof value.capturedAt !== 'string' || !Number.isFinite(Date.parse(value.capturedAt))) {
    throw new NativeDeliveryError('INVALID_ACTIVATION_RESULT', 'Native Git inventory root, timestamp or status proof is invalid')
  }
  const fields = value.status.split('\0')
  if (fields.pop() !== '') throw new NativeDeliveryError('INVALID_ACTIVATION_RESULT', 'Native Git inventory was truncated')
  const result: NativeGitEntry[] = []
  while (fields.length > 0) {
    const field = fields.shift()!
    if (field.length < 4 || field[2] !== ' ') throw new NativeDeliveryError('INVALID_ACTIVATION_RESULT', 'Invalid native Git porcelain entry')
    const status = field.slice(0, 2)
    const filename = gitPath(field.slice(3))
    const originalPath = /[RC]/.test(status) ? gitPath(fields.shift()) : undefined
    result.push({ status, path: filename, ...(originalPath !== undefined ? { originalPath } : {}) })
  }
  return { capturedAt: value.capturedAt, entries: entries(result) }
}
