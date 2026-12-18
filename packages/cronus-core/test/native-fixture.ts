import fs from 'node:fs'
import path from 'node:path'
import type { NativeDelivery, NativeSession } from '../src/native.js'

export function configurePolicy(
  root: string,
  overrides: Record<string, unknown>,
  policyFilename = 'cronus.native.json'
) {
  const filename = path.join(root, policyFilename)
  const policy: Record<string, unknown> = JSON.parse(fs.readFileSync(filename, 'utf8'))
  fs.writeFileSync(filename, JSON.stringify({ ...policy, ...overrides }))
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
