<script setup lang="ts">
import type { Clip } from '~/types/tote'
import { formatCollectionBreadcrumb } from '~/utils/collections'

const props = defineProps<{
  clip: Clip | null
  x: number
  y: number
  previewOpen: boolean
  inBundle: boolean
}>()

const emit = defineEmits<{
  close: []
  paste: [clip: Clip]
  pastePlain: [clip: Clip]
  copyOnly: [clip: Clip]
  togglePreview: [clip: Clip]
  transform: [clip: Clip]
  redactAndCopy: [clip: Clip]
  togglePin: [clip: Clip]
  toggleBundle: [clip: Clip]
  toggleMcp: [clip: Clip]
  pickCollection: [clip: Clip]
  delete: [clip: Clip]
}>()

const menuRef = ref<HTMLElement | null>(null)
const pos = ref({ left: 0, top: 0 })

function updatePosition() {
  if (!props.clip) return
  const pad = 8
  const el = menuRef.value
  const w = el?.offsetWidth || 220
  const h = el?.offsetHeight || 340
  const maxX = Math.max(pad, window.innerWidth - w - pad)
  const maxY = Math.max(pad, window.innerHeight - h - pad)
  pos.value = {
    left: Math.min(Math.max(pad, props.x), maxX),
    top: Math.min(Math.max(pad, props.y), maxY),
  }
}

watch(() => [props.clip?.id, props.x, props.y], () => {
  if (!props.clip) return
  pos.value = { left: props.x, top: props.y }
  nextTick(updatePosition)
}, { immediate: true })

function handleWindowPointerDown(event: MouseEvent) {
  if (!props.clip) return
  if (menuRef.value && event.target instanceof Node && menuRef.value.contains(event.target)) return
  emit('close')
}

function handleWindowKeydown(event: KeyboardEvent) {
  if (!props.clip) return
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    emit('close')
  }
}

onMounted(() => {
  window.addEventListener('mousedown', handleWindowPointerDown, true)
  window.addEventListener('keydown', handleWindowKeydown, true)
})

onBeforeUnmount(() => {
  window.removeEventListener('mousedown', handleWindowPointerDown, true)
  window.removeEventListener('keydown', handleWindowKeydown, true)
})

function run(fn: () => void) {
  fn()
  emit('close')
}
</script>

<template>
  <Teleport to="body">
    <div
      v-if="props.clip"
      ref="menuRef"
      role="menu"
      class="fixed z-50 min-w-[216px] rounded-md border border-[var(--tote-border-strong)] bg-[var(--tote-surface)] p-1 text-xs text-[var(--tote-text)] shadow-[var(--tote-shadow-popover)]"
      :style="{ left: `${pos.left}px`, top: `${pos.top}px` }"
      @contextmenu.prevent
    >
      <button
        type="button"
        role="menuitem"
        class="flex w-full items-center justify-between gap-3 rounded-sm px-2 py-1.5 text-left transition-colors hover:bg-[var(--ui-bg-elevated)]"
        @click="run(() => emit('paste', props.clip!))"
      >
        <span class="flex items-center gap-2">
          <UIcon name="i-coolicons-paste-round" class="size-3.5 text-[var(--tote-text-muted)]" />
          <span>Paste</span>
        </span>
        <UKbd value="enter" size="sm" />
      </button>
      <button
        type="button"
        role="menuitem"
        class="flex w-full items-center justify-between gap-3 rounded-sm px-2 py-1.5 text-left transition-colors hover:bg-[var(--ui-bg-elevated)]"
        @click="run(() => emit('pastePlain', props.clip!))"
      >
        <span class="flex items-center gap-2">
          <UIcon name="i-coolicons-eraser-round" class="size-3.5 text-[var(--tote-text-muted)]" />
          <span>{{ props.clip.kind === 'image' ? 'Paste file path' : 'Paste as plain text' }}</span>
        </span>
        <span class="inline-flex items-center gap-0.5">
          <UKbd value="shift" size="sm" />
          <UKbd value="enter" size="sm" />
        </span>
      </button>
      <button
        type="button"
        role="menuitem"
        class="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left transition-colors hover:bg-[var(--ui-bg-elevated)]"
        @click="run(() => emit('copyOnly', props.clip!))"
      >
        <UIcon name="i-coolicons-copy-round" class="size-3.5 text-[var(--tote-text-muted)]" />
        <span>Copy only</span>
      </button>

      <div class="my-1 border-t border-[var(--tote-border)]" />

      <button
        type="button"
        role="menuitem"
        class="flex w-full items-center justify-between gap-3 rounded-sm px-2 py-1.5 text-left transition-colors hover:bg-[var(--ui-bg-elevated)]"
        @click="run(() => emit('togglePreview', props.clip!))"
      >
        <span class="flex items-center gap-2">
          <UIcon name="i-coolicons-panel-right-round" class="size-3.5 text-[var(--tote-text-muted)]" />
          <span>{{ props.previewOpen ? 'Hide preview' : 'Show preview' }}</span>
        </span>
        <span class="inline-flex items-center gap-0.5">
          <UKbd value="ctrl" size="sm" />
          <UKbd value="space" size="sm" />
        </span>
      </button>
      <button
        v-if="props.clip.kind !== 'image'"
        type="button"
        role="menuitem"
        class="flex w-full items-center justify-between gap-3 rounded-sm px-2 py-1.5 text-left transition-colors hover:bg-[var(--ui-bg-elevated)]"
        @click="run(() => emit('transform', props.clip!))"
      >
        <span class="flex items-center gap-2">
          <UIcon name="i-coolicons-magic-wand-round" class="size-3.5 text-[var(--tote-text-muted)]" />
          <span>Transform...</span>
        </span>
        <span class="inline-flex items-center gap-0.5">
          <UKbd value="ctrl" size="sm" />
          <UKbd value="K" size="sm" />
        </span>
      </button>
      <button
        v-if="props.clip.kind !== 'image'"
        type="button"
        role="menuitem"
        class="flex w-full items-center justify-between gap-3 rounded-sm px-2 py-1.5 text-left transition-colors hover:bg-[var(--ui-bg-elevated)]"
        @click="run(() => emit('redactAndCopy', props.clip!))"
      >
        <span class="flex items-center gap-2">
          <UIcon name="i-coolicons-shield-check-round" class="size-3.5 text-[var(--tote-text-muted)]" />
          <span>Redact and copy</span>
        </span>
        <span class="inline-flex items-center gap-0.5">
          <UKbd value="ctrl" size="sm" />
          <UKbd value="R" size="sm" />
        </span>
      </button>

      <div class="my-1 border-t border-[var(--tote-border)]" />

      <button
        type="button"
        role="menuitem"
        class="flex w-full items-center justify-between gap-3 rounded-sm px-2 py-1.5 text-left transition-colors hover:bg-[var(--ui-bg-elevated)]"
        @click="run(() => emit('pickCollection', props.clip!))"
      >
        <span class="flex min-w-0 items-center gap-2">
          <UIcon name="i-coolicons-folder-round" class="size-3.5 shrink-0 text-[var(--tote-text-muted)]" />
          <span class="truncate">
            {{ props.clip.collection ? `Collection: ${formatCollectionBreadcrumb(props.clip.collection)}` : 'Set collection...' }}
          </span>
        </span>
      </button>
      <button
        type="button"
        role="menuitem"
        class="flex w-full items-center justify-between gap-3 rounded-sm px-2 py-1.5 text-left transition-colors hover:bg-[var(--ui-bg-elevated)]"
        @click="run(() => emit('togglePin', props.clip!))"
      >
        <span class="flex items-center gap-2">
          <UIcon :name="props.clip.pinned ? 'i-coolicons-pin-off-round' : 'i-coolicons-pin-round'" class="size-3.5 text-[var(--tote-text-muted)]" />
          <span>{{ props.clip.pinned ? 'Unpin' : 'Pin' }}</span>
        </span>
        <span class="inline-flex items-center gap-0.5">
          <UKbd value="ctrl" size="sm" />
          <UKbd value="P" size="sm" />
        </span>
      </button>
      <button
        type="button"
        role="menuitem"
        class="flex w-full items-center justify-between gap-3 rounded-sm px-2 py-1.5 text-left transition-colors hover:bg-[var(--ui-bg-elevated)]"
        @click="run(() => emit('toggleBundle', props.clip!))"
      >
        <span class="flex items-center gap-2">
          <UIcon name="i-coolicons-layers-round" class="size-3.5 text-[var(--tote-text-muted)]" />
          <span>{{ props.inBundle ? 'Remove from bundle' : 'Add to bundle' }}</span>
        </span>
        <span class="inline-flex items-center gap-0.5">
          <UKbd value="ctrl" size="sm" />
          <UKbd value="B" size="sm" />
        </span>
      </button>
      <button
        type="button"
        role="menuitem"
        class="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left transition-colors hover:bg-[var(--ui-bg-elevated)]"
        @click="run(() => emit('toggleMcp', props.clip!))"
      >
        <UIcon name="i-coolicons-plug-round" class="size-3.5 text-[var(--tote-text-muted)]" />
        <span>{{ props.clip.mcpShared ? 'Stop sharing with agents' : 'Share with agents' }}</span>
      </button>

      <div class="my-1 border-t border-[var(--tote-border)]" />

      <button
        type="button"
        role="menuitem"
        class="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-[var(--tote-danger)] transition-colors hover:bg-[color-mix(in_srgb,var(--tote-danger)_12%,transparent)]"
        @click="run(() => emit('delete', props.clip!))"
      >
        <UIcon name="i-coolicons-trash-round" class="size-3.5" />
        <span>Delete</span>
      </button>
    </div>
  </Teleport>
</template>
