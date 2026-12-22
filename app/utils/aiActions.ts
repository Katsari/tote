import type { LanguageModel, ModelMessage } from 'ai'
import type { RequestLogger } from 'evlog'
import type { AiActionId, AiReasoningEffort, AppSettings } from '~/types/tote'
import {
  AI_PROVIDER_DEFAULTS,
  COMPLEX_AI_ACTIONS,
  DEFAULT_AI_EFFORT_COMPLEX,
  DEFAULT_AI_EFFORT_QUICK,
  DEFAULT_AI_TRANSLATE_TARGET,
  isAiConfigured,
  normalizeReasoningEffort,
  resolveModelForAction,
  resolveProviderBaseUrl,
} from '~/utils/aiConfig'
import { elapsedMs, logClientError, logClientEvent, nowMs } from '~/utils/logger'
import { redactSecrets } from '~/utils/transforms'

export interface AiActionInput {
  text?: string
  ocrText?: string
  imagePath?: string | null
  imageBytes?: Uint8Array | null
  imageMimeType?: string
  note?: string
  bundleMarkdown?: string
  customPrompt?: string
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

export interface AiConnectionTestResult {
  ok: true
  provider: string
  model: string
  latencyMs: number
}

export const AI_REQUEST_TIMEOUT_MS = 25_000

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
  /** Optional external abort signal for user-initiated cancellation. */
  signal?: AbortSignal
  /** Optional streaming callback invoked with accumulated text as chunks arrive. */
  onChunk?: (accumulatedText: string) => void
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

/** Dynamically imports and creates the selected BYOK AI SDK provider model. */
export async function createByokModel(
  settings: Pick<AppSettings, 'aiProvider' | 'aiApiKey' | 'aiBaseUrl' | 'aiModel'>,
  fetchFn?: typeof fetch,
  modelOverride?: string,
): Promise<LanguageModel> {
  if (settings.aiProvider === 'disabled') {
    throw new Error('BYOK AI is disabled in Settings.')
  }

  const defaults = AI_PROVIDER_DEFAULTS[settings.aiProvider]
  const baseURL = resolveProviderBaseUrl(settings.aiProvider, settings.aiBaseUrl)
  const modelId = (modelOverride ?? settings.aiModel).trim() || defaults.model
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
  Exclude<AiActionId, 'screenshot-to-context' | 'polish-bundle' | 'translate-clip' | 'custom-prompt'>,
  string
> = {
  'cleanup-text': 'Clean up this clipboard text without changing its meaning, tone, or language. Fix broken wraps, spacing, OCR noise, and typos while keeping code, indentation, URLs, and redaction placeholders intact. Output only the text, ready to paste.',
  'summarize-clip': 'Summarize and explain this clipboard text in plain language, matching the input\'s language. Scale the length and format to fit the content so it reads cleanly in a scratchpad. Keep key facts, identifiers, and redaction placeholders.',
  'format-agent-prompt': 'Rewrite this clipboard text as a clear prompt ready to paste into an AI agent. Match its language and let the task dictate the structure. Keep code, paths, errors, and redaction placeholders exact. Output only the prompt, ready to paste.',
  'explain-error': 'Explain this error or log from the clipboard in plain language (matching any prose language). Adapt the format to the input, separate real failures from noise, and suggest likely fixes or checks. Preserve exact identifiers and redaction placeholders.',
}

interface BuiltPrompt {
  system: string
  prompt?: string
  messages?: ModelMessage[]
  redactedCount: number
}

function buildTranslateSystemPrompt(targetLanguage?: string): string {
  const target = targetLanguage?.trim() || DEFAULT_AI_TRANSLATE_TARGET
  if (target.toLowerCase() === 'english') {
    return 'Translate this clipboard text naturally into English. Preserve tone, formatting, code, keys, flags, URLs, paths, numbers, and redaction placeholders. Output only the translation, ready to paste.'
  }
  return `Translate this clipboard text naturally: if it is in ${target}, translate to English; otherwise translate to ${target}. Preserve tone, formatting, code, keys, flags, URLs, paths, numbers, and redaction placeholders. Output only the translation, ready to paste.`
}

function buildPrompt(
  action: AiActionId,
  input: AiActionInput,
  settings?: Partial<Pick<AppSettings, 'aiTranslateTarget'>>,
): BuiltPrompt {
  if (action === 'screenshot-to-context') {
    const ocr = redactField(input.ocrText)
    const note = redactField(input.note)
    const hasImage = Boolean(input.imageBytes && input.imageBytes.byteLength > 0)
    if (!ocr.text && !note.text && !hasImage) {
      throw new Error('Run OCR first, add a note, or enable vision in Settings before generating context.')
    }
    const parts = [
      hasImage
        ? 'Organize this screenshot and its OCR text into clean Markdown in the same language. Match the structure to what it shows. Keep readable values, paths, errors, and redaction placeholders exact.'
        : 'Organize this OCR text (no image attached) into clean Markdown in the same language. Match the structure to what it shows. Keep readable values, paths, errors, and redaction placeholders exact, and briefly flag unclear fragments instead of guessing.',
      input.imagePath && !input.imagePath.startsWith('data:') ? `Image path: ${input.imagePath}` : '',
      ocr.text ? `OCR text:\n${ocr.text}` : '',
      note.text ? `User note:\n${note.text}` : '',
    ].filter(Boolean)

    const textPrompt = parts.join('\n\n')
    const system = hasImage
      ? 'Turn screenshots and OCR text into clean Markdown context for a clipboard or scratchpad.'
      : 'Turn screenshot OCR text into clean Markdown context for a clipboard or scratchpad.'

    if (hasImage && input.imageBytes) {
      return {
        system,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: textPrompt },
              {
                type: 'file',
                data: input.imageBytes,
                mediaType: input.imageMimeType ?? 'image/png',
              },
            ],
          },
        ],
        redactedCount: ocr.count + note.count,
      }
    }

    return {
      system,
      prompt: textPrompt,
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

  if (action === 'custom-prompt') {
    const instruction = redactField(input.customPrompt)
    if (!instruction.text) {
      throw new Error('Enter an instruction before running a custom AI action.')
    }
    return {
      system: 'Follow the user instruction on the clipboard text. Preserve code, identifiers, and redaction placeholders unless asked to change them. Output only the result, ready to paste.',
      prompt: `Instruction:\n${instruction.text}\n\nClipboard text:\n${text.text}`,
      redactedCount: text.count + instruction.count,
    }
  }

  if (action === 'translate-clip') {
    return {
      system: buildTranslateSystemPrompt(settings?.aiTranslateTarget),
      prompt: text.text,
      redactedCount: text.count,
    }
  }

  return {
    system: TEXT_ACTION_SYSTEM_PROMPTS[action],
    prompt: text.text,
    redactedCount: text.count,
  }
}

function combineAbortSignals(timeoutMs: number, externalSignal?: AbortSignal): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs)
  if (!externalSignal) return timeoutSignal
  if (typeof AbortSignal.any === 'function') {
    return AbortSignal.any([timeoutSignal, externalSignal])
  }
  const controller = new AbortController()
  const abort = () => controller.abort(externalSignal.aborted ? externalSignal.reason : timeoutSignal.reason)
  if (externalSignal.aborted || timeoutSignal.aborted) {
    abort()
  }
  else {
    externalSignal.addEventListener('abort', abort, { once: true })
    timeoutSignal.addEventListener('abort', abort, { once: true })
  }
  return controller.signal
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

function formatAiError(
  err: unknown,
  providerLabel: string,
  timeoutMs: number,
  userCancelled: boolean,
): Error {
  if (userCancelled) {
    return new Error('AI request cancelled.')
  }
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

function resolveCostEstimate(
  providerMeta: Record<string, Record<string, unknown>> | undefined,
  metadata: Record<string, unknown>,
  fallbackCost: number | null | undefined,
): { providerCostUsd: number | null, estimatedCost: number | null } {
  const openrouterUsage = providerMeta?.openrouter?.usage as Record<string, unknown> | undefined
  const providerCostUsd = typeof openrouterUsage?.cost === 'number'
    ? openrouterUsage.cost
    : (typeof metadata.costUsd === 'number' ? metadata.costUsd : null)
  return {
    providerCostUsd,
    estimatedCost: providerCostUsd ?? fallbackCost ?? null,
  }
}

/**
 * Runs an opt-in BYOK AI action with `prompt`, `output`, and `toolInputs`
 * logging disabled. Uses `streamText` when `options.onChunk` is provided and
 * `generateText` otherwise.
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
  const built = buildPrompt(action, input, settings)
  const effort = reasoningEffortForAction(action, settings)
  const timeoutMs = options.timeoutMs ?? AI_REQUEST_TIMEOUT_MS
  const provider = settings.aiProvider === 'disabled' ? 'custom-mock' : settings.aiProvider
  const providerLabel = settings.aiProvider === 'disabled'
    ? 'AI'
    : AI_PROVIDER_DEFAULTS[settings.aiProvider].label
  const modelName = resolveModelForAction(action, settings)

  try {
    const [baseModel, aiMod, { createToteAILogger, createToteAITelemetry }] = await Promise.all([
      options.model ? Promise.resolve(options.model) : createByokModel(settings, options.fetchFn, modelName),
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
    const abortSignal = combineAbortSignals(timeoutMs, options.signal)
    const promptPayload = built.messages
      ? { messages: built.messages }
      : { prompt: built.prompt ?? '' }
    const commonArgs = {
      model: wrappedModel,
      system: built.system,
      ...promptPayload,
      reasoning: effort,
      maxRetries: 0,
      abortSignal,
      telemetry: {
        integrations: [
          createToteAITelemetry(aiLog, {
            prompt: false,
            output: false,
            toolInputs: false,
          }),
        ],
      },
    }

    let rawText = ''
    let providerMeta: Record<string, Record<string, unknown>> | undefined

    if (options.onChunk) {
      const stream = aiMod.streamText(commonArgs)
      for await (const delta of stream.textStream) {
        rawText += delta
        options.onChunk(rawText)
      }
      providerMeta = (await stream.providerMetadata) as Record<string, Record<string, unknown>> | undefined
    }
    else {
      const response = await aiMod.generateText(commonArgs)
      rawText = response.text
      providerMeta = response.providerMetadata as Record<string, Record<string, unknown>> | undefined
    }

    const durationMs = elapsedMs(startedAt)
    const metadata = (aiLog.getMetadata() ?? {}) as unknown as Record<string, unknown>
    const { providerCostUsd, estimatedCost } = resolveCostEstimate(
      providerMeta,
      metadata,
      aiLog.getEstimatedCost(),
    )

    logClientEvent('ai.action', {
      ai: {
        action,
        effort,
        provider,
        model: modelName,
        redactedCount: built.redactedCount,
        ...(providerCostUsd !== null ? { costUsd: providerCostUsd } : {}),
        ...(estimatedCost !== null ? { estimatedCost } : {}),
        metadata,
      },
      durationMs,
    })

    return {
      output: rawText.trim(),
      action,
      provider,
      model: modelName,
      redactedCount: built.redactedCount,
      durationMs,
      metadata,
      estimatedCost,
    }
  }
  catch (err) {
    const finalErr = formatAiError(err, providerLabel, timeoutMs, Boolean(options.signal?.aborted))
    logClientError('ai.action', finalErr, {
      ai: { action, effort, provider, model: modelName, redactedCount: built.redactedCount },
      durationMs: elapsedMs(startedAt),
    })
    throw finalErr
  }
}

/**
 * Sends a minimal probe request to verify the configured provider, API key,
 * base URL, and model respond without errors.
 */
export async function testAiConnection(
  settings: AppSettings,
  options: Pick<RunAiActionOptions, 'model' | 'fetchFn' | 'timeoutMs' | 'signal'> = {},
): Promise<AiConnectionTestResult> {
  if (!options.model && !isAiConfigured(settings)) {
    throw new Error('Select a provider and add an API key before testing.')
  }
  const startedAt = nowMs()
  const timeoutMs = options.timeoutMs ?? 12_000
  const provider = settings.aiProvider === 'disabled' ? 'custom-mock' : settings.aiProvider
  const providerLabel = settings.aiProvider === 'disabled'
    ? 'AI'
    : AI_PROVIDER_DEFAULTS[settings.aiProvider].label
  const modelName = resolveModelForAction('cleanup-text', settings)

  try {
    const [model, { generateText }] = await Promise.all([
      options.model ? Promise.resolve(options.model) : createByokModel(settings, options.fetchFn, modelName),
      import('ai'),
    ])
    await generateText({
      model,
      prompt: 'Reply with OK.',
      maxOutputTokens: 8,
      maxRetries: 0,
      abortSignal: combineAbortSignals(timeoutMs, options.signal),
    })
    return {
      ok: true,
      provider,
      model: modelName,
      latencyMs: elapsedMs(startedAt),
    }
  }
  catch (err) {
    throw formatAiError(err, providerLabel, timeoutMs, Boolean(options.signal?.aborted))
  }
}
