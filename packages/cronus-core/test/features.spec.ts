import { describe, it, expect, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { createCronusKernel } from '../src/kernel.js'
import { AutoRepairEngine } from '../src/auto-repair.js'
import { CronusDashboardServer } from '../src/dashboard.js'
import { GitHookManager } from '../src/git-hook.js'

describe('Cronus Advanced Feature Extensions', () => {
  describe('AutoRepairEngine', () => {
    it('parses repaired files from JSON format', async () => {
      const kernel = await createCronusKernel()
      const engine = new AutoRepairEngine(kernel)

      const jsonResponse = JSON.stringify({
        explanation: 'Fixed type mismatch',
        files: [
          { path: 'src/index.ts', content: 'export const hello = "world";' }
        ]
      })

      const files = engine.parseRepairedFiles(jsonResponse)
      expect(files).toHaveLength(1)
      expect(files[0]?.relativePath).toBe('src/index.ts')
      expect(files[0]?.content).toBe('export const hello = "world";')
    })

    it('parses repaired files from markdown code block format', async () => {
      const kernel = await createCronusKernel()
      const engine = new AutoRepairEngine(kernel)

      const mdResponse = `
Here is the fix for the route:
### FILE: src/routes.ts
\`\`\`typescript
export function getRoute() { return 200; }
\`\`\`
`
      const files = engine.parseRepairedFiles(mdResponse)
      expect(files).toHaveLength(1)
      expect(files[0]?.relativePath).toBe('src/routes.ts')
      expect(files[0]?.content.trim()).toBe('export function getRoute() { return 200; }')
    })

    it('returns immediately with 0 iterations if target is already clean', async () => {
      const kernel = await createCronusKernel()
      const engine = new AutoRepairEngine(kernel)

      // Mock verifier to report ok: true
      vi.spyOn(kernel.verifier, 'verify').mockResolvedValueOnce({
        ok: true,
        totalDurationMs: 50,
        stages: {},
        tsDiagnostics: [],
        testFailures: [],
        feedbackPrompt: '',
        summary: 'All clean'
      })

      const res = await engine.repair({ targetDir: '.' })
      expect(res.fixed).toBe(true)
      expect(res.iterations).toBe(0)
    })
  })

  describe('CronusDashboardServer', () => {
    it('launches local HTTP server and responds to HTML and status API', async () => {
      const kernel = await createCronusKernel()
      const server = new CronusDashboardServer(kernel, path.resolve('.'))

      // Listen on ephemeral port (0)
      const running = await server.start(0)
      expect(running.port).toBeGreaterThan(0)

      try {
        // Test root HTML
        const htmlRes = await fetch(`${running.url}/`)
        expect(htmlRes.status).toBe(200)
        const htmlText = await htmlRes.text()
        expect(htmlText).toContain('Cronus SDLC Delivery Dashboard')

        // Test API status
        const statusRes = await fetch(`${running.url}/api/status`)
        expect(statusRes.status).toBe(200)
        const statusJson = await statusRes.json()
        expect(statusJson.targetDir).toBeDefined()
        expect(Array.isArray(statusJson.routes)).toBe(true)
      } finally {
        await running.close()
      }
    })
  })

  describe('GitHookManager', () => {
    it('installs and uninstalls git pre-push quality gate hook', () => {
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cronus-hook-test-'))
      const gitHooksDir = path.join(tempDir, '.git', 'hooks')
      fs.mkdirSync(gitHooksDir, { recursive: true })

      try {
        const installResult = GitHookManager.installHook(tempDir, 'pre-push')
        expect(installResult.success).toBe(true)
        expect(fs.existsSync(installResult.hookPath)).toBe(true)

        const content = fs.readFileSync(installResult.hookPath, 'utf-8')
        expect(content).toContain('Cronus SDLC Quality Gate Hook')
        expect(content).toContain('verify')

        const uninstallResult = GitHookManager.uninstallHook(tempDir, 'pre-push')
        expect(uninstallResult.success).toBe(true)
        expect(fs.existsSync(installResult.hookPath)).toBe(false)
      } finally {
        fs.rmSync(tempDir, { recursive: true, force: true })
      }
    })
  })
})
