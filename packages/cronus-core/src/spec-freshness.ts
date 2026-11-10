import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { CronusKernelContext } from './kernel.js'

export interface SpecFingerprint {
  timestamp: string
  goal: string
  targetDir: string
  specFilesHash: Record<string, string>
  astTopologyHash: string
  routesCount: number
  typesCount: number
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
      'package.json'
    ]

    const found: string[] = []
    for (const rel of candidates) {
      const full = path.join(targetDir, rel)
      if (fs.existsSync(full) && fs.statSync(full).isFile()) {
        found.push(rel)
      }
    }

    const docsDir = path.join(targetDir, 'docs')
    if (fs.existsSync(docsDir) && fs.statSync(docsDir).isDirectory()) {
      try {
        const docFiles = fs.readdirSync(docsDir)
        for (const f of docFiles) {
          if (f.endsWith('.md') || f.endsWith('.txt')) {
            found.push(path.join('docs', f))
          }
        }
      } catch {
        // ignore
      }
    }

    return found
  }

  /**
   * Computes sha256 checksum of a file.
   */
  private hashFile(filePath: string): string {
    try {
      const content = fs.readFileSync(filePath)
      return crypto.createHash('sha256').update(content).digest('hex')
    } catch {
      return 'UNREADABLE'
    }
  }

  /**
   * Captures full specification & AST topology fingerprint of target workspace.
   */
  captureFingerprint(targetDir: string = process.cwd(), goal: string = 'Current Task'): SpecFingerprint {
    const resolvedDir = path.resolve(targetDir)
    const specFiles = this.findCandidateSpecFiles(resolvedDir)
    const specFilesHash: Record<string, string> = {}

    for (const rel of specFiles) {
      specFilesHash[rel] = this.hashFile(path.join(resolvedDir, rel))
    }

    const intel = this.ctx.intel.scanDirectory(resolvedDir)
    const routesSig = intel.routes.map(r => `${r.method}:${r.path}`).sort().join('|')
    const typesSig = intel.types.map(t => t.name).sort().join('|')
    const astTopologyHash = crypto.createHash('sha256').update(`${routesSig}#${typesSig}`).digest('hex')

    const combinedHasher = crypto.createHash('sha256')
    combinedHasher.update(goal)
    combinedHasher.update(astTopologyHash)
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

    // Save to .cronus-evidence/spec-fingerprint.json
    try {
      const evDir = path.join(resolvedDir, '.cronus-evidence')
      if (!fs.existsSync(evDir)) {
        fs.mkdirSync(evDir, { recursive: true })
      }
      fs.writeFileSync(path.join(evDir, 'spec-fingerprint.json'), JSON.stringify(fingerprint, null, 2) + '\n', 'utf-8')
    } catch {
      // ignore write errors
    }

    return fingerprint
  }

  /**
   * Verifies current workspace specification against baseline fingerprint.
   * Detects requirement drift and AST structural topology changes.
   */
  verifyFreshness(targetDir: string = process.cwd(), baseline: SpecFingerprint): FreshnessVerificationResult {
    const current = this.captureFingerprint(targetDir, baseline.goal)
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
    const fresh = driftedFiles.length === 0 && !topologyDrifted

    const summaryParts: string[] = []
    if (fresh) {
      summaryParts.push(`✅ Specs and AST baseline match (Fresh, Hash: ${current.combinedHash.slice(0, 8)})`)
    } else {
      if (driftedFiles.length > 0) {
        summaryParts.push(`⚠️  Drift detected in ${driftedFiles.length} specification file(s): ${driftedFiles.join(', ')}`)
      }
      if (topologyDrifted) {
        summaryParts.push(`⚠️  AST structural topology drifted (Routes: ${baseline.routesCount} ➔ ${current.routesCount}, Types: ${baseline.typesCount} ➔ ${current.typesCount})`)
      }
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
}
