import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { PathProtector, SecretRedactor } from '@cronus/guard/guard'
import { preparePrdDraft, writePrdDraft, type PrdDraftContext, type PrdDraftServices } from '../src/prd-draft.js'

describe('Session-hosted PRD drafting', () => {
  let directory: string
  let services: PrdDraftServices
  let context: PrdDraftContext
  const output = () => path.join(fs.realpathSync(directory), '.cronus-evidence', 'prd-draft.md')
  const candidate = () => ({
    contextDigest: context.digest,
    draft: {
      title: 'User statistics',
      user: { text: 'Enterprise users', sourceIds: ['B2'] },
      problem: { text: 'Users need counts by role', sourceIds: ['B2'] },
      outcomes: [],
      inScope: [{ text: 'GET /api/users/stats', sourceIds: ['R1'] }],
      outOfScope: [],
      flows: [],
      acceptanceCriteria: [{ text: 'Endpoint returns role counts', sourceIds: ['B2', 'R1'] }],
      edgeCases: [],
      risks: [],
      openQuestions: []
    }
  })

  const runDraftCli = (payload: string | Buffer, mutation?: string) => {
    const input = path.join(fs.realpathSync(directory), '.cronus-evidence', 'prd-candidate.json')
    fs.mkdirSync(path.dirname(input))
    fs.writeFileSync(input, payload)
    const args: string[] = []
    if (mutation) {
      const preload = path.join(path.dirname(input), 'prd-race.mjs')
      fs.writeFileSync(preload, `
        import fs from 'node:fs'
        const stat = fs.statSync
        let changed = false
        fs.statSync = (filename, options) => {
          const snapshot = stat(filename, options)
          if (filename === ${JSON.stringify(input)} && !changed) {
            changed = true
            ${mutation}
          }
          return snapshot
        }
      `)
      args.push('--import', preload)
    }
    const cli = fileURLToPath(new URL('../bin/cronus.js', import.meta.url))
    return spawnSync(process.execPath, [...args, cli, 'prd', 'draft', 'brief.md'], {
      cwd: directory, encoding: 'utf8'
    })
  }

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cronus-prd-draft-'))
    fs.writeFileSync(path.join(directory, 'brief.md'),
      '# User stats\nEnterprise users need counts by role.\nShould inactive users count?\n')
    fs.mkdirSync(path.join(directory, 'src'))
    fs.writeFileSync(path.join(directory, 'src', 'api.ts'), "app.get('/api/users/stats', handler)\n")
    const protector = new PathProtector()
    const redactor = new SecretRedactor()
    services = {
      guard: {
        assertSafePath: target => protector.assertAllowed(target),
        containsSecrets: text => redactor.containsSecrets(text)
      }
    }
    context = preparePrdDraft(directory, 'brief.md')
  })

  afterEach(() => {
    vi.restoreAllMocks()
    fs.rmSync(directory, { recursive: true, force: true })
  })

  it.each(['brief.md', 'docs/brief.md'])('grounds %s, keeps explicit unknowns, and never claims approval', briefPath => {
    if (briefPath !== 'brief.md') {
      fs.mkdirSync(path.join(directory, 'docs'))
      fs.renameSync(path.join(directory, 'brief.md'), path.join(directory, briefPath))
    }
    context = preparePrdDraft(directory, briefPath, services)
    const result = writePrdDraft(directory, briefPath, candidate(), services)
    const markdown = fs.readFileSync(result.path, 'utf8')
    expect(result.path).toBe(output())
    expect(context.facts).toContainEqual({
      id: 'B3', location: `${briefPath}:3`, text: 'Should inactive users count?'
    })
    expect(markdown).toContain('DRAFT — NOT APPROVED')
    expect(markdown).toContain('Should inactive users count? [B3]')
    expect(markdown).toContain('AC-01: Endpoint returns role counts [B2, R1]')
    expect(markdown).toContain('R1** src/api.ts:1: GET /api/users/stats')
    expect(result.findings).toContain('Define an outcome and measurable success target with the product owner.')
    expect(result.findings).toContain('Resolve or explicitly defer open questions before approval.')
  })

  it('refuses to overwrite a draft', () => {
    writePrdDraft(directory, 'brief.md', candidate(), services)
    expect(() => writePrdDraft(directory, 'brief.md', candidate(), services)).toThrow('Draft already exists')
  })

  it('rejects unknown citations and stale context without writing a draft', () => {
    const untrusted = candidate()
    untrusted.draft.user.sourceIds = ['B999']
    expect(() => writePrdDraft(directory, 'brief.md', untrusted, services)).toThrow('Unknown source ID')
    fs.writeFileSync(path.join(directory, 'brief.md'), '# Changed brief\n')
    expect(() => writePrdDraft(directory, 'brief.md', candidate(), services)).toThrow('Invalid or stale candidate')
    expect(fs.existsSync(output())).toBe(false)
  })

  it('rejects malformed candidate shape rather than publishing an invented draft', () => {
    expect(() => writePrdDraft(directory, 'brief.md', {
      contextDigest: context.digest, draft: { title: 'Partial response' }
    }, services)).toThrow('Invalid user')
    expect(fs.existsSync(output())).toBe(false)
  })

  it('keeps unquoted questions and labels unsupported targets as proposals', () => {
    fs.writeFileSync(path.join(directory, 'brief.md'),
      '# User stats\nEnterprise users need counts by role.\n## Open Questions\n- Inclusion of inactive users TBD\n')
    context = preparePrdDraft(directory, 'brief.md', services)
    const proposal = { ...candidate(), draft: {
      ...candidate().draft,
      outcomes: [{ text: 'Increase adoption by 40%', sourceIds: [] }],
      inScope: [{ text: 'Export statistics', sourceIds: [] }],
      outOfScope: [{ text: 'Export statistics', sourceIds: [] }],
      acceptanceCriteria: [{ text: 'Improve performance', sourceIds: [] }]
    } }
    const result = writePrdDraft(directory, 'brief.md', proposal, services)
    const markdown = fs.readFileSync(result.path, 'utf8')
    expect(markdown).toContain('Increase adoption by 40% **[PROPOSED — no source]**')
    expect(markdown).toContain('Inclusion of inactive users TBD [B4]')
    expect(result.findings).toContain('Confirm outcome measures and targets with the product owner.')
    expect(result.findings).toContain('Confirm unsupported proposals with the product owner.')
    expect(result.findings).toContain('Resolve behavior listed both in and out of scope.')
    expect(result.findings).toContain('Replace vague acceptance criteria with observable results.')
  })

  it('rejects protected paths, symlinks, and sensitive briefs before returning context', () => {
    expect(() => preparePrdDraft(directory, '.env', services)).toThrow('protected')
    fs.symlinkSync('brief.md', path.join(directory, 'linked.md'))
    expect(() => preparePrdDraft(directory, 'linked.md', services)).toThrow('Symlinked')
    fs.writeFileSync(path.join(directory, 'brief.md'), 'Use password="do-not-send"')
    expect(() => preparePrdDraft(directory, 'brief.md', services)).toThrow('sensitive brief')
    expect(fs.existsSync(output())).toBe(false)
  })

  it('drafts valid non-ASCII candidate JSON at the exact byte limit through the CLI', () => {
    const valid = candidate()
    valid.draft.title = 'User statistics \u7edf\u8ba1'
    const json = JSON.stringify(valid)
    const result = runDraftCli(json + ' '.repeat(100_000 - Buffer.byteLength(json, 'utf8')))
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('Draft saved:')
    expect(fs.readFileSync(output(), 'utf8')).toContain(`# ${valid.draft.title}`)
  })

  it('rejects invalid UTF-8 inside otherwise valid candidate JSON through the CLI', () => {
    const bytes = Buffer.from(JSON.stringify(candidate()), 'utf8')
    bytes[bytes.indexOf('User statistics')] = 0xff
    const result = runDraftCli(bytes)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('[Cronus PRD Draft] Candidate read failed:')
    expect(fs.existsSync(output())).toBe(false)
  })

  it('rejects candidate symlink replacement after the CLI size check', () => {
    const peer = directory + '.candidate-peer.json'
    const payload = JSON.stringify(candidate())
    fs.writeFileSync(peer, payload, { flag: 'wx' })
    try {
      const result = runDraftCli(payload,
        `fs.unlinkSync(filename); fs.symlinkSync(${JSON.stringify(peer)}, filename);`)
      expect(result.status).toBe(1)
      expect(result.stderr).toContain('[Cronus PRD Draft] Candidate read failed:')
      expect(fs.readFileSync(peer, 'utf8')).toBe(payload)
      expect(fs.existsSync(output())).toBe(false)
    } finally {
      fs.unlinkSync(peer)
    }
  })

  it('rejects candidate JSON growth after the CLI size check', () => {
    const result = runDraftCli(JSON.stringify(candidate()), "fs.appendFileSync(filename, ' '.repeat(100_000));")
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('[Cronus PRD Draft] Candidate read failed:')
    expect(fs.existsSync(output())).toBe(false)
  })

  it('rejects a final brief symlink replacement after the initial size check', () => {
    const input = path.join(fs.realpathSync(directory), 'brief.md')
    const peer = directory + '.peer.md'
    fs.writeFileSync(peer, '# Peer brief must not enter context\n', { flag: 'wx' })
    try {
      const stat = fs.statSync
      let swapped = false
      vi.spyOn(fs, 'statSync').mockImplementation((filename, options) => {
        const snapshot = stat(filename, options)
        if (filename === input && !swapped) {
          swapped = true
          fs.unlinkSync(input)
          fs.symlinkSync(peer, input)
        }
        return snapshot
      })
      const scan = vi.spyOn(fs, 'readdirSync')
      expect(() => preparePrdDraft(directory, 'brief.md', services)).toThrow('[Cronus PRD Draft]')
      expect(scan).not.toHaveBeenCalled()
      expect(fs.readFileSync(peer, 'utf8')).toBe('# Peer brief must not enter context\n')
      expect(fs.existsSync(output())).toBe(false)
    } finally {
      fs.unlinkSync(peer)
    }
  })

  it('rejects brief growth after the initial size check before returning context', () => {
    const input = path.join(fs.realpathSync(directory), 'brief.md')
    const stat = fs.statSync
    let grown = false
    vi.spyOn(fs, 'statSync').mockImplementation((filename, options) => {
      const snapshot = stat(filename, options)
      if (filename === input && !grown) {
        grown = true
        fs.writeFileSync(input, 'Requirement sentence.\n'.repeat(1600))
      }
      return snapshot
    })
    const scan = vi.spyOn(fs, 'readdirSync')
    expect(() => preparePrdDraft(directory, 'brief.md', services)).toThrow('[Cronus PRD Draft]')
    expect(scan).not.toHaveBeenCalled()
    expect(fs.existsSync(output())).toBe(false)
  })

  it('bounds growth after descriptor inspection and closes the brief descriptor', () => {
    const input = path.join(fs.realpathSync(directory), 'brief.md')
    const stat = fs.fstatSync
    let opened: number | undefined
    const inspect = vi.spyOn(fs, 'fstatSync').mockImplementation(fd => {
      opened = fd
      const snapshot = stat(fd)
      fs.writeFileSync(input, 'Requirement sentence.\n'.repeat(1600))
      return snapshot
    })
    expect(() => preparePrdDraft(directory, 'brief.md', services)).toThrow('[Cronus PRD Draft]')
    inspect.mockRestore()
    const fd = opened
    if (fd === undefined) throw new Error('Brief descriptor was not inspected')
    expect(() => fs.fstatSync(fd)).toThrow(/EBADF/)
    expect(fs.existsSync(output())).toBe(false)
  })

  it('grounds routes, types, and UI components natively without repo-intel while skipping protected files and node_modules', () => {
    fs.writeFileSync(path.join(directory, 'src', 'types.ts'), 'export interface UserStats { count: number }\nexport type RoleName = string\n')
    fs.writeFileSync(path.join(directory, 'src', 'StatsCard.tsx'), 'export function StatsCard() { return <div /> }\n')
    fs.mkdirSync(path.join(directory, 'node_modules', 'pkg'), { recursive: true })
    fs.writeFileSync(path.join(directory, 'node_modules', 'pkg', 'index.ts'), 'export interface IgnoredType {}\n')
    fs.writeFileSync(path.join(directory, '.env.local'), 'export interface SecretType {}\n')

    const first = preparePrdDraft(directory, 'brief.md')
    const second = preparePrdDraft(directory, 'brief.md')
    expect(first.digest).toBe(second.digest)
    const texts = first.facts.map(f => f.text)
    expect(texts).toContain('GET /api/users/stats')
    expect(texts).toContain('interface UserStats')
    expect(texts).toContain('type RoleName')
    expect(texts).toContain('UI StatsCard')
    expect(texts).not.toContain('interface IgnoredType')
    expect(texts).not.toContain('interface SecretType')
  })
})
