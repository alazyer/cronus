import { afterEach, describe, it, expect, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { request } from 'node:http'
import { createCronusKernel } from '../src/kernel.js'
import { AutoRepairEngine } from '../src/auto-repair.js'
import { CronusDashboardServer } from '../src/dashboard.js'
import { GitHookManager } from '../src/git-hook.js'
import { DeliveryPipeline } from '../src/delivery-pipeline.js'
import { WorkspaceStatusInspector, hasActiveSignoff } from '../src/status.js'
import { CronusDoctor } from '../src/doctor.js'

describe('Cronus Advanced Feature Extensions', () => {
  afterEach(() => vi.restoreAllMocks())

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

    it.each(['parent', 'absolute', 'symlink', 'metadata', 'protected'])(
      'rejects %s repair before applying any file in the batch',
      async kind => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cronus-repair-boundary-'))
        const root = path.join(dir, 'project')
        fs.mkdirSync(root)
        fs.writeFileSync(path.join(root, 'first.ts'), 'original')
        const outside = path.join(dir, 'outside.ts')
        fs.writeFileSync(outside, 'outside')
        fs.symlinkSync(outside, path.join(root, 'link.ts'))
        const invalid = kind === 'parent' ? '../outside.ts'
          : kind === 'absolute' ? outside
          : kind === 'symlink' ? 'link.ts'
          : kind === 'metadata' ? '.git/config' : '.env'
        try {
          const kernel = await createCronusKernel()
          vi.spyOn(kernel.verifier, 'verify').mockResolvedValue({
            ok: false, totalDurationMs: 1, stages: {}, tsDiagnostics: [],
            testFailures: [], feedbackPrompt: 'Fix first.ts', summary: 'FAIL'
          })
          vi.spyOn(kernel.llm, 'generateText').mockResolvedValue(JSON.stringify({
            files: [
              { path: 'first.ts', content: 'changed' },
              { path: invalid, content: 'forbidden' }
            ]
          }))
          await expect(new AutoRepairEngine(kernel).repair({
            targetDir: root, maxRetries: 1, onIteration: () => {}
          })).rejects.toThrow()
          expect(fs.readFileSync(path.join(root, 'first.ts'), 'utf8')).toBe('original')
          expect(fs.readFileSync(outside, 'utf8')).toBe('outside')
        } finally {
          fs.rmSync(dir, { recursive: true, force: true })
        }
      }
    )

    it.each(['../outside.ts', '.git/config', '.env', 'link.ts'])(
      'rejects diagnostic path %s before sending source to the model',
      async diagnosticPath => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cronus-repair-diagnostic-'))
        const root = path.join(dir, 'project')
        fs.mkdirSync(root)
        fs.writeFileSync(path.join(dir, 'outside.ts'), 'private source')
        fs.symlinkSync('../outside.ts', path.join(root, 'link.ts'))
        try {
          const kernel = await createCronusKernel()
          vi.spyOn(kernel.verifier, 'verify').mockResolvedValue({
            ok: false, totalDurationMs: 1, stages: {}, testFailures: [],
            tsDiagnostics: [{
              file: diagnosticPath, line: 1, col: 1, code: 'TS2322',
              severity: 'error', message: 'Invalid type', raw: 'diagnostic'
            }],
            feedbackPrompt: 'Invalid type', summary: 'FAIL'
          })
          const model = vi.spyOn(kernel.llm, 'generateText')
          await expect(new AutoRepairEngine(kernel).repair({
            targetDir: root, maxRetries: 1, onIteration: () => {}
          })).rejects.toThrow()
          expect(model).not.toHaveBeenCalled()
        } finally {
          fs.rmSync(dir, { recursive: true, force: true })
        }
      }
    )

    it('keeps valid absolute diagnostics inside the selected project', async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cronus-repair-scoped-'))
      const source = path.join(dir, 'source.ts')
      fs.writeFileSync(source, 'export const value = "wrong"')
      try {
        const kernel = await createCronusKernel()
        vi.spyOn(kernel.verifier, 'verify')
          .mockResolvedValueOnce({
            ok: false, totalDurationMs: 1, stages: {}, testFailures: [],
            tsDiagnostics: [{
              file: source, line: 1, col: 1, code: 'TS2322',
              severity: 'error', message: 'Invalid type', raw: 'diagnostic'
            }],
            feedbackPrompt: 'Invalid type', summary: 'FAIL'
          })
          .mockResolvedValueOnce({
            ok: true, totalDurationMs: 1, stages: {}, tsDiagnostics: [],
            testFailures: [], feedbackPrompt: '', summary: 'PASS'
          })
        const model = vi.spyOn(kernel.llm, 'generateText').mockResolvedValue(JSON.stringify({
          files: [{ path: 'source.ts', content: 'export const value = 1' }]
        }))
        const result = await new AutoRepairEngine(kernel).repair({
          targetDir: dir, maxRetries: 1, onIteration: () => {}
        })
        expect(result.fixed).toBe(true)
        expect(model).toHaveBeenCalledWith(expect.stringContaining('export const value = "wrong"'))
        expect(fs.readFileSync(source, 'utf8')).toBe('export const value = 1')
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
      }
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

    it('rejects foreign hosts and origins before running dashboard actions', async () => {
      const kernel = await createCronusKernel()
      const verify = vi.spyOn(kernel.verifier, 'verify').mockResolvedValue({
        ok: true, totalDurationMs: 1, stages: {}, tsDiagnostics: [],
        testFailures: [], feedbackPrompt: '', summary: 'PASS'
      })
      const running = await new CronusDashboardServer(kernel).start(0)
      try {
        for (const headers of [
          { Origin: 'https://foreign.invalid' },
          { Origin: 'null' }
        ]) {
          const response = await fetch(`${running.url}/api/action/verify`, {
            method: 'POST', headers
          })
          expect(response.status).toBe(403)
          expect(response.headers.get('access-control-allow-origin')).toBeNull()
        }
        const foreignHostStatus = await new Promise<number | undefined>((resolve, reject) => {
          const req = request(`${running.url}/api/action/verify`, {
            method: 'POST', headers: { Host: `foreign.invalid:${running.port}` }
          }, res => {
            res.resume()
            res.on('end', () => resolve(res.statusCode))
          })
          req.on('error', reject)
          req.end()
        })
        expect(foreignHostStatus).toBe(403)
        expect(verify).not.toHaveBeenCalled()
        const response = await fetch(`${running.url}/api/action/verify`, {
          method: 'POST', headers: { Origin: running.url }
        })
        expect(response.status).toBe(200)
        expect(verify).toHaveBeenCalledOnce()
        expect(new URL(running.url).hostname).toBe('127.0.0.1')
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

    it('preserves unrelated hooks and user replacements of owned hooks', async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cronus-hook-ownership-'))
      const hooks = path.join(dir, '.git', 'hooks')
      fs.mkdirSync(hooks, { recursive: true })
      const target = path.join(hooks, 'pre-push')
      const userHook = '#!/bin/sh\necho user verification\n'
      try {
        fs.writeFileSync(target, userHook)
        expect(() => GitHookManager.installHook(dir)).toThrow()
        expect(() => GitHookManager.uninstallHook(dir)).toThrow()
        const pipeline = new DeliveryPipeline(await createCronusKernel())
        expect(() => pipeline.initProject(dir)).toThrow('non-owned or modified hook')
        expect(fs.readFileSync(target, 'utf8')).toBe(userHook)
        fs.unlinkSync(target)
        GitHookManager.installHook(dir)
        expect(GitHookManager.installHook(dir).success).toBe(true)
        fs.writeFileSync(target, userHook)
        expect(() => GitHookManager.uninstallHook(dir)).toThrow()
        expect(fs.readFileSync(target, 'utf8')).toBe(userHook)
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    })

    it('never follows a hook symlink during install or uninstall', () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cronus-hook-link-'))
      const hooks = path.join(dir, '.git', 'hooks')
      fs.mkdirSync(hooks, { recursive: true })
      const original = path.join(dir, 'original')
      fs.writeFileSync(original, 'user hook')
      fs.symlinkSync(original, path.join(hooks, 'pre-push'))
      try {
        expect(() => GitHookManager.installHook(dir)).toThrow()
        expect(() => GitHookManager.uninstallHook(dir)).toThrow()
        expect(fs.readFileSync(original, 'utf8')).toBe('user hook')
        expect(fs.lstatSync(path.join(hooks, 'pre-push')).isSymbolicLink()).toBe(true)
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    })
  })

  describe('Signoff Status & Dashboard Safety', () => {
    it('ignores symlinked signoff files in dashboard/status and rejects spoofed PASSED text in failed signoff reports', async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cronus-signoff-safety-'))
      const evidenceDir = path.join(dir, '.cronus-evidence')
      fs.mkdirSync(evidenceDir, { recursive: true })
      const secretFile = path.join(dir, 'outside-secret.txt')
      fs.writeFileSync(secretFile, 'TOP_SECRET_OUTSIDE_CONTENT')
      const signoffPath = path.join(evidenceDir, 'DELIVERY_SIGNOFF.md')
      fs.symlinkSync(secretFile, signoffPath)

      const kernel = await createCronusKernel()
      vi.spyOn(kernel.evidence, 'captureSnapshot').mockResolvedValue({
        branch: 'main',
        commitSha: '12345678',
        files: [],
        totalInsertions: 0,
        totalDeletions: 0,
        rawDiff: '',
        summary: ''
      })
      const running = await new CronusDashboardServer(kernel, dir).start(0)
      try {
        // Dashboard must not read symlinked DELIVERY_SIGNOFF.md
        const res = await fetch(`${running.url}/api/status`)
        expect(res.status).toBe(200)
        const payload = await res.json() as { signoffExists: boolean; signoffSummary: string }
        expect(payload.signoffExists).toBe(false)
        expect(payload.signoffSummary).not.toContain('TOP_SECRET_OUTSIDE_CONTENT')

        // Status inspector, doctor & hasActiveSignoff ignore symlinked signoff
        expect(hasActiveSignoff(dir)).toBe(false)
        const inspector = new WorkspaceStatusInspector(kernel)
        const symlinkStatus = await inspector.inspect(dir)
        expect(symlinkStatus.lastSignoffTime).toBeUndefined()
        const doctorReport = await new CronusDoctor(kernel).diagnose(dir)
        expect(doctorReport.items.find(i => i.name === 'Client Signoff Pack')?.status).toBe('warn')

        // Failed report mentioning PASSED in goal must not be marked lastSignoffPassed=true
        fs.unlinkSync(signoffPath)
        fs.writeFileSync(
          signoffPath,
          '# Cronus Delivery Signoff Package\n\n**Mission / Goal:** Fix PASSED badge\n**Delivery Status:** 🔴 VERIFICATION FAILED\n'
        )
        expect(hasActiveSignoff(dir)).toBe(true)
        const failedStatus = await inspector.inspect(dir)
        expect(failedStatus.lastSignoffPassed).toBe(false)
      } finally {
        await running.close()
        fs.rmSync(dir, { recursive: true, force: true })
      }
    })
  })
})
