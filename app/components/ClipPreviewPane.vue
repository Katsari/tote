<script setup lang="ts">
import type { UrlPreview } from '~/types/tote'
import { isTauri, resolveImageSrc, useToteBridge, writeSystemClipboard } from '~/composables/useToteBridge'
import { type EditorLang, hasMarkdownSyntax, normalizeEditorLang } from '~/utils/cmLanguages'
import { type ParsedColor, getColorSurfaceContrast, parseColorDetails } from '~/utils/colors'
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
const revealingFile = ref(false)
const markdownPreview = ref(true)

async function revealInFileManager(path: string) {
  if (revealingFile.value || !path.trim()) return
  revealingFile.value = true
  try {
    await bridge.revealInFileManager(path)
  }
  catch (err) {
    toast.add({
      title: 'Could not open file manager',
      description: formatUserError(err, 'Check that the file still exists on disk.'),
      color: 'error',
    })
  }
  finally {
    revealingFile.value = false
  }
}
let copiedFieldTimer: ReturnType<typeof setTimeout> | null = null
let urlPreviewTimer: ReturnType<typeof setTimeout> | null = null

function handleAnnotatedSaved(updated: import('~/types/tote').Clip) {
  store.replaceClip(updated)
}

onBeforeUnmount(() => {
  if (store.editingClip.value) {
    store.editingClip.value = false
  }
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

let editHydratedForClipId: string | null = null

watch(
  [() => store.editingClip.value, () => clip.value?.id, () => clip.value?.summary],
  ([editing, id, isSummary]) => {
    if (!editing || !clip.value || !id) {
      editHydratedForClipId = null
      return
    }
    if (isSummary) {
      void store.ensureClipLoaded(clip.value)
      return
    }
    if (editHydratedForClipId === id) return
    editHydratedForClipId = id
    if (pendingDraftRestore.value?.clipId === id) {
      draftContent.value = pendingDraftRestore.value.draft
      editingOriginalContent.value = pendingDraftRestore.value.original
      pendingDraftRestore.value = null
    }
    else {
      draftContent.value = clip.value.content
      editingOriginalContent.value = clip.value.content
    }
  },
  { immediate: true },
)

const COLOR_FORMAT_ORDER: Array<keyof ParsedColor> = ['hex', 'rgb', 'hsl']

const pickedColor = ref('#a985e6')
const pickedAlpha = ref(100)
const savingColor = ref(false)

const originalColorDetails = computed(() => {
  if (!clip.value || clip.value.kind !== 'color') return null
  return parseColorDetails(clip.value.content)
})

watch(
  [() => clip.value?.id, () => clip.value?.content],
  () => {
    if (originalColorDetails.value) {
      pickedColor.value = originalColorDetails.value.baseHex
      pickedAlpha.value = Math.round(originalColorDetails.value.alpha * 100)
    }
  },
  { immediate: true },
)

const effectiveBaseHex = computed(() => {
  if (!clip.value || clip.value.kind !== 'color') return ''
  return pickedColor.value || originalColorDetails.value?.baseHex || clip.value.content.trim()
})

const colorDetails = computed(() => {
  if (!clip.value || clip.value.kind !== 'color') return null
  return parseColorDetails(effectiveBaseHex.value, pickedAlpha.value / 100)
})

const colorFormats = computed<ParsedColor | null>(() => {
  if (!colorDetails.value) return null
  return {
    hex: colorDetails.value.hex,
    rgb: colorDetails.value.rgb,
    hsl: colorDetails.value.hsl,
  }
})

const colorModified = computed(() => {
  if (!originalColorDetails.value || !colorDetails.value) return false
  return colorDetails.value.hex.toLowerCase() !== originalColorDetails.value.hex.toLowerCase()
})

const colorContrast = computed(() => {
  if (!clip.value || clip.value.kind !== 'color') return null
  return getColorSurfaceContrast(effectiveBaseHex.value, pickedAlpha.value / 100)
})

function syncColorPickerBounds() {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event('resize'))
  }
}

function handlePreviewAlphaInput(event: Event) {
  const val = Number((event.target as HTMLInputElement).value)
  if (Number.isFinite(val)) {
    pickedAlpha.value = Math.max(0, Math.min(100, Math.round(val)))
  }
}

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
  if (originalColorDetails.value) {
    pickedColor.value = originalColorDetails.value.baseHex
    pickedAlpha.value = Math.round(originalColorDetails.value.alpha * 100)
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
    : 'Downloading text recognition model...'
})

const filePaths = computed(() =>
  clip.value?.kind === 'file'
    ? clip.value.content.split('\n').filter(Boolean)
    : [],
)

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

async function runTextCleanup() {
  if (!clip.value || clip.value.kind === 'image' || clip.value.kind === 'file' || store.aiRunning.value) return
  const targetClip = (clip.value.summary ? await store.ensureClipLoaded(clip.value) : clip.value) ?? clip.value
  if (targetClip.summary) {
    toast.add({
      title: 'Could not load clip',
      description: 'Try selecting the clip again before running AI cleanup.',
      color: 'error',
    })
    return
  }
  if (targetClip.sourceApp === 'Context Bundle') {
    store.requestAiPreview({
      actionId: 'polish-bundle',
      label: 'Polish bundle',
      icon: 'i-coolicons-sparkles-round',
      clip: targetClip,
    })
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
            v-if="isTauri() && clip.imagePath && !clip.imagePath.startsWith('data:') && !imageFailed"
            size="xs"
            color="neutral"
            variant="ghost"
            icon="i-coolicons-folder-open-round"
            :disabled="revealingFile"
            @click="void revealInFileManager(clip.imagePath)"
          >
            Show in file manager
          </UButton>
          <UButton
            v-if="clip.imagePath && !clip.imagePath.startsWith('data:')"
            size="xs"
            :color="copiedField === 'path' ? 'primary' : 'neutral'"
            :variant="copiedField === 'path' ? 'soft' : 'ghost'"
            :icon="copiedField === 'path' ? 'i-coolicons-check-round' : 'i-coolicons-copy-round'"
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
              {{ copiedField === 'ocr' ? 'Copied' : 'Copy text' }}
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
            v-if="isTauri() && filePaths.length === 1 && filePaths[0]"
            size="sm"
            color="neutral"
            variant="soft"
            icon="i-coolicons-folder-open-round"
            :disabled="revealingFile"
            @click="void revealInFileManager(filePaths[0])"
          >
            Show in file manager
          </UButton>
          <UButton
            size="sm"
            :color="copiedField === 'path' ? 'primary' : 'neutral'"
            :variant="copiedField === 'path' ? 'soft' : 'ghost'"
            :icon="copiedField === 'path' ? 'i-coolicons-check-round' : 'i-coolicons-folder-share-corner-round'"
            @click="void copyText(clip.content, 'path')"
          >
            {{ copiedField === 'path' ? 'Copied' : (filePaths.length > 1 ? 'Copy paths' : 'Copy path') }}
          </UButton>
        </div>

        <div class="flex flex-col gap-1">
          <p class="text-xs font-medium text-[var(--tote-text-muted)]">
            {{ filePaths.length > 1 ? 'File locations' : 'File location' }}
          </p>
          <ul class="flex flex-col gap-1">
            <li
              v-for="filePath in filePaths"
              :key="filePath"
              class="flex items-center justify-between gap-2 rounded-md bg-[var(--tote-surface-subtle)] px-2.5 py-1.5"
            >
              <span class="tote-meta-mono min-w-0 flex-1 break-all font-mono text-[11px] leading-relaxed text-[var(--tote-text)]">
                {{ filePath }}
              </span>
              <UTooltip v-if="isTauri() && filePaths.length > 1" text="Show in file manager">
                <UButton
                  size="xs"
                  color="neutral"
                  variant="ghost"
                  icon="i-coolicons-folder-open-round"
                  aria-label="Show in file manager"
                  class="shrink-0"
                  :disabled="revealingFile"
                  @click="void revealInFileManager(filePath)"
                />
              </UTooltip>
            </li>
          </ul>
        </div>
      </div>

      <div v-else-if="clip.kind === 'color'" class="flex flex-col gap-3.5 p-3">
        <!-- Header: Split New/Original Swatch + Active Value + Reset/Save -->
        <div class="flex items-center justify-between gap-2 border-b border-[var(--tote-border)] pb-3">
          <div class="flex min-w-0 items-center gap-2.5">
            <div class="tote-checker flex h-8 w-12 shrink-0 overflow-hidden rounded-md border border-[var(--tote-border-strong)]">
              <button
                type="button"
                class="block h-full w-1/2 cursor-pointer transition-opacity duration-120 hover:opacity-90"
                :style="{ backgroundColor: colorDetails?.cssRgba || effectiveBaseHex }"
                :title="colorFormats ? `Copy ${colorFormats[activeColorKey]}` : 'Copy color'"
                :aria-label="colorFormats ? `Copy ${colorFormats[activeColorKey]} and cycle format` : 'Copy color'"
                @click="void cycleAndCopyColor()"
              />
              <button
                type="button"
                class="block h-full w-1/2 cursor-pointer transition-opacity duration-120 hover:opacity-90"
                :style="{ backgroundColor: originalColorDetails?.cssRgba || effectiveBaseHex }"
                :title="originalColorDetails ? `Original: ${originalColorDetails.hex} (click to reset)` : 'Original color'"
                :aria-label="originalColorDetails ? `Reset to original color ${originalColorDetails.hex}` : 'Original color'"
                @click="resetPickedColor()"
              />
            </div>
            <div class="min-w-0">
              <p class="truncate font-mono text-[13px] font-semibold text-[var(--tote-text)]">
                {{ colorFormats?.hex || effectiveBaseHex }}
              </p>
              <p class="text-[11px] text-[var(--tote-text-muted)]">
                Click any format below to copy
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

        <!-- Balanced 2-Column Body: Picker + Opacity (left) | Live Contrast Check (right) -->
        <div class="grid grid-cols-1 items-start gap-3.5 sm:grid-cols-2">
          <div class="flex flex-col gap-2.5">
            <div @pointerdown.capture="syncColorPickerBounds">
              <UColorPicker
                v-model="pickedColor"
                format="hex"
                size="sm"
                :throttle="30"
                :ui="{ picker: 'gap-2.5', selector: 'flex-1 w-full h-[142px]', track: 'h-[142px]' }"
              />
            </div>

            <div class="flex items-center gap-2">
              <div class="tote-checker relative flex h-3.5 flex-1 items-center overflow-hidden rounded-full border border-[var(--tote-border-strong)]">
                <div
                  class="pointer-events-none absolute inset-0"
                  :style="{ background: `linear-gradient(90deg, transparent 0%, ${effectiveBaseHex} 100%)` }"
                />
                <input
                  type="range"
                  min="0"
                  max="100"
                  step="1"
                  :value="pickedAlpha"
                  aria-label="Color opacity"
                  class="tote-opacity-range relative z-10 h-3.5 w-full cursor-pointer appearance-none bg-transparent"
                  @input="handlePreviewAlphaInput"
                >
              </div>
              <span class="w-9 shrink-0 text-right font-mono text-[11px] tabular-nums text-[var(--tote-text-muted)]">
                {{ pickedAlpha }}%
              </span>
            </div>
          </div>

          <div v-if="colorContrast" class="flex flex-col gap-2">
            <div class="flex items-center justify-between text-[11px]">
              <span class="font-semibold text-[var(--tote-text)]">Text contrast</span>
              <span class="text-[var(--tote-text-muted)]">WCAG readability</span>
            </div>

            <!-- On Dark card -->
            <div
              class="flex items-center justify-between gap-2.5 rounded-md border border-[var(--tote-border)] px-2.5 py-2"
              style="background-color: #111214"
            >
              <div class="flex min-w-0 items-center gap-2.5">
                <span
                  class="select-none text-lg font-semibold leading-none"
                  :style="{ color: colorDetails?.cssRgba || effectiveBaseHex }"
                >
                  Aa
                </span>
                <div class="min-w-0">
                  <div class="text-xs font-medium" style="color: #f0f1f2">
                    On dark
                  </div>
                  <div class="truncate text-[11px]" style="color: #9399a2">
                    {{ colorContrast.obsidian.summary }}
                  </div>
                </div>
              </div>
              <div class="shrink-0 text-right">
                <div class="font-mono text-[11px] font-semibold tabular-nums" style="color: #f0f1f2">
                  {{ colorContrast.obsidian.formatted }}
                </div>
                <span
                  class="mt-0.5 inline-block rounded-xs px-1.5 py-0.5 font-mono text-[10px] leading-none"
                  :style="colorContrast.obsidian.grade === 'Fail'
                    ? { backgroundColor: 'rgba(240, 110, 110, 0.18)', color: '#f06e6e' }
                    : { backgroundColor: 'rgba(169, 133, 230, 0.22)', color: '#cbb0f7' }"
                >
                  {{ colorContrast.obsidian.grade }}
                </span>
              </div>
            </div>

            <!-- On Light card -->
            <div
              class="flex items-center justify-between gap-2.5 rounded-md border border-[var(--tote-border)] px-2.5 py-2"
              style="background-color: #f7f7f5"
            >
              <div class="flex min-w-0 items-center gap-2.5">
                <span
                  class="select-none text-lg font-semibold leading-none"
                  :style="{ color: colorDetails?.cssRgba || effectiveBaseHex }"
                >
                  Aa
                </span>
                <div class="min-w-0">
                  <div class="text-xs font-medium" style="color: #18191b">
                    On light
                  </div>
                  <div class="truncate text-[11px]" style="color: #5a5f66">
                    {{ colorContrast.paper.summary }}
                  </div>
                </div>
              </div>
              <div class="shrink-0 text-right">
                <div class="font-mono text-[11px] font-semibold tabular-nums" style="color: #18191b">
                  {{ colorContrast.paper.formatted }}
                </div>
                <span
                  class="mt-0.5 inline-block rounded-xs px-1.5 py-0.5 font-mono text-[10px] leading-none"
                  :style="colorContrast.paper.grade === 'Fail'
                    ? { backgroundColor: 'rgba(185, 28, 28, 0.12)', color: '#b91c1c' }
                    : { backgroundColor: 'rgba(109, 71, 184, 0.14)', color: '#543299' }"
                >
                  {{ colorContrast.paper.grade }}
                </span>
              </div>
            </div>
          </div>
        </div>

        <!-- Copyable Formats (same row when space allows, wraps cleanly on narrow panes) -->
        <div
          v-if="colorFormats"
          class="grid gap-1.5 border-t border-[var(--tote-border)] pt-3 [grid-template-columns:repeat(auto-fit,minmax(148px,1fr))]"
        >
          <button
            v-for="key in COLOR_FORMAT_ORDER"
            :key="key"
            type="button"
            class="flex min-w-0 cursor-pointer items-center justify-between gap-2 rounded-md border border-[var(--tote-border)] bg-[var(--tote-surface-subtle)] px-2.5 py-1.5 text-left text-xs transition-colors duration-100 hover:border-[var(--tote-accent)]"
            :title="`Copy ${colorFormats[key]}`"
            @click="void copyText(colorFormats[key], `color:${key}`)"
          >
            <span class="tote-meta-mono shrink-0 font-mono text-[11px] font-medium uppercase text-[var(--tote-text-muted)]">
              {{ key }}
            </span>
            <span
              class="inline-flex min-w-0 items-center gap-1 font-mono text-[12px]"
              :class="copiedField === `color:${key}` ? 'text-[var(--tote-accent-text)]' : 'text-[var(--tote-text)]'"
            >
              <UIcon v-if="copiedField === `color:${key}`" name="i-coolicons-check-round" class="size-3.5 shrink-0" />
              <span class="truncate">{{ copiedField === `color:${key}` ? 'Copied' : colorFormats[key] }}</span>
            </span>
          </button>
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

<style scoped>
.tote-checker {
  background-image:
    linear-gradient(45deg, rgba(128, 128, 128, 0.22) 25%, transparent 25%),
    linear-gradient(-45deg, rgba(128, 128, 128, 0.22) 25%, transparent 25%),
    linear-gradient(45deg, transparent 75%, rgba(128, 128, 128, 0.22) 75%),
    linear-gradient(-45deg, transparent 75%, rgba(128, 128, 128, 0.22) 75%);
  background-size: 8px 8px;
  background-position: 0 0, 0 4px, 4px -4px, -4px 0;
}

.tote-opacity-range::-webkit-slider-thumb {
  -webkit-appearance: none;
  appearance: none;
  width: 12px;
  height: 12px;
  border-radius: 9999px;
  background: #ffffff;
  border: 2px solid #18191b;
}

.tote-opacity-range::-moz-range-thumb {
  width: 12px;
  height: 12px;
  border-radius: 9999px;
  background: #ffffff;
  border: 2px solid #18191b;
}
</style>
