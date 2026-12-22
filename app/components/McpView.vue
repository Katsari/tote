<script setup lang="ts">
import type { Clip, McpClient, McpClientPermissions } from '~/types/tote'
import { resolveImageSrc, writeSystemClipboard } from '~/composables/useToteBridge'
import { formatCollectionBreadcrumb } from '~/utils/collections'
import { clipTypeIcon, clipTypeLabel, formatBytes, formatRelativeAge, formatUserError, lineCount } from '~/utils/format'

const store = useToteStore()
const toast = useToast()
const copiedConfig = ref(false)
const expandedId = ref<string | null>(null)
const collectionDrafts = ref<Record<string, string>>({})
let copiedConfigTimer: ReturnType<typeof setTimeout> | null = null
let pollTimer: ReturnType<typeof setInterval> | null = null

function toggleExpanded(id: string) {
  expandedId.value = expandedId.value === id ? null : id
}

function isExpanded(id: string): boolean {
  return expandedId.value === id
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
  const parts: string[] = []
  if (clip.collection) {
    parts.push(formatCollectionBreadcrumb(clip.collection))
  }
  if (clip.kind === 'image' && clip.width && clip.height) {
    parts.push(`${clip.width}×${clip.height}`)
  }
  else {
    const lines = lineCount(clip.content)
    parts.push(lines === 1 ? '1 line' : `${lines} lines`)
  }
  parts.push(formatBytes(clip.byteSize))
  return parts.join('  ')
}

onBeforeUnmount(() => {
  if (copiedConfigTimer) {
    clearTimeout(copiedConfigTimer)
    copiedConfigTimer = null
  }
  if (pollTimer) {
    clearInterval(pollTimer)
    pollTimer = null
  }
})

onMounted(() => {
  void store.refreshMcpData()
  pollTimer = setInterval(() => {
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

const clientConfigSnippet = computed(() => {
  const command = store.mcpSettings.value.binaryPath || 'tote-mcp'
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
        <UTooltip text="When off, agents can only read pinned or shared clips.">
          <label class="inline-flex cursor-pointer items-center gap-2 text-[var(--tote-text-muted)]">
            <span class="underline decoration-dotted underline-offset-2">Allow latest clip</span>
            <USwitch v-model="allowReadLatest" size="xs" aria-label="Allow agents to read your latest clip" />
          </label>
        </UTooltip>
        <UButton
          size="xs"
          color="neutral"
          variant="ghost"
          icon="i-coolicons-reload-round"
          @click="void store.refreshMcpData()"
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
            v-for="clip in store.allAgentClips.value"
            :key="clip.id"
            class="flex flex-col"
          >
            <div
              role="button"
              tabindex="0"
              :aria-expanded="isExpanded(clip.id)"
              class="-mx-2 flex cursor-pointer items-center justify-between gap-3 rounded-md px-2 py-2 text-[13px] transition-colors duration-150 hover:bg-[var(--tote-surface-hover)]"
              @click="toggleExpanded(clip.id)"
              @keydown.enter.prevent="toggleExpanded(clip.id)"
              @keydown.space.prevent="toggleExpanded(clip.id)"
            >
              <div class="flex min-w-0 flex-1 items-center gap-2">
                <UIcon
                  name="i-coolicons-chevron-right-round"
                  class="size-3.5 shrink-0 text-[var(--tote-text-muted)] transition-transform duration-150"
                  :class="isExpanded(clip.id) ? 'rotate-90 text-[var(--tote-text)]' : ''"
                />
                <UIcon
                  :name="clipTypeIcon(clip)"
                  class="size-4 shrink-0 text-[var(--tote-text-muted)]"
                  :title="clipTypeLabel(clip)"
                />
                <span dir="auto" class="min-w-0 truncate" :class="clip.kind === 'code' ? 'font-mono' : ''">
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
                  v-if="clip.kind === 'image' && resolveImageSrc(clip.imagePath)"
                  :src="resolveImageSrc(clip.imagePath)!"
                  :alt="clip.preview"
                  class="max-h-64 max-w-full rounded-sm object-contain"
                >
                <pre
                  v-else
                  dir="auto"
                  class="max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-sm bg-[var(--tote-bg)] p-2.5 font-mono text-xs leading-relaxed text-[var(--tote-text)] [overflow-wrap:anywhere]"
                >{{ clip.content }}</pre>
              </div>
            </Transition>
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
              Clips you explicitly allowed MCP clients to read.
            </p>
          </div>
          <span class="tote-meta-mono shrink-0 font-mono text-[11px] tabular-nums text-[var(--tote-text-muted)]">
            {{ store.allMcpSharedClips.value.length }}
          </span>
        </div>

        <p v-if="store.allMcpSharedClips.value.length === 0" class="py-1 text-xs text-[var(--tote-text-muted)]">
          No clips shared with agents yet. Right-click a clip in Clips or open preview and pick Share with agents.
        </p>

        <div v-else class="flex flex-col gap-0.5">
          <div
            v-for="clip in store.allMcpSharedClips.value"
            :key="clip.id"
            class="flex flex-col"
          >
            <div
              role="button"
              tabindex="0"
              :aria-expanded="isExpanded(`shared:${clip.id}`)"
              class="-mx-2 flex cursor-pointer items-center justify-between gap-3 rounded-md px-2 py-2 text-[13px] transition-colors duration-150 hover:bg-[var(--tote-surface-hover)]"
              @click="toggleExpanded(`shared:${clip.id}`)"
              @keydown.enter.prevent="toggleExpanded(`shared:${clip.id}`)"
              @keydown.space.prevent="toggleExpanded(`shared:${clip.id}`)"
            >
              <div class="flex min-w-0 flex-1 items-center gap-2">
                <UIcon
                  name="i-coolicons-chevron-right-round"
                  class="size-3.5 shrink-0 text-[var(--tote-text-muted)] transition-transform duration-150"
                  :class="isExpanded(`shared:${clip.id}`) ? 'rotate-90 text-[var(--tote-text)]' : ''"
                />
                <UIcon
                  :name="clipTypeIcon(clip)"
                  class="size-4 shrink-0 text-[var(--tote-text-muted)]"
                  :title="clipTypeLabel(clip)"
                />
                <span dir="auto" class="min-w-0 truncate" :class="clip.kind === 'code' ? 'font-mono' : ''">
                  {{ clip.preview }}
                </span>
              </div>
              <div class="flex shrink-0 items-center gap-1" @click.stop>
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
                <UTooltip text="Stop sharing with agents">
                  <UButton
                    size="xs"
                    color="neutral"
                    variant="ghost"
                    icon="i-coolicons-close-round"
                    aria-label="Stop sharing clip"
                    @click="void store.toggleMcpShared(clip)"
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
                  v-if="clip.kind === 'image' && resolveImageSrc(clip.imagePath)"
                  :src="resolveImageSrc(clip.imagePath)!"
                  :alt="clip.preview"
                  class="max-h-64 max-w-full rounded-sm object-contain"
                >
                <pre
                  v-else
                  dir="auto"
                  class="max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-sm bg-[var(--tote-bg)] p-2.5 font-mono text-xs leading-relaxed text-[var(--tote-text)] [overflow-wrap:anywhere]"
                >{{ clip.content }}</pre>
              </div>
            </Transition>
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
        <div class="mb-2 flex items-baseline justify-between gap-2">
          <div>
            <h2 class="text-[13px] font-semibold text-[var(--tote-text)]">
              Setup
            </h2>
            <p class="mt-0.5 text-xs text-[var(--tote-text-muted)]">
              Add this to any MCP client to connect Tote.
            </p>
          </div>
          <UButton
            size="xs"
            :color="isMcpFirstRun || copiedConfig ? 'primary' : 'neutral'"
            :variant="isMcpFirstRun || copiedConfig ? 'soft' : 'ghost'"
            :icon="copiedConfig ? 'i-coolicons-check-round' : 'i-coolicons-copy-round'"
            @click="void copyConfigSnippet()"
          >
            {{ copiedConfig ? 'Copied' : 'Copy config' }}
          </UButton>
        </div>
        <pre class="tote-meta-mono max-w-full overflow-x-auto rounded-md border border-[var(--tote-border)] bg-[var(--tote-surface)] px-3.5 py-3 font-mono text-[11px] leading-relaxed text-[var(--tote-text)]">{{ clientConfigSnippet }}</pre>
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
            v-for="entry in store.mcpAuditLog.value"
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
                :class="entry.outcome === 'denied' || entry.outcome === 'error' ? 'text-[var(--tote-accent-text)]' : ''"
              >
                {{ entry.outcome }}
              </span>
              <span class="w-5 text-right">{{ entry.clipCount > 0 ? entry.clipCount : '' }}</span>
              <span class="w-7 text-right">{{ formatRelativeAge(entry.timestamp) }}</span>
            </div>
          </div>
        </div>
      </section>
    </div>
  </section>
</template>
