<script setup lang="ts">
import type { CommandPaletteGroup } from '@nuxt/ui'
import type { AiActionId, TransformTarget } from '~/types/tote'
import type { AiRefineOption } from '~/components/AiPreviewModal.vue'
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

const SUMMARIZE_REFINE_OPTIONS: readonly AiRefineOption[] = [
  {
    label: 'Shorter',
    instruction: 'Make this shorter: one bold takeaway sentence and at most 3 concise bullets.',
  },
  {
    label: 'Action items',
    instruction: 'Focus strictly on key decisions, owners, and action items as a short Markdown checklist.',
  },
]

const MARKDOWN_PREVIEW_ACTIONS = new Set<AiActionId>([
  'summarize-clip',
  'polish-bundle',
  'clear-writing',
  'custom-prompt',
])

const customPromptText = ref('')
const previewOpen = computed({
  get: () => store.aiPreviewOpen.value,
  set: (val: boolean) => {
    store.aiPreviewOpen.value = val
  },
})
const previewRequestKey = ref(0)
const previewTitle = ref('')
const previewActionId = ref<AiActionId>('cleanup-text')
const previewModelLabel = ref('')
const previewOutput = ref('')
const previewError = ref<string | null>(null)
const previewRunning = ref(false)
const previewCancelled = ref(false)
const previewTarget = ref<TransformTarget | null>(null)
const previewActionIcon = ref('i-coolicons-sparkles-round')

let activeAbort: AbortController | null = null
let activeSeq = 0
let lastHandledExternalSeq = 0
let lastRequest: {
  actionId: AiActionId
  label: string
  icon: string
  target: TransformTarget
  customPrompt?: string
  refineInstruction?: string
} | null = null

function cancelActiveAi(markCancelled = false) {
  activeSeq += 1
  if (activeAbort) {
    activeAbort.abort()
    activeAbort = null
  }
  previewRunning.value = false
  if (markCancelled) {
    previewCancelled.value = true
  }
}

onBeforeUnmount(() => cancelActiveAi(false))

async function launchAiPreview(
  actionId: AiActionId,
  label: string,
  icon: string,
  target: TransformTarget,
  customPrompt?: string,
  refineInstruction?: string,
) {
  if (!store.aiConfigured.value) {
    open.value = false
    store.openSettings('ai')
    toast.add({ title: 'Set up an AI provider in Settings to run AI transforms' })
    return
  }

  cancelActiveAi()
  const seq = ++activeSeq
  const controller = new AbortController()
  activeAbort = controller
  lastRequest = { actionId, label, icon, target, customPrompt, refineInstruction }

  open.value = false
  previewRequestKey.value = seq
  previewActionId.value = actionId
  previewTitle.value = label
  previewActionIcon.value = icon
  previewTarget.value = target
  previewModelLabel.value = resolveModelForAction(actionId, store.appSettings.value)
  previewOutput.value = ''
  previewError.value = null
  previewCancelled.value = false
  previewRunning.value = true
  previewOpen.value = true

  let resolvedTarget = target
  let sourceText = ''

  if (target.kind === 'clip') {
    const hydratedClip = (target.clip.summary ? await store.ensureClipLoaded(target.clip) : target.clip) ?? target.clip
    if (seq !== activeSeq || controller.signal.aborted) {
      return
    }
    if (hydratedClip.summary) {
      previewError.value = 'Could not load full clip content. Try selecting it again.'
      previewRunning.value = false
      if (activeAbort === controller) activeAbort = null
      return
    }
    resolvedTarget = { kind: 'clip', clip: hydratedClip }
    sourceText = hydratedClip.content
  }
  else {
    sourceText = target.content
  }

  previewTarget.value = resolvedTarget
  lastRequest = { actionId, label, icon, target: resolvedTarget, customPrompt, refineInstruction }

  const input = actionId === 'polish-bundle'
    ? { bundleMarkdown: sourceText }
    : { text: sourceText, customPrompt, refineInstruction }

  try {
    const finalOutput = await store.runAiAction(
      actionId,
      input,
      {
        signal: controller.signal,
        silentError: true,
        onChunk: (accumulated) => {
          if (seq === activeSeq && !controller.signal.aborted) {
            previewOutput.value = accumulated
          }
        },
      },
    )
    if (seq === activeSeq && !controller.signal.aborted && finalOutput !== null && !previewOutput.value) {
      previewOutput.value = finalOutput
    }
  }
  catch (err) {
    if (seq === activeSeq && !controller.signal.aborted) {
      previewError.value = formatUserError(err, 'Check your API key, model, and connection in Settings.')
    }
  }
  finally {
    if (seq === activeSeq) {
      if (activeAbort === controller) {
        activeAbort = null
      }
      previewRunning.value = false
    }
  }
}

watch(
  () => store.aiPreviewRequest.value,
  (req) => {
    if (!req || req.seq <= lastHandledExternalSeq) return
    lastHandledExternalSeq = req.seq
    store.aiPreviewRequest.value = null
    void launchAiPreview(req.actionId, req.label, req.icon, req.target, req.customPrompt)
  },
  { immediate: true },
)

function runCustomPromptFromBar() {
  const instruction = customPromptText.value.trim()
  const target = activeTarget.value
  if (!instruction || !target) return
  if (store.aiConfigured.value) {
    customPromptText.value = ''
  }
  void launchAiPreview(
    'custom-prompt',
    'Custom AI prompt',
    'i-coolicons-sparkles-round',
    target,
    instruction,
  )
}

async function handlePreviewReplace() {
  const target = previewTarget.value
  const output = previewOutput.value.trim()
  if (!target || !output) return
  previewOpen.value = false
  if (target.kind === 'scratchpad') {
    await store.replaceScratchpadWithUndo(target.id, output, {
      toastTitle: 'Tab updated',
    })
    return
  }
  if (previewActionId.value === 'polish-bundle') {
    const nextBundle = `${output}\n`
    await store.replaceClipWithUndo(target.clip, nextBundle, {
      label: 'Bundle polished and copied',
      icon: previewActionIcon.value,
      copy: true,
    })
    return
  }
  await store.replaceClipWithUndo(target.clip, output, {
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
  const sourceLabel = previewActionId.value === 'summarize-clip' ? 'AI Summary' : 'AI Result'
  await store.saveGeneratedClip(output, sourceLabel, 'AI result saved')
}

async function handlePreviewOpenInScratchpad() {
  const output = previewOutput.value.trim()
  if (!output) return
  previewOpen.value = false
  const tabTitle = previewActionId.value === 'polish-bundle'
    ? 'Polished Bundle'
    : previewActionId.value === 'summarize-clip'
      ? 'Summary'
      : 'AI Note'
  await store.openTextInScratchpad(output, tabTitle)
}

function handlePreviewRetry() {
  if (!lastRequest) return
  void launchAiPreview(
    lastRequest.actionId,
    lastRequest.label,
    lastRequest.icon,
    lastRequest.target,
    lastRequest.customPrompt,
    lastRequest.refineInstruction,
  )
}

function handlePreviewRefine(instruction: string) {
  if (!lastRequest) return
  void launchAiPreview(
    lastRequest.actionId,
    lastRequest.label,
    lastRequest.icon,
    lastRequest.target,
    lastRequest.customPrompt,
    instruction,
  )
}

const previewPrimaryAction = computed<'copy' | 'replace'>(() =>
  previewActionId.value === 'summarize-clip' ? 'copy' : 'replace',
)

const previewReplaceLabel = computed(() => {
  if (previewTarget.value?.kind === 'scratchpad') {
    return 'Replace tab'
  }
  return previewActionId.value === 'polish-bundle' ? 'Replace bundle and copy' : 'Replace and copy'
})

const previewOpenInScratchpadLabel = computed(() =>
  previewTarget.value?.kind === 'scratchpad' ? 'Open in new tab' : 'Open in Scratchpad',
)

const previewMarkdownDefault = computed(() =>
  MARKDOWN_PREVIEW_ACTIONS.has(previewActionId.value),
)

const previewRefineOptions = computed<readonly AiRefineOption[]>(() =>
  previewActionId.value === 'summarize-clip' ? SUMMARIZE_REFINE_OPTIONS : [],
)

const isScratchpadMode = computed(() => store.activeTab.value === 'scratchpad')
const activeTarget = computed<TransformTarget | null>(() => store.activeTransformTarget.value)
const canRunTextAi = computed(() => activeTarget.value !== null)

const palettePlaceholder = computed(() =>
  isScratchpadMode.value
    ? 'Search transforms for this scratchpad tab...'
    : 'Search transforms for the selected clip...',
)

const customPromptPlaceholder = computed(() =>
  isScratchpadMode.value
    ? 'Ask AI to rewrite, explain, or transform this tab...'
    : 'Ask AI to rewrite, explain, or transform this clip...',
)

const targetSummaryLabel = computed(() => {
  if (isScratchpadMode.value) {
    const pad = store.activeScratchpad.value
    if (!pad) return 'No active tab'
    return store.activeScratchpadContent.value.trim()
      ? `Scratchpad: ${pad.title}`
      : `${pad.title} is empty`
  }
  return store.selectedClip.value ? store.selectedClip.value.preview : 'No clip selected'
})

const groups = computed<CommandPaletteGroup[]>(() => {
  const canTransform = canRunTextAi.value
  const base: CommandPaletteGroup[] = [
    {
      id: 'transforms',
      label: 'Transforms',
      items: TRANSFORMS.map(t => ({
        id: t.id,
        label: t.label,
        suffix: t.description,
        keywords: t.keywords,
        icon: t.icon,
        kbds: t.shortcut,
        disabled: !canTransform,
        onSelect: async () => {
          const target = activeTarget.value
          if (!target) return
          open.value = false
          if (target.kind === 'scratchpad') {
            await store.applyScratchpadTransform(target.id, t.id, {
              language: store.activeScratchpadLanguage.value,
            })
          }
          else {
            await store.applyTransform(target.clip, t.id, 'replace')
          }
        },
      })),
    },
  ]

  const aiConfigured = store.aiConfigured.value
  const target = activeTarget.value
  const targetText = target
    ? (target.kind === 'scratchpad' ? target.content : target.clip.content)
    : ''
  const orderedAi = suggestAiActionOrder(targetText)

  const aiItems = orderedAi.map(action => ({
    id: `ai-${action.id}`,
    label: action.label,
    suffix: action.description,
    keywords: [action.id, 'ai'],
    needsSetup: !aiConfigured,
    icon: action.icon,
    disabled: !canTransform || (aiConfigured && store.aiRunning.value),
    onSelect: () => {
      const current = activeTarget.value
      if (!current) return
      void launchAiPreview(action.id, action.label, action.icon, current)
    },
  }))

  if (target?.kind === 'clip' && target.clip.sourceApp === 'Context Bundle') {
    aiItems.unshift({
      id: 'ai-polish-bundle',
      label: 'Polish bundle',
      suffix: 'Group clips and fix wraps or OCR noise, keeping code and links exact',
      keywords: ['bundle', 'polish', 'context', 'ai'],
      needsSetup: !aiConfigured,
      icon: 'i-coolicons-layers-round',
      disabled: !canTransform || (aiConfigured && store.aiRunning.value),
      onSelect: () => {
        const current = activeTarget.value
        if (!current || current.kind !== 'clip') return
        void launchAiPreview('polish-bundle', 'Polish bundle', 'i-coolicons-sparkles-round', current)
      },
    })
  }

  for (const preset of store.appSettings.value.aiCustomActions) {
    aiItems.push({
      id: `ai-custom-${preset.id}`,
      label: preset.label,
      suffix: preset.prompt,
      keywords: ['custom', 'prompt', 'ai'],
      needsSetup: !aiConfigured,
      icon: 'i-coolicons-sparkles-round',
      disabled: !canTransform || (aiConfigured && store.aiRunning.value),
      onSelect: () => {
        const current = activeTarget.value
        if (!current) return
        void launchAiPreview('custom-prompt', preset.label, 'i-coolicons-sparkles-round', current, preset.prompt)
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
</script>

<template>
  <UModal v-model:open="open" :ui="{ content: 'max-w-xl overflow-hidden p-0' }">
    <template #content>
      <div class="flex min-w-0 flex-col bg-[var(--tote-surface)]">
        <UCommandPalette
          :groups="groups"
          :placeholder="palettePlaceholder"
          :fuse="{ fuseOptions: { keys: ['label', 'suffix', 'keywords'] } }"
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
            :placeholder="customPromptPlaceholder"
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
            {{ targetSummaryLabel }}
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
    :cancelled="previewCancelled"
    :output="previewOutput"
    :error="previewError"
    :can-replace="Boolean(previewTarget)"
    :primary-action="previewPrimaryAction"
    :replace-label="previewReplaceLabel"
    :open-in-scratchpad-label="previewOpenInScratchpadLabel"
    :markdown-default="previewMarkdownDefault"
    :request-key="previewRequestKey"
    :refine-options="previewRefineOptions"
    @cancel="cancelActiveAi(true)"
    @replace="void handlePreviewReplace()"
    @copy="void handlePreviewCopy()"
    @save-as-clip="void handlePreviewSaveAsClip()"
    @open-in-scratchpad="void handlePreviewOpenInScratchpad()"
    @retry="handlePreviewRetry"
    @refine="handlePreviewRefine"
  />
</template>
