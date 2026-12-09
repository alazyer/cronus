import { afterEach, describe, it, expect, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { request } from 'node:http'
import { runInNewContext } from 'node:vm'
import { execFileSync } from 'node:child_process'
import { createCronusKernel } from '../src/kernel.js'
import { AutoRepairEngine, deduplicateRepairedFiles, hasFileBeenRepaired } from '../src/auto-repair.js'
import { CronusDashboardServer } from '../src/dashboard.js'
import { GitHookManager } from '../src/git-hook.js'
import { DeliveryPipeline } from '../src/delivery-pipeline.js'
import { WorkspaceStatusInspector, hasActiveSignoff } from '../src/status.js'
import { CronusDoctor } from '../src/doctor.js'

describe('Cronus Advanced Feature Extensions', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
  })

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

    it('parses balanced JSON with surrounding braces and 4-backtick FILE blocks containing inner triple backticks', async () => {
      const kernel = await createCronusKernel()
      const engine = new AutoRepairEngine(kernel)

      const noisyJson = 'Note {ignore me}: {"files":[{"path":123,"content":"skip"},{"path":"src/a.ts","content":"const s = \\"}\\";"}]} tail {also ignore}'
      expect(engine.parseRepairedFiles(noisyJson)).toEqual([
        { relativePath: 'src/a.ts', content: 'const s = "}";' }
      ])

      const mdWithInnerFences = [
        '### FILE: src/doc.ts',
        '````typescript',
        'export const md = `',
        '```ts',
        'const x = 1',
        '```',
        '`;',
        '````',
        'FILE: src/empty.ts',
        '```ts',
        '```'
      ].join('\n')
      expect(engine.parseRepairedFiles(mdWithInnerFences)).toEqual([
        { relativePath: 'src/doc.ts', content: 'export const md = `\n```ts\nconst x = 1\n```\n`;' },
        { relativePath: 'src/empty.ts', content: '' }
      ])
    })

    it('redacts secrets in feedbackPrompt, uses dynamic prompt fences, and refuses secret-bearing source files before LLM call', async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cronus-repair-secrets-'))
      const cleanSource = path.join(dir, 'doc.ts')
      const secretSource = path.join(dir, 'creds.ts')
      const token = 'ghp_' + 'Q'.repeat(36)
      fs.writeFileSync(cleanSource, 'export const sample = "```md\\nhi\\n```"')
      fs.writeFileSync(secretSource, `export const tok = "${token}"`)
      try {
        const kernel = await createCronusKernel()
        const engine = new AutoRepairEngine(kernel)

        // 1. Feedback secret is redacted & triple backticks in source get 4-backtick prompt fence
        vi.spyOn(kernel.verifier, 'verify')
          .mockResolvedValueOnce({
            ok: false, totalDurationMs: 1, stages: {}, testFailures: [],
            tsDiagnostics: [{ file: 'doc.ts', line: 1, col: 1, code: 'TS2322', severity: 'error', message: 'err', raw: 'err' }],
            feedbackPrompt: `Auth test failed with ${token}`, summary: 'FAIL'
          })
          .mockResolvedValueOnce({
            ok: true, totalDurationMs: 1, stages: {}, tsDiagnostics: [],
            testFailures: [], feedbackPrompt: '', summary: 'PASS'
          })
        const model = vi.spyOn(kernel.llm, 'generateText').mockResolvedValueOnce(JSON.stringify({
          files: [{ path: 'doc.ts', content: 'export const sample = "fixed"' }]
        }))
        const res = await engine.repair({ targetDir: dir, maxRetries: 1, onIteration: () => {} })
        expect(res.fixed).toBe(true)
        const sentPrompt = model.mock.calls[0]?.[0] ?? ''
        expect(sentPrompt).not.toContain(token)
        expect(sentPrompt).toContain('[REDACTED_GITHUB_TOKEN]')
        expect(sentPrompt).toContain('````typescript')

        // 2. Source file containing secret aborts BEFORE calling LLM
        vi.spyOn(kernel.verifier, 'verify').mockResolvedValueOnce({
          ok: false, totalDurationMs: 1, stages: {}, testFailures: [],
          tsDiagnostics: [{ file: 'creds.ts', line: 1, col: 1, code: 'TS2322', severity: 'error', message: 'err', raw: 'err' }],
          feedbackPrompt: 'Type error in creds.ts', summary: 'FAIL'
        })
        await expect(engine.repair({ targetDir: dir, maxRetries: 1, onIteration: () => {} })).rejects.toThrow('secret credentials')
        expect(model).toHaveBeenCalledTimes(1)
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    })

    it('rejects duplicate targets, directory targets, invalid maxRetries, and rolls back batch on write failure', async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cronus-repair-rollback-'))
      fs.mkdirSync(path.join(dir, 'subdir'))
      fs.writeFileSync(path.join(dir, 'a.ts'), 'original-a')
      try {
        const kernel = await createCronusKernel()
        const engine = new AutoRepairEngine(kernel)

        await expect(engine.repair({ targetDir: dir, maxRetries: -1, onIteration: () => {} })).rejects.toThrow('non-negative integer')
        await expect(engine.repair({ targetDir: dir, maxRetries: 1.5, onIteration: () => {} })).rejects.toThrow('non-negative integer')

        const failReport = {
          ok: false, totalDurationMs: 1, stages: {}, tsDiagnostics: [],
          testFailures: [], feedbackPrompt: 'Fix', summary: 'FAIL'
        }
        vi.spyOn(kernel.verifier, 'verify').mockResolvedValue(failReport)

        // Duplicate target paths in same batch rejected upfront
        vi.spyOn(kernel.llm, 'generateText').mockResolvedValueOnce(JSON.stringify({
          files: [
            { path: 'a.ts', content: 'changed-1' },
            { path: './a.ts', content: 'changed-2' }
          ]
        }))
        await expect(engine.repair({ targetDir: dir, maxRetries: 1, onIteration: () => {} })).rejects.toThrow('duplicate repair target')
        expect(fs.readFileSync(path.join(dir, 'a.ts'), 'utf8')).toBe('original-a')

        // Existing directory target rejected upfront
        vi.spyOn(kernel.llm, 'generateText').mockResolvedValueOnce(JSON.stringify({
          files: [
            { path: 'a.ts', content: 'changed-1' },
            { path: 'subdir', content: 'cannot overwrite dir' }
          ]
        }))
        await expect(engine.repair({ targetDir: dir, maxRetries: 1, onIteration: () => {} })).rejects.toThrow('not a regular file')
        expect(fs.readFileSync(path.join(dir, 'a.ts'), 'utf8')).toBe('original-a')

        // Mid-batch write failure rolls back earlier writes and newly created nested file/dir
        vi.spyOn(kernel.llm, 'generateText').mockResolvedValueOnce(JSON.stringify({
          files: [
            { path: 'a.ts', content: 'changed-a' },
            { path: 'newdir/b.ts', content: 'created-b' },
            { path: 'c.ts', content: 'fails-c' }
          ]
        }))
        const origRename = fs.renameSync
        let renameCount = 0
        vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
          renameCount++
          if (renameCount === 3) throw new Error('Simulated ENOSPC on 3rd file')
          return origRename(from, to)
        })
        await expect(engine.repair({ targetDir: dir, maxRetries: 1, onIteration: () => {} })).rejects.toThrow('Simulated ENOSPC')
        expect(fs.readFileSync(path.join(dir, 'a.ts'), 'utf8')).toBe('original-a')
        expect(fs.existsSync(path.join(dir, 'newdir', 'b.ts'))).toBe(false)
        expect(fs.existsSync(path.join(dir, 'newdir'))).toBe(false)

        // hasFileBeenRepaired respects path boundaries and normalizes ./ and .. segments
        const fakeResult = {
          fixed: true, iterations: 1, repairedFiles: ['src/my-index.ts'],
          summary: 'ok', finalVerification: failReport
        }
        expect(hasFileBeenRepaired(fakeResult, 'index.ts')).toBe(false)
        expect(hasFileBeenRepaired(fakeResult, 'my-index.ts')).toBe(true)
        expect(hasFileBeenRepaired(fakeResult, './src/a/../my-index.ts')).toBe(true)
        expect(deduplicateRepairedFiles([
          { relativePath: './src/a.ts', content: 'v1' },
          { relativePath: 'src\\a.ts', content: 'v2' }
        ])).toHaveLength(1)
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    })

    it('enforces parser precedence, unclosed-fence safety, prose quotes, mode preservation, and batch integrity', async () => {
      const kernel = await createCronusKernel()
      const engine = new AutoRepairEngine(kernel)

      // P0-1: FILE: block containing embedded JSON {"files":[...]} must NOT be hijacked by JSON extractor
      const fixturePayload = [
        'FILE: test/parser.spec.ts',
        '```ts',
        'const sample = {"files":[{"path":"hijacked.ts","content":"bad"}]};',
        '```'
      ].join('\n')
      const parsedFixture = engine.parseRepairedFiles(fixturePayload)
      expect(parsedFixture).toEqual([{
        relativePath: 'test/parser.spec.ts',
        content: 'const sample = {"files":[{"path":"hijacked.ts","content":"bad"}]};'
      }])

      // P0-2: Unclosed 4-backtick block containing inner 3-backtick fence must be discarded (never truncated)
      const truncatedPayload = [
        'FILE: src/doc.ts',
        '````ts',
        'const x = `',
        '```',
        'inner',
        '```',
        '`;'
      ].join('\n')
      expect(engine.parseRepairedFiles(truncatedPayload)).toEqual([])

      // P2-2: Indented FILE: block parses cleanly
      const indentedPayload = '  ### FILE: src/indented.ts\n  ```ts\n  export const n = 1\n  ```'
      expect(engine.parseRepairedFiles(indentedPayload)).toEqual([
        { relativePath: 'src/indented.ts', content: '  export const n = 1' }
      ])

      // P1-1: Unmatched quote in prose before valid JSON still parses JSON cleanly
      const proseQuoteJson = 'Fixed unmatched " quote in line 10:\n{"files":[{"path":"src/ok.ts","content":"export const ok = 1"}]}'
      expect(engine.parseRepairedFiles(proseQuoteJson)).toEqual([
        { relativePath: 'src/ok.ts', content: 'export const ok = 1' }
      ])

      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cronus-repair-integrity-'))
      try {
        const failReport = {
          ok: false, totalDurationMs: 1, stages: {},
          tsDiagnostics: [{ file: 'script.sh', line: 1, col: 1, code: 'TS1', message: 'err', severity: 'error' as const, raw: 'err' }],
          testFailures: [], feedbackPrompt: 'fix', summary: 'FAIL'
        }
        const passReport = {
          ok: true, totalDurationMs: 1, stages: {},
          tsDiagnostics: [], testFailures: [], feedbackPrompt: '', summary: 'PASS'
        }

        // P2-1: Non-existent targetDir throws consistent error and aborts stateMachine
        await expect(engine.repair({ targetDir: path.join(dir, 'does-not-exist') }))
          .rejects.toThrow('targetDir must be an existing directory')
        expect(engine.stateMachine.state).toBe('aborted')

        // P1-3: Preserves executable mode (0o755) across patch
        const scriptPath = path.join(dir, 'script.sh')
        fs.writeFileSync(scriptPath, '#!/bin/sh\necho old\n', { mode: 0o755 })
        fs.chmodSync(scriptPath, 0o755)
        vi.spyOn(kernel.verifier, 'verify')
          .mockResolvedValueOnce(failReport)
          .mockResolvedValueOnce(passReport)
        vi.spyOn(kernel.llm, 'generateText').mockResolvedValueOnce(
          'FILE: ./script.sh\n```sh\n#!/bin/sh\necho new\n```'
        )
        const modeResult = await engine.repair({ targetDir: dir, maxRetries: 2, onIteration: () => {} })
        expect(modeResult.fixed).toBe(true)
        expect(modeResult.repairedFiles).toEqual(['script.sh'])
        expect(fs.statSync(scriptPath).mode & 0o777).toBe(0o755)

        // P1-5: Early abort on empty repairs reports exact iteration and abort summary
        vi.spyOn(kernel.verifier, 'verify').mockResolvedValue(failReport)
        vi.spyOn(kernel.llm, 'generateText').mockResolvedValueOnce('No code blocks here.')
        const abortResult = await engine.repair({ targetDir: dir, maxRetries: 5, onIteration: () => {} })
        expect(abortResult.fixed).toBe(false)
        expect(abortResult.iterations).toBe(1)
        expect(abortResult.finalState).toBe('aborted')
        expect(abortResult.summary).toContain('aborted at iteration 1')

        // maxRetries: 0 when failing exhausts immediately with 0 iterations
        const zeroResult = await engine.repair({ targetDir: dir, maxRetries: 0, onIteration: () => {} })
        expect(zeroResult.fixed).toBe(false)
        expect(zeroResult.iterations).toBe(0)
        expect(zeroResult.finalState).toBe('exhausted')

        // P1-2: Intra-batch file/dir prefix conflict & existing file-as-parent rejected BEFORE patching transition
        const states: string[] = []
        vi.spyOn(kernel.llm, 'generateText').mockResolvedValueOnce(JSON.stringify({
          files: [
            { path: 'pkg', content: 'file' },
            { path: 'pkg/index.ts', content: 'nested' }
          ]
        }))
        await expect(engine.repair({
          targetDir: dir, maxRetries: 1, onIteration: () => {},
          onStateTransition: e => states.push(e.to)
        })).rejects.toThrow('conflicting file and directory targets')
        expect(states).not.toContain('patching')

        fs.writeFileSync(path.join(dir, 'existing-file'), 'data')
        vi.spyOn(kernel.llm, 'generateText').mockResolvedValueOnce(JSON.stringify({
          files: [{ path: 'existing-file/sub.ts', content: 'x' }]
        }))
        await expect(engine.repair({ targetDir: dir, maxRetries: 1, onIteration: () => {} }))
          .rejects.toThrow('parent path is not a directory')

        // P0-3: Oversized existing repair target (> 2 MiB) rejected before reading original bytes
        const bigPath = path.join(dir, 'huge.ts')
        fs.writeFileSync(bigPath, Buffer.alloc(2 * 1024 * 1024 + 16, 0x61))
        vi.spyOn(kernel.llm, 'generateText').mockResolvedValueOnce(JSON.stringify({
          files: [{ path: 'huge.ts', content: 'export const small = 1' }]
        }))
        await expect(engine.repair({ targetDir: dir, maxRetries: 1, onIteration: () => {} }))
          .rejects.toThrow('exceeds')

        // Oversized LLM-generated content and secret-bearing LLM output rejected upfront
        vi.spyOn(kernel.llm, 'generateText').mockResolvedValueOnce(JSON.stringify({
          files: [{ path: 'out-big.ts', content: 'x'.repeat(2 * 1024 * 1024 + 16) }]
        }))
        await expect(engine.repair({ targetDir: dir, maxRetries: 1, onIteration: () => {} }))
          .rejects.toThrow('exceeds')

        vi.spyOn(kernel.llm, 'generateText').mockResolvedValueOnce(JSON.stringify({
          files: [{ path: 'out-secret.ts', content: 'export const t = "ghp_123456789012345678901234567890123456"' }]
        }))
        await expect(engine.repair({ targetDir: dir, maxRetries: 1, onIteration: () => {} }))
          .rejects.toThrow('secret credentials')
        expect(fs.existsSync(path.join(dir, 'out-secret.ts'))).toBe(false)
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    })
  })

  describe('CronusDashboardServer', () => {
    it('renders hostile topology as text with nonce CSP and working action handlers', async () => {
      const kernel = await createCronusKernel()
      const running = await new CronusDashboardServer(kernel).start(0)
      try {
        const response = await fetch(running.url)
        const html = await response.text()
        const nonce = html.match(/<script nonce="([^"]+)">/)?.[1]
        expect(nonce).toBeTruthy()
        expect(html).toContain(`<style nonce="${nonce}">`)
        const csp = response.headers.get('content-security-policy')
        expect(csp).toContain(`script-src 'nonce-${nonce}'`)
        expect(csp).toContain(`style-src 'nonce-${nonce}'`)
        expect(csp).toContain("frame-ancestors 'none'")
        expect(csp).not.toContain('unsafe-inline')
        expect(response.headers.get('cache-control')).toBe('no-store')
        expect(response.headers.get('x-content-type-options')).toBe('nosniff')
        expect(response.headers.get('x-frame-options')).toBe('DENY')
        expect(response.headers.get('referrer-policy')).toBe('no-referrer')
        expect(await (await fetch(running.url)).text()).not.toContain(`nonce="${nonce}"`)
        expect(html).not.toMatch(/innerHTML|onclick=|style="/)

        class Node {
          textContent = ''
          className = ''
          style: Record<string, string> = {}
          children: Node[] = []
          listeners: Record<string, () => void> = {}
          constructor(readonly tag: string) {}
          set innerHTML(_html: string) { throw new Error('HTML injection sink used') }
          replaceChildren(...children: Node[]) { this.children = children }
          addEventListener(event: string, callback: () => void) { this.listeners[event] = callback }
        }
        const ids = new Map<string, Node>()
        const get = (id: string) => {
          if (!ids.has(id)) ids.set(id, new Node('div'))
          return ids.get(id)!
        }
        const hostile = '<img src=x onerror="fetch(\'/api/action/verify\',{method:\'POST\'})">'
        const data = {
          targetDir: hostile, scannedFilesCount: 1, stacks: [hostile],
          routes: [{ method: hostile, path: hostile, framework: hostile }],
          types: [{ name: hostile, kind: hostile, properties: [hostile] }],
          signoffExists: true, signoffPassed: false
        }
        const browserFetch = vi.fn<(url: string, options?: { method: string }) => Promise<{ ok: boolean; json: () => Promise<unknown> }>>(async (url: string) => ({
          ok: true, json: async () => url === '/api/status' ? data : { ok: true, summary: hostile }
        }))
        const script = html.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/)?.[1]
        expect(script).toBeDefined()
        runInNewContext(script!, {
          document: { getElementById: get, createElement: (tag: string) => new Node(tag) },
          fetch: browserFetch
        })
        await vi.waitFor(() => expect(get('route-table').children).toHaveLength(1))
        expect(get('root-path').textContent).toBe(hostile)
        expect(get('stacks').children[0]?.textContent).toBe(hostile)
        expect(get('route-table').children[0]?.children.map(n => n.textContent)).toEqual([hostile, hostile, hostile])
        expect(get('type-table').children[0]?.children.map(n => n.textContent)).toEqual([hostile, hostile, hostile])
        expect(get('signoff-status').textContent).toContain('Not passed')
        expect(browserFetch).toHaveBeenCalledOnce()
        get('run-verify').listeners.click!()
        await vi.waitFor(() => expect(get('verify-output').textContent).toContain(hostile))
        expect(browserFetch).toHaveBeenCalledWith('/api/action/verify', { method: 'POST' })
        browserFetch.mockResolvedValueOnce({ ok: true, json: async () => ({ ok: false, summary: 'Failed checks', feedbackPrompt: hostile }) })
        get('run-verify').listeners.click!()
        await vi.waitFor(() => expect(get('verify-output').textContent).toContain('Failed checks'))
        expect(get('verify-output').textContent).toContain(hostile)
        await vi.waitFor(() => expect(browserFetch).toHaveBeenCalledTimes(5))
        get('run-ground').listeners.click!()
        await vi.waitFor(() => expect(browserFetch).toHaveBeenCalledWith('/api/action/ground', { method: 'POST' }))
        await vi.waitFor(() => expect(browserFetch).toHaveBeenCalledTimes(7))
        browserFetch.mockResolvedValueOnce({ ok: false, json: async () => ({ error: 'Action rejected' }) })
        get('run-verify').listeners.click!()
        await vi.waitFor(() => expect(get('verify-output').textContent).toContain('Action rejected'))
        browserFetch.mockRejectedValueOnce(new Error('Network unavailable'))
        get('run-ground').listeners.click!()
        await vi.waitFor(() => expect(get('verify-output').textContent).toContain('Network unavailable'))
      } finally {
        await running.close()
      }
    })

    it('honors custom evidence directories and redacts status, action and error payloads', async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cronus-dashboard-'))
      const kernel = await createCronusKernel()
      const secret = `sk-${'a'.repeat(40)}`
      const report = kernel.intel.scanDirectory(dir)
      report.topologySummary.frameworksDetected = [secret]
      vi.spyOn(kernel.intel, 'scanDirectory').mockReturnValue(report)
      const verification = {
        ok: true, totalDurationMs: 1, stages: {
          test: { stage: 'test' as const, command: secret, exitCode: 0, passed: true, durationMs: 1, stdout: secret, stderr: secret }
        },
        tsDiagnostics: [], testFailures: [], feedbackPrompt: secret, summary: secret
      }
      const verify = vi.spyOn(kernel.verifier, 'verify').mockResolvedValue(verification)
      const originalVerification = structuredClone(verification)
      vi.spyOn(DeliveryPipeline.prototype, 'executeGate1').mockResolvedValue({ report, topologyMarkdown: '' })
      fs.writeFileSync(path.join(dir, 'cronus.config.json'), JSON.stringify({ evidenceDir: 'proof' }))
      fs.mkdirSync(path.join(dir, 'proof'))
      fs.writeFileSync(path.join(dir, 'proof', 'DELIVERY_SIGNOFF.md'),
        `# Cronus Delivery Signoff Package\n\n**Delivery Status:** 🔴 VERIFICATION FAILED\n${'x'.repeat(390)} ${secret}`)
      const running = await new CronusDashboardServer(kernel, dir).start(0)
      try {
        const status = await (await fetch(`${running.url}/api/status`)).json()
        expect(status.signoffExists).toBe(true)
        expect(status.signoffPassed).toBe(false)
        expect(status.signoffSummary).not.toContain('sk-')
        expect(JSON.stringify(status)).not.toContain(secret)
        expect(status.stacks[0]).toContain('REDACTED')
        fs.writeFileSync(path.join(dir, 'proof', 'DELIVERY_SIGNOFF.md'),
          '**Delivery Status:** 🟢 PASSED & VERIFIED\n| **Automated Test Suite** | ✅ Passed | 1ms |\n- [x] **PASS** Works\n')
        const passedStatus = await (await fetch(`${running.url}/api/status`)).json()
        expect(passedStatus.signoffExists).toBe(true)
        expect(passedStatus.signoffPassed).toBe(true)
        for (const action of ['verify', 'ground']) {
          const response = await fetch(`${running.url}/api/action/${action}`, {
            method: 'POST', headers: { Origin: running.url }
          })
          expect(response.status).toBe(200)
          const text = await response.text()
          expect(text).not.toContain(secret)
          expect(text).toContain('REDACTED')
          expect(() => JSON.parse(text)).not.toThrow()
        }
        verify.mockRejectedValueOnce(new Error(secret))
        const failed = await fetch(`${running.url}/api/action/verify`, { method: 'POST', headers: { Origin: running.url } })
        expect(failed.status).toBe(500)
        expect(await failed.text()).not.toContain(secret)
        vi.spyOn(kernel.intel, 'scanDirectory').mockImplementationOnce(() => { throw new Error(secret) })
        const failedStatus = await fetch(`${running.url}/api/status`)
        expect(failedStatus.status).toBe(500)
        expect(await failedStatus.text()).not.toContain(secret)
        expect(verification).toEqual(originalVerification)
      } finally {
        await running.close()
        fs.rmSync(dir, { recursive: true, force: true })
      }
    })

    it('rejects untrusted, wrong-method and body-bearing requests before actions', async () => {
      const kernel = await createCronusKernel()
      const verify = vi.spyOn(kernel.verifier, 'verify')
      const ground = vi.spyOn(DeliveryPipeline.prototype, 'executeGate1')
      const running = await new CronusDashboardServer(kernel).start(0)
      try {
        for (const headers of [
          {},
          { Origin: running.url, 'Sec-Fetch-Site': 'same-site' },
          { Origin: running.url, 'Sec-Fetch-Site': 'cross-site' },
          { Origin: running.url, 'Sec-Fetch-Site': 'none' },
          { Origin: running.url, Referer: 'https://foreign.invalid/' },
          { Origin: running.url, Referer: 'not a URL' }
        ]) {
          expect((await fetch(`${running.url}/api/action/verify`, { method: 'POST', headers })).status).toBe(403)
        }
        for (const url of ['/', '/index.html', '/api/status', '/api/action/verify']) {
          const response = await fetch(`${running.url}${url}`, { method: 'PUT' })
          expect(response.status).toBe(405)
          expect(response.headers.get('allow')).toContain(url.includes('action') ? 'POST' : 'GET')
          expect(response.headers.get('cache-control')).toBe('no-store')
        }
        expect((await fetch(`${running.url}/`, { method: 'HEAD' })).status).toBe(200)
        const options = await fetch(`${running.url}/api/action/verify`, { method: 'OPTIONS' })
        expect(options.status).toBe(204)
        expect(options.headers.get('allow')).toBe('POST, OPTIONS')
        for (const action of ['verify', 'ground']) {
          expect((await fetch(`${running.url}/api/action/${action}`, {
            method: 'POST', headers: { Origin: running.url }, body: 'x'.repeat(2048)
          })).status).toBe(413)
        }
        const chunked = await new Promise<number | undefined>((resolve, reject) => {
          const req = request(`${running.url}/api/action/verify`, {
            method: 'POST', headers: { Origin: running.url, 'Transfer-Encoding': 'chunked' }
          }, res => { res.resume(); res.on('end', () => resolve(res.statusCode)) })
          req.on('error', reject)
          req.end('x')
        })
        expect(chunked).toBe(413)
        expect(verify).not.toHaveBeenCalled()
        expect(ground).not.toHaveBeenCalled()
      } finally {
        await running.close()
      }
    })

    it('guards ports, duplicate starts, concurrent actions and restart/close lifecycle', async () => {
      const kernel = await createCronusKernel()
      for (const dir of ['', '\0']) expect(() => new CronusDashboardServer(kernel, dir)).toThrow()
      const server = new CronusDashboardServer(kernel)
      for (const port of [-1, 65536, 0.5, NaN]) await expect(server.start(port)).rejects.toThrow('port')
      const running = await server.start(0)
      await expect(server.start(0)).rejects.toThrow('already started')
      const conflict = new CronusDashboardServer(kernel)
      await expect(conflict.start(running.port)).rejects.toThrow()
      expect(conflict.isRunning()).toBe(false)
      const retry = await conflict.start(0)
      await retry.close()
      const result = { ok: true, totalDurationMs: 1, stages: {}, tsDiagnostics: [], testFailures: [], feedbackPrompt: '', summary: 'PASS' }
      let release!: () => void
      const blocked = new Promise<void>(resolve => { release = resolve })
      const verify = vi.spyOn(kernel.verifier, 'verify').mockImplementation(async () => { await blocked; return result })
      const ground = vi.spyOn(DeliveryPipeline.prototype, 'executeGate1')
      const first = fetch(`${running.url}/api/action/verify`, { method: 'POST', headers: { Origin: running.url, 'Sec-Fetch-Site': 'same-origin' } })
      try {
        await vi.waitFor(() => expect(verify).toHaveBeenCalledOnce())
        for (const action of ['verify', 'ground']) {
          expect((await fetch(`${running.url}/api/action/${action}`, {
            method: 'POST', headers: { Origin: running.url }
          })).status).toBe(409)
        }
        expect(ground).not.toHaveBeenCalled()
        release()
        expect((await first).status).toBe(200)
        expect((await fetch(`${running.url}/api/action/verify`, { method: 'POST', headers: { Origin: running.url } })).status).toBe(200)
        let releaseGround!: () => void
        const groundBlocked = new Promise<void>(resolve => { releaseGround = resolve })
        ground.mockImplementationOnce(async () => {
          await groundBlocked
          return {
            report: { scannedFilesCount: 0, types: [], routes: [], components: [], topologySummary: {
              totalTypes: 0, totalRoutes: 0, totalComponents: 0, frameworksDetected: []
            } },
            topologyMarkdown: ''
          }
        })
        const firstGround = fetch(`${running.url}/api/action/ground`, { method: 'POST', headers: { Origin: running.url } })
        try {
          await vi.waitFor(() => expect(ground).toHaveBeenCalledOnce())
          expect((await fetch(`${running.url}/api/action/verify`, { method: 'POST', headers: { Origin: running.url } })).status).toBe(409)
        } finally {
          releaseGround()
          expect((await firstGround).status).toBe(200)
        }
      } finally {
        release()
        await first
        await Promise.all([running.close(), running.close()])
      }
      expect(server.isRunning()).toBe(false)
      const restarted = await server.start(0)
      await running.close()
      expect(server.isRunning()).toBe(true)
      await restarted.close()
    })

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
    const initRepository = (dir: string) => {
      vi.stubEnv('GIT_CONFIG_GLOBAL', os.devNull)
      vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
      execFileSync('git', ['init', '--quiet', '--initial-branch=fixture', dir])
    }
    const inspectorKernel = async () => {
      const kernel = await createCronusKernel()
      vi.spyOn(kernel.evidence, 'captureSnapshot').mockResolvedValue({
        branch: 'fixture', commitSha: '12345678', files: [],
        totalInsertions: 0, totalDeletions: 0, rawDiff: '', summary: ''
      })
      return kernel
    }

    it.each(['spoofed', 'non-executable'])('status and doctor reject %s hooks', async kind => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cronus-hook-status-'))
      initRepository(dir)
      const kernel = await inspectorKernel()
      try {
        const installed = GitHookManager.installHook(dir)
        if (kind === 'spoofed') fs.writeFileSync(installed.hookPath, '#!/bin/sh\n# cronus verify\nexit 0\n')
        else fs.chmodSync(installed.hookPath, 0o644)
        expect(GitHookManager.isHookInstalled(dir)).toBe(false)
        expect((await new WorkspaceStatusInspector(kernel).inspect(dir)).gitHookActive).toBe(false)
        const report = await new CronusDoctor(kernel).diagnose(dir)
        expect(report.items.find(i => i.name === 'Git Hooks')?.status).toBe('warn')
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    })

    it('recognizes owned executable hooks without creating or modifying hook files', async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cronus-hook-readonly-'))
      initRepository(dir)
      const kernel = await inspectorKernel()
      try {
        const installed = GitHookManager.installHook(dir)
        const original = fs.readFileSync(installed.hookPath)
        expect(GitHookManager.isHookInstalled(dir)).toBe(true)
        expect((await new WorkspaceStatusInspector(kernel).inspect(dir)).gitHookActive).toBe(true)
        expect((await new CronusDoctor(kernel).diagnose(dir)).items.find(i => i.name === 'Git Hooks')?.status).toBe('ok')
        expect(fs.readFileSync(installed.hookPath)).toEqual(original)
        expect(fs.statSync(installed.hookPath).mode & 0o777).toBe(0o755)
        fs.rmSync(path.join(dir, '.git', 'hooks'), { recursive: true, force: true })
        expect(GitHookManager.isHookInstalled(dir)).toBe(false)
        expect(fs.existsSync(path.join(dir, '.git', 'hooks'))).toBe(false)
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    })

    it('honors effective core.hooksPath and keeps pre-commit distinct from pre-push', async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cronus-hook-configured-'))
      initRepository(dir)
      const kernel = await inspectorKernel()
      try {
        const push = GitHookManager.installHook(dir)
        const commit = GitHookManager.installHook(dir, 'pre-commit')
        const configured = path.join(dir, 'custom hooks')
        fs.mkdirSync(configured)
        execFileSync('git', ['-C', dir, 'config', 'core.hooksPath', 'custom hooks'])
        expect(GitHookManager.isHookInstalled(dir)).toBe(false)
        fs.copyFileSync(commit.hookPath, path.join(configured, 'pre-commit'))
        expect(GitHookManager.isHookInstalled(dir, 'pre-commit')).toBe(true)
        expect((await new WorkspaceStatusInspector(kernel).inspect(dir)).gitHookActive).toBe(false)
        expect((await new CronusDoctor(kernel).diagnose(dir)).items.find(i => i.name === 'Git Hooks')?.status).toBe('ok')
        fs.copyFileSync(push.hookPath, path.join(configured, 'pre-push'))
        expect((await new WorkspaceStatusInspector(kernel).inspect(dir)).gitHookActive).toBe(true)
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    })

    it.each(['relative', 'absolute'])('installs and removes hooks at an effective %s custom path', kind => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cronus-hook-mutation-'))
      initRepository(dir)
      try {
        const custom = path.join(dir, 'custom hooks')
        execFileSync('git', ['-C', dir, 'config', 'core.hooksPath', kind === 'relative' ? 'custom hooks' : custom])
        const push = GitHookManager.installHook(dir)
        const commit = GitHookManager.installHook(dir, 'pre-commit')
        expect(push.hookPath).toBe(path.join(custom, 'pre-push'))
        expect(commit.hookPath).toBe(path.join(custom, 'pre-commit'))
        expect(GitHookManager.isHookInstalled(dir)).toBe(true)
        expect(GitHookManager.isHookInstalled(dir, 'pre-commit')).toBe(true)
        fs.chmodSync(push.hookPath, 0o644)
        expect(GitHookManager.installHook(dir).success).toBe(true)
        expect(GitHookManager.isHookInstalled(dir)).toBe(true)
        expect(GitHookManager.uninstallHook(dir).hookPath).toBe(push.hookPath)
        expect(GitHookManager.isHookInstalled(dir)).toBe(false)
        expect(GitHookManager.isHookInstalled(dir, 'pre-commit')).toBe(true)
        expect(fs.existsSync(path.join(dir, '.git', 'hooks', 'pre-push'))).toBe(false)
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    })

    it('does not create directories when uninstalling an absent effective hook', () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cronus-hook-absent-'))
      initRepository(dir)
      try {
        const custom = path.join(dir, 'missing', 'hooks')
        execFileSync('git', ['-C', dir, 'config', 'core.hooksPath', custom])
        expect(GitHookManager.uninstallHook(dir).hookPath).toBe(path.join(custom, 'pre-push'))
        expect(fs.existsSync(path.join(dir, 'missing'))).toBe(false)
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    })

    it('finds shared hooks through linked Git worktree metadata', async () => {
      const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'cronus-hook-worktree-'))
      const repo = path.join(parent, 'repo')
      const worktree = path.join(parent, 'worktree')
      initRepository(repo)
      try {
        execFileSync('git', ['-C', repo, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
          '-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', 'commit', '--quiet', '--allow-empty', '-m', 'fixture'])
        execFileSync('git', ['-C', repo, '-c', 'core.hooksPath=/dev/null', 'worktree', 'add', '--quiet', '--detach', worktree])
        const installed = GitHookManager.installHook(worktree)
        expect(installed.hookPath).toBe(path.join(fs.realpathSync(repo), '.git', 'hooks', 'pre-push'))
        expect(fs.statSync(path.join(worktree, '.git')).isFile()).toBe(true)
        expect(GitHookManager.isHookInstalled(worktree)).toBe(true)
        expect((await new WorkspaceStatusInspector(await inspectorKernel()).inspect(worktree)).gitHookActive).toBe(true)
        expect(GitHookManager.uninstallHook(worktree).success).toBe(true)
        expect(GitHookManager.isHookInstalled(repo)).toBe(false)
      } finally {
        fs.rmSync(parent, { recursive: true, force: true })
      }
    })

    it('rejects linked, nonregular and oversized hooks without reading their bodies', () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cronus-hook-unsafe-'))
      initRepository(dir)
      try {
        const installed = GitHookManager.installHook(dir)
        const original = fs.readFileSync(installed.hookPath)
        const outside = path.join(dir, 'outside')
        fs.writeFileSync(outside, original, { mode: 0o755 })
        fs.unlinkSync(installed.hookPath)
        for (const target of [outside, path.join(dir, 'missing')]) {
          fs.symlinkSync(target, installed.hookPath)
          expect(GitHookManager.isHookInstalled(dir)).toBe(false)
          fs.unlinkSync(installed.hookPath)
        }
        fs.mkdirSync(installed.hookPath)
        expect(GitHookManager.isHookInstalled(dir)).toBe(false)
        fs.rmdirSync(installed.hookPath)
        fs.writeFileSync(installed.hookPath, Buffer.concat([original, Buffer.alloc(1024 * 1024)]), { mode: 0o755 })
        const open = vi.spyOn(fs, 'openSync')
        const fullRead = vi.spyOn(fs, 'readFileSync')
        expect(GitHookManager.isHookInstalled(dir)).toBe(false)
        expect(open).not.toHaveBeenCalled()
        expect(fullRead).not.toHaveBeenCalled()
        open.mockRestore()
        fullRead.mockRestore()
        fs.unlinkSync(installed.hookPath)
        execFileSync('mkfifo', [installed.hookPath])
        expect(GitHookManager.isHookInstalled(dir)).toBe(false)
        fs.unlinkSync(installed.hookPath)
        fs.mkdirSync(path.join(dir, 'linked-hooks'))
        fs.writeFileSync(path.join(dir, 'linked-hooks', 'pre-push'), original, { mode: 0o755 })
        execFileSync('git', ['-C', dir, 'config', 'core.hooksPath', 'linked'])
        fs.symlinkSync(path.join(dir, 'linked-hooks'), path.join(dir, 'linked'))
        expect(GitHookManager.isHookInstalled(dir)).toBe(false)
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    })

    it('bounds growing hook reads, closes descriptors and rejects final link swaps', () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cronus-hook-race-'))
      initRepository(dir)
      try {
        for (const target of ['', '   ', '\0']) expect(() => GitHookManager.isHookInstalled(target)).toThrow('non-empty path')
        expect(() => Reflect.apply(GitHookManager.isHookInstalled, GitHookManager, [dir, '../../outside'])).toThrow('Unsupported hook type')
        const installed = GitHookManager.installHook(dir)
        const original = fs.readFileSync(installed.hookPath)
        const read = fs.readSync
        let descriptor: number | undefined
        let bufferSize = 0
        const readSpy = vi.spyOn(fs, 'readSync').mockImplementation((...args: Parameters<typeof fs.readSync>) => {
          if (descriptor === undefined) {
            descriptor = args[0]
            bufferSize = args[1].byteLength
            fs.appendFileSync(installed.hookPath, Buffer.alloc(1024 * 1024, 'x'))
          }
          return read(...args)
        })
        try {
          expect(GitHookManager.isHookInstalled(dir)).toBe(false)
        } finally {
          readSpy.mockRestore()
        }
        expect(bufferSize).toBe(original.length + 1)
        expect(descriptor).toBeDefined()
        expect(() => fs.fstatSync(descriptor!)).toThrow()
        fs.writeFileSync(installed.hookPath, original)
        const outside = path.join(dir, 'outside')
        fs.writeFileSync(outside, original, { mode: 0o755 })
        const open = fs.openSync
        const openSpy = vi.spyOn(fs, 'openSync').mockImplementation((...args: Parameters<typeof fs.openSync>) => {
          if (args[0] === installed.hookPath) {
            fs.unlinkSync(installed.hookPath)
            fs.symlinkSync(outside, installed.hookPath)
          }
          return open(...args)
        })
        try {
          expect(GitHookManager.isHookInstalled(dir)).toBe(false)
        } finally {
          openSpy.mockRestore()
        }
        expect(fs.readFileSync(outside)).toEqual(original)
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    })

    it('installs and uninstalls git pre-push quality gate hook', () => {
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cronus-hook-test-'))
      initRepository(tempDir)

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
      initRepository(dir)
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
      initRepository(dir)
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

    it('refuses symlinked effective hook directories without modifying their target', () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cronus-hook-parent-link-'))
      initRepository(dir)
      try {
        const outside = path.join(dir, 'outside-hooks')
        fs.mkdirSync(outside)
        fs.symlinkSync(outside, path.join(dir, 'linked-hooks'))
        execFileSync('git', ['-C', dir, 'config', 'core.hooksPath', 'linked-hooks'])
        expect(() => GitHookManager.installHook(dir)).toThrow()
        expect(() => GitHookManager.uninstallHook(dir)).toThrow()
        expect(fs.readdirSync(outside)).toEqual([])
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    })

    it.each(['oversized', 'fifo'])('refuses %s hook mutations without opening the body', kind => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cronus-hook-bounded-'))
      initRepository(dir)
      try {
        const installed = GitHookManager.installHook(dir)
        fs.unlinkSync(installed.hookPath)
        if (kind === 'oversized') fs.writeFileSync(installed.hookPath, Buffer.alloc(1024 * 1024))
        else execFileSync('mkfifo', [installed.hookPath])
        const open = vi.spyOn(fs, 'openSync')
        const fullRead = vi.spyOn(fs, 'readFileSync')
        expect(() => GitHookManager.installHook(dir)).toThrow('non-owned or modified hook')
        expect(() => GitHookManager.uninstallHook(dir)).toThrow('non-owned or modified hook')
        expect(open.mock.calls.some(([filename]) => filename === installed.hookPath)).toBe(false)
        expect(fullRead.mock.calls.some(([filename]) => filename === installed.hookPath)).toBe(false)
        expect(fs.lstatSync(installed.hookPath)).toBeDefined()
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    })

    it.each(['install', 'uninstall'])('refuses a final hook swap during %s and closes the descriptor', action => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cronus-hook-mutation-race-'))
      initRepository(dir)
      try {
        const installed = GitHookManager.installHook(dir)
        const original = fs.readFileSync(installed.hookPath)
        const outside = path.join(dir, 'outside-hook')
        fs.writeFileSync(outside, original, { mode: 0o600 })
        const open = fs.openSync
        let fd: number | undefined
        vi.spyOn(fs, 'openSync').mockImplementation((...args: Parameters<typeof fs.openSync>) => {
          const descriptor = open(...args)
          if (args[0] === installed.hookPath) {
            fd = descriptor
            fs.unlinkSync(installed.hookPath)
            fs.symlinkSync(outside, installed.hookPath)
          }
          return descriptor
        })
        const operation = action === 'install' ? GitHookManager.installHook : GitHookManager.uninstallHook
        expect(() => operation.call(GitHookManager, dir)).toThrow()
        expect(fd).toBeDefined()
        expect(() => fs.fstatSync(fd!)).toThrow()
        expect(fs.readFileSync(outside)).toEqual(original)
        expect(fs.statSync(outside).mode & 0o777).toBe(0o600)
        expect(fs.lstatSync(installed.hookPath).isSymbolicLink()).toBe(true)
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    })

    it('rejects unsupported hook types before mutations through API and CLI', () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cronus-hook-invalid-'))
      initRepository(dir)
      try {
        for (const operation of [GitHookManager.installHook, GitHookManager.uninstallHook]) {
          expect(() => Reflect.apply(operation, GitHookManager, [dir, '../../outside'])).toThrow('Unsupported hook type')
        }
        expect(() => execFileSync(process.execPath, [
          path.resolve('packages/cronus-core/bin/cronus.js'), 'hook', 'install', 'unsupported', dir
        ], { stdio: 'pipe' })).toThrow()
        expect(fs.existsSync(path.join(dir, '.git', 'hooks', 'pre-push'))).toBe(false)
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    })
  })

  describe('Signoff Status & Dashboard Safety', () => {
    const inspect = async (dir: string) => {
      const kernel = await createCronusKernel()
      vi.spyOn(kernel.evidence, 'captureSnapshot').mockResolvedValue({
        branch: 'fixture', commitSha: '12345678', files: [],
        totalInsertions: 0, totalDeletions: 0, rawDiff: '', summary: ''
      })
      return new WorkspaceStatusInspector(kernel).inspect(dir)
    }

    it('preserves missing and exact-limit Unicode owner reads without creating metadata', async () => {
      const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cronus-status-owner-')))
      const folder = path.join(dir, '.cronus-evidence', 'control', 'writer')
      try {
        fs.writeFileSync(path.join(dir, 'cronus.config.json'), JSON.stringify({ evidenceDir: 'proof' }))
        expect((await inspect(dir)).activeRunId).toBeUndefined()
        expect(fs.existsSync(folder)).toBe(false)
        fs.mkdirSync(folder, { recursive: true })
        expect((await inspect(dir)).activeRunId).toBeUndefined()
        const filename = path.join(folder, 'owner.json')
        const runId = '\u9a8c\u8bc1-\ufffd-\u{1f680}'
        for (const released of [undefined, false, true]) {
          const json = JSON.stringify({ runId, released })
          const content = json + ' '.repeat(64 * 1024 - Buffer.byteLength(json))
          fs.writeFileSync(filename, content)
          expect((await inspect(dir)).activeRunId).toBe(released ? undefined : runId)
          expect(fs.readFileSync(filename, 'utf8')).toBe(content)
        }
        expect(fs.existsSync(path.join(dir, 'proof'))).toBe(false)
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    })

    it.each(['malformed', 'non-object', 'missing-id', 'released-type', 'utf8', 'symlink', 'directory', 'oversized'])(
      'rejects %s owner metadata instead of reporting no active run',
      async kind => {
        const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cronus-status-owner-')))
        const folder = path.join(dir, '.cronus-evidence', 'control', 'writer')
        fs.mkdirSync(folder, { recursive: true })
        const filename = path.join(folder, 'owner.json')
        const peer = path.join(dir, 'peer.json')
        const json = '{"runId":"run-active","released":false}'
        try {
          if (kind === 'symlink') {
            fs.writeFileSync(peer, json)
            fs.symlinkSync(peer, filename)
          } else if (kind === 'directory') fs.mkdirSync(filename)
          else if (kind === 'utf8') fs.writeFileSync(filename, Buffer.concat([
            Buffer.from('{"runId":"'), Buffer.from([0xff]), Buffer.from('","released":false}')
          ]))
          else fs.writeFileSync(filename, kind === 'malformed' ? 'PRIVATE_INVALID_OWNER_JSON'
            : kind === 'non-object' ? '[]'
            : kind === 'missing-id' ? '{"released":false}'
            : kind === 'released-type' ? '{"runId":"run-active","released":"false"}'
            : json + ' '.repeat(64 * 1024))
          const before = kind === 'directory' ? undefined : fs.readFileSync(filename)
          await expect(inspect(dir)).rejects.toThrow('[Cronus Status] Cannot inspect owner.json')
          if (before) expect(fs.readFileSync(filename)).toEqual(before)
          if (kind === 'symlink') expect(fs.readFileSync(peer, 'utf8')).toBe(json)
        } finally {
          fs.rmSync(dir, { recursive: true, force: true })
        }
      }
    )

    it.each(['symlink', 'growth', 'removal'])('rejects post-stat %s owner changes', async kind => {
      const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cronus-status-owner-')))
      const folder = path.join(dir, '.cronus-evidence', 'control', 'writer')
      fs.mkdirSync(folder, { recursive: true })
      const filename = path.join(folder, 'owner.json')
      const json = '{"runId":"run-active","released":false}'
      fs.writeFileSync(filename, json)
      const peer = path.join(dir, 'peer.json')
      fs.writeFileSync(peer, json)
      const lstat = fs.lstatSync
      let changed = false
      vi.spyOn(fs, 'lstatSync').mockImplementation((...args: Parameters<typeof fs.lstatSync>) => {
        const stat = lstat(...args)
        if (args[0] === filename && !changed) {
          changed = true
          if (kind === 'symlink') {
            fs.unlinkSync(filename)
            fs.symlinkSync(peer, filename)
          } else if (kind === 'growth') fs.writeFileSync(filename, json + ' '.repeat(64 * 1024))
          else fs.unlinkSync(filename)
        }
        return stat
      })
      try {
        await expect(inspect(dir)).rejects.toThrow('[Cronus Status] Cannot inspect owner.json')
        expect(changed).toBe(true)
        expect(fs.readFileSync(peer, 'utf8')).toBe(json)
      } finally {
        vi.restoreAllMocks()
        fs.rmSync(dir, { recursive: true, force: true })
      }
    })

    it('preserves missing and exact-limit Unicode decision-card counts in configured directories', async () => {
      const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cronus-status-cards-')))
      try {
        for (const evidenceDir of ['.cronus-evidence', 'proof']) {
          fs.writeFileSync(path.join(dir, 'cronus.config.json'), JSON.stringify({ evidenceDir }))
          expect((await inspect(dir)).pendingDecisionsCount).toBe(0)
          const folder = path.join(dir, evidenceDir)
          expect(fs.existsSync(folder)).toBe(false)
          fs.mkdirSync(folder)
          expect((await inspect(dir)).pendingDecisionsCount).toBe(0)
          const json = JSON.stringify([{ topic: '\u9a8c\u8bc1' }])
          const content = json + ' '.repeat(256 * 1024 - Buffer.byteLength(json))
          const filename = path.join(folder, 'decision-cards.json')
          fs.writeFileSync(filename, content)
          expect((await inspect(dir)).pendingDecisionsCount).toBe(1)
          expect(fs.readFileSync(filename, 'utf8')).toBe(content)
        }
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    })

    it.each(['malformed', 'non-array', 'utf8', 'symlink', 'directory', 'oversized'])(
      'rejects %s decision-card metadata instead of reporting zero pending',
      async kind => {
        const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cronus-status-cards-')))
        const folder = path.join(dir, '.cronus-evidence')
        fs.mkdirSync(folder)
        const filename = path.join(folder, 'decision-cards.json')
        try {
          if (kind === 'symlink') {
            const peer = path.join(dir, 'peer.json')
            fs.writeFileSync(peer, '[]')
            fs.symlinkSync(peer, filename)
          } else if (kind === 'directory') fs.mkdirSync(filename)
          else if (kind === 'utf8') fs.writeFileSync(filename, Buffer.from([0x5b, 0x22, 0xff, 0x22, 0x5d]))
          else fs.writeFileSync(filename, kind === 'malformed' ? 'PRIVATE_INVALID_JSON'
            : kind === 'non-array' ? '{"pending":true}' : '[]' + ' '.repeat(256 * 1024))
          await expect(inspect(dir)).rejects.toThrow('[Cronus Status] Cannot inspect decision-cards.json')
        } finally {
          fs.rmSync(dir, { recursive: true, force: true })
        }
      }
    )

    it.each(['symlink', 'growth'])('rejects post-stat %s decision-card changes', async kind => {
      const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cronus-status-cards-')))
      const folder = path.join(dir, '.cronus-evidence')
      fs.mkdirSync(folder)
      const filename = path.join(folder, 'decision-cards.json')
      fs.writeFileSync(filename, '[]')
      const peer = path.join(dir, 'peer.json')
      fs.writeFileSync(peer, '[]')
      const lstat = fs.lstatSync
      let changed = false
      vi.spyOn(fs, 'lstatSync').mockImplementation((...args: Parameters<typeof fs.lstatSync>) => {
        const stat = lstat(...args)
        if (args[0] === filename && !changed) {
          changed = true
          if (kind === 'symlink') {
            fs.unlinkSync(filename)
            fs.symlinkSync(peer, filename)
          } else fs.writeFileSync(filename, '[]' + ' '.repeat(256 * 1024))
        }
        return stat
      })
      try {
        await expect(inspect(dir)).rejects.toThrow('[Cronus Status] Cannot inspect decision-cards.json')
        expect(changed).toBe(true)
        expect(fs.readFileSync(peer, 'utf8')).toBe('[]')
      } finally {
        vi.restoreAllMocks()
        fs.rmSync(dir, { recursive: true, force: true })
      }
    })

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
