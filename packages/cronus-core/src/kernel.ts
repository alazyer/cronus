import { Context } from 'cordis'
import { CronusGuardService, CronusGuardConfig } from '@cronus/guard'
import { CronusSelfVerifierService, VerificationConfig } from '@cronus/self-verifier'
import { CronusRepoIntelService, CronusRepoIntelConfig } from '@cronus/repo-intel'
import { CronusEvidenceService, CronusEvidenceConfig } from '@cronus/evidence'
import { CronusLlmService, CronusLlmConfig } from '@cronus/llm'

export interface HarnessConfig {
  guard?: CronusGuardConfig
  verifier?: VerificationConfig
  intel?: CronusRepoIntelConfig
  evidence?: CronusEvidenceConfig
  llm?: CronusLlmConfig
}

export interface CronusKernelContext extends Context {
  guard: CronusGuardService
  verifier: CronusSelfVerifierService
  intel: CronusRepoIntelService
  evidence: CronusEvidenceService
  llm: CronusLlmService
}

export async function createCronusKernel(config: HarnessConfig = {}): Promise<CronusKernelContext> {
  const ctx = new Context() as CronusKernelContext

  await ctx.plugin(CronusGuardService, config.guard)
  await ctx.plugin(CronusSelfVerifierService, config.verifier)
  await ctx.plugin(CronusRepoIntelService, config.intel)
  await ctx.plugin(CronusEvidenceService, config.evidence)
  await ctx.plugin(CronusLlmService, config.llm)

  return ctx
}

export const CRONUS_VERSION = '0.2.4'
export const CRONUS_EVOLUTION_LEVEL = 100

export function getKernelEvolutionBadge(level: number = CRONUS_EVOLUTION_LEVEL): string {
  return `Cronus Kernel Level ${level} (Autonomous SDLC)`
}

export function isKernelEvolutionMilestone(level: number = CRONUS_EVOLUTION_LEVEL): boolean {
  return level > 0 && level % 25 === 0
}

export function getServiceReadinessSummary(ctx: CronusKernelContext): Record<string, boolean> {
  return {
    guard: Boolean(ctx.guard),
    verifier: Boolean(ctx.verifier),
    intel: Boolean(ctx.intel),
    evidence: Boolean(ctx.evidence),
    llm: Boolean(ctx.llm)
  }
}

export function getKernelReleaseInfo(): { version: string; evolutionLevel: number; channel: string } {
  return {
    version: CRONUS_VERSION,
    evolutionLevel: CRONUS_EVOLUTION_LEVEL,
    channel: 'stable'
  }
}


