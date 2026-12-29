import { describe, expect, it, vi } from 'vitest'
import { MockLanguageModelV4, simulateReadableStream } from 'ai/test'
import type { RequestLogger } from 'evlog'
import type { AppSettings } from '~/types/tote'
import {
  AI_CLIP_TRANSFORMS,
  AI_PROVIDER_DEFAULTS,
  DEFAULT_APP_SETTINGS,
  isAiConfigured,
  normalizeReasoningEffort,
  resolveModelForAction,
  resolveProviderBaseUrl,
  resolveProviderChange,
  suggestAiActionOrder,
} from '~/utils/aiConfig'
import {
  createByokModel,
  reasoningEffortForAction,
  runAiAction,
  testAiConnection,
} from '~/utils/aiActions'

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
  it('defines non-empty default models and valid base URLs for every provider', () => {
    for (const [provider, defaults] of Object.entries(AI_PROVIDER_DEFAULTS)) {
      if (provider === 'none') {
        expect(defaults.model).toBe('')
        continue
      }
      expect(defaults.model.trim().length).toBeGreaterThan(0)
      if (defaults.baseUrl) {
        expect(defaults.baseUrl).toMatch(/^https?:\/\//)
      }
    }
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
        text: 'token sk-proj-supersecret1234567890abcdef1234\nDB_PASSWORD=hunter222\nemail ops@example.com',
      },
      enabledSettings,
      { model: mock, requestLogger: logger },
    )

    expect(result.output).toBe('Cleaned output text that must not be logged.')
    expect(result.redactedCount).toBeGreaterThanOrEqual(2)
    expect(mock.doGenerateCalls).toHaveLength(1)

    const sentPrompt = JSON.stringify(mock.doGenerateCalls[0]?.prompt)
    expect(sentPrompt).not.toContain('sk-proj-supersecret1234567890abcdef1234')
    expect(sentPrompt).not.toContain('hunter222')
    expect(sentPrompt).toContain('ops@example.com')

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
        ocrText: 'ERROR: duplicate key\nAPI_KEY=supersecret99',
        imagePath: '/tmp/shot.png',
        note: 'From psql',
      },
      enabledSettings,
      { model: screenshotMock },
    )
    expect(screenshotRes.output).toContain('## Summary')
    const screenshotPrompt = JSON.stringify(screenshotMock.doGenerateCalls[0]?.prompt)
    expect(screenshotPrompt).not.toContain('supersecret99')
    expect(screenshotPrompt).toContain('[SECRET redacted]')
    expect(screenshotPrompt).toContain('no image attached')

    const ocrOnlyMock = makeMockModel('Organized notes.')
    await runAiAction(
      'screenshot-to-context',
      {
        ocrText: 'Total: $42.00',
        imagePath: '/tmp/receipt.png',
      },
      enabledSettings,
      { model: ocrOnlyMock },
    )
    expect(JSON.stringify(ocrOnlyMock.doGenerateCalls[0]?.prompt)).not.toContain('User note:')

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
    ['summarize-clip', 'scratchpad'],
    ['format-agent-prompt', 'AI agent'],
    ['explain-error', 'real failures'],
    ['translate-clip', 'Spanish'],
  ] as const)('runs %s with local secret redaction before sending', async (actionId, expectedHint) => {
    const mock = makeMockModel(`Result for ${actionId}`)
    const result = await runAiAction(
      actionId,
      {
        text: 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U\nDB_PASSWORD=hunter222',
      },
      enabledSettings,
      { model: mock },
    )

    expect(result.output).toBe(`Result for ${actionId}`)
    expect(result.redactedCount).toBeGreaterThanOrEqual(2)

    const sentPrompt = JSON.stringify(mock.doGenerateCalls[0]?.prompt)
    expect(sentPrompt).toContain(expectedHint)
    expect(sentPrompt).not.toContain('dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U')
    expect(sentPrompt).not.toContain('hunter222')
  })

  it('uses low reasoning effort for quick actions, medium for complex actions, and honors user overrides', () => {
    expect(reasoningEffortForAction('cleanup-text')).toBe('low')
    expect(reasoningEffortForAction('translate-clip')).toBe('low')
    expect(reasoningEffortForAction('summarize-clip')).toBe('low')
    expect(reasoningEffortForAction('explain-error')).toBe('medium')
    expect(reasoningEffortForAction('format-agent-prompt')).toBe('medium')
    expect(reasoningEffortForAction('screenshot-to-context')).toBe('medium')
    expect(reasoningEffortForAction('polish-bundle')).toBe('medium')

    expect(reasoningEffortForAction('cleanup-text', { aiEffortQuick: 'minimal', aiEffortComplex: 'high' })).toBe('minimal')
    expect(reasoningEffortForAction('explain-error', { aiEffortQuick: 'minimal', aiEffortComplex: 'high' })).toBe('high')
    expect(normalizeReasoningEffort('  PROVIDER-DEFAULT ', 'low')).toBe('provider-default')
    expect(normalizeReasoningEffort('invalid-level', 'low')).toBe('low')
  })

  it('migrates legacy Google OpenAI-compat base URL to native Gemini v1beta endpoint', () => {
    expect(resolveProviderBaseUrl('google', 'https://generativelanguage.googleapis.com/v1beta/openai')).toBe(
      'https://generativelanguage.googleapis.com/v1beta',
    )
    expect(resolveProviderBaseUrl('google', '')).toBe(
      'https://generativelanguage.googleapis.com/v1beta',
    )
    expect(resolveProviderBaseUrl('google', 'https://proxy.example.com/v1beta/')).toBe(
      'https://proxy.example.com/v1beta',
    )
  })

  it('routes Google through native @ai-sdk/google without temperature or maxOutputTokens overrides', async () => {
    const capturedUrls: string[] = []
    const capturedBodies: Array<Record<string, unknown>> = []
    const fakeFetch: typeof fetch = async (input, init) => {
      capturedUrls.push(String(input))
      capturedBodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>)
      return new Response(JSON.stringify({
        candidates: [{
          content: { parts: [{ text: 'Cleaned text' }], role: 'model' },
          finishReason: 'STOP',
        }],
        usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 2, totalTokenCount: 12 },
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }

    const res = await runAiAction(
      'cleanup-text',
      { text: 'messy   text' },
      {
        ...DEFAULT_APP_SETTINGS,
        aiProvider: 'google',
        aiApiKey: 'test-key',
        aiBaseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
      },
      { fetchFn: fakeFetch },
    )

    expect(res.output).toBe('Cleaned text')
    expect(capturedUrls[0]).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-4-neon:generateContent')
    const genCfg = (capturedBodies[0]?.generationConfig ?? {}) as Record<string, unknown>
    expect(genCfg.temperature).toBeUndefined()
    expect(genCfg.maxOutputTokens).toBeUndefined()
  })

  it('routes OpenRouter and Ollama through @ai-sdk/openai-compatible and passes direct browser header for Anthropic', async () => {
    const capturedHeaders: Array<Headers> = []
    const fakeOpenAiCompatFetch: typeof fetch = async (_input, init) => {
      capturedHeaders.push(new Headers(init?.headers))
      return new Response(JSON.stringify({
        id: 'chatcmpl-1',
        object: 'chat.completion',
        choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 8, completion_tokens: 2, total_tokens: 10 },
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }

    const openrouterRes = await runAiAction(
      'cleanup-text',
      { text: 'messy   text' },
      { ...DEFAULT_APP_SETTINGS, aiProvider: 'openrouter', aiApiKey: 'or-key' },
      { fetchFn: fakeOpenAiCompatFetch },
    )
    expect(openrouterRes.output).toBe('ok')
    expect(capturedHeaders[0]?.get('authorization')).toBe('Bearer or-key')

    const ollamaRes = await runAiAction(
      'cleanup-text',
      { text: 'messy   text' },
      { ...DEFAULT_APP_SETTINGS, aiProvider: 'ollama', aiApiKey: '' },
      { fetchFn: fakeOpenAiCompatFetch },
    )
    expect(ollamaRes.output).toBe('ok')
    expect(capturedHeaders[1]?.get('authorization')).toBeNull()

    let anthropicDirectHeader: string | null = null
    const fakeAnthropicFetch: typeof fetch = async (_input, init) => {
      anthropicDirectHeader = new Headers(init?.headers).get('anthropic-dangerous-direct-browser-access')
      return new Response(JSON.stringify({
        id: 'msg_1',
        type: 'message',
        role: 'assistant',
        model: 'claude-haiku-5-5',
        content: [{ type: 'text', text: 'clean' }],
        stop_reason: 'end_turn',
        usage: { input_tokens: 9, output_tokens: 3 },
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }

    const anthropicRes = await runAiAction(
      'cleanup-text',
      { text: 'messy   text' },
      { ...DEFAULT_APP_SETTINGS, aiProvider: 'anthropic', aiApiKey: 'ant-key' },
      { fetchFn: fakeAnthropicFetch },
    )
    expect(anthropicRes.output).toBe('clean')
    expect(anthropicDirectHeader).toBe('true')
  })

  it('routes OpenAI through @ai-sdk/openai with bearer auth and parses responses cleanly', async () => {
    const capturedUrls: string[] = []
    const capturedAuth: Array<string | null> = []
    const fakeOpenAiFetch: typeof fetch = async (input, init) => {
      const url = String(input)
      capturedUrls.push(url)
      capturedAuth.push(new Headers(init?.headers).get('authorization'))
      if (url.includes('/responses')) {
        return new Response(JSON.stringify({
          id: 'resp_1',
          object: 'response',
          created_at: 1735000000,
          status: 'completed',
          model: AI_PROVIDER_DEFAULTS.openai.model,
          output: [{
            id: 'msg_1',
            type: 'message',
            role: 'assistant',
            status: 'completed',
            content: [{ type: 'output_text', text: 'Clean OpenAI output', annotations: [] }],
          }],
          usage: { input_tokens: 12, output_tokens: 4, total_tokens: 16 },
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return new Response(JSON.stringify({
        id: 'chatcmpl-oa-1',
        object: 'chat.completion',
        choices: [{ index: 0, message: { role: 'assistant', content: 'Clean OpenAI output' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 12, completion_tokens: 4, total_tokens: 16 },
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }

    const res = await runAiAction(
      'cleanup-text',
      { text: 'messy   text' },
      { ...DEFAULT_APP_SETTINGS, aiProvider: 'openai', aiApiKey: 'sk-openai-test' },
      { fetchFn: fakeOpenAiFetch },
    )
    expect(res.output).toBe('Clean OpenAI output')
    expect(capturedUrls[0]).toMatch(/^https:\/\/api\.openai\.com\/v1\//)
    expect(capturedAuth[0]).toBe('Bearer sk-openai-test')
  })

  it('streams chunks via streamText with MockLanguageModelV4 and redacts secrets', async () => {
    const streamMock = new MockLanguageModelV4({
      provider: 'mock-provider',
      modelId: 'mock-stream-model',
      doStream: async () => ({
        stream: simulateReadableStream({
          chunks: [
            { type: 'text-start', id: 't1' },
            { type: 'text-delta', id: 't1', delta: 'Clean ' },
            { type: 'text-delta', id: 't1', delta: 'streamed output' },
            { type: 'text-end', id: 't1' },
            {
              type: 'finish',
              finishReason: { unified: 'stop', raw: 'stop' },
              usage: {
                inputTokens: { total: 15, noCache: 15, cacheRead: 0, cacheWrite: 0 },
                outputTokens: { total: 6, text: 6, reasoning: 0 },
              },
            },
          ],
        }),
      }),
    })

    const snapshots: string[] = []
    const res = await runAiAction(
      'cleanup-text',
      { text: 'token sk-proj-demo1234567890abcdef123456' },
      enabledSettings,
      {
        model: streamMock,
        onChunk: text => snapshots.push(text),
      },
    )

    expect(snapshots).toEqual(['Clean ', 'Clean streamed output'])
    expect(res.output).toBe('Clean streamed output')
    expect(res.redactedCount).toBe(1)
    expect(JSON.stringify(streamMock.doStreamCalls[0]?.prompt)).not.toContain('sk-proj-demo1234567890abcdef123456')
  })

  it('surfaces provider error details on non-OK responses', async () => {
    const fakeFetch: typeof fetch = async () => new Response(JSON.stringify({
      error: { message: 'Quota exceeded for model gemini-4-neon' },
    }), { status: 429, headers: { 'content-type': 'application/json' } })

    const model = await createByokModel(
      { aiProvider: 'google', aiApiKey: 'test-key', aiBaseUrl: '', aiModel: 'gemini-4-neon' },
      fakeFetch,
    )

    await expect(
      runAiAction('cleanup-text', { text: 'hello' }, { ...DEFAULT_APP_SETTINGS, aiProvider: 'google', aiApiKey: 'test-key' }, { model }),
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

  it('runs custom-prompt with redaction and honors configured translate target', async () => {
    const customMock = makeMockModel('const schema = z.object({})')
    const customRes = await runAiAction(
      'custom-prompt',
      {
        text: '{"token":"ghp_1234567890abcdefghij12345"}',
        customPrompt: 'Convert to a Zod schema',
      },
      enabledSettings,
      { model: customMock },
    )
    expect(customRes.output).toContain('z.object')
    expect(customRes.redactedCount).toBeGreaterThanOrEqual(1)
    const sentCustom = JSON.stringify(customMock.doGenerateCalls[0]?.prompt)
    expect(sentCustom).toContain('Convert to a Zod schema')
    expect(sentCustom).not.toContain('ghp_1234567890abcdefghij12345')

    const translateMock = makeMockModel('Bonjour le monde')
    await runAiAction(
      'translate-clip',
      { text: 'Hello world' },
      { ...enabledSettings, aiTranslateTarget: 'French' },
      { model: translateMock },
    )
    expect(JSON.stringify(translateMock.doGenerateCalls[0]?.prompt)).toContain('French')
  })

  it('attaches multimodal image bytes for screenshot-to-context when provided', async () => {
    const visionMock = makeMockModel('## Screen\nButton disabled')
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4E, 0x47])
    const res = await runAiAction(
      'screenshot-to-context',
      {
        imageBytes: pngBytes,
        imageMimeType: 'image/png',
        note: 'Settings dialog',
      },
      { ...enabledSettings, aiVisionEnabled: true },
      { model: visionMock },
    )
    expect(res.output).toContain('Button disabled')
    const sent = JSON.stringify(visionMock.doGenerateCalls[0]?.prompt)
    expect(sent).not.toContain('no image attached')
    expect(sent).toContain('Settings dialog')
  })

  it('resolves fast vs smart models and suggests context-aware AI action order', () => {
    const splitSettings = {
      ...enabledSettings,
      aiModel: 'base-model',
      aiModelQuick: 'fast-model',
      aiModelComplex: 'smart-model',
    }
    expect(resolveModelForAction('cleanup-text', splitSettings)).toBe('fast-model')
    expect(resolveModelForAction('explain-error', splitSettings)).toBe('smart-model')
    expect(resolveModelForAction('cleanup-text', { ...enabledSettings, aiModel: 'base-model' })).toBe('base-model')

    const errorOrder = suggestAiActionOrder('TypeError: Cannot read properties of undefined\n    at render (app.ts:12)')
    expect(errorOrder[0]?.id).toBe('explain-error')

    const longOrder = suggestAiActionOrder('word '.repeat(200))
    expect(longOrder[0]?.id).toBe('summarize-clip')
  })

  it('tests AI provider connectivity via testAiConnection', async () => {
    const mock = makeMockModel('OK')
    const res = await testAiConnection(enabledSettings, { model: mock })
    expect(res.ok).toBe(true)
    expect(res.provider).toBe('openai')
    expect(res.latencyMs).toBeGreaterThanOrEqual(0)
  })
})
