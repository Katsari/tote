<script setup lang="ts">
import type { DropdownMenuItem } from '@nuxt/ui'
import type { ExportImageFormat } from '~/utils/imageEditor'

const props = defineProps<{
  outputWidth: number
  outputHeight: number
  canUndo: boolean
  canRedo: boolean
  hasAnyEdits: boolean
  hasSavedOriginal: boolean
  hasUnsavedChanges: boolean
  saving: boolean
  disabled: boolean
  saveMenuOpen: boolean
}>()

const emit = defineEmits<{
  'close': []
  'undo': []
  'redo': []
  'clear': []
  'copy': []
  'save': []
  'save-as-new': []
  'save-and-paste': []
  'export-file': [format: ExportImageFormat]
  'flatten': []
  'revert': []
  'update:saveMenuOpen': [open: boolean]
}>()

const saveMenuOpenModel = computed({
  get: () => props.saveMenuOpen,
  set: (v: boolean) => emit('update:saveMenuOpen', v),
})

const saveMenuItems = computed<DropdownMenuItem[][]>(() => {
  const fileGroup: DropdownMenuItem[] = [
    {
      label: 'Save as PNG…',
      icon: 'i-coolicons-download-round',
      onSelect: () => emit('export-file', 'png'),
    },
    {
      label: 'Save as WebP…',
      icon: 'i-coolicons-download-round',
      onSelect: () => emit('export-file', 'webp'),
    },
    {
      label: 'Save as JPEG…',
      icon: 'i-coolicons-download-round',
      onSelect: () => emit('export-file', 'jpg'),
    },
  ]

  const clipGroup: DropdownMenuItem[] = [
    {
      label: 'Save as new clip',
      icon: 'i-coolicons-copy-round',
      onSelect: () => emit('save-as-new'),
    },
  ]

  if (props.hasAnyEdits || props.hasSavedOriginal) {
    clipGroup.push({
      label: 'Flatten permanently',
      icon: 'i-coolicons-layers-round',
      onSelect: () => emit('flatten'),
    })
  }

  if (props.hasSavedOriginal) {
    clipGroup.push({
      label: 'Revert to original',
      icon: 'i-coolicons-rotate-left-round',
      onSelect: () => emit('revert'),
    })
  }

  return [fileGroup, clipGroup]
})
</script>

<template>
  <header class="flex h-11 shrink-0 items-center justify-between gap-3 border-b border-[var(--tote-border)] bg-[var(--tote-surface)] px-3">
    <div class="flex items-center gap-2">
      <UButton
        size="xs"
        color="neutral"
        variant="ghost"
        @click="emit('close')"
      >
        Close
        <template #trailing>
          <UKbd value="Esc" size="sm" />
        </template>
      </UButton>
    </div>

    <div class="flex items-center gap-2">
      <span
        v-if="outputWidth > 0 && outputHeight > 0"
        class="hidden font-mono text-[11px] tabular-nums text-[var(--tote-text-muted)] sm:inline"
      >
        {{ outputWidth }}×{{ outputHeight }}
      </span>
      <span
        v-if="hasSavedOriginal || hasUnsavedChanges"
        class="hidden rounded-sm bg-[var(--tote-surface-subtle)] px-1.5 py-0.5 text-[11px] text-[var(--tote-text-muted)] md:inline"
      >
        {{ hasUnsavedChanges ? 'Unsaved' : 'Editable' }}
      </span>

      <div class="mx-0.5 h-3.5 w-px bg-[var(--tote-border)]" />

      <div class="flex items-center gap-0.5">
        <UTooltip text="Undo (Ctrl+Z)">
          <UButton
            size="xs"
            color="neutral"
            variant="ghost"
            icon="i-coolicons-undo-round"
            :disabled="!canUndo"
            aria-label="Undo"
            @click="emit('undo')"
          />
        </UTooltip>
        <UTooltip text="Redo (Ctrl+Shift+Z)">
          <UButton
            size="xs"
            color="neutral"
            variant="ghost"
            icon="i-coolicons-redo-round"
            :disabled="!canRedo"
            aria-label="Redo"
            @click="emit('redo')"
          />
        </UTooltip>
        <UTooltip v-if="hasAnyEdits" text="Clear all edits">
          <UButton
            size="xs"
            color="neutral"
            variant="ghost"
            icon="i-coolicons-trash-round"
            aria-label="Clear all edits"
            @click="emit('clear')"
          />
        </UTooltip>
      </div>
    </div>

    <div class="flex items-center gap-1.5">
      <UTooltip text="Copy flattened image (Ctrl+C)">
        <UButton
          size="xs"
          color="neutral"
          variant="ghost"
          icon="i-coolicons-copy-round"
          :disabled="saving || disabled"
          @click="emit('copy')"
        >
          <span class="hidden sm:inline">Copy</span>
        </UButton>
      </UTooltip>

      <UFieldGroup size="xs" class="items-stretch">
        <UTooltip text="Save to clip (Ctrl+S)">
          <UButton
            size="xs"
            color="neutral"
            variant="outline"
            icon="i-coolicons-save-round"
            :loading="saving"
            :disabled="saving || disabled"
            @click="emit('save')"
          >
            Save
          </UButton>
        </UTooltip>
        <UDropdownMenu v-model:open="saveMenuOpenModel" :items="saveMenuItems" :content="{ align: 'end', sideOffset: 6 }">
          <UButton
            size="xs"
            color="neutral"
            variant="outline"
            icon="i-coolicons-chevron-down-round"
            :disabled="saving || disabled"
            aria-label="More save options"
          />
        </UDropdownMenu>
      </UFieldGroup>

      <UTooltip text="Save, copy, and paste (Ctrl+Enter)">
        <UButton
          size="xs"
          color="primary"
          variant="solid"
          icon="i-coolicons-clipboard-check-round"
          :loading="saving"
          :disabled="saving || disabled"
          @click="emit('save-and-paste')"
        >
          Save &amp; Paste
        </UButton>
      </UTooltip>
    </div>
  </header>
</template>
