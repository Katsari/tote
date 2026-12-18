<script setup lang="ts">
import type { Clip } from '~/types/tote'
import { resolveImageSrc, writeSystemClipboard } from '~/composables/useToteBridge'
import { formatCollectionBreadcrumb } from '~/utils/collections'
import { clipTypeLabel, formatBytes, formatRelativeAge, formatUserError, lineCount } from '~/utils/format'

const store = useToteStore()
const toast = useToast()
const copiedConfig = ref(false)
const expandedId = ref<string | null>(null)
let copiedConfigTimer: ReturnType<typeof setTimeout> | null = null

function toggleExpanded(id: string) {
  expandedId.value = expandedId.value === id ? null : id
}

function isExpanded(id: string): boolean {
  return expandedId.value === id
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
})

onMounted(() => {
  void store.refreshMcpData()
})

const allowReadLatest = computed<boolean>({
  get: () => store.mcpSettings.value.allowReadLatest,
  set: (val) => {
    void store.setMcpAllowReadLatest(val)
  },
})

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
  <section class="flex min-h-0 flex-1 flex-col overflow-y-auto bg-[var(--tote-bg)]">
    <!-- Server status strip (plain text, zero decorative dots) -->
    <div class="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--tote-border)] bg-[var(--tote-surface)] px-4 py-2.5 text-xs">
      <div class="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1">
        <span class="font-medium text-[var(--tote-text)]">
          {{ store.health.value?.displayServer === 'browser' ? 'Local MCP server: Preview mode' : 'Local MCP server: Configured (stdio)' }}
        </span>
        <span class="text-[var(--tote-text-muted)]">Approval: Ask once per client</span>
      </div>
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
          icon="i-lucide-refresh-cw"
          @click="void store.refreshMcpData()"
        >
          Refresh
        </UButton>
      </div>
    </div>

    <!-- From Agent -->
    <div class="border-b border-[var(--tote-border)] px-4 py-3">
      <div class="mb-2 flex items-center justify-between gap-2">
        <div class="min-w-0">
          <h2 class="text-xs font-semibold text-[var(--tote-text)]">
            From agent
          </h2>
          <p class="text-[11px] text-[var(--tote-text-muted)]">
            Sent to Tote by an MCP client. Click a row to read the full clip.
          </p>
        </div>
        <span class="tote-meta-mono shrink-0 font-mono text-[11px] tabular-nums text-[var(--tote-text-muted)]">
          {{ store.allAgentClips.value.length }}
        </span>
      </div>

      <p v-if="store.allAgentClips.value.length === 0" class="py-2 text-xs text-[var(--tote-text-muted)]">
        No clips from an agent yet. Items an agent sends to Tote show up here.
      </p>

      <div v-else class="divide-y divide-[var(--tote-border)] border-y border-[var(--tote-border)]">
        <div
          v-for="clip in store.allAgentClips.value"
          :key="clip.id"
          class="flex flex-col"
        >
          <div
            role="button"
            tabindex="0"
            :aria-expanded="isExpanded(clip.id)"
            class="flex cursor-pointer items-center justify-between gap-3 py-2 text-[13px] transition-colors hover:bg-[var(--tote-surface-hover)]"
            @click="toggleExpanded(clip.id)"
            @keydown.enter.prevent="toggleExpanded(clip.id)"
            @keydown.space.prevent="toggleExpanded(clip.id)"
          >
            <div class="flex min-w-0 flex-1 items-center gap-2">
              <UIcon
                name="i-lucide-chevron-right"
                class="size-3.5 shrink-0 text-[var(--tote-text-muted)] transition-transform duration-150"
                :class="isExpanded(clip.id) ? 'rotate-90 text-[var(--tote-text)]' : ''"
              />
              <span class="tote-meta-mono w-8 shrink-0 font-mono text-[11px] font-medium text-[var(--tote-text-muted)]">
                {{ clipTypeLabel(clip) }}
              </span>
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
                  icon="i-lucide-arrow-up-right"
                  aria-label="Open in Clips preview"
                  @click="void store.openClipInPreview(clip)"
                />
              </UTooltip>
              <UTooltip text="Paste clip">
                <UButton
                  size="xs"
                  color="neutral"
                  variant="ghost"
                  icon="i-lucide-clipboard-paste"
                  aria-label="Paste clip"
                  @click="void store.pasteClip(clip)"
                />
              </UTooltip>
            </div>
          </div>

          <div
            v-if="isExpanded(clip.id)"
            class="border-t border-[var(--tote-border)] bg-[var(--tote-surface)] px-3 py-2.5"
          >
            <div class="mb-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--tote-text-muted)]">
              <span class="tote-meta-mono font-mono tabular-nums">{{ clipSummaryMeta(clip) }}</span>
              <div class="flex items-center gap-1">
                <UButton
                  size="xs"
                  color="neutral"
                  variant="soft"
                  icon="i-lucide-copy"
                  @click="void store.pasteClip(clip, { copyOnly: true })"
                >
                  Copy
                </UButton>
                <UButton
                  size="xs"
                  color="primary"
                  variant="soft"
                  icon="i-lucide-arrow-up-right"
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
              class="max-h-64 max-w-full rounded-sm border border-[var(--tote-border)] object-contain"
            >
            <pre
              v-else
              dir="auto"
              class="max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-sm border border-[var(--tote-border)] bg-[var(--tote-bg)] p-2.5 font-mono text-xs leading-relaxed text-[var(--tote-text)] [overflow-wrap:anywhere]"
            >{{ clip.content }}</pre>
          </div>
        </div>
      </div>
    </div>

    <!-- Shared with agents -->
    <div class="border-b border-[var(--tote-border)] px-4 py-3">
      <div class="mb-2 flex items-center justify-between gap-2">
        <div class="min-w-0">
          <h2 class="text-xs font-semibold text-[var(--tote-text)]">
            Shared with agents
          </h2>
          <p class="text-[11px] text-[var(--tote-text-muted)]">
            Clips you explicitly allowed MCP clients to read.
          </p>
        </div>
        <span class="tote-meta-mono shrink-0 font-mono text-[11px] tabular-nums text-[var(--tote-text-muted)]">
          {{ store.allMcpSharedClips.value.length }}
        </span>
      </div>

      <p v-if="store.allMcpSharedClips.value.length === 0" class="py-2 text-xs text-[var(--tote-text-muted)]">
        No clips shared with agents yet. Right-click a clip in Clips or open preview and pick Share with agents.
      </p>

      <div v-else class="divide-y divide-[var(--tote-border)] border-y border-[var(--tote-border)]">
        <div
          v-for="clip in store.allMcpSharedClips.value"
          :key="clip.id"
          class="flex flex-col"
        >
          <div
            role="button"
            tabindex="0"
            :aria-expanded="isExpanded(`shared:${clip.id}`)"
            class="flex cursor-pointer items-center justify-between gap-3 py-2 text-[13px] transition-colors hover:bg-[var(--tote-surface-hover)]"
            @click="toggleExpanded(`shared:${clip.id}`)"
            @keydown.enter.prevent="toggleExpanded(`shared:${clip.id}`)"
            @keydown.space.prevent="toggleExpanded(`shared:${clip.id}`)"
          >
            <div class="flex min-w-0 flex-1 items-center gap-2">
              <UIcon
                name="i-lucide-chevron-right"
                class="size-3.5 shrink-0 text-[var(--tote-text-muted)] transition-transform duration-150"
                :class="isExpanded(`shared:${clip.id}`) ? 'rotate-90 text-[var(--tote-text)]' : ''"
              />
              <span class="tote-meta-mono w-8 shrink-0 font-mono text-[11px] font-medium text-[var(--tote-text-muted)]">
                {{ clipTypeLabel(clip) }}
              </span>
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
                  icon="i-lucide-arrow-up-right"
                  aria-label="Open in Clips preview"
                  @click="void store.openClipInPreview(clip)"
                />
              </UTooltip>
              <UTooltip text="Copy clip">
                <UButton
                  size="xs"
                  color="neutral"
                  variant="ghost"
                  icon="i-lucide-copy"
                  aria-label="Copy clip"
                  @click="void store.pasteClip(clip, { copyOnly: true })"
                />
              </UTooltip>
              <UTooltip text="Stop sharing with agents">
                <UButton
                  size="xs"
                  color="neutral"
                  variant="ghost"
                  icon="i-lucide-x"
                  aria-label="Stop sharing clip"
                  @click="void store.toggleMcpShared(clip)"
                />
              </UTooltip>
            </div>
          </div>

          <div
            v-if="isExpanded(`shared:${clip.id}`)"
            class="border-t border-[var(--tote-border)] bg-[var(--tote-surface)] px-3 py-2.5"
          >
            <div class="mb-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--tote-text-muted)]">
              <span class="tote-meta-mono font-mono tabular-nums">{{ clipSummaryMeta(clip) }}</span>
              <div class="flex items-center gap-1">
                <UButton
                  size="xs"
                  color="neutral"
                  variant="soft"
                  icon="i-lucide-copy"
                  @click="void store.pasteClip(clip, { copyOnly: true })"
                >
                  Copy
                </UButton>
                <UButton
                  size="xs"
                  color="primary"
                  variant="soft"
                  icon="i-lucide-arrow-up-right"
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
              class="max-h-64 max-w-full rounded-sm border border-[var(--tote-border)] object-contain"
            >
            <pre
              v-else
              dir="auto"
              class="max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-sm border border-[var(--tote-border)] bg-[var(--tote-bg)] p-2.5 font-mono text-xs leading-relaxed text-[var(--tote-text)] [overflow-wrap:anywhere]"
            >{{ clip.content }}</pre>
          </div>
        </div>
      </div>
    </div>

    <!-- Approved clients -->
    <div class="border-b border-[var(--tote-border)] px-4 py-3">
      <h2 class="mb-2 text-xs font-semibold text-[var(--tote-text)]">
        Clients
      </h2>
      <p v-if="store.mcpClients.value.length === 0" class="py-1 text-xs text-[var(--tote-text-muted)]">
        No MCP clients connected yet. New clients show up here the first time they connect and wait for your approval.
      </p>
      <div v-else class="divide-y divide-[var(--tote-border)] border-y border-[var(--tote-border)]">
        <div
          v-for="client in store.mcpClients.value"
          :key="client.id"
          class="flex items-center justify-between gap-3 py-2 text-xs"
        >
          <span class="min-w-0 truncate font-medium text-[var(--tote-text)]">{{ client.name }}</span>
          <label class="inline-flex shrink-0 cursor-pointer items-center gap-2 text-[var(--tote-text-muted)]">
            <span>{{ client.approved ? 'Approved' : 'Pending' }}</span>
            <USwitch
              :model-value="client.approved"
              size="xs"
              :aria-label="`Approve ${client.name}`"
              @update:model-value="(val) => void store.setMcpClientApproved(client.id, Boolean(val))"
            />
          </label>
        </div>
      </div>
    </div>

    <!-- Client configuration snippet -->
    <div class="border-b border-[var(--tote-border)] px-4 py-3">
      <div class="mb-2 flex items-center justify-between">
        <h2 class="text-xs font-semibold text-[var(--tote-text)]">
          Setup
        </h2>
        <UButton
          size="xs"
          color="neutral"
          variant="ghost"
          :icon="copiedConfig ? 'i-lucide-check' : 'i-lucide-copy'"
          @click="void copyConfigSnippet()"
        >
          {{ copiedConfig ? 'Copied' : 'Copy config' }}
        </UButton>
      </div>
      <p class="mb-2 text-[11px] text-[var(--tote-text-muted)]">
        Add this to any MCP client.
      </p>
      <pre class="tote-meta-mono max-w-full overflow-x-auto border border-[var(--tote-border)] bg-[var(--tote-surface)] p-2.5 font-mono text-[11px] leading-relaxed text-[var(--tote-text)]">{{ clientConfigSnippet }}</pre>
    </div>

    <!-- Audit log -->
    <div class="px-4 py-3">
      <div class="mb-2 flex items-center justify-between gap-2">
        <h2 class="text-xs font-semibold text-[var(--tote-text)]">
          Audit log
        </h2>
        <div class="flex flex-wrap items-center justify-end gap-2">
          <span
            v-if="!store.mcpAuditChainValid.value"
            class="text-[11px] text-[var(--tote-text-muted)]"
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

      <div v-else class="divide-y divide-[var(--tote-border)] border-y border-[var(--tote-border)]">
        <div
          v-for="entry in store.mcpAuditLog.value"
          :key="entry.id"
          class="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-1.5 text-[11px]"
        >
          <div class="flex min-w-0 flex-1 items-center gap-2">
            <span class="max-w-[180px] shrink-0 truncate font-mono text-[var(--tote-text)]">{{ entry.toolName }}</span>
            <span class="min-w-0 max-w-[140px] truncate text-[var(--tote-text-muted)]">{{ entry.clientName }}</span>
            <span v-if="entry.reason" class="min-w-0 flex-1 truncate text-[11px] text-[var(--tote-text-muted)]">
              ({{ entry.reason }})
            </span>
          </div>
          <div class="tote-meta-mono flex shrink-0 items-center gap-3 font-mono text-[11px] tabular-nums text-[var(--tote-text-muted)]">
            <span :class="entry.outcome === 'denied' || entry.outcome === 'error' ? 'text-[var(--tote-accent-text)]' : ''">
              {{ entry.outcome }}
            </span>
            <span v-if="entry.clipCount > 0">{{ entry.clipCount }}</span>
            <span>{{ formatRelativeAge(entry.timestamp) }}</span>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>
