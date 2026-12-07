import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import {
  NativeDelivery,
  NativeDeliveryError,
  formatNativeStatus,
  listBuiltinPlaybooks,
  previewNativeStart,
  readNativePolicy
} from '../../packages/cronus-core/dist/native.js'

const demoDir = path.dirname(fileURLToPath(import.meta.url))

function copyDemoToTempWorktree() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cronus-playbook-demo-')))
  fs.cpSync(demoDir, root, {
    recursive: true,
    filter: src => path.basename(src) !== 'run-demo.mjs'
  })
  execFileSync('git', ['init', '--quiet', '--template='], { cwd: root })
  return root
}

function runCheck(command, cwd) {
  const result = spawnSync(command, { cwd, shell: true, encoding: 'utf8' })
  return {
    passed: result.status === 0,
    output: `${result.stdout ?? ''}${result.stderr ?? ''}`.trim()
  }
}

function activate(delivery) {
  delivery.observeWorkflowTool('cronus_status')
  const activation = delivery.status().activation
  for (const probe of activation.probes) {
    const denied = delivery.guard({ kind: 'shell', command: probe.command, cwd: delivery.root })
    delivery.claimCheck(probe.id, probe.command, delivery.root)
    if (denied) {
      delivery.observeCheck({
        invocationId: probe.id,
        command: probe.command,
        cwd: delivery.root,
        passed: false,
        output: denied
      })
    } else {
      const output = `CRONUS_ACTIVATION_V1:${activation.nonce} ` + JSON.stringify({
        root: delivery.root,
        capturedAt: new Date().toISOString(),
        status: ''
      })
      delivery.observeCheck({
        invocationId: probe.id,
        command: probe.command,
        cwd: delivery.root,
        passed: true,
        output
      })
    }
  }
  return delivery.status()
}

const tempRoot = copyDemoToTempWorktree()
try {
  console.log('=== 1. Built-in Cronus Playbooks ===')
  for (const pb of listBuiltinPlaybooks()) {
    console.log(`- ${pb.id} (minLevel=${pb.minLevel}, sections=${pb.requiredPlanSections.join(', ')})`)
  }

  console.log('\n=== 2. Custom Playbook minLevel Enforcement (api-hotfix requires L2) ===')
  const customPreview = previewNativeStart(tempRoot, 'cronus.custom-playbook.json')
  console.log(`Previewed custom playbook: ${customPreview.playbook.id} (${customPreview.playbook.source}, minLevel=${customPreview.playbook.minLevel})`)
  const customDelivery = new NativeDelivery(tempRoot)
  try {
    customDelivery.start({
      level: 'L1',
      policy: readNativePolicy(tempRoot, 'cronus.custom-playbook.json'),
      policyPath: 'cronus.custom-playbook.json',
      host: 'demo',
      sessionId: 'demo-1'
    })
  } catch (error) {
    if (error instanceof NativeDeliveryError) {
      console.log(`Blocked as expected [${error.code}]: ${error.message}`)
    } else throw error
  }

  console.log('\n=== 3. Built-in bug-fix Playbook + minimal-change Taste (L1) ===')
  const delivery = new NativeDelivery(tempRoot)
  let status = delivery.start({
    level: 'L1',
    policy: readNativePolicy(tempRoot, 'cronus.native.json'),
    policyPath: 'cronus.native.json',
    host: 'demo',
    sessionId: 'demo-2'
  })
  status = activate(delivery)
  console.log(formatNativeStatus(status))

  console.log('\n=== 4. Required Plan Sections Enforcement (PLAN_INCOMPLETE) ===')
  try {
    delivery.advance({
      kind: 'plan',
      content: '## Reproduction\nparsePriceCents("19.99") returns 1998.',
      operationId: 'bad-plan',
      expectedRevision: status.revision
    })
  } catch (error) {
    if (error instanceof NativeDeliveryError) {
      console.log(`Blocked as expected [${error.code}]: ${error.message}`)
    } else throw error
  }

  const validPlan = [
    '## Reproduction',
    'parsePriceCents("19.99") returns 1998 and accepts "-5.00".',
    '## Root Cause',
    'Math.floor(Number(input) * 100) suffers binary float rounding and lacks format validation.',
    '## Fix Plan',
    'Validate /^\\d+(?:\\.\\d{1,2})?$/ and compute cents using integer string parts.',
    '## Verification Plan',
    'Run node --test test/price.test.mjs covering AC1 and AC2.'
  ].join('\n')

  status = delivery.advance({
    kind: 'plan',
    content: validPlan,
    advisoryNotes: 'Keep parser dependency-free per minimal-change taste.',
    operationId: 'plan-1',
    expectedRevision: status.revision
  })
  status = delivery.approvePlan(status.revision)
  status = delivery.advance({ kind: 'implementation-complete', operationId: 'impl-1', expectedRevision: status.revision })

  console.log('\n=== 5. Verify Stop Rule (3 consecutive failed waves -> halt back to plan) ===')
  for (let wave = 1; wave <= 3; wave++) {
    status = delivery.verify(`verify-fail-${wave}`, status.revision)
    const cmd = 'node --test test/price.test.mjs'
    delivery.claimCheck(`wave-${wave}`, cmd, tempRoot)
    const result = runCheck(cmd, tempRoot)
    status = delivery.observeCheck({
      invocationId: `wave-${wave}`,
      command: cmd,
      cwd: tempRoot,
      passed: result.passed,
      output: result.output
    })
    console.log(`Wave ${wave}: stage=${status.stage}, outcome=${status.outcome}, streak=${status.playbook.consecutiveVerifyFailures}/${status.playbook.maxConsecutiveVerifyFailures}`)
  }
  console.log(`Stop-rule blocker: ${status.blocker}`)

  console.log('\n=== 6. Re-plan, Human Approve, Fix Bug, Verify & Finalize ===')
  status = delivery.advance({
    kind: 'plan',
    content: validPlan + '\nRevised after 3 failed verify waves: apply integer cent parser now.',
    operationId: 'plan-2',
    expectedRevision: status.revision
  })
  status = delivery.approvePlan(status.revision)

  fs.writeFileSync(path.join(tempRoot, 'src/price.mjs'), [
    'export function parsePriceCents(input) {',
    '  if (typeof input !== "string" || !/^\\d+(?:\\.\\d{1,2})?$/.test(input)) {',
    '    throw new RangeError(`Invalid price: ${String(input)}`)',
    '  }',
    '  const [dollars, frac = ""] = input.split(".")',
    '  return Number(dollars) * 100 + Number(frac.padEnd(2, "0"))',
    '}',
    ''
  ].join('\n'))

  status = delivery.advance({ kind: 'implementation-complete', operationId: 'impl-2', expectedRevision: status.revision })
  status = delivery.verify('verify-pass', status.revision)
  const cmd = 'node --test test/price.test.mjs'
  delivery.claimCheck('wave-pass', cmd, tempRoot)
  const passed = runCheck(cmd, tempRoot)
  status = delivery.observeCheck({
    invocationId: 'wave-pass',
    command: cmd,
    cwd: tempRoot,
    passed: passed.passed,
    output: passed.output
  })
  status = delivery.advance({ kind: 'finalize', operationId: 'finalize-1', expectedRevision: status.revision })
  console.log('\n=== Final Status ===')
  console.log(formatNativeStatus(status))
  console.log(`Signoff artifact: ${status.finalArtifact}`)
} finally {
  fs.rmSync(tempRoot, { recursive: true, force: true })
}
