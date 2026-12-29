<script setup lang="ts">
import type { Clip, TransformId } from '~/types/tote'
import { formatCollectionBreadcrumb } from '~/utils/collections'
import { clipTypeIcon, clipTypeLabel, formatBytes, formatRelativeAge, lineCount } from '~/utils/format'
import { containsHtmlMarkup, looksLikeTsvTable, looksWrappedTerminalText } from '~/utils/transforms'

const props = defineProps<{
  clip: Clip
  nowMs?: number
  editing: boolean
  copied?: boolean
  markdownCapable?: boolean
  markdownPreview?: boolean
  aiConfigured: boolean
  aiRunning: boolean
}>()

const emit = defineEmits<{
  copy: []
  transform: [id: TransformId]
  cleanup: []
  toggleEdit: []
  toggleMarkdownPreview: []
  pickCollection: []
  togglePin: []
  toggleMcp: []
}>()

const isJsonClip = computed(() =>
  !props.clip.summary
  && props.clip.kind !== 'image'
  && props.clip.kind !== 'file'
  && props.clip.language?.toLowerCase() === 'json',
)

const canConvertToMarkdown = computed(() => {
  if (props.clip.summary || props.clip.kind === 'image' || props.clip.kind === 'file') return false
  if (props.clip.htmlContent?.trim()) return true
  if (props.clip.language?.toLowerCase() === 'html') return true
  if (props.markdownCapable || props.clip.language?.toUpperCase() === 'MD') return false
  return containsHtmlMarkup(props.clip.content) || looksLikeTsvTable(props.clip.content)
})

const isWrappedTerminalClip = computed(() =>
  !props.clip.summary
  && (props.clip.kind === 'text' || props.clip.kind === 'code')
  && looksWrappedTerminalText(props.clip.content),
)

const isBundleClip = computed(() => props.clip.sourceApp === 'Context Bundle')
</script>

<template>
  <div class="flex flex-wrap items-center justify-between gap-2.5 border-b border-[var(--tote-border)] px-4 py-2.5">
    <div class="flex min-w-0 flex-wrap items-center gap-2 text-[11px] font-medium text-[var(--tote-text-muted)]">
      <UIcon
        :name="clipTypeIcon(props.clip)"
        class="size-[18px] shrink-0 text-[var(--tote-text-muted)]"
        :title="clipTypeLabel(props.clip)"
      />
      <template v-if="props.clip.kind === 'code' && props.clip.language">
        <span class="tote-meta-mono font-mono text-[var(--tote-text)]">{{ props.clip.language }}</span>
        <span class="h-3 w-px shrink-0 bg-[var(--tote-border-strong)]" aria-hidden="true" />
      </template>
      <span v-if="props.clip.kind === 'image' && props.clip.width && props.clip.height" class="tote-meta-mono font-mono tabular-nums">
        {{ props.clip.width }}×{{ props.clip.height }}
      </span>
      <span v-else-if="props.clip.kind === 'file'" class="tote-meta-mono font-mono tabular-nums">
        {{ props.clip.language || 'FILE' }}
      </span>
      <span v-else class="tote-meta-mono font-mono tabular-nums">
        {{ lineCount(props.clip.content) }} {{ lineCount(props.clip.content) === 1 ? 'line' : 'lines' }}
      </span>
      <span class="h-3 w-px shrink-0 bg-[var(--tote-border-strong)]" aria-hidden="true" />
      <span class="tote-meta-mono font-mono tabular-nums">{{ formatBytes(props.clip.byteSize) }}</span>
      <template v-if="props.clip.sourceApp">
        <span class="h-3 w-px shrink-0 bg-[var(--tote-border-strong)]" aria-hidden="true" />
        <span class="min-w-0 max-w-[110px] truncate">{{ props.clip.sourceApp }}</span>
      </template>
      <span class="h-3 w-px shrink-0 bg-[var(--tote-border-strong)]" aria-hidden="true" />
      <span class="tote-meta-mono font-mono tabular-nums">{{ formatRelativeAge(props.clip.updatedAt, props.nowMs) }}</span>
    </div>

    <div class="flex min-w-0 flex-wrap items-center gap-1">
      <UButton
        v-if="props.markdownCapable && !props.editing"
        size="xs"
        color="neutral"
        variant="ghost"
        :icon="props.markdownPreview ? 'i-coolicons-code-round' : 'i-coolicons-eye-round'"
        @click="emit('toggleMarkdownPreview')"
      >
        {{ props.markdownPreview ? 'Raw' : 'Preview' }}
      </UButton>
      <UTooltip v-if="isWrappedTerminalClip" text="Unwrap lines in clip and copy">
        <UButton
          size="xs"
          color="neutral"
          variant="ghost"
          icon="i-coolicons-text-wrap-round"
          :disabled="props.editing"
          @click="emit('transform', 'fix-wrapped-lines')"
        >
          Unwrap
        </UButton>
      </UTooltip>
      <UButton
        v-if="isJsonClip"
        size="xs"
        color="neutral"
        variant="ghost"
        icon="i-coolicons-braces-round"
        :disabled="props.editing"
        @click="emit('transform', 'json-pretty')"
      >
        Format JSON
      </UButton>
      <UButton
        v-if="canConvertToMarkdown"
        size="xs"
        color="neutral"
        variant="ghost"
        icon="i-coolicons-file-text-round"
        :disabled="props.editing"
        @click="emit('transform', 'html-to-markdown')"
      >
        To Markdown
      </UButton>
      <UButton
        v-if="props.clip.kind !== 'image' && props.clip.kind !== 'file'"
        size="xs"
        color="neutral"
        variant="ghost"
        icon="i-coolicons-shield-check-round"
        :disabled="props.editing"
        @click="emit('transform', 'redact-secrets')"
      >
        Redact
      </UButton>
      <UButton
        v-if="props.clip.kind !== 'image' && props.clip.kind !== 'file' && props.aiConfigured"
        size="xs"
        color="neutral"
        variant="ghost"
        icon="i-coolicons-sparkles-round"
        :loading="props.aiRunning"
        :disabled="props.aiRunning || props.editing"
        @click="emit('cleanup')"
      >
        {{ isBundleClip ? 'Polish bundle' : 'Clean up' }}
      </UButton>
      <UTooltip :text="props.copied ? 'Copied' : 'Copy clip (Ctrl+Enter)'">
        <UButton
          size="xs"
          color="primary"
          variant="soft"
          class="active:scale-[0.97] transition-[color,background-color,transform] duration-100"
          :aria-label="props.copied ? 'Copied' : 'Copy clip (Ctrl+Enter)'"
          @click="emit('copy')"
        >
          <template #leading>
            <Transition name="tote-icon-swap" mode="out-in">
              <UIcon v-if="props.copied" key="check" name="i-coolicons-check-round" class="size-[16px]" />
              <UIcon v-else key="copy" name="i-coolicons-copy-round" class="size-[16px]" />
            </Transition>
          </template>
          {{ props.copied ? 'Copied' : 'Copy' }}
        </UButton>
      </UTooltip>
      <span class="mx-0.5 h-3.5 w-px shrink-0 bg-[var(--tote-border)]" aria-hidden="true" />
      <UTooltip
        v-if="props.clip.kind !== 'image' && props.clip.kind !== 'file'"
        :text="props.editing ? 'Exit edit mode (Ctrl+E)' : 'Edit clip inline (Ctrl+E)'"
      >
        <UButton
          size="xs"
          :color="props.editing ? 'primary' : 'neutral'"
          :variant="props.editing ? 'soft' : 'ghost'"
          icon="i-coolicons-pencil-round"
          class="active:scale-[0.97] transition-[color,background-color,transform] duration-100"
          :aria-pressed="props.editing"
          :aria-label="props.editing ? 'Exit edit mode (Ctrl+E)' : 'Edit clip inline (Ctrl+E)'"
          @click="emit('toggleEdit')"
        />
      </UTooltip>
      <UTooltip :text="props.clip.collection ? `Collection: ${formatCollectionBreadcrumb(props.clip.collection)}` : 'Set collection'">
        <UButton
          size="xs"
          :color="props.clip.collection ? 'primary' : 'neutral'"
          :variant="props.clip.collection ? 'soft' : 'ghost'"
          :icon="props.clip.collection ? 'i-coolicons-folder-duotone-round' : 'i-coolicons-folder-round'"
          class="active:scale-[0.97] transition-[color,background-color,transform] duration-100"
          :aria-label="props.clip.collection ? `Collection: ${formatCollectionBreadcrumb(props.clip.collection)}` : 'Set collection'"
          @click="emit('pickCollection')"
        />
      </UTooltip>
      <UTooltip :text="props.clip.pinned ? 'Unpin clip (Ctrl+P)' : 'Pin clip (Ctrl+P)'">
        <UButton
          size="xs"
          :color="props.clip.pinned ? 'primary' : 'neutral'"
          :variant="props.clip.pinned ? 'soft' : 'ghost'"
          :icon="props.clip.pinned ? 'i-coolicons-pin-duotone-round' : 'i-coolicons-pin-round'"
          class="active:scale-[0.97] transition-[color,background-color,transform] duration-100"
          :aria-pressed="props.clip.pinned"
          :aria-label="props.clip.pinned ? 'Unpin clip (Ctrl+P)' : 'Pin clip (Ctrl+P)'"
          @click="emit('togglePin')"
        />
      </UTooltip>
      <UTooltip :text="props.clip.mcpShared ? 'Stop sharing with agents' : 'Share with agents'">
        <UButton
          size="xs"
          :color="props.clip.mcpShared ? 'primary' : 'neutral'"
          :variant="props.clip.mcpShared ? 'soft' : 'ghost'"
          :icon="props.clip.mcpShared ? 'i-coolicons-plug-connected-duotone-round' : 'i-coolicons-plug-connected-round'"
          class="active:scale-[0.97] transition-[color,background-color,transform] duration-100"
          :aria-pressed="props.clip.mcpShared"
          :aria-label="props.clip.mcpShared ? 'Stop sharing with agents' : 'Share with agents'"
          @click="emit('toggleMcp')"
        />
      </UTooltip>
    </div>
  </div>
</template>
