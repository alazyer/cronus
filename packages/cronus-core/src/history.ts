import fs from 'node:fs'
import path from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import { SecretRedactor } from '@cronus/guard'
import { resolveSafeDirectory } from '@cronus/evidence'
import { loadCronusConfig } from './config.js'
import { atomicJSON } from './native/storage.js'

const MAX_HISTORY_BYTES = 4 * 1024 * 1024
const historyRedactor = new SecretRedactor()

function safeHistoryText(text: string): string {
  return stripVTControlCharacters(text).replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '')
}

function isRunRecord(value: unknown): value is DeliveryRunRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  const count = (number: unknown): boolean => typeof number === 'number' && Number.isSafeInteger(number) && number >= 0
  return typeof record.id === 'string' && record.id.length > 0 &&
    typeof record.timestamp === 'string' && typeof record.goal === 'string' && typeof record.passed === 'boolean' &&
    typeof record.totalDurationMs === 'number' && Number.isFinite(record.totalDurationMs) && record.totalDurationMs >= 0 &&
    count(record.tsErrorsCount) && count(record.testFailuresCount) &&
    (record.autoRepaired === undefined || typeof record.autoRepaired === 'boolean') &&
    (record.changedFilesCount === undefined || count(record.changedFilesCount)) &&
    (record.decisionCardReason === undefined || (typeof record.decisionCardReason === 'string' && record.decisionCardReason.length > 0)) &&
    (record.blockers === undefined || (Array.isArray(record.blockers) && record.blockers.every(b => typeof b === 'string' && b.length > 0)))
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
  decisionCardReason?: string
  blockers?: string[]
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
    const sanitizedGoal = typeof record.goal === 'string' ? historyRedactor.redact(record.goal).text : record.goal
    const sanitizedReason = typeof record.decisionCardReason === 'string' && record.decisionCardReason.trim()
      ? historyRedactor.redact(record.decisionCardReason.trim()).text
      : undefined
    const sanitizedBlockers = Array.isArray(record.blockers)
      ? record.blockers
        .filter((b): b is string => typeof b === 'string' && b.trim().length > 0)
        .map(b => historyRedactor.redact(b.trim()).text)
      : undefined

    const fullRecord: DeliveryRunRecord = {
      id: record.id || `run-${Date.now().toString(36)}`,
      timestamp: record.timestamp || new Date().toISOString(),
      goal: sanitizedGoal,
      passed: record.passed,
      totalDurationMs: record.totalDurationMs,
      tsErrorsCount: record.tsErrorsCount,
      testFailuresCount: record.testFailuresCount,
      autoRepaired: record.autoRepaired,
      changedFilesCount: record.changedFilesCount,
      ...(sanitizedReason ? { decisionCardReason: sanitizedReason } : {}),
      ...(sanitizedBlockers && sanitizedBlockers.length > 0 ? { blockers: sanitizedBlockers } : {})
    }

    const records = this.getRecords(targetDir)
    if (!isRunRecord(fullRecord)) throw new Error('[Cronus History] Invalid delivery run record')
    records.push(fullRecord)

    // Keep last 100 runs
    const capped = records.slice(-100)
    try {
      if (Buffer.byteLength(JSON.stringify(capped, null, 2) + '\n', 'utf8') > MAX_HISTORY_BYTES) {
        throw new Error('History file exceeds 4 MiB limit')
      }
      const parentStat = fs.lstatSync(path.dirname(historyFile), { throwIfNoEntry: false })
      if (parentStat && (parentStat.isSymbolicLink() || !parentStat.isDirectory())) {
        throw new Error('History directory must be a regular, non-symlink directory')
      }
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
    let fd: number | undefined
    try {
      resolveSafeDirectory(path.dirname(historyFile) + path.sep)
      if (!(fs.constants.O_NOFOLLOW > 0) || !(fs.constants.O_NONBLOCK > 0)) {
        throw new Error('No-follow nonblocking history reads are unsupported')
      }
      fd = fs.openSync(historyFile, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK)
      const stat = fs.fstatSync(fd)
      if (!stat.isFile()) throw new Error('Expected a regular, non-symlink history file')
      if (stat.size > MAX_HISTORY_BYTES) throw new Error('History file exceeds 4 MiB limit')
      const buffer = Buffer.alloc(MAX_HISTORY_BYTES + 1)
      let length = 0
      while (length < buffer.length) {
        const count = fs.readSync(fd, buffer, length, buffer.length - length, null)
        if (count === 0) break
        length += count
      }
      if (length > MAX_HISTORY_BYTES) throw new Error('History file exceeds 4 MiB limit')
      const bytes = buffer.subarray(0, length)
      content = bytes.toString('utf8')
      if (!bytes.equals(Buffer.from(content, 'utf8'))) throw new Error('Invalid UTF-8 history')
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return []
      throw new Error(`[Cronus History] Cannot read history ${historyFile}: ${String(error)}`, { cause: error })
    } finally {
      if (fd !== undefined) fs.closeSync(fd)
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
    return safeHistoryText([
      `### Delivery Run: \`${record.id}\``,
      `- **Goal**: ${record.goal}`,
      `- **Outcome**: ${icon}`,
      `- **Timestamp**: ${record.timestamp}`,
      `- **Duration**: ${record.totalDurationMs}ms`,
      `- **TS Errors**: ${record.tsErrorsCount}`,
      `- **Test Failures**: ${record.testFailuresCount}`,
      ...(record.autoRepaired ? [`- **Auto-Repaired**: YES 🔧`] : []),
      ...(record.changedFilesCount !== undefined ? [`- **Files Changed**: ${record.changedFilesCount}`] : []),
      ...(record.decisionCardReason ? [`- **Decision Card Reason**: ${record.decisionCardReason}`] : []),
      ...(record.blockers && record.blockers.length > 0 ? [`- **Blockers**: ${record.blockers.join('; ')}`] : [])
    ].join('\n'))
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
    let averageDuration = totalRuns > 0 ? totalDuration / totalRuns : 0
    if (!Number.isFinite(averageDuration)) {
      // Normalize only overflowing totals to preserve ordinary rounding.
      const maxDuration = records.reduce((max, r) => Math.max(max, r.totalDurationMs), 0)
      const normalizedTotal = records.reduce((sum, r) => sum + r.totalDurationMs / maxDuration, 0)
      averageDuration = maxDuration * (normalizedTotal / totalRuns)
    }
    const avgDurationMs = Math.round(averageDuration)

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
      return safeHistoryText(lines.join('\n'))
    }

    lines.push(`\n--- Recent Executions (Last 10) ---`)
    const recent = summary.records.slice(-10).reverse()
    for (const r of recent) {
      const icon = r.passed ? '✅' : '❌'
      const repairBadge = r.autoRepaired ? ' [Auto-Repaired 🔧]' : ''
      const timeStr = new Date(r.timestamp).toLocaleTimeString()
      lines.push(`${icon} ${timeStr} | "${r.goal}" | ${r.totalDurationMs}ms | TS Errors: ${r.tsErrorsCount}, Tests Failed: ${r.testFailuresCount}${repairBadge}`)
    }

    return safeHistoryText(lines.join('\n'))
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


