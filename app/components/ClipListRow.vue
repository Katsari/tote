<script setup lang="ts">
import type { Clip } from '~/types/tote'
import { resolveImageSrc } from '~/composables/useToteBridge'
import { handleClipDragStart } from '~/utils/drag'
import { clipTypeLabel, formatExpiryRemaining, formatRelativeAge, imageClipLabel } from '~/utils/format'

const props = defineProps<{
  clip: Clip
  index: number
  start: number
  selected: boolean
  pulsed?: boolean
  copied?: boolean
  previewOpen: boolean
  bundleActive: boolean
  bundlePos: number
  nowMs: number
}>()

const emit = defineEmits<{
  select: [clip: Clip]
  openPreview: [clip: Clip]
  toggleBundle: [clip: Clip]
  quickCopy: [clip: Clip]
  contextmenu: [clip: Clip, event: MouseEvent]
}>()

const imageSrc = computed(() =>
  props.clip.kind === 'image' ? resolveImageSrc(props.clip.imagePath) : null,
)
const imageFailed = ref(false)

watch(imageSrc, () => {
  imageFailed.value = false
})
</script>

<template>
  <div
    :id="`tote-clip-${props.clip.id}`"
    role="option"
    :aria-selected="props.selected"
    draggable="true"
    class="group absolute left-0 top-0 flex h-9 w-full cursor-pointer select-none items-center gap-2.5 overflow-hidden border-b border-[var(--tote-border)] px-3 text-[13px] transition-colors duration-100"
    :class="[
      props.selected
        ? 'bg-[var(--tote-surface-selected)] text-[var(--tote-text)]'
        : 'bg-transparent text-[var(--tote-text)] hover:bg-[var(--tote-surface-hover)]',
      props.pulsed ? 'tote-row-pulse' : '',
    ]"
    :style="{ transform: `translateY(${props.start}px)` }"
    @click="emit('select', props.clip)"
    @dblclick="emit('openPreview', props.clip)"
    @contextmenu.prevent.stop="emit('contextmenu', props.clip, $event)"
    @dragstart="handleClipDragStart(props.clip, $event)"
  >
      <!-- 1-9 instant-paste slot hint (or bundle selection toggle when active) -->
      <button
        v-if="props.bundleActive"
        type="button"
        class="tote-meta-mono flex h-4 w-4 shrink-0 cursor-pointer items-center justify-center rounded-xs border font-mono text-[11px] tabular-nums transition-colors duration-100"
        :class="
          props.bundlePos > 0
            ? 'border-[var(--tote-accent)] bg-[var(--tote-accent)] text-[var(--tote-bg)]'
            : 'border-[var(--tote-border-strong)] text-transparent hover:border-[var(--tote-text-muted)]'
        "
        :aria-label="props.bundlePos > 0 ? 'Remove clip from bundle' : 'Add clip to bundle'"
        @click.stop="emit('toggleBundle', props.clip)"
      >
        {{ props.bundlePos || '' }}
      </button>
      <span
        v-else
        class="tote-meta-mono w-4 shrink-0 text-right font-mono text-[11px] tabular-nums transition-colors duration-100"
        :class="props.selected ? 'font-semibold text-[var(--tote-accent-text)]' : 'text-[var(--tote-text-muted)]'"
      >
        {{ props.index < 9 ? props.index + 1 : '' }}
      </span>

      <!-- Thumbnail / color swatch / quiet type label -->
      <span class="flex w-9 shrink-0 items-center">
        <img
          v-if="imageSrc && !imageFailed"
          :src="imageSrc"
          alt=""
          width="24"
          height="24"
          loading="lazy"
          decoding="async"
          draggable="false"
          class="h-6 w-6 rounded-xs border border-[var(--tote-border-strong)] object-cover"
          @error="imageFailed = true"
        >
        <span
          v-else-if="props.clip.kind === 'image'"
          class="flex h-6 w-6 items-center justify-center rounded-xs border border-[var(--tote-border-strong)] bg-[var(--tote-surface-subtle)] text-[var(--tote-text-muted)]"
          title="Image file not found on disk"
          aria-label="Image file not found on disk"
        >
          <UIcon name="i-lucide-image-off" class="size-3.5" />
        </span>
        <span
          v-else-if="props.clip.kind === 'color'"
          class="inline-block h-3.5 w-3.5 rounded-xs border border-[var(--tote-border-strong)]"
          :style="{ backgroundColor: props.clip.content.trim() }"
        />
        <span
          v-else
          class="tote-meta-mono max-w-[36px] truncate font-mono text-[11px] font-medium tracking-[0.02em] transition-colors duration-100"
          :class="props.selected ? 'text-[var(--tote-accent-text)]' : 'text-[var(--tote-text-muted)]'"
        >
          {{ clipTypeLabel(props.clip) }}
        </span>
      </span>

      <!-- Single-line preview -->
      <span
        dir="auto"
        class="min-w-0 flex-1 truncate"
        :class="props.clip.kind === 'code' || props.clip.kind === 'color' ? 'font-mono' : ''"
      >
        {{ props.clip.kind === 'image' ? imageClipLabel(props.clip) : props.clip.preview }}
      </span>

      <!-- Metadata: OTP countdown, collection, source app, pin, MCP, age -->
      <span class="flex shrink-0 items-center gap-2 text-[11px] text-[var(--tote-text-muted)]">
        <span
          v-if="props.clip.expiresAt && !props.clip.pinned"
          class="tote-meta-mono font-mono tabular-nums text-[var(--tote-accent-text)]"
        >
          {{ formatExpiryRemaining(props.clip.expiresAt, props.nowMs) }}
        </span>
        <span
          v-else-if="props.clip.collection && !props.previewOpen"
          class="hidden max-w-[90px] truncate md:inline"
        >
          {{ props.clip.collection }}
        </span>
        <span
          v-if="props.clip.sourceApp && !props.previewOpen"
          class="hidden max-w-[80px] truncate lg:inline"
        >
          {{ props.clip.sourceApp }}
        </span>
        <UIcon
          v-if="props.clip.pinned"
          name="i-lucide-pin"
          class="size-3 text-[var(--tote-accent)]"
        />
        <UIcon
          v-if="props.clip.mcpShared"
          name="i-lucide-plug"
          class="size-3 text-[var(--tote-text-muted)]"
        />
        <span class="relative flex h-6 w-7 shrink-0 items-center justify-end">
          <span
            class="tote-meta-mono w-7 text-right font-mono tabular-nums transition-opacity duration-100"
            :class="props.copied || props.pulsed ? 'opacity-0' : 'opacity-100 group-hover:opacity-0 group-focus-within:opacity-0'"
          >
            {{ formatRelativeAge(props.clip.updatedAt, props.nowMs) }}
          </span>
          <button
            type="button"
            class="absolute inset-0 inline-flex cursor-pointer items-center justify-center rounded-sm transition-[opacity,color,background-color] duration-100 hover:bg-[var(--tote-surface-subtle)] hover:text-[var(--tote-text)] focus-visible:opacity-100"
            :class="
              props.copied || props.pulsed
                ? 'opacity-100 text-[var(--tote-accent-text)]'
                : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'
            "
            title="Copy clip"
            aria-label="Copy clip"
            @click.stop="emit('quickCopy', props.clip)"
            @dblclick.stop
          >
            <UIcon
              :name="props.copied || props.pulsed ? 'i-lucide-check' : 'i-lucide-copy'"
              class="size-3.5"
            />
          </button>
        </span>
      </span>
  </div>
</template>
