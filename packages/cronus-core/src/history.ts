import fs from 'node:fs'
import path from 'node:path'
import { loadCronusConfig } from './config.js'
import { atomicJSON } from './native/storage.js'

function isRunRecord(value: unknown): value is DeliveryRunRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  const count = (number: unknown): boolean => typeof number === 'number' && Number.isSafeInteger(number) && number >= 0
  return typeof record.id === 'string' && record.id.length > 0 &&
    typeof record.timestamp === 'string' && typeof record.goal === 'string' && typeof record.passed === 'boolean' &&
    typeof record.totalDurationMs === 'number' && Number.isFinite(record.totalDurationMs) && record.totalDurationMs >= 0 &&
    count(record.tsErrorsCount) && count(record.testFailuresCount) &&
    (record.autoRepaired === undefined || typeof record.autoRepaired === 'boolean') &&
    (record.changedFilesCount === undefined || count(record.changedFilesCount))
}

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
    if (!isRunRecord(fullRecord)) throw new Error('[Cronus History] Invalid delivery run record')
    records.push(fullRecord)

    // Keep last 100 runs
    const capped = records.slice(-100)
    try {
      atomicJSON(historyFile, capped)
    } catch (error) {
      throw new Error(`[Cronus History] Cannot save history ${historyFile}: ${String(error)}`, { cause: error })
    }
    return fullRecord
  }

  /**
   * Retrieves delivery records; only a missing history file means no records.
   */
  static getRecords(targetDir: string = process.cwd()): DeliveryRunRecord[] {
    const historyFile = this.getHistoryFilePath(targetDir)
    let content: string
    try {
      if (!fs.lstatSync(historyFile).isFile()) throw new Error('Expected a regular, non-symlink history file')
      const bytes = fs.readFileSync(historyFile)
      content = bytes.toString('utf8')
      if (!bytes.equals(Buffer.from(content, 'utf8'))) throw new Error('Invalid UTF-8 history')
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return []
      throw new Error(`[Cronus History] Cannot read history ${historyFile}: ${String(error)}`, { cause: error })
    }
    try {
      const parsed: unknown = JSON.parse(content)
      if (!Array.isArray(parsed) || !parsed.every(isRunRecord)) throw new Error('Expected an array of delivery run records')
      return parsed
    } catch (error) {
      throw new Error(`[Cronus History] Invalid history in ${historyFile}: ${String(error)}`, { cause: error })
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


