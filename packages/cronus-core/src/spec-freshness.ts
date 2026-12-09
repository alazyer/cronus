import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { resolveSafeDirectory } from '@cronus/evidence'
import { CronusKernelContext } from './kernel.js'

const MAX_SPEC_FILE_BYTES = 2 * 1024 * 1024
const MAX_SPEC_TOTAL_BYTES = 16 * 1024 * 1024
const MAX_DOCS_ENTRIES = 4096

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
    const evDir = path.join(fingerprint.targetDir, '.cronus-evidence')
    try {
      fs.mkdirSync(evDir, { recursive: true })
      const archive = path.join(evDir, 'spec-baselines')
      fs.mkdirSync(archive, { recursive: true })
      const archivedPath = path.join(archive, `${fingerprint.combinedHash}.json`)
      const content = JSON.stringify(fingerprint, null, 2) + '\n'
      if (!fs.existsSync(archivedPath)) fs.writeFileSync(archivedPath, content, { flag: 'wx' })
      fs.writeFileSync(path.join(evDir, 'spec-fingerprint.json'), content, 'utf-8')
    } catch (err) {
      throw new Error(`[Cronus Spec Freshness] Cannot save requirement baseline: ${String(err)}`, { cause: err })
    }
    return fingerprint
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
