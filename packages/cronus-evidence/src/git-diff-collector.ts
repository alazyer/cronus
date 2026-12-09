import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { lstat, open, readlink, realpath } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { PathProtector } from '@cronus/guard'

const execAsync = promisify(execFile)
const MAX_BYTES = 10 * 1024 * 1024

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
    cwd = await realpath(cwd)
    const git = async (args: string[], allowMissing = false): Promise<string | undefined> => {
      try {
        return (await execAsync('git', args, { cwd, maxBuffer: MAX_BYTES })).stdout
      } catch (error) {
        if (allowMissing && error instanceof Error && 'code' in error && error.code === 1) return undefined
        if (error instanceof Error && 'code' in error && error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
          throw new Error('Git snapshot command exceeds 10 MiB limit', { cause: error })
        }
        throw new Error(`Git snapshot command failed: git ${args[0]}`, { cause: error })
      }
    }
    if ((await git(['rev-parse', '--is-inside-work-tree']))?.trim() !== 'true') {
      throw new Error('Git snapshot requires a worktree')
    }
    const head = await git(['rev-parse', '--verify', '--quiet', 'HEAD'], true)
    const symbolicHead = await git(['symbolic-ref', '--quiet', 'HEAD'], true)
    if (!head && (!symbolicHead || await git(['show-ref', '--verify', '--quiet', symbolicHead.trim()], true) !== undefined)) {
      throw new Error('Git snapshot cannot verify HEAD')
    }
    const branch = symbolicHead?.trim().replace(/^refs\/heads\//, '') ?? 'detached'
    const commitSha = head?.trim() ?? 'unknown'
    const base = baseRef !== undefined
      ? (await git(['rev-parse', '--verify', '--end-of-options', `${baseRef}^{commit}`]))!.trim()
      : head?.trim()
    // An unborn index compares to Git's implicit empty tree, without writing an object.
    const comparisons = base ? [[base]] : [['--cached'], []]
    const flags = ['diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--relative']
    const protector = new PathProtector()
    const files = new Map<string, ChangedFile>()
    let rawDiff = ''
    const append = (text: string): void => {
      if (Buffer.byteLength(rawDiff) + Buffer.byteLength(text) > MAX_BYTES) {
        throw new Error('Git snapshot exceeds 10 MiB limit')
      }
      rawDiff += text
    }
    for (const comparison of comparisons) {
      const statuses = (await git([...flags, '--name-status', '-z', ...comparison, '--', '.']))!.split('\0')
      for (let i = 0; i + 1 < statuses.length; i += 2) {
        const filePath = statuses[i + 1]!
        const existing = files.get(filePath)
        files.set(filePath, {
          path: filePath,
          status: statuses[i] === 'D' ? 'deleted' : statuses[i] === 'A' || existing?.status === 'added' ? 'added' : 'modified',
          insertions: existing?.insertions ?? 0,
          deletions: existing?.deletions ?? 0
        })
      }
      const exclusions = [...files.keys()].filter(p => protector.isProtected(p)).map(p => `:(exclude,literal)${p}`)
      const args = [...comparison, '--', '.', ...exclusions]
      append((await git([...flags, ...args]))!)
      for (const record of (await git([...flags, '--numstat', '-z', ...args]))!.split('\0').filter(Boolean)) {
        const match = /^([0-9]+|-)\t([0-9]+|-)\t([\s\S]+)$/.exec(record)
        if (!match || !files.has(match[3]!)) throw new Error('Git snapshot has invalid numstat output')
        const file = files.get(match[3]!)!
        file.insertions! += Number.parseInt(match[1]!, 10) || 0
        file.deletions! += Number.parseInt(match[2]!, 10) || 0
      }
    }
    const untracked = (await git(['ls-files', '--others', '--exclude-standard', '-z', '--', '.']))!.split('\0').filter(Boolean)
    for (const filePath of untracked) {
      const file: ChangedFile = { path: filePath, status: 'untracked', insertions: 0, deletions: 0 }
      files.set(filePath, file)
      if (protector.isProtected(filePath)) continue
      const parts = filePath.split('/')
      if (path.isAbsolute(filePath) || parts.some(p => p === '..' || p === '')) {
        throw new Error('Git snapshot source escapes worktree scope')
      }
      for (let i = 1; i < parts.length; i++) {
        if (!(await lstat(path.join(cwd, ...parts.slice(0, i)))).isDirectory()) {
          throw new Error('Git snapshot source has an unsafe parent')
        }
      }
      const source = path.join(cwd, filePath)
      const stat = await lstat(source)
      let content: string
      if (stat.isSymbolicLink()) {
        content = await readlink(source)
      } else {
        if (!stat.isFile()) throw new Error('Git snapshot source is not a regular file')
        if (stat.size > MAX_BYTES) throw new Error('Git snapshot source exceeds 10 MiB limit')
        const handle = await open(source, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
        try {
          const openedStat = await handle.stat()
          if (!openedStat.isFile()) throw new Error('Git snapshot source is not a regular file')
          if (openedStat.size > MAX_BYTES) throw new Error('Git snapshot source exceeds 10 MiB limit')
          const buffer = Buffer.alloc(MAX_BYTES + 1)
          let bytesRead = 0
          while (bytesRead < buffer.length) {
            const read = await handle.read(buffer, bytesRead, buffer.length - bytesRead, bytesRead)
            if (!read.bytesRead) break
            bytesRead += read.bytesRead
          }
          if (bytesRead > MAX_BYTES) throw new Error('Git snapshot source exceeds 10 MiB limit')
          content = buffer.subarray(0, bytesRead).toString('utf8')
        } finally {
          await handle.close()
        }
      }
      file.insertions = content ? content.split('\n').length - (content.endsWith('\n') ? 1 : 0) : 0
      append(`\ndiff --git ${JSON.stringify(filePath)}\n${content.split('\n').map(line => `+${line}`).join('\n')}\n`)
    }
    const changedFiles = [...files.values()]
    return {
      branch, commitSha, files: changedFiles, rawDiff,
      totalInsertions: changedFiles.reduce((sum, file) => sum + (file.insertions ?? 0), 0),
      totalDeletions: changedFiles.reduce((sum, file) => sum + (file.deletions ?? 0), 0)
    }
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


