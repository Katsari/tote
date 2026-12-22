import type { AiActionId, AiProvider, AiReasoningEffort, AppSettings } from '~/types/tote'

export interface AiProviderDefaults {
  label: string
  baseUrl: string
  model: string
  requiresKey: boolean
}

export interface AiClipTransformDefinition {
  id: Extract<
    AiActionId,
    'cleanup-text' | 'summarize-clip' | 'format-agent-prompt' | 'explain-error' | 'translate-clip'
  >
  label: string
  description: string
  icon: string
}

export const AI_CLIP_TRANSFORMS: readonly AiClipTransformDefinition[] = [
  {
    id: 'cleanup-text',
    label: 'Clean up text',
    description: 'Fix formatting, wraps, and typos',
    icon: 'i-coolicons-sparkles-round',
  },
  {
    id: 'summarize-clip',
    label: 'Summarize & explain plainly',
    description: 'Plain summary with clean formatting',
    icon: 'i-coolicons-list-unordered-round',
  },
  {
    id: 'format-agent-prompt',
    label: 'Format as AI prompt',
    description: 'Turn notes into a clear prompt',
    icon: 'i-coolicons-agent-round',
  },
  {
    id: 'explain-error',
    label: 'Explain error or log',
    description: 'Plain explanation and likely fixes',
    icon: 'i-coolicons-bug-round',
  },
  {
    id: 'translate-clip',
    label: 'Translate text',
    description: 'Translate using your target language',
    icon: 'i-coolicons-translate-round',
  },
] as const

export const COMPLEX_AI_ACTIONS = new Set<AiActionId>([
  'explain-error',
  'format-agent-prompt',
  'screenshot-to-context',
  'polish-bundle',
])

export const DEFAULT_GLOBAL_SHORTCUT = 'Super+Alt+V'
export const DEFAULT_HISTORY_LIMIT = 1000
export const DEFAULT_AI_EFFORT_QUICK: AiReasoningEffort = 'low'
export const DEFAULT_AI_EFFORT_COMPLEX: AiReasoningEffort = 'medium'
export const DEFAULT_AI_TRANSLATE_TARGET = 'Spanish'

export const AI_TRANSLATE_LANGUAGES = [
  'Spanish',
  'English',
  'French',
  'German',
  'Portuguese',
  'Japanese',
  'Chinese',
  'Korean',
  'Italian',
] as const

export const AI_REASONING_EFFORTS: readonly AiReasoningEffort[] = [
  'provider-default',
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
] as const

const VALID_EFFORTS = new Set<string>(AI_REASONING_EFFORTS)

export function normalizeReasoningEffort(
  value: string | null | undefined,
  fallback: AiReasoningEffort,
): AiReasoningEffort {
  const normalized = value?.trim().toLowerCase() ?? ''
  return VALID_EFFORTS.has(normalized) ? (normalized as AiReasoningEffort) : fallback
}

export const GLOBAL_SHORTCUT_PRESETS = [
  'Super+Alt+V',
  'Alt+Shift+V',
  'Ctrl+Alt+V',
  'Super+Shift+V',
] as const

export const DEFAULT_APP_SETTINGS: AppSettings = {
  aiProvider: 'disabled',
  aiApiKey: '',
  aiBaseUrl: '',
  aiModel: '',
  aiModelQuick: '',
  aiModelComplex: '',
  aiEffortQuick: DEFAULT_AI_EFFORT_QUICK,
  aiEffortComplex: DEFAULT_AI_EFFORT_COMPLEX,
  aiTranslateTarget: DEFAULT_AI_TRANSLATE_TARGET,
  aiVisionEnabled: false,
  aiCustomActions: [],
  ignoredApps: '',
  mcpAllowReadLatest: false,
  globalShortcut: DEFAULT_GLOBAL_SHORTCUT,
  historyLimit: DEFAULT_HISTORY_LIMIT,
  clickToCopy: false,
  clipSortOrder: 'pinned-first',
  showShortcutBar: true,
  autostart: true,
  openAtCursor: true,
}

const ERROR_LOG_RE = /\b(error|exception|traceback|panic|failed|stack trace|errno|unhandled|segfault|fatal)\b|^\s+at\s+\S+\s*\(/im

/**
 * Resolves the model ID for an AI action using fast/smart overrides first,
 * then the base `aiModel` setting, then the provider default.
 */
export function resolveModelForAction(
  action: AiActionId,
  settings: Partial<Pick<AppSettings, 'aiProvider' | 'aiModel' | 'aiModelQuick' | 'aiModelComplex'>>,
): string {
  const override = COMPLEX_AI_ACTIONS.has(action)
    ? settings.aiModelComplex?.trim()
    : settings.aiModelQuick?.trim()
  if (override) return override
  const base = settings.aiModel?.trim()
  if (base) return base
  if (settings.aiProvider && settings.aiProvider !== 'disabled') {
    return AI_PROVIDER_DEFAULTS[settings.aiProvider].model
  }
  return 'mock'
}

/**
 * Orders built-in AI clip actions so the most relevant action for the clip content
 * appears first in the transform palette.
 */
export function suggestAiActionOrder(
  content: string,
): readonly AiClipTransformDefinition[] {
  const trimmed = content.trim()
  let preferredId: AiClipTransformDefinition['id'] | null = null
  if (ERROR_LOG_RE.test(trimmed)) {
    preferredId = 'explain-error'
  }
  else if (trimmed.length > 600) {
    preferredId = 'summarize-clip'
  }
  if (!preferredId) return AI_CLIP_TRANSFORMS
  const first = AI_CLIP_TRANSFORMS.find(a => a.id === preferredId)
  if (!first) return AI_CLIP_TRANSFORMS
  return [first, ...AI_CLIP_TRANSFORMS.filter(a => a.id !== preferredId)]
}

export const AI_PROVIDER_DEFAULTS: Record<Exclude<AiProvider, 'disabled'>, AiProviderDefaults> = {
  openai: {
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-6.1-terra',
    requiresKey: true,
  },
  anthropic: {
    label: 'Anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    model: 'claude-haiku-5-5',
    requiresKey: true,
  },
  google: {
    label: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    model: 'gemini-4-neon',
    requiresKey: true,
  },
  openrouter: {
    label: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    model: 'google/gemini-4-neon',
    requiresKey: true,
  },
  ollama: {
    label: 'Ollama (local)',
    baseUrl: 'http://127.0.0.1:11434/v1',
    model: 'qwen3',
    requiresKey: false,
  },
}

const LEGACY_GOOGLE_OPENAI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/openai'

const KNOWN_DEFAULT_BASE_URLS = new Set([
  ...Object.values(AI_PROVIDER_DEFAULTS).map(d => d.baseUrl),
  LEGACY_GOOGLE_OPENAI_BASE_URL,
])
const KNOWN_DEFAULT_MODELS = new Set(Object.values(AI_PROVIDER_DEFAULTS).map(d => d.model))

/** Resolves provider base URL, upgrading the legacy Google OpenAI-compat URL to v1beta. */
export function resolveProviderBaseUrl(
  provider: Exclude<AiProvider, 'disabled'>,
  savedBaseUrl?: string | null,
): string {
  const trimmed = (savedBaseUrl ?? '').trim().replace(/\/+$/, '')
  if (!trimmed) return AI_PROVIDER_DEFAULTS[provider].baseUrl
  if (provider === 'google' && trimmed === LEGACY_GOOGLE_OPENAI_BASE_URL) {
    return AI_PROVIDER_DEFAULTS.google.baseUrl
  }
  return trimmed
}

/** Updates default fields when switching providers while keeping custom overrides. */
export function resolveProviderChange(
  current: Pick<AppSettings, 'aiBaseUrl' | 'aiModel'>,
  nextProvider: AiProvider,
): Pick<AppSettings, 'aiProvider' | 'aiBaseUrl' | 'aiModel'> {
  if (nextProvider === 'disabled') {
    return {
      aiProvider: 'disabled',
      aiBaseUrl: current.aiBaseUrl,
      aiModel: current.aiModel,
    }
  }
  const defaults = AI_PROVIDER_DEFAULTS[nextProvider]
  const trimmedUrl = current.aiBaseUrl.trim()
  const trimmedModel = current.aiModel.trim()
  return {
    aiProvider: nextProvider,
    aiBaseUrl: !trimmedUrl || KNOWN_DEFAULT_BASE_URLS.has(trimmedUrl) ? defaults.baseUrl : current.aiBaseUrl,
    aiModel: !trimmedModel || KNOWN_DEFAULT_MODELS.has(trimmedModel) ? defaults.model : current.aiModel,
  }
}

/**
 * Keeps provider BYOK availability checks out of `aiActions.ts` so `ai` and
 * `evlog/ai` stay out of the initial bundle.
 */
export function isAiConfigured(settings: Pick<AppSettings, 'aiProvider' | 'aiApiKey'>): boolean {
  if (settings.aiProvider === 'disabled') return false
  const defaults = AI_PROVIDER_DEFAULTS[settings.aiProvider]
  if (!defaults) return false
  if (!defaults.requiresKey) return true
  return settings.aiApiKey.trim().length > 0
}
