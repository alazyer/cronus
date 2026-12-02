export interface TsDiagnostic {
  file: string
  line: number
  col: number
  code: string
  severity: 'error' | 'warning'
  message: string
  raw: string
}

export interface TestFailure {
  suite?: string
  testName: string
  message: string
  stack?: string
}

export class DiagnosticParser {
  /**
   * Parses standard TypeScript compiler output lines:
   * e.g. "src/index.ts(12,5): error TS2322: Type 'string' is not assignable to type 'number'."
   * or "src/index.ts:12:5 - error TS2322: Type ..."
   */
  parseTsDiagnostics(output: string): TsDiagnostic[] {
    const diagnostics: TsDiagnostic[] = []
    const lines = output.split(/\r?\n/)

    const patternA = /^(.+?)\((\d+),(\d+)\):\s*(error|warning)\s*(TS\d+):\s*(.+)$/
    const patternB = /^(.+?):(\d+):(\d+)\s*-\s*(error|warning)\s*(TS\d+):\s*(.+)$/

    for (const line of lines) {
      const matchA = patternA.exec(line.trim())
      if (matchA && matchA[1] && matchA[2] && matchA[3] && matchA[4] && matchA[5] && matchA[6]) {
        diagnostics.push({
          file: matchA[1].trim(),
          line: parseInt(matchA[2], 10),
          col: parseInt(matchA[3], 10),
          severity: matchA[4].toLowerCase() as 'error' | 'warning',
          code: matchA[5],
          message: matchA[6].trim(),
          raw: line.trim()
        })
        continue
      }

      const matchB = patternB.exec(line.trim())
      if (matchB && matchB[1] && matchB[2] && matchB[3] && matchB[4] && matchB[5] && matchB[6]) {
        diagnostics.push({
          file: matchB[1].trim(),
          line: parseInt(matchB[2], 10),
          col: parseInt(matchB[3], 10),
          severity: matchB[4].toLowerCase() as 'error' | 'warning',
          code: matchB[5],
          message: matchB[6].trim(),
          raw: line.trim()
        })
      }
    }

    return diagnostics
  }

  /**
   * Parses test runner failures (vitest / jest).
   */
  parseTestFailures(output: string): TestFailure[] {
    const failures: TestFailure[] = []
    const lines = output.split(/\r?\n/)

    let currentFailure: Partial<TestFailure> | null = null

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]?.trim() ?? ''

      // Vitest / Jest test failure marker: "FAIL src/app.test.ts > test name" or "✕ test name" or "× test name"
      const failMatch = /^(?:FAIL|×|✕)\s+(.+)$/.exec(line)
      if (failMatch && failMatch[1]) {
        if (currentFailure && currentFailure.testName) {
          failures.push({
            testName: currentFailure.testName,
            message: currentFailure.message ?? 'Test assertion failed',
            suite: currentFailure.suite,
            stack: currentFailure.stack
          })
        }
        currentFailure = {
          testName: failMatch[1],
          message: ''
        }
        continue
      }

      if (currentFailure) {
        if (line.startsWith('AssertionError:') || line.startsWith('Error:')) {
          currentFailure.message = line
        } else if (line.startsWith('❯') || line.startsWith('at ')) {
          currentFailure.stack = (currentFailure.stack ? currentFailure.stack + '\n' : '') + line
        }
      }
    }

    if (currentFailure && currentFailure.testName) {
      failures.push({
        testName: currentFailure.testName,
        message: currentFailure.message || 'Assertion failed',
        suite: currentFailure.suite,
        stack: currentFailure.stack
      })
    }

    return failures
  }

  formatAgentFeedback(tsDiagnostics: TsDiagnostic[], testFailures: TestFailure[]): string {
    if (tsDiagnostics.length === 0 && testFailures.length === 0) {
      return '✅ All verification checks passed clean.'
    }

    const sections: string[] = []

    if (tsDiagnostics.length > 0) {
      sections.push(`### 🔴 TypeScript Compiler Errors (${tsDiagnostics.length})`)
      for (const diag of tsDiagnostics) {
        sections.push(`- **${diag.file}:${diag.line}:${diag.col}** [${diag.code}]: ${diag.message}`)
      }
    }

    if (testFailures.length > 0) {
      sections.push(`### 🔴 Test Suite Failures (${testFailures.length})`)
      for (const fail of testFailures) {
        sections.push(`- **${fail.testName}**: ${fail.message}`)
        if (fail.stack) {
          sections.push(`  \`\`\`\n  ${fail.stack.split('\n').slice(0, 3).join('\n  ')}\n  \`\`\``)
        }
      }
    }

    sections.push('\n### 💡 Suggested Action:')
    sections.push('Fix type discrepancies and failing assertions above before marking this slice complete.')

    return sections.join('\n')
  }
}

export function filterErrorsOnly(diagnostics: TsDiagnostic[]): TsDiagnostic[] {
  return diagnostics.filter(d => d.severity === 'error')
}

export function groupDiagnosticsByFile(diagnostics: TsDiagnostic[]): Record<string, TsDiagnostic[]> {
  const groups: Record<string, TsDiagnostic[]> = {}
  for (const d of diagnostics) {
    if (!groups[d.file]) groups[d.file] = []
    groups[d.file]!.push(d)
  }
  return groups
}

