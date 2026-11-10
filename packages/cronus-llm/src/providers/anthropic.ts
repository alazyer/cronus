import { LlmProvider, ChatMessage, ChatOptions, LlmResponse, ProviderConfig } from '../types.js'

export class AnthropicProvider implements LlmProvider {
  readonly name = 'anthropic'
  private baseUrl: string
  private apiKey?: string
  private defaultModel: string
  private defaultTimeoutMs: number

  constructor(config: ProviderConfig) {
    this.apiKey = config.apiKey
    this.baseUrl = (config.baseUrl || 'https://api.anthropic.com/v1').replace(/\/+$/, '')
    this.defaultModel = config.defaultModel || 'claude-3-5-sonnet-20241022'
    this.defaultTimeoutMs = config.timeoutMs ?? 60_000
  }

  async chat(messages: ChatMessage[], options: ChatOptions = {}): Promise<LlmResponse> {
    const startTime = Date.now()
    const model = options.model || this.defaultModel
    const url = `${this.baseUrl}/messages`

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'anthropic-version': '2023-06-01',
      ...options.headers
    }

    if (this.apiKey) {
      headers['x-api-key'] = this.apiKey
    }

    // Anthropic separates system prompt from conversation turns
    const systemMessages = messages.filter(m => m.role === 'system')
    const systemPrompt = systemMessages.map(m => m.content).join('\n\n')
    const chatTurns = messages
      .filter(m => m.role !== 'system')
      .map(m => ({
        role: m.role as 'user' | 'assistant',
        content: m.content
      }))

    const payload: {
      model: string
      messages: { role: 'user' | 'assistant'; content: string }[]
      max_tokens: number
      system?: string
      temperature?: number
    } = {
      model,
      messages: chatTurns,
      max_tokens: options.maxTokens ?? 4096
    }

    if (systemPrompt) {
      payload.system = systemPrompt
    }

    if (options.temperature !== undefined) {
      payload.temperature = options.temperature
    }

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? this.defaultTimeoutMs)

    try {
      const res = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: controller.signal
      })

      if (!res.ok) {
        const errorText = await res.text()
        throw new Error(`Anthropic HTTP Error (status ${res.status}): ${errorText}`)
      }

      const json = await res.json() as {
        content?: Array<{ type: string; text?: string }>
        usage?: { input_tokens?: number; output_tokens?: number }
      }

      const content = json.content
        ?.filter(block => block.type === 'text')
        .map(block => block.text ?? '')
        .join('') ?? ''

      const durationMs = Date.now() - startTime

      return {
        content,
        model,
        provider: this.name,
        durationMs,
        usage: json.usage
          ? {
              promptTokens: json.usage.input_tokens ?? 0,
              completionTokens: json.usage.output_tokens ?? 0,
              totalTokens: (json.usage.input_tokens ?? 0) + (json.usage.output_tokens ?? 0)
            }
          : undefined
      }
    } finally {
      clearTimeout(timer)
    }
  }
}
