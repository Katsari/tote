import { describe, expect, it, vi } from 'vitest'
import { MockLanguageModelV4 } from 'ai/test'
import type { RequestLogger } from 'evlog'
import type { AppSettings } from '~/types/tote'
import {
  AI_CLIP_TRANSFORMS,
  AI_PROVIDER_DEFAULTS,
  DEFAULT_APP_SETTINGS,
  isAiConfigured,
  resolveProviderChange,
} from '~/utils/aiConfig'
import { createByokModel, reasoningEffortForAction, runAiAction } from '~/utils/aiActions'

vi.mock('evlog/client', () => ({
  log: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}))

function makeMockModel(replyText: string) {
  return new MockLanguageModelV4({
    provider: 'mock-provider',
    modelId: 'mock-model',
    doGenerate: async () => ({
      content: [{ type: 'text', text: replyText }],
      finishReason: { unified: 'stop', raw: 'stop' },
      usage: {
        inputTokens: { total: 42, noCache: 42, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 18, text: 18, reasoning: 0 },
      },
      warnings: [],
    }),
  })
}

function makeInspectableLogger() {
  const fields: Record<string, unknown> = {}
  const logger = {
    set(ctx: Record<string, unknown>) {
      Object.assign(fields, ctx)
      return logger
    },
    error(err: Error | string, ctx?: Record<string, unknown>) {
      fields.error = err
      if (ctx) Object.assign(fields, ctx)
      return logger
    },
    info() { return logger },
    warn() { return logger },
    debug() { return logger },
    fork() { return logger },
    emit() { return { ...fields } },
    getContext() { return { ...fields } },
    audit() { return logger },
  }
  return { fields, logger: logger as unknown as RequestLogger }
}

const enabledSettings: AppSettings = {
  ...DEFAULT_APP_SETTINGS,
  aiProvider: 'openai',
  aiApiKey: 'sk-test-key-never-logged',
  aiModel: AI_PROVIDER_DEFAULTS.openai.model,
}

describe('AI provider defaults and switching', () => {
  it('uses updated late-2026 default models for every provider', () => {
    expect(AI_PROVIDER_DEFAULTS.google.model).toBe('gemini-4-neon')
    expect(AI_PROVIDER_DEFAULTS.openai.model).toBe('gpt-6.1-terra')
    expect(AI_PROVIDER_DEFAULTS.anthropic.model).toBe('claude-haiku-5-5')
    expect(AI_PROVIDER_DEFAULTS.openrouter.model).toBe('google/gemini-4-neon')
    expect(AI_PROVIDER_DEFAULTS.ollama.model).toBe('qwen3')
  })

  it('replaces another provider defaults when switching providers', () => {
    const switched = resolveProviderChange(
      {
        aiBaseUrl: AI_PROVIDER_DEFAULTS.openai.baseUrl,
        aiModel: AI_PROVIDER_DEFAULTS.openai.model,
      },
      'google',
    )
    expect(switched).toEqual({
      aiProvider: 'google',
      aiBaseUrl: AI_PROVIDER_DEFAULTS.google.baseUrl,
      aiModel: AI_PROVIDER_DEFAULTS.google.model,
    })
  })

  it('preserves custom base URL and model overrides when switching providers', () => {
    const switched = resolveProviderChange(
      {
        aiBaseUrl: 'https://proxy.example.com/v1',
        aiModel: 'my-custom-model',
      },
      'anthropic',
    )
    expect(switched).toEqual({
      aiProvider: 'anthropic',
      aiBaseUrl: 'https://proxy.example.com/v1',
      aiModel: 'my-custom-model',
    })
  })

  it('exposes all 5 clipboard AI transforms for the palette', () => {
    expect(AI_CLIP_TRANSFORMS.map(t => t.id)).toEqual([
      'cleanup-text',
      'summarize-clip',
      'format-agent-prompt',
      'explain-error',
      'translate-clip',
    ])
  })
})

describe('isAiConfigured', () => {
  it('stays disabled by default and requires keys for hosted providers', () => {
    expect(isAiConfigured(DEFAULT_APP_SETTINGS)).toBe(false)
    expect(isAiConfigured({ aiProvider: 'openai', aiApiKey: '' })).toBe(false)
    expect(isAiConfigured({ aiProvider: 'openai', aiApiKey: 'sk-123' })).toBe(true)
    expect(isAiConfigured({ aiProvider: 'ollama', aiApiKey: '' })).toBe(true)
  })
})

describe('runAiAction', () => {
  it('rejects when AI is disabled and no mock model is injected', async () => {
    await expect(
      runAiAction('cleanup-text', { text: 'hello' }, DEFAULT_APP_SETTINGS),
    ).rejects.toThrow(/Configure a BYOK AI provider/i)
  })

  it('redacts secrets before calling the model and never logs prompt or output', async () => {
    const mock = makeMockModel('Cleaned output text that must not be logged.')
    const { fields, logger } = makeInspectableLogger()

    const result = await runAiAction(
      'cleanup-text',
      {
        text: 'token sk-proj-supersecret1234567890abcdef1234 and email ops@example.com',
      },
      enabledSettings,
      { model: mock, requestLogger: logger },
    )

    expect(result.output).toBe('Cleaned output text that must not be logged.')
    expect(result.redactedCount).toBeGreaterThanOrEqual(2)
    expect(mock.doGenerateCalls).toHaveLength(1)

    const sentPrompt = JSON.stringify(mock.doGenerateCalls[0]?.prompt)
    expect(sentPrompt).not.toContain('sk-proj-supersecret1234567890abcdef1234')
    expect(sentPrompt).not.toContain('ops@example.com')

    // Token usage metadata is captured; raw prompt/output are omitted.
    const serializedLog = JSON.stringify({ fields, metadata: result.metadata })
    expect(serializedLog).toContain('42')
    expect(serializedLog).toContain('18')
    expect(serializedLog).not.toContain('sk-proj-supersecret')
    expect(serializedLog).not.toContain('sk-test-key-never-logged')
    expect(serializedLog).not.toContain('Cleaned output text that must not be logged.')
  })

  it('supports screenshot-to-context and polish-bundle actions', async () => {
    const screenshotMock = makeMockModel('## Summary\nDuplicate key error.')
    const screenshotRes = await runAiAction(
      'screenshot-to-context',
      {
        ocrText: 'ERROR: duplicate key for ops@example.com',
        imagePath: '/tmp/shot.png',
        note: 'From psql',
      },
      enabledSettings,
      { model: screenshotMock },
    )
    expect(screenshotRes.output).toContain('## Summary')
    expect(JSON.stringify(screenshotMock.doGenerateCalls[0]?.prompt)).not.toContain('ops@example.com')

    const polishMock = makeMockModel('# Context Bundle\n\nPolished.')
    const polishRes = await runAiAction(
      'polish-bundle',
      { bundleMarkdown: '# Context Bundle\n\nAPI key: sk-proj-abcdef1234567890abcdef123456' },
      enabledSettings,
      { model: polishMock },
    )
    expect(polishRes.output).toContain('Polished.')
    expect(polishRes.redactedCount).toBeGreaterThanOrEqual(1)
  })

  it.each([
    ['summarize-clip', 'takeaway'],
    ['format-agent-prompt', 'Goal'],
    ['explain-error', 'root cause'],
    ['translate-clip', 'Spanish'],
  ] as const)('runs %s with local secret redaction before sending', async (actionId, expectedHint) => {
    const mock = makeMockModel(`Result for ${actionId}`)
    const result = await runAiAction(
      actionId,
      {
        text: 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U failed for ops@example.com',
      },
      enabledSettings,
      { model: mock },
    )

    expect(result.output).toBe(`Result for ${actionId}`)
    expect(result.redactedCount).toBeGreaterThanOrEqual(2)

    const sentPrompt = JSON.stringify(mock.doGenerateCalls[0]?.prompt)
    expect(sentPrompt).toContain(expectedHint)
    expect(sentPrompt).not.toContain('dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U')
    expect(sentPrompt).not.toContain('ops@example.com')
  })

  it('uses low reasoning effort for simple actions and medium for harder tasks', () => {
    expect(reasoningEffortForAction('cleanup-text')).toBe('low')
    expect(reasoningEffortForAction('translate-clip')).toBe('low')
    expect(reasoningEffortForAction('summarize-clip')).toBe('low')
    expect(reasoningEffortForAction('explain-error')).toBe('medium')
    expect(reasoningEffortForAction('format-agent-prompt')).toBe('medium')
    expect(reasoningEffortForAction('screenshot-to-context')).toBe('medium')
    expect(reasoningEffortForAction('polish-bundle')).toBe('medium')
  })

  it('sends reasoning_effort for Gemini and omits it for Ollama', async () => {
    const capturedBodies: Array<Record<string, unknown>> = []
    const fakeFetch: typeof fetch = async (_input, init) => {
      capturedBodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>)
      return new Response(JSON.stringify({
        choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 10, completion_tokens: 2 },
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }

    await runAiAction(
      'cleanup-text',
      { text: 'messy   text' },
      { ...DEFAULT_APP_SETTINGS, aiProvider: 'google', aiApiKey: 'test-key' },
      { fetchFn: fakeFetch },
    )
    await runAiAction(
      'explain-error',
      { text: 'TypeError: undefined is not a function' },
      { ...DEFAULT_APP_SETTINGS, aiProvider: 'google', aiApiKey: 'test-key' },
      { fetchFn: fakeFetch },
    )
    await runAiAction(
      'cleanup-text',
      { text: 'messy   text' },
      { ...DEFAULT_APP_SETTINGS, aiProvider: 'ollama', aiApiKey: '' },
      { fetchFn: fakeFetch },
    )

    expect(capturedBodies[0]?.reasoning_effort).toBe('low')
    expect(capturedBodies[0]?.temperature).toBeUndefined()
    expect(capturedBodies[0]?.max_tokens).toBeUndefined()
    expect(capturedBodies[1]?.reasoning_effort).toBe('medium')
    expect(capturedBodies[2]?.reasoning_effort).toBeUndefined()
  })

  it('surfaces provider error details on non-OK responses', async () => {
    const fakeFetch: typeof fetch = async () => new Response(JSON.stringify({
      error: { message: 'Quota exceeded for model gemini-4-neon' },
    }), { status: 429, headers: { 'content-type': 'application/json' } })

    const model = createByokModel(
      { aiProvider: 'google', aiApiKey: 'test-key', aiBaseUrl: '', aiModel: 'gemini-4-neon' },
      fakeFetch,
      'low',
    )

    await expect(
      runAiAction('cleanup-text', { text: 'hello' }, enabledSettings, { model }),
    ).rejects.toThrow(/Google Gemini request failed \(429\): Quota exceeded for model gemini-4-neon/)
  })

  it('aborts and returns a clear error when a request times out', async () => {
    const hangingFetch: typeof fetch = (_input, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        const err = new Error('The operation was aborted due to timeout')
        err.name = 'TimeoutError'
        reject(err)
      })
    })

    await expect(
      runAiAction(
        'cleanup-text',
        { text: 'hello' },
        { ...DEFAULT_APP_SETTINGS, aiProvider: 'google', aiApiKey: 'test-key' },
        { fetchFn: hangingFetch, timeoutMs: 30 },
      ),
    ).rejects.toThrow(/AI request timed out/)
  })
})
