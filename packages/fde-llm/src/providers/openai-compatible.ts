import { LlmProvider, ChatMessage, ChatOptions, LlmResponse, ProviderConfig } from '../types.js'

export class OpenAiCompatibleProvider implements LlmProvider {
  readonly name: string
  private baseUrl: string
  private apiKey?: string
  private defaultModel: string
  private defaultTimeoutMs: number

  constructor(config: ProviderConfig) {
    this.name = config.provider
    this.apiKey = config.apiKey
    this.defaultTimeoutMs = config.timeoutMs ?? 60_000

    if (config.provider === 'deepseek') {
      this.baseUrl = (config.baseUrl || 'https://api.deepseek.com/v1').replace(/\/+$/, '')
      this.defaultModel = config.defaultModel || 'deepseek-chat'
    } else if (config.provider === 'ollama') {
      this.baseUrl = (config.baseUrl || 'http://localhost:11434/v1').replace(/\/+$/, '')
      this.defaultModel = config.defaultModel || 'qwen2.5-coder'
    } else {
      this.baseUrl = (config.baseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '')
      this.defaultModel = config.defaultModel || 'gpt-4o'
    }
  }

  async chat(messages: ChatMessage[], options: ChatOptions = {}): Promise<LlmResponse> {
    const startTime = Date.now()
    const model = options.model || this.defaultModel
    const url = `${this.baseUrl}/chat/completions`

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...options.headers
    }

    if (this.apiKey) {
      headers['Authorization'] = `Bearer ${this.apiKey}`
    }

    const payload = {
      model,
      messages: messages.map(m => ({ role: m.role, content: m.content })),
      temperature: options.temperature,
      max_tokens: options.maxTokens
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
        throw new Error(`LLM HTTP Error (${this.name} status ${res.status}): ${errorText}`)
      }

      const json = await res.json() as {
        choices?: Array<{ message?: { content?: string } }>
        usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number }
      }

      const content = json.choices?.[0]?.message?.content ?? ''
      const durationMs = Date.now() - startTime

      return {
        content,
        model,
        provider: this.name,
        durationMs,
        usage: json.usage
          ? {
              promptTokens: json.usage.prompt_tokens ?? 0,
              completionTokens: json.usage.completion_tokens ?? 0,
              totalTokens: json.usage.total_tokens ?? 0
            }
          : undefined
      }
    } finally {
      clearTimeout(timer)
    }
  }
}
