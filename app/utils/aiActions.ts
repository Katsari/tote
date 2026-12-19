import type { LanguageModel } from 'ai'
import type { RequestLogger } from 'evlog'
import type { AiActionId, AiReasoningEffort, AppSettings } from '~/types/tote'
import {
  AI_PROVIDER_DEFAULTS,
  DEFAULT_AI_EFFORT_COMPLEX,
  DEFAULT_AI_EFFORT_QUICK,
  isAiConfigured,
  normalizeReasoningEffort,
  resolveProviderBaseUrl,
} from '~/utils/aiConfig'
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

export const AI_REQUEST_TIMEOUT_MS = 25_000

const COMPLEX_AI_ACTIONS = new Set<AiActionId>([
  'explain-error',
  'format-agent-prompt',
  'screenshot-to-context',
  'polish-bundle',
])

export function reasoningEffortForAction(
  action: AiActionId,
  settings?: Partial<Pick<AppSettings, 'aiEffortQuick' | 'aiEffortComplex'>>,
): AiReasoningEffort {
  if (COMPLEX_AI_ACTIONS.has(action)) {
    return normalizeReasoningEffort(settings?.aiEffortComplex, DEFAULT_AI_EFFORT_COMPLEX)
  }
  return normalizeReasoningEffort(settings?.aiEffortQuick, DEFAULT_AI_EFFORT_QUICK)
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

/**
 * Lazily instantiates an official Vercel AI SDK provider model for the selected BYOK provider.
 * Each provider package is dynamically imported on demand so unused providers stay out of memory.
 */
export async function createByokModel(
  settings: Pick<AppSettings, 'aiProvider' | 'aiApiKey' | 'aiBaseUrl' | 'aiModel'>,
  fetchFn?: typeof fetch,
): Promise<LanguageModel> {
  if (settings.aiProvider === 'disabled') {
    throw new Error('BYOK AI is disabled in Settings.')
  }

  const defaults = AI_PROVIDER_DEFAULTS[settings.aiProvider]
  const baseURL = resolveProviderBaseUrl(settings.aiProvider, settings.aiBaseUrl)
  const modelId = settings.aiModel.trim() || defaults.model
  const apiKey = settings.aiApiKey.trim()

  if (defaults.requiresKey && !apiKey) {
    throw new Error(`Add an API key for ${defaults.label} in Settings.`)
  }

  switch (settings.aiProvider) {
    case 'google': {
      const { createGoogle } = await import('@ai-sdk/google')
      return createGoogle({ apiKey, baseURL, fetch: fetchFn })(modelId)
    }
    case 'openai': {
      const { createOpenAI } = await import('@ai-sdk/openai')
      return createOpenAI({ apiKey, baseURL, fetch: fetchFn })(modelId)
    }
    case 'anthropic': {
      const { createAnthropic } = await import('@ai-sdk/anthropic')
      return createAnthropic({
        apiKey,
        baseURL,
        headers: { 'anthropic-dangerous-direct-browser-access': 'true' },
        fetch: fetchFn,
      })(modelId)
    }
    case 'openrouter':
    case 'ollama': {
      const { createOpenAICompatible } = await import('@ai-sdk/openai-compatible')
      return createOpenAICompatible({
        name: settings.aiProvider,
        baseURL,
        ...(apiKey ? { apiKey } : {}),
        fetch: fetchFn,
      })(modelId)
    }
  }
}

function redactField(value?: string | null): { text: string, count: number } {
  const trimmed = value?.trim() ?? ''
  if (!trimmed) return { text: '', count: 0 }
  const res = redactSecrets(trimmed)
  return { text: res.output, count: res.count }
}

const TEXT_ACTION_SYSTEM_PROMPTS: Record<
  Exclude<AiActionId, 'screenshot-to-context' | 'polish-bundle'>,
  string
> = {
  'cleanup-text': 'Clean up this clipboard text without changing its meaning, tone, or language. Fix broken wraps, spacing, OCR noise, and typos while keeping code, indentation, URLs, and redaction placeholders intact. Output only the text, ready to paste.',
  'summarize-clip': 'Summarize and explain this clipboard text in plain language, matching the input\'s language. Scale the length and format to fit the content so it reads cleanly in a scratchpad. Keep key facts, identifiers, and redaction placeholders.',
  'format-agent-prompt': 'Rewrite this clipboard text as a clear prompt ready to paste into an AI agent. Match its language and let the task dictate the structure. Keep code, paths, errors, and redaction placeholders exact. Flag missing essentials as open questions.',
  'explain-error': 'Explain this error or log from the clipboard in plain language (matching any prose language). Adapt the format to the input, separate real failures from noise, and suggest likely fixes or checks. Preserve exact identifiers and redaction placeholders; note missing context.',
  'translate-clip': 'Translate this clipboard text naturally: English to neutral Latin American Spanish, or Spanish (and other languages) to English. Preserve tone, formatting, code, keys, flags, URLs, paths, numbers, and redaction placeholders. Output only the translation, ready to paste.',
}

function buildPrompt(action: AiActionId, input: AiActionInput): {
  system: string
  prompt: string
  redactedCount: number
} {
  if (action === 'screenshot-to-context') {
    const ocr = redactField(input.ocrText)
    const note = redactField(input.note)
    if (!ocr.text && !note.text) {
      throw new Error('Run OCR first or add a note before generating structured context.')
    }
    const parts = [
      'Organize this OCR text (no image attached) into clean Markdown in the same language. Match the structure to what it shows. Keep readable values, paths, errors, and redaction placeholders exact, and briefly flag unclear fragments instead of guessing.',
      input.imagePath && !input.imagePath.startsWith('data:') ? `Image path: ${input.imagePath}` : '',
      ocr.text ? `OCR text:\n${ocr.text}` : '',
      note.text ? `User note:\n${note.text}` : '',
    ].filter(Boolean)

    return {
      system: 'Turn screenshot OCR text into clean Markdown context for a clipboard or scratchpad.',
      prompt: parts.join('\n\n'),
      redactedCount: ocr.count + note.count,
    }
  }

  if (action === 'polish-bundle') {
    const bundle = redactField(input.bundleMarkdown ?? input.text)
    if (!bundle.text) {
      throw new Error('Compile a Context Bundle before polishing it.')
    }
    return {
      system: 'Edit Markdown context bundles for clarity while keeping source evidence verbatim. Output Markdown only.',
      prompt: `Polish this clipboard Context Bundle in its original language so it reads clearly when pasted into a doc or agent. Tighten redundant prose and broken formatting, keeping code, logs, errors, quotes, paths, and redaction placeholders untouched.\n\n${bundle.text}`,
      redactedCount: bundle.count,
    }
  }

  const text = redactField(input.text)
  if (!text.text) {
    throw new Error('No text provided for AI transform.')
  }

  return {
    system: TEXT_ACTION_SYSTEM_PROMPTS[action],
    prompt: text.text,
    redactedCount: text.count,
  }
}

function extractApiErrorMessage(err: Record<string, unknown>): string {
  const fromObj = (value: unknown): string => {
    if (!value || typeof value !== 'object') return ''
    const rec = value as Record<string, unknown>
    if (typeof rec.error === 'string' && rec.error.trim()) return rec.error
    if (rec.error && typeof rec.error === 'object') {
      const nested = (rec.error as Record<string, unknown>).message
      if (typeof nested === 'string' && nested.trim()) return nested
    }
    if (typeof rec.message === 'string' && rec.message.trim()) return rec.message
    return ''
  }

  const fromData = fromObj(err.data)
  if (fromData) return fromData

  if (typeof err.responseBody === 'string' && err.responseBody.trim()) {
    try {
      const parsed = fromObj(JSON.parse(err.responseBody))
      if (parsed) return parsed
    } catch {
      return err.responseBody
    }
  }

  return err instanceof Error ? err.message : ''
}

function formatAiError(err: unknown, providerLabel: string, timeoutMs: number): Error {
  if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
    return new Error(`AI request timed out after ${Math.round(timeoutMs / 1000)}s. Try again or pick a faster model.`)
  }
  if (err && typeof err === 'object' && 'statusCode' in err) {
    const rec = err as Record<string, unknown>
    const status = rec.statusCode
    const clean = extractApiErrorMessage(rec).replace(/\s+/g, ' ').trim()
    const summary = clean.length > 180 ? `${clean.slice(0, 177)}...` : clean
    if (typeof status === 'number') {
      return new Error(summary ? `${providerLabel} request failed (${status}): ${summary}` : `${providerLabel} request failed (${status}).`)
    }
  }
  return err instanceof Error ? err : new Error(String(err))
}

/**
 * Runs one of Tote's strictly opt-in BYOK AI actions using Vercel AI SDK `generateText`
 * and `evlog/ai` telemetry with `prompt: false`, `output: false`, and `toolInputs: false`.
 *
 * Always import this module dynamically so `ai`, `@ai-sdk/*`, and `evlog/ai` stay out of the initial bundle.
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
  const effort = reasoningEffortForAction(action, settings)
  const timeoutMs = options.timeoutMs ?? AI_REQUEST_TIMEOUT_MS
  const provider = settings.aiProvider === 'disabled' ? 'custom-mock' : settings.aiProvider
  const providerLabel = settings.aiProvider === 'disabled'
    ? 'AI'
    : AI_PROVIDER_DEFAULTS[settings.aiProvider].label
  const modelName = settings.aiModel.trim()
    || (settings.aiProvider !== 'disabled' ? AI_PROVIDER_DEFAULTS[settings.aiProvider].model : 'mock')

  try {
    const [baseModel, { generateText }, { createToteAILogger, createToteAITelemetry }] = await Promise.all([
      options.model ? Promise.resolve(options.model) : createByokModel(settings, options.fetchFn),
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
      reasoning: effort,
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
    const providerMeta = response.providerMetadata as Record<string, Record<string, unknown>> | undefined
    const providerCostUsd = typeof (providerMeta?.openrouter?.usage as Record<string, unknown> | undefined)?.cost === 'number'
      ? (providerMeta?.openrouter?.usage as { cost: number }).cost
      : (typeof metadata.costUsd === 'number' ? metadata.costUsd : null)
    const estimatedCost = providerCostUsd ?? aiLog.getEstimatedCost() ?? null

    logClientEvent('ai.action', {
      ai: {
        action,
        effort,
        provider,
        model: modelName,
        redactedCount,
        ...(providerCostUsd !== null ? { costUsd: providerCostUsd } : {}),
        ...(estimatedCost !== null ? { estimatedCost } : {}),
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
    const finalErr = formatAiError(err, providerLabel, timeoutMs)
    logClientError('ai.action', finalErr, {
      ai: { action, effort, provider, model: modelName, redactedCount },
      durationMs: elapsedMs(startedAt),
    })
    throw finalErr
  }
}
