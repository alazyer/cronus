import fs from 'node:fs'
import path from 'node:path'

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

    const hookContent = `#!/bin/sh
# FDE SDLC Quality Gate Hook
echo "🛡️  [FDE Guard] Executing Gate 4 self-verification before ${hookType}..."

if command -v fde >/dev/null 2>&1; then
  FDE_BIN="fde"
else
  FDE_BIN="npx fde"
fi

$FDE_BIN verify .
EXIT_CODE=$?

if [ $EXIT_CODE -ne 0 ]; then
  echo ""
  echo "❌ [FDE Quality Gate] Git ${hookType} blocked: verification failed."
  echo "💡 Tip: Run 'fde fix' for automated LLM repair, or run 'fde verify' to view diagnostics."
  exit $EXIT_CODE
fi

echo "✅ [FDE Quality Gate] All verification checks passed clean."
exit 0
`

    fs.writeFileSync(hookPath, hookContent, 'utf-8')
    fs.chmodSync(hookPath, 0o755)

    return {
      success: true,
      hookPath,
      message: `Installed ${hookType} hook successfully at ${path.relative(targetDir, hookPath)}`
    }
  }

  static uninstallHook(
    targetDir: string = process.cwd(),
    hookType: 'pre-push' | 'pre-commit' = 'pre-push'
  ): GitHookResult {
    const hooksDir = this.getHooksDir(targetDir)
    const hookPath = path.join(hooksDir, hookType)

    if (fs.existsSync(hookPath)) {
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
}
