<script setup lang="ts">
import type { TabsItem } from '@nuxt/ui'
import type { Clip, McpClient, McpClientPermissions } from '~/types/tote'
import { resolveImageSrc, useToteBridge, writeSystemClipboard } from '~/composables/useToteBridge'
import { countBundleItems } from '~/utils/bundle'
import { formatCollectionBreadcrumb } from '~/utils/collections'
import { clipTypeIcon, clipTypeLabel, formatBytes, formatRelativeAge, formatUserError, lineCount } from '~/utils/format'

const INITIAL_SECTION_LIMIT = 5
const MAX_AUDIT_LIMIT = 500

const store = useToteStore()
const bridge = useToteBridge()
const toast = useToast()

const copiedConfig = ref(false)
const copiedBundle = ref(false)
const expandedId = ref<string | null>(null)
const hydratedClips = ref<Record<string, Clip>>({})
const hydratingClipId = ref<string | null>(null)
const brokenImageIds = ref<Record<string, boolean>>({})
const collectionDrafts = ref<Record<string, string>>({})

const showAllAgent = ref(false)
const showAllShared = ref(false)
const showAllAudit = ref(false)
const loadingOlderAudit = ref(false)

let copiedConfigTimer: ReturnType<typeof setTimeout> | null = null
let copiedBundleTimer: ReturnType<typeof setTimeout> | null = null
let pollTimer: ReturnType<typeof setInterval> | null = null

function hydratedClipFor(clip: Clip): Clip {
  const cached = hydratedClips.value[clip.id]
  if (cached && cached.updatedAt === clip.updatedAt && cached.contentHash === clip.contentHash) {
    return cached
  }
  return clip
}

async function hydrateClipIfNeeded(clip: Clip) {
  const current = hydratedClipFor(clip)
  if (!current.summary) return
  hydratingClipId.value = clip.id
  try {
    const full = await bridge.getClip(clip.id)
    if (full) {
      hydratedClips.value = {
        ...hydratedClips.value,
        [clip.id]: { ...full, summary: false },
      }
    }
  }
  finally {
    if (hydratingClipId.value === clip.id) {
      hydratingClipId.value = null
    }
  }
}

function toggleExpanded(key: string, clip?: Clip) {
  if (expandedId.value === key) {
    expandedId.value = null
    return
  }
  expandedId.value = key
  if (clip) {
    void hydrateClipIfNeeded(clip)
  }
}

function isExpanded(key: string): boolean {
  return expandedId.value === key
}

function imageThumbSrc(clip: Clip): string | null {
  if (clip.kind !== 'image' || brokenImageIds.value[clip.id]) return null
  return resolveImageSrc(clip.imagePath)
}

function markImageBroken(clipId: string) {
  brokenImageIds.value = { ...brokenImageIds.value, [clipId]: true }
}

const activeBundleText = computed(() => store.activeBundle.value?.trim() || null)

const activeBundleMeta = computed(() => {
  const text = activeBundleText.value
  if (!text) return ''
  const itemCount = countBundleItems(text)
  const bytes = new TextEncoder().encode(text).length
  const parts: string[] = []
  if (itemCount > 0) {
    parts.push(itemCount === 1 ? '1 item' : `${itemCount} items`)
  }
  parts.push(formatBytes(bytes))
  return parts.join('  ')
})

const visibleAgentClips = computed(() =>
  showAllAgent.value
    ? store.allAgentClips.value
    : store.allAgentClips.value.slice(0, INITIAL_SECTION_LIMIT),
)

const visibleSharedClips = computed(() =>
  showAllShared.value
    ? store.allMcpSharedClips.value
    : store.allMcpSharedClips.value.slice(0, INITIAL_SECTION_LIMIT),
)

const visibleAuditEntries = computed(() =>
  showAllAudit.value
    ? store.mcpAuditLog.value
    : store.mcpAuditLog.value.slice(0, INITIAL_SECTION_LIMIT),
)

const sharedTotalCount = computed(() =>
  store.allMcpSharedClips.value.length + (activeBundleText.value ? 1 : 0),
)

const canLoadOlderAudit = computed(() =>
  showAllAudit.value
  && store.mcpAuditLog.value.length >= store.mcpAuditLimit.value
  && store.mcpAuditLimit.value < MAX_AUDIT_LIMIT,
)

async function loadOlderAudit() {
  if (loadingOlderAudit.value) return
  loadingOlderAudit.value = true
  try {
    await store.loadOlderMcpAuditLog()
  }
  finally {
    loadingOlderAudit.value = false
  }
}

async function copyActiveBundle() {
  const text = activeBundleText.value
  if (!text) return
  try {
    await writeSystemClipboard(text)
    copiedBundle.value = true
    store.announce('Copied')
    if (copiedBundleTimer) clearTimeout(copiedBundleTimer)
    copiedBundleTimer = setTimeout(() => {
      copiedBundle.value = false
      copiedBundleTimer = null
    }, 1200)
  }
  catch (err) {
    toast.add({
      title: 'Copy failed',
      description: formatUserError(err, 'Try copying it again.'),
      color: 'error',
    })
  }
}

async function clearActiveBundle() {
  if (expandedId.value === 'active-bundle') {
    expandedId.value = null
  }
  await store.clearActiveBundle()
}

function clientPermissionsOf(client: McpClient): McpClientPermissions {
  return {
    canRead: client.canRead,
    canPush: client.canPush,
    canWriteScratchpad: client.canWriteScratchpad,
    allowedCollections: client.allowedCollections,
  }
}

function updateClientScope(
  client: McpClient,
  patch: Partial<McpClientPermissions>,
) {
  void store.setMcpClientPermissions(client.id, {
    ...clientPermissionsOf(client),
    ...patch,
  })
}

function collectionInputValue(client: McpClient): string {
  if (Object.prototype.hasOwnProperty.call(collectionDrafts.value, client.id)) {
    return collectionDrafts.value[client.id] ?? ''
  }
  return (client.allowedCollections ?? []).join(', ')
}

function commitAllowedCollections(client: McpClient) {
  const raw = collectionInputValue(client)
  const parsed = raw
    .split(',')
    .map(s => s.trim())
    .filter(Boolean)
  const nextList = parsed.length > 0 ? parsed : null
  const prevJoined = (client.allowedCollections ?? []).join(', ')
  const nextJoined = (nextList ?? []).join(', ')
  collectionDrafts.value[client.id] = nextJoined
  if (prevJoined !== nextJoined) {
    updateClientScope(client, { allowedCollections: nextList })
  }
}

function clipSummaryMeta(clip: Clip): string {
  const target = hydratedClipFor(clip)
  const parts: string[] = []
  if (target.collection) {
    parts.push(formatCollectionBreadcrumb(target.collection))
  }
  if (target.kind === 'image' && target.width && target.height) {
    parts.push(`${target.width}×${target.height}`)
  }
  else if (!target.summary) {
    const lines = lineCount(target.content)
    parts.push(lines === 1 ? '1 line' : `${lines} lines`)
  }
  parts.push(formatBytes(target.byteSize))
  return parts.join('  ')
}

function handleVisibilityChange() {
  if (typeof document !== 'undefined' && !document.hidden) {
    void store.refreshMcpData({ notifyNewAgentClips: true })
  }
}

onBeforeUnmount(() => {
  if (copiedConfigTimer) {
    clearTimeout(copiedConfigTimer)
    copiedConfigTimer = null
  }
  if (copiedBundleTimer) {
    clearTimeout(copiedBundleTimer)
    copiedBundleTimer = null
  }
  if (pollTimer) {
    clearInterval(pollTimer)
    pollTimer = null
  }
  if (typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', handleVisibilityChange)
  }
})

onMounted(() => {
  void store.refreshMcpData({ verifyChain: true })
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', handleVisibilityChange)
  }
  pollTimer = setInterval(() => {
    if (typeof document !== 'undefined' && document.hidden) return
    void store.refreshMcpData({ notifyNewAgentClips: true })
  }, 3000)
})

const allowReadLatest = computed<boolean>({
  get: () => store.mcpSettings.value.allowReadLatest,
  set: (val) => {
    void store.setMcpAllowReadLatest(val)
  },
})

const isMcpFirstRun = computed(() =>
  store.mcpClients.value.length === 0
  && store.allAgentClips.value.length === 0
  && store.mcpAuditLog.value.length === 0,
)

const hasConnectedClients = computed(() => store.mcpClients.value.length > 0)
const setupManualOverride = ref<boolean | null>(null)
const setupExpanded = computed(() =>
  setupManualOverride.value !== null ? setupManualOverride.value : !hasConnectedClients.value,
)

function toggleSetupExpanded() {
  setupManualOverride.value = !setupExpanded.value
}

type SetupClientFormat = 'claude' | 'codex' | 'json'

const setupFormat = ref<SetupClientFormat>('claude')

const setupFormatItems: TabsItem[] = [
  { label: 'Claude Code', value: 'claude' },
  { label: 'Codex CLI', value: 'codex' },
  { label: 'JSON', value: 'json' },
]

function formatShellArg(value: string): string {
  return /\s/.test(value) ? `"${value}"` : value
}

const clientConfigSnippet = computed(() => {
  const command = store.mcpSettings.value.binaryPath || 'tote-mcp'
  if (setupFormat.value === 'claude') {
    return `claude mcp add tote -- ${formatShellArg(command)}`
  }
  if (setupFormat.value === 'codex') {
    return `codex mcp add tote -- ${formatShellArg(command)}`
  }
  return JSON.stringify(
    {
      mcpServers: {
        tote: {
          command,
          args: [],
        },
      },
    },
    null,
    2,
  )
})

async function copyConfigSnippet() {
  try {
    await writeSystemClipboard(clientConfigSnippet.value)
    copiedConfig.value = true
    store.announce('Copied')
    if (copiedConfigTimer) clearTimeout(copiedConfigTimer)
    copiedConfigTimer = setTimeout(() => {
      copiedConfig.value = false
      copiedConfigTimer = null
    }, 1200)
  }
  catch (err) {
    toast.add({
      title: 'Copy failed',
      description: formatUserError(err, 'Try copying it again.'),
      color: 'error',
    })
  }
}
</script>

<template>
  <section class="tote-contain flex min-h-0 flex-1 flex-col overflow-y-auto bg-[var(--tote-bg)] [scrollbar-gutter:stable]">
    <div class="flex min-h-11 shrink-0 flex-wrap items-center justify-between gap-2 bg-[var(--tote-bg)] px-5 py-2 text-xs">
      <span class="font-semibold text-[var(--tote-text)]">
        {{ store.health.value?.displayServer === 'browser' ? 'Preview mode' : 'Local MCP (stdio)' }}
      </span>
      <div class="flex items-center gap-3">
        <UTooltip text="Includes up to 10 recent clips and screenshots when Allow latest clips is on. When off, only pinned, shared, or bundled clips are visible.">
          <label class="inline-flex cursor-pointer items-center gap-2 text-[var(--tote-text-muted)]">
            <span class="underline decoration-dotted underline-offset-2">Allow latest clips</span>
            <USwitch v-model="allowReadLatest" size="xs" aria-label="Allow agents to read your latest clips" />
          </label>
        </UTooltip>
        <UButton
          size="xs"
          color="neutral"
          variant="ghost"
          icon="i-coolicons-reload-round"
          @click="void store.refreshMcpData({ verifyChain: true })"
        >
          Refresh
        </UButton>
      </div>
    </div>

    <div class="flex flex-col gap-7 px-5 py-5">
      <section>
        <div class="mb-2.5 flex items-baseline justify-between gap-2">
          <div class="min-w-0">
            <h2 class="text-[13px] font-semibold text-[var(--tote-text)]">
              From agent
            </h2>
            <p class="mt-0.5 text-xs text-[var(--tote-text-muted)]">
              Sent to Tote by an MCP client.
            </p>
          </div>
          <span class="tote-meta-mono shrink-0 font-mono text-[11px] tabular-nums text-[var(--tote-text-muted)]">
            {{ store.allAgentClips.value.length }}
          </span>
        </div>

        <p v-if="store.allAgentClips.value.length === 0" class="py-1 text-xs text-[var(--tote-text-dimmed)]">
          None yet. Items pushed by an agent appear here.
        </p>

        <div v-else class="flex flex-col gap-0.5">
          <div
            v-for="clip in visibleAgentClips"
            :key="clip.id"
            class="flex flex-col"
          >
            <div
              role="button"
              tabindex="0"
              :aria-expanded="isExpanded(clip.id)"
              class="-mx-2 flex cursor-pointer items-center justify-between gap-3 rounded-md px-2 py-1.5 text-[13px] transition-colors duration-150 hover:bg-[var(--tote-surface-hover)]"
              @click="toggleExpanded(clip.id, clip)"
              @keydown.enter.prevent="toggleExpanded(clip.id, clip)"
              @keydown.space.prevent="toggleExpanded(clip.id, clip)"
            >
              <div class="flex min-w-0 flex-1 items-center gap-2">
                <UIcon
                  name="i-coolicons-chevron-right-round"
                  class="size-3.5 shrink-0 text-[var(--tote-text-muted)] transition-transform duration-150"
                  :class="isExpanded(clip.id) ? 'rotate-90 text-[var(--tote-text)]' : ''"
                />
                <span class="flex size-[24px] shrink-0 items-center justify-center" :title="clipTypeLabel(clip)">
                  <img
                    v-if="imageThumbSrc(clip)"
                    :src="imageThumbSrc(clip)!"
                    alt=""
                    width="24"
                    height="24"
                    loading="lazy"
                    decoding="async"
                    draggable="false"
                    class="size-[24px] rounded-sm object-cover ring-1 ring-[var(--tote-border-strong)]"
                    @error="markImageBroken(clip.id)"
                  >
                  <span
                    v-else-if="clip.kind === 'image'"
                    class="flex size-[24px] items-center justify-center rounded-sm bg-[var(--tote-surface-subtle)] text-[var(--tote-text-muted)]"
                    title="Image file not found on disk"
                  >
                    <UIcon name="i-coolicons-image-off-round" class="size-[16px]" />
                  </span>
                  <span
                    v-else-if="clip.kind === 'color'"
                    class="inline-block size-[20px] rounded-full ring-1 ring-[var(--tote-border-strong)]"
                    :style="{ backgroundColor: clip.content.trim() }"
                  />
                  <UIcon
                    v-else
                    :name="clipTypeIcon(clip)"
                    class="size-[20px] shrink-0 text-[var(--tote-text-muted)]"
                  />
                </span>
                <span
                  dir="auto"
                  class="min-w-0 truncate"
                  :class="clip.kind === 'code' || clip.kind === 'color' ? 'font-mono' : ''"
                >
                  {{ clip.preview }}
                </span>
              </div>
              <div class="flex shrink-0 items-center gap-1.5" @click.stop>
                <span
                  v-if="clip.collection"
                  class="hidden max-w-[110px] truncate text-[11px] text-[var(--tote-text-muted)] sm:inline"
                >
                  {{ formatCollectionBreadcrumb(clip.collection) }}
                </span>
                <span class="tote-meta-mono font-mono text-[11px] tabular-nums text-[var(--tote-text-muted)]">
                  {{ formatRelativeAge(clip.updatedAt) }}
                </span>
                <UTooltip text="Open in Clips preview">
                  <UButton
                    size="xs"
                    color="neutral"
                    variant="ghost"
                    icon="i-coolicons-arrow-up-right-round"
                    aria-label="Open in Clips preview"
                    @click="void store.openClipInPreview(clip)"
                  />
                </UTooltip>
                <UTooltip text="Paste clip">
                  <UButton
                    size="xs"
                    color="neutral"
                    variant="ghost"
                    icon="i-coolicons-paste-round"
                    aria-label="Paste clip"
                    @click="void store.pasteClip(clip)"
                  />
                </UTooltip>
              </div>
            </div>

            <Transition name="tote-expand">
              <div
                v-if="isExpanded(clip.id)"
                class="-mx-2 mb-2 mt-1 rounded-md bg-[var(--tote-surface)] p-3"
              >
                <div class="mb-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--tote-text-muted)]">
                  <span class="tote-meta-mono font-mono tabular-nums">{{ clipSummaryMeta(clip) }}</span>
                  <div class="flex items-center gap-1">
                    <UButton
                      size="xs"
                      color="neutral"
                      variant="soft"
                      icon="i-coolicons-copy-round"
                      @click="void store.pasteClip(clip, { copyOnly: true })"
                    >
                      Copy
                    </UButton>
                    <UButton
                      size="xs"
                      color="primary"
                      variant="soft"
                      icon="i-coolicons-arrow-up-right-round"
                      @click="void store.openClipInPreview(clip)"
                    >
                      Open in Clips
                    </UButton>
                  </div>
                </div>
                <img
                  v-if="clip.kind === 'image' && resolveImageSrc(clip.imagePath) && !brokenImageIds[clip.id]"
                  :src="resolveImageSrc(clip.imagePath)!"
                  :alt="clip.preview"
                  class="max-h-64 max-w-full rounded-sm object-contain"
                  @error="markImageBroken(clip.id)"
                >
                <div
                  v-else-if="hydratingClipId === clip.id && hydratedClipFor(clip).summary"
                  class="space-y-1.5 rounded-sm bg-[var(--tote-bg)] p-2.5"
                >
                  <div class="h-3 w-3/4 rounded-xs bg-[var(--tote-surface-subtle)]" />
                  <div class="h-3 w-1/2 rounded-xs bg-[var(--tote-surface-subtle)]" />
                </div>
                <pre
                  v-else
                  dir="auto"
                  class="max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-sm bg-[var(--tote-bg)] p-2.5 font-mono text-xs leading-relaxed text-[var(--tote-text)] [overflow-wrap:anywhere]"
                >{{ hydratedClipFor(clip).content }}</pre>
              </div>
            </Transition>
          </div>

          <div
            v-if="store.allAgentClips.value.length > INITIAL_SECTION_LIMIT"
            class="mt-1 flex items-center justify-between gap-2 pt-1 text-[11px] text-[var(--tote-text-muted)]"
          >
            <span class="tote-meta-mono font-mono tabular-nums">
              Showing {{ visibleAgentClips.length }} of {{ store.allAgentClips.value.length }}
            </span>
            <UButton
              size="xs"
              color="neutral"
              variant="ghost"
              @click="showAllAgent = !showAllAgent"
            >
              {{ showAllAgent ? 'Show less' : `Show all ${store.allAgentClips.value.length}` }}
            </UButton>
          </div>
        </div>
      </section>

      <section>
        <div class="mb-2.5 flex items-baseline justify-between gap-2">
          <div class="min-w-0">
            <h2 class="text-[13px] font-semibold text-[var(--tote-text)]">
              Shared with agents
            </h2>
            <p class="mt-0.5 text-xs text-[var(--tote-text-muted)]">
              Clips marked Share with agents, pinned clips, and your active Context Bundle (Ctrl+B).
            </p>
          </div>
          <span class="tote-meta-mono shrink-0 font-mono text-[11px] tabular-nums text-[var(--tote-text-muted)]">
            {{ sharedTotalCount }}
          </span>
        </div>

        <div
          v-if="activeBundleText"
          class="-mx-2 mb-1.5 rounded-md bg-[var(--tote-surface)]"
        >
          <div
            role="button"
            tabindex="0"
            :aria-expanded="isExpanded('active-bundle')"
            class="flex cursor-pointer items-center justify-between gap-3 rounded-md px-2 py-2 text-[13px] transition-colors duration-150 hover:bg-[var(--tote-surface-hover)]"
            @click="toggleExpanded('active-bundle')"
            @keydown.enter.prevent="toggleExpanded('active-bundle')"
            @keydown.space.prevent="toggleExpanded('active-bundle')"
          >
            <div class="flex min-w-0 flex-1 items-center gap-2">
              <UIcon
                name="i-coolicons-chevron-right-round"
                class="size-3.5 shrink-0 text-[var(--tote-text-muted)] transition-transform duration-150"
                :class="isExpanded('active-bundle') ? 'rotate-90 text-[var(--tote-text)]' : ''"
              />
              <span class="flex size-[24px] shrink-0 items-center justify-center text-[var(--tote-accent-text)]">
                <UIcon name="i-coolicons-layers-round" class="size-[18px]" />
              </span>
              <span class="shrink-0 font-medium text-[var(--tote-text)]">
                Active Context Bundle
              </span>
              <span class="tote-meta-mono min-w-0 truncate font-mono text-[11px] tabular-nums text-[var(--tote-text-muted)]">
                {{ activeBundleMeta }}
              </span>
            </div>
            <div class="flex shrink-0 items-center gap-1" @click.stop>
              <UTooltip :text="copiedBundle ? 'Copied' : 'Copy active bundle'">
                <UButton
                  size="xs"
                  :color="copiedBundle ? 'primary' : 'neutral'"
                  :variant="copiedBundle ? 'soft' : 'ghost'"
                  :icon="copiedBundle ? 'i-coolicons-check-round' : 'i-coolicons-copy-round'"
                  aria-label="Copy active bundle"
                  @click="void copyActiveBundle()"
                />
              </UTooltip>
              <UTooltip text="Stop sharing active bundle with agents">
                <UButton
                  size="xs"
                  color="neutral"
                  variant="soft"
                  @click="void clearActiveBundle()"
                >
                  Clear
                </UButton>
              </UTooltip>
            </div>
          </div>

          <Transition name="tote-expand">
            <div
              v-if="isExpanded('active-bundle')"
              class="border-t border-[var(--tote-border)] p-3"
            >
              <pre
                dir="auto"
                class="max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-sm bg-[var(--tote-bg)] p-2.5 font-mono text-xs leading-relaxed text-[var(--tote-text)] [overflow-wrap:anywhere]"
              >{{ activeBundleText }}</pre>
            </div>
          </Transition>
        </div>

        <p
          v-if="store.allMcpSharedClips.value.length === 0 && !activeBundleText"
          class="py-1 text-xs text-[var(--tote-text-muted)]"
        >
          Nothing shared yet. Pin a clip, mark it Share with agents, or create a Context Bundle with Ctrl+B.
        </p>

        <div v-else-if="store.allMcpSharedClips.value.length > 0" class="flex flex-col gap-0.5">
          <div
            v-for="clip in visibleSharedClips"
            :key="clip.id"
            class="flex flex-col"
          >
            <div
              role="button"
              tabindex="0"
              :aria-expanded="isExpanded(`shared:${clip.id}`)"
              class="-mx-2 flex cursor-pointer items-center justify-between gap-3 rounded-md px-2 py-1.5 text-[13px] transition-colors duration-150 hover:bg-[var(--tote-surface-hover)]"
              @click="toggleExpanded(`shared:${clip.id}`, clip)"
              @keydown.enter.prevent="toggleExpanded(`shared:${clip.id}`, clip)"
              @keydown.space.prevent="toggleExpanded(`shared:${clip.id}`, clip)"
            >
              <div class="flex min-w-0 flex-1 items-center gap-2">
                <UIcon
                  name="i-coolicons-chevron-right-round"
                  class="size-3.5 shrink-0 text-[var(--tote-text-muted)] transition-transform duration-150"
                  :class="isExpanded(`shared:${clip.id}`) ? 'rotate-90 text-[var(--tote-text)]' : ''"
                />
                <span class="flex size-[24px] shrink-0 items-center justify-center" :title="clipTypeLabel(clip)">
                  <img
                    v-if="imageThumbSrc(clip)"
                    :src="imageThumbSrc(clip)!"
                    alt=""
                    width="24"
                    height="24"
                    loading="lazy"
                    decoding="async"
                    draggable="false"
                    class="size-[24px] rounded-sm object-cover ring-1 ring-[var(--tote-border-strong)]"
                    @error="markImageBroken(clip.id)"
                  >
                  <span
                    v-else-if="clip.kind === 'image'"
                    class="flex size-[24px] items-center justify-center rounded-sm bg-[var(--tote-surface-subtle)] text-[var(--tote-text-muted)]"
                    title="Image file not found on disk"
                  >
                    <UIcon name="i-coolicons-image-off-round" class="size-[16px]" />
                  </span>
                  <span
                    v-else-if="clip.kind === 'color'"
                    class="inline-block size-[20px] rounded-full ring-1 ring-[var(--tote-border-strong)]"
                    :style="{ backgroundColor: clip.content.trim() }"
                  />
                  <UIcon
                    v-else
                    :name="clipTypeIcon(clip)"
                    class="size-[20px] shrink-0 text-[var(--tote-text-muted)]"
                  />
                </span>
                <span
                  dir="auto"
                  class="min-w-0 truncate"
                  :class="clip.kind === 'code' || clip.kind === 'color' ? 'font-mono' : ''"
                >
                  {{ clip.preview }}
                </span>
              </div>
              <div class="flex shrink-0 items-center gap-1.5" @click.stop>
                <span
                  v-if="clip.collection"
                  class="hidden max-w-[110px] truncate text-[11px] text-[var(--tote-text-muted)] sm:inline"
                >
                  {{ formatCollectionBreadcrumb(clip.collection) }}
                </span>
                <span class="tote-meta-mono font-mono text-[11px] tabular-nums text-[var(--tote-text-muted)]">
                  {{ formatRelativeAge(clip.updatedAt) }}
                </span>
                <UTooltip
                  v-if="clip.pinned"
                  text="Pinned clips are readable by approved agents"
                >
                  <span class="inline-flex size-5 items-center justify-center text-[var(--tote-accent)]">
                    <UIcon name="i-coolicons-pin-duotone-round" class="size-3.5" />
                  </span>
                </UTooltip>
                <UTooltip text="Open in Clips preview">
                  <UButton
                    size="xs"
                    color="neutral"
                    variant="ghost"
                    icon="i-coolicons-arrow-up-right-round"
                    aria-label="Open in Clips preview"
                    @click="void store.openClipInPreview(clip)"
                  />
                </UTooltip>
                <UTooltip text="Copy clip">
                  <UButton
                    size="xs"
                    color="neutral"
                    variant="ghost"
                    icon="i-coolicons-copy-round"
                    aria-label="Copy clip"
                    @click="void store.pasteClip(clip, { copyOnly: true })"
                  />
                </UTooltip>
                <UTooltip
                  v-if="clip.mcpShared"
                  :text="clip.pinned ? 'Remove share mark (stays shared while pinned)' : 'Stop sharing with agents'"
                >
                  <UButton
                    size="xs"
                    color="neutral"
                    variant="ghost"
                    icon="i-coolicons-close-round"
                    aria-label="Stop sharing clip"
                    @click="void store.toggleMcpShared(clip)"
                  />
                </UTooltip>
                <UTooltip
                  v-else-if="clip.pinned"
                  text="Unpin to stop sharing with agents"
                >
                  <UButton
                    size="xs"
                    color="neutral"
                    variant="ghost"
                    icon="i-coolicons-close-round"
                    aria-label="Unpin clip"
                    @click="void store.togglePin(clip)"
                  />
                </UTooltip>
              </div>
            </div>

            <Transition name="tote-expand">
              <div
                v-if="isExpanded(`shared:${clip.id}`)"
                class="-mx-2 mb-2 mt-1 rounded-md bg-[var(--tote-surface)] p-3"
              >
                <div class="mb-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--tote-text-muted)]">
                  <span class="tote-meta-mono font-mono tabular-nums">{{ clipSummaryMeta(clip) }}</span>
                  <div class="flex items-center gap-1">
                    <UButton
                      size="xs"
                      color="neutral"
                      variant="soft"
                      icon="i-coolicons-copy-round"
                      @click="void store.pasteClip(clip, { copyOnly: true })"
                    >
                      Copy
                    </UButton>
                    <UButton
                      size="xs"
                      color="primary"
                      variant="soft"
                      icon="i-coolicons-arrow-up-right-round"
                      @click="void store.openClipInPreview(clip)"
                    >
                      Open in Clips
                    </UButton>
                  </div>
                </div>
                <img
                  v-if="clip.kind === 'image' && resolveImageSrc(clip.imagePath) && !brokenImageIds[clip.id]"
                  :src="resolveImageSrc(clip.imagePath)!"
                  :alt="clip.preview"
                  class="max-h-64 max-w-full rounded-sm object-contain"
                  @error="markImageBroken(clip.id)"
                >
                <div
                  v-else-if="hydratingClipId === clip.id && hydratedClipFor(clip).summary"
                  class="space-y-1.5 rounded-sm bg-[var(--tote-bg)] p-2.5"
                >
                  <div class="h-3 w-3/4 rounded-xs bg-[var(--tote-surface-subtle)]" />
                  <div class="h-3 w-1/2 rounded-xs bg-[var(--tote-surface-subtle)]" />
                </div>
                <pre
                  v-else
                  dir="auto"
                  class="max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-sm bg-[var(--tote-bg)] p-2.5 font-mono text-xs leading-relaxed text-[var(--tote-text)] [overflow-wrap:anywhere]"
                >{{ hydratedClipFor(clip).content }}</pre>
              </div>
            </Transition>
          </div>

          <div
            v-if="store.allMcpSharedClips.value.length > INITIAL_SECTION_LIMIT"
            class="mt-1 flex items-center justify-between gap-2 pt-1 text-[11px] text-[var(--tote-text-muted)]"
          >
            <span class="tote-meta-mono font-mono tabular-nums">
              Showing {{ visibleSharedClips.length }} of {{ store.allMcpSharedClips.value.length }}
            </span>
            <UButton
              size="xs"
              color="neutral"
              variant="ghost"
              @click="showAllShared = !showAllShared"
            >
              {{ showAllShared ? 'Show less' : `Show all ${store.allMcpSharedClips.value.length}` }}
            </UButton>
          </div>
        </div>
      </section>

      <section>
        <h2 class="mb-2.5 text-[13px] font-semibold text-[var(--tote-text)]">
          Clients
        </h2>
        <p v-if="store.mcpClients.value.length === 0" class="py-1 text-xs text-[var(--tote-text-muted)]">
          No MCP clients connected yet. New clients show up here the first time they connect and wait for your approval.
        </p>
        <div v-else class="flex flex-col gap-1.5">
          <div
            v-for="client in store.mcpClients.value"
            :key="client.id"
            class="-mx-2 flex flex-col gap-2 rounded-md px-2 py-2 text-[13px] transition-colors duration-150 hover:bg-[var(--tote-surface-hover)]"
          >
            <div class="flex items-center justify-between gap-3">
              <span class="min-w-0 truncate font-medium text-[var(--tote-text)]">{{ client.name }}</span>
              <label class="inline-flex shrink-0 cursor-pointer items-center gap-2 text-xs text-[var(--tote-text-muted)]">
                <span>{{ client.approved ? 'Approved' : 'Pending' }}</span>
                <USwitch
                  :model-value="client.approved"
                  size="xs"
                  :aria-label="`Approve ${client.name}`"
                  @update:model-value="(val) => void store.setMcpClientApproved(client.id, Boolean(val))"
                />
              </label>
            </div>

            <div
              v-if="client.approved"
              class="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-[var(--tote-border)] pt-2 text-[11px] text-[var(--tote-text-muted)]"
            >
              <label class="inline-flex cursor-pointer items-center gap-1.5">
                <USwitch
                  :model-value="client.canRead"
                  size="xs"
                  :aria-label="`Allow ${client.name} to read shared clips`"
                  @update:model-value="(val) => updateClientScope(client, { canRead: Boolean(val) })"
                />
                <span>Read shared</span>
              </label>
              <label class="inline-flex cursor-pointer items-center gap-1.5">
                <USwitch
                  :model-value="client.canPush"
                  size="xs"
                  :aria-label="`Allow ${client.name} to push clips`"
                  @update:model-value="(val) => updateClientScope(client, { canPush: Boolean(val) })"
                />
                <span>Push clips</span>
              </label>
              <label class="inline-flex cursor-pointer items-center gap-1.5">
                <USwitch
                  :model-value="client.canWriteScratchpad"
                  size="xs"
                  :aria-label="`Allow ${client.name} to write scratchpads`"
                  @update:model-value="(val) => updateClientScope(client, { canWriteScratchpad: Boolean(val) })"
                />
                <span>Write scratchpads</span>
              </label>
              <label class="flex min-w-[180px] flex-1 items-center gap-1.5">
                <span class="shrink-0">Collections</span>
                <UInput
                  :model-value="collectionInputValue(client)"
                  size="xs"
                  placeholder="All (or Work, Notes)"
                  autocomplete="off"
                  class="w-full font-mono"
                  @update:model-value="(val) => { collectionDrafts[client.id] = String(val) }"
                  @blur="commitAllowedCollections(client)"
                  @keydown.enter.prevent="commitAllowedCollections(client)"
                />
              </label>
            </div>
          </div>
        </div>
      </section>

      <section :class="isMcpFirstRun ? 'order-first' : ''">
        <div class="flex flex-wrap items-center justify-between gap-2" :class="setupExpanded ? 'mb-2' : ''">
          <button
            type="button"
            class="-mx-2 flex min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-left transition-colors duration-150 hover:bg-[var(--tote-surface-hover)]"
            :aria-expanded="setupExpanded"
            @click="toggleSetupExpanded()"
          >
            <UIcon
              name="i-coolicons-chevron-right-round"
              class="size-3.5 shrink-0 text-[var(--tote-text-muted)] transition-transform duration-150"
              :class="setupExpanded ? 'rotate-90 text-[var(--tote-text)]' : ''"
            />
            <div class="min-w-0">
              <h2 class="text-[13px] font-semibold text-[var(--tote-text)]">
                Setup
              </h2>
              <p v-if="!setupExpanded" class="mt-0.5 text-xs text-[var(--tote-text-muted)]">
                Connect another MCP client
              </p>
            </div>
          </button>
          <div v-if="setupExpanded" class="flex items-center gap-2">
            <UTabs
              v-model="setupFormat"
              :items="setupFormatItems"
              size="xs"
              variant="pill"
              color="neutral"
              :content="false"
            />
            <UButton
              size="xs"
              :color="isMcpFirstRun || copiedConfig ? 'primary' : 'neutral'"
              :variant="isMcpFirstRun || copiedConfig ? 'soft' : 'ghost'"
              :icon="copiedConfig ? 'i-coolicons-check-round' : 'i-coolicons-copy-round'"
              @click="void copyConfigSnippet()"
            >
              {{ copiedConfig ? 'Copied' : 'Copy' }}
            </UButton>
          </div>
        </div>
        <Transition name="tote-expand">
          <div v-if="setupExpanded" class="space-y-2">
            <p class="text-xs text-[var(--tote-text-muted)]">
              Connect Tote to Claude Code, Codex CLI, Cursor, or any MCP client, then approve it under Clients.
            </p>
            <pre class="tote-meta-mono max-w-full overflow-x-auto rounded-md border border-[var(--tote-border)] bg-[var(--tote-surface)] px-3.5 py-3 font-mono text-[11px] leading-relaxed text-[var(--tote-text)]">{{ clientConfigSnippet }}</pre>
          </div>
        </Transition>
      </section>

      <section>
        <div class="mb-2.5 flex items-baseline justify-between gap-2">
          <h2 class="text-[13px] font-semibold text-[var(--tote-text)]">
            Audit log
          </h2>
          <div class="flex flex-wrap items-center justify-end gap-2">
            <span
              v-if="!store.mcpAuditChainValid.value"
              class="text-xs text-[var(--tote-text-muted)]"
            >
              An entry was changed or removed outside Tote.
            </span>
            <span
              class="tote-meta-mono font-mono text-[11px]"
              :class="store.mcpAuditChainValid.value ? 'text-[var(--tote-text-muted)]' : 'text-[var(--tote-accent-text)]'"
            >
              {{ store.mcpAuditChainValid.value ? 'Log verified' : 'Log mismatch' }}
            </span>
          </div>
        </div>

        <p v-if="store.mcpAuditLog.value.length === 0" class="py-1 text-xs text-[var(--tote-text-muted)]">
          No agent activity yet.
        </p>

        <div v-else class="flex flex-col gap-0.5">
          <div
            v-for="entry in visibleAuditEntries"
            :key="entry.id"
            class="-mx-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-md px-2 py-1.5 text-xs transition-colors duration-150 hover:bg-[var(--tote-surface-hover)]"
          >
            <div class="flex min-w-0 flex-1 items-center gap-2">
              <span class="max-w-[200px] shrink-0 truncate font-mono text-[11px] text-[var(--tote-text)]">{{ entry.toolName }}</span>
              <span class="min-w-0 max-w-[160px] truncate text-[var(--tote-text-muted)]">{{ entry.clientName }}</span>
              <span v-if="entry.reason" class="min-w-0 flex-1 truncate text-[11px] text-[var(--tote-text-muted)]">
                ({{ entry.reason }})
              </span>
            </div>
            <div class="tote-meta-mono flex shrink-0 items-center gap-3 font-mono text-[11px] tabular-nums text-[var(--tote-text-muted)]">
              <span
                class="w-14 text-right"
                :class="entry.outcome === 'denied' || entry.outcome === 'failure' || entry.outcome === 'error' ? 'text-[var(--tote-accent-text)]' : ''"
              >
                {{ entry.outcome }}
              </span>
              <span class="w-5 text-right">{{ entry.clipCount > 0 ? entry.clipCount : '' }}</span>
              <span class="w-7 text-right">{{ formatRelativeAge(entry.timestamp) }}</span>
            </div>
          </div>

          <div
            v-if="store.mcpAuditLog.value.length > INITIAL_SECTION_LIMIT"
            class="mt-1 flex items-center justify-between gap-2 pt-1 text-[11px] text-[var(--tote-text-muted)]"
          >
            <span class="tote-meta-mono font-mono tabular-nums">
              Showing {{ visibleAuditEntries.length }} of {{ store.mcpAuditLog.value.length }}
            </span>
            <div class="flex items-center gap-1">
              <UButton
                v-if="canLoadOlderAudit"
                size="xs"
                color="neutral"
                variant="soft"
                :loading="loadingOlderAudit"
                @click="void loadOlderAudit()"
              >
                Load older
              </UButton>
              <UButton
                size="xs"
                color="neutral"
                variant="ghost"
                @click="showAllAudit = !showAllAudit"
              >
                {{ showAllAudit ? 'Show less' : `Show all ${store.mcpAuditLog.value.length}` }}
              </UButton>
            </div>
          </div>
        </div>
      </section>
    </div>
  </section>
</template>
