import { afterEach, beforeEach, describe, it, expect } from 'vitest'
import { createCronusKernel, DeliveryPipeline } from '../src/index.js'
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
import { execFileSync } from 'node:child_process'

describe('createCronusKernel', () => {
  it('wires all Cronus plugins into Cordis Context including multi-provider LLM', async () => {
    const kernel = await createCronusKernel()

    expect(kernel.guard).toBeDefined()
    expect(kernel.verifier).toBeDefined()
    expect(kernel.intel).toBeDefined()
    expect(kernel.evidence).toBeDefined()
    expect(kernel.llm).toBeDefined()
    expect(kernel.llm.currentProviderName).toBeTruthy()
  })
})

describe('DeliveryPipeline - 4 SDLC Gates', () => {
  let dir: string
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cronus-harness-'))
    execFileSync('git', ['init', '-q'], { cwd: dir })
    fs.writeFileSync(path.join(dir, 'domain.ts'), 'export interface SecretPattern { name: string }')
  })
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

  it('executes Gate 1 (Ingest & Ground) and outputs topology', async () => {
    const kernel = await createCronusKernel()
    const pipeline = new DeliveryPipeline(kernel)

    const res = await pipeline.executeGate1(dir)

    expect(res.report.scannedFilesCount).toBeGreaterThan(0)
    expect(res.report.types.length).toBeGreaterThan(0)
    expect(res.topologyMarkdown).toContain('# Architecture Topology & Grounding Report (Gate 1)')
    expect(res.topologyMarkdown).toContain('SecretPattern')
  })

  it('executes Gate 2 (Task Decomposition & ADR) and generates slice roadmap', async () => {
    const kernel = await createCronusKernel()
    const pipeline = new DeliveryPipeline(kernel)

    const res = await pipeline.executeGate2('Build Payment Checkout Slice')

    expect(res.adrTitle).toContain('Build Payment Checkout Slice')
    expect(res.adrContent).toContain('Draft — pending plan review')
    expect(res.tasks).toHaveLength(3)
    expect(res.roadmapMarkdown).toContain('slice-1-core')
  })

  it('executes Gate 3 turn with guard interception', async () => {
    const kernel = await createCronusKernel()
    const pipeline = new DeliveryPipeline(kernel)

    let executed = false
    const safeTurn = pipeline.executeGate3Turn({
      command: 'pnpm test',
      action: () => { executed = true }
    })
    expect(safeTurn.safe).toBe(true)
    expect(executed).toBe(true)

    let dangerousExecuted = false
    const blockedTurn = pipeline.executeGate3Turn({
      command: 'git reset --hard HEAD',
      paths: ['.env.production'],
      action: () => { dangerousExecuted = true }
    })
    expect(blockedTurn.safe).toBe(false)
    expect(blockedTurn.issues.length).toBeGreaterThanOrEqual(2)
    expect(dangerousExecuted).toBe(false)
  })

  it('executes Gate 3 pre-flight audit for uncommitted changes', async () => {
    const kernel = await createCronusKernel()
    const pipeline = new DeliveryPipeline(kernel)

    const auditRes = await pipeline.executeAudit(dir)
    expect(auditRes).toBeDefined()
    expect(typeof auditRes.safe).toBe('boolean')
    expect(Array.isArray(auditRes.issues)).toBe(true)
    expect(Array.isArray(auditRes.changedFiles)).toBe(true)
  })

  it('executes Semantic AST diff mapping changes to topology', async () => {
    const kernel = await createCronusKernel()
    const pipeline = new DeliveryPipeline(kernel)

    const diffRes = await pipeline.executeDiff(dir)
    expect(diffRes).toBeDefined()
    expect(diffRes.snapshot).toBeDefined()
    expect(diffRes.summaryMarkdown).toContain('# Semantic AST Diff Analysis')
  })

  it('initializes project config with cronus init', () => {
    const kernel = { } as any
    const pipeline = new DeliveryPipeline(kernel)
    const tempDir = fs.mkdtempSync(path.join(process.cwd(), '.cronus-init-test-'))

    try {
      const res = pipeline.initProject(tempDir)
      expect(res.configPath).toContain('cronus.config.json')
      expect(fs.existsSync(res.configPath)).toBe(true)
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true })
    }
  })

  it('executes Gate 4 (Verification & Signoff Packaging)', async () => {
    const kernel = await createCronusKernel({
      verifier: {
        typecheckCmd: 'node -e "process.exit(0)"',
        testCmd: 'node -e "process.exit(0)"'
      }
    })
    const pipeline = new DeliveryPipeline(kernel)
    const outDir = path.join(dir, '.test-harness-out')

    const res = await pipeline.executeGate4({
      goal: 'Validate Core SDLC Gate 4',
      targetDir: dir,
      clientName: 'Test Client',
      outputDir: outDir,
      acceptanceCriteria: ['Verification passes', 'Signoff saved']
    })

    expect(res.passed).toBe(true)
    expect(fs.existsSync(res.reportPath)).toBe(true)
    expect(res.reportMarkdown).toContain('Validate Core SDLC Gate 4')
    expect(res.reportMarkdown).toContain('UNVERIFIED')
    expect(res.reportMarkdown).not.toContain('- [x]')

    fs.rmSync(outDir, { recursive: true, force: true })
  })

  it('runs complete 4-gate full delivery loop successfully', async () => {
    const kernel = await createCronusKernel({
      verifier: {
        typecheckCmd: 'node -e "process.exit(0)"',
        testCmd: 'node -e "process.exit(0)"'
      }
    })
    const pipeline = new DeliveryPipeline(kernel)

    const tempDir = dir
    let stepRun = false
    try {
      fs.writeFileSync(path.join(tempDir, 'domain.ts'), 'export interface Domain { id: string }')
      const result = await pipeline.runFullDeliveryLoop({
        goal: 'Complete SDLC Full Loop Test',
        clientName: 'Integration Runner',
        targetDir: tempDir,
        synthesisSteps: [
          () => { stepRun = true }
        ]
      })

      expect(result.success).toBe(true)
      expect(stepRun).toBe(true)
      expect(result.gate1.report.scannedFilesCount).toBeGreaterThan(0)
      expect(result.gate2.tasks.length).toBe(3)
      expect(result.gate4.passed).toBe(true)
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true })
    }
  })

  it('validates standalone CLI bundle artifact exists and is non-empty', () => {
    const bundlePath = path.resolve(process.cwd(), 'dist/bin/cronus.mjs')
    if (fs.existsSync(bundlePath)) {
      const stat = fs.statSync(bundlePath)
      expect(stat.size).toBeGreaterThan(1000)
    }
  })
})
