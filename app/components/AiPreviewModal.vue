<script setup lang="ts">
const props = defineProps<{
  open: boolean
  title: string
  modelLabel: string
  running: boolean
  output: string
  error: string | null
  canReplace: boolean
}>()

const emit = defineEmits<{
  'update:open': [value: boolean]
  'cancel': []
  'replace': []
  'copy': []
  'saveAsClip': []
  'retry': []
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
</script>

<template>
  <UModal
    v-model:open="modalOpen"
    :title="title"
    description="Review the AI output before replacing or copying your clip."
    :ui="{ content: 'max-w-xl overflow-hidden p-0 bg-[var(--tote-surface)]' }"
  >
    <template #content>
      <div class="flex flex-col bg-[var(--tote-surface)] text-[var(--tote-text)]">
        <div class="flex items-center justify-between gap-3 border-b border-[var(--tote-border)] px-5 py-3.5">
          <div class="min-w-0">
            <h2 class="truncate text-sm font-semibold tracking-[-0.01em]">
              {{ title }}
            </h2>
            <p class="mt-0.5 flex items-center gap-2 text-[11px] text-[var(--tote-text-muted)]">
              <span v-if="modelLabel" class="tote-meta-mono font-mono">{{ modelLabel }}</span>
              <span v-if="running">Generating response...</span>
              <span v-else-if="error" class="text-[var(--tote-danger)]">Request failed</span>
              <span v-else-if="hasOutput">Ready to apply</span>
            </p>
          </div>
          <UButton
            size="xs"
            color="neutral"
            variant="ghost"
            icon="i-coolicons-close-round"
            aria-label="Close AI preview"
            @click="modalOpen = false"
          />
        </div>

        <div class="max-h-[55vh] overflow-y-auto px-5 py-4">
          <div
            v-if="error"
            role="alert"
            class="rounded-md border border-[var(--tote-border)] bg-[var(--tote-bg)] p-3 text-xs leading-relaxed text-[var(--tote-danger)]"
          >
            {{ error }}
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
            <span>Waiting for first tokens...</span>
          </div>
          <p v-else class="text-xs text-[var(--tote-text-muted)]">
            No output was returned. Try running the action again.
          </p>
        </div>

        <div class="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--tote-border)] px-5 py-3">
          <div class="flex items-center gap-1.5">
            <UButton
              v-if="running"
              size="xs"
              color="neutral"
              variant="soft"
              icon="i-coolicons-close-round"
              @click="emit('cancel')"
            >
              Cancel request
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

          <div class="flex flex-wrap items-center gap-1.5">
            <UButton
              size="xs"
              color="neutral"
              variant="soft"
              icon="i-coolicons-copy-round"
              :disabled="running || !hasOutput"
              @click="emit('copy')"
            >
              Copy result
            </UButton>
            <UButton
              size="xs"
              color="neutral"
              variant="soft"
              icon="i-coolicons-circle-plus-round"
              :disabled="running || !hasOutput"
              @click="emit('saveAsClip')"
            >
              Save as clip
            </UButton>
            <UButton
              v-if="canReplace"
              size="xs"
              color="primary"
              variant="solid"
              icon="i-coolicons-check-round"
              :disabled="running || !hasOutput"
              @click="emit('replace')"
            >
              Replace clip
            </UButton>
          </div>
        </div>
      </div>
    </template>
  </UModal>
</template>
