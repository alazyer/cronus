import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { resolveSafeDirectory, writeFileAtomically } from '@cronus/evidence'
import { CronusKernelContext } from './kernel.js'
import { loadCronusConfig } from './config.js'

const MAX_SPEC_FILE_BYTES = 2 * 1024 * 1024
const MAX_SPEC_TOTAL_BYTES = 16 * 1024 * 1024
const MAX_DOCS_ENTRIES = 4096
const MAX_BASELINE_BYTES = 2 * 1024 * 1024

export interface SpecFingerprint {
  timestamp: string
  goal: string
  targetDir: string
  specFilesHash: Record<string, string>
  astTopologyHash: string
  routesCount: number
  typesCount: number
  /** Requirement inputs and goal only; implementation topology is separate. */
  combinedHash: string
}

export interface FreshnessVerificationResult {
  fresh: boolean
  baselineHash: string
  currentHash: string
  driftedFiles: string[]
  topologyDrifted: boolean
  summary: string
}

export class SpecFreshnessEngine {
  constructor(private ctx: CronusKernelContext) {}

  /**
   * Identifies candidate specification files in target workspace (AGENTS.md, README.md, docs, config).
   */
  private findCandidateSpecFiles(targetDir: string): string[] {
    const candidates = [
      'AGENTS.md',
      'CLAUDE.md',
      'README.md',
      'cronus.config.json',
      '.cronusrc.json',
      '.cronusrc'
    ]

    const found: string[] = []
    for (const rel of candidates) {
      const full = path.join(targetDir, rel)
      const stat = fs.lstatSync(full, { throwIfNoEntry: false })
      if (stat) {
        if (!stat.isFile()) throw new Error(`[Cronus Spec Freshness] Required input must be a regular non-symlink file: ${rel}`)
        found.push(rel)
      }
    }

    const docsDir = path.join(targetDir, 'docs')
    const docsStat = fs.lstatSync(docsDir, { throwIfNoEntry: false })
    if (docsStat) {
      if (!docsStat.isDirectory()) throw new Error('[Cronus Spec Freshness] docs must be a non-symlink directory')
      const pending = ['docs']
      let entries = 0
      while (pending.length > 0) {
        const relativeDir = pending.pop()!
        const dir = fs.opendirSync(resolveSafeDirectory(path.join(targetDir, relativeDir) + path.sep))
        try {
          for (let entry = dir.readSync(); entry !== null; entry = dir.readSync()) {
            if (++entries > MAX_DOCS_ENTRIES) throw new Error(`[Cronus Spec Freshness] Exceeds ${MAX_DOCS_ENTRIES} docs entry limit`)
            const rel = path.join(relativeDir, entry.name)
            if (entry.isSymbolicLink()) throw new Error(`[Cronus Spec Freshness] Symlinked docs inputs are unsupported: ${rel}`)
            if (entry.isDirectory()) pending.push(rel)
            else if (entry.name.endsWith('.md') || entry.name.endsWith('.txt')) {
              if (!entry.isFile()) throw new Error(`[Cronus Spec Freshness] Required input must be a regular file: ${rel}`)
              found.push(rel)
            }
          }
        } finally {
          dir.closeSync()
        }
      }
    }

    return found.sort()
  }

  /**
   * Computes sha256 checksum of a file.
   */
  private hashFile(filePath: string, budget: { bytes: number }): string {
    let fd: number | undefined
    try {
      resolveSafeDirectory(path.dirname(filePath) + path.sep)
      if (!fs.lstatSync(filePath).isFile()) throw new Error('Required input must be a regular non-symlink file')
      fd = fs.openSync(filePath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK)
      const stat = fs.fstatSync(fd)
      if (!stat.isFile()) throw new Error('Required input must be a regular file')
      if (stat.size > MAX_SPEC_FILE_BYTES) throw new Error(`Required input exceeds ${MAX_SPEC_FILE_BYTES} bytes limit`)
      if (budget.bytes + stat.size > MAX_SPEC_TOTAL_BYTES) throw new Error(`Exceeds ${MAX_SPEC_TOTAL_BYTES} total input bytes limit`)
      const hash = crypto.createHash('sha256')
      const buffer = Buffer.alloc(64 * 1024)
      let bytes = 0
      for (;;) {
        const read = fs.readSync(fd, buffer, 0, buffer.length, null)
        if (read === 0) break
        bytes += read
        budget.bytes += read
        if (bytes > MAX_SPEC_FILE_BYTES) throw new Error(`Required input exceeds ${MAX_SPEC_FILE_BYTES} bytes limit`)
        if (budget.bytes > MAX_SPEC_TOTAL_BYTES) throw new Error(`Exceeds ${MAX_SPEC_TOTAL_BYTES} total input bytes limit`)
        hash.update(buffer.subarray(0, read))
      }
      return hash.digest('hex')
    } catch (err) {
      throw new Error(`[Cronus Spec Freshness] Cannot read required input ${filePath}: ${String(err)}`, { cause: err })
    } finally {
      if (fd !== undefined) fs.closeSync(fd)
    }
  }

  /**
   * Captures full specification & AST topology fingerprint of target workspace.
   */
  captureFingerprint(targetDir: string = process.cwd(), goal: string = 'Current Task'): SpecFingerprint {
    const fingerprint = this.computeFingerprint(targetDir, goal)
    try {
      const content = JSON.stringify(fingerprint, null, 2) + '\n'
      if (Buffer.byteLength(content, 'utf8') > MAX_BASELINE_BYTES) throw new Error('Requirement baseline exceeds bytes limit')
      const { config } = loadCronusConfig(fingerprint.targetDir)
      const evDir = resolveSafeDirectory(path.resolve(fingerprint.targetDir, config.evidenceDir ?? '.cronus-evidence') + path.sep, true)
      const archive = resolveSafeDirectory(path.join(evDir, 'spec-baselines') + path.sep, true)
      const filename = `${fingerprint.combinedHash}.json`
      try {
        writeFileAtomically(archive, filename, content, { replace: false, mode: 0o600 })
      } catch (err) {
        if (!(typeof err === 'object' && err !== null && 'code' in err && err.code === 'EEXIST')) throw err
        this.validateArchive(path.join(archive, filename), fingerprint)
      }
      writeFileAtomically(evDir, 'spec-fingerprint.json', content, { mode: 0o600 })
    } catch (err) {
      throw new Error(`[Cronus Spec Freshness] Cannot save requirement baseline: ${String(err)}`, { cause: err })
    }
    return fingerprint
  }

  private validateArchive(filePath: string, fingerprint: SpecFingerprint): void {
    let fd: number | undefined
    try {
      resolveSafeDirectory(path.dirname(filePath) + path.sep)
      fd = fs.openSync(filePath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK)
      const stat = fs.fstatSync(fd)
      if (!stat.isFile() || stat.size > MAX_BASELINE_BYTES) throw new Error('Requirement archive must be a bounded regular file')
      const buffer = Buffer.alloc(MAX_BASELINE_BYTES + 1)
      let bytes = 0
      while (bytes < buffer.length) {
        const read = fs.readSync(fd, buffer, bytes, buffer.length - bytes, null)
        if (read === 0) break
        bytes += read
      }
      if (bytes > MAX_BASELINE_BYTES) throw new Error('Requirement archive exceeds bytes limit')
      const saved: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, bytes)))
      if (typeof saved !== 'object' || saved === null || Array.isArray(saved) ||
          !('goal' in saved) || saved.goal !== fingerprint.goal ||
          !('targetDir' in saved) || saved.targetDir !== fingerprint.targetDir ||
          !('combinedHash' in saved) || saved.combinedHash !== fingerprint.combinedHash ||
          !('timestamp' in saved) || typeof saved.timestamp !== 'string' || !Number.isFinite(Date.parse(saved.timestamp)) ||
          !('astTopologyHash' in saved) || typeof saved.astTopologyHash !== 'string' || !/^[a-f0-9]{64}$/.test(saved.astTopologyHash) ||
          !('routesCount' in saved) || typeof saved.routesCount !== 'number' || !Number.isInteger(saved.routesCount) || saved.routesCount < 0 ||
          !('typesCount' in saved) || typeof saved.typesCount !== 'number' || !Number.isInteger(saved.typesCount) || saved.typesCount < 0 ||
          !('specFilesHash' in saved) || typeof saved.specFilesHash !== 'object' || saved.specFilesHash === null || Array.isArray(saved.specFilesHash) ||
          JSON.stringify(Object.entries(saved.specFilesHash).sort(([a], [b]) => a.localeCompare(b))) !==
            JSON.stringify(Object.entries(fingerprint.specFilesHash).sort(([a], [b]) => a.localeCompare(b)))) {
        throw new Error('Requirement archive is invalid or belongs to a different baseline')
      }
      if ((stat.mode & 0o077) !== 0) {
        if (stat.nlink !== 1) throw new Error('Cannot make a hardlinked requirement archive private')
        fs.fchmodSync(fd, 0o600)
      }
    } finally {
      if (fd !== undefined) fs.closeSync(fd)
    }
  }

  private computeFingerprint(targetDir: string, goal: string): SpecFingerprint {
    if (typeof targetDir !== 'string' || !targetDir.trim() || targetDir.includes('\0')) {
      throw new Error('[Cronus Spec Freshness] Target directory must be a non-empty path')
    }
    const resolvedDir = path.resolve(targetDir)
    // The trailing separator preserves spaces in directory names through the helper's trim.
    resolveSafeDirectory(resolvedDir + path.sep)
    const specFiles = this.findCandidateSpecFiles(resolvedDir)
    const specFilesHash: Record<string, string> = {}
    const budget = { bytes: 0 }

    for (const rel of specFiles) {
      specFilesHash[rel] = this.hashFile(path.join(resolvedDir, rel), budget)
    }

    const intel = this.ctx.intel.scanDirectory(resolvedDir)
    const routesSig = intel.routes.map(r => `${r.method}:${r.path}`).sort().join('|')
    const typesSig = intel.types.map(t => t.name).sort().join('|')
    const astTopologyHash = crypto.createHash('sha256').update(`${routesSig}#${typesSig}`).digest('hex')

    const combinedHasher = crypto.createHash('sha256')
    combinedHasher.update(goal)
    for (const [k, v] of Object.entries(specFilesHash).sort(([a], [b]) => a.localeCompare(b))) {
      combinedHasher.update(`${k}=${v}`)
    }
    const combinedHash = combinedHasher.digest('hex')

    const fingerprint: SpecFingerprint = {
      timestamp: new Date().toISOString(),
      goal,
      targetDir: resolvedDir,
      specFilesHash,
      astTopologyHash,
      routesCount: intel.routes.length,
      typesCount: intel.types.length,
      combinedHash
    }

    return fingerprint
  }

  /**
   * Verifies current workspace specification against baseline fingerprint.
   * Detects requirement drift and AST structural topology changes.
   */
  verifyFreshness(targetDir: string = process.cwd(), baseline: SpecFingerprint): FreshnessVerificationResult {
    if (path.resolve(targetDir) !== baseline.targetDir) {
      throw new Error('[Cronus Spec Freshness] Requirement baseline belongs to a different target directory')
    }
    const current = this.computeFingerprint(targetDir, baseline.goal)
    const driftedFiles: string[] = []

    // Check spec file changes
    const allKeys = Array.from(new Set([...Object.keys(baseline.specFilesHash), ...Object.keys(current.specFilesHash)]))
    for (const k of allKeys) {
      const baseHash = baseline.specFilesHash[k]
      const currHash = current.specFilesHash[k]
      if (baseHash !== currHash) {
        driftedFiles.push(k)
      }
    }

    const topologyDrifted = baseline.astTopologyHash !== current.astTopologyHash
    const fresh = driftedFiles.length === 0

    const summaryParts: string[] = []
    if (fresh) {
      summaryParts.push(`✅ Requirement baseline matches (Fresh, Hash: ${current.combinedHash.slice(0, 8)})`)
    } else {
      if (driftedFiles.length > 0) {
        summaryParts.push(`⚠️  Drift detected in ${driftedFiles.length} specification file(s): ${driftedFiles.join(', ')}`)
      }
    }
    if (topologyDrifted) {
      summaryParts.push(`AST implementation topology changed (Routes: ${baseline.routesCount} ➔ ${current.routesCount}, Types: ${baseline.typesCount} ➔ ${current.typesCount}); requirement baseline unchanged by topology.`)
    }

    return {
      fresh,
      baselineHash: baseline.combinedHash,
      currentHash: current.combinedHash,
      driftedFiles,
      topologyDrifted,
      summary: summaryParts.join('\n')
    }
  }

  isTargetFresh(targetDir: string = process.cwd(), baseline: SpecFingerprint): boolean {
    return this.verifyFreshness(targetDir, baseline).fresh
  }
}
