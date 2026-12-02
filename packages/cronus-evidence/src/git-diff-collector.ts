import { exec } from 'node:child_process'
import { promisify } from 'node:util'

const execAsync = promisify(exec)

export interface ChangedFile {
  path: string
  status: 'added' | 'modified' | 'deleted' | 'untracked'
  insertions?: number
  deletions?: number
}

export interface GitDiffSnapshot {
  branch: string
  commitSha: string
  files: ChangedFile[]
  rawDiff: string
  totalInsertions: number
  totalDeletions: number
}

export class GitDiffCollector {
  async captureSnapshot(cwd: string = process.cwd(), baseRef?: string): Promise<GitDiffSnapshot> {
    const branch = await this.getCurrentBranch(cwd)
    const commitSha = await this.getCurrentCommit(cwd)

    const rawDiff = await this.getDiff(cwd, baseRef)
    const files = await this.getChangedFiles(cwd, baseRef)

    let totalInsertions = 0
    let totalDeletions = 0
    for (const f of files) {
      totalInsertions += f.insertions ?? 0
      totalDeletions += f.deletions ?? 0
    }

    return {
      branch,
      commitSha,
      files,
      rawDiff,
      totalInsertions,
      totalDeletions
    }
  }

  private async getCurrentBranch(cwd: string): Promise<string> {
    try {
      const { stdout } = await execAsync('git rev-parse --abbrev-ref HEAD', { cwd })
      return stdout.trim()
    } catch {
      return 'detached'
    }
  }

  private async getCurrentCommit(cwd: string): Promise<string> {
    try {
      const { stdout } = await execAsync('git rev-parse HEAD', { cwd })
      return stdout.trim()
    } catch {
      return 'unknown'
    }
  }

  private async getDiff(cwd: string, baseRef?: string): Promise<string> {
    try {
      const cmd = baseRef ? `git diff ${baseRef}` : 'git diff HEAD'
      const { stdout } = await execAsync(cmd, { cwd, maxBuffer: 10 * 1024 * 1024 })
      return stdout
    } catch {
      try {
        const { stdout } = await execAsync('git diff', { cwd, maxBuffer: 10 * 1024 * 1024 })
        return stdout
      } catch {
        return ''
      }
    }
  }

  private async getChangedFiles(cwd: string, baseRef?: string): Promise<ChangedFile[]> {
    const files: ChangedFile[] = []

    try {
      // 1. Check diff numstat
      const numstatCmd = baseRef ? `git diff --numstat ${baseRef}` : 'git diff --numstat HEAD'
      const { stdout: numstatOut } = await execAsync(numstatCmd, { cwd })
      const numstatLines = numstatOut.split(/\r?\n/).filter(Boolean)

      for (const line of numstatLines) {
        const parts = line.split('\t')
        if (parts.length >= 3) {
          const ins = parseInt(parts[0] || '0', 10) || 0
          const del = parseInt(parts[1] || '0', 10) || 0
          const filePath = parts[2] || ''
          files.push({
            path: filePath,
            status: 'modified',
            insertions: ins,
            deletions: del
          })
        }
      }

      // 2. Untracked files
      const { stdout: statusOut } = await execAsync('git status --porcelain', { cwd })
      const statusLines = statusOut.split(/\r?\n/).filter(Boolean)
      for (const line of statusLines) {
        const code = line.slice(0, 2).trim()
        const filePath = line.slice(3).trim()
        if (code === '??' && !files.some(f => f.path === filePath)) {
          files.push({
            path: filePath,
            status: 'untracked',
            insertions: 0,
            deletions: 0
          })
        }
      }
    } catch {
      // Return empty if not git
    }

    return files
  }
}

export function summarizeDiff(snapshot: GitDiffSnapshot): { totalFiles: number; additions: number; deletions: number; modified: number; added: number; deleted: number } {
  let added = 0
  let modified = 0
  let deleted = 0
  for (const f of snapshot.files) {
    if (f.status === 'added' || f.status === 'untracked') added++
    else if (f.status === 'deleted') deleted++
    else modified++
  }
  return {
    totalFiles: snapshot.files.length,
    additions: snapshot.totalInsertions,
    deletions: snapshot.totalDeletions,
    added,
    modified,
    deleted
  }
}

export function filterFilesByStatus(snapshot: GitDiffSnapshot, status: ChangedFile['status']): ChangedFile[] {
  return snapshot.files.filter(f => f.status === status)
}

export function calculateNetDiffLines(snapshot: GitDiffSnapshot): number {
  return snapshot.totalInsertions - snapshot.totalDeletions
}


