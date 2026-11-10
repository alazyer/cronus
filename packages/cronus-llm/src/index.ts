import { Context, Service } from 'cordis'
import {
  LlmProvider,
  ChatMessage,
  ChatOptions,
  LlmResponse,
  ProviderConfig
} from './types.js'
import { createLlmProvider, autoDetectProvider } from './factory.js'

export * from './types.js'
export * from './factory.js'
export * from './providers/openai-compatible.js'
export * from './providers/anthropic.js'

export interface CronusLlmConfig {
  defaultProvider?: ProviderConfig
  providers?: Record<string, ProviderConfig>
  sanitizeWithGuard?: boolean
}

declare module 'cordis' {
  interface Context {
    llm: CronusLlmService
  }
}

export class CronusLlmService extends Service {
  static provide = 'llm'

  private activeProvider: LlmProvider
  private providerMap = new Map<string, LlmProvider>()
  private sanitizeWithGuard: boolean

  constructor(ctx: Context, config: CronusLlmConfig = {}) {
    super(ctx, 'llm')
    this.sanitizeWithGuard = config.sanitizeWithGuard ?? true

    const primaryConfig = config.defaultProvider || autoDetectProvider()
    this.activeProvider = createLlmProvider(primaryConfig)
    this.providerMap.set(primaryConfig.provider, this.activeProvider)

    if (config.providers) {
      for (const [key, pConfig] of Object.entries(config.providers)) {
        this.providerMap.set(key, createLlmProvider(pConfig))
      }
    }
  }

  get currentProviderName(): string {
    return this.activeProvider.name
  }

  useProvider(name: string): void {
    const p = this.providerMap.get(name)
    if (!p) {
      throw new Error(`Provider "${name}" not registered in CronusLlmService. Available: ${Array.from(this.providerMap.keys()).join(', ')}`)
    }
    this.activeProvider = p
  }

  registerProvider(name: string, config: ProviderConfig): void {
    const provider = createLlmProvider(config)
    this.providerMap.set(name, provider)
  }

  async chat(messages: ChatMessage[], options: ChatOptions = {}): Promise<LlmResponse> {
    const guard = this.ctx.get('guard') as { redact: (t: string) => { text: string } } | undefined

    // 1. Guard check outgoing messages if guard is available
    let outgoingMessages = messages
    if (this.sanitizeWithGuard && guard) {
      outgoingMessages = messages.map(m => ({
        role: m.role,
        content: guard.redact(m.content).text
      }))
    }

    // 2. Execute LLM call
    const response = await this.activeProvider.chat(outgoingMessages, options)

    // 3. Guard sanitize incoming response content
    if (this.sanitizeWithGuard && guard) {
      const sanitized = guard.redact(response.content)
      return {
        ...response,
        content: sanitized.text
      }
    }

    return response
  }

  async generateText(prompt: string, options: ChatOptions = {}): Promise<string> {
    const res = await this.chat(
      [
        { role: 'user', content: prompt }
      ],
      options
    )
    return res.content
  }
}

export default CronusLlmService
