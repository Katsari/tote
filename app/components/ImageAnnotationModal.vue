<script setup lang="ts">
import { useResizeObserver } from '@vueuse/core'
import EditorBottomDock from '~/components/editor/EditorBottomDock.vue'
import EditorTopBar from '~/components/editor/EditorTopBar.vue'
import { useImageEditor } from '~/composables/useImageEditor'
import { resolveImageSrc, useToteBridge } from '~/composables/useToteBridge'
import type { Clip } from '~/types/tote'
import { formatUserError } from '~/utils/format'
import {
  type ExportImageFormat,
  exportDocumentBytes,
  getTextPadding,
  getTextStyle,
  serializeEditorState,
  useDarkTextPillBacking,
} from '~/utils/imageEditor'

const props = defineProps<{
  open: boolean
  clip: Clip | null
}>()

const emit = defineEmits<{
  'update:open': [value: boolean]
  'saved': [clip: Clip]
}>()

const bridge = useToteBridge()
const toast = useToast()
const colorMode = useColorMode()

const modalOpen = computed({
  get: () => props.open,
  set: (val: boolean) => emit('update:open', val),
})

const canvasRef = ref<HTMLCanvasElement | null>(null)
const stageRef = ref<HTMLElement | null>(null)
const imageElRef = ref<HTMLImageElement | null>(null)
const textInputRef = ref<HTMLTextAreaElement | null>(null)

const imageObjUrl = ref<string | null>(null)
const hydratedClip = ref<Clip | null>(null)
const loadingImage = ref(false)
const loadError = ref<string | null>(null)
const saving = ref(false)
const copying = ref(false)
const copied = ref(false)
const exporting = ref(false)
const stageReady = ref(false)
const confirmDiscardOpen = ref(false)
const confirmFlattenOpen = ref(false)

let closingModal = false
let closeTimer: ReturnType<typeof setTimeout> | null = null
let copiedTimer: ReturnType<typeof setTimeout> | null = null
let windowExpanded = false
let loadToken = 0
let ownsObjectUrl = false

const hasSavedOriginal = computed(() => Boolean(hydratedClip.value?.originalImagePath))

const editor = useImageEditor({
  canvasRef,
  stageRef,
  imageElRef,
  onRequestClose: () => handleRequestClose(),
  onCopyToClipboard: () => { void copyFlattenedToClipboard() },
  onSaveClip: () => { void saveAnnotated('save') },
  onSaveAndPaste: () => { void saveAnnotated('copy-paste') },
})

useResizeObserver(stageRef, (entries) => {
  const rect = entries[0]?.contentRect
  if (!rect) return
  editor.stageWidth.value = rect.width
  editor.stageHeight.value = rect.height
  editor.scheduleRender()
})

function waitForViewportSettle(): Promise<void> {
  if (typeof window === 'undefined') return Promise.resolve()
  const startW = window.innerWidth
  const startH = window.innerHeight
  return new Promise((resolve) => {
    let done = false
    let settleTimer: ReturnType<typeof setTimeout> | null = null
    const finish = () => {
      if (done) return
      done = true
      window.removeEventListener('resize', onResize)
      if (settleTimer) clearTimeout(settleTimer)
      clearTimeout(maxTimer)
      requestAnimationFrame(() => resolve())
    }
    const onResize = () => {
      if (window.innerWidth === startW && window.innerHeight === startH) return
      if (settleTimer) clearTimeout(settleTimer)
      settleTimer = setTimeout(finish, 28)
    }
    window.addEventListener('resize', onResize)
    // Covers cases where the window was already at target size or on browser preview.
    const maxTimer = setTimeout(finish, 110)
  })
}

function expandEditorWindow(): Promise<void> {
  if (windowExpanded) return Promise.resolve()
  windowExpanded = true
  return bridge.setEditorExpanded(true).catch(() => {})
}

function restoreEditorWindow() {
  if (!windowExpanded) return
  windowExpanded = false
  void bridge.setEditorExpanded(false).catch(() => {})
}

function revokeObjectUrl() {
  if (ownsObjectUrl && imageObjUrl.value && imageObjUrl.value.startsWith('blob:')) {
    URL.revokeObjectURL(imageObjUrl.value)
  }
  ownsObjectUrl = false
  imageObjUrl.value = null
}

async function loadClipImage() {
  const token = ++loadToken
  revokeObjectUrl()
  loadError.value = null
  editor.naturalWidth.value = 0
  editor.naturalHeight.value = 0
  hydratedClip.value = null

  if (!props.clip || props.clip.kind !== 'image') return
  loadingImage.value = true
  try {
    await editor.ensureFreehandLoaded()
    if (token !== loadToken || !props.open) return

    const full = await bridge.getClip(props.clip.id).catch(() => null)
    if (token !== loadToken || !props.open) return

    const activeClip = full ?? props.clip
    hydratedClip.value = activeClip
    editor.resetWithState(activeClip.annotationsJson ?? null)

    const useOriginal = Boolean(activeClip.originalImagePath)
    const bytes = await bridge.readClipImageBytes(activeClip.id, useOriginal)
    if (token !== loadToken || !props.open) return

    if (bytes && bytes.byteLength > 0) {
      const blob = new Blob([new Uint8Array(bytes)], { type: 'image/png' })
      imageObjUrl.value = URL.createObjectURL(blob)
      ownsObjectUrl = true
    }
    else {
      imageObjUrl.value = resolveImageSrc(useOriginal ? activeClip.originalImagePath ?? activeClip.imagePath : activeClip.imagePath)
      ownsObjectUrl = false
    }
  }
  catch {
    if (token !== loadToken || !props.open) return
    imageObjUrl.value = resolveImageSrc(props.clip.imagePath)
    ownsObjectUrl = false
  }
  finally {
    if (token === loadToken) {
      loadingImage.value = false
    }
  }
}

function handleImageLoaded(e: Event) {
  const img = e.target as HTMLImageElement | null
  if (!img) return
  loadError.value = null
  editor.naturalWidth.value = img.naturalWidth || props.clip?.width || 800
  editor.naturalHeight.value = img.naturalHeight || props.clip?.height || 600
  nextTick(() => editor.renderNow())
}

function handleImageError() {
  loadError.value = 'Could not load this screenshot. Close the editor and reopen the clip.'
  editor.naturalWidth.value = 0
  editor.naturalHeight.value = 0
}

function clearCloseTimer() {
  if (closeTimer) {
    clearTimeout(closeTimer)
    closeTimer = null
  }
}

function performClose() {
  if (closingModal) return
  closingModal = true
  clearCloseTimer()
  confirmDiscardOpen.value = false
  confirmFlattenOpen.value = false
  editor.backdropPopoverOpen.value = false
  editor.colorPopoverOpen.value = false
  editor.saveMenuOpen.value = false
  stageReady.value = false
  closeTimer = setTimeout(() => {
    closeTimer = null
    modalOpen.value = false
    closingModal = false
  }, 110)
}

function handleRequestClose() {
  if (editor.pendingText.value) editor.commitPendingText()
  if (editor.hasUnsavedChanges.value && !saving.value) {
    confirmDiscardOpen.value = true
    return
  }
  performClose()
}

watch(
  [() => props.open, () => props.clip?.id],
  ([isOpen]) => {
    if (isOpen) {
      clearCloseTimer()
      closingModal = false
      stageReady.value = false
      confirmDiscardOpen.value = false
      confirmFlattenOpen.value = false
      void Promise.all([
        expandEditorWindow().then(() => waitForViewportSettle()),
        loadClipImage(),
      ]).then(() => {
        if (props.open) {
          stageReady.value = true
          nextTick(() => editor.renderNow())
        }
      })
    }
    else {
      loadToken += 1
      clearCloseTimer()
      closingModal = false
      stageReady.value = false
      editor.pendingText.value = null
      editor.cancelInteraction()
      revokeObjectUrl()
      restoreEditorWindow()
    }
  },
  { immediate: true },
)

watch(() => colorMode.value, () => {
  if (props.open) {
    nextTick(() => editor.scheduleRender())
  }
})

watch(() => editor.pendingText.value?.openedAt, (ts) => {
  if (!ts) return
  nextTick(() => {
    requestAnimationFrame(() => {
      textInputRef.value?.focus()
      if (editor.pendingText.value?.id) {
        textInputRef.value?.select()
      }
    })
  })
})

const pendingTextRows = computed(() => {
  const val = editor.pendingText.value?.value ?? ''
  return Math.max(1, val.split('\n').length)
})

const pendingTextCols = computed(() => {
  const val = editor.pendingText.value?.value ?? ''
  const longest = val.split('\n').reduce((max, line) => Math.max(max, line.length), 8)
  return Math.min(48, Math.max(10, longest + 2))
})

const pendingTextOverlayStyle = computed(() => {
  const p = editor.pendingText.value
  if (!p) return undefined
  const scale = editor.displayScale.value
  const pos = editor.imageToStageOverlayPosition(p.x, p.y)
  const styleDef = getTextStyle(editor.activeTextStyle.value)
  const fontSizePx = Math.max(10, Math.round(editor.activeTextSize.value * scale))
  const pad = getTextPadding(editor.activeTextSize.value, editor.activeTextStyle.value)
  const padXPx = Math.round(pad.padX * scale)
  const padYPx = Math.round(pad.padY * scale)
  const darkBacking = useDarkTextPillBacking(editor.activeColor.value)
  return {
    left: `${pos.left - padXPx - 1}px`,
    top: `${pos.top - padYPx - 1}px`,
    color: editor.activeColor.value,
    caretColor: editor.activeColor.value,
    fontSize: `${fontSizePx}px`,
    fontWeight: String(styleDef.fontWeight),
    fontFamily: styleDef.fontFamily,
    lineHeight: '1.28',
    backgroundColor: styleDef.hasBacking
      ? (darkBacking ? 'rgba(18, 20, 24, 0.90)' : 'rgba(255, 255, 255, 0.94)')
      : 'transparent',
    opacity: String(editor.activeOpacity.value),
    padding: `${padYPx}px ${padXPx}px`,
    borderRadius: styleDef.hasBacking ? `${Math.max(4, Math.round(8 * scale))}px` : '2px',
  }
})

function handleTextKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    editor.pendingText.value = null
    editor.scheduleRender()
    return
  }
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault()
    event.stopPropagation()
    editor.commitPendingText()
  }
}

function handleTextBlur() {
  const cur = editor.pendingText.value
  if (!cur) return
  if (Date.now() - cur.openedAt < 180) {
    requestAnimationFrame(() => textInputRef.value?.focus())
    return
  }
  editor.commitPendingText()
}

function clearCopiedTimer() {
  if (copiedTimer) {
    clearTimeout(copiedTimer)
    copiedTimer = null
  }
}

function nextPaintFrame(): Promise<void> {
  if (typeof requestAnimationFrame === 'undefined') return Promise.resolve()
  return new Promise(resolve => requestAnimationFrame(() => resolve()))
}

async function copyFlattenedToClipboard() {
  if (!imageElRef.value || saving.value || copying.value || exporting.value) return
  if (editor.pendingText.value) editor.commitPendingText()
  copying.value = true
  copied.value = false
  clearCopiedTimer()
  try {
    await nextPaintFrame()
    const strokeFn = await editor.ensureFreehandLoaded()
    const rendered = await exportDocumentBytes(
      imageElRef.value,
      editor.doc.value,
      strokeFn,
      'png',
      0.92,
      editor.getRendererCache(),
    )
    await bridge.copyImageBytes(rendered.bytes)
    copied.value = true
    copiedTimer = setTimeout(() => {
      copied.value = false
      copiedTimer = null
    }, 1400)
    toast.add({ title: 'Copied flattened image to clipboard' })
  }
  catch (err) {
    toast.add({
      title: 'Could not copy image',
      description: formatUserError(err, 'Try again.'),
      color: 'error',
    })
  }
  finally {
    copying.value = false
  }
}

async function exportImageFile(format: ExportImageFormat) {
  if (!imageElRef.value || saving.value || exporting.value) return
  if (editor.pendingText.value) editor.commitPendingText()
  exporting.value = true
  try {
    await nextPaintFrame()
    const strokeFn = await editor.ensureFreehandLoaded()
    const rendered = await exportDocumentBytes(
      imageElRef.value,
      editor.doc.value,
      strokeFn,
      format,
      0.92,
      editor.getRendererCache(),
    )
    const savedPath = await bridge.saveExportedImageFile({
      bytes: rendered.bytes,
      extension: format,
    })
    if (savedPath) {
      toast.add({ title: `Saved ${format.toUpperCase()}`, description: savedPath })
    }
  }
  catch (err) {
    toast.add({
      title: 'Could not save file',
      description: formatUserError(err, 'Try again.'),
      color: 'error',
    })
  }
  finally {
    exporting.value = false
  }
}

async function saveAnnotated(mode: 'save' | 'copy-paste' | 'new-clip' | 'flatten') {
  if (!props.clip || !imageElRef.value || saving.value || exporting.value) return
  if (editor.pendingText.value) editor.commitPendingText()
  saving.value = true
  const saveStartedAt = Date.now()
  try {
    await nextPaintFrame()
    const strokeFn = await editor.ensureFreehandLoaded()
    const rendered = await exportDocumentBytes(
      imageElRef.value,
      editor.doc.value,
      strokeFn,
      'png',
      0.92,
      editor.getRendererCache(),
    )
    const flattenPermanently = mode === 'flatten'
    const saveAsNewClip = mode === 'new-clip'
    const annotationsJson = flattenPermanently || saveAsNewClip
      ? null
      : serializeEditorState(editor.doc.value)

    const updated = await bridge.saveAnnotatedImage({
      clipId: props.clip.id,
      pngBytes: rendered.bytes,
      width: rendered.width,
      height: rendered.height,
      copyToClipboard: mode === 'copy-paste',
      pasteAfter: mode === 'copy-paste',
      annotationsJson,
      saveAsNewClip,
      flattenPermanently,
    })
    emit('saved', updated)
    editor.markSavedBaseline()

    const alreadyInHistory = saveAsNewClip && (updated.id === props.clip.id || updated.createdAt < saveStartedAt - 2000)
    const title = mode === 'copy-paste'
      ? 'Saved and pasted'
      : saveAsNewClip
        ? (alreadyInHistory ? 'Already in history' : 'Saved as new clip')
        : mode === 'flatten'
          ? 'Flattened permanently'
          : 'Saved changes'
    toast.add({ title })
    performClose()
  }
  catch (err) {
    toast.add({
      title: 'Could not save image',
      description: formatUserError(err, 'Try again.'),
      color: 'error',
    })
  }
  finally {
    saving.value = false
  }
}

async function revertToOriginal() {
  if (!props.clip || !hasSavedOriginal.value || saving.value) return
  saving.value = true
  try {
    const reverted = await bridge.revertClipImage(props.clip.id)
    emit('saved', reverted)
    toast.add({ title: 'Reverted to original screenshot' })
    performClose()
  }
  catch (err) {
    toast.add({
      title: 'Could not revert image',
      description: formatUserError(err, 'Original file may be missing.'),
      color: 'error',
    })
  }
  finally {
    saving.value = false
  }
}

function onWindowKeydown(event: KeyboardEvent) {
  if (confirmDiscardOpen.value || confirmFlattenOpen.value) return
  editor.handleKeydown(event, props.open)
}

function onWindowKeyup(event: KeyboardEvent) {
  editor.handleKeyup(event)
}

function onWindowBlur() {
  editor.handleWindowBlur()
}

onMounted(() => {
  window.addEventListener('keydown', onWindowKeydown, true)
  window.addEventListener('keyup', onWindowKeyup, true)
  window.addEventListener('blur', onWindowBlur)
})

onBeforeUnmount(() => {
  clearCloseTimer()
  clearCopiedTimer()
  window.removeEventListener('keydown', onWindowKeydown, true)
  window.removeEventListener('keyup', onWindowKeyup, true)
  window.removeEventListener('blur', onWindowBlur)
  restoreEditorWindow()
  revokeObjectUrl()
})
</script>

<template>
  <UModal
    v-model:open="modalOpen"
    title="Annotate screenshot"
    description="Mark up, redact, crop, and frame screenshots with pixel-identical canvas rendering."
    :fullscreen="true"
    :transition="false"
    :dismissible="false"
    :ui="{
      overlay: 'bg-[var(--tote-surface)]',
      content: 'inset-0 w-screen h-screen max-w-none max-h-none overflow-hidden rounded-none border-0 p-0 bg-[var(--tote-surface)] shadow-none ring-0 translate-x-0 translate-y-0',
    }"
  >
    <template #content>
      <div
        class="flex h-full w-full flex-col overflow-hidden bg-[var(--tote-surface)] text-[var(--tote-text)] transition-opacity duration-150 ease-[var(--tote-ease)]"
        :class="stageReady ? 'opacity-100' : 'opacity-0'"
      >
        <EditorTopBar
          :output-width="editor.renderLayout.value.canvasWidth"
          :output-height="editor.renderLayout.value.canvasHeight"
          :can-undo="editor.canUndo.value"
          :can-redo="editor.canRedo.value"
          :has-any-edits="editor.hasAnyEdits.value"
          :has-saved-original="hasSavedOriginal"
          :has-unsaved-changes="editor.hasUnsavedChanges.value"
          :saving="saving"
          :copying="copying"
          :copied="copied"
          :exporting="exporting"
          :disabled="!imageObjUrl || editor.naturalWidth.value <= 0"
          :save-menu-open="editor.saveMenuOpen.value"
          @close="handleRequestClose()"
          @undo="editor.undo()"
          @redo="editor.redo()"
          @clear="editor.clearAll()"
          @copy="void copyFlattenedToClipboard()"
          @save="void saveAnnotated('save')"
          @save-as-new="void saveAnnotated('new-clip')"
          @save-and-paste="void saveAnnotated('copy-paste')"
          @export-file="fmt => void exportImageFile(fmt)"
          @flatten="confirmFlattenOpen = true"
          @revert="void revertToOriginal()"
          @update:save-menu-open="open => { editor.saveMenuOpen.value = open }"
        />

        <!-- Hidden source image element feeding the unified Canvas 2D renderer -->
        <img
          v-if="imageObjUrl"
          ref="imageElRef"
          :src="imageObjUrl"
          alt=""
          aria-hidden="true"
          class="hidden"
          @load="handleImageLoaded"
          @error="handleImageError"
        >

        <!-- Edge-to-edge scrollable canvas stage with bottom clearance for floating dock -->
        <div
          ref="stageRef"
          class="tote-editor-stage relative flex min-h-0 flex-1 overflow-auto bg-[var(--tote-bg)] px-6 pt-5 pb-28"
          @wheel="editor.handleStageWheel"
        >
          <div v-if="loadingImage" class="m-auto text-xs text-[var(--tote-text-muted)]">
            Loading image...
          </div>

          <div v-else-if="loadError" class="m-auto text-xs text-[var(--tote-text-muted)]">
            {{ loadError }}
          </div>

          <div
            v-else-if="imageObjUrl && editor.naturalWidth.value > 0"
            class="relative m-auto shrink-0 select-none"
            :style="{
              width: `${editor.displayCssWidth.value}px`,
              height: `${editor.displayCssHeight.value}px`,
            }"
          >
            <canvas
              ref="canvasRef"
              class="block h-full w-full touch-none rounded-sm"
              :class="editor.hasBackdrop.value && editor.activeTool.value !== 'crop' ? '' : 'border border-[var(--tote-border-strong)]'"
              :style="{ cursor: editor.activeCursor.value }"
              @pointerdown="editor.handleCanvasPointerDown"
              @pointermove="editor.handleCanvasPointerMove"
              @pointerup="editor.handleCanvasPointerUp"
              @pointerleave="editor.handleCanvasPointerLeave"
              @pointercancel="editor.cancelInteraction()"
              @dblclick="editor.handleCanvasDblClick"
            />

            <!-- Multi-line inline text input overlay -->
            <textarea
              v-if="editor.pendingText.value"
              ref="textInputRef"
              v-model="editor.pendingText.value.value"
              :rows="pendingTextRows"
              :cols="pendingTextCols"
              autocomplete="off"
              spellcheck="false"
              placeholder="Type label…"
              class="tote-canvas-text-input absolute z-20 min-w-[96px] resize-none overflow-hidden whitespace-pre border border-dashed border-[var(--tote-accent)] outline-none"
              :style="pendingTextOverlayStyle"
              @pointerdown.stop
              @keydown="handleTextKeydown"
              @blur="handleTextBlur"
            />
          </div>

          <!-- Floating Zoom Pill (top-right below bar on compact widths, bottom-right on wide screens) -->
          <div class="fixed top-14 right-3.5 z-30 flex items-center gap-0.5 rounded-lg border border-[var(--tote-border-strong)] bg-[var(--tote-surface)] px-1.5 py-1 text-xs xl:top-auto xl:bottom-3.5">
            <UTooltip text="Fit to window (Ctrl+0)">
              <UButton
                size="xs"
                :color="editor.zoomMode.value === 'fit' ? 'primary' : 'neutral'"
                :variant="editor.zoomMode.value === 'fit' ? 'soft' : 'ghost'"
                class="px-1.5 text-[11px]"
                @click="editor.setZoomFit()"
              >
                Fit
              </UButton>
            </UTooltip>
            <UTooltip text="Zoom out (Ctrl+-)">
              <UButton
                size="xs"
                color="neutral"
                variant="ghost"
                icon="i-coolicons-minus-round"
                aria-label="Zoom out"
                @click="editor.setZoomValue(editor.displayScale.value - 0.25)"
              />
            </UTooltip>
            <UTooltip text="Actual size (100%)">
              <button
                type="button"
                class="min-w-[40px] cursor-pointer rounded-xs px-1 py-0.5 text-center font-mono text-[11px] tabular-nums text-[var(--tote-text)] hover:bg-[var(--tote-surface-hover)]"
                @click="editor.setZoomValue(1)"
              >
                {{ Math.round(editor.displayScale.value * 100) }}%
              </button>
            </UTooltip>
            <UTooltip text="Zoom in (Ctrl++)">
              <UButton
                size="xs"
                color="neutral"
                variant="ghost"
                icon="i-coolicons-plus-round"
                aria-label="Zoom in"
                @click="editor.setZoomValue(editor.displayScale.value + 0.25)"
              />
            </UTooltip>
          </div>

          <!-- Floating Bottom Primary Dock + Contextual Pill -->
          <EditorBottomDock
            :active-tool="editor.activeTool.value"
            :last-focus-tool="editor.lastFocusTool.value"
            :active-color="editor.activeColor.value"
            :active-opacity="editor.activeOpacity.value"
            :previous-color="editor.previousColor.value"
            :recent-colors="editor.recentColors.value"
            :active-stroke-size="editor.activeStrokeSize.value"
            :active-text-size="editor.activeTextSize.value"
            :active-text-style="editor.activeTextStyle.value"
            :active-step-style="editor.activeStepStyle.value"
            :active-redact-mode="editor.activeRedactMode.value"
            :active-redact-strength="editor.activeRedactStrength.value"
            :active-shape-fill-tint="editor.activeShapeFillTint.value"
            :active-shape-dashed="editor.activeShapeDashed.value"
            :active-shape-corner-radius="editor.activeShapeCornerRadius.value"
            :active-spotlight-shape="editor.activeSpotlightShape.value"
            :active-magnifier-zoom="editor.activeMagnifierZoom.value"
            :crop-aspect="editor.cropAspect.value"
            :has-crop="editor.doc.value.crop !== null"
            :can-decrease-step-start="editor.canDecreaseStepStart.value"
            :next-step-badge="editor.nextStepBadge.value"
            :backdrop="editor.doc.value.backdrop"
            :has-backdrop="editor.hasBackdrop.value"
            :backdrop-popover-open="editor.backdropPopoverOpen.value"
            :color-popover-open="editor.colorPopoverOpen.value"
            :eyedropper-active="editor.eyedropperActive.value"
            :selected-count="editor.selectedIds.value.size"
            :primary-selected-item="editor.primarySelectedItem.value"
            @select-tool="tool => editor.selectTool(tool)"
            @set-color="hex => editor.setColor(hex, false)"
            @set-color-live="hex => editor.setColor(hex, true)"
            @commit-recent-color="hex => editor.recordRecentColor(hex)"
            @restore-previous-color="editor.restorePreviousColor()"
            @set-opacity="val => editor.setOpacity(val, false)"
            @set-opacity-live="val => editor.setOpacity(val, true)"
            @toggle-eyedropper="editor.toggleEyedropper()"
            @set-stroke-size="sz => editor.setStrokeSize(sz)"
            @set-text-size="sz => editor.setTextSize(sz)"
            @set-text-style="st => editor.setTextStyle(st)"
            @set-step-style="st => editor.setStepStyle(st)"
            @step-next-badge="delta => editor.stepNextBadge(delta)"
            @set-redact-mode="m => editor.setRedactMode(m)"
            @set-redact-strength="s => editor.setRedactStrength(s)"
            @toggle-fill-tint="editor.toggleShapeFillTint()"
            @toggle-dashed="editor.toggleShapeDashed()"
            @set-corner-radius="r => editor.setShapeCornerRadius(r)"
            @straighten-arrow="editor.straightenSelectedArrow()"
            @set-spotlight-shape="s => editor.setSpotlightShape(s)"
            @set-magnifier-zoom="z => editor.setMagnifierZoom(z)"
            @apply-crop-aspect="a => editor.applyCropAspectPreset(a)"
            @clear-crop="editor.clearCrop()"
            @update-backdrop="p => editor.updateBackdrop(p, false)"
            @update-backdrop-live="p => editor.updateBackdrop(p, true)"
            @update:backdrop-popover-open="open => { editor.backdropPopoverOpen.value = open }"
            @update:color-popover-open="open => { editor.colorPopoverOpen.value = open }"
            @duplicate-selected="editor.duplicateSelectedItems()"
            @delete-selected="editor.deleteSelectedItems()"
          />
        </div>
      </div>

      <!-- Unsaved Changes Guard -->
      <UModal
        v-model:open="confirmDiscardOpen"
        title="Discard unsaved edits?"
        description="Your latest changes have not been saved to this clip yet."
        :ui="{ content: 'max-w-sm overflow-hidden rounded-lg border border-[var(--tote-border-strong)] bg-[var(--tote-surface)] p-5 shadow-none' }"
      >
        <template #content>
          <div class="flex flex-col gap-4 text-[var(--tote-text)]">
            <div class="flex flex-col gap-1">
              <h3 class="text-sm font-semibold tracking-[-0.01em]">
                Discard unsaved edits?
              </h3>
              <p class="text-xs leading-relaxed text-[var(--tote-text-muted)]">
                Your latest changes have not been saved to this clip yet.
              </p>
            </div>
            <div class="flex items-center justify-end gap-2">
              <UButton size="xs" color="neutral" variant="ghost" @click="confirmDiscardOpen = false">
                Keep editing
              </UButton>
              <UButton size="xs" color="error" variant="soft" @click="performClose()">
                Discard
              </UButton>
              <UButton size="xs" color="primary" variant="solid" @click="confirmDiscardOpen = false; void saveAnnotated('save')">
                Save &amp; close
              </UButton>
            </div>
          </div>
        </template>
      </UModal>

      <!-- Flatten Permanently Confirmation -->
      <UModal
        v-model:open="confirmFlattenOpen"
        title="Flatten permanently?"
        description="Flattening merges every annotation and redaction into the image file and deletes the saved original from Tote."
        :ui="{ content: 'max-w-sm overflow-hidden rounded-lg border border-[var(--tote-border-strong)] bg-[var(--tote-surface)] p-5 shadow-none' }"
      >
        <template #content>
          <div class="flex flex-col gap-4 text-[var(--tote-text)]">
            <div class="flex flex-col gap-1">
              <h3 class="text-sm font-semibold tracking-[-0.01em]">
                Flatten permanently?
              </h3>
              <p class="text-xs leading-relaxed text-[var(--tote-text-muted)]">
                Flattening merges every annotation and redaction into the image file and deletes the saved original from Tote. You cannot move shapes or revert to the original afterward.
              </p>
            </div>
            <div class="flex items-center justify-end gap-2">
              <UButton size="xs" color="neutral" variant="ghost" @click="confirmFlattenOpen = false">
                Cancel
              </UButton>
              <UButton size="xs" color="error" variant="solid" :loading="saving" @click="confirmFlattenOpen = false; void saveAnnotated('flatten')">
                Flatten permanently
              </UButton>
            </div>
          </div>
        </template>
      </UModal>
    </template>
  </UModal>
</template>

<style scoped>
.tote-editor-stage {
  background-image: radial-gradient(circle at 1px 1px, color-mix(in srgb, var(--tote-border-strong) 45%, transparent) 1px, transparent 0);
  background-size: 16px 16px;
}

.tote-canvas-text-input:focus,
.tote-canvas-text-input:focus-visible {
  outline: none;
  box-shadow: none;
}
</style>
