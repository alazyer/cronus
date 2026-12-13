import { afterEach, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  BUILTIN_PLAYBOOK_IDS, PlaybookError, checkPlanSections, formatPlaybookContext,
  formatPlaybookDetail, listAvailablePlaybooks, listBuiltinPlaybooks, parsePlaybookSelection,
  projectPlaybookView, resolvePlaybook, validatePlaybookSnapshot
} from '../src/playbook.js'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

function worktree(): string {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cronus-playbook-')))
  roots.push(root)
  return root
}

const sampleCustomCatalog = {
  schemaVersion: 1,
  playbooks: {
    'db-migration': {
      title: 'Database Migration',
      summary: 'Reversible schema migration with backup and rollback checks.',
      minLevel: 'L2',
      requiredPlanSections: ['Migration Steps', 'Rollback Plan', 'Verification Plan'],
      maxConsecutiveVerifyFailures: 2,
      stages: {
        understand: ['Inspect current schema and active readers.'],
        plan: ['Document forward and reverse DDL steps.'],
        implement: ['Keep migration idempotent and additive first.'],
        verify: ['Run migration check against disposable test fixture.'],
        review: ['Audit lock duration and rollback safety.'],
        finalize: ['Summarize migration safety proof.']
      },
      stopRules: ['Halt after 2 consecutive failed verify waves.'],
      reviewFocus: ['Zero-downtime expand/contract compatibility.']
    }
  }
}

it.each([
  { name: 'CSI', controls: '\u001b[31m\u001b[0m' },
  { name: 'OSC', controls: '\u001b]52;c;c2FmZQ==\u0007\u001b]0;title\u001b\\' },
  { name: 'C0 and C1', controls: '\u0007\b\r\u001bZ\u007f\u0085\u009b2J\u009f' }
])('safely displays $name playbook data without changing canonical metadata', ({ controls }) => {
  const root = worktree()
  const catalog = structuredClone(sampleCustomCatalog)
  const definition = catalog.playbooks['db-migration']
  definition.title = controls + 'Visible \u754c'
  definition.summary = controls + 'Summary\nline\tcolumn'
  definition.requiredPlanSections = [controls + 'Migration Steps']
  definition.stages.plan = [controls + 'Plan guidance']
  definition.stopRules = [controls + 'Stop guidance']
  definition.reviewFocus = [controls + 'Review guidance']
  const filename = path.join(root, 'cronus.playbooks.json')
  fs.writeFileSync(filename, JSON.stringify(catalog))
  const before = fs.readFileSync(filename)
  const snapshot = resolvePlaybook(root, { id: 'db-migration' })!
  const original = JSON.stringify(snapshot)
  for (const output of [
    formatPlaybookDetail(snapshot),
    formatPlaybookContext(projectPlaybookView(snapshot, 'plan', 0))
  ]) {
    expect(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/.test(output)).toBe(false)
    expect(output).toContain('Terminal controls removed')
    expect(output).toContain('Migration Steps')
    expect(output).toContain('Plan guidance')
  }
  expect(formatPlaybookDetail(snapshot)).toContain('Visible \u754c')
  expect(formatPlaybookDetail(snapshot)).toContain('Summary\nline\tcolumn')
  const cliPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../bin/cronus.js')
  for (const args of [['list', root], ['show', 'db-migration', root]]) {
    const plain = spawnSync(process.execPath, [cliPath, 'playbook', ...args], { encoding: 'utf8', timeout: 5000 })
    expect(plain.status).toBe(0)
    expect(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/.test(plain.stdout)).toBe(false)
    expect(plain.stdout).toContain('Terminal controls removed')
    const json = spawnSync(process.execPath, [cliPath, 'playbook', ...args, '--json'], { encoding: 'utf8', timeout: 5000 })
    expect(json.status).toBe(0)
    expect(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/.test(json.stdout)).toBe(false)
    const result = JSON.parse(json.stdout)
    expect(args[0] === 'show' ? result.playbook : result.playbooks.find((pb: { id: string }) => pb.id === snapshot.id)).toEqual(snapshot)
  }
  expect(JSON.stringify(snapshot)).toBe(original)
  expect(validatePlaybookSnapshot(snapshot).digest).toBe(snapshot.digest)
  expect(fs.readFileSync(filename).equals(before)).toBe(true)
})

it('ships deeply frozen built-in playbooks resolvable with zero catalog file', () => {
  const builtins = listBuiltinPlaybooks()
  expect(builtins.map(p => p.id)).toEqual([...BUILTIN_PLAYBOOK_IDS])
  const root = worktree()
  expect(resolvePlaybook(root, undefined)).toBeUndefined()
  for (const id of BUILTIN_PLAYBOOK_IDS) {
    const resolved = resolvePlaybook(root, { id })!
    expect(resolved.source).toBe('builtin')
    expect(resolved.catalogPath).toBeUndefined()
    expect(resolved.catalogSha256).toBeUndefined()
    expect(resolved.digest).toMatch(/^[a-f0-9]{64}$/)
    expect(Object.isFrozen(resolved)).toBe(true)
    expect(Object.isFrozen(resolved.stages)).toBe(true)
    expect(Object.isFrozen(resolved.requiredPlanSections)).toBe(true)
    expect(validatePlaybookSnapshot(resolved)).toEqual(resolved)
  }
  expect(resolvePlaybook(root, { id: 'risky-change' })!.minLevel).toBe('L2')
  expect(resolvePlaybook(root, { id: 'bug-fix' })!.maxConsecutiveVerifyFailures).toBe(3)
})

it('preserves existing project playbooks that share a new built-in identifier', () => {
  const root = worktree()
  fs.writeFileSync(path.join(root, 'cronus.playbooks.json'), JSON.stringify({
    schemaVersion: 1,
    playbooks: { 'performance-investigation': sampleCustomCatalog.playbooks['db-migration'] }
  }))
  const selected = resolvePlaybook(root, { id: 'performance-investigation' })!
  expect(selected).toMatchObject({ source: 'project', title: 'Database Migration' })
  expect(validatePlaybookSnapshot(selected)).toEqual(selected)
  expect(listAvailablePlaybooks(root).playbooks.filter(p => p.id === selected.id)).toEqual([selected])
  expect(resolvePlaybook(root, { id: 'read-only-investigation' })?.source).toBe('builtin')
})

it('resolves valid project playbooks from cronus.playbooks.json and rejects shadowing built-ins', () => {
  const root = worktree()
  fs.writeFileSync(path.join(root, 'cronus.playbooks.json'), JSON.stringify(sampleCustomCatalog))
  const resolved = resolvePlaybook(root, { id: 'db-migration' })!
  expect(resolved).toMatchObject({
    id: 'db-migration',
    source: 'project',
    minLevel: 'L2',
    catalogPath: 'cronus.playbooks.json',
    maxConsecutiveVerifyFailures: 2
  })
  expect(resolved.catalogSha256).toMatch(/^[a-f0-9]{64}$/)
  expect(validatePlaybookSnapshot(resolved)).toEqual(resolved)

  // Shadowing a built-in ID must fail closed for both custom and built-in selection.
  fs.writeFileSync(path.join(root, 'cronus.playbooks.json'), JSON.stringify({
    schemaVersion: 1,
    playbooks: { 'bug-fix': sampleCustomCatalog.playbooks['db-migration'] }
  }))
  expect(() => resolvePlaybook(root, { id: 'bug-fix' })).toThrow(PlaybookError)
  expect(() => resolvePlaybook(root, { id: 'db-migration' })).toThrow(PlaybookError)
})

it('rejects symlink, oversized, malformed, secret-bearing, and invalid project catalogs', () => {
  const root = worktree()
  expect(() => parsePlaybookSelection({ id: '../evil' })).toThrow(PlaybookError)
  expect(() => parsePlaybookSelection({ id: 'bug-fix', extra: true })).toThrow(PlaybookError)

  // Missing catalog for custom id
  expect(() => resolvePlaybook(root, { id: 'db-migration' })).toThrow(PlaybookError)

  // Symlinked catalog
  fs.writeFileSync(path.join(root, 'other.json'), JSON.stringify(sampleCustomCatalog))
  fs.symlinkSync('other.json', path.join(root, 'cronus.playbooks.json'))
  expect(() => resolvePlaybook(root, { id: 'db-migration' })).toThrow(PlaybookError)
  fs.unlinkSync(path.join(root, 'cronus.playbooks.json'))

  // Oversized catalog (>64 KiB)
  fs.writeFileSync(path.join(root, 'cronus.playbooks.json'), ' '.repeat(65 * 1024))
  expect(() => resolvePlaybook(root, { id: 'db-migration' })).toThrow(PlaybookError)

  // Secret-like text inside catalog
  const secretToken = ['ghp', 'a'.repeat(36)].join('_')
  const withSecret = structuredClone(sampleCustomCatalog)
  withSecret.playbooks['db-migration'].stopRules = [`Use token ${secretToken}`]
  fs.writeFileSync(path.join(root, 'cronus.playbooks.json'), JSON.stringify(withSecret))
  expect(() => resolvePlaybook(root, { id: 'db-migration' })).toThrow(PlaybookError)

  // Invalid maxConsecutiveVerifyFailures
  const badStreak = structuredClone(sampleCustomCatalog)
  badStreak.playbooks['db-migration'].maxConsecutiveVerifyFailures = 99
  fs.writeFileSync(path.join(root, 'cronus.playbooks.json'), JSON.stringify(badStreak))
  expect(() => resolvePlaybook(root, { id: 'db-migration' })).toThrow(PlaybookError)
})

it('rejects tampered saved playbook snapshots', () => {
  const root = worktree()
  const bugFix = resolvePlaybook(root, { id: 'bug-fix' })!
  expect(() => validatePlaybookSnapshot({ ...bugFix, title: 'Tampered' })).toThrow(PlaybookError)
  expect(() => validatePlaybookSnapshot({ ...bugFix, catalogPath: 'cronus.playbooks.json' })).toThrow(PlaybookError)
})

it('checks required Markdown plan sections while ignoring fenced code blocks and empty headings', () => {
  const required = ['Reproduction', 'Root Cause', 'Fix Plan', 'Verification Plan']
  const complete = [
    '## Reproduction',
    'Calling parse() on empty input throws.',
    '',
    '###   root   cause ',
    'Missing guard before split.',
    '',
    '## Fix Plan ##',
    'Return empty list when input is blank.',
    '',
    '## Verification Plan',
    'Run unit test for blank input.'
  ].join('\n')
  expect(checkPlanSections(complete, required)).toEqual([])

  const emptyAndFenced = [
    '## Reproduction',
    '',
    '## Root Cause',
    '```md',
    '## Fix Plan',
    'Fake content inside fence',
    '```',
    'Real root cause text.',
    '## Verification Plan'
  ].join('\n')
  expect(checkPlanSections(emptyAndFenced, required)).toEqual([
    'Reproduction', 'Fix Plan', 'Verification Plan'
  ])
})

it.each([0, 1, 2, 3])('ignores comment-contained plan headings with %i leading spaces', spaces => {
  const required = ['Root Cause', 'Fix Plan']
  const realPlan = '## Root Cause\nObserved cause.\n## Fix Plan\nMinimal fix.'
  const opener = ' '.repeat(spaces) + '<!--'
  const commented = [opener, realPlan, '-->'].join('\n')
  expect(checkPlanSections(commented, required)).toEqual(required)
  expect(checkPlanSections([opener, realPlan].join('\n'), required)).toEqual(required)
  expect(checkPlanSections([opener, '-- >', realPlan].join('\n'), required)).toEqual(required)
  expect(checkPlanSections([commented, realPlan].join('\n'), required)).toEqual([])
})

it.each(['`', '~'])('keeps comment-contained %s fences from hiding genuine plan headings', marker => {
  const realPlan = '## Root Cause\nObserved cause.'
  const commentedFence = ['<!--', marker.repeat(4) + 'md', '-->', realPlan].join('\r\n')
  expect(checkPlanSections(commentedFence, ['Root Cause'])).toEqual([])
})

it('preserves literal comment tokens and source-body counting outside comment delimiters', () => {
  const realPlan = '## Root Cause\nObserved cause.'
  for (const prefix of ['    <!--', '\t<!--', '\\<!--', 'Paragraph <!--', '<!-- note -->']) {
    expect(checkPlanSections([prefix, realPlan].join('\n'), ['Root Cause'])).toEqual([])
  }
  expect(checkPlanSections(['```md', '<!--', '```', realPlan].join('\n'), ['Root Cause'])).toEqual([])
  expect(checkPlanSections('## Root Cause\n<!-- source note -->', ['Root Cause'])).toEqual([])
  expect(checkPlanSections('## Root Cause\n`<!--`', ['Root Cause'])).toEqual([])
})

it.each([0, 1, 2, 3])('ignores invalid backtick fence info with %i leading spaces', spaces => {
  const required = ['Root Cause', 'Fix Plan']
  const realPlan = '## Root Cause\nObserved cause.\n## Fix Plan\nMinimal fix.'
  for (const length of [3, 4, 7]) {
    for (const info of ['lang`info', ' `only', ' lang ```', 'lang\\`info']) {
      const opener = ' '.repeat(spaces) + '`'.repeat(length) + info
      expect(checkPlanSections([opener, realPlan].join('\r\n'), required)).toEqual([])
    }
  }
})

it('preserves valid fence info and active-fence closing boundaries', () => {
  const required = ['Root Cause']
  const realPlan = '## Root Cause\nObserved cause.'
  for (const opener of ['```lang', '````lang', '```lang&#96;info', '```lang\uff40info', '~~~lang`info']) {
    expect(checkPlanSections([opener, realPlan].join('\n'), required)).toEqual(required)
  }
  const code = ['````lang', '````lang`info', realPlan].join('\n')
  expect(checkPlanSections(code, required)).toEqual(required)
  expect(checkPlanSections([code, '````', realPlan].join('\n'), required)).toEqual([])
  expect(checkPlanSections('## Root Cause\n```lang`info', required)).toEqual([])
})

it.each(['C#', 'Implementation in C#'])('preserves literal hash suffix in heading %s', title => {
  for (const hashes of ['##', '###']) {
    expect(checkPlanSections(hashes + ' ' + title + '\nMigration detail.', [title])).toEqual([])
  }
})

it('bounds heading validation with a long hash-free ASCII whitespace tail', () => {
  const script = [
    `import { checkPlanSections } from ${JSON.stringify(new URL('../dist/playbook.js', import.meta.url).href)}`,
    "console.log(JSON.stringify(checkPlanSections('## Root Cause' + ' \\t'.repeat(131072) + '\\nBody.', ['Root Cause'])))"
  ].join('\n')
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    encoding: 'utf8',
    timeout: 2000
  })
  expect(result.error).toBeUndefined()
  expect(result.status).toBe(0)
  expect(JSON.parse(result.stdout)).toEqual([])
})

it.each(['#', '###', '\u00a0#', '\u2003##', ' #\u00a0', ' #\u2028'])('keeps non-closing hash suffix %j in section names', suffix => {
  const title = 'Root Cause' + suffix
  const content = '## ' + title + '\nObserved cause.'
  expect(checkPlanSections(content, ['Root Cause'])).toEqual(['Root Cause'])
  expect(checkPlanSections(content, [title])).toEqual([])
})

it('preserves ASCII closing hashes and Unicode trailing title whitespace', () => {
  const required = ['Root Cause']
  for (const separator of [' ', '\t', ' \t', '\t ']) {
    for (const marker of ['#', '###']) {
      const content = '### Root Cause' + separator + marker + ' \t\nObserved cause.'
      expect(checkPlanSections(content, required)).toEqual([])
    }
  }
  expect(checkPlanSections('## Root Cause \u2029\nObserved cause.', required)).toEqual([])
  expect(checkPlanSections('## Root Cause\n### Other\u2028#\nOther body.', required)).toEqual(required)
})

it('distinguishes empty closing hashes from Unicode-prefixed literal hash titles', () => {
  for (const marker of ['#', '###']) {
    expect(checkPlanSections('## ' + marker + '\nBody.', [marker])).toEqual([marker])
    expect(checkPlanSections('## \u00a0' + marker + '\nBody.', [marker])).toEqual([])
  }
})

it.each(['\u00a0', '\u000b', '\u000c', '\u2003'])('ignores invalid ATX heading separators %j', separator => {
  const required = ['Root Cause']
  const realPlan = '## Root Cause\nObserved cause.'
  for (const hashes of ['##', '###']) {
    for (const suffix of ['', ' \t']) {
      const fake = hashes + separator + suffix + 'Root Cause\nObserved cause.'
      expect(checkPlanSections(fake, required)).toEqual(required)
      expect(checkPlanSections([fake, realPlan].join('\n'), required)).toEqual([])
    }
  }
})

it('preserves ASCII heading separators, Unicode title normalization and literal body lines', () => {
  const required = ['Root Cause']
  for (const separator of [' ', '\t', ' \t', '\t ']) {
    for (const padding of ['\u00a0', '\u2028', '\u2029']) {
      const content = '###' + separator + padding + 'Root\u2003Cause ##\r\nObserved cause.'
      expect(checkPlanSections(content, required)).toEqual([])
    }
  }
  expect(checkPlanSections('## Root Cause\n###\u00a0Literal body', required)).toEqual([])
})

it.each(['`', '~'])('keeps headings fenced after a shorter %s closing delimiter', marker => {
  const required = ['Root Cause', 'Fix Plan']
  const realPlan = '## Root Cause\nObserved cause.\n## Fix Plan\nMinimal fix.'
  const fenced = [marker.repeat(4) + 'md', marker.repeat(3), realPlan].join('\n')
  expect(checkPlanSections(fenced, required)).toEqual(required)
  expect(checkPlanSections([fenced, marker.repeat(4), realPlan].join('\n'), required)).toEqual([])
})

it.each(['`', '~'])('matches %s closing fences by type, length and whitespace-only suffix', marker => {
  const required = ['Root Cause']
  const realPlan = '## Root Cause\nObserved cause.'
  for (const closing of [marker.repeat(4), marker.repeat(5), marker.repeat(4) + ' \t']) {
    const content = [marker.repeat(4) + 'md', '## Fenced heading', closing, realPlan].join('\r\n')
    expect(checkPlanSections(content, required)).toEqual([])
  }
  const other = marker === '`' ? '~' : '`'
  for (const closing of [other.repeat(4), marker.repeat(4) + 'md']) {
    expect(checkPlanSections([marker.repeat(4), closing, realPlan].join('\n'), required)).toEqual(required)
  }
  expect(checkPlanSections(['## Root Cause', marker.repeat(4), 'Evidence code.', marker.repeat(4)]
    .join('\n'), required)).toEqual([])
})

it.each(['    ', '\t', ' \t', '   \t'])('ignores code headings indented with %j', indent => {
  const required = ['Root Cause', 'Fix Plan']
  const code = ['## Root Cause', 'Observed cause.', '## Fix Plan', 'Minimal fix.']
    .map(line => indent + line).join('\n')
  expect(checkPlanSections(code, required)).toEqual(required)
})

it.each(['`', '~'])('ignores over-indented %s fence delimiters', marker => {
  const required = ['Root Cause']
  const realPlan = '## Root Cause\nObserved cause.'
  for (const indent of ['    ', '\t']) {
    const pseudoFence = indent + marker.repeat(3)
    expect(checkPlanSections([marker.repeat(3), pseudoFence, realPlan].join('\n'), required))
      .toEqual(required)
    expect(checkPlanSections([pseudoFence, '', realPlan].join('\n'), required)).toEqual([])
  }
})

it.each([0, 1, 2, 3])('accepts plan delimiters with %i leading spaces', spaces => {
  const indent = ' '.repeat(spaces)
  const content = [
    indent + '###\tRoot Cause ##',
    '    ## Literal code heading',
    indent + '## Fix Plan',
    indent + '~~~ts',
    'Evidence code.',
    indent + '~~~'
  ].join('\r\n')
  expect(checkPlanSections(content, ['Root Cause', 'Fix Plan'])).toEqual([])
})

it('projects compact stage-scoped playbook view and formats human summary', () => {
  const bugFix = listBuiltinPlaybooks().find(p => p.id === 'bug-fix')!
  const planView = projectPlaybookView(bugFix, 'plan', 1)
  expect(planView.activeStage).toBe('plan')
  expect(planView.reviewFocus).toBeUndefined()
  expect(planView.consecutiveVerifyFailures).toBe(1)
  const reviewView = projectPlaybookView(bugFix, 'review', 0)
  expect(reviewView.reviewFocus).toEqual(bugFix.reviewFocus)
  const formatted = formatPlaybookContext(reviewView)
  expect(formatted).toContain('Playbook: bug-fix')
  expect(formatted).toContain('Review Focus:')
  const detail = formatPlaybookDetail(bugFix)
  expect(detail).toContain('Playbook: bug-fix — Bug Fix')
  expect(detail).toContain('Verify Stop Rule: halt to plan after 3 consecutive failed waves')
  expect(detail).toContain('Stage (plan):')
  expect(detail).toContain('Review Focus:')
})

it('lists built-in and deterministically sorted project playbooks and fails closed on bad target or catalog', () => {
  const root = worktree()
  const empty = listAvailablePlaybooks(root)
  expect(empty.hasProjectCatalog).toBe(false)
  expect(empty.catalogPath).toBeUndefined()
  expect(empty.playbooks.map(p => p.id)).toEqual([...BUILTIN_PLAYBOOK_IDS])

  // Empty string, nonexistent directory, and regular file must fail closed
  expect(() => listAvailablePlaybooks('')).toThrow(PlaybookError)
  expect(() => listAvailablePlaybooks('   ')).toThrow(PlaybookError)
  expect(() => resolvePlaybook('', { id: 'bug-fix' })).toThrow(PlaybookError)
  expect(() => listAvailablePlaybooks(path.join(root, 'missing-dir'))).toThrow(PlaybookError)
  const regularFile = path.join(root, 'not-a-dir.txt')
  fs.writeFileSync(regularFile, 'hello')
  expect(() => listAvailablePlaybooks(regularFile)).toThrow(PlaybookError)
  expect(() => resolvePlaybook(path.join(root, 'missing-dir'), { id: 'bug-fix' })).toThrow(PlaybookError)
  expect(() => resolvePlaybook(root, { id: '__proto__' })).toThrow(PlaybookError)
  expect(() => resolvePlaybook(root, { id: 'constructor' })).toThrow(PlaybookError)
  expect(() => resolvePlaybook(root, { id: 'toString' })).toThrow(PlaybookError)

  // Project catalog entries appear deterministically sorted after built-ins
  const multiCatalog = {
    schemaVersion: 1,
    playbooks: {
      'z-release': sampleCustomCatalog.playbooks['db-migration'],
      'a-hotfix': sampleCustomCatalog.playbooks['db-migration']
    }
  }
  fs.writeFileSync(path.join(root, 'cronus.playbooks.json'), JSON.stringify(multiCatalog))
  const inspected = listAvailablePlaybooks(root)
  expect(inspected.hasProjectCatalog).toBe(true)
  expect(inspected.catalogPath).toBe('cronus.playbooks.json')
  expect(inspected.catalogSha256).toMatch(/^[a-f0-9]{64}$/)
  expect(inspected.playbooks.map(p => p.id)).toEqual([...BUILTIN_PLAYBOOK_IDS, 'a-hotfix', 'z-release'])
  const customDetail = formatPlaybookDetail(inspected.playbooks.find(p => p.id === 'a-hotfix')!)
  expect(customDetail).toContain('Source: project (cronus.playbooks.json)')

  // Malformed catalog fails closed
  fs.writeFileSync(path.join(root, 'cronus.playbooks.json'), '{not-json')
  expect(() => listAvailablePlaybooks(root)).toThrow(PlaybookError)
})

it('supports cronus playbook list, show, validate and fails closed on invalid catalogs via CLI', () => {
  const cliPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../bin/cronus.js')
  const runCli = (args: string[]) => spawnSync(process.execPath, [cliPath, ...args], { encoding: 'utf8' })

  const root = worktree()
  const helpRes = runCli(['playbook', '--help'])
  expect(helpRes.status).toBe(0)
  expect(helpRes.stdout).toContain('cronus playbook list|show|validate')
  expect(runCli(['playbook', 'show', '--help']).status).toBe(0)
  expect(runCli(['playbook', 'list', '-h']).status).toBe(0)
  expect(runCli(['playbook', '--help', '--unknown']).status).toBe(1)
  expect(runCli(['playbook', '--json']).status).toBe(1)
  expect(JSON.parse(runCli(['playbook', '--json']).stdout)).toMatchObject({ ok: false })

  const listNoCatalog = runCli(['playbook', 'list', root, '--json'])
  expect(listNoCatalog.status).toBe(0)
  const parsedList = JSON.parse(listNoCatalog.stdout)
  expect(parsedList.ok).toBe(true)
  expect(parsedList.hasProjectCatalog).toBe(false)
  expect(parsedList.playbooks.map((p: { id: string }) => p.id)).toEqual([...BUILTIN_PLAYBOOK_IDS])
  expect(JSON.parse(runCli(['playbook', 'list', '--json', root]).stdout).ok).toBe(true)
  expect(JSON.parse(runCli(['playbook', '--json', 'list', root]).stdout).ok).toBe(true)

  // Empty-string args, prototype IDs, duplicate --json, excess args, and secret-like flags fail closed without echoing raw args
  expect(runCli(['playbook', 'validate', '', '--json']).status).toBe(1)
  expect(runCli(['playbook', 'show', 'bug-fix', '', '--json']).status).toBe(1)
  expect(runCli(['playbook', 'show', 'constructor', root, '--json']).status).toBe(1)
  expect(runCli(['playbook', 'list', '--json', '--json']).status).toBe(1)
  expect(runCli(['playbook', 'list', root, 'extra', '--json']).status).toBe(1)
  expect(runCli(['playbook', 'show', 'bug-fix', root, 'extra', '--json']).status).toBe(1)

  const validateNoCatalog = runCli(['playbook', 'validate', root, '--json'])
  expect(validateNoCatalog.status).toBe(0)
  expect(JSON.parse(validateNoCatalog.stdout)).toMatchObject({
    ok: true, hasProjectCatalog: false, builtinCount: BUILTIN_PLAYBOOK_IDS.length, projectPlaybooks: []
  })

  fs.writeFileSync(path.join(root, 'cronus.playbooks.json'), JSON.stringify(sampleCustomCatalog))
  const showCustom = runCli(['playbook', 'show', 'db-migration', root, '--json'])
  expect(showCustom.status).toBe(0)
  expect(JSON.parse(showCustom.stdout)).toMatchObject({
    ok: true,
    playbook: { id: 'db-migration', source: 'project', minLevel: 'L2', maxConsecutiveVerifyFailures: 2 }
  })

  const showText = runCli(['playbook', 'show', 'bug-fix', root])
  expect(showText.status).toBe(0)
  expect(showText.stdout).toContain('Playbook: bug-fix — Bug Fix')

  const showInvestigation = runCli(['playbook', 'show', 'read-only-investigation', root, '--json'])
  expect(showInvestigation.status).toBe(0)
  expect(JSON.parse(showInvestigation.stdout).playbook).toMatchObject({
    id: 'read-only-investigation', source: 'builtin'
  })

  const validateValid = runCli(['playbook', 'validate', root, '--json'])
  expect(validateValid.status).toBe(0)
  expect(JSON.parse(validateValid.stdout)).toMatchObject({
    ok: true, hasProjectCatalog: true, builtinCount: BUILTIN_PLAYBOOK_IDS.length, projectPlaybooks: ['db-migration']
  })

  // Malformed catalog fails closed with exit code 1 and structured JSON error
  fs.writeFileSync(path.join(root, 'cronus.playbooks.json'), JSON.stringify({
    schemaVersion: 1,
    playbooks: { 'bug-fix': sampleCustomCatalog.playbooks['db-migration'] }
  }))
  const validateShadow = runCli(['playbook', 'validate', root, '--json'])
  expect(validateShadow.status).toBe(1)
  const shadowPayload = JSON.parse(validateShadow.stdout)
  expect(shadowPayload.ok).toBe(false)
  expect(shadowPayload.error).toContain('cannot redefine built-in')

  // Unknown option fails closed without echoing raw option value
  const badFlag = runCli(['playbook', 'list', root, '--api-key=secret-token', '--json'])
  expect(badFlag.status).toBe(1)
  const badFlagPayload = JSON.parse(badFlag.stdout)
  expect(badFlagPayload).toMatchObject({ ok: false })
  expect(badFlagPayload.error).not.toContain('secret-token')
})
