import { useLocalStorage } from '@vueuse/core'
import type { ComputedRef, Ref } from 'vue'
import {
  type AnnotationItem,
  type AnnotationTool,
  type BackdropConfig,
  CROP_ASPECT_PRESETS,
  type CropAspectId,
  type CropRect,
  DEFAULT_BACKDROP,
  DEFAULT_TEXT_FONT_SIZE,
  EDITOR_COLOR_PRESETS,
  type EditorDocumentState,
  type EditorHistory,
  EditorRendererCache,
  type EyedropperLoupeState,
  type FreehandStrokeFn,
  type MagnifierZoom,
  type RedactMode,
  type SpotlightShape,
  type StepStyleId,
  type TextStyleId,
  clampCropRect,
  clampOpacity,
  clampTextFontSize,
  computeRenderLayout,
  constrainLineToAngle,
  constrainRectToAspect,
  constrainRectToSquare,
  controlPointFromMidpoint,
  createEmptyDocument,
  createHistory,
  duplicateItem,
  getCurveMidpoint,
  getItemBounds,
  getTextBounds,
  hitTestAnnotations,
  nextStepNumber,
  normalizeRect,
  parseEditorState,
  pushHistory,
  rectsIntersect,
  redoHistory,
  renderDocumentToCanvas,
  renumberStepsAfterDelete,
  resolveTextFontSize,
  samplePixelColorFromImage,
  serializeEditorState,
  stepRadius,
  translateItem,
  undoHistory,
} from '~/utils/imageEditor'

export interface PendingTextState {
  id: string | null
  x: number
  y: number
  value: string
  openedAt: number
}

export interface EditorToolPrefs {
  tool: AnnotationTool
  color: string
  opacity: number
  strokeSize: number
  textSize: number
  textStyle: TextStyleId
  stepStyle: StepStyleId
  redactMode: RedactMode
  redactStrength: number
  shapeFillTint: boolean
  shapeDashed: boolean
  shapeCornerRadius: 0 | 6 | 12
  spotlightShape: SpotlightShape
  magnifierZoom: MagnifierZoom
}

type RectCorner = 'nw' | 'ne' | 'sw' | 'se'
type CropHandle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'move'

type InteractionState =
  | { kind: 'pan', startClientX: number, startClientY: number, scrollLeft: number, scrollTop: number }
  | { kind: 'marquee', originX: number, originY: number }
  | { kind: 'move', startX: number, startY: number, snapshots: Map<string, AnnotationItem>, moved: boolean }
  | { kind: 'resize-rect', id: string, corner: RectCorner, anchorX: number, anchorY: number, changed: boolean }
  | { kind: 'resize-line', id: string, endpoint: 'start' | 'end' | 'curve', changed: boolean }
  | { kind: 'resize-step', id: string, centerX: number, centerY: number, changed: boolean }
  | { kind: 'resize-text', id: string, startY: number, startFontSize: number, changed: boolean }
  | { kind: 'resize-magnifier', id: string, mode: 'radius' | 'source', changed: boolean }
  | { kind: 'crop-edit', handle: CropHandle, startX: number, startY: number, initial: CropRect }
  | { kind: 'draw', originX: number, originY: number }
  | { kind: 'draw-text', originX: number, originY: number }

const MIN_ZOOM = 0.25
const MAX_ZOOM = 4
const ZOOM_STEP = 0.25

const SHORTCUT_TOOL_MAP = new Map<string, AnnotationTool>([
  ['v', 'select'],
  ['r', 'rect'],
  ['o', 'ellipse'],
  ['a', 'arrow'],
  ['l', 'line'],
  ['p', 'pen'],
  ['h', 'highlighter'],
  ['n', 'step'],
  ['t', 'text'],
  ['x', 'redact'],
  ['s', 'spotlight'],
  ['m', 'magnifier'],
  ['c', 'crop'],
])

export function useImageEditor(options: {
  canvasRef: Ref<HTMLCanvasElement | null>
  stageRef: Ref<HTMLElement | null>
  imageElRef: Ref<HTMLImageElement | null>
  onRequestClose: () => void
  onCopyToClipboard: () => void
  onSaveClip: () => void
  onSaveAndPaste: () => void
}) {
  const prefs = useLocalStorage<EditorToolPrefs>('tote:image-editor-prefs:v2', {
    tool: 'arrow',
    color: '#ef4444',
    opacity: 1,
    strokeSize: 6,
    textSize: DEFAULT_TEXT_FONT_SIZE,
    textStyle: 'clean',
    stepStyle: 'tinted',
    redactMode: 'blur',
    redactStrength: 14,
    shapeFillTint: false,
    shapeDashed: false,
    shapeCornerRadius: 6,
    spotlightShape: 'rect',
    magnifierZoom: 2,
  })
  const recentColors = useLocalStorage<string[]>('tote:image-editor-recent-colors:v1', [])

  const activeTool = computed<AnnotationTool>({
    get: () => prefs.value.tool,
    set: (v) => { prefs.value.tool = v },
  })
  const activeColor = computed<string>({
    get: () => prefs.value.color,
    set: (v) => { prefs.value.color = v },
  })
  const activeOpacity = computed<number>({
    get: () => clampOpacity(prefs.value.opacity ?? 1),
    set: (v) => { prefs.value.opacity = clampOpacity(v) },
  })
  const activeStrokeSize = computed<number>({
    get: () => prefs.value.strokeSize,
    set: (v) => { prefs.value.strokeSize = v },
  })
  const activeTextSize = computed<number>({
    get: () => prefs.value.textSize,
    set: (v) => { prefs.value.textSize = clampTextFontSize(v) },
  })
  const activeTextStyle = computed<TextStyleId>({
    get: () => prefs.value.textStyle,
    set: (v) => { prefs.value.textStyle = v },
  })
  const activeStepStyle = computed<StepStyleId>({
    get: () => prefs.value.stepStyle,
    set: (v) => { prefs.value.stepStyle = v },
  })
  const activeRedactMode = computed<RedactMode>({
    get: () => prefs.value.redactMode,
    set: (v) => { prefs.value.redactMode = v },
  })
  const activeRedactStrength = computed<number>({
    get: () => prefs.value.redactStrength,
    set: (v) => { prefs.value.redactStrength = v },
  })
  const activeShapeFillTint = computed<boolean>({
    get: () => prefs.value.shapeFillTint,
    set: (v) => { prefs.value.shapeFillTint = v },
  })
  const activeShapeDashed = computed<boolean>({
    get: () => prefs.value.shapeDashed,
    set: (v) => { prefs.value.shapeDashed = v },
  })
  const activeShapeCornerRadius = computed<0 | 6 | 12>({
    get: () => prefs.value.shapeCornerRadius,
    set: (v) => { prefs.value.shapeCornerRadius = v },
  })
  const activeSpotlightShape = computed<SpotlightShape>({
    get: () => prefs.value.spotlightShape,
    set: (v) => { prefs.value.spotlightShape = v },
  })
  const activeMagnifierZoom = computed<MagnifierZoom>({
    get: () => prefs.value.magnifierZoom,
    set: (v) => { prefs.value.magnifierZoom = v },
  })

  const lastFocusTool = ref<'spotlight' | 'magnifier'>('spotlight')
  const cropAspect = ref<CropAspectId>('free')
  const stepStartNumber = ref(1)
  const backdropPopoverOpen = ref(false)
  const colorPopoverOpen = ref(false)
  const saveMenuOpen = ref(false)
  const eyedropperActive = ref(false)
  const eyedropperHover = ref<{ imgX: number, imgY: number, sampledHex: string } | null>(null)
  const previousColor = ref<string>(prefs.value.color.toLowerCase() === '#a985e6' ? '#ef4444' : '#a985e6')
  const spaceHeld = ref(false)

  const history = ref<EditorHistory>(createHistory())
  const savedBaselineJson = ref<string>(serializeEditorState(createEmptyDocument()))
  const draftItem = ref<AnnotationItem | null>(null)
  const draftCrop = ref<CropRect | null>(null)
  const draftTextBox = ref<CropRect | null>(null)
  const marqueeRect = ref<CropRect | null>(null)
  const selectedIds = ref<Set<string>>(new Set())
  const pendingText = ref<PendingTextState | null>(null)

  const naturalWidth = ref(0)
  const naturalHeight = ref(0)
  const stageWidth = ref(960)
  const stageHeight = ref(640)
  const zoomMode = ref<'fit' | 'custom'>('fit')
  const customZoom = ref(1)
  const activeCursor = ref<string>('crosshair')

  const rendererCache = new EditorRendererCache()
  let getStrokeFn: FreehandStrokeFn | null = null
  let interaction: InteractionState | null = null
  let itemCounter = 0
  let rafHandle: number | null = null
  let lastCoalesceKey: string | null = null
  let lastCoalesceAt = 0
  const COALESCE_WINDOW_MS = 350

  const doc: ComputedRef<EditorDocumentState> = computed(() => history.value.present)
  const canUndo = computed(() => history.value.past.length > 0)
  const canRedo = computed(() => history.value.future.length > 0)
  const hasBackdrop = computed(() => doc.value.backdrop.kind !== 'none')
  const hasUnsavedChanges = computed(() => serializeEditorState(doc.value) !== savedBaselineJson.value)
  const hasAnyEdits = computed(() =>
    doc.value.annotations.length > 0 || doc.value.crop !== null || doc.value.backdrop.kind !== 'none',
  )

  const selectedItems = computed(() =>
    doc.value.annotations.filter(it => selectedIds.value.has(it.id)),
  )
  const primarySelectedItem = computed(() =>
    selectedItems.value.length === 1 ? selectedItems.value[0]! : null,
  )
  const nextStepBadge = computed(() => nextStepNumber(doc.value.annotations, stepStartNumber.value))
  const canDecreaseStepStart = computed(() => stepStartNumber.value > 1)

  const editingCrop = computed(() => activeTool.value === 'crop')

  const renderLayout = computed(() => {
    if (naturalWidth.value <= 0 || naturalHeight.value <= 0) {
      return {
        canvasWidth: 0,
        canvasHeight: 0,
        cropOffsetX: 0,
        cropOffsetY: 0,
        contentWidth: 0,
        contentHeight: 0,
        backdropPadX: 0,
        backdropPadY: 0,
        applyCrop: false,
      }
    }
    return computeRenderLayout(
      naturalWidth.value,
      naturalHeight.value,
      doc.value.crop,
      doc.value.backdrop,
      editingCrop.value,
    )
  })

  const fitScale = computed(() => {
    const cw = renderLayout.value.canvasWidth
    const ch = renderLayout.value.canvasHeight
    if (cw <= 0 || ch <= 0) return 1
    // stageWidth/stageHeight come from contentRect (already inside stage padding).
    const availW = Math.max(240, stageWidth.value - 24)
    const availH = Math.max(200, stageHeight.value - 24)
    return Math.min(1, availW / cw, availH / ch)
  })

  const displayScale = computed(() =>
    zoomMode.value === 'fit' ? fitScale.value : customZoom.value,
  )

  const displayCssWidth = computed(() => Math.max(1, Math.round(renderLayout.value.canvasWidth * displayScale.value)))
  const displayCssHeight = computed(() => Math.max(1, Math.round(renderLayout.value.canvasHeight * displayScale.value)))

  function nextId(): string {
    itemCounter += 1
    return `ann-${itemCounter}-${Date.now()}`
  }

  async function ensureFreehandLoaded(): Promise<FreehandStrokeFn> {
    if (!getStrokeFn) {
      const mod = await import('perfect-freehand')
      getStrokeFn = mod.getStroke as FreehandStrokeFn
    }
    return getStrokeFn
  }

  function resolveThemeAccent(): { accent: string, isDark: boolean } {
    if (typeof document === 'undefined') return { accent: '#a985e6', isDark: true }
    const root = document.documentElement
    const isDark = root.classList.contains('dark')
    const raw = getComputedStyle(root).getPropertyValue('--tote-accent').trim()
    return { accent: raw || (isDark ? '#a985e6' : '#6d47b8'), isDark }
  }

  function renderNow() {
    rafHandle = null
    const canvas = options.canvasRef.value
    const img = options.imageElRef.value
    if (!canvas || !img || naturalWidth.value <= 0 || naturalHeight.value <= 0) return

    const renderDoc: EditorDocumentState = draftItem.value
      ? { ...doc.value, annotations: [...doc.value.annotations, draftItem.value] }
      : doc.value

    const { accent, isDark } = resolveThemeAccent()
    const eyedropperLoupe: EyedropperLoupeState | null = eyedropperActive.value && eyedropperHover.value
      ? {
          imgX: eyedropperHover.value.imgX,
          imgY: eyedropperHover.value.imgY,
          sampledHex: eyedropperHover.value.sampledHex,
          currentHex: activeColor.value,
        }
      : null
    renderDocumentToCanvas(canvas, img, renderDoc, getStrokeFn, rendererCache, {
      selectedIds: selectedIds.value,
      editingTextId: pendingText.value?.id ?? null,
      marqueeRect: marqueeRect.value,
      editingCrop: editingCrop.value,
      draftCrop: draftCrop.value,
      draftTextBox: draftTextBox.value,
      eyedropperLoupe,
      accentColor: accent,
      displayScale: displayScale.value,
      isDarkTheme: isDark,
    })
  }

  function scheduleRender() {
    if (typeof requestAnimationFrame === 'undefined') {
      renderNow()
      return
    }
    if (rafHandle !== null) return
    rafHandle = requestAnimationFrame(renderNow)
  }

  function commitDocument(next: EditorDocumentState, coalesceKey?: string) {
    const now = Date.now()
    if (
      coalesceKey
      && lastCoalesceKey === coalesceKey
      && now - lastCoalesceAt <= COALESCE_WINDOW_MS
      && history.value.past.length > 0
    ) {
      lastCoalesceAt = now
      history.value = {
        ...history.value,
        present: next,
        future: [],
      }
      scheduleRender()
      return
    }
    lastCoalesceKey = coalesceKey ?? null
    lastCoalesceAt = coalesceKey ? now : 0
    history.value = pushHistory(history.value, next)
    scheduleRender()
  }

  function mutatePresent(updater: (current: EditorDocumentState) => EditorDocumentState) {
    history.value = {
      ...history.value,
      present: updater(history.value.present),
    }
    scheduleRender()
  }

  function resetWithState(rawJson?: string | null) {
    const initial = parseEditorState(rawJson)
    history.value = createHistory(initial)
    savedBaselineJson.value = serializeEditorState(initial)
    draftItem.value = null
    draftCrop.value = null
    draftTextBox.value = null
    marqueeRect.value = null
    selectedIds.value = new Set()
    pendingText.value = null
    stepStartNumber.value = 1
    cropAspect.value = 'free'
    backdropPopoverOpen.value = false
    colorPopoverOpen.value = false
    saveMenuOpen.value = false
    eyedropperActive.value = false
    eyedropperHover.value = null
    spaceHeld.value = false
    zoomMode.value = 'fit'
    customZoom.value = 1
    interaction = null
    lastCoalesceKey = null
    lastCoalesceAt = 0
    rendererCache.clear()
    updateRestCursor()
    scheduleRender()
  }

  function markSavedBaseline() {
    savedBaselineJson.value = serializeEditorState(doc.value)
  }

  function selectTool(tool: AnnotationTool) {
    if (pendingText.value) commitPendingText()
    eyedropperActive.value = false
    eyedropperHover.value = null
    colorPopoverOpen.value = false
    saveMenuOpen.value = false
    activeTool.value = tool
    if (tool === 'spotlight' || tool === 'magnifier') {
      lastFocusTool.value = tool
    }
    if (tool !== 'select') {
      selectedIds.value = new Set()
    }
    updateRestCursor()
    scheduleRender()
  }

  function toggleEyedropper() {
    colorPopoverOpen.value = false
    eyedropperActive.value = !eyedropperActive.value
    if (!eyedropperActive.value) {
      eyedropperHover.value = null
    }
    updateRestCursor()
    scheduleRender()
  }

  function stepNextBadge(delta: 1 | -1) {
    if (delta > 0) {
      stepStartNumber.value = nextStepBadge.value + 1
    }
    else {
      stepStartNumber.value = Math.max(1, stepStartNumber.value - 1)
    }
  }

  function setZoomFit() {
    zoomMode.value = 'fit'
    customZoom.value = fitScale.value
    scheduleRender()
  }

  function setZoomValue(next: number, anchorClient?: { x: number, y: number }) {
    const stage = options.stageRef.value
    const canvas = options.canvasRef.value
    const clamped = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.round(next * 100) / 100))
    const prevScale = displayScale.value

    if (stage && canvas && anchorClient && prevScale > 0) {
      const prevCanvasRect = canvas.getBoundingClientRect()
      const relCanvasX = (anchorClient.x - prevCanvasRect.left) / prevScale
      const relCanvasY = (anchorClient.y - prevCanvasRect.top) / prevScale
      zoomMode.value = 'custom'
      customZoom.value = clamped
      nextTick(() => {
        const nextCanvasRect = canvas.getBoundingClientRect()
        const deltaX = (nextCanvasRect.left + relCanvasX * clamped) - anchorClient.x
        const deltaY = (nextCanvasRect.top + relCanvasY * clamped) - anchorClient.y
        stage.scrollLeft = Math.max(0, stage.scrollLeft + deltaX)
        stage.scrollTop = Math.max(0, stage.scrollTop + deltaY)
        scheduleRender()
      })
      return
    }
    zoomMode.value = 'custom'
    customZoom.value = clamped
    scheduleRender()
  }

  function handleStageWheel(event: WheelEvent) {
    if (!event.ctrlKey && !event.metaKey) return
    event.preventDefault()
    const delta = event.deltaY < 0 ? ZOOM_STEP : -ZOOM_STEP
    setZoomValue(displayScale.value + delta, { x: event.clientX, y: event.clientY })
  }

  function clientToImageCoords(clientX: number, clientY: number): { x: number, y: number } | null {
    const canvas = options.canvasRef.value
    if (!canvas || naturalWidth.value <= 0 || naturalHeight.value <= 0) return null
    const rect = canvas.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return null
    const layout = renderLayout.value
    const canvasX = ((clientX - rect.left) / rect.width) * layout.canvasWidth
    const canvasY = ((clientY - rect.top) / rect.height) * layout.canvasHeight
    const imgX = canvasX - layout.backdropPadX + layout.cropOffsetX
    const imgY = canvasY - layout.backdropPadY + layout.cropOffsetY
    return {
      x: Math.max(0, Math.min(naturalWidth.value, imgX)),
      y: Math.max(0, Math.min(naturalHeight.value, imgY)),
    }
  }

  function imageToStageOverlayPosition(imgX: number, imgY: number): { left: number, top: number } {
    const layout = renderLayout.value
    const s = displayScale.value
    return {
      left: (imgX - layout.cropOffsetX + layout.backdropPadX) * s,
      top: (imgY - layout.cropOffsetY + layout.backdropPadY) * s,
    }
  }

  function syncControlsFromItem(item: AnnotationItem) {
    if ('color' in item && item.color) {
      activeColor.value = item.color
    }
    if ('opacity' in item) {
      activeOpacity.value = clampOpacity(item.opacity ?? 1)
    }
    else if (item.kind !== 'redact' && item.kind !== 'spotlight' && item.kind !== 'magnifier') {
      activeOpacity.value = 1
    }
    if (item.kind === 'text') {
      activeTextSize.value = resolveTextFontSize(item)
      activeTextStyle.value = item.textStyle ?? 'clean'
    }
    else if (item.kind === 'step') {
      activeStrokeSize.value = item.size
      activeStepStyle.value = item.stepStyle ?? 'tinted'
    }
    else if (item.kind === 'redact') {
      activeRedactMode.value = item.mode
      activeRedactStrength.value = item.strength
    }
    else if (item.kind === 'rect' || item.kind === 'ellipse') {
      activeStrokeSize.value = item.size
      activeShapeFillTint.value = Boolean(item.fillTint)
      activeShapeDashed.value = Boolean(item.dashed)
      if (item.kind === 'rect') {
        const r = item.cornerRadius ?? 0
        activeShapeCornerRadius.value = r >= 10 ? 12 : r >= 4 ? 6 : 0
      }
    }
    else if (item.kind === 'line' || item.kind === 'arrow') {
      activeStrokeSize.value = item.size
      activeShapeDashed.value = Boolean(item.dashed)
    }
    else if (item.kind === 'spotlight') {
      activeSpotlightShape.value = item.shape
    }
    else if (item.kind === 'magnifier') {
      activeMagnifierZoom.value = item.zoom
      if (item.borderColor) {
        activeColor.value = item.borderColor
      }
    }
  }

  function applySelectedUpdate(updater: (item: AnnotationItem) => AnnotationItem, coalesceKey?: string) {
    if (selectedIds.value.size === 0) return
    let changed = false
    const nextAnns = doc.value.annotations.map((it) => {
      if (!selectedIds.value.has(it.id)) return it
      const next = updater(it)
      if (next !== it) changed = true
      return next
    })
    if (changed) {
      commitDocument({ ...doc.value, annotations: nextAnns }, coalesceKey)
    }
  }

  function recordRecentColor(hex: string) {
    const normalized = hex.trim().toLowerCase()
    if (!/^#[0-9a-f]{6}$/.test(normalized)) return
    if (EDITOR_COLOR_PRESETS.some(p => p.toLowerCase() === normalized)) return
    recentColors.value = [normalized, ...recentColors.value.filter(c => c.toLowerCase() !== normalized)].slice(0, 6)
  }

  function setColor(hex: string, coalesce = false) {
    const normalized = hex.trim().toLowerCase()
    if (!/^#[0-9a-f]{6}$/.test(normalized)) return
    const prev = activeColor.value.toLowerCase()
    const isOngoingLiveDrag = coalesce && lastCoalesceKey === 'color-picker' && Date.now() - lastCoalesceAt <= COALESCE_WINDOW_MS
    if (normalized !== prev && !isOngoingLiveDrag) {
      previousColor.value = activeColor.value
    }
    activeColor.value = normalized
    if (!coalesce) {
      recordRecentColor(normalized)
    }
    applySelectedUpdate((it) => {
      if (it.kind === 'redact') {
        return it.mode === 'solid' ? { ...it, color: normalized } : it
      }
      if (it.kind === 'spotlight') return it
      if (it.kind === 'magnifier') return { ...it, borderColor: normalized }
      return { ...it, color: normalized }
    }, coalesce ? 'color-picker' : undefined)
  }

  function restorePreviousColor() {
    setColor(previousColor.value, false)
  }

  function setOpacity(value: number, coalesce = false) {
    const clamped = clampOpacity(value)
    activeOpacity.value = clamped
    applySelectedUpdate((it) => {
      if (it.kind === 'redact' || it.kind === 'spotlight' || it.kind === 'magnifier') return it
      if (clamped >= 1) {
        const { opacity: _opacity, ...rest } = it
        return rest
      }
      return { ...it, opacity: clamped }
    }, coalesce ? 'opacity-slider' : undefined)
  }

  function setStrokeSize(size: number) {
    activeStrokeSize.value = size
    applySelectedUpdate((it) => {
      if ('size' in it && it.kind !== 'text') return { ...it, size }
      return it
    })
  }

  function setTextSize(size: number) {
    const clamped = clampTextFontSize(size)
    activeTextSize.value = clamped
    applySelectedUpdate(it => (it.kind === 'text' ? { ...it, fontSize: clamped } : it))
  }

  function setTextStyle(style: TextStyleId) {
    activeTextStyle.value = style
    applySelectedUpdate(it => (it.kind === 'text' ? { ...it, textStyle: style } : it))
  }

  function setStepStyle(style: StepStyleId) {
    activeStepStyle.value = style
    applySelectedUpdate(it => (it.kind === 'step' ? { ...it, stepStyle: style } : it))
  }

  function setRedactMode(mode: RedactMode) {
    activeRedactMode.value = mode
    applySelectedUpdate(it => (it.kind === 'redact' ? { ...it, mode } : it))
  }

  function setRedactStrength(strength: number) {
    activeRedactStrength.value = strength
    applySelectedUpdate(it => (it.kind === 'redact' ? { ...it, strength } : it))
  }

  function toggleShapeFillTint() {
    const next = !activeShapeFillTint.value
    activeShapeFillTint.value = next
    applySelectedUpdate(it => (it.kind === 'rect' || it.kind === 'ellipse' ? { ...it, fillTint: next } : it))
  }

  function toggleShapeDashed() {
    const next = !activeShapeDashed.value
    activeShapeDashed.value = next
    applySelectedUpdate(it =>
      it.kind === 'rect' || it.kind === 'ellipse' || it.kind === 'line' || it.kind === 'arrow'
        ? { ...it, dashed: next }
        : it,
    )
  }

  function setShapeCornerRadius(radius: 0 | 6 | 12) {
    activeShapeCornerRadius.value = radius
    applySelectedUpdate(it => (it.kind === 'rect' ? { ...it, cornerRadius: radius } : it))
  }

  function straightenSelectedArrow() {
    applySelectedUpdate((it) => {
      if (it.kind !== 'arrow' && it.kind !== 'line') return it
      const { cx: _cx, cy: _cy, ...rest } = it
      return rest
    })
  }

  function setSpotlightShape(shape: SpotlightShape) {
    activeSpotlightShape.value = shape
    applySelectedUpdate(it => (it.kind === 'spotlight' ? { ...it, shape } : it))
  }

  function setMagnifierZoom(zoom: MagnifierZoom) {
    activeMagnifierZoom.value = zoom
    applySelectedUpdate(it => (it.kind === 'magnifier' ? { ...it, zoom } : it))
  }

  function updateBackdrop(patch: Partial<BackdropConfig>, coalesce = false) {
    commitDocument(
      {
        ...doc.value,
        backdrop: { ...doc.value.backdrop, ...patch },
      },
      coalesce ? 'backdrop-live' : undefined,
    )
  }

  function applyCropAspectPreset(aspectId: CropAspectId) {
    cropAspect.value = aspectId
    const preset = CROP_ASPECT_PRESETS.find(p => p.id === aspectId)
    if (!preset?.ratio || naturalWidth.value <= 0 || naturalHeight.value <= 0) return
    const base = doc.value.crop ?? { x: 0, y: 0, w: naturalWidth.value, h: naturalHeight.value }
    const cx = base.x + base.w / 2
    const cy = base.y + base.h / 2
    let w = base.w
    let h = w / preset.ratio
    if (h > base.h) {
      h = base.h
      w = h * preset.ratio
    }
    const next = clampCropRect({ x: cx - w / 2, y: cy - h / 2, w, h }, naturalWidth.value, naturalHeight.value)
    if (next) {
      commitDocument({ ...doc.value, crop: next })
    }
  }

  function clearCrop() {
    if (!doc.value.crop) return
    commitDocument({ ...doc.value, crop: null })
  }

  function undo() {
    if (!canUndo.value) return
    history.value = undoHistory(history.value)
    selectedIds.value = new Set(
      [...selectedIds.value].filter(id => doc.value.annotations.some(it => it.id === id)),
    )
    scheduleRender()
  }

  function redo() {
    if (!canRedo.value) return
    history.value = redoHistory(history.value)
    selectedIds.value = new Set(
      [...selectedIds.value].filter(id => doc.value.annotations.some(it => it.id === id)),
    )
    scheduleRender()
  }

  function clearAll() {
    if (!hasAnyEdits.value) return
    selectedIds.value = new Set()
    pendingText.value = null
    commitDocument({
      ...createEmptyDocument(),
      backdrop: { ...DEFAULT_BACKDROP },
    })
  }

  function deleteSelectedItems() {
    if (selectedIds.value.size === 0) return
    const deletedStepNumbers: number[] = []
    const remaining: AnnotationItem[] = []
    for (const item of doc.value.annotations) {
      if (selectedIds.value.has(item.id)) {
        if (item.kind === 'step') deletedStepNumbers.push(item.number)
      }
      else {
        remaining.push(item)
      }
    }
    const renumbered = renumberStepsAfterDelete(remaining, deletedStepNumbers)
    selectedIds.value = new Set()
    commitDocument({ ...doc.value, annotations: renumbered })
  }

  function duplicateSelectedItems() {
    if (selectedIds.value.size === 0) return
    const nextAnns = [...doc.value.annotations]
    const nextSelected = new Set<string>()
    for (const item of doc.value.annotations) {
      if (!selectedIds.value.has(item.id)) continue
      const id = nextId()
      const copy = duplicateItem(
        item,
        18,
        naturalWidth.value,
        naturalHeight.value,
        nextStepNumber(nextAnns, stepStartNumber.value),
        id,
      )
      nextAnns.push(copy)
      nextSelected.add(id)
    }
    selectedIds.value = nextSelected
    commitDocument({ ...doc.value, annotations: nextAnns })
  }

  function nudgeSelectedItems(dx: number, dy: number) {
    if (selectedIds.value.size === 0) return
    const nextAnns = doc.value.annotations.map(item =>
      selectedIds.value.has(item.id)
        ? translateItem(item, dx, dy, naturalWidth.value, naturalHeight.value)
        : item,
    )
    commitDocument({ ...doc.value, annotations: nextAnns })
  }

  function commitPendingText() {
    const current = pendingText.value
    pendingText.value = null
    if (!current) return
    const trimmed = current.value.replace(/\s+$/, '')
    if (current.id) {
      if (!trimmed.trim()) {
        const nextAnns = doc.value.annotations.filter(it => it.id !== current.id)
        selectedIds.value = new Set()
        commitDocument({ ...doc.value, annotations: nextAnns })
        return
      }
      const existing = doc.value.annotations.find(it => it.id === current.id && it.kind === 'text')
      if (
        existing
        && existing.kind === 'text'
        && existing.text === trimmed
        && existing.color === activeColor.value
        && clampOpacity(existing.opacity ?? 1) === activeOpacity.value
        && resolveTextFontSize(existing) === activeTextSize.value
        && (existing.textStyle ?? 'clean') === activeTextStyle.value
      ) {
        selectedIds.value = new Set([current.id])
        scheduleRender()
        return
      }
      const nextAnns = doc.value.annotations.map(it =>
        it.id === current.id && it.kind === 'text'
          ? {
              ...it,
              text: trimmed,
              color: activeColor.value,
              ...(activeOpacity.value < 1 ? { opacity: activeOpacity.value } : { opacity: undefined }),
              fontSize: activeTextSize.value,
              textStyle: activeTextStyle.value,
            }
          : it,
      )
      selectedIds.value = new Set([current.id])
      commitDocument({ ...doc.value, annotations: nextAnns })
      return
    }
    if (!trimmed.trim()) {
      scheduleRender()
      return
    }
    const id = nextId()
    const created: AnnotationItem = {
      id,
      kind: 'text',
      color: activeColor.value,
      size: activeStrokeSize.value,
      ...(activeOpacity.value < 1 ? { opacity: activeOpacity.value } : {}),
      fontSize: activeTextSize.value,
      textStyle: activeTextStyle.value,
      x: current.x,
      y: current.y,
      text: trimmed,
    }
    selectedIds.value = new Set([id])
    commitDocument({ ...doc.value, annotations: [...doc.value.annotations, created] })
  }

  function hitTestCropHandle(crop: CropRect, x: number, y: number): CropHandle | null {
    const hitR = 11 / Math.max(0.08, displayScale.value)
    const cx = crop.x + crop.w / 2
    const cy = crop.y + crop.h / 2
    const r = crop.x + crop.w
    const b = crop.y + crop.h
    const checks: Array<[CropHandle, number, number]> = [
      ['nw', crop.x, crop.y],
      ['ne', r, crop.y],
      ['sw', crop.x, b],
      ['se', r, b],
      ['n', cx, crop.y],
      ['s', cx, b],
      ['w', crop.x, cy],
      ['e', r, cy],
    ]
    for (const [handle, hx, hy] of checks) {
      if (Math.hypot(x - hx, y - hy) <= hitR) return handle
    }
    if (x >= crop.x && x <= r && y >= crop.y && y <= b) return 'move'
    return null
  }

  function hitTestSelectedHandle(item: AnnotationItem, x: number, y: number): InteractionState | null {
    const hitR = 11 / Math.max(0.08, displayScale.value)
    if (item.kind === 'rect' || item.kind === 'ellipse' || item.kind === 'redact' || item.kind === 'spotlight') {
      const corners: Array<[RectCorner, number, number, number, number]> = [
        ['nw', item.x, item.y, item.x + item.w, item.y + item.h],
        ['ne', item.x + item.w, item.y, item.x, item.y + item.h],
        ['sw', item.x, item.y + item.h, item.x + item.w, item.y],
        ['se', item.x + item.w, item.y + item.h, item.x, item.y],
      ]
      for (const [corner, hx, hy, anchorX, anchorY] of corners) {
        if (Math.hypot(x - hx, y - hy) <= hitR) {
          return { kind: 'resize-rect', id: item.id, corner, anchorX, anchorY, changed: false }
        }
      }
    }
    else if (item.kind === 'line' || item.kind === 'arrow') {
      if (Math.hypot(x - item.x1, y - item.y1) <= hitR) {
        return { kind: 'resize-line', id: item.id, endpoint: 'start', changed: false }
      }
      if (Math.hypot(x - item.x2, y - item.y2) <= hitR) {
        return { kind: 'resize-line', id: item.id, endpoint: 'end', changed: false }
      }
      const mid = getCurveMidpoint(item)
      if (Math.hypot(x - mid.x, y - mid.y) <= hitR) {
        return { kind: 'resize-line', id: item.id, endpoint: 'curve', changed: false }
      }
    }
    else if (item.kind === 'step') {
      const r = stepRadius(item.size)
      if (Math.hypot(x - (item.x + r * 0.72), y - (item.y + r * 0.72)) <= hitR) {
        return { kind: 'resize-step', id: item.id, centerX: item.x, centerY: item.y, changed: false }
      }
    }
    else if (item.kind === 'magnifier') {
      if (Math.hypot(x - item.srcX, y - item.srcY) <= hitR) {
        return { kind: 'resize-magnifier', id: item.id, mode: 'source', changed: false }
      }
      if (Math.hypot(x - (item.x + item.radius * 0.72), y - (item.y + item.radius * 0.72)) <= hitR) {
        return { kind: 'resize-magnifier', id: item.id, mode: 'radius', changed: false }
      }
    }
    else if (item.kind === 'text') {
      const ctx = options.canvasRef.value?.getContext('2d')
      const box = getTextBounds(item, ctx)
      if (Math.hypot(x - (box.x + box.w), y - (box.y + box.h)) <= hitR) {
        return { kind: 'resize-text', id: item.id, startY: y, startFontSize: resolveTextFontSize(item), changed: false }
      }
    }
    return null
  }

  function updateRestCursor() {
    if (eyedropperActive.value) {
      activeCursor.value = 'crosshair'
      return
    }
    if (spaceHeld.value) {
      activeCursor.value = 'grab'
      return
    }
    if (activeTool.value === 'select') {
      activeCursor.value = 'default'
      return
    }
    if (activeTool.value === 'text') {
      activeCursor.value = 'text'
      return
    }
    activeCursor.value = 'crosshair'
  }

  function handleCanvasPointerDown(event: PointerEvent) {
    if (event.button !== 0 && event.button !== 1) return

    if (pendingText.value) {
      commitPendingText()
      return
    }

    // Middle-mouse or Space+Left drag pans the canvas smoothly.
    if (event.button === 1 || spaceHeld.value) {
      const stage = options.stageRef.value
      if (!stage) return
      event.preventDefault()
      interaction = {
        kind: 'pan',
        startClientX: event.clientX,
        startClientY: event.clientY,
        scrollLeft: stage.scrollLeft,
        scrollTop: stage.scrollTop,
      }
      activeCursor.value = 'grabbing'
      options.canvasRef.value?.setPointerCapture?.(event.pointerId)
      return
    }

    const pt = clientToImageCoords(event.clientX, event.clientY)
    if (!pt) return

    // Eyedropper color sampling from screenshot.
    if (eyedropperActive.value && options.imageElRef.value) {
      event.preventDefault()
      const sampled = eyedropperHover.value?.sampledHex ?? samplePixelColorFromImage(options.imageElRef.value, pt.x, pt.y)
      if (sampled) setColor(sampled, false)
      eyedropperActive.value = false
      eyedropperHover.value = null
      updateRestCursor()
      scheduleRender()
      return
    }

    // Interactive Crop tool with 8 resize handles + drag-to-move.
    if (activeTool.value === 'crop') {
      event.preventDefault()
      options.canvasRef.value?.setPointerCapture?.(event.pointerId)
      const currentCrop = doc.value.crop
      if (currentCrop) {
        const handle = hitTestCropHandle(currentCrop, pt.x, pt.y)
        if (handle) {
          interaction = {
            kind: 'crop-edit',
            handle,
            startX: pt.x,
            startY: pt.y,
            initial: { ...currentCrop },
          }
          draftCrop.value = { ...currentCrop }
          scheduleRender()
          return
        }
      }
      interaction = {
        kind: 'crop-edit',
        handle: 'se',
        startX: pt.x,
        startY: pt.y,
        initial: { x: pt.x, y: pt.y, w: 0, h: 0 },
      }
      draftCrop.value = { x: pt.x, y: pt.y, w: 0, h: 0 }
      scheduleRender()
      return
    }

    // First check handles of currently selected single item (works in select or shape tools!).
    if (primarySelectedItem.value && activeTool.value !== 'pen' && activeTool.value !== 'highlighter') {
      const handleState = hitTestSelectedHandle(primarySelectedItem.value, pt.x, pt.y)
      if (handleState) {
        event.preventDefault()
        options.canvasRef.value?.setPointerCapture?.(event.pointerId)
        history.value = pushHistory(history.value, doc.value)
        interaction = handleState
        return
      }
    }

    // Pointer/Select mode (or clicking an already-selected shape from any non-freehand tool).
    const hitTol = 8 / Math.max(0.08, displayScale.value)
    const ctx = options.canvasRef.value?.getContext('2d')
    const hit = activeTool.value === 'select'
      ? hitTestAnnotations(doc.value.annotations, pt.x, pt.y, hitTol, ctx)
      : (activeTool.value !== 'pen' && activeTool.value !== 'highlighter'
          ? hitTestAnnotations(
              doc.value.annotations.filter(it => selectedIds.value.has(it.id)),
              pt.x,
              pt.y,
              hitTol,
              ctx,
            )
          : null)

    if (hit) {
      event.preventDefault()
      options.canvasRef.value?.setPointerCapture?.(event.pointerId)
      if (event.shiftKey && activeTool.value === 'select') {
        const next = new Set(selectedIds.value)
        if (next.has(hit.id)) next.delete(hit.id)
        else next.add(hit.id)
        selectedIds.value = next
      }
      else if (!selectedIds.value.has(hit.id)) {
        selectedIds.value = new Set([hit.id])
      }
      if (selectedIds.value.size === 1) {
        syncControlsFromItem(hit)
      }
      const snapshots = new Map<string, AnnotationItem>()
      for (const it of doc.value.annotations) {
        if (selectedIds.value.has(it.id)) {
          snapshots.set(it.id, it.kind === 'pen' || it.kind === 'highlighter'
            ? { ...it, points: it.points.map(p => [p[0], p[1], p[2]] as [number, number, number]) }
            : { ...it })
        }
      }
      interaction = { kind: 'move', startX: pt.x, startY: pt.y, snapshots, moved: false }
      scheduleRender()
      return
    }

    if (activeTool.value === 'select') {
      event.preventDefault()
      if (!event.shiftKey) selectedIds.value = new Set()
      options.canvasRef.value?.setPointerCapture?.(event.pointerId)
      interaction = { kind: 'marquee', originX: pt.x, originY: pt.y }
      marqueeRect.value = { x: pt.x, y: pt.y, w: 0, h: 0 }
      scheduleRender()
      return
    }

    // Step badge: immediate single-click placement.
    if (activeTool.value === 'step') {
      event.preventDefault()
      const id = nextId()
      const created: AnnotationItem = {
        id,
        kind: 'step',
        color: activeColor.value,
        size: activeStrokeSize.value,
        ...(activeOpacity.value < 1 ? { opacity: activeOpacity.value } : {}),
        x: pt.x,
        y: pt.y,
        number: nextStepBadge.value,
        stepStyle: activeStepStyle.value,
      }
      selectedIds.value = new Set([id])
      commitDocument({ ...doc.value, annotations: [...doc.value.annotations, created] })
      return
    }

    // Text tool: click or drag box to set font size, then open multi-line inline editor.
    if (activeTool.value === 'text') {
      event.preventDefault()
      selectedIds.value = new Set()
      options.canvasRef.value?.setPointerCapture?.(event.pointerId)
      interaction = { kind: 'draw-text', originX: pt.x, originY: pt.y }
      draftTextBox.value = { x: pt.x, y: pt.y, w: 0, h: 0 }
      scheduleRender()
      return
    }

    // Standard drawing tools.
    event.preventDefault()
    selectedIds.value = new Set()
    options.canvasRef.value?.setPointerCapture?.(event.pointerId)
    interaction = { kind: 'draw', originX: pt.x, originY: pt.y }

    const opacityProp = activeOpacity.value < 1 ? { opacity: activeOpacity.value } : {}

    if (activeTool.value === 'pen' || activeTool.value === 'highlighter') {
      draftItem.value = {
        id: nextId(),
        kind: activeTool.value,
        color: activeColor.value,
        size: activeStrokeSize.value,
        ...opacityProp,
        points: [[pt.x, pt.y, event.pressure || 0.5]],
      }
    }
    else if (activeTool.value === 'line' || activeTool.value === 'arrow') {
      draftItem.value = {
        id: nextId(),
        kind: activeTool.value,
        color: activeColor.value,
        size: activeStrokeSize.value,
        ...opacityProp,
        x1: pt.x,
        y1: pt.y,
        x2: pt.x,
        y2: pt.y,
        dashed: activeShapeDashed.value,
      }
    }
    else if (activeTool.value === 'rect' || activeTool.value === 'ellipse') {
      draftItem.value = {
        id: nextId(),
        kind: activeTool.value,
        color: activeColor.value,
        size: activeStrokeSize.value,
        ...opacityProp,
        x: pt.x,
        y: pt.y,
        w: 0,
        h: 0,
        fillTint: activeShapeFillTint.value,
        dashed: activeShapeDashed.value,
        ...(activeTool.value === 'rect' ? { cornerRadius: activeShapeCornerRadius.value } : {}),
      }
    }
    else if (activeTool.value === 'redact') {
      draftItem.value = {
        id: nextId(),
        kind: 'redact',
        x: pt.x,
        y: pt.y,
        w: 0,
        h: 0,
        mode: activeRedactMode.value,
        strength: activeRedactStrength.value,
        color: activeRedactMode.value === 'solid' ? activeColor.value : undefined,
      }
    }
    else if (activeTool.value === 'spotlight') {
      draftItem.value = {
        id: nextId(),
        kind: 'spotlight',
        x: pt.x,
        y: pt.y,
        w: 0,
        h: 0,
        shape: activeSpotlightShape.value,
        dimOpacity: 0.56,
      }
    }
    else if (activeTool.value === 'magnifier') {
      draftItem.value = {
        id: nextId(),
        kind: 'magnifier',
        srcX: pt.x,
        srcY: pt.y,
        x: pt.x,
        y: pt.y,
        radius: 44,
        zoom: activeMagnifierZoom.value,
        borderColor: activeColor.value,
      }
    }
    scheduleRender()
  }

  function handleCanvasPointerMove(event: PointerEvent) {
    if (!interaction) {
      updateHoverCursor(event)
      return
    }

    if (interaction.kind === 'pan') {
      const stage = options.stageRef.value
      if (stage) {
        stage.scrollLeft = interaction.scrollLeft - (event.clientX - interaction.startClientX)
        stage.scrollTop = interaction.scrollTop - (event.clientY - interaction.startClientY)
      }
      return
    }

    const pt = clientToImageCoords(event.clientX, event.clientY)
    if (!pt) return

    if (interaction.kind === 'marquee') {
      marqueeRect.value = normalizeRect(interaction.originX, interaction.originY, pt.x, pt.y)
      scheduleRender()
      return
    }

    if (interaction.kind === 'crop-edit') {
      const { handle, startX, startY, initial } = interaction
      const preset = CROP_ASPECT_PRESETS.find(p => p.id === cropAspect.value)
      const ratio = event.shiftKey ? 1 : (preset?.ratio ?? null)

      if (handle === 'move') {
        const dx = pt.x - startX
        const dy = pt.y - startY
        draftCrop.value = {
          x: Math.max(0, Math.min(naturalWidth.value - initial.w, initial.x + dx)),
          y: Math.max(0, Math.min(naturalHeight.value - initial.h, initial.y + dy)),
          w: initial.w,
          h: initial.h,
        }
      }
      else if (handle === 'nw' || handle === 'ne' || handle === 'sw' || handle === 'se') {
        const anchorX = handle === 'nw' || handle === 'sw' ? initial.x + initial.w : initial.x
        const anchorY = handle === 'nw' || handle === 'ne' ? initial.y + initial.h : initial.y
        const raw = ratio
          ? constrainRectToAspect(anchorX, anchorY, pt.x, pt.y, ratio, {
              w: naturalWidth.value,
              h: naturalHeight.value,
            })
          : normalizeRect(anchorX, anchorY, pt.x, pt.y)
        draftCrop.value = raw
      }
      else {
        let x1 = initial.x
        let y1 = initial.y
        let x2 = initial.x + initial.w
        let y2 = initial.y + initial.h
        if (handle === 'n') y1 = pt.y
        if (handle === 's') y2 = pt.y
        if (handle === 'w') x1 = pt.x
        if (handle === 'e') x2 = pt.x
        const raw = normalizeRect(x1, y1, x2, y2)
        if (ratio && ratio > 0) {
          const midX = initial.x + initial.w / 2
          const midY = initial.y + initial.h / 2
          if (handle === 'n' || handle === 's') {
            let h = Math.max(8, raw.h)
            let w = h * ratio
            if (w > naturalWidth.value) {
              w = naturalWidth.value
              h = w / ratio
            }
            const nx = Math.max(0, Math.min(naturalWidth.value - w, midX - w / 2))
            const ny = handle === 'n'
              ? Math.max(0, (initial.y + initial.h) - h)
              : Math.min(naturalHeight.value - h, initial.y)
            draftCrop.value = { x: nx, y: Math.max(0, ny), w, h }
          }
          else {
            let w = Math.max(8, raw.w)
            let h = w / ratio
            if (h > naturalHeight.value) {
              h = naturalHeight.value
              w = h * ratio
            }
            const ny = Math.max(0, Math.min(naturalHeight.value - h, midY - h / 2))
            const nx = handle === 'w'
              ? Math.max(0, (initial.x + initial.w) - w)
              : Math.min(naturalWidth.value - w, initial.x)
            draftCrop.value = { x: Math.max(0, nx), y: ny, w, h }
          }
        }
        else {
          draftCrop.value = raw
        }
      }
      scheduleRender()
      return
    }

    if (interaction.kind === 'move') {
      const dx = pt.x - interaction.startX
      const dy = pt.y - interaction.startY
      if (!interaction.moved && Math.hypot(dx, dy) > 1.5) {
        history.value = pushHistory(history.value, doc.value)
        interaction.moved = true
      }
      if (!interaction.moved) return
      const snapshots = interaction.snapshots
      mutatePresent(cur => ({
        ...cur,
        annotations: cur.annotations.map((it) => {
          const snap = snapshots.get(it.id)
          if (!snap) return it
          return translateItem(snap, dx, dy, naturalWidth.value, naturalHeight.value)
        }),
      }))
      return
    }

    if (interaction.kind === 'resize-rect') {
      const { id, anchorX, anchorY } = interaction
      interaction.changed = true
      const next = event.shiftKey
        ? constrainRectToSquare(anchorX, anchorY, pt.x, pt.y)
        : normalizeRect(anchorX, anchorY, pt.x, pt.y)
      mutatePresent(cur => ({
        ...cur,
        annotations: cur.annotations.map(it =>
          it.id === id && (it.kind === 'rect' || it.kind === 'ellipse' || it.kind === 'redact' || it.kind === 'spotlight')
            ? { ...it, x: next.x, y: next.y, w: Math.max(8, next.w), h: Math.max(8, next.h) }
            : it,
        ),
      }))
      return
    }

    if (interaction.kind === 'resize-line') {
      const { id, endpoint } = interaction
      interaction.changed = true
      mutatePresent(cur => ({
        ...cur,
        annotations: cur.annotations.map((it) => {
          if (it.id !== id || (it.kind !== 'line' && it.kind !== 'arrow')) return it
          if (endpoint === 'curve') {
            const ctrl = controlPointFromMidpoint(it.x1, it.y1, it.x2, it.y2, pt.x, pt.y)
            return { ...it, cx: ctrl.cx, cy: ctrl.cy }
          }
          if (endpoint === 'start') {
            const nextPt = event.shiftKey ? constrainLineToAngle(it.x2, it.y2, pt.x, pt.y) : { x2: pt.x, y2: pt.y }
            return { ...it, x1: nextPt.x2, y1: nextPt.y2 }
          }
          const nextPt = event.shiftKey ? constrainLineToAngle(it.x1, it.y1, pt.x, pt.y) : { x2: pt.x, y2: pt.y }
          return { ...it, x2: nextPt.x2, y2: nextPt.y2 }
        }),
      }))
      return
    }

    if (interaction.kind === 'resize-step') {
      const { id, centerX, centerY } = interaction
      interaction.changed = true
      const dist = Math.hypot(pt.x - centerX, pt.y - centerY)
      const nextSize = Math.max(4, Math.min(28, Math.round(dist / 2.8)))
      activeStrokeSize.value = nextSize
      mutatePresent(cur => ({
        ...cur,
        annotations: cur.annotations.map(it => (it.id === id && it.kind === 'step' ? { ...it, size: nextSize } : it)),
      }))
      return
    }

    if (interaction.kind === 'resize-magnifier') {
      const { id, mode } = interaction
      interaction.changed = true
      mutatePresent(cur => ({
        ...cur,
        annotations: cur.annotations.map((it) => {
          if (it.id !== id || it.kind !== 'magnifier') return it
          if (mode === 'source') {
            return { ...it, srcX: pt.x, srcY: pt.y }
          }
          const nextR = Math.max(28, Math.min(240, Math.round(Math.hypot(pt.x - it.x, pt.y - it.y))))
          return { ...it, radius: nextR }
        }),
      }))
      return
    }

    if (interaction.kind === 'resize-text') {
      const { id, startY, startFontSize } = interaction
      interaction.changed = true
      const nextFs = clampTextFontSize(startFontSize + (pt.y - startY) * 0.65)
      activeTextSize.value = nextFs
      mutatePresent(cur => ({
        ...cur,
        annotations: cur.annotations.map(it => (it.id === id && it.kind === 'text' ? { ...it, fontSize: nextFs } : it)),
      }))
      return
    }

    if (interaction.kind === 'draw-text') {
      draftTextBox.value = normalizeRect(interaction.originX, interaction.originY, pt.x, pt.y)
      if (draftTextBox.value.h >= 12) {
        activeTextSize.value = clampTextFontSize(draftTextBox.value.h * 0.78)
      }
      scheduleRender()
      return
    }

    if (interaction.kind === 'draw' && draftItem.value) {
      const d = draftItem.value
      if (d.kind === 'pen' || d.kind === 'highlighter') {
        d.points = [...d.points, [pt.x, pt.y, event.pressure || 0.5]]
      }
      else if (d.kind === 'line' || d.kind === 'arrow') {
        const nextPt = event.shiftKey ? constrainLineToAngle(d.x1, d.y1, pt.x, pt.y) : { x2: pt.x, y2: pt.y }
        d.x2 = nextPt.x2
        d.y2 = nextPt.y2
      }
      else if (d.kind === 'rect' || d.kind === 'ellipse' || d.kind === 'redact' || d.kind === 'spotlight') {
        const r = event.shiftKey
          ? constrainRectToSquare(interaction.originX, interaction.originY, pt.x, pt.y)
          : normalizeRect(interaction.originX, interaction.originY, pt.x, pt.y)
        d.x = r.x
        d.y = r.y
        d.w = r.w
        d.h = r.h
      }
      else if (d.kind === 'magnifier') {
        const dist = Math.hypot(pt.x - interaction.originX, pt.y - interaction.originY)
        d.radius = Math.max(36, Math.min(200, Math.round(dist)))
      }
      scheduleRender()
    }
  }

  function handleCanvasPointerUp() {
    if (!interaction) return
    const current = interaction
    interaction = null
    updateRestCursor()

    if (current.kind === 'pan') return

    if (current.kind === 'marquee') {
      const box = marqueeRect.value
      marqueeRect.value = null
      if (box && (box.w > 4 || box.h > 4)) {
        const ctx = options.canvasRef.value?.getContext('2d')
        const next = new Set(selectedIds.value)
        for (const it of doc.value.annotations) {
          if (rectsIntersect(box, getItemBounds(it, ctx))) next.add(it.id)
        }
        selectedIds.value = next
      }
      scheduleRender()
      return
    }

    if (current.kind === 'crop-edit') {
      const raw = draftCrop.value
      draftCrop.value = null
      if (raw) {
        const clamped = clampCropRect(raw, naturalWidth.value, naturalHeight.value)
        if (clamped) {
          commitDocument({ ...doc.value, crop: clamped })
        }
      }
      scheduleRender()
      return
    }

    if (
      current.kind === 'resize-rect'
      || current.kind === 'resize-line'
      || current.kind === 'resize-step'
      || current.kind === 'resize-text'
      || current.kind === 'resize-magnifier'
    ) {
      // If user clicked a handle without dragging, pop the speculative snapshot.
      if (!current.changed && history.value.past.length > 0) {
        history.value = {
          ...history.value,
          past: history.value.past.slice(0, -1),
        }
      }
      scheduleRender()
      return
    }

    if (current.kind === 'move') {
      scheduleRender()
      return
    }

    if (current.kind === 'draw-text') {
      const box = draftTextBox.value
      draftTextBox.value = null
      const placeX = box && (box.w >= 10 || box.h >= 10) ? box.x : current.originX
      const placeY = box && (box.w >= 10 || box.h >= 10) ? box.y : current.originY
      pendingText.value = {
        id: null,
        x: placeX,
        y: placeY,
        value: '',
        openedAt: Date.now(),
      }
      scheduleRender()
      return
    }

    if (current.kind === 'draw') {
      const finished = draftItem.value
      draftItem.value = null
      if (!finished) return

      if (
        (finished.kind === 'rect' || finished.kind === 'ellipse' || finished.kind === 'redact' || finished.kind === 'spotlight')
        && (finished.w < 4 || finished.h < 4)
      ) {
        scheduleRender()
        return
      }
      if ((finished.kind === 'line' || finished.kind === 'arrow') && Math.hypot(finished.x2 - finished.x1, finished.y2 - finished.y1) < 4) {
        scheduleRender()
        return
      }

      if (finished.kind !== 'pen' && finished.kind !== 'highlighter') {
        selectedIds.value = new Set([finished.id])
      }
      commitDocument({ ...doc.value, annotations: [...doc.value.annotations, finished] })
    }
  }

  function handleCanvasDblClick(event: MouseEvent) {
    const pt = clientToImageCoords(event.clientX, event.clientY)
    if (!pt) return
    const ctx = options.canvasRef.value?.getContext('2d')
    const hitTol = 10 / Math.max(0.08, displayScale.value)
    const hit = hitTestAnnotations(doc.value.annotations, pt.x, pt.y, hitTol, ctx)
    if (!hit) return

    if (hit.kind === 'text') {
      selectedIds.value = new Set([hit.id])
      syncControlsFromItem(hit)
      pendingText.value = {
        id: hit.id,
        x: hit.x,
        y: hit.y,
        value: hit.text,
        openedAt: Date.now(),
      }
      scheduleRender()
    }
    else if (hit.kind === 'arrow' || hit.kind === 'line') {
      selectedIds.value = new Set([hit.id])
      straightenSelectedArrow()
    }
  }

  function handleCanvasPointerLeave() {
    if (eyedropperHover.value) {
      eyedropperHover.value = null
      updateRestCursor()
      scheduleRender()
    }
  }

  function updateHoverCursor(event: PointerEvent) {
    if (eyedropperActive.value) {
      const pt = clientToImageCoords(event.clientX, event.clientY)
      if (pt && options.imageElRef.value) {
        const sampledHex = samplePixelColorFromImage(options.imageElRef.value, pt.x, pt.y) ?? activeColor.value
        eyedropperHover.value = { imgX: pt.x, imgY: pt.y, sampledHex }
        activeCursor.value = 'none'
        scheduleRender()
      }
      else {
        activeCursor.value = 'crosshair'
      }
      return
    }
    if (spaceHeld.value) {
      activeCursor.value = 'grab'
      return
    }
    const pt = clientToImageCoords(event.clientX, event.clientY)
    if (!pt) return

    if (activeTool.value === 'crop' && doc.value.crop) {
      const h = hitTestCropHandle(doc.value.crop, pt.x, pt.y)
      if (h === 'move') { activeCursor.value = 'move'; return }
      if (h === 'nw' || h === 'se') { activeCursor.value = 'nwse-resize'; return }
      if (h === 'ne' || h === 'sw') { activeCursor.value = 'nesw-resize'; return }
      if (h === 'n' || h === 's') { activeCursor.value = 'ns-resize'; return }
      if (h === 'e' || h === 'w') { activeCursor.value = 'ew-resize'; return }
      activeCursor.value = 'crosshair'
      return
    }

    if (primarySelectedItem.value && activeTool.value !== 'pen' && activeTool.value !== 'highlighter') {
      const h = hitTestSelectedHandle(primarySelectedItem.value, pt.x, pt.y)
      if (h) {
        activeCursor.value = h.kind === 'resize-line' || h.kind === 'resize-magnifier' ? 'grab' : 'nwse-resize'
        return
      }
    }

    if (activeTool.value === 'select') {
      const hitTol = 8 / Math.max(0.08, displayScale.value)
      const hit = hitTestAnnotations(doc.value.annotations, pt.x, pt.y, hitTol, options.canvasRef.value?.getContext('2d'))
      activeCursor.value = hit ? 'move' : 'default'
      return
    }
    updateRestCursor()
  }

  function cancelInteraction() {
    if (!interaction) return
    const current = interaction
    interaction = null
    draftItem.value = null
    draftCrop.value = null
    draftTextBox.value = null
    marqueeRect.value = null

    if (
      (current.kind === 'resize-rect'
        || current.kind === 'resize-line'
        || current.kind === 'resize-step'
        || current.kind === 'resize-text'
        || current.kind === 'resize-magnifier')
      && history.value.past.length > 0
    ) {
      if (current.changed) {
        const prev = history.value.past[history.value.past.length - 1]!
        history.value = {
          past: history.value.past.slice(0, -1),
          present: prev,
          future: history.value.future,
        }
      }
      else {
        history.value = {
          ...history.value,
          past: history.value.past.slice(0, -1),
        }
      }
    }
    else if (current.kind === 'move' && current.moved && history.value.past.length > 0) {
      const prev = history.value.past[history.value.past.length - 1]!
      history.value = {
        past: history.value.past.slice(0, -1),
        present: prev,
        future: history.value.future,
      }
    }
    updateRestCursor()
    scheduleRender()
  }

  function handleWindowBlur() {
    spaceHeld.value = false
    cancelInteraction()
    updateRestCursor()
  }

  onScopeDispose(() => {
    if (rafHandle !== null && typeof cancelAnimationFrame !== 'undefined') {
      cancelAnimationFrame(rafHandle)
      rafHandle = null
    }
    rendererCache.clear()
  })

  function handleKeydown(event: KeyboardEvent, modalOpen: boolean) {
    if (!modalOpen) return

    const anyOverlayOpen = backdropPopoverOpen.value || colorPopoverOpen.value || saveMenuOpen.value

    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      if (pendingText.value) {
        pendingText.value = null
        scheduleRender()
        return
      }
      if (eyedropperActive.value) {
        eyedropperActive.value = false
        eyedropperHover.value = null
        updateRestCursor()
        scheduleRender()
        return
      }
      if (colorPopoverOpen.value) {
        colorPopoverOpen.value = false
        return
      }
      if (backdropPopoverOpen.value) {
        backdropPopoverOpen.value = false
        return
      }
      if (saveMenuOpen.value) {
        saveMenuOpen.value = false
        return
      }
      if (selectedIds.value.size > 0) {
        selectedIds.value = new Set()
        scheduleRender()
        return
      }
      if (activeTool.value === 'crop') {
        selectTool('select')
        return
      }
      options.onRequestClose()
      return
    }

    if (pendingText.value || isEditableTarget(event.target)) return

    if (event.code === 'Space') {
      if (anyOverlayOpen || isInteractiveControl(event.target)) return
      if (!spaceHeld.value) {
        spaceHeld.value = true
        updateRestCursor()
      }
      event.preventDefault()
      return
    }

    if (anyOverlayOpen) return

    const keyLower = event.key.toLowerCase()
    const mod = event.ctrlKey || event.metaKey

    if (mod && keyLower === 'z') {
      event.preventDefault()
      if (event.shiftKey) redo()
      else undo()
      return
    }
    if (mod && keyLower === 'y') {
      event.preventDefault()
      redo()
      return
    }
    if (mod && keyLower === 'd' && selectedIds.value.size > 0) {
      event.preventDefault()
      event.stopPropagation()
      duplicateSelectedItems()
      return
    }
    if (mod && keyLower === 'c') {
      event.preventDefault()
      options.onCopyToClipboard()
      return
    }
    if (mod && keyLower === 's') {
      event.preventDefault()
      options.onSaveClip()
      return
    }
    if (mod && event.key === 'Enter') {
      event.preventDefault()
      options.onSaveAndPaste()
      return
    }
    if (mod && (event.key === '=' || event.key === '+')) {
      event.preventDefault()
      setZoomValue(displayScale.value + ZOOM_STEP)
      return
    }
    if (mod && event.key === '-') {
      event.preventDefault()
      setZoomValue(displayScale.value - ZOOM_STEP)
      return
    }
    if (mod && event.key === '0') {
      event.preventDefault()
      setZoomFit()
      return
    }
    if ((event.key === 'Delete' || event.key === 'Backspace') && selectedIds.value.size > 0) {
      event.preventDefault()
      deleteSelectedItems()
      return
    }
    if (selectedIds.value.size > 0 && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) {
      if (isInteractiveControl(event.target)) return
      event.preventDefault()
      const step = event.shiftKey ? 10 : 1
      if (event.key === 'ArrowUp') nudgeSelectedItems(0, -step)
      if (event.key === 'ArrowDown') nudgeSelectedItems(0, step)
      if (event.key === 'ArrowLeft') nudgeSelectedItems(-step, 0)
      if (event.key === 'ArrowRight') nudgeSelectedItems(step, 0)
      return
    }
    if (!mod && !event.altKey) {
      if (keyLower === 'b') {
        event.preventDefault()
        backdropPopoverOpen.value = !backdropPopoverOpen.value
        return
      }
      if (keyLower === 'i') {
        event.preventDefault()
        toggleEyedropper()
        return
      }
      const matched = SHORTCUT_TOOL_MAP.get(keyLower)
      if (matched) {
        event.preventDefault()
        selectTool(matched)
      }
    }
  }

  function handleKeyup(event: KeyboardEvent) {
    if (event.code === 'Space' && spaceHeld.value) {
      spaceHeld.value = false
      updateRestCursor()
    }
  }

  function isEditableTarget(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false
    return target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable
  }

  function isInteractiveControl(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false
    return Boolean(target.closest('button, a, select, [role="menuitem"], [role="option"], [role="switch"], [role="tab"], [role="slider"]'))
  }

  function getStrokeEngine(): FreehandStrokeFn | null {
    return getStrokeFn
  }

  function getRendererCache(): EditorRendererCache {
    return rendererCache
  }

  return {
    activeTool,
    activeColor,
    activeOpacity,
    previousColor,
    recentColors,
    activeStrokeSize,
    activeTextSize,
    activeTextStyle,
    activeStepStyle,
    activeRedactMode,
    activeRedactStrength,
    activeShapeFillTint,
    activeShapeDashed,
    activeShapeCornerRadius,
    activeSpotlightShape,
    activeMagnifierZoom,
    lastFocusTool,
    cropAspect,
    stepStartNumber,
    backdropPopoverOpen,
    colorPopoverOpen,
    saveMenuOpen,
    eyedropperActive,
    spaceHeld,
    doc,
    canUndo,
    canRedo,
    hasBackdrop,
    hasUnsavedChanges,
    hasAnyEdits,
    selectedIds,
    selectedItems,
    primarySelectedItem,
    nextStepBadge,
    canDecreaseStepStart,
    pendingText,
    naturalWidth,
    naturalHeight,
    stageWidth,
    stageHeight,
    zoomMode,
    displayScale,
    displayCssWidth,
    displayCssHeight,
    renderLayout,
    activeCursor,
    ensureFreehandLoaded,
    getStrokeEngine,
    getRendererCache,
    scheduleRender,
    renderNow,
    resetWithState,
    markSavedBaseline,
    selectTool,
    toggleEyedropper,
    stepNextBadge,
    setZoomFit,
    setZoomValue,
    handleStageWheel,
    imageToStageOverlayPosition,
    setColor,
    setOpacity,
    recordRecentColor,
    restorePreviousColor,
    setStrokeSize,
    setTextSize,
    setTextStyle,
    setStepStyle,
    setRedactMode,
    setRedactStrength,
    toggleShapeFillTint,
    toggleShapeDashed,
    setShapeCornerRadius,
    straightenSelectedArrow,
    setSpotlightShape,
    setMagnifierZoom,
    updateBackdrop,
    applyCropAspectPreset,
    clearCrop,
    undo,
    redo,
    clearAll,
    deleteSelectedItems,
    duplicateSelectedItems,
    commitPendingText,
    handleCanvasPointerDown,
    handleCanvasPointerMove,
    handleCanvasPointerUp,
    handleCanvasPointerLeave,
    handleCanvasDblClick,
    cancelInteraction,
    handleWindowBlur,
    handleKeydown,
    handleKeyup,
  }
}
