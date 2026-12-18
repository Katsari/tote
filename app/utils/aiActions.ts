import type { LanguageModel } from 'ai'
import type { RequestLogger } from 'evlog'
import type { AiActionId, AppSettings } from '~/types/tote'
import { AI_PROVIDER_DEFAULTS, isAiConfigured } from '~/utils/aiConfig'
import { elapsedMs, logClientError, logClientEvent, nowMs } from '~/utils/logger'
import { redactSecrets } from '~/utils/transforms'

export interface AiActionInput {
  text?: string
  ocrText?: string
  imagePath?: string | null
  note?: string
  bundleMarkdown?: string
}

export interface AiActionResult {
  output: string
  action: AiActionId
  provider: string
  model: string
  redactedCount: number
  durationMs: number
  metadata: Record<string, unknown>
  estimatedCost: number | null
}

export type ReasoningEffort = 'low' | 'medium'

export const AI_REQUEST_TIMEOUT_MS = 25_000

const HARDER_AI_ACTIONS = new Set<AiActionId>([
  'explain-error',
  'format-agent-prompt',
  'screenshot-to-context',
  'polish-bundle',
])

export function reasoningEffortForAction(action: AiActionId): ReasoningEffort {
  return HARDER_AI_ACTIONS.has(action) ? 'medium' : 'low'
}

export interface RunAiActionOptions {
  /** Optional injected AI SDK model for tests (e.g. `MockLanguageModelV4`). */
  model?: LanguageModel
  /** Optional logger shim for inspecting captured `evlog/ai` fields in tests. */
  requestLogger?: RequestLogger
  /** Optional custom `fetch` implementation for provider calls. */
  fetchFn?: typeof fetch
  /** Optional request timeout override in milliseconds. */
  timeoutMs?: number
}

type ProviderCallOptions = {
  prompt: Array<{
    role: string
    content: string | Array<{ type: string, text?: string }>
  }>
  abortSignal?: AbortSignal
  maxOutputTokens?: number
  temperature?: number
}

function createClientRequestLogger(sink?: Record<string, unknown>): RequestLogger {
  const fields: Record<string, unknown> = sink ?? {}
  const logger = {
    set(context: Record<string, unknown>) {
      Object.assign(fields, context)
      return logger
    },
    error(err: Error | string, context?: Record<string, unknown>) {
      fields.error = err instanceof Error ? { name: err.name, message: err.message } : { message: err }
      if (context) Object.assign(fields, context)
      return logger
    },
    info(message: string, context?: Record<string, unknown>) {
      fields.info = message
      if (context) Object.assign(fields, context)
      return logger
    },
    warn(message: string, context?: Record<string, unknown>) {
      fields.warn = message
      if (context) Object.assign(fields, context)
      return logger
    },
    debug(message: string, context?: Record<string, unknown>) {
      fields.debug = message
      if (context) Object.assign(fields, context)
      return logger
    },
    fork() {
      return createClientRequestLogger(fields)
    },
    emit() {
      return { ...fields }
    },
    getContext() {
      return { ...fields }
    },
    audit() {
      return logger
    },
  }
  return logger as unknown as RequestLogger
}

function flattenMessages(prompt: ProviderCallOptions['prompt']): {
  system: string
  messages: Array<{ role: 'user' | 'assistant', content: string }>
} {
  const systemParts: string[] = []
  const messages: Array<{ role: 'user' | 'assistant', content: string }> = []

  for (const part of prompt) {
    const text = typeof part.content === 'string'
      ? part.content
      : part.content
          .filter(item => item.type === 'text' && typeof item.text === 'string')
          .map(item => item.text as string)
          .join('\n')

    if (part.role === 'system') {
      systemParts.push(text)
    }
    else if (part.role === 'assistant') {
      messages.push({ role: 'assistant', content: text })
    }
    else {
      messages.push({ role: 'user', content: text })
    }
  }

  return { system: systemParts.join('\n\n'), messages }
}

function buildUsage(inputTotal?: number, outputTotal?: number) {
  const input = typeof inputTotal === 'number' ? inputTotal : undefined
  const output = typeof outputTotal === 'number' ? outputTotal : undefined
  return {
    inputTokens: {
      total: input,
      noCache: input,
      cacheRead: undefined,
      cacheWrite: undefined,
    },
    outputTokens: {
      total: output,
      text: output,
      reasoning: undefined,
    },
  }
}

function mapFinishReason(raw?: string | null): 'stop' | 'length' | 'content-filter' | 'tool-calls' | 'error' | 'other' {
  switch (raw) {
    case 'stop':
    case 'end_turn':
    case 'stop_sequence':
      return 'stop'
    case 'length':
    case 'max_tokens':
      return 'length'
    case 'content_filter':
      return 'content-filter'
    case 'tool_calls':
    case 'tool_use':
      return 'tool-calls'
    default:
      return 'other'
  }
}

async function readProviderErrorMessage(response: Response): Promise<string> {
  try {
    const data = await response.json() as {
      error?: { message?: string } | string
      message?: string
    }
    const raw = typeof data.error === 'string'
      ? data.error
      : data.error?.message ?? data.message ?? ''
    const clean = raw.replace(/\s+/g, ' ').trim()
    return clean.length > 160 ? `${clean.slice(0, 157)}...` : clean
  }
  catch {
    return ''
  }
}

/**
 * Builds a minimal AI SDK v4-compatible BYOK language model using standard `fetch`,
 * avoiding extra provider SDK packages in the desktop bundle.
 */
export function createByokModel(
  settings: Pick<AppSettings, 'aiProvider' | 'aiApiKey' | 'aiBaseUrl' | 'aiModel'>,
  fetchFn: typeof fetch = fetch,
  reasoningEffort?: ReasoningEffort,
): LanguageModel {
  if (settings.aiProvider === 'disabled') {
    throw new Error('BYOK AI is disabled in Settings.')
  }

  const defaults = AI_PROVIDER_DEFAULTS[settings.aiProvider]
  const baseUrl = (settings.aiBaseUrl.trim() || defaults.baseUrl).replace(/\/+$/, '')
  const modelId = settings.aiModel.trim() || defaults.model
  const apiKey = settings.aiApiKey.trim()

  if (defaults.requiresKey && !apiKey) {
    throw new Error(`Add an API key for ${defaults.label} in Settings.`)
  }

  const isAnthropic = settings.aiProvider === 'anthropic'

  const model = {
    specificationVersion: 'v4' as const,
    provider: `tote-byok-${settings.aiProvider}`,
    modelId,
    supportedUrls: {},
    async doGenerate(options: ProviderCallOptions) {
      const { system, messages } = flattenMessages(options.prompt)

      if (isAnthropic) {
        const response = await fetchFn(`${baseUrl}/messages`, {
          method: 'POST',
          signal: options.abortSignal,
          headers: {
            'content-type': 'application/json',
            'x-api-key': apiKey,
            'anthropic-version': '2023-06-01',
            'anthropic-dangerous-direct-browser-access': 'true',
          },
          body: JSON.stringify({
            model: modelId,
            max_tokens: options.maxOutputTokens ?? 1024,
            ...(system ? { system } : {}),
            ...(typeof options.temperature === 'number' ? { temperature: options.temperature } : {}),
            messages,
          }),
        })

        if (!response.ok) {
          const detail = await readProviderErrorMessage(response)
          throw new Error(detail ? `Anthropic request failed (${response.status}): ${detail}` : `Anthropic request failed (${response.status}).`)
        }

        const data = await response.json() as {
          content?: Array<{ type: string, text?: string }>
          stop_reason?: string
          usage?: { input_tokens?: number, output_tokens?: number }
        }
        const text = (data.content ?? [])
          .filter(block => block.type === 'text' && typeof block.text === 'string')
          .map(block => block.text as string)
          .join('\n')
          .trim()

        return {
          content: [{ type: 'text' as const, text }],
          finishReason: { unified: mapFinishReason(data.stop_reason), raw: data.stop_reason },
          usage: buildUsage(data.usage?.input_tokens, data.usage?.output_tokens),
          warnings: [],
        }
      }

      const headers: Record<string, string> = {
        'content-type': 'application/json',
      }
      if (apiKey) {
        headers.authorization = `Bearer ${apiKey}`
      }

      const openAiMessages = [
        ...(system ? [{ role: 'system' as const, content: system }] : []),
        ...messages,
      ]

      const supportsReasoningEffort = settings.aiProvider === 'google'
        || settings.aiProvider === 'openai'
        || settings.aiProvider === 'openrouter'

      const response = await fetchFn(`${baseUrl}/chat/completions`, {
        method: 'POST',
        signal: options.abortSignal,
        headers,
        body: JSON.stringify({
          model: modelId,
          messages: openAiMessages,
          ...(supportsReasoningEffort && reasoningEffort ? { reasoning_effort: reasoningEffort } : {}),
          ...(typeof options.maxOutputTokens === 'number' ? { max_tokens: options.maxOutputTokens } : {}),
          ...(typeof options.temperature === 'number' ? { temperature: options.temperature } : {}),
        }),
      })

      if (!response.ok) {
        const detail = await readProviderErrorMessage(response)
        throw new Error(detail ? `${defaults.label} request failed (${response.status}): ${detail}` : `${defaults.label} request failed (${response.status}).`)
      }

      const data = await response.json() as {
        choices?: Array<{
          message?: { content?: string | null }
          finish_reason?: string | null
        }>
        usage?: { prompt_tokens?: number, completion_tokens?: number }
      }
      const choice = data.choices?.[0]
      const text = (choice?.message?.content ?? '').trim()

      return {
        content: [{ type: 'text' as const, text }],
        finishReason: {
          unified: mapFinishReason(choice?.finish_reason),
          raw: choice?.finish_reason ?? undefined,
        },
        usage: buildUsage(data.usage?.prompt_tokens, data.usage?.completion_tokens),
        warnings: [],
      }
    },
    async doStream() {
      throw new Error('Streaming is not used by Tote V1 AI actions.')
    },
  }

  return model as unknown as LanguageModel
}

function redactField(value?: string | null): { text: string, count: number } {
  const trimmed = value?.trim() ?? ''
  if (!trimmed) return { text: '', count: 0 }
  const res = redactSecrets(trimmed)
  return { text: res.output, count: res.count }
}

function buildPrompt(action: AiActionId, input: AiActionInput): {
  system: string
  prompt: string
  redactedCount: number
} {
  let redactedCount = 0

  if (action === 'screenshot-to-context') {
    const ocr = redactField(input.ocrText)
    const note = redactField(input.note)
    redactedCount += ocr.count + note.count
    if (!ocr.text && !note.text) {
      throw new Error('Run OCR first or add a note before generating structured context.')
    }
    const parts = [
      'Turn this captured screenshot information into concise structured Markdown for a coding agent.',
      'Include sections for Summary, Key Details or Error, and Next Checks. Do not invent unseen code or facts.',
      input.imagePath && !input.imagePath.startsWith('data:') ? `Image path: ${input.imagePath}` : '',
      ocr.text ? `OCR text:\n${ocr.text}` : '',
      note.text ? `User note:\n${note.text}` : '',
    ].filter(Boolean)

    return {
      system: 'You are a concise technical assistant preparing clipboard context for a developer. Output clean Markdown only.',
      prompt: parts.join('\n\n'),
      redactedCount,
    }
  }

  if (action === 'polish-bundle') {
    const bundle = redactField(input.bundleMarkdown ?? input.text)
    redactedCount += bundle.count
    if (!bundle.text) {
      throw new Error('Compile a Context Bundle before polishing it.')
    }
    return {
      system: 'You are a concise technical editor. Tighten and organize this Markdown context bundle without removing code, errors, or redaction placeholders.',
      prompt: `Polish this Context Bundle for clarity and readability while preserving all facts and redacted placeholders:\n\n${bundle.text}`,
      redactedCount,
    }
  }

  const text = redactField(input.text)
  redactedCount += text.count
  if (!text.text) {
    throw new Error('No text provided for AI transform.')
  }

  if (action === 'summarize-clip') {
    return {
      system: 'You summarize and explain clipboard text in plain language. Start with a 1-sentence takeaway, then short plain-language key points using light Markdown formatting (bold labels and inline code where helpful) so it is simple and easy to scan. Preserve key facts, code identifiers, and redaction placeholders.',
      prompt: text.text,
      redactedCount,
    }
  }

  if (action === 'format-agent-prompt') {
    return {
      system: 'You turn rough notes into a clear prompt for a coding agent. Structure it with Goal (what to do or fix) and Details (concrete facts, paths, or code from the clip). Only add optional sections like Error/Logs or Done when if the clip actually contains them. Never invent facts or empty headings. Preserve code snippets, errors, and redaction placeholders. Output clean Markdown only.',
      prompt: text.text,
      redactedCount,
    }
  }

  if (action === 'explain-error') {
    return {
      system: 'You explain software errors and logs in plain language. State the likely root cause and the most probable fix concisely. Preserve code identifiers and redaction placeholders.',
      prompt: text.text,
      redactedCount,
    }
  }

  if (action === 'translate-clip') {
    return {
      system: 'You translate between English and neutral Latin American Spanish. If the input is mainly English, translate it to Spanish; if mainly Spanish, translate it to English. Keep code blocks, inline code, URLs, and redaction placeholders unchanged. Output only the translation.',
      prompt: text.text,
      redactedCount,
    }
  }

  return {
    system: 'You clean up pasted developer notes and text. Fix broken whitespace, typos, and formatting while preserving meaning, code, and redaction placeholders. Output only the cleaned text.',
    prompt: text.text,
    redactedCount,
  }
}

/**
 * Runs one of Tote's strictly opt-in BYOK AI actions using AI SDK `generateText`
 * and `evlog/ai` telemetry with `prompt: false`, `output: false`, and `toolInputs: false`.
 *
 * Always import this module dynamically so `ai` and `evlog/ai` stay out of the initial bundle.
 */
export async function runAiAction(
  action: AiActionId,
  input: AiActionInput,
  settings: AppSettings,
  options: RunAiActionOptions = {},
): Promise<AiActionResult> {
  if (!options.model && !isAiConfigured(settings)) {
    throw new Error('Configure a BYOK AI provider in Settings to use AI actions.')
  }

  const startedAt = nowMs()
  const { system, prompt, redactedCount } = buildPrompt(action, input)
  const effort = reasoningEffortForAction(action)
  const timeoutMs = options.timeoutMs ?? AI_REQUEST_TIMEOUT_MS
  const provider = settings.aiProvider === 'disabled' ? 'custom-mock' : settings.aiProvider
  const modelName = settings.aiModel.trim()
    || (settings.aiProvider !== 'disabled' ? AI_PROVIDER_DEFAULTS[settings.aiProvider].model : 'mock')

  const baseModel = options.model ?? createByokModel(settings, options.fetchFn, effort)

  try {
    const [{ generateText }, { createToteAILogger, createToteAITelemetry }] = await Promise.all([
      import('ai'),
      import('~/utils/aiLogger'),
    ])

    const reqLog = options.requestLogger ?? createClientRequestLogger()
    const aiLog = createToteAILogger(reqLog, {
      prompt: false,
      output: false,
      toolInputs: false,
    })

    const wrappedModel = aiLog.wrap(baseModel as Parameters<typeof aiLog.wrap>[0])

    const response = await generateText({
      model: wrappedModel,
      system,
      prompt,
      temperature: 0.2,
      maxOutputTokens: 2048,
      maxRetries: 0,
      abortSignal: AbortSignal.timeout(timeoutMs),
      telemetry: {
        integrations: [
          createToteAITelemetry(aiLog, {
            prompt: false,
            output: false,
            toolInputs: false,
          }),
        ],
      },
    })

    const durationMs = elapsedMs(startedAt)
    const metadata = (aiLog.getMetadata() ?? {}) as unknown as Record<string, unknown>
    const estimatedCost = aiLog.getEstimatedCost() ?? null

    logClientEvent('ai.action', {
      ai: {
        action,
        effort,
        provider,
        model: modelName,
        redactedCount,
        estimatedCost,
        metadata,
      },
      durationMs,
    })

    return {
      output: response.text.trim(),
      action,
      provider,
      model: modelName,
      redactedCount,
      durationMs,
      metadata,
      estimatedCost,
    }
  }
  catch (err) {
    const isTimeout = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')
    const finalErr = isTimeout
      ? new Error(`AI request timed out after ${Math.round(timeoutMs / 1000)}s. Try again or pick a faster model.`)
      : err
    logClientError('ai.action', finalErr, {
      ai: { action, effort, provider, model: modelName, redactedCount },
      durationMs: elapsedMs(startedAt),
    })
    throw finalErr
  }
}
