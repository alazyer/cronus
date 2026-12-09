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
    const gitDir = path.join(targetDir, '.git')
    if (!fs.existsSync(gitDir)) {
      throw new Error(`Target directory "${targetDir}" is not a git repository (missing .git directory).`)
    }
    const hooksDir = path.join(gitDir, 'hooks')
    if (!fs.existsSync(hooksDir)) {
      fs.mkdirSync(hooksDir, { recursive: true })
    }
    return hooksDir
  }

  static installHook(
    targetDir: string = process.cwd(),
    hookType: 'pre-push' | 'pre-commit' = 'pre-push'
  ): GitHookResult {
    const hooksDir = this.getHooksDir(targetDir)
    const hookPath = path.join(hooksDir, hookType)

    const hookContent = this.hookContent(hookType)
    const existing = fs.lstatSync(hookPath, { throwIfNoEntry: false })
    if (existing) {
      if (!existing.isFile() || fs.readFileSync(hookPath, 'utf8') !== hookContent) {
        throw new Error(`[Cronus Hook] Refusing to overwrite a non-owned or modified hook: ${hookPath}`)
      }
    } else {
      fs.writeFileSync(hookPath, hookContent, { flag: 'wx', mode: 0o755 })
    }
    fs.chmodSync(hookPath, 0o755)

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
    const hooksDir = this.getHooksDir(targetDir)
    const hookPath = path.join(hooksDir, hookType)

    const existing = fs.lstatSync(hookPath, { throwIfNoEntry: false })
    if (existing) {
      if (!existing.isFile() || fs.readFileSync(hookPath, 'utf8') !== this.hookContent(hookType)) {
        throw new Error(`[Cronus Hook] Refusing to remove a non-owned or modified hook: ${hookPath}`)
      }
      fs.unlinkSync(hookPath)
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
    if (typeof targetDir !== 'string' || !targetDir.trim() || targetDir.includes('\0')) {
      throw new Error('[Cronus Hook] Target directory must be a non-empty path')
    }
    if (hookType !== 'pre-push' && hookType !== 'pre-commit') {
      throw new Error('[Cronus Hook] Unsupported hook type')
    }
    let fd: number | undefined
    try {
      const root = path.resolve(targetDir)
      const gitPath = execFileSync('git', [
        '-C', root, 'rev-parse', '--git-path', `hooks/${hookType}`
      ], {
        encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5_000, maxBuffer: 16 * 1024
      }).replace(/\n$/, '')
      if (!gitPath) return false
      // --path-format resolves symlinks, hiding the unsafe path before inspection.
      const hookPath = path.resolve(root, gitPath)
      resolveSafeDirectory(path.dirname(hookPath) + path.sep)
      const expected = Buffer.from(this.hookContent(hookType), 'utf8')
      const existing = fs.lstatSync(hookPath, { throwIfNoEntry: false })
      if (!existing?.isFile() || existing.size !== expected.length || (existing.mode & 0o111) === 0) return false
      fd = fs.openSync(hookPath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK)
      const stat = fs.fstatSync(fd)
      if (!stat.isFile() || stat.size !== expected.length || (stat.mode & 0o111) === 0) return false
      fs.accessSync(hookPath, fs.constants.X_OK)
      const buffer = Buffer.alloc(expected.length + 1)
      let bytes = 0
      while (bytes < buffer.length) {
        const read = fs.readSync(fd, buffer, bytes, buffer.length - bytes, null)
        if (read === 0) break
        bytes += read
      }
      return bytes === expected.length && buffer.subarray(0, bytes).equals(expected)
    } catch {
      return false
    } finally {
      if (fd !== undefined) fs.closeSync(fd)
    }
  }
}
