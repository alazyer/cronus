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

export const CRONUS_VERSION = '0.2.0'
export const CRONUS_EVOLUTION_LEVEL = 50

