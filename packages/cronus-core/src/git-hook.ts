import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { resolveSafeDirectory } from '@cronus/evidence'

export interface GitHookResult {
  success: boolean
  hookPath: string
  message: string
}

export class GitHookManager {
  static getHooksDir(targetDir: string = process.cwd()): string {
    return resolveSafeDirectory(path.dirname(this.resolveHookPath(targetDir, 'pre-push')) + path.sep, true)
  }

  private static assertHookInput(targetDir: string, hookType: string): void {
    if (typeof targetDir !== 'string' || !targetDir.trim() || targetDir.includes('\0')) {
      throw new Error('[Cronus Hook] Target directory must be a non-empty path')
    }
    if (hookType !== 'pre-push' && hookType !== 'pre-commit') {
      throw new Error('[Cronus Hook] Unsupported hook type')
    }
  }

  private static resolveHookPath(targetDir: string, hookType: 'pre-push' | 'pre-commit'): string {
    this.assertHookInput(targetDir, hookType)
    const root = path.resolve(targetDir)
    const gitPath = execFileSync('git', [
      '-C', root, 'rev-parse', '--git-path', `hooks/${hookType}`
    ], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5_000, maxBuffer: 16 * 1024
    }).replace(/\n$/, '')
    if (!gitPath || gitPath.includes('\0')) throw new Error('[Cronus Hook] Git returned an invalid hook path')
    // --path-format resolves symlinks, hiding the unsafe path before inspection.
    return path.resolve(root, gitPath)
  }

  private static openOwnedHook(hookPath: string, hookType: 'pre-push' | 'pre-commit'): number {
    const expected = Buffer.from(this.hookContent(hookType), 'utf8')
    const refuse = (): never => {
      throw new Error(`[Cronus Hook] Refusing to modify a non-owned or modified hook: ${hookPath}`)
    }
    const existing = fs.lstatSync(hookPath, { throwIfNoEntry: false })
    if (!existing?.isFile() || existing.size !== expected.length) refuse()
    if (!(fs.constants.O_NOFOLLOW > 0) || !(fs.constants.O_NONBLOCK > 0)) {
      throw new Error('[Cronus Hook] No-follow nonblocking hook reads are unsupported')
    }
    const fd = fs.openSync(hookPath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK)
    try {
      const stat = fs.fstatSync(fd)
      if (!stat.isFile() || stat.size !== expected.length) refuse()
      const buffer = Buffer.alloc(expected.length + 1)
      let bytes = 0
      while (bytes < buffer.length) {
        const read = fs.readSync(fd, buffer, bytes, buffer.length - bytes, null)
        if (read === 0) break
        bytes += read
      }
      const current = fs.lstatSync(hookPath)
      if (bytes !== expected.length || !buffer.subarray(0, bytes).equals(expected)
        || !current.isFile() || current.dev !== stat.dev || current.ino !== stat.ino) refuse()
      return fd
    } catch (err) {
      fs.closeSync(fd)
      throw err
    }
  }

  static installHook(
    targetDir: string = process.cwd(),
    hookType: 'pre-push' | 'pre-commit' = 'pre-push'
  ): GitHookResult {
    const hookPath = this.resolveHookPath(targetDir, hookType)
    resolveSafeDirectory(path.dirname(hookPath) + path.sep, true)

    const hookContent = this.hookContent(hookType)
    const existing = fs.lstatSync(hookPath, { throwIfNoEntry: false })
    const fd = existing
      ? this.openOwnedHook(hookPath, hookType)
      : fs.openSync(hookPath, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o755)
    try {
      if (!existing) fs.writeFileSync(fd, hookContent, 'utf8')
      fs.fchmodSync(fd, 0o755)
    } finally {
      fs.closeSync(fd)
    }

    return {
      success: true,
      hookPath,
      message: `Installed ${hookType} hook successfully at ${path.relative(targetDir, hookPath)}`
    }
  }

  private static hookContent(hookType: 'pre-push' | 'pre-commit'): string {
    return `#!/bin/sh
# Cronus SDLC Quality Gate Hook
echo "🛡️  [Cronus Guard] Executing Gate 4 self-verification before ${hookType}..."

if command -v cronus >/dev/null 2>&1; then
  CRONUS_BIN="cronus"
else
  CRONUS_BIN="npx cronus"
fi

$CRONUS_BIN verify .
EXIT_CODE=$?

if [ $EXIT_CODE -ne 0 ]; then
  echo ""
  echo "❌ [Cronus Quality Gate] Git ${hookType} blocked: verification failed."
  echo "💡 Tip: Run 'cronus fix' for automated LLM repair, or run 'cronus verify' to view diagnostics."
  exit $EXIT_CODE
fi

echo "✅ [Cronus Quality Gate] All verification checks passed clean."
exit 0
`

  }

  static uninstallHook(
    targetDir: string = process.cwd(),
    hookType: 'pre-push' | 'pre-commit' = 'pre-push'
  ): GitHookResult {
    const hookPath = this.resolveHookPath(targetDir, hookType)

    let existing: fs.Stats | undefined
    try {
      resolveSafeDirectory(path.dirname(hookPath) + path.sep)
      existing = fs.lstatSync(hookPath, { throwIfNoEntry: false })
    } catch (err) {
      if (!(typeof err === 'object' && err !== null && 'code' in err && err.code === 'ENOENT')) throw err
    }
    if (existing) {
      const fd = this.openOwnedHook(hookPath, hookType)
      try {
        fs.unlinkSync(hookPath)
      } finally {
        fs.closeSync(fd)
      }
      return {
        success: true,
        hookPath,
        message: `Removed ${hookType} hook from ${path.relative(targetDir, hookPath)}`
      }
    }

    return {
      success: true,
      hookPath,
      message: `No ${hookType} hook found at ${path.relative(targetDir, hookPath)}`
    }
  }

  static isHookInstalled(
    targetDir: string = process.cwd(),
    hookType: 'pre-push' | 'pre-commit' = 'pre-push'
  ): boolean {
    this.assertHookInput(targetDir, hookType)
    let fd: number | undefined
    try {
      const hookPath = this.resolveHookPath(targetDir, hookType)
      resolveSafeDirectory(path.dirname(hookPath) + path.sep)
      const existing = fs.lstatSync(hookPath, { throwIfNoEntry: false })
      if (!existing?.isFile() || (existing.mode & 0o111) === 0) return false
      fd = this.openOwnedHook(hookPath, hookType)
      const stat = fs.fstatSync(fd)
      if ((stat.mode & 0o111) === 0) return false
      fs.accessSync(hookPath, fs.constants.X_OK)
      return true
    } catch {
      return false
    } finally {
      if (fd !== undefined) fs.closeSync(fd)
    }
  }
}
