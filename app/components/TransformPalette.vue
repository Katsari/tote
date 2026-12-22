<script setup lang="ts">
import type { CommandPaletteGroup } from '@nuxt/ui'
import type { AiActionId, Clip, TransformGroup } from '~/types/tote'
import { writeSystemClipboard } from '~/composables/useToteBridge'
import { resolveModelForAction, suggestAiActionOrder } from '~/utils/aiConfig'
import { formatUserError } from '~/utils/format'
import { TRANSFORMS } from '~/utils/transforms'

const store = useToteStore()
const toast = useToast()

const open = computed({
  get: () => store.paletteOpen.value,
  set: (val: boolean) => {
    store.paletteOpen.value = val
  },
})

const GROUP_ORDER: TransformGroup[] = ['Format', 'Privacy', 'Text & Code', 'Encode']

const customPromptText = ref('')
const previewOpen = ref(false)
const previewTitle = ref('')
const previewModelLabel = ref('')
const previewOutput = ref('')
const previewError = ref<string | null>(null)
const previewRunning = ref(false)
const previewTargetClip = ref<Clip | null>(null)
const previewActionIcon = ref('i-coolicons-sparkles-round')

let activeAbort: AbortController | null = null
let lastRequest: {
  actionId: AiActionId
  label: string
  icon: string
  clip: Clip
  customPrompt?: string
} | null = null

function cancelActiveAi() {
  if (activeAbort) {
    activeAbort.abort()
    activeAbort = null
  }
}

onBeforeUnmount(cancelActiveAi)

async function launchAiPreview(
  actionId: AiActionId,
  label: string,
  icon: string,
  clip: Clip,
  customPrompt?: string,
) {
  if (!store.aiConfigured.value) {
    open.value = false
    store.openSettings('ai')
    toast.add({ title: 'Set up an AI provider in Settings to run AI transforms' })
    return
  }

  cancelActiveAi()
  const controller = new AbortController()
  activeAbort = controller
  lastRequest = { actionId, label, icon, clip, customPrompt }

  open.value = false
  previewTitle.value = label
  previewActionIcon.value = icon
  previewTargetClip.value = clip
  previewModelLabel.value = resolveModelForAction(actionId, store.appSettings.value)
  previewOutput.value = ''
  previewError.value = null
  previewRunning.value = true
  previewOpen.value = true

  try {
    const finalOutput = await store.runAiAction(
      actionId,
      { text: clip.content, customPrompt },
      {
        signal: controller.signal,
        silentError: true,
        onChunk: (accumulated) => {
          previewOutput.value = accumulated
        },
      },
    )
    if (finalOutput !== null && !previewOutput.value) {
      previewOutput.value = finalOutput
    }
  }
  catch (err) {
    previewError.value = formatUserError(err, 'Check your API key, model, and connection in Settings.')
  }
  finally {
    if (activeAbort === controller) {
      activeAbort = null
    }
    previewRunning.value = false
  }
}

function runCustomPromptFromBar() {
  const instruction = customPromptText.value.trim()
  const clip = store.selectedClip.value
  if (!instruction || !clip || clip.kind === 'image' || clip.kind === 'file') return
  customPromptText.value = ''
  void launchAiPreview(
    'custom-prompt',
    'Custom AI prompt',
    'i-coolicons-sparkles-round',
    clip,
    instruction,
  )
}

async function handlePreviewReplace() {
  const clip = previewTargetClip.value
  const output = previewOutput.value.trim()
  if (!clip || !output) return
  previewOpen.value = false
  await store.replaceClipWithUndo(clip, output, {
    label: 'Clip replaced and copied',
    icon: previewActionIcon.value,
    copy: true,
  })
}

async function handlePreviewCopy() {
  const output = previewOutput.value.trim()
  if (!output) return
  try {
    await writeSystemClipboard(output)
    previewOpen.value = false
    toast.add({ title: 'AI result copied' })
  }
  catch (err) {
    toast.add({
      title: 'Copy failed',
      description: formatUserError(err, 'Try copying it again.'),
      color: 'error',
    })
  }
}

async function handlePreviewSaveAsClip() {
  const output = previewOutput.value.trim()
  if (!output) return
  previewOpen.value = false
  await store.saveGeneratedClip(output, 'AI Result', 'AI result saved')
}

function handlePreviewRetry() {
  if (!lastRequest) return
  void launchAiPreview(
    lastRequest.actionId,
    lastRequest.label,
    lastRequest.icon,
    lastRequest.clip,
    lastRequest.customPrompt,
  )
}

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
        if (!clip || clip.kind === 'image' || clip.kind === 'file') return
        open.value = false
        await store.applyTransform(clip, t.id, 'replace')
      },
    })),
  }))

  const aiConfigured = store.aiConfigured.value
  const selectedClip = store.selectedClip.value
  const orderedAi = selectedClip && selectedClip.kind !== 'image' && selectedClip.kind !== 'file'
    ? suggestAiActionOrder(selectedClip.content)
    : suggestAiActionOrder('')

  const aiItems = orderedAi.map(action => ({
    id: `ai-${action.id}`,
    label: action.label,
    suffix: action.description,
    needsSetup: !aiConfigured,
    icon: action.icon,
    disabled: aiConfigured && store.aiRunning.value,
    onSelect: () => {
      const clip = store.selectedClip.value
      if (!clip || clip.kind === 'image' || clip.kind === 'file') return
      void launchAiPreview(action.id, action.label, action.icon, clip)
    },
  }))

  for (const preset of store.appSettings.value.aiCustomActions) {
    aiItems.push({
      id: `ai-custom-${preset.id}`,
      label: preset.label,
      suffix: preset.prompt,
      needsSetup: !aiConfigured,
      icon: 'i-coolicons-sparkles-round',
      disabled: aiConfigured && store.aiRunning.value,
      onSelect: () => {
        const clip = store.selectedClip.value
        if (!clip || clip.kind === 'image' || clip.kind === 'file') return
        void launchAiPreview('custom-prompt', preset.label, 'i-coolicons-sparkles-round', clip, preset.prompt)
      },
    })
  }

  base.push({
    id: 'ai-byok',
    label: 'AI',
    slot: 'ai',
    items: aiItems,
  })

  return base
})

const canRunTextAi = computed(() => {
  const clip = store.selectedClip.value
  return Boolean(clip && clip.kind !== 'image' && clip.kind !== 'file')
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
          class="h-72"
        >
          <template #ai-trailing="{ item }">
            <span
              v-if="item.needsSetup"
              class="shrink-0 rounded-xs bg-[var(--tote-surface-subtle)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--tote-text-dimmed)]"
            >
              Setup needed
            </span>
          </template>
        </UCommandPalette>

        <form
          v-if="canRunTextAi"
          class="flex items-center gap-2 border-t border-[var(--tote-border)] px-3 py-2"
          @submit.prevent="runCustomPromptFromBar"
        >
          <label class="sr-only" for="tote-ask-ai-input">Ask AI instruction</label>
          <UInput
            id="tote-ask-ai-input"
            v-model="customPromptText"
            size="xs"
            icon="i-coolicons-sparkles-round"
            placeholder="Ask AI to rewrite, explain, or transform this clip..."
            autocomplete="off"
            class="min-w-0 flex-1"
          />
          <UButton
            type="submit"
            size="xs"
            color="primary"
            variant="soft"
            :disabled="!customPromptText.trim() || store.aiRunning.value"
          >
            Run prompt
          </UButton>
        </form>

        <div class="flex items-center justify-between gap-2 border-t border-[var(--tote-border)] px-3 py-2 text-xs text-[var(--tote-text-muted)]">
          <span dir="auto" class="min-w-0 truncate">
            {{ store.selectedClip.value ? store.selectedClip.value.preview : 'No clip selected' }}
          </span>
        </div>
      </div>
    </template>
  </UModal>

  <AiPreviewModal
    v-model:open="previewOpen"
    :title="previewTitle"
    :model-label="previewModelLabel"
    :running="previewRunning"
    :output="previewOutput"
    :error="previewError"
    :can-replace="Boolean(previewTargetClip)"
    @cancel="cancelActiveAi"
    @replace="void handlePreviewReplace()"
    @copy="void handlePreviewCopy()"
    @save-as-clip="void handlePreviewSaveAsClip()"
    @retry="handlePreviewRetry"
  />
</template>
