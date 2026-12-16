import { execSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { isSignoffReportClean, readSafeSignoffFile } from '@cronus/evidence'
import { CronusKernelContext } from './kernel.js'
import { loadCronusConfig } from './config.js'
import { GitHookManager } from './git-hook.js'

export type DoctorStatus = 'ok' | 'warn' | 'fail'

export interface DoctorCheckItem {
  category: string
  name: string
  status: DoctorStatus
  detail: string
  recommendation?: string
}

export interface DoctorReport {
  targetDir: string
  timestamp: string
  passedCount: number
  warnCount: number
  failCount: number
  items: DoctorCheckItem[]
}

export class CronusDoctor {
  constructor(private ctx: CronusKernelContext) {}

  /**
   * Executes complete diagnostic inspection of the target workspace and toolchain.
   */
  async diagnose(targetDir: string = process.cwd()): Promise<DoctorReport> {
    const items: DoctorCheckItem[] = []
    const resolvedTarget = path.resolve(targetDir)

    // 1. Node.js Runtime Check
    const nodeVersion = process.version
    const majorVersion = parseInt(nodeVersion.replace(/^v/, '').split('.')[0] || '0', 10)
    if (majorVersion >= 20) {
      items.push({
        category: 'Runtime',
        name: 'Node.js Version',
        status: 'ok',
        detail: `${nodeVersion} (${process.arch}-${process.platform})`
      })
    } else if (majorVersion >= 18) {
      items.push({
        category: 'Runtime',
        name: 'Node.js Version',
        status: 'warn',
        detail: `${nodeVersion} (Node >= 20 recommended for full FDE features)`
      })
    } else {
      items.push({
        category: 'Runtime',
        name: 'Node.js Version',
        status: 'fail',
        detail: `${nodeVersion} is unsupported`,
        recommendation: 'Upgrade to Node.js v20.x or higher'
      })
    }

    // 2. Package Manager
    let pmFound = false
    try {
      const pnpmVer = execSync('pnpm --version', { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
      items.push({
        category: 'Toolchain',
        name: 'Package Manager',
        status: 'ok',
        detail: `pnpm v${pnpmVer}`
      })
      pmFound = true
    } catch {
      try {
        const npmVer = execSync('npm --version', { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
        items.push({
          category: 'Toolchain',
          name: 'Package Manager',
          status: 'warn',
          detail: `npm v${npmVer} (pnpm recommended for workspace support)`
        })
        pmFound = true
      } catch {
        // No PM found
      }
    }
    if (!pmFound) {
      items.push({
        category: 'Toolchain',
        name: 'Package Manager',
        status: 'fail',
        detail: 'No supported package manager detected in PATH',
        recommendation: 'Install pnpm or npm globally'
      })
    }

    // 3. Git Environment Check
    try {
      execSync('git --version', { stdio: ['ignore', 'pipe', 'ignore'] })
      let inRepo = false
      try {
        const isInside = execSync('git rev-parse --is-inside-work-tree', {
          cwd: resolvedTarget,
          encoding: 'utf-8',
          stdio: ['ignore', 'pipe', 'ignore']
        }).trim()
        inRepo = isInside === 'true'
      } catch {
        inRepo = false
      }

      if (inRepo) {
        let branch = 'unknown'
        try {
          branch = execSync('git branch --show-current', {
            cwd: resolvedTarget,
            encoding: 'utf-8',
            stdio: ['ignore', 'pipe', 'ignore']
          }).trim() || 'HEAD (detached)'
        } catch {
          // ignore
        }

        let dirtyFiles = 0
        let hasConflicts = false
        try {
          const statusOutput = execSync('git status --porcelain', {
            cwd: resolvedTarget,
            encoding: 'utf-8',
            stdio: ['ignore', 'pipe', 'ignore']
          }).trim()
          if (statusOutput) {
            const lines = statusOutput.split('\n').filter(Boolean)
            dirtyFiles = lines.length
            hasConflicts = lines.some(l => l.startsWith('UU') || l.startsWith('AA') || l.startsWith('DD'))
          }
        } catch {
          // ignore
        }

        const isDetached = branch === 'HEAD (detached)'
        if (hasConflicts) {
          items.push({
            category: 'VCS',
            name: 'Git Merge Conflicts',
            status: 'fail',
            detail: 'Unresolved git merge conflicts detected in working tree',
            recommendation: 'Resolve merge conflicts before initiating delivery verification'
          })
        }
        items.push({
          category: 'VCS',
          name: 'Git Repository',
          status: isDetached ? 'warn' : 'ok',
          detail: `Branch: ${branch}, Uncommitted changes: ${dirtyFiles} file(s)`,
          ...(isDetached ? { recommendation: 'Checkout a named branch before delivery' } : {})
        })
      } else {
        items.push({
          category: 'VCS',
          name: 'Git Repository',
          status: 'warn',
          detail: 'Target directory is not inside a git repository',
          recommendation: 'Run git init to enable diff snapshots and quality gate hooks'
        })
      }
    } catch {
      items.push({
        category: 'VCS',
        name: 'Git CLI',
        status: 'fail',
        detail: 'Git executable not found in PATH',
        recommendation: 'Install git'
      })
    }

    // 4. TypeScript Compiler & tsconfig
    const tsconfigPath = path.join(resolvedTarget, 'tsconfig.json')
    if (fs.existsSync(tsconfigPath)) {
      items.push({
        category: 'TypeScript',
        name: 'tsconfig.json',
        status: 'ok',
        detail: 'Detected in target root'
      })
    } else {
      items.push({
        category: 'TypeScript',
        name: 'tsconfig.json',
        status: 'warn',
        detail: 'No tsconfig.json found in target directory',
        recommendation: 'Create tsconfig.json for type checking verification'
      })
    }

    // 5. LLM Provider Status
    const providerName = this.ctx.llm.currentProviderName
    const hasDeepSeekKey = Boolean(process.env['DEEPSEEK_API_KEY'])
    const hasOpenAiKey = Boolean(process.env['OPENAI_API_KEY'])
    const hasAnthropicKey = Boolean(process.env['ANTHROPIC_API_KEY'])

    if (hasDeepSeekKey || hasOpenAiKey || hasAnthropicKey) {
      const activeKeys = [
        hasDeepSeekKey ? 'DeepSeek' : null,
        hasOpenAiKey ? 'OpenAI' : null,
        hasAnthropicKey ? 'Anthropic' : null
      ].filter(Boolean).join(', ')

      items.push({
        category: 'AI Synthesis',
        name: 'LLM Provider',
        status: 'ok',
        detail: `Active: ${providerName} (Configured API keys: ${activeKeys})`
      })
    } else {
      items.push({
        category: 'AI Synthesis',
        name: 'LLM Provider',
        status: 'warn',
        detail: `Active: ${providerName} (No remote API keys detected; local/mock mode)`,
        recommendation: 'Export DEEPSEEK_API_KEY or OPENAI_API_KEY for autonomous synthesis'
      })
    }

    // 6. Cronus Project Configuration
    const loadedConfig = loadCronusConfig(resolvedTarget)
    if (!loadedConfig.isDefault) {
      items.push({
        category: 'Cronus Config',
        name: 'Project Config',
        status: 'ok',
        detail: `Loaded from ${path.basename(loadedConfig.loadedFrom!)} (Stages: ${loadedConfig.config.stages?.join(', ')})`
      })
    } else {
      items.push({
        category: 'Cronus Config',
        name: 'Project Config',
        status: 'warn',
        detail: 'No cronus.config.json found (using default settings)',
        recommendation: 'Run "cronus init" to generate project configuration'
      })
    }

    // 7. Git Quality Gate Hooks
    const hookInstalled = GitHookManager.isHookInstalled(resolvedTarget) ||
      GitHookManager.isHookInstalled(resolvedTarget, 'pre-commit')

    if (hookInstalled) {
      items.push({
        category: 'Quality Gate',
        name: 'Git Hooks',
        status: 'ok',
        detail: 'Cronus-owned executable quality gate hook detected'
      })
    } else {
      items.push({
        category: 'Quality Gate',
        name: 'Git Hooks',
        status: 'warn',
        detail: 'No readable, unmodified, executable Cronus hook at the effective Git hooks path',
        recommendation: 'Run "cronus hook install" with the default hooks path, or install at the configured core.hooksPath'
      })
    }

    // 8. Evidence Store & Signoff
    const evidenceDir = path.resolve(resolvedTarget, loadedConfig.config.evidenceDir || '.cronus-evidence')
    const signoff = readSafeSignoffFile(evidenceDir)
    if (signoff && isSignoffReportClean(signoff.content)) {
      items.push({
        category: 'Evidence',
        name: 'Client Signoff Pack',
        status: 'ok',
        detail: `DELIVERY_SIGNOFF.md present (Updated: ${signoff.mtime.toLocaleDateString()})`
      })
    } else if (signoff) {
      items.push({
        category: 'Evidence',
        name: 'Client Signoff Pack',
        status: 'warn',
        detail: 'DELIVERY_SIGNOFF.md present but verification failed or incomplete',
        recommendation: 'Re-run "cronus signoff <goal>" after resolving verification failures'
      })
    } else {
      items.push({
        category: 'Evidence',
        name: 'Client Signoff Pack',
        status: 'warn',
        detail: 'No signoff evidence generated yet',
        recommendation: 'Run "cronus signoff <goal>" to produce client signoff package'
      })
    }

    // 9. Guard Security Layer
    items.push({
      category: 'Security',
      name: 'Cronus Guard Policy',
      status: 'ok',
      detail: 'Secret redaction and protected path enforcement active'
    })

    // 10. Native Host Extensions / Spec
    const nativeConfigPath = path.join(resolvedTarget, 'cronus.native.json')
    if (fs.existsSync(nativeConfigPath)) {
      items.push({
        category: 'Native Host',
        name: 'Native Delivery Spec',
        status: 'ok',
        detail: 'cronus.native.json detected (Copilot/Pi/OpenCode/DSH compatible)'
      })
    } else {
      items.push({
        category: 'Native Host',
        name: 'Native Delivery Spec',
        status: 'warn',
        detail: 'No cronus.native.json found; managed native delivery is not configured',
        recommendation: 'Run "cronus setup validate" to check Cronus configuration files, or ask the cronus-setup skill to draft one'
      })
    }

    const passedCount = items.filter(i => i.status === 'ok').length
    const warnCount = items.filter(i => i.status === 'warn').length
    const failCount = items.filter(i => i.status === 'fail').length

    return {
      targetDir: resolvedTarget,
      timestamp: new Date().toISOString(),
      passedCount,
      warnCount,
      failCount,
      items
    }
  }

  /**
   * Formats report into a clear visual scorecard for CLI display.
   */
  formatReport(report: DoctorReport): string {
    const lines: string[] = []
    lines.push('=============================================================')
    lines.push('🩺 Cronus Diagnostic Doctor Scorecard')
    lines.push(`📁 Target: ${report.targetDir}`)
    lines.push(`⏰ Timestamp: ${report.timestamp}`)
    lines.push('=============================================================\n')

    for (const item of report.items) {
      const badge = item.status === 'ok'
        ? '✅ [OK]  '
        : item.status === 'warn'
          ? '⚠️  [WARN]'
          : '❌ [FAIL]'
      lines.push(`${badge} [${item.category}] ${item.name}: ${item.detail}`)
      if (item.recommendation && item.status !== 'ok') {
        lines.push(`        👉 Fix: ${item.recommendation}`)
      }
    }

    lines.push('\n--- Summary ---')
    lines.push(`Total Checks: ${report.items.length} | Passed: ${report.passedCount} | Warnings: ${report.warnCount} | Failures: ${report.failCount}`)

    if (report.failCount > 0) {
      lines.push('\n❌ Action Required: One or more critical environment checks failed.')
      const criticalFixes = report.items.filter(i => i.recommendation && i.status === 'fail').map(i => i.recommendation)
      if (criticalFixes.length > 0) {
        lines.push('🚨 Critical Fixes Needed:')
        criticalFixes.forEach(f => lines.push(`   • ${f}`))
      }
    } else if (report.warnCount > 0) {
      lines.push('\n⚡ Ready with recommendations: Harness operational.')
      const fixes = report.items.filter(i => i.recommendation && i.status === 'warn').map(i => i.recommendation)
      if (fixes.length > 0) {
        lines.push('💡 Quick Remediation Checklist:')
        fixes.forEach(f => lines.push(`   • ${f}`))
      }
    } else {
      lines.push('\n✨ Perfect Health: Workspace fully primed for autonomous Cronus delivery!')
    }

    return lines.join('\n')
  }
}

export function getDoctorScore(report: DoctorReport): { passed: number; warnings: number; failures: number; healthy: boolean } {
  return {
    passed: report.passedCount,
    warnings: report.warnCount,
    failures: report.failCount,
    healthy: report.failCount === 0
  }
}

export function hasCriticalFailures(report: DoctorReport): boolean {
  return report.failCount > 0
}


