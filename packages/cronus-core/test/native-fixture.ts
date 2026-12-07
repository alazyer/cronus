import fs from 'node:fs'
import path from 'node:path'
import type { NativeDelivery, NativeSession } from '../src/native.js'

export function enableTaste(root: string, policyFilename = 'cronus.native.json') {
  const filename = path.join(root, policyFilename)
  const policy: unknown = JSON.parse(fs.readFileSync(filename, 'utf8'))
  const taste = { profile: 'minimal-change' }
  fs.writeFileSync(path.join(root, 'cronus.taste.json'), JSON.stringify({
    schemaVersion: 1,
    profiles: {
      'minimal-change': {
        design: ['Prefer existing seams.'],
        implementation: ['Smallest complete change.'],
        testing: ['Focused boundary tests.'],
        delivery: ['Concise evidence summary.']
      }
    }
  }))
  fs.writeFileSync(filename, JSON.stringify({ schemaVersion: 1, policy, taste }))
  return taste
}

export function enablePlaybook(
  root: string,
  id = 'bug-fix',
  options: { withTaste?: boolean; policyFilename?: string } = {}
) {
  const filename = path.join(root, options.policyFilename ?? 'cronus.native.json')
  const raw: unknown = JSON.parse(fs.readFileSync(filename, 'utf8'))
  const policy = typeof raw === 'object' && raw !== null && 'policy' in raw
    ? (raw as { policy: unknown }).policy
    : raw
  const playbook = { id }
  let taste: { profile: string } | undefined
  if (options.withTaste) {
    taste = { profile: 'minimal-change' }
    fs.writeFileSync(path.join(root, 'cronus.taste.json'), JSON.stringify({
      schemaVersion: 1,
      profiles: {
        'minimal-change': {
          design: ['Prefer existing seams.'],
          implementation: ['Smallest complete change.'],
          testing: ['Focused boundary tests.'],
          delivery: ['Concise evidence summary.']
        }
      }
    }))
  }
  fs.writeFileSync(filename, JSON.stringify({
    schemaVersion: 2,
    policy,
    playbook,
    ...(taste ? { taste } : {})
  }))
  return { playbook, ...(taste ? { taste } : {}) }
}

export function inventoryOutput(nonce: string, root: string, status = ''): string {
  return `CRONUS_ACTIVATION_V1:${nonce} ` + JSON.stringify({ root, capturedAt: new Date().toISOString(), status })
}

/** Pure test port: native host suites exercise the actual shell/permission pipeline. */
export function activateDelivery(delivery: NativeDelivery, status = '') {
  delivery.observeWorkflowTool('cronus_status')
  const activation = delivery.status().activation!
  for (const probe of activation.probes) {
    const denied = delivery.guard({ kind: 'shell', command: probe.command, cwd: delivery.root })
    delivery.claimCheck(probe.id, probe.command, delivery.root)
    delivery.observeCheck({
      invocationId: probe.id, command: probe.command, cwd: delivery.root, passed: probe.id === 'activation-inventory',
      output: denied ?? inventoryOutput(activation.nonce, delivery.root, status)
    })
  }
  return delivery.status()
}

export function activateSession(session: NativeSession) {
  const activation = session.tool('cronus_status', {}).activation!
  for (const probe of activation.probes) {
    const denied = session.before(probe.id, { kind: 'shell', command: probe.command, cwd: session.directory })
    session.after(probe.id, {
      passed: probe.id === 'activation-inventory', observedCommand: probe.command,
      output: denied ?? inventoryOutput(activation.nonce, session.worktreeRoot)
    })
  }
  return session.tool('cronus_status', {})
}
