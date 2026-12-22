<script setup lang="ts">
import type { UrlPreview } from '~/types/tote'
import { resolveImageSrc, useToteBridge, writeSystemClipboard } from '~/composables/useToteBridge'
import { type EditorLang, hasMarkdownSyntax, normalizeEditorLang } from '~/utils/cmLanguages'
import { type ParsedColor, getColorSurfaceContrast, parseColorFormats } from '~/utils/colors'
import { clipTypeIcon, formatBytes, formatUserError } from '~/utils/format'

const ToteCodeEditor = defineAsyncComponent(() => import('~/components/ToteCodeEditor.vue'))
const ToteMarkdownPreview = defineAsyncComponent(() => import('~/components/ToteMarkdownPreview.vue'))
const ImageAnnotationModal = defineAsyncComponent(() => import('~/components/ImageAnnotationModal.vue'))

const props = defineProps<{
  nowMs?: number
}>()

const store = useToteStore()
const bridge = useToteBridge()
const toast = useToast()

const clip = computed(() => store.selectedClip.value)
const draftContent = ref('')
const editingOriginalContent = ref('')
const pendingDraftRestore = ref<{ clipId: string, draft: string, original: string } | null>(null)
const colorCycleIndex = ref(0)
const copiedField = ref<string | null>(null)
const savingEdit = ref(false)
const imageFailed = ref(false)
const annotateOpen = ref(false)
const markdownPreview = ref(true)
let copiedFieldTimer: ReturnType<typeof setTimeout> | null = null
let urlPreviewTimer: ReturnType<typeof setTimeout> | null = null

function handleAnnotatedSaved(updated: import('~/types/tote').Clip) {
  store.replaceClip(updated)
}

function openAnnotateForCurrentImage() {
  if (clip.value?.kind === 'image') {
    annotateOpen.value = true
  }
}

defineExpose({ openAnnotateForCurrentImage })

onBeforeUnmount(() => {
  if (copiedFieldTimer) {
    clearTimeout(copiedFieldTimer)
    copiedFieldTimer = null
  }
  if (urlPreviewTimer) {
    clearTimeout(urlPreviewTimer)
    urlPreviewTimer = null
  }
})

const isDirty = computed(() =>
  store.editingClip.value && draftContent.value !== editingOriginalContent.value,
)

const editorLanguage = computed<EditorLang>(() =>
  normalizeEditorLang(clip.value?.language) ?? 'markdown',
)

const previewLanguage = computed<EditorLang>(() =>
  normalizeEditorLang(clip.value?.language) ?? 'markdown',
)

const isMarkdownClip = computed(() => {
  const c = clip.value
  if (!c || c.summary) return false
  if (c.kind === 'code' && c.language?.toUpperCase() === 'MD') return true
  if (c.kind === 'text' && hasMarkdownSyntax(c.content)) return true
  return false
})

watch(() => clip.value?.id, () => {
  markdownPreview.value = true
})

const activeReceipt = computed(() => {
  const receipt = store.transformReceipt.value
  if (!receipt || !clip.value || receipt.clipId !== clip.value.id) return null
  return receipt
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

const pickedColor = ref('#295244')
const savingColor = ref(false)

const originalColorHex = computed(() => {
  if (!clip.value || clip.value.kind !== 'color') return null
  return parseColorFormats(clip.value.content)?.hex ?? null
})

watch(
  [() => clip.value?.id, () => clip.value?.content],
  () => {
    if (originalColorHex.value) {
      pickedColor.value = originalColorHex.value
    }
  },
  { immediate: true },
)

const effectiveColor = computed(() => {
  if (!clip.value || clip.value.kind !== 'color') return ''
  return pickedColor.value || clip.value.content.trim()
})

const colorModified = computed(() =>
  Boolean(originalColorHex.value && pickedColor.value.toLowerCase() !== originalColorHex.value.toLowerCase()),
)

const colorFormats = computed(() => {
  if (!clip.value || clip.value.kind !== 'color') return null
  return parseColorFormats(effectiveColor.value)
})

const colorContrast = computed(() => {
  if (!clip.value || clip.value.kind !== 'color') return null
  return getColorSurfaceContrast(effectiveColor.value)
})

async function savePickedColor() {
  if (!clip.value || !colorFormats.value || savingColor.value || !colorModified.value) return
  savingColor.value = true
  try {
    await store.updateClipContent(clip.value, colorFormats.value.hex)
  }
  finally {
    savingColor.value = false
  }
}

function resetPickedColor() {
  if (originalColorHex.value) {
    pickedColor.value = originalColorHex.value
  }
}

const urlPreview = ref<UrlPreview | null>(null)
const urlPreviewLoading = ref(false)
let urlPreviewRequestSeq = 0

watch(
  [() => clip.value?.id, () => clip.value?.kind, () => clip.value?.content],
  ([, kind, content]) => {
    const seq = ++urlPreviewRequestSeq
    if (urlPreviewTimer) {
      clearTimeout(urlPreviewTimer)
      urlPreviewTimer = null
    }
    if (kind !== 'link' || !content?.trim()) {
      urlPreview.value = null
      urlPreviewLoading.value = false
      return
    }
    urlPreview.value = null
    urlPreviewLoading.value = true
    const targetUrl = content.trim()
    urlPreviewTimer = setTimeout(() => {
      urlPreviewTimer = null
      void bridge.fetchUrlPreview(targetUrl)
        .then((res) => {
          if (seq === urlPreviewRequestSeq) {
            urlPreview.value = res
          }
        })
        .catch(() => {
          if (seq === urlPreviewRequestSeq) {
            urlPreview.value = null
          }
        })
        .finally(() => {
          if (seq === urlPreviewRequestSeq) {
            urlPreviewLoading.value = false
          }
        })
    }, 120)
  },
  { immediate: true },
)

const parsedLinkDomain = computed(() => {
  if (urlPreview.value?.domain) return urlPreview.value.domain
  if (!clip.value || clip.value.kind !== 'link') return ''
  try {
    return new URL(clip.value.content.trim()).hostname.replace(/^www\./, '')
  }
  catch {
    return ''
  }
})

function openExternalLink(rawUrl: string) {
  void bridge.openExternalUrl(rawUrl)
}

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
  const visionEnabled = store.appSettings.value.aiVisionEnabled
  if (!clip.value.ocrText?.trim() && !visionEnabled) return
  let imageBytes: Uint8Array | null = null
  if (visionEnabled) {
    try {
      imageBytes = await bridge.readClipImageBytes(clip.value.id)
    }
    catch {
      imageBytes = null
    }
  }
  const result = await store.runAiAction('screenshot-to-context', {
    ocrText: clip.value.ocrText ?? undefined,
    imagePath: clip.value.imagePath,
    imageBytes,
  })
  if (result) {
    await store.saveGeneratedClip(result, 'AI Summary', 'Summary saved')
  }
}

async function runTextCleanup() {
  if (!clip.value || clip.value.kind === 'image' || clip.value.kind === 'file' || store.aiRunning.value) return
  const targetClip = clip.value
  if (targetClip.sourceApp === 'Context Bundle') {
    const polished = await store.runAiAction('polish-bundle', { bundleMarkdown: targetClip.content })
    if (!polished) return
    const nextBundle = `${polished.trimEnd()}\n`
    const ok = await store.replaceClipWithUndo(targetClip, nextBundle, {
      label: 'Bundle polished and copied',
      icon: 'i-coolicons-sparkles-round',
      copy: true,
    })
    if (ok) {
      await store.saveActiveBundle(nextBundle)
    }
    return
  }
  const result = await store.runAiAction('cleanup-text', { text: targetClip.content })
  if (result) {
    await store.replaceClipWithUndo(targetClip, result, {
      label: 'Clip cleaned up and copied',
      icon: 'i-coolicons-sparkles-round',
      copy: true,
    })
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
      :markdown-capable="isMarkdownClip"
      :markdown-preview="markdownPreview"
      :ai-configured="store.aiConfigured.value"
      :ai-running="store.aiRunning.value"
      @copy="void store.pasteClip(clip, { copyOnly: true })"
      @transform="id => clip && void store.applyTransform(clip, id, 'replace')"
      @cleanup="void runTextCleanup()"
      @toggle-edit="store.editingClip.value = !store.editingClip.value"
      @toggle-markdown-preview="markdownPreview = !markdownPreview"
      @pick-collection="store.openCollectionPicker(clip)"
      @toggle-pin="void store.togglePin(clip)"
      @toggle-mcp="void store.toggleMcpShared(clip)"
    />

    <Transition name="tote-receipt">
      <div
        v-if="activeReceipt"
        role="status"
        aria-live="polite"
        class="flex items-center justify-between gap-2 border-b border-[var(--tote-border)] bg-[var(--tote-surface-subtle)] px-4 py-1.5 text-xs"
      >
        <div class="flex min-w-0 items-center gap-2 text-[var(--tote-text)]">
          <UIcon :name="activeReceipt.icon" class="size-3.5 shrink-0 text-[var(--tote-accent-text)]" />
          <span class="truncate">{{ activeReceipt.label }}</span>
          <span
            v-if="activeReceipt.steps > 1"
            class="tote-meta-mono shrink-0 font-mono text-[11px] tabular-nums text-[var(--tote-text-muted)]"
          >
            ({{ activeReceipt.steps }} steps)
          </span>
        </div>
        <div class="flex shrink-0 items-center gap-1">
          <UButton
            v-if="activeReceipt.canUndo"
            size="xs"
            color="neutral"
            variant="soft"
            @click="void store.undoLastTransform(activeReceipt.clipId)"
          >
            Undo
          </UButton>
          <UButton
            size="xs"
            color="neutral"
            variant="ghost"
            icon="i-coolicons-close-round"
            aria-label="Dismiss transform notice"
            @click="store.clearTransformReceipt()"
          />
        </div>
      </div>
    </Transition>

    <div class="tote-contain min-h-0 flex-1 overflow-y-auto">
      <div v-if="clip.summary && clip.kind !== 'color' && clip.kind !== 'image'" class="flex flex-col gap-2 p-3">
        <div class="h-3.5 w-3/4 rounded-xs bg-[var(--tote-surface-subtle)]" />
        <div class="h-3.5 w-full rounded-xs bg-[var(--tote-surface-subtle)]" />
        <div class="h-3.5 w-2/3 rounded-xs bg-[var(--tote-surface-subtle)]" />
      </div>

      <div v-else-if="store.editingClip.value" class="flex h-full flex-col gap-2 p-3">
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

      <div v-else-if="clip.kind === 'image'" class="flex flex-col gap-3 p-3">
        <div class="flex items-center justify-center overflow-hidden rounded-md bg-[var(--tote-surface-subtle)] p-2.5">
          <div
            v-if="imageSrc && !imageFailed"
            class="relative inline-flex max-w-full overflow-hidden rounded-sm after:pointer-events-none after:absolute after:inset-0 after:rounded-sm after:shadow-[inset_0_0_0_1px_rgba(0,0,0,0.08)] dark:after:shadow-[inset_0_0_0_1px_rgba(255,255,255,0.10)]"
          >
            <img
              :src="imageSrc"
              :alt="clip.preview"
              :width="clip.width ?? undefined"
              :height="clip.height ?? undefined"
              class="block max-h-[240px] max-w-full object-contain"
              @error="imageFailed = true"
            >
          </div>
          <div
            v-else
            class="flex min-h-[120px] flex-col items-center justify-center gap-1.5 px-4 py-6 text-center text-xs text-[var(--tote-text-muted)]"
          >
            <UIcon name="i-coolicons-image-off-round" class="size-5" />
            <span class="font-medium text-[var(--tote-text)]">Image file not found on disk</span>
            <span
              v-if="clip.imagePath && !clip.imagePath.startsWith('data:')"
              class="tote-meta-mono max-w-full font-mono text-[11px] [overflow-wrap:anywhere]"
            >
              {{ clip.imagePath }}
            </span>
          </div>
        </div>

        <div class="flex flex-wrap items-center gap-1">
          <UButton
            size="xs"
            color="primary"
            variant="soft"
            icon="i-coolicons-pencil-ruler-round"
            @click="annotateOpen = true"
          >
            Annotate
          </UButton>
          <UButton
            v-if="clip.imagePath && !clip.imagePath.startsWith('data:')"
            size="xs"
            :color="copiedField === 'path' ? 'primary' : 'neutral'"
            :variant="copiedField === 'path' ? 'soft' : 'ghost'"
            :icon="copiedField === 'path' ? 'i-coolicons-check-round' : 'i-coolicons-folder-open-round'"
            @click="void copyText(clip.imagePath, 'path')"
          >
            {{ copiedField === 'path' ? 'Copied' : 'Copy path' }}
          </UButton>
          <UButton
            size="xs"
            color="neutral"
            variant="ghost"
            icon="i-coolicons-scan-text-round"
            :loading="ocrRunningForClip"
            :disabled="Boolean(store.ocrRunningId.value)"
            @click="void store.runClipOcr(clip)"
          >
            {{ clip.ocrText ? 'Re-run OCR' : 'Run OCR' }}
          </UButton>
          <UTooltip
            v-if="store.aiConfigured.value"
            :text="clip.ocrText?.trim() ? 'Organize OCR text as Markdown context' : 'Run OCR first so AI has text to read'"
          >
            <UButton
              size="xs"
              color="neutral"
              variant="ghost"
              icon="i-coolicons-sparkles-round"
              :loading="store.aiRunning.value"
              :disabled="store.aiRunning.value || !clip.ocrText?.trim()"
              @click="void runScreenshotContext()"
            >
              Summarize for AI
            </UButton>
          </UTooltip>
          <span
            v-if="ocrProgressMessage"
            role="status"
            aria-live="polite"
            class="pl-1 text-xs text-[var(--tote-text-muted)]"
          >
            {{ ocrProgressMessage }}
          </span>
        </div>

        <div class="pt-1">
          <div class="mb-1 flex items-center justify-between gap-2">
            <p class="text-xs font-medium text-[var(--tote-text)]">
              Text in image
            </p>
            <UButton
              v-if="clip.ocrText"
              size="xs"
              :color="copiedField === 'ocr' ? 'primary' : 'neutral'"
              :variant="copiedField === 'ocr' ? 'soft' : 'ghost'"
              :icon="copiedField === 'ocr' ? 'i-coolicons-check-round' : 'i-coolicons-copy-round'"
              @click="void copyText(clip.ocrText, 'ocr')"
            >
              {{ copiedField === 'ocr' ? 'Copied' : 'Copy OCR' }}
            </UButton>
          </div>
          <pre
            v-if="clip.ocrText"
            class="whitespace-pre-wrap break-words rounded-md bg-[var(--tote-surface-subtle)] p-2.5 font-mono text-[13px] leading-[1.5] text-[var(--tote-text)] [overflow-wrap:anywhere]"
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

      <div v-else-if="clip.kind === 'file'" class="flex flex-col gap-3 p-4">
        <div class="flex items-center gap-3 rounded-md bg-[var(--tote-surface-subtle)] p-3">
          <span class="flex size-10 shrink-0 items-center justify-center rounded-md bg-[var(--tote-surface)] text-[var(--tote-accent-text)]">
            <UIcon :name="clipTypeIcon(clip)" class="size-5" />
          </span>
          <div class="min-w-0 flex-1">
            <p class="truncate text-sm font-medium text-[var(--tote-text)]">
              {{ clip.preview }}
            </p>
            <p class="tote-meta-mono mt-0.5 flex items-center gap-2 font-mono text-[11px] tabular-nums text-[var(--tote-text-muted)]">
              <span>{{ clip.language || 'FILE' }}</span>
              <template v-if="clip.byteSize > 0">
                <span class="h-3 w-px bg-[var(--tote-border-strong)]" aria-hidden="true" />
                <span>{{ formatBytes(clip.byteSize) }}</span>
              </template>
            </p>
          </div>
        </div>

        <div class="flex flex-wrap items-center gap-1.5">
          <UButton
            size="sm"
            color="primary"
            variant="soft"
            icon="i-coolicons-copy-round"
            @click="void store.pasteClip(clip, { copyOnly: true })"
          >
            Copy file
          </UButton>
          <UButton
            size="sm"
            :color="copiedField === 'path' ? 'primary' : 'neutral'"
            :variant="copiedField === 'path' ? 'soft' : 'ghost'"
            :icon="copiedField === 'path' ? 'i-coolicons-check-round' : 'i-coolicons-folder-share-corner-round'"
            @click="void copyText(clip.content, 'path')"
          >
            {{ copiedField === 'path' ? 'Copied' : 'Copy path' }}
          </UButton>
        </div>

        <div class="flex flex-col gap-1">
          <p class="text-xs font-medium text-[var(--tote-text-muted)]">
            File location
          </p>
          <ul class="flex flex-col gap-1">
            <li
              v-for="filePath in clip.content.split('\n').filter(Boolean)"
              :key="filePath"
              class="tote-meta-mono break-all rounded-md bg-[var(--tote-surface-subtle)] px-2.5 py-1.5 font-mono text-[11px] leading-relaxed text-[var(--tote-text)]"
            >
              {{ filePath }}
            </li>
          </ul>
        </div>
      </div>

      <div v-else-if="clip.kind === 'color'" class="flex flex-col gap-3 p-3">
        <div class="flex items-center justify-between gap-2">
          <div class="flex min-w-0 items-center gap-2">
            <button
              type="button"
              class="h-8 w-8 shrink-0 cursor-pointer rounded-md border border-[var(--tote-border-strong)] transition-opacity duration-120 hover:opacity-90 focus-visible:outline-2 focus-visible:outline-[var(--tote-accent)]"
              :style="{ backgroundColor: effectiveColor }"
              :aria-label="colorFormats ? `Copy ${colorFormats[activeColorKey]} and cycle format` : 'Copy color'"
              @click="void cycleAndCopyColor()"
            />
            <button
              v-if="colorModified && originalColorHex"
              type="button"
              class="h-6 w-6 shrink-0 cursor-pointer rounded-sm border border-[var(--tote-border-strong)] opacity-80 transition-opacity duration-100 hover:opacity-100"
              :style="{ backgroundColor: originalColorHex }"
              :title="`Original: ${originalColorHex} (click to reset)`"
              :aria-label="`Reset to original color ${originalColorHex}`"
              @click="resetPickedColor()"
            />
            <div class="min-w-0">
              <p class="truncate font-mono text-[13px] font-medium text-[var(--tote-text)]">
                {{ colorFormats?.hex || effectiveColor }}
              </p>
              <p class="text-[11px] text-[var(--tote-text-muted)]">
                Click swatch to copy &amp; cycle
              </p>
            </div>
          </div>

          <div v-if="colorModified" class="flex shrink-0 items-center gap-1">
            <UButton
              size="xs"
              color="neutral"
              variant="ghost"
              @click="resetPickedColor()"
            >
              Reset
            </UButton>
            <UButton
              size="xs"
              color="primary"
              variant="solid"
              :loading="savingColor"
              :disabled="savingColor"
              @click="void savePickedColor()"
            >
              Save
            </UButton>
          </div>
        </div>

        <div class="rounded-md bg-[var(--tote-surface-subtle)] p-2.5">
          <UColorPicker
            v-model="pickedColor"
            format="hex"
            size="sm"
            :throttle="30"
          />
        </div>

        <div
          v-if="colorContrast"
          class="grid grid-cols-2 gap-3 rounded-md bg-[var(--tote-surface-subtle)] px-3 py-2 text-[11px] font-medium"
        >
          <div class="flex min-w-0 items-center justify-between gap-2">
            <span class="truncate text-[var(--tote-text-muted)]">Dark</span>
            <span class="tote-meta-mono inline-flex shrink-0 items-center gap-1.5 font-mono tabular-nums text-[var(--tote-text)]">
              <span>{{ colorContrast.obsidian.formatted }}</span>
              <span
                class="inline-flex items-center gap-0.5 rounded-sm px-1.5 py-0.5 text-[11px] leading-none"
                :class="colorContrast.obsidian.grade === 'Fail'
                  ? 'bg-[color-mix(in_srgb,var(--tote-danger)_14%,transparent)] text-[var(--tote-danger)]'
                  : 'bg-[var(--tote-accent-soft)] text-[var(--tote-accent-text)]'"
              >
                <UIcon
                  :name="colorContrast.obsidian.grade === 'Fail' ? 'i-coolicons-close-round' : 'i-coolicons-check-round'"
                  class="size-3 shrink-0"
                />
                {{ colorContrast.obsidian.grade }}
              </span>
            </span>
          </div>
          <div class="flex min-w-0 items-center justify-between gap-2">
            <span class="truncate text-[var(--tote-text-muted)]">Light</span>
            <span class="tote-meta-mono inline-flex shrink-0 items-center gap-1.5 font-mono tabular-nums text-[var(--tote-text)]">
              <span>{{ colorContrast.paper.formatted }}</span>
              <span
                class="inline-flex items-center gap-0.5 rounded-sm px-1.5 py-0.5 text-[11px] leading-none"
                :class="colorContrast.paper.grade === 'Fail'
                  ? 'bg-[color-mix(in_srgb,var(--tote-danger)_14%,transparent)] text-[var(--tote-danger)]'
                  : 'bg-[var(--tote-accent-soft)] text-[var(--tote-accent-text)]'"
              >
                <UIcon
                  :name="colorContrast.paper.grade === 'Fail' ? 'i-coolicons-close-round' : 'i-coolicons-check-round'"
                  class="size-3 shrink-0"
                />
                {{ colorContrast.paper.grade }}
              </span>
            </span>
          </div>
        </div>

        <div v-if="colorFormats" class="flex flex-col gap-0.5">
          <div
            v-for="key in COLOR_FORMAT_ORDER"
            :key="key"
            class="-mx-2 flex items-center justify-between gap-2 rounded-md px-2 py-2 text-xs transition-colors duration-100 hover:bg-[var(--tote-surface-hover)]"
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
              <UIcon v-if="copiedField === `color:${key}`" name="i-coolicons-check-round" class="size-3.5 shrink-0" />
              <span class="truncate">{{ copiedField === `color:${key}` ? 'Copied' : colorFormats[key] }}</span>
            </button>
          </div>
        </div>
      </div>

      <div v-else-if="isMarkdownClip && markdownPreview">
        <Suspense v-if="clip.content.length <= 100_000">
          <ToteMarkdownPreview :content="clip.content" aria-label="Markdown preview" />
          <template #fallback>
            <div class="flex flex-col gap-2 p-4">
              <div class="h-4 w-2/5 rounded-xs bg-[var(--tote-surface-subtle)]" />
              <div class="h-3.5 w-full rounded-xs bg-[var(--tote-surface-subtle)]" />
              <div class="h-3.5 w-4/5 rounded-xs bg-[var(--tote-surface-subtle)]" />
            </div>
          </template>
        </Suspense>
        <pre
          v-else
          class="tote-code-fallback m-0 overflow-x-auto p-3 font-mono text-[13px] leading-[1.5] text-[var(--tote-text)]"
        ><code>{{ clip.content }}</code></pre>
      </div>

      <div v-else-if="clip.kind === 'code'">
        <Suspense v-if="clip.content.length <= 100_000">
          <ToteCodeEditor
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

      <div v-else-if="clip.kind === 'link'" class="flex min-w-0 flex-col gap-3 p-3">
        <div class="flex min-w-0 flex-col gap-2 rounded-md bg-[var(--tote-surface-subtle)] p-3">
          <div class="flex items-center justify-between gap-2 text-[11px] text-[var(--tote-text-muted)]">
            <span class="tote-meta-mono inline-flex min-w-0 items-center gap-1.5 font-mono">
              <UIcon name="i-coolicons-globe-round" class="size-3.5 shrink-0 text-[var(--tote-accent)]" />
              <span class="truncate">{{ parsedLinkDomain || 'Link' }}</span>
            </span>
            <span v-if="urlPreview?.siteName && urlPreview.siteName.toLowerCase() !== parsedLinkDomain.toLowerCase()" class="shrink-0 truncate">
              {{ urlPreview.siteName }}
            </span>
          </div>

          <div v-if="urlPreviewLoading" class="flex flex-col gap-1.5 py-0.5">
            <div class="h-3.5 w-3/4 rounded-xs bg-[var(--tote-surface-hover)]" />
            <div class="h-3 w-full rounded-xs bg-[var(--tote-surface-hover)]" />
          </div>
          <template v-else-if="urlPreview?.title || urlPreview?.description">
            <p v-if="urlPreview.title" class="text-[13px] font-semibold leading-snug text-[var(--tote-text)]">
              {{ urlPreview.title }}
            </p>
            <p v-if="urlPreview.description" class="line-clamp-3 text-xs leading-relaxed text-[var(--tote-text-muted)]">
              {{ urlPreview.description }}
            </p>
          </template>
          <p v-else-if="urlPreview?.skippedReason" class="text-[11px] text-[var(--tote-text-muted)]">
            {{ urlPreview.skippedReason }}
          </p>

          <p dir="auto" class="tote-meta-mono min-w-0 break-all pt-1 font-mono text-[11px] leading-relaxed text-[var(--tote-text-muted)]">
            {{ clip.content }}
          </p>
        </div>

        <div class="flex flex-wrap items-center gap-1.5">
          <UButton
            size="xs"
            color="primary"
            variant="soft"
            icon="i-coolicons-external-link-round"
            @click="openExternalLink(clip.content)"
          >
            Open link
          </UButton>
          <UButton
            size="xs"
            color="neutral"
            variant="ghost"
            icon="i-coolicons-link-break-round"
            @click="void store.applyTransform(clip, 'strip-tracking', 'copy')"
          >
            Copy clean URL
          </UButton>
        </div>
      </div>

      <div v-else class="flex min-w-0 flex-col gap-3 p-3">
        <p dir="auto" class="min-w-0 w-full max-w-[65ch] whitespace-pre-wrap break-words text-[13px] leading-[1.5] text-[var(--tote-text)] [overflow-wrap:anywhere]">
          {{ clip.content }}
        </p>
      </div>
    </div>

    <ImageAnnotationModal
      v-if="annotateOpen && clip?.kind === 'image'"
      v-model:open="annotateOpen"
      :clip="clip"
      @saved="handleAnnotatedSaved"
    />
  </div>
</template>
