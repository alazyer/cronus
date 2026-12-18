#!/usr/bin/env node

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { nativePluginCommand, PLUGIN_HELP } from '../dist/plugin-command.js'
import { runSkillsCommand, SKILLS_HELP } from '../dist/skills-command.js'
import { runSetupCommand, SETUP_HELP } from '../dist/setup-command.js'
import { preparePrdDraft, readSafeCatalog, writePrdDraft } from '../dist/prd-draft.js'
import { scopedPath } from '../dist/native/storage.js'

const HELP = `Cronus — Native-first local delivery governance CLI

Usage: cronus <command> [options]

Commands:
  plugin <action> <host>          Manage native plugins (pi, opencode, copilot)
  skills <action> [ids...]        Install, uninstall, or list Cronus skills
  setup validate [--json]         Validate cronus.native.json in current worktree
  prd context <brief.md>          Ground brief and return numbered source facts
  prd draft <brief.md>            Validate host candidate and save reviewable PRD
  help                            Show this help message
`

function runPrdCommand(args) {
  if (args[1] === 'context') {
    if (!args[2] || args.length !== 3) {
      console.error('Usage: cronus prd context <brief.md>')
      process.exitCode = 1
      return
    }
    console.log(JSON.stringify(preparePrdDraft(process.cwd(), args[2]), null, 2))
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
      const result = writePrdDraft(root, args[2], candidate)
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
  console.error('Usage: cronus prd context <brief.md> | cronus prd draft <brief.md>')
  process.exitCode = 1
}

function main() {
  const args = process.argv.slice(2)
  const rawCommand = args[0] || 'help'
  const aliasMap = {
    p: 'plugin',
    h: 'help',
    '-h': 'help',
    '--help': 'help'
  }
  const command = aliasMap[rawCommand] || rawCommand

  if (command === 'help') {
    console.log(HELP)
    return
  }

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
    runPrdCommand(args)
    return
  }

  console.error(`Unknown command: ${rawCommand}\n`)
  console.error(HELP)
  process.exitCode = 1
}

try {
  main()
} catch (err) {
  console.error('Fatal Harness Error:', err instanceof Error ? err.message : err)
  process.exit(1)
}
