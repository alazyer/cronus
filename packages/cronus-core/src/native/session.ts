import { randomUUID } from 'node:crypto'
import { NativeDelivery, readNativePolicy } from './delivery.js'
import type { HostToolAction } from './delivery.js'
import { NativeDeliveryError, requireString } from './contracts.js'
import type { NativeStatus, ReviewDimension } from './contracts.js'
import { GUARD_BLOCK_PREFIX } from './activation.js'

export const NATIVE_WORKFLOW = `Cronus managed delivery:
1. Human activates /cronus start L1 or L2 using cronus.native.json.
2. Read cronus_status and complete its exact native activation probes before any
   edit or plan: the harmless guard probe must be denied; the Git inventory
   command must return real native evidence. Native permissions still apply.
   Refresh cronus_status, then submit a scoped plan with cronus_plan.
3. Wait for human /cronus approve <revision>. Implement with scoped native file tools.
4. Call cronus_implemented, then cronus_verify. Run each exact requested command
   through the host's normal shell tool at the worktree root. Native result
   events, not submitted PASS text, provide verification evidence.
5. L2 needs current human or independent-context requirement, correctness and
   security reviews. Missing reviews remain unverified.
6. Call cronus_finalize. Report completed only if its structured success=true.
Use current revision from cronus_status for every transition. Changed executable
inputs require human /cronus approve-checks. Explain blockers and wait for the
named human action. Preserve unrelated work.`;

export const NATIVE_TOOLS = [
  { name: 'cronus_status', description: 'Read authoritative delivery state and required next work.', transition: false },
  { name: 'cronus_plan', description: 'Submit a plan; implementation waits for human approval.', transition: true },
  { name: 'cronus_implemented', description: 'Finish approved implementation and invalidate older evidence.', transition: true },
  { name: 'cronus_verify', description: 'Queue exact checks for native host shell execution; does not spawn hidden processes.', transition: true },
  { name: 'cronus_finalize', description: 'Conclude delivery only with all required current evidence.', transition: true },
  { name: 'cronus_cancel', description: 'Cancel the run; running host work remains pending until it settles.', transition: false }
] as const

export class NativeSession {
  private delivery: NativeDelivery | undefined
  private managed = false
  private readonly claimed = new Map<string, { command: string; cwd: string }>()

  constructor(readonly directory: string, readonly host: string, readonly sessionId: string) {}

  get active(): boolean {
    return this.managed
  }

  get worktreeRoot(): string {
    return this.kernel().root
  }

  private kernel(): NativeDelivery {
    this.delivery ??= new NativeDelivery(this.directory)
    return this.delivery
  }

  private owned(): NativeDelivery {
    if (!this.managed) throw new NativeDeliveryError('INACTIVE', 'Human /cronus start L1|L2 or /cronus resume is required')
    return this.kernel()
  }

  /** Requires native human authority, never a model's claimed approval. */
  humanCommand(text: string): NativeStatus {
    const [command = 'status', ...args] = text.trim() ? text.trim().split(/\s+/) : ['status']
    const kernel = this.kernel()
    switch (command) {
      case 'start': {
        const level = args[0]
        if (level !== 'L1' && level !== 'L2') throw new NativeDeliveryError('INVALID_LEVEL', 'Use /cronus start L1|L2 [policy-path]')
        const policyPath = args[1] ?? 'cronus.native.json'
        const result = kernel.start({
          level, policy: readNativePolicy(this.directory, policyPath), policyPath,
          host: this.host, sessionId: this.sessionId
        })
        this.managed = true
        return result
      }
      case 'status':
        return kernel.status()
      case 'resume': {
        const result = kernel.resume(kernel.status().revision, { host: this.host, sessionId: this.sessionId })
        this.managed = true
        return result
      }
      case 'approve':
        return this.owned().approvePlan(this.commandRevision(args[0]))
      case 'approve-checks':
        return this.owned().approveChecks(this.commandRevision(args[0]))
      case 'reconcile':
        return this.owned().reconcile(this.commandRevision(args[0]))
      case 'review': {
        const dimension = args[0]
        if (!(['requirement', 'correctness', 'security'] satisfies ReviewDimension[]).some(d => d === dimension)
          || (args[1] !== 'pass' && args[1] !== 'fail') || args.length < 4) {
          throw new NativeDeliveryError('INVALID_REVIEW', 'Use /cronus review <requirement|correctness|security> <pass|fail> <revision> <notes>')
        }
        const status = kernel.status()
        return this.owned().recordReview({
          dimension: dimension as ReviewDimension, passed: args[1] === 'pass',
          notes: args.slice(3).join(' '), reviewer: `human:${this.host}:${this.sessionId}`,
          provenance: 'human', inputDigest: requireString(status.inputDigest, 'inputDigest')
        }, this.commandRevision(args[2]))
      }
      case 'cancel':
        return this.present(this.owned().cancel())
      case 'release': {
        const result = this.owned().status()
        kernel.detach()
        this.managed = false
        return result
      }
      default:
        throw new NativeDeliveryError('INVALID_COMMAND', 'Use start, status, approve, approve-checks, review, cancel, release, resume or reconcile')
    }
  }

  private commandRevision(value: string | undefined): number {
    if (value === undefined || !/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) {
      throw new NativeDeliveryError('INVALID_REVISION', 'Human decision requires the exact revision shown by /cronus status')
    }
    return Number(value)
  }

  private present(status: NativeStatus): NativeStatus {
    if (status.outcome === 'completed' || status.outcome === 'cancelled') this.managed = false
    return status
  }

  tool(name: string, args: { expectedRevision?: number; content?: string; operationId?: string }): NativeStatus {
    const definition = NATIVE_TOOLS.find(tool => tool.name === name)
    if (!definition) throw new NativeDeliveryError('INVALID_TOOL', `Unsupported Cronus tool: ${name}`)
    if (this.managed) this.kernel().observeWorkflowTool(definition.name)
    if (name === 'cronus_status') return this.kernel().status()
    const kernel = this.owned()
    if (name === 'cronus_cancel') return this.present(kernel.cancel())
    const operationId = args.operationId ?? randomUUID()
    if (!Number.isSafeInteger(args.expectedRevision) || args.expectedRevision === undefined) {
      throw new NativeDeliveryError('INVALID_REVISION', 'expectedRevision from cronus_status is required')
    }
    if (name === 'cronus_verify') return kernel.verify(operationId, args.expectedRevision)
    if (name === 'cronus_plan') {
      return kernel.advance({
        kind: 'plan', content: requireString(args.content, 'content'),
        operationId, expectedRevision: args.expectedRevision
      })
    }
    if (name === 'cronus_implemented' || name === 'cronus_finalize') {
      return this.present(kernel.advance({
        kind: name === 'cronus_implemented' ? 'implementation-complete' : 'finalize',
        operationId, expectedRevision: args.expectedRevision
      }))
    }
    throw new NativeDeliveryError('INVALID_TOOL', `Unsupported Cronus tool: ${name}`)
  }

  before(invocationId: string, action: HostToolAction): string | undefined {
    if (!this.managed) return undefined
    const kernel = this.kernel()
    const denied = kernel.guard(action)
    if (denied && !denied.startsWith(GUARD_BLOCK_PREFIX)) return denied
    if (action.kind === 'shell' && action.command) {
      const cwd = action.cwd ?? kernel.root
      if (kernel.claimCheck(invocationId, action.command, cwd)) {
        this.claimed.set(invocationId, { command: action.command, cwd })
      }
    }
    return denied
  }

  after(invocationId: string, result: { passed: boolean; output: string; cancelled?: boolean; observedCommand?: string }): NativeStatus | undefined {
    const claimed = this.claimed.get(invocationId)
    if (!claimed) return undefined
    const changed = result.observedCommand !== undefined && result.observedCommand !== claimed.command
    const status = this.kernel().observeCheck({
      invocationId, ...claimed, ...result,
      commandUnchanged: !changed,
      passed: result.passed && !changed,
      output: changed ? 'Native command mutated after authorization; original check not verified\n' + result.output : result.output
    })
    this.claimed.delete(invocationId)
    return this.present(status)
  }

  shutdown(): void {
    if (!this.managed) return
    const kernel = this.kernel()
    if (this.claimed.size > 0) {
      kernel.cancel()
      throw new NativeDeliveryError('HOST_WORK_PENDING', 'Native checks have not settled; ownership retained for explicit recovery')
    }
    kernel.detach()
    this.managed = false
  }
}
