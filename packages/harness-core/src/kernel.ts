import { Context } from 'cordis'
import { FdeGuardService, FdeGuardConfig } from '@fde/guard'
import { FdeSelfVerifierService, VerificationConfig } from '@fde/self-verifier'
import { FdeRepoIntelService, FdeRepoIntelConfig } from '@fde/repo-intel'
import { FdeEvidenceService, FdeEvidenceConfig } from '@fde/evidence'

export interface HarnessConfig {
  guard?: FdeGuardConfig
  verifier?: VerificationConfig
  intel?: FdeRepoIntelConfig
  evidence?: FdeEvidenceConfig
}

export interface FdeHarnessContext extends Context {
  guard: FdeGuardService
  verifier: FdeSelfVerifierService
  intel: FdeRepoIntelService
  evidence: FdeEvidenceService
}

export async function createFdeKernel(config: HarnessConfig = {}): Promise<FdeHarnessContext> {
  const ctx = new Context() as FdeHarnessContext

  await ctx.plugin(FdeGuardService, config.guard)
  await ctx.plugin(FdeSelfVerifierService, config.verifier)
  await ctx.plugin(FdeRepoIntelService, config.intel)
  await ctx.plugin(FdeEvidenceService, config.evidence)

  return ctx
}
