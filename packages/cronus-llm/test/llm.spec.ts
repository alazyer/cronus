import { describe, it, expect, vi, afterEach } from 'vitest'
import { Context } from 'cordis'
import { CronusGuardService } from '@cronus/guard'
import {
  CronusLlmService,
  OpenAiCompatibleProvider,
  AnthropicProvider,
  createLlmProvider
} from '../src/index.js'

describe('OpenAiCompatibleProvider', () => {
  const originalFetch = globalThis.fetch

  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  it('formats DeepSeek / OpenAI chat completions request and parses response', async () => {
    const mockResponse = {
      choices: [
        {
          message: {
            content: 'console.log("Hello from DeepSeek");'
          }
        }
      ],
      usage: {
        prompt_tokens: 15,
        completion_tokens: 8,
        total_tokens: 23
      }
    }

    let capturedUrl = ''
    let capturedBody: any = null
    let capturedHeaders: any = null

    globalThis.fetch = vi.fn().mockImplementation(async (url, init) => {
      capturedUrl = url.toString()
      capturedBody = JSON.parse(init.body)
      capturedHeaders = init.headers
      return {
        ok: true,
        json: async () => mockResponse
      }
    })

    const provider = new OpenAiCompatibleProvider({
      provider: 'deepseek',
      apiKey: 'ds-mock-key-12345',
      baseUrl: 'https://api.deepseek.com/v1',
      defaultModel: 'deepseek-chat'
    })

    const res = await provider.chat([
      { role: 'system', content: 'You are an FDE coder.' },
      { role: 'user', content: 'Write hello.' }
    ])

    expect(capturedUrl).toBe('https://api.deepseek.com/v1/chat/completions')
    expect(capturedHeaders['Authorization']).toBe('Bearer ds-mock-key-12345')
    expect(capturedBody.model).toBe('deepseek-chat')
    expect(capturedBody.messages).toHaveLength(2)

    expect(res.content).toBe('console.log("Hello from DeepSeek");')
    expect(res.provider).toBe('deepseek')
    expect(res.usage?.totalTokens).toBe(23)
  })
})

describe('AnthropicProvider', () => {
  const originalFetch = globalThis.fetch

  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  it('separates system prompt and handles Anthropic messages response', async () => {
    const mockResponse = {
      content: [
        {
          type: 'text',
          text: 'export function sum(a: number, b: number) { return a + b; }'
        }
      ],
      usage: {
        input_tokens: 20,
        output_tokens: 15
      }
    }

    let capturedUrl = ''
    let capturedBody: any = null
    let capturedHeaders: any = null

    globalThis.fetch = vi.fn().mockImplementation(async (url, init) => {
      capturedUrl = url.toString()
      capturedBody = JSON.parse(init.body)
      capturedHeaders = init.headers
      return {
        ok: true,
        json: async () => mockResponse
      }
    })

    const provider = new AnthropicProvider({
      provider: 'anthropic',
      apiKey: 'sk-ant-test-key',
      baseUrl: 'https://api.anthropic.com/v1'
    })

    const res = await provider.chat([
      { role: 'system', content: 'You are a TS architect.' },
      { role: 'user', content: 'Create sum function.' }
    ])

    expect(capturedUrl).toBe('https://api.anthropic.com/v1/messages')
    expect(capturedHeaders['x-api-key']).toBe('sk-ant-test-key')
    expect(capturedHeaders['anthropic-version']).toBe('2023-06-01')
    expect(capturedBody.system).toBe('You are a TS architect.')
    expect(capturedBody.messages).toEqual([{ role: 'user', content: 'Create sum function.' }])

    expect(res.content).toContain('export function sum')
    expect(res.provider).toBe('anthropic')
    expect(res.usage?.totalTokens).toBe(35)
  })
})

describe('Factory & Multi-Provider switching', () => {
  it('instantiates requested provider type', () => {
    const p1 = createLlmProvider({ provider: 'deepseek', apiKey: 'test' })
    const p2 = createLlmProvider({ provider: 'anthropic', apiKey: 'test' })
    const p3 = createLlmProvider({ provider: 'ollama' })

    expect(p1.name).toBe('deepseek')
    expect(p2.name).toBe('anthropic')
    expect(p3.name).toBe('ollama')
  })
})

describe('CronusLlmService in Cordis Context with Guard', () => {
  const originalFetch = globalThis.fetch

  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  it('redacts secrets in outgoing prompts and incoming responses via fde-guard', async () => {
    let sentBody: any = null

    globalThis.fetch = vi.fn().mockImplementation(async (_url, init) => {
      sentBody = JSON.parse(init.body)
      return {
        ok: true,
        json: async () => ({
          choices: [
            {
              message: {
                content: 'Found credentials: password="leak-password-xyz"'
              }
            }
          ]
        })
      }
    })

    const ctx = new Context()
    await ctx.plugin(CronusGuardService)
    await ctx.plugin(CronusLlmService, {
      defaultProvider: {
        provider: 'deepseek',
        apiKey: 'ds-test-key'
      }
    })

    expect(ctx.llm).toBeDefined()

    // Send prompt containing a secret token
    const res = await ctx.llm.chat([
      {
        role: 'user',
        content: 'Check this token: ghp_1234567890abcdefghijklmnopqrstuvwxyzAB'
      }
    ])

    // Verify outgoing prompt was sanitized before sending
    expect(sentBody.messages[0].content).toContain('[REDACTED_GITHUB_TOKEN]')
    expect(sentBody.messages[0].content).not.toContain('ghp_123456')

    // Verify incoming LLM response was sanitized
    expect(res.content).toContain('[REDACTED_GENERIC_PASSWORD]')
    expect(res.content).not.toContain('leak-password-xyz')
  })
})
