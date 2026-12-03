import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { PathProtector, SecretRedactor } from '@cronus/guard'
import { AstScanner } from '@cronus/repo-intel'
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
      },
      intel: new AstScanner()
    }
    context = preparePrdDraft(directory, 'brief.md', services)
  })

  afterEach(() => {
    fs.rmSync(directory, { recursive: true, force: true })
  })

  it('grounds a host-authored draft, keeps explicit unknowns, and never claims approval', () => {
    const result = writePrdDraft(directory, 'brief.md', candidate(), services)
    const markdown = fs.readFileSync(result.path, 'utf8')
    expect(result.path).toBe(output())
    expect(context.facts).toContainEqual({
      id: 'B3', location: 'brief.md:3', text: 'Should inactive users count?'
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
})
