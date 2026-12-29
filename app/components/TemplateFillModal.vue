<script setup lang="ts">
import type { Clip } from '~/types/tote'
import { extractTemplateVariables, renderTemplate } from '~/utils/templates'

const props = defineProps<{
  clip: Clip | null
  clipboardText?: string
  copyOnly?: boolean
}>()

const emit = defineEmits<{
  close: []
  pasteFilled: [text: string]
  pasteRaw: [clip: Clip]
}>()

const values = ref<Record<string, string>>({})

const open = computed({
  get: () => props.clip !== null,
  set: (val: boolean) => {
    if (!val) emit('close')
  },
})

const variables = computed(() =>
  props.clip ? extractTemplateVariables(props.clip.content) : [],
)

watch(() => props.clip, (clip) => {
  const next: Record<string, string> = {}
  if (clip) {
    for (const name of extractTemplateVariables(clip.content)) {
      next[name] = ''
    }
  }
  values.value = next
}, { immediate: true })

const renderedPreview = computed(() => {
  if (!props.clip) return ''
  return renderTemplate(props.clip.content, values.value, {
    clipboard: props.clipboardText ?? '',
  })
})

function submit() {
  if (!props.clip) return
  emit('pasteFilled', renderedPreview.value)
}
</script>

<template>
  <UModal
    v-model:open="open"
    title="Fill snippet placeholders"
    description="Enter values for each placeholder before copying."
    :ui="{ content: 'max-w-md overflow-hidden p-0 bg-[var(--tote-surface)]' }"
  >
    <template #content>
      <form
        v-if="clip"
        class="flex flex-col bg-[var(--tote-surface)] text-[var(--tote-text)]"
        @submit.prevent="submit"
      >
        <div class="flex items-center justify-between gap-3 border-b border-[var(--tote-border)] px-5 py-3.5">
          <div class="min-w-0">
            <h2 class="text-sm font-semibold tracking-[-0.01em]">
              Fill snippet placeholders
            </h2>
            <p class="mt-0.5 text-xs text-[var(--tote-text-muted)]">
              The saved clip stays unchanged.
            </p>
          </div>
          <UButton
            type="button"
            size="xs"
            color="neutral"
            variant="ghost"
            icon="i-coolicons-close-round"
            aria-label="Close snippet dialog"
            @click="emit('close')"
          />
        </div>

        <div class="flex max-h-[60vh] flex-col gap-3.5 overflow-y-auto px-5 py-4 text-xs">
          <label
            v-for="(name, idx) in variables"
            :key="name"
            class="flex flex-col gap-1.5"
          >
            <span class="font-mono font-medium text-[var(--tote-text)]">{{ name }}</span>
            <UInput
              v-model="values[name]"
              size="sm"
              :autofocus="idx === 0"
              :placeholder="name"
              autocomplete="off"
              class="w-full font-mono"
            />
          </label>

          <div class="flex flex-col gap-1.5 pt-1">
            <span class="font-medium text-[var(--tote-text-muted)]">Preview</span>
            <pre
              dir="auto"
              class="max-h-36 overflow-auto whitespace-pre-wrap break-words rounded-md border border-[var(--tote-border)] bg-[var(--tote-bg)] p-2.5 font-mono text-[11px] leading-relaxed text-[var(--tote-text)] [overflow-wrap:anywhere]"
            >{{ renderedPreview }}</pre>
          </div>
        </div>

        <div class="flex items-center justify-between gap-2 border-t border-[var(--tote-border)] px-5 py-3">
          <UButton
            type="button"
            size="xs"
            color="neutral"
            variant="ghost"
            @click="emit('pasteRaw', clip)"
          >
            {{ copyOnly ? 'Copy raw template' : 'Paste raw template' }}
          </UButton>
          <div class="flex items-center gap-1.5">
            <UButton
              type="button"
              size="xs"
              color="neutral"
              variant="soft"
              @click="emit('close')"
            >
              Cancel
            </UButton>
            <UButton
              type="submit"
              size="xs"
              color="primary"
              variant="solid"
            >
              Copy filled text
            </UButton>
          </div>
        </div>
      </form>
    </template>
  </UModal>
</template>
