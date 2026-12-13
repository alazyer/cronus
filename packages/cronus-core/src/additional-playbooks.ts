import type { PlaybookDefinition } from './playbook.js'

export const ADDITIONAL_PLAYBOOKS: Readonly<Record<string, PlaybookDefinition>> = {
  'performance-investigation': {
    title: 'Performance Investigation',
    summary: 'Diagnose a specific performance problem and validate any approved change with comparable measurements.',
    minLevel: 'L1',
    requiredPlanSections: ['Workload & Metric', 'Evidence & Hypothesis', 'Change & Verification Plan'],
    stages: {
      understand: [
        'Use supplied traces, reports, and repository context to identify the affected workload and observable metric.',
        'Do not claim a bottleneck or performance limit without evidence; do not invent measurements.',
        'Do not run shell before plan approval and the verify stage.'
      ],
      plan: [
        'Define a reproducible workload, baseline and post-change measurement, and the evidence needed to compare them.',
        'Name the smallest in-scope change and list exact shell commands for verify; wait for plan approval before shell use.'
      ],
      implement: [
        'For a new baseline, call cronus_implemented with baseline: true before edits and run approved checks in verify.',
        'Then make the approved change, grounded in evidence, and call cronus_implemented again.'
      ],
      verify: [
        'Capture measurements only in verify; run only approved commands after plan approval and compare the same workload and surface.',
        'Report raw observed values, artifacts, and uncertainty; mark unavailable or incomparable results as inconclusive.'
      ],
      review: [
        'Check that the change addresses the measured mechanism without introducing unrelated scope or regressions.',
        'Confirm every performance claim is supported by cited measurement evidence.'
      ],
      finalize: [
        'Summarize baseline, observed result, comparison limits, and artifact locations; never invent a delta.'
      ]
    },
    stopRules: [
      'Ask for human direction if the workload, metric, or measurement surface cannot be established from available evidence.'
    ],
    reviewFocus: [
      'Comparable, reproducible measurements support each stated result.',
      'Change remains within approved scope and fixes the measured cause rather than a guessed one.'
    ]
  },
  'runtime-trace-forensics': {
    title: 'Runtime Trace Forensics',
    summary: 'Analyze supplied runtime evidence to produce a source-attributed diagnosis without expanding into an unapproved fix.',
    minLevel: 'L1',
    requiredPlanSections: ['Runtime Evidence', 'Analysis & Attribution', 'Verification Plan'],
    stages: {
      understand: [
        'Establish which process, runtime surface, and supplied trace or artifact the question concerns.',
        'Separate observed signals from hypotheses; do not invent measurements or claim a cause from source inspection alone.',
        'Do not run shell before plan approval and the verify stage.'
      ],
      plan: [
        'Describe how approved evidence will be inspected and what source attribution would support a diagnosis.',
        'List exact shell commands for verify and wait for plan approval before shell use.'
      ],
      implement: [
        'Keep this workflow diagnostic: do not modify product files or hot-patch a live process.',
        'Reduce supplied artifacts only with approved tools and within approved data-access boundaries.'
      ],
      verify: [
        'Capture traces or other runtime signals only in verify; run only approved commands after plan approval.',
        'Use live instrumentation only when its surface and actions are explicitly approved; distinguish reproduction from hypothesis.'
      ],
      review: [
        'Check that the diagnosis cites the artifact and maps to a concrete source location when evidence permits.',
        'State plainly when symbols, source mapping, or confirmation are unavailable; disclose approved live instrumentation.'
      ],
      finalize: [
        'Report signal, reduced finding, supporting evidence, source location, and artifact references.',
        'Hand off a confirmed change request separately.'
      ]
    },
    stopRules: [
      'Request human direction if required runtime access or instrumentation is outside approved policy.'
    ],
    reviewFocus: [
      'Diagnosis distinguishes direct observations from hypotheses and cites its evidence.',
      'No product files are modified; any approved live instrumentation is disclosed.'
    ]
  },
  'read-only-investigation': {
    title: 'Read-Only Investigation',
    summary: 'Answer a codebase or behavior question from available evidence without changing product files.',
    minLevel: 'L1',
    requiredPlanSections: ['Question & Scope', 'Evidence Sources', 'Answer Plan'],
    stages: {
      understand: [
        'Clarify the question and inspect only relevant supplied context and repository evidence.',
        'Do not run shell before plan approval and the verify stage.'
      ],
      plan: [
        'Define the evidence needed for an answer and list exact shell commands for verify, if any.',
        'Wait for plan approval before shell use; use only commands approved for this run.'
      ],
      implement: [
        'Keep the investigation read-only: never modify product files, tests, configuration, or generated product artifacts.',
        'Do not turn recommendations into implementation without a separately approved plan.'
      ],
      verify: [
        'Run only commands explicitly approved for this run, after plan approval; do not select checks that modify product files.',
        'Approved checks may write their documented outputs; disclose those outputs and do not imply OS-level isolation.',
        'Verify key claims against source or observed evidence and mark uncertainty explicitly.'
      ],
      review: [
        'Check that conclusions answer the stated question and distinguish facts, inferences, and unknowns.',
        'Confirm no native product edits were made and disclose any approved check outputs.'
      ],
      finalize: [
        'Present a concise answer with source locations, evidence, and relevant caveats.'
      ]
    },
    stopRules: [
      'Stop the investigation and request direction if answering requires product mutation or access outside approved scope.'
    ],
    reviewFocus: [
      'Claims are traceable to repository or user-supplied evidence.',
      'No native product edits were made; approved check outputs are disclosed.'
    ]
  },
  'prototype-comparison': {
    title: 'Prototype Comparison',
    summary: 'Compare focused experimental alternatives to answer an explicit product-design or behavior question.',
    minLevel: 'L1',
    requiredPlanSections: ['Decision Question', 'Isolated Scope & Variants', 'Observation Plan'],
    stages: {
      understand: [
        'Name the specific decision the prototype must inform; without a decision, investigate or plan a feature instead.',
        'Do not run shell before plan approval and the verify stage.'
      ],
      plan: [
        'Define a small set of alternatives, the observation that distinguishes them, and the isolated product scope approved for experiments.',
        'List exact shell commands for verify and wait for plan approval before shell use.'
      ],
      implement: [
        'Build only the throwaway experiment inside the explicitly approved isolated product scope.',
        'Keep experimental files and behavior separate from production paths; do not silently promote a prototype.'
      ],
      verify: [
        'Run only commands approved for this run, after plan approval; observe each alternative on the same relevant surface.',
        'Report actual outputs or measurements and limitations; do not invent results.'
      ],
      review: [
        'Compare alternatives against the stated decision using evidence, tradeoffs, and scope compliance.',
        'Confirm the prototype did not escape its approved isolated scope or alter production behavior.'
      ],
      finalize: [
        'Recommend a direction with observed evidence and state plainly that the prototype is experimental.',
        'Any production implementation requires a separate approved plan.'
      ]
    },
    stopRules: [
      'Request human direction before creating or moving experiments when isolated product scope is not explicitly approved.'
    ],
    reviewFocus: [
      'The comparison answers a concrete decision with observed evidence.',
      'Experimental changes remain isolated and are not represented as production-ready.'
    ]
  },
  'agent-skill-evaluation': {
    title: 'Agent Skill Evaluation',
    summary: 'Evaluate whether an agent skill improves task outcomes using a scoped, evidence-based comparison.',
    minLevel: 'L1',
    requiredPlanSections: ['Evaluation Question', 'Tasks & Controls', 'Scoring & Decision Rule'],
    stages: {
      understand: [
        'Identify the skill behavior being evaluated and the tasks on which it is expected to matter.',
        'Do not run shell before plan approval and the verify stage.'
      ],
      plan: [
        'Freeze the task set, control, observable checks, scoring criteria, and decision rule before evaluation.',
        'List exact shell commands for verify and wait for plan approval before shell use.'
      ],
      implement: [
        'Use human-supplied candidate outputs and artifacts, or explicitly approved checks; keep task conditions comparable.',
        'Do not dispatch candidates or judges as part of this playbook, or expose private transcripts or unrelated workspace data.'
      ],
      verify: [
        'Collect new outputs or measurements only through checks explicitly approved for this run in verify; otherwise use supplied artifacts.',
        'Record actual outputs and trials represented by evidence; do not infer missing results.',
        'Do not claim blinding, adherence, or score improvements unless the setup and evidence support those claims.'
      ],
      review: [
        'Check evaluation integrity, control comparability, exclusions, and whether results meet the preregistered decision rule.',
        'Separate measured outcomes from subjective judgments and report uncertainty or inconclusive results.'
      ],
      finalize: [
        'Summarize the skill tested, task/control evidence, observed outcomes, and promote, revise, or reject recommendation.'
      ]
    },
    stopRules: [
      'Request human direction if privacy boundaries, evaluation inputs, or an objective decision rule cannot be established.'
    ],
    reviewFocus: [
      'Evaluation conditions are comparable and conclusions match the recorded evidence.',
      'No private or unrelated workspace data is exposed.'
    ]
  },
  'metric-improvement': {
    title: 'Metric Improvement',
    summary: 'Improve one agreed metric through controlled iterations with a fixed workload and verified evidence.',
    minLevel: 'L1',
    requiredPlanSections: ['Target Metric & Workload', 'Baseline & Decision Rule', 'Iteration & Verification Plan'],
    stages: {
      understand: [
        'Ground the target in an agreed metric and workload; identify available baseline evidence and measurement limits.',
        'Do not invent values, targets, measurements, or claims of improvement.',
        'Do not run shell before plan approval and the verify stage.'
      ],
      plan: [
        'Fix the workload, measurement method, baseline, success rule, and approved regression checks before changing product code.',
        'Plan one hypothesis and one change per iteration; list exact shell commands and wait for plan approval.'
      ],
      implement: [
        'If a baseline is needed, call cronus_implemented with baseline: true and run approved checks before the first change.',
        'Make only the approved change for the current iteration; do not stack unverified changes.',
        'Keep changes within approved product scope and preserve correctness and existing policy constraints.'
      ],
      verify: [
        'Run only approved commands after plan approval; capture baseline and iteration measurements only in verify on the fixed workload.',
        'Record observed values and evidence; retain only supported improvements and mark noisy or incomparable results inconclusive.'
      ],
      review: [
        'Check each iteration against the agreed decision rule and regression evidence before planning another.',
        'Confirm reported totals, deltas, and conclusions can be derived from recorded measurements.'
      ],
      finalize: [
        'Report target, baseline, observed final result, iterations, evidence, and remaining uncertainty.'
      ]
    },
    stopRules: [
      'Request human direction if the target, workload, or decision rule changes or cannot be measured reliably.'
    ],
    reviewFocus: [
      'One controlled change is measured at a time on a consistent workload.',
      'Improvement claims are supported by observed results and regression checks.'
    ]
  }
}
