<script setup lang="ts">
import { resolveImageSrc, writeSystemClipboard } from '~/composables/useToteBridge'
import { type EditorLang, detectEditorLanguage, normalizeEditorLang } from '~/utils/cmLanguages'
import { type ParsedColor, getColorSurfaceContrast, parseColorFormats } from '~/utils/colors'
import { formatUserError } from '~/utils/format'

const ToteCodeEditor = defineAsyncComponent(() => import('~/components/ToteCodeEditor.vue'))

const props = defineProps<{
  nowMs?: number
}>()

const store = useToteStore()
const toast = useToast()

const clip = computed(() => store.selectedClip.value)
const draftContent = ref('')
const editingOriginalContent = ref('')
const pendingDraftRestore = ref<{ clipId: string, draft: string, original: string } | null>(null)
const colorCycleIndex = ref(0)
const copiedField = ref<string | null>(null)
const savingEdit = ref(false)
const imageFailed = ref(false)
let copiedFieldTimer: ReturnType<typeof setTimeout> | null = null

onBeforeUnmount(() => {
  if (copiedFieldTimer) {
    clearTimeout(copiedFieldTimer)
    copiedFieldTimer = null
  }
})

const isDirty = computed(() =>
  store.editingClip.value && draftContent.value !== editingOriginalContent.value,
)

const editorLanguage = computed<EditorLang>(() => {
  const mapped = normalizeEditorLang(clip.value?.language)
  if (mapped) return mapped
  return detectEditorLanguage(draftContent.value)
})

const previewLanguage = computed<EditorLang>(() => {
  const mapped = normalizeEditorLang(clip.value?.language)
  if (mapped) return mapped
  return detectEditorLanguage(clip.value?.content ?? '')
})

const activeReceipt = computed(() => {
  const receipt = store.redactionReceipt.value
  if (!receipt || !clip.value || receipt.clipId !== clip.value.id) return null
  return receipt
})

const receiptText = computed(() => {
  const receipt = activeReceipt.value
  if (!receipt) return ''
  if (receipt.count === 0) return 'No secrets found'
  const noun = receipt.count === 1 ? 'item' : 'items'
  return receipt.categories.length > 0
    ? `Masked ${receipt.count} ${noun}: ${receipt.categories.join(', ')}`
    : `Masked ${receipt.count} ${noun}`
})

watch(() => clip.value?.id, () => {
  colorCycleIndex.value = 0
  copiedField.value = null
  imageFailed.value = false
})

watch(() => clip.value?.id, (nextId, prevId) => {
  if (prevId && nextId !== prevId && store.editingClip.value) {
    const hadUnsaved = draftContent.value !== editingOriginalContent.value
    if (hadUnsaved) {
      const discardedClipId = prevId
      const discardedDraft = draftContent.value
      const discardedOriginal = editingOriginalContent.value
      store.editingClip.value = false
      let undone = false
      toast.add({
        title: 'Unsaved edits discarded',
        duration: 5000,
        actions: [
          {
            label: 'Undo',
            color: 'neutral',
            variant: 'soft',
            onClick: () => {
              if (undone) return
              undone = true
              pendingDraftRestore.value = {
                clipId: discardedClipId,
                draft: discardedDraft,
                original: discardedOriginal,
              }
              store.selectedClipId.value = discardedClipId
              store.previewOpen.value = true
              store.editingClip.value = true
            },
          },
        ],
      })
    }
    else {
      store.editingClip.value = false
    }
  }

  if (nextId && pendingDraftRestore.value?.clipId === nextId) {
    draftContent.value = pendingDraftRestore.value.draft
    editingOriginalContent.value = pendingDraftRestore.value.original
    pendingDraftRestore.value = null
  }
  else if (clip.value && store.editingClip.value) {
    draftContent.value = clip.value.content
    editingOriginalContent.value = clip.value.content
  }
})

watch(() => store.editingClip.value, (editing) => {
  if (editing && clip.value) {
    if (pendingDraftRestore.value?.clipId === clip.value.id) {
      draftContent.value = pendingDraftRestore.value.draft
      editingOriginalContent.value = pendingDraftRestore.value.original
      pendingDraftRestore.value = null
    }
    else {
      draftContent.value = clip.value.content
      editingOriginalContent.value = clip.value.content
    }
  }
})

const COLOR_FORMAT_ORDER: Array<keyof ParsedColor> = ['hex', 'rgb', 'hsl']

const colorFormats = computed(() => {
  if (!clip.value || clip.value.kind !== 'color') return null
  return parseColorFormats(clip.value.content)
})

const colorContrast = computed(() => {
  if (!clip.value || clip.value.kind !== 'color') return null
  return getColorSurfaceContrast(clip.value.content)
})

const activeColorKey = computed<keyof ParsedColor>(() =>
  COLOR_FORMAT_ORDER[colorCycleIndex.value % COLOR_FORMAT_ORDER.length]!,
)

function markFieldCopied(key: string) {
  if (copiedFieldTimer) {
    clearTimeout(copiedFieldTimer)
    copiedFieldTimer = null
  }
  copiedField.value = key
  copiedFieldTimer = setTimeout(() => {
    if (copiedField.value === key) copiedField.value = null
    copiedFieldTimer = null
  }, 1200)
}

async function cycleAndCopyColor() {
  if (!colorFormats.value) return
  const key = activeColorKey.value
  const value = colorFormats.value[key]
  await copyText(value, `color:${key}`, false)
  colorCycleIndex.value = (colorCycleIndex.value + 1) % COLOR_FORMAT_ORDER.length
}

const imageSrc = computed(() => resolveImageSrc(clip.value?.imagePath ?? null))

watch(imageSrc, () => {
  imageFailed.value = false
})

const ocrRunningForClip = computed(() => Boolean(clip.value && store.ocrRunningId.value === clip.value.id))

const ocrProgressMessage = computed(() => {
  if (!ocrRunningForClip.value) return ''
  return store.ocrStatus.value?.onnxModelsPresent
    ? 'Reading text on device...'
    : 'Downloading PP-OCRv5...'
})

watch(
  () => clip.value?.kind,
  (kind) => {
    if (kind === 'image' && !store.ocrStatus.value) {
      void store.refreshOcrStatus()
    }
  },
  { immediate: true },
)

async function saveEdit() {
  if (!clip.value || savingEdit.value) return
  if (!isDirty.value) {
    store.editingClip.value = false
    return
  }
  savingEdit.value = true
  try {
    const ok = await store.updateClipContent(clip.value, draftContent.value)
    if (ok) {
      editingOriginalContent.value = draftContent.value
      store.editingClip.value = false
    }
  }
  finally {
    savingEdit.value = false
  }
}

function cancelEdit() {
  store.editingClip.value = false
}

async function copyText(text: string, keyOrLabel: string, showToast = false) {
  try {
    await writeSystemClipboard(text)
    markFieldCopied(keyOrLabel)
    if (showToast) {
      toast.add({ title: `Copied ${keyOrLabel}` })
    }
    else {
      store.announce('Copied')
    }
  }
  catch (err) {
    toast.add({
      title: 'Could not copy text',
      description: formatUserError(err, 'Try copying it again.'),
      color: 'error',
    })
  }
}

async function runScreenshotContext() {
  if (!clip.value || clip.value.kind !== 'image' || store.aiRunning.value) return
  const result = await store.runAiAction('screenshot-to-context', {
    ocrText: clip.value.ocrText ?? '',
    imagePath: clip.value.imagePath,
    note: clip.value.preview,
  })
  if (result) {
    await copyText(result, 'summary', true)
  }
}

async function runTextCleanup() {
  if (!clip.value || clip.value.kind === 'image' || store.aiRunning.value) return
  const result = await store.runAiAction('cleanup-text', { text: clip.value.content })
  if (result) {
    await copyText(result, 'cleaned text', true)
  }
}
</script>

<template>
  <div v-if="!clip" class="flex flex-1 items-center justify-center p-6 text-xs text-[var(--tote-text-muted)]">
    Pick a clip to preview it.
  </div>

  <div v-else class="flex min-h-0 flex-1 flex-col">
    <PreviewToolbar
      :clip="clip"
      :now-ms="props.nowMs"
      :editing="store.editingClip.value"
      :copied="store.copiedClipId.value === clip.id"
      :ai-configured="store.aiConfigured.value"
      :ai-running="store.aiRunning.value"
      @copy="void store.pasteClip(clip, { copyOnly: true })"
      @transform="id => clip && void store.applyTransform(clip, id, 'copy')"
      @cleanup="void runTextCleanup()"
      @toggle-edit="store.editingClip.value = !store.editingClip.value"
      @pick-collection="store.openCollectionPicker(clip)"
      @toggle-pin="void store.togglePin(clip)"
      @toggle-mcp="void store.toggleMcpShared(clip)"
    />

    <!-- Exact redaction receipt banner -->
    <Transition name="tote-receipt">
      <div
        v-if="activeReceipt"
        role="status"
        aria-live="polite"
        class="flex items-center justify-between gap-2 border-b border-[var(--tote-border)] bg-[var(--tote-surface-subtle)] px-3 py-1.5 text-xs"
      >
        <div class="flex min-w-0 items-center gap-1.5 text-[var(--tote-text)]">
          <UIcon name="i-lucide-shield-check" class="size-3.5 shrink-0 text-[var(--tote-accent)]" />
          <span class="truncate tabular-nums">{{ receiptText }}</span>
        </div>
        <div class="flex shrink-0 items-center gap-1">
          <UButton
            v-if="activeReceipt.count > 0"
            size="xs"
            color="neutral"
            variant="soft"
            @click="void store.undoRedaction()"
          >
            Undo
          </UButton>
          <UButton
            size="xs"
            color="neutral"
            variant="ghost"
            icon="i-lucide-x"
            aria-label="Dismiss redaction notice"
            @click="store.clearRedactionReceipt()"
          />
        </div>
      </div>
    </Transition>

    <!-- Body -->
    <div class="tote-contain min-h-0 flex-1 overflow-y-auto">
      <!-- Inline edit mode -->
      <div v-if="store.editingClip.value" class="flex h-full flex-col gap-2 p-3">
        <div class="min-h-0 flex-1 overflow-hidden rounded-md border border-[var(--tote-border-strong)] bg-[var(--tote-bg)]">
          <Suspense>
            <ToteCodeEditor
              v-model="draftContent"
              :language="editorLanguage"
              compact
              autofocus
              save-on-mod-enter
              cancel-on-escape
              aria-label="Edit clip content"
              @save="void saveEdit()"
              @cancel="cancelEdit()"
            />
            <template #fallback>
              <div class="flex h-full items-center justify-center text-xs text-[var(--tote-text-muted)]">
                Loading editor...
              </div>
            </template>
          </Suspense>
        </div>
        <div class="flex items-center justify-between gap-2">
          <span class="text-[11px] text-[var(--tote-accent-text)]">
            {{ isDirty ? 'Unsaved' : '' }}
          </span>
          <div class="flex items-center gap-2">
            <UButton size="xs" color="neutral" variant="ghost" :disabled="savingEdit" @click="cancelEdit()">
              Cancel
              <template #trailing>
                <UKbd value="Esc" size="sm" />
              </template>
            </UButton>
            <UButton
              size="xs"
              color="primary"
              :variant="isDirty ? 'solid' : 'soft'"
              :loading="savingEdit"
              :disabled="!isDirty || savingEdit"
              @click="void saveEdit()"
            >
              Save changes
              <template #trailing>
                <span class="inline-flex items-center gap-0.5">
                  <UKbd value="Ctrl" size="sm" />
                  <UKbd value="Enter" size="sm" />
                </span>
              </template>
            </UButton>
          </div>
        </div>
      </div>

      <!-- Image preview -->
      <div v-else-if="clip.kind === 'image'" class="flex flex-col gap-3 p-3">
        <div class="overflow-hidden rounded-md border border-[var(--tote-border)] bg-[var(--tote-bg)] p-2">
          <img
            v-if="imageSrc && !imageFailed"
            :src="imageSrc"
            :alt="clip.preview"
            :width="clip.width ?? undefined"
            :height="clip.height ?? undefined"
            class="max-h-[220px] w-full object-contain"
            @error="imageFailed = true"
          >
          <div
            v-else
            class="flex min-h-[120px] flex-col items-center justify-center gap-1.5 px-4 py-6 text-center text-xs text-[var(--tote-text-muted)]"
          >
            <UIcon name="i-lucide-image-off" class="size-5" />
            <span class="font-medium text-[var(--tote-text)]">Image file not found on disk</span>
            <span
              v-if="clip.imagePath && !clip.imagePath.startsWith('data:')"
              class="tote-meta-mono max-w-full font-mono text-[11px] [overflow-wrap:anywhere]"
            >
              {{ clip.imagePath }}
            </span>
          </div>
        </div>

        <div class="flex flex-wrap items-center gap-1.5">
          <UButton
            size="xs"
            :color="store.copiedClipId.value === clip.id ? 'primary' : 'neutral'"
            variant="soft"
            :icon="store.copiedClipId.value === clip.id ? 'i-lucide-check' : 'i-lucide-image'"
            @click="void store.pasteClip(clip, { copyOnly: true })"
          >
            {{ store.copiedClipId.value === clip.id ? 'Copied' : 'Copy image' }}
          </UButton>
          <UButton
            v-if="clip.imagePath && !clip.imagePath.startsWith('data:')"
            size="xs"
            :color="copiedField === 'path' ? 'primary' : 'neutral'"
            :variant="copiedField === 'path' ? 'soft' : 'ghost'"
            :icon="copiedField === 'path' ? 'i-lucide-check' : 'i-lucide-folder-open'"
            @click="void copyText(clip.imagePath, 'path')"
          >
            {{ copiedField === 'path' ? 'Copied' : 'Copy path' }}
          </UButton>
          <UButton
            size="xs"
            color="neutral"
            variant="ghost"
            icon="i-lucide-scan-text"
            :loading="ocrRunningForClip"
            :disabled="Boolean(store.ocrRunningId.value)"
            @click="void store.runClipOcr(clip)"
          >
            {{ clip.ocrText ? 'Re-run OCR' : 'Run OCR' }}
          </UButton>
          <span
            v-if="ocrProgressMessage"
            role="status"
            aria-live="polite"
            class="text-xs text-[var(--tote-text-muted)]"
          >
            {{ ocrProgressMessage }}
          </span>
          <UButton
            v-if="clip.ocrText"
            size="xs"
            :color="copiedField === 'ocr' ? 'primary' : 'neutral'"
            :variant="copiedField === 'ocr' ? 'soft' : 'ghost'"
            :icon="copiedField === 'ocr' ? 'i-lucide-check' : 'i-lucide-copy'"
            @click="void copyText(clip.ocrText, 'ocr')"
          >
            {{ copiedField === 'ocr' ? 'Copied' : 'Copy OCR' }}
          </UButton>
          <UButton
            v-if="store.aiConfigured.value"
            size="xs"
            color="neutral"
            variant="ghost"
            icon="i-lucide-sparkles"
            :loading="store.aiRunning.value"
            :disabled="store.aiRunning.value"
            @click="void runScreenshotContext()"
          >
            Summarize for AI
          </UButton>
        </div>

        <div class="border-t border-[var(--tote-border)] pt-2.5">
          <div class="mb-1 flex items-center justify-between gap-2">
            <p class="text-xs font-medium text-[var(--tote-text)]">
              Text in image
            </p>
          </div>
          <pre
            v-if="clip.ocrText"
            class="whitespace-pre-wrap break-words font-mono text-[13px] leading-[1.5] text-[var(--tote-text)] [overflow-wrap:anywhere]"
          >{{ clip.ocrText }}</pre>
          <div v-else class="flex flex-col gap-1 text-xs text-[var(--tote-text-muted)]">
            <p v-if="store.ocrStatus.value?.status === 'model_not_installed'">
              {{ store.ocrStatus.value.hint || 'The text recognition model downloads the first time you run OCR.' }}
            </p>
            <p v-else>
              No text read yet. Click Run OCR to read text from this image on your device.
            </p>
          </div>
        </div>
      </div>

      <!-- Color preview -->
      <div v-else-if="clip.kind === 'color'" class="flex flex-col gap-3 p-3">
        <button
          type="button"
          class="group relative h-20 w-full cursor-pointer rounded-md border border-[var(--tote-border-strong)] transition-opacity duration-120 hover:opacity-95 focus-visible:outline-2 focus-visible:outline-[var(--tote-accent)]"
          :style="{ backgroundColor: clip.content.trim() }"
          :aria-label="colorFormats ? `Copy ${colorFormats[activeColorKey]} and cycle format` : 'Copy color'"
          @click="void cycleAndCopyColor()"
        />

        <div
          v-if="colorContrast"
          class="grid grid-cols-2 gap-3 border-b border-[var(--tote-border)] pb-2.5 text-[11px] font-medium"
        >
          <div class="flex min-w-0 items-center justify-between gap-2">
            <span class="truncate text-[var(--tote-text-muted)]">Warm Obsidian</span>
            <span class="tote-meta-mono shrink-0 font-mono tabular-nums text-[var(--tote-text)]">
              {{ colorContrast.obsidian.formatted }} {{ colorContrast.obsidian.grade }}
            </span>
          </div>
          <div class="flex min-w-0 items-center justify-between gap-2">
            <span class="truncate text-[var(--tote-text-muted)]">Warm Paper</span>
            <span class="tote-meta-mono shrink-0 font-mono tabular-nums text-[var(--tote-text)]">
              {{ colorContrast.paper.formatted }} {{ colorContrast.paper.grade }}
            </span>
          </div>
        </div>

        <div v-if="colorFormats" class="divide-y divide-[var(--tote-border)] border-b border-[var(--tote-border)]">
          <div
            v-for="key in COLOR_FORMAT_ORDER"
            :key="key"
            class="flex items-center justify-between gap-2 py-2 text-xs"
          >
            <span class="tote-meta-mono shrink-0 font-mono text-[11px] font-medium uppercase text-[var(--tote-text-muted)]">
              {{ key }}
            </span>
            <button
              type="button"
              class="inline-flex min-w-0 cursor-pointer items-center gap-1.5 font-mono text-[13px] transition-colors duration-100 hover:text-[var(--tote-accent)]"
              :class="copiedField === `color:${key}` ? 'text-[var(--tote-accent-text)]' : 'text-[var(--tote-text)]'"
              @click="void copyText(colorFormats[key], `color:${key}`)"
            >
              <UIcon v-if="copiedField === `color:${key}`" name="i-lucide-check" class="size-3.5 shrink-0" />
              <span class="truncate">{{ copiedField === `color:${key}` ? 'Copied' : colorFormats[key] }}</span>
            </button>
          </div>
        </div>
        <p class="text-[11px] font-medium text-[var(--tote-text-muted)]">
          Click the swatch to copy and cycle formats.
        </p>
      </div>

      <!-- Code preview (shared read-only CodeMirror 6) -->
      <div v-else-if="clip.kind === 'code'">
        <Suspense v-if="clip.content.length <= 100_000">
          <ToteCodeEditor
            :key="clip.id"
            :model-value="clip.content"
            :language="previewLanguage"
            readonly
            :show-line-numbers="false"
            aria-label="Code preview"
          />
          <template #fallback>
            <pre
              class="tote-code-fallback m-0 overflow-x-auto p-3 font-mono text-[13px] leading-[1.5] text-[var(--tote-text)]"
            ><code>{{ clip.content }}</code></pre>
          </template>
        </Suspense>
        <pre
          v-else
          class="tote-code-fallback m-0 overflow-x-auto p-3 font-mono text-[13px] leading-[1.5] text-[var(--tote-text)]"
        ><code>{{ clip.content }}</code></pre>
      </div>

      <!-- Link / plain text preview -->
      <div v-else class="flex min-w-0 flex-col gap-3 p-3">
        <p dir="auto" class="min-w-0 w-full max-w-[65ch] whitespace-pre-wrap break-words text-[13px] leading-[1.5] text-[var(--tote-text)] [overflow-wrap:anywhere]">
          {{ clip.content }}
        </p>
        <div v-if="clip.kind === 'link'" class="flex items-center gap-2">
          <UButton
            size="xs"
            color="neutral"
            variant="soft"
            icon="i-lucide-link-2-off"
            @click="void store.applyTransform(clip, 'strip-tracking', 'copy')"
          >
            Copy clean URL
          </UButton>
        </div>
      </div>
    </div>
  </div>
</template>
