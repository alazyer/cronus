export * from './native/contracts.js'
export * from './native/delivery.js'
export * from './native/session.js'
export * from './native/tools.js'
export * from './native/knowledge.js'
export * from './playbook.js'
// Hosts whose permission pipeline never delivers a terminal event for a denied
// tool call (e.g. Copilot CLI) must detect this prefix on `before()`'s return
// value and synthesize the activation-guard probe's observation immediately
// via `after()`; hosts that do deliver a terminal event even when blocked
// (Pi, OpenCode) never need it, since the real event settles the probe.
export { GUARD_BLOCK_PREFIX } from './native/activation.js'
