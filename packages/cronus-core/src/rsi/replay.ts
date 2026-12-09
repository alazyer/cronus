import fs from 'node:fs'
import path from 'node:path'
import { RsiProposal } from './types.js'
import { CronusKernelContext } from '../kernel.js'
import {
  loadCronusConfig,
  matchesConfiguredProtectedPath,
  findConfiguredBlockedPatterns
} from '../config.js'

export interface ReplayResult {
  passed: boolean
  notes: string
  blockedExistingFiles?: string[]
}

export class RsiReplayEngine {
  constructor(private ctx: CronusKernelContext) {}

  /**
   * Performs isolated holdout verification of a proposed RSI mutation.
   * Ensures the mutation does not break existing clean builds or falsely flag legitimate project files.
   */
  async verifyProposal(targetDir: string, proposal: RsiProposal): Promise<ReplayResult> {
    // 1. Guard rule holdout check: verify no false positives on current project files
    if (proposal.target === 'guard_rule' && proposal.mutation.guardRules) {
      const { blockedPatterns = [], protectedPaths = [] } = proposal.mutation.guardRules

      const falsePositiveFiles: string[] = []
      // Sample scan source files in src/ or lib/
      const sourceDirs = ['src', 'lib', 'packages']
      for (const sDir of sourceDirs) {
        const fullDir = path.resolve(targetDir, sDir)
        if (fs.existsSync(fullDir)) {
          this.checkDirAgainstGuard(fullDir, blockedPatterns, protectedPaths, targetDir, falsePositiveFiles)
        }
      }

      if (falsePositiveFiles.length > 0) {
        return {
          passed: false,
          notes: `Replay rejected: New guard rules falsely flag ${falsePositiveFiles.length} legitimate source files.`,
          blockedExistingFiles: falsePositiveFiles
        }
      }
    }

    // 2. Baseline holdout check: run verifier to ensure current workspace is green
    try {
      const { config } = loadCronusConfig(targetDir)
      const baseStages = config.stages ?? ['typecheck', 'test']
      const additionalStages = proposal.mutation.additionalStages ?? []
      const effectiveStages = Array.from(new Set([...baseStages, ...additionalStages]))
      const verifierResult = await this.ctx.verifier.verify({
        cwd: targetDir,
        stages: effectiveStages
      })
      if (!verifierResult.ok) {
        return {
          passed: false,
          notes: `Replay warning: Target workspace currently has failing checks (${verifierResult.tsDiagnostics.length} TS errors, ${verifierResult.testFailures.length} test failures). Mutation cannot be certified clean.`
        }
      }
    } catch {
      return {
        passed: false,
        notes: 'Replay rejected: Baseline verification could not complete. Mutation cannot be certified clean.'
      }
    }

    return {
      passed: true,
      notes: `Replay passed: Mutation verified against current codebase with 0 false positives and clean baseline.`
    }
  }

  private checkDirAgainstGuard(
    dir: string,
    blockedPatterns: string[],
    protectedPaths: string[],
    rootDir: string,
    flagged: string[]
  ): void {
    const entries = fs.readdirSync(dir, { withFileTypes: true })
    const activePatterns = blockedPatterns.filter(p => typeof p === 'string' && p.length > 0)
    for (const ent of entries) {
      if (ent.name === 'node_modules' || ent.name.startsWith('.')) continue
      const full = path.join(dir, ent.name)
      if (ent.isDirectory()) {
        this.checkDirAgainstGuard(full, activePatterns, protectedPaths, rootDir, flagged)
      } else if (ent.isFile() && (ent.name.endsWith('.ts') || ent.name.endsWith('.js') || ent.name.endsWith('.json'))) {
        const rel = path.relative(rootDir, full).replace(/\\/g, '/')
        if (matchesConfiguredProtectedPath(rel, protectedPaths)) {
          flagged.push(rel)
          continue
        }
        if (activePatterns.length > 0) {
          try {
            const stat = fs.lstatSync(full)
            if (stat.isFile() && stat.size <= 2 * 1024 * 1024) {
              const content = fs.readFileSync(full, 'utf-8')
              if (findConfiguredBlockedPatterns(content, activePatterns).length > 0) {
                flagged.push(rel)
              }
            }
          } catch {
            // Ignore unreadable sample file during holdout scan
          }
        }
      }
    }
  }
}

export function isHoldoutPassing(result: ReplayResult): boolean {
  return result.passed
}

export function hasHoldoutViolations(result: ReplayResult): boolean {
  return !result.passed || Boolean(result.blockedExistingFiles && result.blockedExistingFiles.length > 0)
}


