import { Context } from 'cordis'
import { FdeGuardService, FdeGuardConfig } from '@fde/guard'
import { FdeSelfVerifierService, VerificationConfig } from '@fde/self-verifier'
import { FdeRepoIntelService, FdeRepoIntelConfig } from '@fde/repo-intel'
import { FdeEvidenceService, FdeEvidenceConfig } from '@fde/evidence'
import { FdeLlmService, FdeLlmConfig } from '@fde/llm'

export interface HarnessConfig {
  guard?: FdeGuardConfig
  verifier?: VerificationConfig
  intel?: FdeRepoIntelConfig
  evidence?: FdeEvidenceConfig
  llm?: FdeLlmConfig
}

export interface FdeHarnessContext extends Context {
  guard: FdeGuardService
  verifier: FdeSelfVerifierService
  intel: FdeRepoIntelService
  evidence: FdeEvidenceService
  llm: FdeLlmService
}

export async function createFdeKernel(config: HarnessConfig = {}): Promise<FdeHarnessContext> {
  const ctx = new Context() as FdeHarnessContext

  await ctx.plugin(FdeGuardService, config.guard)
  await ctx.plugin(FdeSelfVerifierService, config.verifier)
  await ctx.plugin(FdeRepoIntelService, config.intel)
  await ctx.plugin(FdeEvidenceService, config.evidence)
  await ctx.plugin(FdeLlmService, config.llm)

  return ctx
}
