export type LlmRole = 'system' | 'user' | 'assistant'

export interface ChatMessage {
  role: LlmRole
  content: string
}

export interface ChatOptions {
  model?: string
  temperature?: number
  maxTokens?: number
  timeoutMs?: number
  headers?: Record<string, string>
}

export interface TokenUsage {
  promptTokens: number
  completionTokens: number
  totalTokens: number
}

export interface LlmResponse {
  content: string
  model: string
  provider: string
  usage?: TokenUsage
  durationMs: number
}

export type SupportedProviderType = 'deepseek' | 'openai' | 'anthropic' | 'ollama' | 'custom'

export interface ProviderConfig {
  provider: SupportedProviderType
  apiKey?: string
  baseUrl?: string
  defaultModel?: string
  timeoutMs?: number
}

export interface LlmProvider {
  readonly name: string
  chat(messages: ChatMessage[], options?: ChatOptions): Promise<LlmResponse>
  stream?(messages: ChatMessage[], options?: ChatOptions): AsyncIterable<string>
}
