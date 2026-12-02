/**
 * Cronus Explicit Finite State Machine Engine
 * Elevates UX (visual progress), DX (type-safe transitions & hooks), and AX (agent inspection).
 */

export interface StateTransitionEvent<TState extends string, TContext = unknown> {
  from: TState
  to: TState
  context: TContext
  timestamp: string
  reason?: string
  message?: string
}

export type StateTransitionListener<TState extends string, TContext = unknown> = (
  event: StateTransitionEvent<TState, TContext>
) => void

export interface StateMachineOptions<TState extends string, TContext = unknown> {
  initialState: TState
  transitions: Record<TState, readonly TState[]>
  initialContext: TContext
}

export class StateMachine<TState extends string, TContext = unknown> {
  private currentState: TState
  private allowedTransitions: Record<TState, readonly TState[]>
  private internalContext: TContext
  private history: StateTransitionEvent<TState, TContext>[] = []
  private listeners: Set<StateTransitionListener<TState, TContext>> = new Set()

  constructor(
    initialStateOrOptions: TState | StateMachineOptions<TState, TContext>,
    allowedTransitions?: Record<TState, readonly TState[]>,
    context?: TContext
  ) {
    if (typeof initialStateOrOptions === 'object' && 'initialState' in initialStateOrOptions) {
      this.currentState = initialStateOrOptions.initialState
      this.allowedTransitions = initialStateOrOptions.transitions
      this.internalContext = initialStateOrOptions.initialContext
    } else {
      this.currentState = initialStateOrOptions
      this.allowedTransitions = allowedTransitions ?? ({} as Record<TState, readonly TState[]>)
      this.internalContext = context as TContext
    }
  }

  get state(): TState {
    return this.currentState
  }

  get context(): TContext {
    return this.internalContext
  }

  getContext(): TContext {
    return this.internalContext
  }

  updateContext(updater: (ctx: TContext) => void): void {
    updater(this.internalContext)
  }

  canTransitionTo(nextState: TState): boolean {
    const allowed = this.allowedTransitions[this.currentState]
    return allowed ? allowed.includes(nextState) : false
  }

  getAvailableTransitions(): readonly TState[] {
    return this.allowedTransitions[this.currentState] || []
  }

  isTerminal(): boolean {
    const next = this.getAvailableTransitions()
    return next.length === 0 || next.every(s => s === 'idle')
  }

  transition(
    to: TState,
    reasonOrMessage?: string,
    contextPatch?: Partial<TContext>
  ): StateTransitionEvent<TState, TContext> {
    if (!this.canTransitionTo(to)) {
      throw new Error(
        `Invalid state transition from "${this.currentState}" to "${to}". Allowed: ${(
          this.allowedTransitions[this.currentState] || []
        ).join(', ')}`
      )
    }

    if (contextPatch && typeof this.internalContext === 'object' && this.internalContext !== null) {
      Object.assign(this.internalContext, contextPatch)
    }

    const event: StateTransitionEvent<TState, TContext> = {
      from: this.currentState,
      to,
      context: this.internalContext,
      timestamp: new Date().toISOString(),
      reason: reasonOrMessage,
      message: reasonOrMessage
    }

    this.currentState = to
    this.history.push(event)

    for (const listener of this.listeners) {
      try {
        listener(event)
      } catch (err) {
        console.error(`[Cronus StateMachine] Error in transition listener:`, err)
      }
    }

    return event
  }

  onTransition(listener: StateTransitionListener<TState, TContext>): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  getHistory(): readonly StateTransitionEvent<TState, TContext>[] {
    return this.history
  }
}

// -------------------------------------------------------------
// Delivery Pipeline Lifecycle State Machine
// -------------------------------------------------------------

export type DeliveryPipelineLifecycleState =
  | 'idle'
  | 'grounding'
  | 'planning'
  | 'reviewing'
  | 'synthesizing'
  | 'verifying'
  | 'repairing'
  | 'pr_ready'
  | 'ci_verifying'
  | 'packaging'
  | 'completed'
  | 'failed'
  | 'halted'

export interface DeliveryPipelineLifecycleContext {
  goal: string
  targetDir: string
  level?: string
  currentGate?: number
  autoRepaired?: boolean
  error?: string
  haltReason?: string
}

export function isDeliveryPipelineTerminal(state: DeliveryPipelineLifecycleState): boolean {
  return ['completed', 'failed', 'halted'].includes(state)
}

export function createDeliveryPipelineStateMachine(
  goal: string = 'Delivery Run',
  targetDir: string = process.cwd()
): StateMachine<DeliveryPipelineLifecycleState, DeliveryPipelineLifecycleContext> {
  return new StateMachine<DeliveryPipelineLifecycleState, DeliveryPipelineLifecycleContext>(
    'idle',
    {
      idle: ['grounding', 'verifying', 'failed'],
      grounding: ['planning', 'failed', 'halted'],
      planning: ['reviewing', 'synthesizing', 'verifying', 'failed', 'halted'],
      reviewing: ['synthesizing', 'verifying', 'pr_ready', 'ci_verifying', 'packaging', 'completed', 'failed', 'halted'],
      synthesizing: ['verifying', 'failed', 'halted'],
      verifying: ['reviewing', 'packaging', 'repairing', 'pr_ready', 'ci_verifying', 'completed', 'failed', 'halted'],
      repairing: ['verifying', 'failed', 'halted'],
      pr_ready: ['ci_verifying', 'packaging', 'completed', 'failed', 'halted'],
      ci_verifying: ['packaging', 'completed', 'failed', 'halted'],
      packaging: ['completed', 'failed', 'halted'],
      completed: ['idle', 'grounding', 'verifying'],
      failed: ['idle', 'grounding', 'verifying'],
      halted: ['idle', 'grounding', 'planning', 'synthesizing', 'verifying']
    },
    { goal, targetDir }
  )
}

// -------------------------------------------------------------
// Auto-Repair Engine State Machine
// -------------------------------------------------------------

export type AutoRepairLifecycleState =
  | 'idle'
  | 'diagnosing'
  | 'prompting'
  | 'patching'
  | 'verifying'
  | 'resolved'
  | 'exhausted'
  | 'aborted'

export interface AutoRepairLifecycleContext {
  targetDir: string
  currentIteration?: number
  iteration?: number
  maxRetries: number
  errorsRemaining?: number
  repairedFiles?: string[]
  patchedFiles?: string[]
  activeDiagnostics?: string
}

export function createAutoRepairStateMachine(
  targetDir: string = process.cwd(),
  maxRetries: number = 3
): StateMachine<AutoRepairLifecycleState, AutoRepairLifecycleContext> {
  return new StateMachine<AutoRepairLifecycleState, AutoRepairLifecycleContext>(
    'idle',
    {
      idle: ['diagnosing', 'resolved', 'aborted'],
      diagnosing: ['prompting', 'diagnosing', 'resolved', 'exhausted', 'aborted'],
      prompting: ['patching', 'prompting', 'exhausted', 'aborted'],
      patching: ['verifying', 'patching', 'aborted'],
      verifying: ['resolved', 'diagnosing', 'prompting', 'verifying', 'exhausted', 'aborted'],
      resolved: ['idle', 'diagnosing'],
      exhausted: ['idle', 'diagnosing'],
      aborted: ['idle', 'diagnosing']
    },
    {
      targetDir,
      currentIteration: 0,
      maxRetries,
      errorsRemaining: 0,
      repairedFiles: []
    }
  )
}

// -------------------------------------------------------------
// Continuous Watcher State Machine
// -------------------------------------------------------------

export type WatcherLifecycleState =
  | 'idle'
  | 'debouncing'
  | 'verifying'
  | 'repairing'
  | 'stopped'

export interface WatcherLifecycleContext {
  targetDir: string
  lastModifiedFile?: string
  lastVerificationPassed?: boolean
}

export function createWatcherStateMachine(
  targetDir: string = process.cwd()
): StateMachine<WatcherLifecycleState, WatcherLifecycleContext> {
  return new StateMachine<WatcherLifecycleState, WatcherLifecycleContext>(
    'idle',
    {
      idle: ['debouncing', 'verifying', 'stopped'],
      debouncing: ['verifying', 'idle', 'stopped'],
      verifying: ['idle', 'repairing', 'stopped'],
      repairing: ['verifying', 'idle', 'stopped'],
      stopped: ['idle']
    },
    { targetDir }
  )
}

export function isAutoRepairTerminal(state: AutoRepairLifecycleState): boolean {
  return ['resolved', 'exhausted', 'aborted'].includes(state)
}

export function isWatcherActive(state: WatcherLifecycleState): boolean {
  return state !== 'idle' && state !== 'stopped'
}

export function findTransitionInHistory<TState extends string, TContext>(
  history: readonly StateTransitionEvent<TState, TContext>[],
  toState: TState
): StateTransitionEvent<TState, TContext> | undefined {
  return history.find(e => e.to === toState)
}

export function countStateVisits<TState extends string, TContext>(
  history: readonly StateTransitionEvent<TState, TContext>[],
  state: TState
): number {
  return history.filter(e => e.to === state).length
}

export function formatTransitionSummary<TState extends string, TContext>(
  event: StateTransitionEvent<TState, TContext>
): string {
  const reason = event.reason ? ` (${event.reason})` : ''
  return `[${event.from} -> ${event.to}]${reason}`
}

