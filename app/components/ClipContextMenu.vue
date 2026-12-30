<script setup lang="ts">
import type { ContextMenuItem } from '@nuxt/ui'
import type { Clip } from '~/types/tote'
import { isTauri } from '~/composables/useToteBridge'
import { formatCollectionBreadcrumb } from '~/utils/collections'

const props = defineProps<{
  clip: Clip | null
  previewOpen: boolean
  inBundle: boolean
}>()

const emit = defineEmits<{
  paste: [clip: Clip]
  pastePlain: [clip: Clip]
  copyOnly: [clip: Clip]
  revealInFileManager: [clip: Clip]
  togglePreview: [clip: Clip]
  transform: [clip: Clip]
  redactAndCopy: [clip: Clip]
  togglePin: [clip: Clip]
  toggleBundle: [clip: Clip]
  toggleMcp: [clip: Clip]
  pickCollection: [clip: Clip]
  delete: [clip: Clip]
}>()

const items = computed<ContextMenuItem[][]>(() => {
  const clip = props.clip
  if (!clip) return []

  const pasteGroup: ContextMenuItem[] = [
    {
      label: 'Paste',
      icon: 'i-coolicons-paste-round',
      kbds: ['enter'],
      onSelect: () => emit('paste', clip),
    },
    {
      label: clip.kind === 'image' || clip.kind === 'file' ? 'Paste file path' : 'Paste as plain text',
      icon: 'i-coolicons-eraser-round',
      kbds: ['shift', 'enter'],
      onSelect: () => emit('pastePlain', clip),
    },
    {
      label: 'Copy only',
      icon: 'i-coolicons-copy-round',
      kbds: ['ctrl', 'enter'],
      onSelect: () => emit('copyOnly', clip),
    },
  ]

  const canRevealLocalFile = clip.kind === 'file'
    || (clip.kind === 'image' && Boolean(clip.imagePath && !clip.imagePath.startsWith('data:')))

  const previewAndTransformGroup: ContextMenuItem[] = [
    {
      label: props.previewOpen ? 'Hide preview' : 'Show preview',
      icon: 'i-coolicons-panel-right-round',
      kbds: ['ctrl', 'space'],
      onSelect: () => emit('togglePreview', clip),
    },
  ]

  if (isTauri() && canRevealLocalFile) {
    previewAndTransformGroup.push({
      label: 'Show in file manager',
      icon: 'i-coolicons-folder-open-round',
      onSelect: () => emit('revealInFileManager', clip),
    })
  }

  if (clip.kind !== 'image' && clip.kind !== 'file') {
    previewAndTransformGroup.push(
      {
        label: 'Transform...',
        icon: 'i-coolicons-magic-wand-round',
        kbds: ['ctrl', 'K'],
        onSelect: () => emit('transform', clip),
      },
      {
        label: 'Redact and copy',
        icon: 'i-coolicons-shield-check-round',
        onSelect: () => emit('redactAndCopy', clip),
      },
    )
  }

  const organizeGroup: ContextMenuItem[] = [
    {
      label: clip.collection
        ? `Collection: ${formatCollectionBreadcrumb(clip.collection)}`
        : 'Set collection...',
      icon: 'i-coolicons-folder-round',
      onSelect: () => emit('pickCollection', clip),
    },
    {
      label: clip.pinned ? 'Unpin' : 'Pin',
      icon: clip.pinned ? 'i-coolicons-pin-off-round' : 'i-coolicons-pin-round',
      kbds: ['ctrl', 'P'],
      onSelect: () => emit('togglePin', clip),
    },
    {
      label: props.inBundle ? 'Remove from bundle' : 'Add to bundle',
      icon: 'i-coolicons-layers-round',
      kbds: ['ctrl', 'B'],
      onSelect: () => emit('toggleBundle', clip),
    },
    {
      label: clip.mcpShared ? 'Stop sharing with agents' : 'Share with agents',
      icon: 'i-coolicons-plug-round',
      onSelect: () => emit('toggleMcp', clip),
    },
  ]

  const dangerGroup: ContextMenuItem[] = [
    {
      label: 'Delete',
      icon: 'i-coolicons-trash-round',
      color: 'error',
      onSelect: () => emit('delete', clip),
    },
  ]

  return [pasteGroup, previewAndTransformGroup, organizeGroup, dangerGroup]
})

const menuUi = {
  content: 'min-w-[216px] rounded-md border border-[var(--tote-border-strong)] bg-[var(--tote-surface)] p-1 text-xs shadow-[var(--tote-shadow-popover)] ring-0',
  separator: 'my-1 bg-[var(--tote-border)]',
  item: 'rounded-sm px-2 py-1.5 text-xs',
  itemLeadingIcon: 'size-3.5',
  itemLabel: 'truncate',
}
</script>

<template>
  <UContextMenu
    :items="items"
    size="xs"
    :ui="menuUi"
  >
    <slot />
  </UContextMenu>
</template>
