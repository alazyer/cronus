import { describe, it, expect, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { createCronusKernel } from '../src/kernel.js'
import { SpecFreshnessEngine } from '../src/spec-freshness.js'

describe('Cronus Spec Freshness Engine', () => {
  it('publishes private baselines in configured evidenceDir and retains the first archive', async () => {
    const engine = new SpecFreshnessEngine(await createCronusKernel())
    const dir = fs.mkdtempSync(path.join(process.cwd(), '.cronus-baseline-config-'))
    try {
      fs.writeFileSync(path.join(dir, 'cronus.config.json'), JSON.stringify({ evidenceDir: path.join(dir, 'proof') }))
      fs.writeFileSync(path.join(dir, 'model.ts'), 'export interface Initial { id: string }')
      const first = engine.captureFingerprint(dir, 'Add model')
      const archive = path.join(dir, 'proof', 'spec-baselines', `${first.combinedHash}.json`)
      const original = fs.readFileSync(archive)
      fs.chmodSync(archive, 0o644)
      fs.writeFileSync(path.join(dir, 'model.ts'), 'export interface Changed { name: string }')
      const next = engine.captureFingerprint(dir, 'Add model')
      expect(next.combinedHash).toBe(first.combinedHash)
      expect(next.astTopologyHash).not.toBe(first.astTopologyHash)
      expect(fs.readFileSync(archive)).toEqual(original)
      const pointer = path.join(dir, 'proof', 'spec-fingerprint.json')
      expect(JSON.parse(fs.readFileSync(pointer, 'utf8'))).toEqual(next)
      expect(fs.statSync(pointer).mode & 0o077).toBe(0)
      expect(fs.statSync(archive).mode & 0o077).toBe(0)
      expect(fs.existsSync(path.join(dir, '.cronus-evidence'))).toBe(false)
      fs.linkSync(archive, path.join(dir, 'legacy-copy'))
      fs.chmodSync(archive, 0o644)
      const savedPointer = fs.readFileSync(pointer)
      expect(() => engine.captureFingerprint(dir, 'Add model')).toThrow('hardlinked requirement archive')
      expect(fs.statSync(path.join(dir, 'legacy-copy')).mode & 0o777).toBe(0o644)
      expect(fs.readFileSync(pointer)).toEqual(savedPointer)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('rejects linked evidence directories, archives and pointer files without changing outside data', async () => {
    const engine = new SpecFreshnessEngine(await createCronusKernel())
    for (const kind of ['evidence', 'archive-directory', 'archive-file', 'pointer']) {
      const dir = fs.mkdtempSync(path.join(process.cwd(), '.cronus-baseline-link-'))
      const outside = fs.mkdtempSync(path.join(process.cwd(), '.cronus-baseline-outside-'))
      try {
        const secret = path.join(outside, 'original')
        fs.writeFileSync(secret, 'Outside original')
        const evidence = path.join(dir, '.cronus-evidence')
        if (kind === 'evidence') fs.symlinkSync(outside, evidence)
        else {
          fs.mkdirSync(evidence)
          if (kind === 'archive-directory') fs.symlinkSync(outside, path.join(evidence, 'spec-baselines'))
          else if (kind === 'pointer') fs.symlinkSync(secret, path.join(evidence, 'spec-fingerprint.json'))
          else {
            const baseline = engine.captureFingerprint(dir)
            const archive = path.join(evidence, 'spec-baselines', `${baseline.combinedHash}.json`)
            fs.unlinkSync(archive)
            fs.symlinkSync(secret, archive)
          }
        }
        expect(() => engine.captureFingerprint(dir)).toThrow('Cannot save requirement baseline')
        expect(fs.readFileSync(secret, 'utf8')).toBe('Outside original')
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
        fs.rmSync(outside, { recursive: true, force: true })
      }
    }
  })

  it('atomically replaces a hardlinked pointer without overwriting its other name', async () => {
    const engine = new SpecFreshnessEngine(await createCronusKernel())
    const dir = fs.mkdtempSync(path.join(process.cwd(), '.cronus-baseline-hardlink-'))
    try {
      engine.captureFingerprint(dir)
      const pointer = path.join(dir, '.cronus-evidence', 'spec-fingerprint.json')
      const other = path.join(dir, 'other-copy')
      fs.linkSync(pointer, other)
      const original = fs.readFileSync(other)
      fs.writeFileSync(path.join(dir, 'README.md'), 'Changed requirement')
      const next = engine.captureFingerprint(dir)
      expect(JSON.parse(fs.readFileSync(pointer, 'utf8'))).toEqual(next)
      expect(fs.readFileSync(other)).toEqual(original)
      expect(fs.statSync(pointer).ino).not.toBe(fs.statSync(other).ino)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('rejects corrupt, oversized and differently bound archives before replacing the pointer', async () => {
    const engine = new SpecFreshnessEngine(await createCronusKernel())
    const dir = fs.mkdtempSync(path.join(process.cwd(), '.cronus-baseline-corrupt-'))
    try {
      const baseline = engine.captureFingerprint(dir)
      const evidence = path.join(dir, '.cronus-evidence')
      const archive = path.join(evidence, 'spec-baselines', `${baseline.combinedHash}.json`)
      const pointer = path.join(evidence, 'spec-fingerprint.json')
      const original = fs.readFileSync(pointer)
      for (const content of [
        '{broken',
        '[]',
        JSON.stringify({ ...baseline, goal: 'Different' }),
        JSON.stringify({ ...baseline, combinedHash: '0'.repeat(64) }),
        JSON.stringify({ ...baseline, targetDir: path.dirname(dir) }),
        JSON.stringify({ ...baseline, specFilesHash: { 'README.md': 'tampered' } }),
        JSON.stringify({ ...baseline, astTopologyHash: 'invalid' }),
        JSON.stringify({ ...baseline, routesCount: -1 }),
        JSON.stringify({ ...baseline, typesCount: -1 }),
        JSON.stringify({ ...baseline, timestamp: 'invalid date' }),
        Buffer.from([0xff, 0x7b, 0x7d]),
        Buffer.alloc(2 * 1024 * 1024 + 1, 'x')
      ]) {
        fs.writeFileSync(archive, content)
        expect(() => engine.captureFingerprint(dir)).toThrow('Cannot save requirement baseline')
        expect(fs.readFileSync(pointer)).toEqual(original)
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('bounds baseline output and archive reads, including growth after open', async () => {
    const engine = new SpecFreshnessEngine(await createCronusKernel())
    const dir = fs.mkdtempSync(path.join(process.cwd(), '.cronus-baseline-size-'))
    try {
      const baseline = engine.captureFingerprint(dir)
      const evidence = path.join(dir, '.cronus-evidence')
      const pointer = path.join(evidence, 'spec-fingerprint.json')
      const archive = path.join(evidence, 'spec-baselines', `${baseline.combinedHash}.json`)
      const content = fs.readFileSync(archive)
      fs.writeFileSync(archive, Buffer.concat([content, Buffer.alloc(2 * 1024 * 1024 - content.length, ' ')]))
      expect(() => engine.captureFingerprint(dir)).not.toThrow()
      const original = fs.readFileSync(pointer)
      expect(() => engine.captureFingerprint(dir, 'x'.repeat(2 * 1024 * 1024))).toThrow('bytes limit')
      expect(fs.readFileSync(pointer)).toEqual(original)
      const read = fs.readSync
      let grew = false
      const spy = vi.spyOn(fs, 'readSync').mockImplementation((...args: Parameters<typeof fs.readSync>) => {
        if (!grew) {
          grew = true
          fs.appendFileSync(archive, ' ')
        }
        return read(...args)
      })
      try {
        expect(() => engine.captureFingerprint(dir)).toThrow('bytes limit')
      } finally {
        spy.mockRestore()
      }
      expect(grew).toBe(true)
      expect(fs.readFileSync(pointer)).toEqual(original)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('keeps the old pointer and cleans owned temporaries when either publication fails', async () => {
    const engine = new SpecFreshnessEngine(await createCronusKernel())
    for (const phase of ['archive', 'pointer']) {
      const dir = fs.mkdtempSync(path.join(process.cwd(), '.cronus-baseline-failure-'))
      try {
        engine.captureFingerprint(dir)
        const evidence = path.join(dir, '.cronus-evidence')
        const pointer = path.join(evidence, 'spec-fingerprint.json')
        const original = fs.readFileSync(pointer)
        fs.writeFileSync(path.join(dir, 'README.md'), 'New requirement')
        const rename = fs.renameSync
        const spy = phase === 'archive'
          ? vi.spyOn(fs, 'fsyncSync').mockImplementationOnce(() => { throw new Error('Disk full') })
          : vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
            if (to === pointer) throw new Error('Cannot publish pointer')
            return rename(from, to)
          })
        try {
          expect(() => engine.captureFingerprint(dir)).toThrow('Cannot save requirement baseline')
        } finally {
          spy.mockRestore()
        }
        expect(fs.readFileSync(pointer)).toEqual(original)
        expect(fs.readdirSync(evidence).some(name => name.endsWith('.tmp'))).toBe(false)
        expect(fs.readdirSync(path.join(evidence, 'spec-baselines')).some(name => name.endsWith('.tmp'))).toBe(false)
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    }
  })

  it('rejects linked requirement inputs instead of reading outside the workspace', async () => {
    const engine = new SpecFreshnessEngine(await createCronusKernel())
    const dir = fs.mkdtempSync(path.join(process.cwd(), '.cronus-linked-spec-'))
    const outside = fs.mkdtempSync(path.join(process.cwd(), '.cronus-outside-spec-'))
    try {
      fs.writeFileSync(path.join(outside, 'secret.md'), 'Outside requirement content')
      for (const target of [path.join(outside, 'secret.md'), path.join(outside, 'missing.md')]) {
        fs.symlinkSync(target, path.join(dir, 'AGENTS.md'))
        expect(() => engine.captureFingerprint(dir)).toThrow()
        fs.unlinkSync(path.join(dir, 'AGENTS.md'))
      }
      fs.symlinkSync(outside, path.join(dir, 'docs'))
      expect(() => engine.captureFingerprint(dir)).toThrow()
      fs.unlinkSync(path.join(dir, 'docs'))
      fs.mkdirSync(path.join(dir, 'docs'))
      for (const name of ['nested', 'linked.md']) {
        const link = path.join(dir, 'docs', name)
        fs.symlinkSync(name === 'nested' ? outside : path.join(outside, 'secret.md'), link)
        expect(() => engine.captureFingerprint(dir)).toThrow()
        fs.unlinkSync(link)
      }
      expect(fs.existsSync(path.join(dir, '.cronus-evidence'))).toBe(false)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
      fs.rmSync(outside, { recursive: true, force: true })
    }
  })

  it('rejects unsafe verification inputs without replacing the frozen baseline', async () => {
    const engine = new SpecFreshnessEngine(await createCronusKernel())
    const dir = fs.mkdtempSync(path.join(process.cwd(), '.cronus-unsafe-verify-'))
    try {
      fs.writeFileSync(path.join(dir, 'README.md'), 'Required')
      const baseline = engine.captureFingerprint(dir)
      const savedPath = path.join(dir, '.cronus-evidence', 'spec-fingerprint.json')
      const saved = fs.readFileSync(savedPath)
      fs.unlinkSync(path.join(dir, 'README.md'))
      fs.symlinkSync(path.join(dir, 'missing.md'), path.join(dir, 'README.md'))
      expect(() => engine.verifyFreshness(dir, baseline)).toThrow()
      fs.unlinkSync(path.join(dir, 'README.md'))
      fs.mkdirSync(path.join(dir, 'README.md'))
      expect(() => engine.verifyFreshness(dir, baseline)).toThrow()
      expect(fs.readFileSync(savedPath)).toEqual(saved)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('bounds per-file and aggregate input bytes before scanning implementation topology', async () => {
    const kernel = await createCronusKernel()
    const scan = vi.spyOn(kernel.intel, 'scanDirectory')
    const engine = new SpecFreshnessEngine(kernel)
    const dir = fs.mkdtempSync(path.join(process.cwd(), '.cronus-large-spec-'))
    try {
      const large = path.join(dir, 'README.md')
      fs.writeFileSync(large, '')
      fs.truncateSync(large, 2 * 1024 * 1024 + 1)
      expect(() => engine.captureFingerprint(dir)).toThrow('bytes limit')
      fs.unlinkSync(large)
      fs.mkdirSync(path.join(dir, 'docs'))
      const content = Buffer.alloc(2 * 1024 * 1024, 'x')
      for (let i = 0; i < 9; i++) fs.writeFileSync(path.join(dir, 'docs', `${i}.md`), content)
      expect(() => engine.captureFingerprint(dir)).toThrow('total input bytes limit')
      expect(scan).not.toHaveBeenCalled()
      fs.unlinkSync(path.join(dir, 'docs', '8.md'))
      expect(Object.keys(engine.captureFingerprint(dir).specFilesHash)).toHaveLength(8)
    } finally {
      scan.mockRestore()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('bounds docs traversal including non-spec entries', async () => {
    const engine = new SpecFreshnessEngine(await createCronusKernel())
    const dir = fs.mkdtempSync(path.join(process.cwd(), '.cronus-many-spec-'))
    try {
      const docs = path.join(dir, 'docs')
      fs.mkdirSync(docs)
      for (let i = 0; i < 4097; i++) fs.writeFileSync(path.join(docs, `${i}.png`), '')
      expect(() => engine.captureFingerprint(dir)).toThrow('docs entry limit')
      fs.rmSync(docs, { recursive: true, force: true })
      fs.mkdirSync(docs)
      fs.writeFileSync(path.join(docs, 'required.md'), 'Required')
      expect(engine.captureFingerprint(dir).specFilesHash).toHaveProperty(path.join('docs', 'required.md'))
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('preserves raw-byte checksums and catches files growing during descriptor reads', async () => {
    const engine = new SpecFreshnessEngine(await createCronusKernel())
    const dir = fs.mkdtempSync(path.join(process.cwd(), '.cronus-byte-spec-'))
    try {
      const requirement = path.join(dir, 'README.md')
      const content = Buffer.from([0xff, 0x00, 0xc3, 0x28])
      fs.writeFileSync(requirement, content)
      const baseline = engine.captureFingerprint(dir)
      expect(baseline.specFilesHash['README.md']).toBe(crypto.createHash('sha256').update(content).digest('hex'))
      const read = fs.readSync
      let appended = false
      const spy = vi.spyOn(fs, 'readSync').mockImplementation((...args: Parameters<typeof fs.readSync>) => {
        if (!appended) {
          appended = true
          fs.appendFileSync(requirement, Buffer.alloc(2 * 1024 * 1024, 'x'))
        }
        return read(...args)
      })
      try {
        expect(() => engine.verifyFreshness(dir, baseline)).toThrow('bytes limit')
      } finally {
        spy.mockRestore()
      }
      expect(appended).toBe(true)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('rejects a file replaced by a symlink between discovery and open', async () => {
    const engine = new SpecFreshnessEngine(await createCronusKernel())
    const dir = fs.mkdtempSync(path.join(process.cwd(), '.cronus-swapped-spec-'))
    try {
      const requirement = path.join(dir, 'README.md')
      const replacement = path.join(dir, 'replacement')
      fs.writeFileSync(requirement, 'Required')
      fs.writeFileSync(replacement, 'Untrusted replacement')
      const baseline = engine.captureFingerprint(dir)
      const open = fs.openSync
      const spy = vi.spyOn(fs, 'openSync').mockImplementation((...args: Parameters<typeof fs.openSync>) => {
        if (args[0] === requirement) {
          fs.unlinkSync(requirement)
          fs.symlinkSync(replacement, requirement)
        }
        return open(...args)
      })
      try {
        expect(() => engine.verifyFreshness(dir, baseline)).toThrow('Cannot read required input')
      } finally {
        spy.mockRestore()
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('captures initial fingerprint and verifies freshness when unchanged', async () => {
    const kernel = await createCronusKernel()
    const engine = new SpecFreshnessEngine(kernel)

    const tempDir = fs.mkdtempSync(path.join(process.cwd(), '.cronus-freshness-test-'))
    try {
      fs.writeFileSync(path.join(tempDir, 'AGENTS.md'), '# Spec v1\nMust have strict typing.', 'utf-8')
      fs.writeFileSync(path.join(tempDir, 'package.json'), JSON.stringify({ name: 'fresh-app' }), 'utf-8')

      const baseline = engine.captureFingerprint(tempDir, 'Implement Auth Feature')
      expect(baseline.goal).toBe('Implement Auth Feature')
      expect(baseline.combinedHash).toBeDefined()
      expect(baseline.specFilesHash['AGENTS.md']).toBeDefined()

      const verification = engine.verifyFreshness(tempDir, baseline)
      expect(verification.fresh).toBe(true)
      expect(verification.driftedFiles).toHaveLength(0)
      expect(verification.topologyDrifted).toBe(false)
      expect(verification.summary).toContain('Fresh')
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true })
    }
  })

  it('detects requirement specification drift when AGENTS.md is altered', async () => {
    const kernel = await createCronusKernel()
    const engine = new SpecFreshnessEngine(kernel)

    const tempDir = fs.mkdtempSync(path.join(process.cwd(), '.cronus-freshness-drift-'))
    try {
      fs.writeFileSync(path.join(tempDir, 'AGENTS.md'), '# Spec v1\nOriginal requirements.', 'utf-8')

      const baseline = engine.captureFingerprint(tempDir, 'Implement User Route')
      const savedPath = path.join(tempDir, '.cronus-evidence', 'spec-fingerprint.json')
      const savedBaseline = fs.readFileSync(savedPath, 'utf-8')

      // Drift spec mid-flight
      fs.writeFileSync(path.join(tempDir, 'AGENTS.md'), '# Spec v2\nSubstantive requirement change.', 'utf-8')

      const verification = engine.verifyFreshness(tempDir, baseline)
      expect(verification.fresh).toBe(false)
      expect(verification.driftedFiles).toContain('AGENTS.md')
      expect(verification.summary).toContain('Drift detected in 1 specification file')
      expect(fs.readFileSync(savedPath, 'utf-8')).toBe(savedBaseline)
      expect(engine.verifyFreshness(tempDir, baseline).fresh).toBe(false)
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true })
    }
  })

  it('separates intended implementation topology from frozen requirements', async () => {
    const kernel = await createCronusKernel()
    const engine = new SpecFreshnessEngine(kernel)
    const dir = fs.mkdtempSync(path.join(process.cwd(), '.cronus-topology-'))
    try {
      fs.writeFileSync(path.join(dir, 'README.md'), 'Requirement: expose a typed model')
      fs.writeFileSync(path.join(dir, 'model.ts'), 'export interface Initial { id: string }')
      const baseline = engine.captureFingerprint(dir, 'Add a model')
      fs.writeFileSync(path.join(dir, 'model.ts'), 'export interface Changed { id: string; name: string }')
      fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"implementation-dependency"}')
      const result = engine.verifyFreshness(dir, baseline)
      expect(result.fresh).toBe(true)
      expect(result.topologyDrifted).toBe(true)
      expect(result.currentHash).toBe(result.baselineHash)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('detects nested requirement deletion and retains historical baselines', async () => {
    const kernel = await createCronusKernel()
    const engine = new SpecFreshnessEngine(kernel)
    const dir = fs.mkdtempSync(path.join(process.cwd(), '.cronus-nested-spec-'))
    try {
      fs.mkdirSync(path.join(dir, 'docs', 'requirements'), { recursive: true })
      const requirement = path.join(dir, 'docs', 'requirements', 'orders.md')
      fs.writeFileSync(requirement, 'No duplicate refunds')
      const baseline = engine.captureFingerprint(dir)
      fs.unlinkSync(requirement)
      expect(engine.verifyFreshness(dir, baseline).driftedFiles).toContain(path.join('docs', 'requirements', 'orders.md'))
      const next = engine.captureFingerprint(dir)
      const archive = path.join(dir, '.cronus-evidence', 'spec-baselines')
      expect(fs.existsSync(path.join(archive, `${baseline.combinedHash}.json`))).toBe(true)
      expect(fs.existsSync(path.join(archive, `${next.combinedHash}.json`))).toBe(true)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('surfaces unreadable requirement inputs instead of hashing an UNREADABLE sentinel', async () => {
    const kernel = await createCronusKernel()
    const engine = new SpecFreshnessEngine(kernel)
    const dir = fs.mkdtempSync(path.join(process.cwd(), '.cronus-unreadable-spec-'))
    try {
      const requirement = path.join(dir, 'AGENTS.md')
      fs.writeFileSync(requirement, 'Required')
      const baseline = engine.captureFingerprint(dir)
      const open = fs.openSync
      const spy = vi.spyOn(fs, 'openSync').mockImplementation((...args: Parameters<typeof fs.openSync>) => {
        if (args[0] === requirement) throw new Error('EACCES')
        return open(...args)
      })
      try {
        expect(() => engine.verifyFreshness(dir, baseline)).toThrow('Cannot read required input')
      } finally {
        spy.mockRestore()
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('surfaces baseline persistence failures instead of claiming a saved baseline', async () => {
    const engine = new SpecFreshnessEngine(await createCronusKernel())
    const dir = fs.mkdtempSync(path.join(process.cwd(), '.cronus-unsaved-spec-'))
    try {
      fs.writeFileSync(path.join(dir, '.cronus-evidence'), 'Not a writable evidence directory')
      expect(() => engine.captureFingerprint(dir)).toThrow('Cannot save requirement baseline')
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
