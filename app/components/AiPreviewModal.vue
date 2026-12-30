<script setup lang="ts">
import type { DropdownMenuItem } from '@nuxt/ui'

const ToteMarkdownPreview = defineAsyncComponent(() => import('~/components/ToteMarkdownPreview.vue'))

export interface AiRefineOption {
  label: string
  instruction: string
}

const props = defineProps<{
  open: boolean
  title: string
  modelLabel: string
  running: boolean
  cancelled?: boolean
  output: string
  error: string | null
  canReplace: boolean
  primaryAction?: 'copy' | 'replace'
  replaceLabel?: string
  openInScratchpadLabel?: string
  markdownDefault?: boolean
  requestKey?: number
  refineOptions?: readonly AiRefineOption[]
}>()

const emit = defineEmits<{
  'update:open': [value: boolean]
  'cancel': []
  'replace': []
  'copy': []
  'saveAsClip': []
  'openInScratchpad': []
  'retry': []
  'refine': [instruction: string]
}>()

const modalOpen = computed({
  get: () => props.open,
  set: (val: boolean) => {
    if (!val && props.running) {
      emit('cancel')
    }
    emit('update:open', val)
  },
})

const hasOutput = computed(() => props.output.trim().length > 0)
const canApply = computed(() => !props.running && !props.cancelled && !props.error && hasOutput.value)
const effectivePrimary = computed<'copy' | 'replace'>(() =>
  props.primaryAction === 'copy' || !props.canReplace ? 'copy' : 'replace',
)
const viewMode = ref<'preview' | 'raw'>(props.markdownDefault ? 'preview' : 'raw')
const modalBodyRef = ref<HTMLElement | null>(null)

watch(
  [() => props.open, () => props.markdownDefault, () => props.requestKey],
  ([isOpen, mdDefault]) => {
    if (isOpen) {
      viewMode.value = mdDefault ? 'preview' : 'raw'
    }
  },
  { immediate: true },
)

const canRenderMarkdown = computed(() => props.output.length <= 100_000)

const showMarkdownPreview = computed(() =>
  canApply.value && canRenderMarkdown.value && viewMode.value === 'preview',
)

const moreActionItems = computed<DropdownMenuItem[][]>(() => {
  const items: DropdownMenuItem[] = [
    {
      label: 'Save as new clip',
      icon: 'i-coolicons-circle-plus-round',
      onSelect: () => emit('saveAsClip'),
    },
    {
      label: props.openInScratchpadLabel || 'Open in Scratchpad',
      icon: 'i-coolicons-note-edit-round',
      onSelect: () => emit('openInScratchpad'),
    },
  ]
  if (props.canReplace && effectivePrimary.value === 'copy') {
    items.unshift({
      label: props.replaceLabel || 'Replace clip',
      icon: 'i-coolicons-check-round',
      onSelect: () => emit('replace'),
    })
  }
  return [items]
})

function handleKeydown(event: KeyboardEvent) {
  if (!props.open || !canApply.value || event.altKey) return
  if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
    const dialogs = document.querySelectorAll('[role="dialog"][data-state="open"]')
    const topmost = dialogs[dialogs.length - 1]
    if (topmost && modalBodyRef.value && !topmost.contains(modalBodyRef.value)) return
    event.preventDefault()
    event.stopPropagation()
    if (effectivePrimary.value === 'copy') {
      emit('copy')
    }
    else {
      emit('replace')
    }
  }
}

watch(
  () => props.open,
  (isOpen) => {
    if (typeof window === 'undefined') return
    if (isOpen) {
      window.addEventListener('keydown', handleKeydown)
    }
    else {
      window.removeEventListener('keydown', handleKeydown)
    }
  },
  { immediate: true },
)

onBeforeUnmount(() => {
  if (typeof window !== 'undefined') {
    window.removeEventListener('keydown', handleKeydown)
  }
})
</script>

<template>
  <UModal
    v-model:open="modalOpen"
    :title="title"
    description="Review the AI output before applying or copying."
    :ui="{ content: 'max-w-xl overflow-hidden p-0 bg-[var(--tote-surface)]' }"
  >
    <template #content>
      <div ref="modalBodyRef" class="flex flex-col bg-[var(--tote-surface)] text-[var(--tote-text)]">
        <div class="flex items-center justify-between gap-3 border-b border-[var(--tote-border)] px-5 py-3.5">
          <div class="min-w-0">
            <h2 class="truncate text-sm font-semibold tracking-[-0.01em]">
              {{ title }}
            </h2>
            <p class="mt-0.5 flex items-center gap-2 text-[11px] text-[var(--tote-text-muted)]">
              <span v-if="modelLabel" class="tote-meta-mono font-mono">{{ modelLabel }}</span>
              <span v-if="running">Generating response...</span>
              <span v-else-if="cancelled">Cancelled</span>
              <span v-else-if="error" class="text-[var(--tote-danger)]">Request failed</span>
              <span v-else-if="hasOutput">Ready</span>
            </p>
          </div>
          <div class="flex shrink-0 items-center gap-1.5">
            <UButton
              v-if="canApply && canRenderMarkdown"
              size="xs"
              color="neutral"
              variant="ghost"
              :icon="viewMode === 'preview' ? 'i-coolicons-code-round' : 'i-coolicons-eye-round'"
              @click="viewMode = viewMode === 'preview' ? 'raw' : 'preview'"
            >
              {{ viewMode === 'preview' ? 'Raw' : 'Preview' }}
            </UButton>
            <UButton
              size="xs"
              color="neutral"
              variant="ghost"
              icon="i-coolicons-close-round"
              aria-label="Close AI preview"
              @click="modalOpen = false"
            />
          </div>
        </div>

        <div class="max-h-[55vh] overflow-y-auto px-5 py-4">
          <div
            v-if="error"
            role="alert"
            class="rounded-md border border-[var(--tote-border)] bg-[var(--tote-bg)] p-3 text-xs leading-relaxed text-[var(--tote-danger)]"
          >
            {{ error }}
          </div>
          <div
            v-else-if="showMarkdownPreview"
            class="min-h-[120px] rounded-md border border-[var(--tote-border)] bg-[var(--tote-bg)]"
          >
            <Suspense>
              <ToteMarkdownPreview :content="output" aria-label="AI output preview" />
              <template #fallback>
                <pre
                  dir="auto"
                  class="whitespace-pre-wrap break-words p-3.5 font-mono text-xs leading-relaxed text-[var(--tote-text)] [overflow-wrap:anywhere]"
                >{{ output }}</pre>
              </template>
            </Suspense>
          </div>
          <pre
            v-else-if="hasOutput"
            dir="auto"
            class="whitespace-pre-wrap break-words rounded-md border border-[var(--tote-border)] bg-[var(--tote-bg)] p-3.5 font-mono text-xs leading-relaxed text-[var(--tote-text)] [overflow-wrap:anywhere]"
          >{{ output }}</pre>
          <div
            v-else-if="running"
            class="flex items-center gap-2 rounded-md border border-[var(--tote-border)] bg-[var(--tote-bg)] px-3.5 py-6 text-xs text-[var(--tote-text-muted)]"
          >
            <UIcon name="i-coolicons-sparkles-round" class="size-4 animate-pulse" />
            <span>Waiting for response...</span>
          </div>
          <p v-else class="text-xs text-[var(--tote-text-muted)]">
            No output was returned. Try running the action again.
          </p>

          <div
            v-if="refineOptions && refineOptions.length > 0 && canApply"
            class="mt-3 flex flex-wrap items-center gap-1.5"
          >
            <span class="text-[11px] text-[var(--tote-text-muted)]">Refine:</span>
            <UButton
              v-for="opt in refineOptions"
              :key="opt.label"
              size="xs"
              color="neutral"
              variant="soft"
              @click="emit('refine', opt.instruction)"
            >
              {{ opt.label }}
            </UButton>
          </div>
        </div>

        <div class="flex items-center justify-between gap-3 border-t border-[var(--tote-border)] px-5 py-3">
          <div class="flex shrink-0 items-center gap-1.5">
            <UButton
              v-if="running"
              size="xs"
              color="neutral"
              variant="soft"
              icon="i-coolicons-close-round"
              @click="emit('cancel')"
            >
              Cancel
            </UButton>
            <UButton
              v-else
              size="xs"
              color="neutral"
              variant="ghost"
              icon="i-coolicons-reload-round"
              @click="emit('retry')"
            >
              Retry
            </UButton>
          </div>

          <div class="flex shrink-0 items-center gap-2">
            <UButton
              v-if="effectivePrimary === 'replace'"
              size="xs"
              color="neutral"
              variant="outline"
              icon="i-coolicons-copy-round"
              :disabled="!canApply"
              @click="emit('copy')"
            >
              Copy
            </UButton>

            <UFieldGroup size="xs" class="items-stretch">
              <UTooltip :text="effectivePrimary === 'copy' ? 'Copy (Ctrl+Enter)' : `${replaceLabel || 'Replace and copy'} (Ctrl+Enter)`">
                <UButton
                  v-if="effectivePrimary === 'copy'"
                  size="xs"
                  color="primary"
                  variant="solid"
                  icon="i-coolicons-copy-round"
                  :disabled="!canApply"
                  @click="emit('copy')"
                >
                  Copy
                  <template #trailing>
                    <span class="inline-flex items-center gap-0.5">
                      <UKbd value="Ctrl" size="sm" />
                      <UKbd value="Enter" size="sm" />
                    </span>
                  </template>
                </UButton>
                <UButton
                  v-else-if="canReplace"
                  size="xs"
                  color="primary"
                  variant="solid"
                  icon="i-coolicons-check-round"
                  :disabled="!canApply"
                  @click="emit('replace')"
                >
                  {{ replaceLabel || 'Replace and copy' }}
                  <template #trailing>
                    <span class="inline-flex items-center gap-0.5">
                      <UKbd value="Ctrl" size="sm" />
                      <UKbd value="Enter" size="sm" />
                    </span>
                  </template>
                </UButton>
              </UTooltip>

              <UDropdownMenu :items="moreActionItems" :content="{ align: 'end', sideOffset: 6 }">
                <UButton
                  size="xs"
                  color="primary"
                  variant="solid"
                  icon="i-coolicons-chevron-down-round"
                  class="border-l border-black/15"
                  :disabled="!canApply"
                  aria-label="More output actions"
                />
              </UDropdownMenu>
            </UFieldGroup>
          </div>
        </div>
      </div>
    </template>
  </UModal>
</template>
