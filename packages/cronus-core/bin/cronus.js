#!/usr/bin/env node

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PathProtector, SecretRedactor } from '@cronus/guard'
import { AstScanner } from '@cronus/repo-intel'
import { nativePluginCommand, PLUGIN_HELP } from '../dist/plugin-command.js'
import { runSkillsCommand, SKILLS_HELP } from '../dist/skills-command.js'
import { runSetupCommand, SETUP_HELP } from '../dist/setup-command.js'
import { createCronusKernel } from '../dist/kernel.js'
import { DeliveryPipeline, writeSafeEvidenceArtifact } from '../dist/delivery-pipeline.js'
import { AutoRepairEngine } from '../dist/auto-repair.js'
import { CronusDashboardServer } from '../dist/dashboard.js'
import { GitHookManager } from '../dist/git-hook.js'
import { loadCronusConfig, formatConfig, assertAutonomyLevel } from '../dist/config.js'
import { parseTasteSelection, TasteError } from '../dist/taste.js'
import { listAvailablePlaybooks, resolvePlaybook, formatPlaybookDetail, PlaybookError } from '../dist/playbook.js'
import { CronusDoctor } from '../dist/doctor.js'
import { WorkspaceStatusInspector } from '../dist/status.js'
import { DeliveryHistoryTracker } from '../dist/history.js'
import { CronusCiRunner } from '../dist/ci.js'
import { CronusWatcher } from '../dist/watcher.js'
import { AdversarialReviewEngine } from '../dist/adversarial-review.js'
import { decomposePrd, formatPrdContractMarkdown } from '../dist/prd-decomposer.js'
import { preparePrdDraft, writePrdDraft } from '../dist/prd-draft.js'
import { formatTerminalJSON, formatTerminalText, readSafeCatalog } from '../dist/safe-catalog.js'
import { productInputPath, scopedPath } from '../dist/native/storage.js'
import { RsiEvolutionEngine } from '../dist/rsi/index.js'

const PLAYBOOK_HELP = `cronus playbook list|show|validate [options]
  list [targetDir] [--json]       List built-in and project playbooks
  show <id> [targetDir] [--json]  Inspect enforced rules, sections, and stage steps
  validate [targetDir] [--json]   Validate cronus.playbooks.json (fail-closed)`

const PLAYBOOK_SUBCOMMANDS = new Set(['help', 'list', 'show', 'validate'])

function runPlaybookCommand(args) {
  let isJson = false
  let wantHelp = false
  const positional = []
  try {
    for (let i = 1; i < args.length; i++) {
      const arg = args[i]
      if (typeof arg !== 'string' || !arg.trim()) {
        throw new PlaybookError('Playbook arguments must be non-empty')
      }
      if (arg === '--json') {
        if (isJson) throw new PlaybookError('Duplicate --json option')
        isJson = true
      } else if (arg === '--help' || arg === '-h') {
        wantHelp = true
      } else if (arg.startsWith('-')) {
        throw new PlaybookError('Unknown playbook option')
      } else {
        positional.push(arg)
      }
    }
    const [sub, ...rest] = positional
    if (wantHelp || sub === 'help' || (!sub && !isJson)) {
      if (isJson || rest.length > 0 || (sub !== undefined && !PLAYBOOK_SUBCOMMANDS.has(sub))) {
        throw new PlaybookError(`Usage:\n${PLAYBOOK_HELP}`)
      }
      console.log(PLAYBOOK_HELP)
      return
    }
    if (sub === 'list') {
      if (rest.length > 1) throw new PlaybookError('Usage: cronus playbook list [targetDir] [--json]')
      const inspection = listAvailablePlaybooks(path.resolve(process.cwd(), rest[0] ?? '.'))
      if (isJson) {
        console.log(formatTerminalJSON({ ok: true, ...inspection }))
        return
      }
      console.log(`Available Playbooks (${inspection.playbooks.length}):`)
      for (const pb of inspection.playbooks) {
        const streak = pb.maxConsecutiveVerifyFailures !== undefined
          ? ` | stop: ${pb.maxConsecutiveVerifyFailures} failed waves` : ''
        console.log(formatTerminalText([
          `  - ${pb.id} [${pb.source}] (${pb.minLevel}${streak}) ${pb.digest.slice(0, 12)}`,
          `    ${pb.summary}`,
          `    Sections: ${pb.requiredPlanSections.map(s => `## ${s}`).join(', ')}`
        ].join('\n')))
      }
      return
    }
    if (sub === 'show') {
      if (rest.length < 1 || rest.length > 2) {
        throw new PlaybookError('Usage: cronus playbook show <id> [targetDir] [--json]')
      }
      const snapshot = resolvePlaybook(path.resolve(process.cwd(), rest[1] ?? '.'), { id: rest[0] })
      console.log(isJson ? formatTerminalJSON({ ok: true, playbook: snapshot }) : formatPlaybookDetail(snapshot))
      return
    }
    if (sub === 'validate') {
      if (rest.length > 1) throw new PlaybookError('Usage: cronus playbook validate [targetDir] [--json]')
      const inspection = listAvailablePlaybooks(path.resolve(process.cwd(), rest[0] ?? '.'))
      const projectPlaybooks = inspection.playbooks.filter(pb => pb.source === 'project').map(pb => pb.id)
      const builtinCount = inspection.playbooks.length - projectPlaybooks.length
      if (isJson) {
        console.log(formatTerminalJSON({
          ok: true,
          hasProjectCatalog: inspection.hasProjectCatalog,
          ...(inspection.catalogPath ? { catalogPath: inspection.catalogPath, catalogSha256: inspection.catalogSha256 } : {}),
          builtinCount,
          projectPlaybooks
        }))
        return
      }
      console.log(inspection.hasProjectCatalog
        ? `✅ Valid cronus.playbooks.json (${projectPlaybooks.length} project playbook(s): ${projectPlaybooks.join(', ')}; sha256: ${inspection.catalogSha256.slice(0, 12)}) + ${builtinCount} built-in playbooks.`
        : `✅ No cronus.playbooks.json found; ${builtinCount} built-in playbooks available.`)
      return
    }
    throw new PlaybookError(`Unknown playbook subcommand\n${PLAYBOOK_HELP}`)
  } catch (error) {
    const message = error instanceof PlaybookError
      ? error.message
      : '[Cronus Playbook] Playbook command failed; check target directory and catalog'
    if (isJson || args.slice(1).includes('--json')) {
      console.log(formatTerminalJSON({ ok: false, error: message }))
    } else {
      console.error(formatTerminalText(message))
    }
    process.exitCode = 1
  }
}

function parseTasteRun(args) {
  if (args[1] !== 'run' || args.length > 32) {
    throw new TasteError('Usage: cronus taste run <goal> [targetDir] --profile=<id> [--overrides=<stage-rules-json>] [--fix] [--level=L1..L5] [--prd=<file>] [--review=heuristic|subagents|hybrid]')
  }
  const flags = {}
  const positional = []
  for (let i = 2; i < args.length; i++) {
    const arg = args[i]
    if (!arg.startsWith('-')) {
      positional.push(arg)
      continue
    }
    const equals = arg.indexOf('=')
    const flag = equals < 0 ? arg : arg.slice(0, equals)
    if (!['--profile', '--overrides', '--fix', '--level', '--prd', '--review'].includes(flag) ||
        Object.hasOwn(flags, flag) || (flag === '--fix' && equals >= 0)) {
      throw new TasteError('Unknown, duplicate or unsupported taste run argument')
    }
    if (flag === '--fix') {
      flags[flag] = true
      continue
    }
    const value = equals < 0 ? args[++i] : arg.slice(equals + 1)
    if (!value || value.startsWith('-')) throw new TasteError('Taste run argument requires a value')
    flags[flag] = value
  }
  if (!positional[0]?.trim() || positional.length > 2) {
    throw new TasteError('Taste run requires a goal and at most one target directory')
  }
  let overrides
  if (flags['--overrides'] !== undefined) {
    if (Buffer.byteLength(flags['--overrides'], 'utf8') > 4096) throw new TasteError('Overrides exceed 4 KiB')
    try {
      overrides = JSON.parse(flags['--overrides'])
    } catch {
      throw new TasteError('Overrides must contain valid stage-rules JSON')
    }
  }
  const selection = parseTasteSelection({
    profile: flags['--profile'],
    ...(flags['--overrides'] !== undefined ? { overrides } : {})
  })
  if (flags['--level'] !== undefined) {
    try {
      assertAutonomyLevel(flags['--level'])
    } catch {
      throw new TasteError('Unknown autonomy level')
    }
  }
  if (flags['--review'] !== undefined && !['heuristic', 'subagents', 'hybrid'].includes(flags['--review'])) {
    throw new TasteError('Unsupported review methodology')
  }
  return {
    selection,
    options: {
      goal: positional[0],
      targetDir: path.resolve(process.cwd(), positional[1] || '.'),
      level: flags['--level'],
      prdPath: flags['--prd'],
      reviewMode: flags['--review'],
      autoRepair: flags['--fix'] === true,
      onRepairIteration: () => {}
    }
  }
}

async function runPrdCommand(args) {
  const protector = new PathProtector()
  const redactor = new SecretRedactor()
  const services = {
    guard: {
      assertSafePath: target => protector.assertAllowed(target),
      containsSecrets: text => redactor.containsSecrets(text)
    },
    intel: new AstScanner()
  }

  if (args[1] === 'context') {
    if (!args[2] || args.length !== 3) {
      console.error('Usage: cronus prd context <brief.md>')
      process.exitCode = 1
      return
    }
    console.log(JSON.stringify(preparePrdDraft(process.cwd(), args[2], services), null, 2))
    return
  }
  if (args[1] === 'draft') {
    if (!args[2] || args.length !== 3) {
      console.error('Usage: cronus prd draft <brief.md>')
      process.exitCode = 1
      return
    }
    try {
      const root = fs.realpathSync(process.cwd())
      const candidatePath = scopedPath(root, '.cronus-evidence/prd-candidate.json')
      const candidateLimit = 100_000
      const stat = fs.statSync(candidatePath)
      if (!stat.isFile() || stat.size > candidateLimit) {
        throw new Error('[Cronus PRD Draft] Candidate must be a JSON file of at most 100 KB')
      }
      const raw = readSafeCatalog(root, path.relative(root, candidatePath), candidateLimit, message => {
        throw new Error(`[Cronus PRD Draft] Candidate read failed: ${message}`)
      }).text
      let candidate
      try {
        candidate = JSON.parse(raw)
      } catch {
        throw new Error('[Cronus PRD Draft] Candidate file must contain valid JSON')
      }
      const result = writePrdDraft(root, args[2], candidate, services)
      console.log(`Draft saved: ${path.relative(process.cwd(), result.path)} (NOT APPROVED)`)
      for (const finding of result.findings) console.log(`Review: ${finding}`)
    } catch (error) {
      const safe = error instanceof Error && (
        error.message.startsWith('[Cronus PRD Draft]') ||
        ['NativeDeliveryError', 'ProtectedPathViolationError'].includes(error.name) ||
        ['ENOENT', 'EACCES', 'ENOTDIR'].includes(error.code)
      )
      console.error(safe ? error.message : 'PRD drafting failed; check the brief and candidate input')
      process.exitCode = 1
    }
    return
  }
  const prdPath = args[1]
  if (!prdPath) {
    console.error('Usage: cronus prd <path-to-prd.md>')
    process.exitCode = 1
    return
  }
  const fullPath = productInputPath(fs.realpathSync(process.cwd()), prdPath)
  protector.assertAllowed(fullPath)
  if (!fs.existsSync(fullPath)) {
    console.error(`File not found: ${fullPath}`)
    process.exitCode = 1
    return
  }
  const raw = fs.readFileSync(fullPath, 'utf-8')
  console.log(`📋 [PRD Decomposer] Analyzing specification from: ${prdPath}`)
  const decomposed = await decomposePrd(raw, { strict: true })
  console.log(formatPrdContractMarkdown(decomposed))
  const { config } = loadCronusConfig(process.cwd())
  const savedContractPath = writeSafeEvidenceArtifact(
    process.cwd(),
    config.evidenceDir,
    'spec-contract.json',
    JSON.stringify(decomposed, null, 2),
    text => redactor.redact(text)
  )
  console.log(`\n💾 Saved contract to: ${path.relative(process.cwd(), savedContractPath)}`)
}

async function main() {
  const args = process.argv.slice(2)
  const rawCommand = args[0] || 'help'
  // Support user-friendly aliases
  const aliasMap = {
    s: 'status',
    d: 'doctor',
    v: 'verify',
    p: 'plugin',
    h: 'help',
    '-h': 'help',
    '--help': 'help'
  }
  const command = aliasMap[rawCommand] || rawCommand

  if (command === 'plugin') {
    if (!args[1] || args[1] === 'help' || args[1] === '--help') {
      console.log(PLUGIN_HELP)
      return
    }
    const bin = path.dirname(fileURLToPath(import.meta.url))
    const result = nativePluginCommand(args.slice(1), {
      cwd: process.cwd(), assetDirectories: [path.resolve(bin, '../plugins'), path.resolve(bin, '../dist/plugins')]
    })
    console.log(JSON.stringify(result, null, 2))
    if ('ok' in result && !result.ok) process.exitCode = 1
    return
  }

  if (command === 'playbook') {
    runPlaybookCommand(args)
    return
  }

  if (command === 'skills') {
    if (!args[1] || args[1] === 'help' || args[1] === '--help') {
      console.log(SKILLS_HELP)
      return
    }
    try {
      const result = runSkillsCommand(args.slice(1))
      console.log(result.output)
      if (!result.ok) process.exitCode = 1
    } catch (error) {
      console.error(error instanceof Error ? error.message : error)
      process.exitCode = 1
    }
    return
  }

  if (command === 'setup') {
    if (!args[1] || args[1] === 'help' || args[1] === '--help' || args.slice(1).includes('--help')) {
      console.log(SETUP_HELP)
      return
    }
    try {
      const result = runSetupCommand(args.slice(1))
      console.log(result.output)
      if (!result.ok) process.exitCode = 1
    } catch (error) {
      console.error(error instanceof Error ? error.message : error)
      process.exitCode = 1
    }
    return
  }

  if (command === 'prd') {
    await runPrdCommand(args)
    return
  }

  if (command === 'taste') {
    try {
      const { options, selection } = parseTasteRun(args)
      const pipeline = new DeliveryPipeline(await createCronusKernel())
      const receipt = await pipeline.runWithTaste(options, selection)
      console.log(formatTerminalJSON(receipt))
      if (!receipt.success) process.exitCode = 1
    } catch (error) {
      console.log(formatTerminalJSON({
        schemaVersion: 1, tasteDigest: null, success: false, result: null,
        error: error instanceof TasteError ? error.message : 'Taste delivery failed; no successful delivery receipt issued'
      }))
      process.exitCode = 1
    }
    return
  }

  const kernel = await createCronusKernel()
  const pipeline = new DeliveryPipeline(kernel)

  switch (command) {
    case 'init': {
      const targetDir = path.resolve(process.cwd(), args[1] || '.')
      console.log(`⚡ [Cronus Project Init] Initializing in: ${targetDir}`)
      const res = pipeline.initProject(targetDir)
      console.log(`✅ ${res.message}`)
      break
    }

    case 'diff': {
      const targetDir = path.resolve(process.cwd(), args[1] || '.')
      console.log(`🔍 [Semantic AST Diff] Inspecting changes against AST in: ${targetDir}`)
      const res = await pipeline.executeDiff(targetDir)
      console.log(res.summaryMarkdown)
      break
    }

    case 'ground': {
      const targetDir = path.resolve(process.cwd(), args[1] || '.')
      console.log(`🔍 [Gate 1: Ingest & Ground] Scanning target: ${targetDir}`)
      const res = await pipeline.executeGate1(targetDir)
      console.log(res.topologyMarkdown)
      break
    }

    case 'plan': {
      const goal = args[1] || 'Autonomous Feature Delivery'
      const targetDir = path.resolve(process.cwd(), args[2] || '.')
      console.log(`📋 [Gate 2: Plan & ADR] Decomposing goal: "${goal}"`)
      const res = await pipeline.executeGate2(goal, { targetDir })
      console.log(`\n${res.adrContent}\n`)
      console.log(res.roadmapMarkdown)
      break
    }

    case 'audit': {
      const targetDir = path.resolve(process.cwd(), args[1] || '.')
      console.log(`🛡️  [Gate 3: Pre-flight Audit] Checking uncommitted changes in: ${targetDir}`)
      const res = await pipeline.executeAudit(targetDir)
      console.log(`\n--- Audit Summary ---`)
      console.log(`Changed Files (${res.changedFiles.length}): ${res.changedFiles.join(', ') || 'None'}`)
      if (res.safe) {
        console.log(`Status: CLEAN ✅ No secrets or protected path violations.`)
      } else {
        console.error(`Status: BLOCKED ❌`)
        for (const issue of res.issues) {
          console.error(`  - ${issue}`)
        }
        process.exit(1)
      }
      break
    }

    case 'verify': {
      const targetDir = path.resolve(process.cwd(), args[1] || '.')
      console.log(`🧪 [Gate 4: Self-Verification] Verifying target: ${targetDir}`)
      const { config } = loadCronusConfig(targetDir)
      const res = await kernel.verifier.verify({
        cwd: targetDir,
        stages: config.stages ?? ['typecheck', 'test']
      })
      if (res.ok) {
        console.log(`\n✅ ${res.summary}`)
        process.exit(0)
      } else {
        console.error(`\n❌ ${res.summary}`)
        console.error(res.feedbackPrompt)
        process.exit(1)
      }
      break
    }

    case 'fix': {
      const targetDir = path.resolve(process.cwd(), args[1] || '.')
      const maxRetries = args[2] !== undefined ? Number(args[2]) : undefined
      console.log(`🔧 [Auto-Repair Engine] Starting autonomous repair loop for: ${targetDir}`)
      const engine = new AutoRepairEngine(kernel)
      const res = await engine.repair({
        targetDir,
        maxRetries,
        onIteration: (iter, msg) => console.log(`  [Iteration ${iter}] ${msg}`)
      })
      console.log(`\n--- Auto-Repair Summary ---`)
      console.log(`Status: ${res.fixed ? 'FIXED ✅' : 'FAILED ❌'}`)
      console.log(`Summary: ${res.summary}`)
      if (res.repairedFiles.length > 0) {
        console.log(`Repaired Files: ${res.repairedFiles.join(', ')}`)
      }
      process.exit(res.fixed ? 0 : 1)
      break
    }

    case 'dashboard': {
      const targetDir = path.resolve(process.cwd(), args[1] || '.')
      const port = parseInt(args[2] || '3030', 10)
      const server = new CronusDashboardServer(kernel, targetDir)
      const running = await server.start(port)
      console.log(`\n==================================================`)
      console.log(`🚀 Cronus Dashboard active at: ${running.url}`)
      console.log(`📁 Inspecting project: ${targetDir}`)
      console.log(`⌨️  Press Ctrl+C to stop dashboard`)
      console.log(`==================================================\n`)
      break
    }

    case 'hook': {
      const subAction = args[1] || 'install'
      const hookType = args[2] || 'pre-push'
      const targetDir = path.resolve(process.cwd(), args[3] || '.')
      if (subAction === 'install') {
        const res = GitHookManager.installHook(targetDir, hookType)
        console.log(`✅ ${res.message}`)
      } else if (subAction === 'uninstall') {
        const res = GitHookManager.uninstallHook(targetDir, hookType)
        console.log(`🗑️  ${res.message}`)
      } else {
        console.error(`Unknown hook action "${subAction}". Use "install" or "uninstall".`)
        process.exit(1)
      }
      break
    }

    case 'review': {
      const remainingArgs = args.slice(1).filter(a => !a.startsWith('--'))
      const targetDir = path.resolve(process.cwd(), remainingArgs[0] || '.')
      const useSubagents = args.includes('--subagents') || args.includes('--agents')
      const useHybrid = args.includes('--hybrid')
      const mode = useSubagents ? 'subagents' : (useHybrid ? 'hybrid' : 'heuristic')
      console.log(`🛡️  [Adversarial Review] Inspecting working tree in: ${targetDir} (mode: ${mode})`)
      const diff = await kernel.evidence.captureSnapshot(targetDir)
      const reviewEngine = new AdversarialReviewEngine(kernel)
      const verdict = await reviewEngine.reviewCode(targetDir, diff, [], { mode })
      console.log(verdict.summaryMarkdown)
      if (!verdict.passed || verdict.hasBlockers) {
        process.exit(1)
      }
      break
    }

    case 'signoff': {
      const goal = args[1] || 'Cronus Delivery Feature'
      const targetDir = path.resolve(process.cwd(), args[2] || '.')
      console.log(`📦 [Gate 4: Evidence Packaging] Compiling signoff for: "${goal}"`)
      const res = await pipeline.executeGate4({ goal, targetDir })
      console.log(`\nReport: ${res.reportPath || 'Not issued — verification prerequisites failed'}`)
      console.log(`Verification status: ${res.passed ? 'PASSED' : 'FAILED / UNVERIFIED'}`)
      if (!res.passed) {
        process.exit(1)
      }
      break
    }

    case 'run': {
      const nonFlagArgs = args.slice(1).filter(a => !a.startsWith('--'))
      const goal = nonFlagArgs[0] || 'Autonomous Feature Delivery'
      const targetDir = path.resolve(process.cwd(), nonFlagArgs[1] || '.')
      const autoRepair = args.includes('--fix')
      const levelArg = args.find(a => a.startsWith('--level='))?.split('=')[1] || (args.includes('--level') ? args[args.indexOf('--level') + 1] : undefined)
      const prdArg = args.find(a => a.startsWith('--prd='))?.split('=')[1] || (args.includes('--prd') ? args[args.indexOf('--prd') + 1] : undefined)
      console.log(`🚀 [Full-Chain SDLC Loop] Starting delivery for: "${goal}" [Level: ${levelArg || 'Default'}]${autoRepair ? ' (with auto-repair)' : ''}${prdArg ? ` (PRD: ${prdArg})` : ''}`)
      const result = await pipeline.runFullDeliveryLoop({
        goal,
        targetDir,
        level: levelArg,
        autoRepair,
        prdPath: prdArg,
        onStateTransition: (event) => {
          console.log(`  🔄 [Lifecycle FSM] ${event.from} ➔ ${event.to}${event.reason ? ` (${event.reason})` : ''}`)
        },
        onRepairIteration: (iter, msg) => console.log(`  [Auto-Repair ${iter}] ${msg}`)
      })
      console.log(`\n--- Delivery Results ---`)
      console.log(`Final FSM State: ${result.finalState ?? 'completed'}`)
      console.log(`Autonomy Level: ${result.level ?? 'L3'} (${result.terminalAction ?? 'completed'})`)
      console.log(`Gate 1 Grounding: ${result.gate1.report.scannedFilesCount} files analyzed`)
      if (result.freshnessResult) {
        console.log(`Spec Freshness: ${result.freshnessResult.fresh ? 'FRESH ✅' : 'DRIFT DETECTED ⚠️'}`)
      }
      if (result.decomposedPrd) {
        console.log(`PRD Decomposed ACs: ${result.decomposedPrd.acceptanceCriteria.length} extracted (${result.specContractPath})`)
      }
      console.log(`Gate 2 Tasks Planned: ${result.gate2.tasks.length} tasks`)
      if (result.planReview) {
        console.log(`Plan Review: ${result.planReview.approved ? 'APPROVED ✅' : 'CRITIQUES IDENTIFIED ⚠️'}`)
      }
      if (result.codeReview) {
        console.log(`Heuristic Review (not independent agents): ${result.codeReview.passed ? 'PASSED ✅' : 'BLOCKERS DETECTED ❌'}`)
      }
      if (result.prReadyPath) {
        console.log(`PR Ready Artifact: ${result.prReadyPath}`)
      }
      if (result.ciReportPath) {
        console.log(`CI Report: ${result.ciReportPath}`)
      }
      if (result.autoRepaired) {
        console.log(`Auto-Repair: ACTIVATED & RESOLVED 🔧`)
      }
      console.log(`Gate 4 Verification: ${result.gate4.passed ? 'PASSED ✅' : 'FAILED ❌'}`)
      console.log(`Signoff Report: ${result.gate4.reportPath || 'Not issued'}`)
      if (result.decisionCard) {
        console.log(`\n${result.decisionCard.formattedMarkdown}\n`)
      }
      if (!result.success) {
        process.exit(1)
      }
      break
    }

    case 'doctor': {
      const isJson = args.includes('--json')
      const targetDir = path.resolve(process.cwd(), args.filter(a => a !== '--json')[1] || '.')
      if (!isJson) {
        console.log(`🩺 [Cronus Doctor] Running environment and toolchain diagnosis in: ${targetDir}`)
      }
      const doctor = new CronusDoctor(kernel)
      const report = await doctor.diagnose(targetDir)
      if (isJson) {
        console.log(JSON.stringify(report, null, 2))
      } else {
        console.log(doctor.formatReport(report))
      }
      if (report.failCount > 0) {
        process.exit(1)
      }
      break
    }

    case 'status': {
      const isJson = args.includes('--json')
      const targetDir = path.resolve(process.cwd(), args.filter(a => a !== '--json')[1] || '.')
      const inspector = new WorkspaceStatusInspector(kernel)
      const status = await inspector.inspect(targetDir)
      if (isJson) {
        console.log(JSON.stringify(status, null, 2))
      } else {
        console.log(inspector.formatStatus(status))
      }
      break
    }

    case 'config': {
      const targetDir = path.resolve(process.cwd(), args[1] || '.')
      const loaded = loadCronusConfig(targetDir)
      console.log(formatConfig(loaded))
      break
    }

    case 'history': {
      const targetDir = path.resolve(process.cwd(), args[1] || '.')
      const summary = DeliveryHistoryTracker.getSummary(targetDir)
      console.log(DeliveryHistoryTracker.formatSummary(summary))
      break
    }

    case 'ci': {
      const targetDir = path.resolve(process.cwd(), args[1] || '.')
      const ciRunner = new CronusCiRunner(kernel)
      const res = await ciRunner.run(targetDir)
      console.log(`\nCI Gate Status: ${res.passed ? 'PASSED ✅' : 'FAILED ❌'}`)
      console.log(`Report: ${res.reportPath}`)
      process.exit(res.passed ? 0 : 1)
      break
    }

    case 'watch': {
      const targetDir = path.resolve(process.cwd(), args[1] || '.')
      const autoFix = args.includes('--fix')
      const watcher = new CronusWatcher(kernel, targetDir)
      console.log(`\n==================================================`)
      console.log(`👀 Starting Cronus Continuous Verification Watcher`)
      console.log(`📁 Target: ${targetDir}`)
      console.log(`🔧 Auto-Fix on failure: ${autoFix ? 'ENABLED' : 'DISABLED'}`)
      console.log(`⌨️  Press Ctrl+C to stop watcher`)
      console.log(`==================================================\n`)
      watcher.start({ autoFix })
      // Keep process alive
      await new Promise(() => {})
      break
    }

    case 'rsi': {
      const subAction = args[1] || 'status'
      const targetDir = path.resolve(process.cwd(), args[2] || '.')
      const rsiEngine = new RsiEvolutionEngine(kernel)

      switch (subAction) {
        case 'status': {
          console.log(rsiEngine.formatStatus(targetDir))
          break
        }
        case 'triage': {
          console.log(`🔍 [Cronus RSI] Triaging historical defects in: ${targetDir}`)
          const report = rsiEngine.triage(targetDir)
          console.log(`\nAnalyzed Runs: ${report.totalRunsAnalyzed}`)
          console.log(`Problem Runs: ${report.problemRunsCount} (${report.problemRatePercent}%)`)
          console.log(`Recommendation: ${report.recommendation.toUpperCase()}`)
          if (report.defects.length > 0) {
            console.log(`\nIdentified Defect Groups:`)
            report.defects.forEach((d, idx) => {
              console.log(`${idx + 1}. [${d.signalKind.toUpperCase()}] ${d.title} (Count: ${d.count})`)
              console.log(`   Suggested Target: ${d.suggestedTarget}`)
              console.log(`   Action: ${d.suggestedAction}`)
            })
          } else {
            console.log(`✅ No defect patterns detected. Delivery pipeline is stable.`)
          }
          break
        }
        case 'evolve': {
          console.log(`🧬 [Cronus RSI] Running autonomous evolution cycle in: ${targetDir}`)
          const result = await rsiEngine.evolve(targetDir)
          console.log(`Triage Status: ${result.report.recommendation.toUpperCase()} (${result.report.signals.length} signals)`)
          if (!result.proposal) {
            console.log(`✅ System is clean and stable. No evolution proposal required.`)
          } else {
            console.log(`\n--- Evolution Proposal Formulated ---`)
            console.log(`Proposal ID: ${result.proposal.id} (Version: v${result.proposal.version})`)
            console.log(`Title: ${result.proposal.title}`)
            console.log(`Target: ${result.proposal.target}`)
            console.log(`Replay Status: ${result.proposal.status.toUpperCase()}`)
            console.log(`Replay Notes: ${result.proposal.replayNotes}`)
            if (result.decisionCard) {
              console.log(`\n${result.decisionCard.formattedMarkdown}\n`)
              if (result.proposal.status === 'replay_passed') {
                console.log(`To apply this proposal, run: cronus rsi apply ${result.proposal.id} ${targetDir}`)
              }
            }
          }
          break
        }
        case 'apply': {
          const proposalId = args[2]
          const applyTargetDir = path.resolve(process.cwd(), args[3] || '.')
          if (!proposalId) {
            console.error(`❌ Usage: cronus rsi apply <proposalId> [targetDir]`)
            process.exit(1)
          }
          console.log(`⚡ [Cronus RSI] Applying proposal ${proposalId} in: ${applyTargetDir}`)
          const res = rsiEngine.applyProposal(applyTargetDir, proposalId)
          console.log(`✅ ${res.message}`)
          break
        }
        case 'rollback': {
          const toVerArg = args[2] && !isNaN(Number(args[2])) ? Number(args[2]) : undefined
          const rbTargetDir = path.resolve(process.cwd(), (toVerArg !== undefined ? args[3] : args[2]) || '.')
          console.log(`⏪ [Cronus RSI] Rolling back RSI revision in: ${rbTargetDir}`)
          const res = rsiEngine.rollback(rbTargetDir, toVerArg)
          if (res.success) {
            console.log(`✅ ${res.message}`)
          } else {
            console.log(`⚠️  ${res.message}`)
          }
          break
        }
        default:
          console.log(`
Usage: cronus rsi <subcommand> [args]

Subcommands:
  status [targetDir]                  View current RSI version, defect health and proposals
  triage [targetDir]                  Analyze historical delivery failure traces and defects
  evolve [targetDir]                  Run complete evolution cycle: triage, propose, replay & card
  apply <proposalId> [targetDir]      Apply an approved evolution proposal
  rollback [version] [targetDir]      Revert to previous RSI revision snapshot
`)
          break
      }
      break
    }

    case 'help':
    default:
      console.log(`
Cronus SDLC Harness CLI (Cordis Micro-Kernel)

Usage:
  cronus <command> [options]

Core Delivery & Automation:
  run <goal> [targetDir] [--fix] [--prd=file] Execute complete 4-gate SDLC delivery loop
  taste run <goal> [targetDir] --profile=<id> [--overrides=<stage-rules-json>] [--fix] [--level=L1..L5] [--prd=<file>] [--review=heuristic|subagents|hybrid]
                                  Explicit advisory taste; JSON digest + actual delivery receipt required
  plan <goal> [targetDir]         Execute Gate 2: Task decomposition & ADR formulation
  signoff <goal> [targetDir]      Execute Gate 4 & generate DELIVERY_SIGNOFF.md
  fix [targetDir] [maxRetries]    Autonomous LLM-driven compile & test auto-repair loop
  rsi [status|triage|evolve]      Recursive Self-Improvement (RSI) closed-loop engine

Inspection & Quality Gates:
  status, s [targetDir]           Inspect project overview, routes, audit & signoff status
  doctor, d [targetDir]           Diagnose environment, runtime, VCS, and LLM readiness
  verify, v [targetDir]           Execute Gate 4: tsc, lint & test verification
  audit [targetDir]               Execute Gate 3: Pre-flight secret & protected path audit
  diff [targetDir]                Execute Semantic AST diff: map diff to routes & types
  ground [targetDir]              Execute Gate 1: AST scan & architecture topology
  ci [targetDir]                  Strict headless CI quality gate (GitHub Actions/GitLab)
  watch [targetDir] [--fix]       Continuous verification watch mode (optional auto-fix)

Configuration & Management:
  init [targetDir]                Initialize Cronus config (cronus.config.json) & git hook
  config [targetDir]              View active Cronus configuration and settings
  history [targetDir]             View delivery velocity, pass rate, and execution history
  dashboard [targetDir] [port]    Launch local interactive Web UI dashboard (default port 3030)
  hook [install|uninstall] [type] Install git quality gate hook (default pre-push)
  plugin, p [install|uninstall|doctor] Native Pi/DSH/OpenCode/Copilot CLI plugin management
  setup validate                  Validate cronus.config.json / cronus.native.json / cronus.taste.json
  playbook [list|show|validate]   Inspect or validate built-in and project playbooks
  prd context <brief.md>          Ground brief and return numbered source facts
  prd draft <brief.md>            Validate host candidate and save reviewable PRD
  prd <file.md>                   Validate source-backed ACs in approved PRD
  review [targetDir]              Run heuristic or multi-model subagent review

Aliases:
  s -> status, d -> doctor, v -> verify, p -> plugin, h -> help
`)
      break
  }
}

main().catch(err => {
  console.error('Fatal Harness Error:', err)
  process.exit(1)
})
