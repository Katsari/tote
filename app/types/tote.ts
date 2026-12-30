export type ClipKind = 'text' | 'code' | 'image' | 'link' | 'color' | 'file'
export type SettingsSection = 'general' | 'clipboard' | 'rules' | 'ai' | 'backup' | 'about'

export interface Clip {
  id: string
  kind: ClipKind
  content: string
  preview: string
  language: string | null
  imagePath: string | null
  originalImagePath?: string | null
  annotationsJson?: string | null
  width: number | null
  height: number | null
  byteSize: number
  ocrText: string | null
  htmlContent?: string | null
  sourceApp: string | null
  contentHash: string
  pinned: boolean
  collection: string | null
  mcpShared: boolean
  expiresAt: number | null
  createdAt: number
  updatedAt: number
  /** True when loaded from the slim list projection before full content hydration. */
  summary?: boolean
}

export interface ClipFilter {
  kind?: ClipKind | null
  pinned?: boolean | null
  collection?: string | null
  mcpShared?: boolean | null
  sourceApp?: string | null
  limit?: number | null
  offset?: number | null
}

export interface Scratchpad {
  id: string
  title: string
  content: string
  pinned: boolean
  createdAt: number
  updatedAt: number
}

export type TransformTarget =
  | { kind: 'clip', clip: Clip }
  | { kind: 'scratchpad', id: string, title: string, content: string }

export interface McpClientPermissions {
  canRead: boolean
  canPush: boolean
  canWriteScratchpad: boolean
  allowedCollections: string[] | null
}

export interface McpClient extends McpClientPermissions {
  id: string
  name: string
  approved: boolean
  createdAt: number
}

export interface McpAuditEntry {
  id: string
  timestamp: number
  clientName: string
  toolName: string
  outcome: string
  clipCount: number
  reason: string | null
  prevHash: string
  entryHash: string
}

export interface McpSettings {
  allowReadLatest: boolean
  dbPath: string
  binaryPath: string
}

export type AiProvider = 'disabled' | 'openai' | 'anthropic' | 'google' | 'openrouter' | 'ollama'

export type AiReasoningEffort =
  | 'provider-default'
  | 'none'
  | 'minimal'
  | 'low'
  | 'medium'
  | 'high'
  | 'xhigh'
  | 'max'

export type AiActionId =
  | 'cleanup-text'
  | 'clear-writing'
  | 'summarize-clip'
  | 'translate-clip'
  | 'polish-bundle'
  | 'custom-prompt'

export interface AiCustomAction {
  id: string
  label: string
  prompt: string
}

export type ClipSortOrder = 'pinned-first' | 'recent'

export interface AppSettings {
  aiProvider: AiProvider
  aiApiKey: string
  aiBaseUrl: string
  aiModel: string
  aiModelQuick: string
  aiModelComplex: string
  aiEffortQuick: string
  aiEffortComplex: string
  aiTranslateTarget: string
  aiVisionEnabled: boolean
  aiCustomActions: AiCustomAction[]
  ignoredApps: string
  mcpAllowReadLatest: boolean
  globalShortcut: string
  historyLimit: number
  clickToCopy: boolean
  clipSortOrder: ClipSortOrder
  showShortcutBar: boolean
  autostart: boolean
  openAtCursor: boolean
}

export interface CollectionRule {
  id: string
  name: string
  enabled: boolean
  matchSourceApp: string | null
  matchUrlDomain: string | null
  matchRegex: string | null
  targetCollection: string | null
  expireAfterMinutes: number | null
  createdAt: number
}

export interface CollectionRuleInput {
  id?: string | null
  name: string
  enabled: boolean
  matchSourceApp?: string | null
  matchUrlDomain?: string | null
  matchRegex?: string | null
  targetCollection?: string | null
  expireAfterMinutes?: number | null
}

export interface BackupSummary {
  clipCount: number
  imageCount: number
  scratchpadCount: number
  ruleCount: number
  path: string
  archiveBytes: number
  durationMs: number
}

export interface UpdateCheckResult {
  currentVersion: string
  latestVersion: string
  updateAvailable: boolean
  releaseUrl: string
  publishedAt: string | null
}

export type UpdateInstallStage = 'checking' | 'downloading' | 'installing' | 'up-to-date'

export interface UpdateProgressEvent {
  stage: UpdateInstallStage
  downloaded: number
  total: number | null
  percent: number | null
  version: string | null
}

export interface InstallUpdateResult {
  status: 'installed' | 'up-to-date'
  version: string | null
}

export type OcrAvailabilityStatus = 'ready' | 'model_not_installed' | 'onnx_runtime_pending'

export interface OcrStatus {
  available: boolean
  status: OcrAvailabilityStatus | string
  engine: string | null
  modelDir: string
  onnxModelsPresent: boolean
  tesseractAvailable: boolean
  hint: string | null
}

export interface UrlPreview {
  url: string
  domain: string
  title: string | null
  description: string | null
  siteName: string | null
  skippedReason: string | null
}

export interface PasteOptions {
  plainText?: boolean
  shiftPaste?: boolean
  copyOnly?: boolean
  skipTemplate?: boolean
}

export interface PasteResult {
  pasted: boolean
  copied: boolean
  reason: string | null
}

export interface HealthStatus {
  app: string
  version: string
  displayServer: string
  docked: boolean
  globalShortcut: string
  shortcutRegistered: boolean
  shortcutError: string | null
  shortcutOverriddenByEnv: boolean
  watcherActive: boolean
  clipCount: number
  targetApp?: string | null
  updaterAvailable: boolean
}

export type ToteTab = 'clips' | 'scratchpad' | 'mcp'
export type ClipQuickFilter = 'all' | 'pins' | 'images' | 'code'

export type TransformId =
  | 'fix-wrapped-lines'
  | 'redact-secrets'
  | 'json-pretty'
  | 'strip-tracking'
  | 'base64-decode'
  | 'url-decode'
  | 'sort-dedupe-lines'
  | 'wrap-code-fence'
  | 'html-to-markdown'
  | 'plain-text'

export interface TransformOptions {
  language?: string | null
  htmlContent?: string | null
}

export interface TransformDefinition {
  id: TransformId
  label: string
  description: string
  icon: string
  keywords: string[]
  shortcut?: string[]
}

export interface TransformEntry extends TransformDefinition {
  run: (input: string, opts?: TransformOptions) => string | Promise<string>
}

export interface RedactionResult {
  output: string
  count: number
  categories: string[]
}
