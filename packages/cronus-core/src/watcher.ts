import fs from 'node:fs'
import path from 'node:path'
import { CronusKernelContext } from './kernel.js'
import { DeliveryPipeline } from './delivery-pipeline.js'
import { AutoRepairEngine } from './auto-repair.js'
import { loadCronusConfig } from './config.js'

export interface WatcherOptions {
  autoFix?: boolean
  debounceMs?: number
  onStatus?: (status: 'running' | 'pass' | 'fail' | 'fixing', message: string) => void
}

export class CronusWatcher {
  private pipeline: DeliveryPipeline
  private fsWatcher: fs.FSWatcher | null = null
  private debounceTimer: NodeJS.Timeout | null = null
  private isRunningVerification = false
  private pendingRerun = false

  constructor(private ctx: CronusKernelContext, private targetDir: string = process.cwd()) {
    this.pipeline = new DeliveryPipeline(ctx)
  }

  private shouldIgnore(filename: string): boolean {
    const ignoredSegments = [
      'node_modules',
      '.git',
      'dist',
      '.cronus-evidence',
      '.task-journal',
      '.turbo',
      '.next',
      'coverage',
      'tsconfig.tsbuildinfo'
    ]
    const normalized = filename.replace(/\\/g, '/')
    return ignoredSegments.some(seg => normalized.includes(`/${seg}/`) || normalized.startsWith(`${seg}/`) || normalized === seg)
  }

  /**
   * Runs a single verification cycle with optional auto-repair.
   */
  async runCycle(autoFix: boolean = false): Promise<boolean> {
    if (this.isRunningVerification) {
      this.pendingRerun = true
      return false
    }

    this.isRunningVerification = true
    try {
      const { config } = loadCronusConfig(this.targetDir)
      console.log(`\n=============================================================`)
      console.log(`⚡ [Cronus Watcher] Running Gate 3 & Gate 4 verification...`)
      console.log(`=============================================================`)

      const audit = await this.pipeline.executeAudit(this.targetDir)
      if (!audit.safe) {
        console.error(`🛡️  [Gate 3: Security Alert] Found ${audit.issues.length} issue(s):`)
        for (const issue of audit.issues) {
          console.error(`  - ${issue}`)
        }
      }

      const verification = await this.ctx.verifier.verify({
        cwd: this.targetDir,
        stages: config.stages ?? ['typecheck', 'test']
      })

      if (verification.ok) {
        console.log(`✅ [Gate 4: GREEN] All stages passed clean (${verification.totalDurationMs}ms).`)
        return true
      }

      console.error(`❌ [Gate 4: RED] ${verification.summary}`)
      if (verification.feedbackPrompt) {
        console.error(`\n${verification.feedbackPrompt}\n`)
      }

      if (autoFix) {
        console.log(`🔧 [Auto-Repair] Verification failed, engaging repair loop...`)
        const repairEngine = new AutoRepairEngine(this.ctx)
        const repairRes = await repairEngine.repair({
          targetDir: this.targetDir,
          maxRetries: config.autoRepairMaxRetries ?? 3,
          onIteration: (iter, msg) => console.log(`  [Repair Iteration ${iter}] ${msg}`)
        })

        if (repairRes.fixed) {
          console.log(`✨ [Auto-Repair] Successfully fixed errors! Target is now green.`)
          return true
        } else {
          console.error(`⚠️  [Auto-Repair] Could not automatically resolve all issues.`)
          return false
        }
      }

      return false
    } finally {
      this.isRunningVerification = false
      if (this.pendingRerun) {
        this.pendingRerun = false
        setTimeout(() => this.runCycle(autoFix), 100)
      }
    }
  }

  /**
   * Starts watching directory for changes.
   */
  start(options: WatcherOptions = {}): { close: () => void } {
    const autoFix = options.autoFix ?? false
    const debounceMs = options.debounceMs ?? 300

    console.log(`👀 [Cronus Watcher] Watching for changes in: ${path.resolve(this.targetDir)}`)
    if (autoFix) {
      console.log(`🔧 Auto-repair on failure: ENABLED`)
    }

    // Initial run
    this.runCycle(autoFix).catch(err => {
      console.error('Initial verification error:', err)
    })

    try {
      this.fsWatcher = fs.watch(this.targetDir, { recursive: true }, (_eventType, filename) => {
        if (!filename || this.shouldIgnore(filename)) {
          return
        }

        if (this.debounceTimer) {
          clearTimeout(this.debounceTimer)
        }

        this.debounceTimer = setTimeout(() => {
          console.log(`\n🔄 [File Modified] ${filename}`)
          this.runCycle(autoFix).catch(err => {
            console.error('Verification error in watch loop:', err)
          })
        }, debounceMs)
      })
    } catch (err) {
      console.error('Could not initialize recursive file watcher:', err)
    }

    return {
      close: () => this.stop()
    }
  }

  /**
   * Stops the watcher.
   */
  stop(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer)
      this.debounceTimer = null
    }
    if (this.fsWatcher) {
      this.fsWatcher.close()
      this.fsWatcher = null
    }
    console.log('🛑 [Cronus Watcher] Watcher stopped.')
  }
}
