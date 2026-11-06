import { LlmProvider, ProviderConfig } from './types.js'
import { OpenAiCompatibleProvider } from './providers/openai-compatible.js'
import { AnthropicProvider } from './providers/anthropic.js'

export function createLlmProvider(config: ProviderConfig): LlmProvider {
  switch (config.provider) {
    case 'anthropic':
      return new AnthropicProvider({
        ...config,
        apiKey: config.apiKey || process.env['ANTHROPIC_API_KEY']
      })

    case 'deepseek':
      return new OpenAiCompatibleProvider({
        ...config,
        apiKey: config.apiKey || process.env['DEEPSEEK_API_KEY']
      })

    case 'openai':
      return new OpenAiCompatibleProvider({
        ...config,
        apiKey: config.apiKey || process.env['OPENAI_API_KEY']
      })

    case 'ollama':
      return new OpenAiCompatibleProvider({
        ...config,
        baseUrl: config.baseUrl || process.env['OLLAMA_BASE_URL'] || 'http://localhost:11434/v1'
      })

    case 'custom':
    default:
      return new OpenAiCompatibleProvider(config)
  }
}

export function autoDetectProvider(): ProviderConfig {
  if (process.env['DEEPSEEK_API_KEY']) {
    return {
      provider: 'deepseek',
      apiKey: process.env['DEEPSEEK_API_KEY'],
      defaultModel: 'deepseek-chat'
    }
  }

  if (process.env['OPENAI_API_KEY']) {
    return {
      provider: 'openai',
      apiKey: process.env['OPENAI_API_KEY'],
      defaultModel: 'gpt-4o'
    }
  }

  if (process.env['ANTHROPIC_API_KEY']) {
    return {
      provider: 'anthropic',
      apiKey: process.env['ANTHROPIC_API_KEY'],
      defaultModel: 'claude-3-5-sonnet-20241022'
    }
  }

  if (process.env['OLLAMA_BASE_URL']) {
    return {
      provider: 'ollama',
      baseUrl: process.env['OLLAMA_BASE_URL'],
      defaultModel: 'qwen2.5-coder'
    }
  }

  // Fallback to local Ollama default
  return {
    provider: 'ollama',
    baseUrl: 'http://localhost:11434/v1',
    defaultModel: 'qwen2.5-coder'
  }
}
