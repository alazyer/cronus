#!/usr/bin/env node

import path from 'node:path'
import { createFdeKernel } from '../dist/kernel.js'
import { DeliveryPipeline } from '../dist/delivery-pipeline.js'

async function main() {
  const args = process.argv.slice(2)
  const command = args[0] || 'help'

  const kernel = await createFdeKernel()
  const pipeline = new DeliveryPipeline(kernel)

  switch (command) {
    case 'ground': {
      const targetDir = path.resolve(process.cwd(), args[1] || '.')
      console.log(`🔍 [Gate 1: Ingest & Ground] Scanning target: ${targetDir}`)
      const res = await pipeline.executeGate1(targetDir)
      console.log(res.topologyMarkdown)
      break
    }

    case 'verify': {
      const targetDir = path.resolve(process.cwd(), args[1] || '.')
      console.log(`🧪 [Gate 4: Self-Verification] Verifying target: ${targetDir}`)
      const res = await kernel.verifier.verify({ cwd: targetDir })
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

    case 'signoff': {
      const goal = args[1] || 'FDE Delivery Feature'
      const targetDir = path.resolve(process.cwd(), args[2] || '.')
      console.log(`📦 [Gate 4: Evidence Packaging] Compiling signoff for: "${goal}"`)
      const res = await pipeline.executeGate4({ goal, targetDir })
      console.log(`\nReport written to: ${res.reportPath}`)
      console.log(`Pass status: ${res.passed ? 'PASSED' : 'FAILED'}`)
      break
    }

    case 'run': {
      const goal = args[1] || 'Autonomous Feature Delivery'
      const targetDir = path.resolve(process.cwd(), args[2] || '.')
      console.log(`🚀 [Full-Chain SDLC Loop] Starting 4-gate delivery for: "${goal}"`)
      const result = await pipeline.runFullDeliveryLoop({ goal, targetDir })
      console.log(`\n--- Delivery Results ---`)
      console.log(`Gate 1 Grounding: ${result.gate1.report.scannedFilesCount} files analyzed`)
      console.log(`Gate 2 Tasks Planned: ${result.gate2.tasks.length} tasks`)
      console.log(`Gate 4 Verification: ${result.gate4.passed ? 'PASSED ✅' : 'FAILED ❌'}`)
      console.log(`Signoff Report: ${result.gate4.reportPath}`)
      if (!result.success) {
        process.exit(1)
      }
      break
    }

    case 'help':
    default:
      console.log(`
FDE SDLC Harness CLI (Cordis Micro-Kernel)

Usage:
  fde ground [targetDir]           Execute Gate 1: AST scan & architecture topology
  fde verify [targetDir]           Execute Gate 4: tsc, lint & test verification
  fde signoff <goal> [targetDir]   Execute Gate 4 & generate DELIVERY_SIGNOFF.md
  fde run <goal> [targetDir]       Execute complete 4-gate SDLC delivery loop
`)
      break
  }
}

main().catch(err => {
  console.error('Fatal Harness Error:', err)
  process.exit(1)
})
