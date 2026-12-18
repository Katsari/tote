<script setup lang="ts">
import type { CommandPaletteGroup } from '@nuxt/ui'
import type { TransformGroup } from '~/types/tote'
import { writeSystemClipboard } from '~/composables/useToteBridge'
import { AI_CLIP_TRANSFORMS } from '~/utils/aiConfig'
import { formatUserError } from '~/utils/format'
import { TRANSFORMS } from '~/utils/transforms'

const store = useToteStore()
const toast = useToast()
const replaceInPlace = ref(false)

const open = computed({
  get: () => store.paletteOpen.value,
  set: (val: boolean) => {
    store.paletteOpen.value = val
  },
})

const GROUP_ORDER: TransformGroup[] = ['Privacy', 'Format', 'Encode', 'Text & Code']

const groups = computed<CommandPaletteGroup[]>(() => {
  const base: CommandPaletteGroup[] = GROUP_ORDER.map(groupName => ({
    id: groupName.toLowerCase().replace(/\s+/g, '-'),
    label: groupName,
    items: TRANSFORMS.filter(t => t.group === groupName).map(t => ({
      id: t.id,
      label: t.label,
      suffix: t.description,
      icon: t.icon,
      kbds: t.shortcut,
      onSelect: async () => {
        const clip = store.selectedClip.value
        if (!clip || clip.kind === 'image') return
        open.value = false
        await store.applyTransform(clip, t.id, replaceInPlace.value ? 'replace' : 'copy')
      },
    })),
  }))

  const aiConfigured = store.aiConfigured.value
  base.push({
    id: 'ai-byok',
    label: 'AI',
    items: AI_CLIP_TRANSFORMS.map(action => ({
      id: `ai-${action.id}`,
      label: action.label,
      suffix: aiConfigured ? action.description : `${action.description} (Settings)`,
      icon: action.icon,
      disabled: aiConfigured && store.aiRunning.value,
      onSelect: async () => {
        if (!store.aiConfigured.value) {
          open.value = false
          store.settingsOpen.value = true
          toast.add({ title: 'Set up an AI provider in Settings to run AI transforms' })
          return
        }
        const clip = store.selectedClip.value
        if (!clip || clip.kind === 'image') return
        open.value = false
        const output = await store.runAiAction(action.id, { text: clip.content })
        if (!output) return
        if (replaceInPlace.value) {
          await store.updateClipContent(clip, output)
        }
        else {
          try {
            await writeSystemClipboard(output)
            store.triggerClipPulse(clip.id)
            store.triggerClipCopied(clip.id)
            toast.add({ title: 'Copied', description: action.label })
          }
          catch (err) {
            toast.add({
              title: 'Copy failed',
              description: formatUserError(err, 'Try copying it again.'),
              color: 'error',
            })
          }
        }
      },
    })),
  })

  return base
})
</script>

<template>
  <UModal v-model:open="open" :ui="{ content: 'max-w-xl overflow-hidden p-0' }">
    <template #content>
      <div class="flex min-w-0 flex-col bg-[var(--tote-surface)]">
        <UCommandPalette
          :groups="groups"
          placeholder="Search transforms for the selected clip..."
          :virtualize="{ estimateSize: 36 }"
          :ui="{
            item: 'data-highlighted:not-data-disabled:before:bg-[var(--tote-surface-hover)]',
            itemLabel: 'min-w-0 truncate',
            itemLabelSuffix: 'min-w-0 truncate',
          }"
          class="h-80"
        />
        <div class="flex items-center justify-between gap-2 border-t border-[var(--tote-border)] px-3 py-2 text-xs text-[var(--tote-text-muted)]">
          <span dir="auto" class="min-w-0 truncate">
            {{ store.selectedClip.value ? Array.from(store.selectedClip.value.preview).slice(0, 80).join('') : 'No clip selected' }}
          </span>
          <label class="inline-flex shrink-0 cursor-pointer items-center gap-2">
            <span>Replace clip</span>
            <USwitch v-model="replaceInPlace" size="xs" />
          </label>
        </div>
      </div>
    </template>
  </UModal>
</template>
