import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import {
  StateMachine,
  createDeliveryPipelineStateMachine,
  createAutoRepairStateMachine,
  createWatcherStateMachine,
  createCronusKernel,
  DeliveryPipeline,
  StateTransitionEvent,
  DeliveryPipelineLifecycleState,
  DeliveryPipelineLifecycleContext
} from '../src/index.js'

describe('Cronus State Machines (FSM Engine)', () => {
  describe('Generic StateMachine', () => {
    it('initializes with state and context', () => {
      const fsm = new StateMachine<'init' | 'running' | 'done', { count: number }>({
        initialState: 'init',
        initialContext: { count: 0 },
        transitions: {
          init: ['running'],
          running: ['done']
        }
      })

      expect(fsm.state).toBe('init')
      expect(fsm.context).toEqual({ count: 0 })
      expect(fsm.canTransitionTo('running')).toBe(true)
      expect(fsm.canTransitionTo('done')).toBe(false)
    })

    it('transitions correctly and updates context', () => {
      const fsm = new StateMachine<'a' | 'b' | 'c', { step: number }>({
        initialState: 'a',
        initialContext: { step: 1 },
        transitions: {
          a: ['b'],
          b: ['c']
        }
      })

      const events: StateTransitionEvent<'a' | 'b' | 'c', { step: number }>[] = []
      fsm.onTransition(evt => events.push(evt))

      fsm.transition('b', 'Moving to step 2', { step: 2 })
      expect(fsm.state).toBe('b')
      expect(fsm.context.step).toBe(2)
      expect(events).toHaveLength(1)
      expect(events[0].from).toBe('a')
      expect(events[0].to).toBe('b')
      expect(events[0].reason).toBe('Moving to step 2')

      fsm.transition('c', 'Finished', { step: 3 })
      expect(fsm.state).toBe('c')
      expect(fsm.getHistory()).toHaveLength(2)
    })

    it('rejects invalid transitions with error', () => {
      const fsm = new StateMachine<'start' | 'stop', Record<string, never>>({
        initialState: 'start',
        initialContext: {},
        transitions: {
          start: [],
          stop: []
        }
      })

      expect(() => fsm.transition('stop', 'Illegal transition')).toThrowError(
        /Invalid state transition from "start" to "stop"/
      )
    })
  })

  describe('Specialized Lifecycle State Machines', () => {
    it('manages DeliveryPipeline lifecycle correctly', () => {
      const fsm = createDeliveryPipelineStateMachine('Test Goal', '/workspace')
      expect(fsm.state).toBe('idle')

      fsm.transition('grounding')
      fsm.transition('planning')
      fsm.transition('synthesizing')
      fsm.transition('verifying')
      fsm.transition('packaging')
      fsm.transition('completed')

      expect(fsm.state).toBe('completed')
      expect(fsm.getHistory()).toHaveLength(6)
    })

    it('supports repair loop in DeliveryPipeline lifecycle', () => {
      const fsm = createDeliveryPipelineStateMachine('Repair Goal', '/workspace')
      fsm.transition('grounding')
      fsm.transition('planning')
      fsm.transition('verifying')
      fsm.transition('repairing')
      fsm.transition('verifying')
      fsm.transition('packaging')
      fsm.transition('completed')

      expect(fsm.state).toBe('completed')
    })

    it('manages AutoRepair lifecycle correctly', () => {
      const fsm = createAutoRepairStateMachine('/workspace', 3)
      expect(fsm.state).toBe('idle')

      fsm.transition('diagnosing', 'Check baseline')
      fsm.transition('prompting', 'Ask LLM')
      fsm.transition('patching', 'Apply diff')
      fsm.transition('verifying', 'Re-test')
      fsm.transition('resolved', 'All green')

      expect(fsm.state).toBe('resolved')
    })

    it('supports AutoRepair exhaustion state', () => {
      const fsm = createAutoRepairStateMachine('/workspace', 1)
      fsm.transition('diagnosing')
      fsm.transition('prompting')
      fsm.transition('patching')
      fsm.transition('verifying')
      fsm.transition('exhausted')

      expect(fsm.state).toBe('exhausted')
    })

    it('manages Watcher lifecycle correctly', () => {
      const fsm = createWatcherStateMachine('/workspace')
      expect(fsm.state).toBe('idle')

      fsm.transition('debouncing', 'File changed')
      fsm.transition('verifying', 'Run tests')
      fsm.transition('idle', 'Passed')
      fsm.transition('stopped', 'SIGINT')

      expect(fsm.state).toBe('stopped')
    })
  })

  describe('DeliveryPipeline Integration with State Machine', () => {
    let tempDir: string

    beforeEach(() => {
      tempDir = fs.mkdtempSync(path.join(process.cwd(), '.cronus-fsm-pipeline-test-'))
      execFileSync('git', ['init', '-q'], { cwd: tempDir })
      fs.writeFileSync(path.join(tempDir, 'package.json'), JSON.stringify({ name: 'fsm-test-pkg' }))
    })

    afterEach(() => {
      try {
        fs.rmSync(tempDir, { recursive: true, force: true })
      } catch {
        // ignore
      }
    })

    it('records and notifies state transitions during runFullDeliveryLoop', async () => {
      const kernel = await createCronusKernel({
        verifier: {
          typecheckCmd: 'node -e "process.exit(0)"',
          testCmd: 'node -e "process.exit(0)"'
        }
      })
      const pipeline = new DeliveryPipeline(kernel)

      const observedTransitions: StateTransitionEvent<DeliveryPipelineLifecycleState, DeliveryPipelineLifecycleContext>[] = []

      const result = await pipeline.runFullDeliveryLoop({
        goal: 'Add verified user auth',
        targetDir: tempDir,
        onStateTransition: evt => observedTransitions.push(evt)
      })

      expect(result.finalState).toBe('completed')
      expect(result.stateHistory).toBeDefined()
      expect(result.stateHistory!.length).toBeGreaterThanOrEqual(4)

      const states = observedTransitions.map(e => e.to)
      expect(states).toContain('grounding')
      expect(states).toContain('planning')
      expect(states).toContain('verifying')
      expect(states).toContain('packaging')
      expect(states).toContain('completed')
    })
  })
})
import { execFileSync } from 'node:child_process'
