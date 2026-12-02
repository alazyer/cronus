import fs from 'node:fs'
import path from 'node:path'
import { loadCronusConfig } from './config.js'

export interface DeliveryRunRecord {
  id: string
  timestamp: string
  goal: string
  passed: boolean
  totalDurationMs: number
  tsErrorsCount: number
  testFailuresCount: number
  autoRepaired?: boolean
  changedFilesCount?: number
}

export interface HistorySummary {
  totalRuns: number
  passedRuns: number
  failedRuns: number
  passRatePercent: number
  avgDurationMs: number
  records: DeliveryRunRecord[]
}

export class DeliveryHistoryTracker {
  /**
   * Resolves the path to the history.json file.
   */
  static getHistoryFilePath(targetDir: string = process.cwd()): string {
    const { config } = loadCronusConfig(targetDir)
    const evidenceDir = path.isAbsolute(config.evidenceDir || '.cronus-evidence')
      ? config.evidenceDir!
      : path.resolve(targetDir, config.evidenceDir || '.cronus-evidence')
    return path.join(evidenceDir, 'history.json')
  }

  /**
   * Appends a delivery run record to history.json.
   */
  static recordRun(targetDir: string, record: Omit<DeliveryRunRecord, 'id' | 'timestamp'> & { id?: string; timestamp?: string }): DeliveryRunRecord {
    const historyFile = this.getHistoryFilePath(targetDir)
    fs.mkdirSync(path.dirname(historyFile), { recursive: true })

    const fullRecord: DeliveryRunRecord = {
      id: record.id || `run-${Date.now().toString(36)}`,
      timestamp: record.timestamp || new Date().toISOString(),
      goal: record.goal,
      passed: record.passed,
      totalDurationMs: record.totalDurationMs,
      tsErrorsCount: record.tsErrorsCount,
      testFailuresCount: record.testFailuresCount,
      autoRepaired: record.autoRepaired,
      changedFilesCount: record.changedFilesCount
    }

    const records = this.getRecords(targetDir)
    records.push(fullRecord)

    // Keep last 100 runs
    const capped = records.slice(-100)
    fs.writeFileSync(historyFile, JSON.stringify(capped, null, 2) + '\n', 'utf-8')
    return fullRecord
  }

  /**
   * Retrieves all delivery records from history.json.
   */
  static getRecords(targetDir: string = process.cwd()): DeliveryRunRecord[] {
    const historyFile = this.getHistoryFilePath(targetDir)
    if (!fs.existsSync(historyFile)) {
      return []
    }
    try {
      const content = fs.readFileSync(historyFile, 'utf-8')
      const parsed = JSON.parse(content)
      return Array.isArray(parsed) ? parsed : []
    } catch {
      return []
    }
  }

  /**
   * Retrieves a specific delivery run record by ID.
   */
  static getRunById(targetDir: string, runId: string): DeliveryRunRecord | undefined {
    return this.getRecords(targetDir).find(r => r.id === runId)
  }

  /**
   * Formats a single run record into Markdown.
   */
  static formatRun(record: DeliveryRunRecord): string {
    const icon = record.passed ? 'PASSED ✅' : 'FAILED ❌'
    return [
      `### Delivery Run: \`${record.id}\``,
      `- **Goal**: ${record.goal}`,
      `- **Outcome**: ${icon}`,
      `- **Timestamp**: ${record.timestamp}`,
      `- **Duration**: ${record.totalDurationMs}ms`,
      `- **TS Errors**: ${record.tsErrorsCount}`,
      `- **Test Failures**: ${record.testFailuresCount}`,
      ...(record.autoRepaired ? [`- **Auto-Repaired**: YES 🔧`] : []),
      ...(record.changedFilesCount !== undefined ? [`- **Files Changed**: ${record.changedFilesCount}`] : [])
    ].join('\n')
  }

  /**
   * Computes aggregate delivery performance metrics.
   */
  static getSummary(targetDir: string = process.cwd()): HistorySummary {
    const records = this.getRecords(targetDir)
    const totalRuns = records.length
    const passedRuns = records.filter(r => r.passed).length
    const failedRuns = totalRuns - passedRuns
    const passRatePercent = totalRuns > 0 ? Math.round((passedRuns / totalRuns) * 100) : 100
    const totalDuration = records.reduce((acc, r) => acc + (r.totalDurationMs || 0), 0)
    const avgDurationMs = totalRuns > 0 ? Math.round(totalDuration / totalRuns) : 0

    return {
      totalRuns,
      passedRuns,
      failedRuns,
      passRatePercent,
      avgDurationMs,
      records
    }
  }

  /**
   * Formats history summary for CLI display.
   */
  static formatSummary(summary: HistorySummary): string {
    const lines: string[] = []
    lines.push(`=============================================================`)
    lines.push(`📈 Cronus Delivery Velocity & Reliability Metrics`)
    lines.push(`=============================================================\n`)

    const totalBars = 20
    const filledBars = Math.round((summary.passRatePercent / 100) * totalBars)
    const emptyBars = totalBars - filledBars
    const progressBar = `[${'█'.repeat(filledBars)}${'░'.repeat(emptyBars)}]`

    lines.push(`Total Executions  : ${summary.totalRuns}`)
    lines.push(`Success Rate      : ${progressBar} ${summary.passRatePercent}% (${summary.passedRuns} passed, ${summary.failedRuns} failed)`)
    lines.push(`Average Latency   : ${summary.avgDurationMs}ms`)

    if (summary.records.length === 0) {
      lines.push(`\n_No delivery history recorded yet. Run "cronus verify" or "cronus run" to build metrics._`)
      return lines.join('\n')
    }

    lines.push(`\n--- Recent Executions (Last 10) ---`)
    const recent = summary.records.slice(-10).reverse()
    for (const r of recent) {
      const icon = r.passed ? '✅' : '❌'
      const repairBadge = r.autoRepaired ? ' [Auto-Repaired 🔧]' : ''
      const timeStr = new Date(r.timestamp).toLocaleTimeString()
      lines.push(`${icon} ${timeStr} | "${r.goal}" | ${r.totalDurationMs}ms | TS Errors: ${r.tsErrorsCount}, Tests Failed: ${r.testFailuresCount}${repairBadge}`)
    }

    return lines.join('\n')
  }
}

export function getLatestRun(history: HistorySummary): DeliveryRunRecord | undefined {
  return history.records.length > 0 ? history.records[history.records.length - 1] : undefined
}

export function calculatePassRate(records: DeliveryRunRecord[]): number {
  if (records.length === 0) return 100
  const passed = records.filter(r => r.passed).length
  return Math.round((passed / records.length) * 100)
}


