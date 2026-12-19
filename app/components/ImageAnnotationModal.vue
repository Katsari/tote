<script setup lang="ts">
import type { Clip } from '~/types/tote'
import { resolveImageSrc, useToteBridge } from '~/composables/useToteBridge'
import { formatUserError } from '~/utils/format'
import {
  type AnnotationItem,
  type AnnotationTool,
  BACKDROP_GRADIENTS,
  type BackdropConfig,
  type BackdropShadow,
  type CropRect,
  DEFAULT_BACKDROP,
  DEFAULT_TEXT_FONT_SIZE,
  EDITOR_COLOR_PRESETS,
  EDITOR_STROKE_SIZES,
  EDITOR_TEXT_STYLES,
  MAX_TEXT_FONT_SIZE,
  MIN_TEXT_FONT_SIZE,
  type StrokePoint,
  type TextStyleId,
  clampCropRect,
  clampTextFontSize,
  computeArrowHead,
  constrainLineToAngle,
  constrainRectToSquare,
  getBackdropGradient,
  getTextStyle,
  nextStepNumber,
  normalizeRect,
  renderAnnotatedPng,
  resolveTextFontSize,
  strokePointsToSvgPath,
  textColorForBadge,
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

const TOOLS: Array<{ id: AnnotationTool, label: string, shortcut: string, icon: string }> = [
  { id: 'pen', label: 'Freehand pen (P)', shortcut: 'p', icon: 'i-lucide-pencil' },
  { id: 'highlighter', label: 'Highlighter (H)', shortcut: 'h', icon: 'i-lucide-highlighter' },
  { id: 'arrow', label: 'Arrow (A)', shortcut: 'a', icon: 'i-lucide-move-up-right' },
  { id: 'line', label: 'Line (L)', shortcut: 'l', icon: 'i-lucide-minus' },
  { id: 'rect', label: 'Rectangle (R)', shortcut: 'r', icon: 'i-lucide-square' },
  { id: 'step', label: 'Step number (N)', shortcut: 'n', icon: 'i-lucide-circle-dot' },
  { id: 'text', label: 'Text label (T)', shortcut: 't', icon: 'i-lucide-type' },
  { id: 'pixelate', label: 'Pixelate / redact (X)', shortcut: 'x', icon: 'i-lucide-grid-2x2' },
  { id: 'crop', label: 'Crop (C)', shortcut: 'c', icon: 'i-lucide-crop' },
]

const TOOL_BY_KEY = new Map<string, AnnotationTool>(TOOLS.map(t => [t.shortcut, t.id]))

const modalOpen = computed({
  get: () => props.open,
  set: (val: boolean) => emit('update:open', val),
})

const activeTool = ref<AnnotationTool>('arrow')
const activeColor = ref<string>('#ef4444')
const activeStrokeSize = ref<number>(6)
const activeTextSize = ref<number>(DEFAULT_TEXT_FONT_SIZE)
const activeTextStyle = ref<TextStyleId>('clean')
const selectedId = ref<string | null>(null)
const backdrop = ref<BackdropConfig>({ ...DEFAULT_BACKDROP })
const backdropPopoverOpen = ref(false)
const stageReady = ref(false)
let closingModal = false
let windowExpanded = false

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

const BACKDROP_PADDINGS: Array<{ label: string, value: 32 | 64 | 96 }> = [
  { label: 'S', value: 32 },
  { label: 'M', value: 64 },
  { label: 'L', value: 96 },
]

const BACKDROP_RADII: Array<{ label: string, value: 0 | 12 | 20 }> = [
  { label: 'Sharp', value: 0 },
  { label: 'Soft', value: 12 },
  { label: 'Round', value: 20 },
]

const BACKDROP_SHADOWS: Array<{ label: string, value: BackdropShadow }> = [
  { label: 'Off', value: 'none' },
  { label: 'Soft', value: 'soft' },
  { label: 'Deep', value: 'deep' },
]

const hasBackdrop = computed(() => backdrop.value.kind !== 'none')

const backdropOuterStyle = computed(() => {
  if (!hasBackdrop.value) return undefined
  // Scale CSS preview padding proportionally so small preview images feel balanced.
  const previewPad = Math.round(backdrop.value.padding * 0.65)
  const bg = backdrop.value.kind === 'solid'
    ? backdrop.value.solidColor
    : backdrop.value.kind === 'gradient'
      ? getBackdropGradient(backdrop.value.gradientId).css
      : 'var(--tote-surface-subtle)'
  return {
    padding: `${previewPad}px`,
    background: bg,
  }
})

const backdropFrameStyle = computed(() => {
  if (!hasBackdrop.value) return undefined
  const shadow = backdrop.value.shadow === 'deep'
    ? '0 18px 42px rgba(0, 0, 0, 0.48)'
    : backdrop.value.shadow === 'soft'
      ? '0 10px 24px rgba(0, 0, 0, 0.28)'
      : 'none'
  return {
    borderRadius: `${backdrop.value.radius}px`,
    boxShadow: shadow,
  }
})

function requestClose() {
  if (closingModal) return
  closingModal = true
  backdropPopoverOpen.value = false
  stageReady.value = false
  setTimeout(() => {
    modalOpen.value = false
    closingModal = false
  }, 110)
}

const annotations = ref<AnnotationItem[]>([])
const redoStack = ref<AnnotationItem[]>([])
const draftItem = ref<AnnotationItem | null>(null)
const activeCrop = ref<CropRect | null>(null)
const draftCrop = ref<CropRect | null>(null)
const draftTextBox = ref<CropRect | null>(null)

const imageObjUrl = ref<string | null>(null)
const imageElRef = ref<HTMLImageElement | null>(null)
const pixelateCanvasRef = ref<HTMLCanvasElement | null>(null)
const svgRef = ref<SVGSVGElement | null>(null)
const naturalWidth = ref(0)
const naturalHeight = ref(0)
const zoom = ref(1)
const loadingImage = ref(false)
const saving = ref(false)

const MIN_ZOOM = 0.5
const MAX_ZOOM = 3
const ZOOM_STEP = 0.25

function setZoom(next: number) {
  zoom.value = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.round(next * 100) / 100))
}

function handleStageWheel(event: WheelEvent) {
  if (!event.ctrlKey && !event.metaKey) return
  event.preventDefault()
  const delta = event.deltaY < 0 ? ZOOM_STEP : -ZOOM_STEP
  setZoom(zoom.value + delta)
}

const pendingText = ref<{ id: string | null, x: number, y: number, value: string, initialWidth?: number, openedAt: number } | null>(null)
const textInputRef = ref<HTMLInputElement | null>(null)

type RectCorner = 'nw' | 'ne' | 'sw' | 'se'
type MoveState = {
  id: string
  startX: number
  startY: number
  snapshot: AnnotationItem
}
type ResizeState =
  | { kind: 'rect', id: string, corner: RectCorner, anchorX: number, anchorY: number }
  | { kind: 'line', id: string, endpoint: 'start' | 'end' }
  | { kind: 'step', id: string, centerX: number, centerY: number }
  | { kind: 'text', id: string, startY: number, startFontSize: number }

let getStrokeFn: ((points: StrokePoint[], options?: Record<string, unknown>) => number[][]) | null = null
let dragOrigin: { x: number, y: number } | null = null
let moveState: MoveState | null = null
let resizeState: ResizeState | null = null
let itemCounter = 0

function nextId(): string {
  itemCounter += 1
  return `ann-${itemCounter}-${Date.now()}`
}

function canSelectExistingShapes(): boolean {
  return activeTool.value !== 'pen' && activeTool.value !== 'highlighter' && activeTool.value !== 'crop'
}

function stepRadius(size: number): number {
  return Math.max(12, size * 2.8)
}

let measureCtx: CanvasRenderingContext2D | null = null

function getMeasureContext(): CanvasRenderingContext2D | null {
  if (typeof document === 'undefined') return null
  if (!measureCtx) {
    measureCtx = document.createElement('canvas').getContext('2d')
  }
  return measureCtx
}

function measureExactTextBounds(
  text: string,
  fontSize: number,
  styleId?: TextStyleId,
): { width: number, topOffset: number, height: number } {
  const style = getTextStyle(styleId)
  const ctx = getMeasureContext()
  if (!ctx) {
    return {
      width: Math.max(24, text.length * fontSize * 0.56),
      topOffset: 0,
      height: fontSize * 1.05,
    }
  }
  ctx.font = `${style.fontWeight} ${fontSize}px ${style.fontFamily}`
  const metrics = ctx.measureText(text || 'M')
  const ascent = metrics.actualBoundingBoxAscent || fontSize * 0.78
  const descent = metrics.actualBoundingBoxDescent || fontSize * 0.18
  // SVG `dominant-baseline="hanging"` places the hanging baseline at `y`,
  // which aligns closely with the top of cap-height (`ascent`).
  const visualHeight = Math.max(fontSize * 0.85, ascent + descent)
  return {
    width: Math.max(16, metrics.width),
    topOffset: 0,
    height: visualHeight,
  }
}

function estimateTextBox(item: Extract<AnnotationItem, { kind: 'text' }>): CropRect {
  const fs = resolveTextFontSize(item)
  const m = measureExactTextBounds(item.text, fs, item.textStyle)
  const padX = Math.max(4, Math.round(fs * 0.18))
  const padY = Math.max(3, Math.round(fs * 0.12))
  return {
    x: item.x - padX,
    y: item.y + m.topOffset - padY,
    w: m.width + padX * 2,
    h: m.height + padY * 2,
  }
}

const pendingTextBoxWidth = computed(() => {
  const p = pendingText.value
  if (!p) return 80
  const m = measureExactTextBounds(p.value || 'Type', activeTextSize.value, activeTextStyle.value)
  const minW = p.initialWidth ? Math.max(40, p.initialWidth) : 40
  const maxW = Math.max(40, naturalWidth.value - p.x)
  return Math.min(maxW, Math.max(minW, Math.ceil(m.width + activeTextSize.value * 0.75)))
})

const selectedItem = computed(() => {
  if (!selectedId.value) return null
  return annotations.value.find(item => item.id === selectedId.value) ?? null
})

const showTextSizeControls = computed(() =>
  activeTool.value === 'text' || selectedItem.value?.kind === 'text',
)

const activeTextStyleDef = computed(() => getTextStyle(activeTextStyle.value))

const pendingTextShadow = computed(() => {
  if (!activeTextStyleDef.value.hasBacking) return 'none'
  const c = textColorForBadge(activeColor.value) === '#1b211f' ? 'rgba(18,21,20,0.88)' : 'rgba(255,255,255,0.92)'
  return `0 0 3px ${c}, 0 0 6px ${c}`
})

function setActiveTextSize(nextSize: number) {
  const clamped = clampTextFontSize(nextSize)
  activeTextSize.value = clamped
  if (selectedId.value) {
    annotations.value = annotations.value.map(item =>
      item.id === selectedId.value && item.kind === 'text'
        ? { ...item, fontSize: clamped }
        : item,
    )
  }
}

function setActiveTextStyle(nextStyle: TextStyleId) {
  activeTextStyle.value = nextStyle
  if (selectedId.value) {
    annotations.value = annotations.value.map(item =>
      item.id === selectedId.value && item.kind === 'text'
        ? { ...item, textStyle: nextStyle }
        : item,
    )
  }
}

function setActiveStrokeSize(nextSize: number) {
  activeStrokeSize.value = nextSize
  if (selectedId.value) {
    annotations.value = annotations.value.map(item =>
      item.id === selectedId.value && (item.kind === 'rect' || item.kind === 'line' || item.kind === 'arrow' || item.kind === 'step')
        ? { ...item, size: nextSize }
        : item,
    )
  }
}

watch(activeColor, (nextColor) => {
  if (!selectedId.value) return
  annotations.value = annotations.value.map(item =>
    item.id === selectedId.value && item.kind !== 'pixelate'
      ? { ...item, color: nextColor }
      : item,
  )
})

const nextStepBadge = computed(() => nextStepNumber(annotations.value))
const canUndo = computed(() => annotations.value.length > 0 || activeCrop.value !== null)
const canRedo = computed(() => redoStack.value.length > 0)

function revokeObjectUrl() {
  if (imageObjUrl.value && imageObjUrl.value.startsWith('blob:')) {
    URL.revokeObjectURL(imageObjUrl.value)
  }
  imageObjUrl.value = null
}

async function ensureFreehandLoaded() {
  if (!getStrokeFn) {
    const mod = await import('perfect-freehand')
    getStrokeFn = mod.getStroke as (points: StrokePoint[], options?: Record<string, unknown>) => number[][]
  }
}

async function loadClipImage() {
  revokeObjectUrl()
  annotations.value = []
  redoStack.value = []
  draftItem.value = null
  activeCrop.value = null
  draftCrop.value = null
  draftTextBox.value = null
  pendingText.value = null
  selectedId.value = null
  backdrop.value = { ...DEFAULT_BACKDROP }
  backdropPopoverOpen.value = false
  moveState = null
  resizeState = null
  zoom.value = 1
  naturalWidth.value = 0
  naturalHeight.value = 0

  if (!props.clip || props.clip.kind !== 'image') return
  loadingImage.value = true
  try {
    await ensureFreehandLoaded()
    const bytes = await bridge.readClipImageBytes(props.clip.id)
    if (bytes && bytes.byteLength > 0) {
      const blob = new Blob([new Uint8Array(bytes)], { type: 'image/png' })
      imageObjUrl.value = URL.createObjectURL(blob)
    }
    else {
      imageObjUrl.value = resolveImageSrc(props.clip.imagePath)
    }
  }
  catch {
    imageObjUrl.value = resolveImageSrc(props.clip.imagePath)
  }
  finally {
    loadingImage.value = false
  }
}

watch(
  [() => props.open, () => props.clip?.id],
  ([isOpen]) => {
    if (isOpen) {
      stageReady.value = false
      void Promise.all([
        expandEditorWindow(),
        loadClipImage(),
      ]).then(() => {
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            if (props.open) {
              stageReady.value = true
            }
          })
        })
      })
    }
    else {
      stageReady.value = false
      pendingText.value = null
      draftItem.value = null
      draftCrop.value = null
      draftTextBox.value = null
      selectedId.value = null
      revokeObjectUrl()
      restoreEditorWindow()
    }
  },
  { immediate: true },
)

onBeforeUnmount(() => {
  restoreEditorWindow()
  revokeObjectUrl()
})

function redrawLivePixelatePreview() {
  const canvas = pixelateCanvasRef.value
  const img = imageElRef.value
  if (!canvas || !img || naturalWidth.value <= 0 || naturalHeight.value <= 0) return

  if (canvas.width !== naturalWidth.value || canvas.height !== naturalHeight.value) {
    canvas.width = naturalWidth.value
    canvas.height = naturalHeight.value
  }
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  ctx.clearRect(0, 0, canvas.width, canvas.height)

  const pixelateItems = visibleItems.value.filter(
    (item): item is Extract<AnnotationItem, { kind: 'pixelate' }> => item.kind === 'pixelate',
  )
  if (pixelateItems.length === 0) return

  for (const item of pixelateItems) {
    const clamped = clampCropRect(item, naturalWidth.value, naturalHeight.value)
    if (!clamped) continue
    const block = Math.max(6, Math.round(item.blockSize))
    const smallW = Math.max(1, Math.ceil(clamped.w / block))
    const smallH = Math.max(1, Math.ceil(clamped.h / block))

    const tmp = document.createElement('canvas')
    tmp.width = smallW
    tmp.height = smallH
    const tctx = tmp.getContext('2d')
    if (!tctx) continue
    tctx.imageSmoothingEnabled = false
    tctx.drawImage(img, clamped.x, clamped.y, clamped.w, clamped.h, 0, 0, smallW, smallH)

    ctx.save()
    ctx.imageSmoothingEnabled = false
    ctx.drawImage(tmp, 0, 0, smallW, smallH, clamped.x, clamped.y, clamped.w, clamped.h)
    ctx.restore()
  }
}

function handleImageLoaded(e: Event) {
  const img = e.target as HTMLImageElement | null
  if (!img) return
  naturalWidth.value = img.naturalWidth || props.clip?.width || 800
  naturalHeight.value = img.naturalHeight || props.clip?.height || 600
  nextTick(() => redrawLivePixelatePreview())
}

function pointerToImageCoords(event: PointerEvent): { x: number, y: number } | null {
  const svg = svgRef.value
  if (!svg || naturalWidth.value <= 0 || naturalHeight.value <= 0) return null
  const rect = svg.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0) return null
  const x = ((event.clientX - rect.left) / rect.width) * naturalWidth.value
  const y = ((event.clientY - rect.top) / rect.height) * naturalHeight.value
  return {
    x: Math.max(0, Math.min(x, naturalWidth.value)),
    y: Math.max(0, Math.min(y, naturalHeight.value)),
  }
}

function selectItemAndSyncControls(item: AnnotationItem) {
  selectedId.value = item.id
  if (item.kind !== 'pixelate') {
    activeColor.value = item.color
  }
  if (item.kind === 'text') {
    activeTextSize.value = resolveTextFontSize(item)
    activeTextStyle.value = item.textStyle ?? 'clean'
  }
  else if (item.kind === 'rect' || item.kind === 'line' || item.kind === 'arrow' || item.kind === 'step') {
    activeStrokeSize.value = item.size
  }
}

function handleShapePointerDown(item: AnnotationItem, event: PointerEvent) {
  if (event.button !== 0 || pendingText.value || !canSelectExistingShapes()) return
  event.preventDefault()
  event.stopPropagation()
  const pt = pointerToImageCoords(event)
  if (!pt) return
  selectItemAndSyncControls(item)
  moveState = {
    id: item.id,
    startX: pt.x,
    startY: pt.y,
    snapshot: { ...item },
  }
  svgRef.value?.setPointerCapture?.(event.pointerId)
}

function handleRectResizeDown(item: Extract<AnnotationItem, { kind: 'rect' | 'pixelate' }>, corner: RectCorner, event: PointerEvent) {
  if (event.button !== 0 || pendingText.value) return
  event.preventDefault()
  event.stopPropagation()
  selectedId.value = item.id
  const anchorX = corner === 'nw' || corner === 'sw' ? item.x + item.w : item.x
  const anchorY = corner === 'nw' || corner === 'ne' ? item.y + item.h : item.y
  resizeState = { kind: 'rect', id: item.id, corner, anchorX, anchorY }
  svgRef.value?.setPointerCapture?.(event.pointerId)
}

function handleLineResizeDown(item: Extract<AnnotationItem, { kind: 'line' | 'arrow' }>, endpoint: 'start' | 'end', event: PointerEvent) {
  if (event.button !== 0 || pendingText.value) return
  event.preventDefault()
  event.stopPropagation()
  selectedId.value = item.id
  resizeState = { kind: 'line', id: item.id, endpoint }
  svgRef.value?.setPointerCapture?.(event.pointerId)
}

function handleStepResizeDown(item: Extract<AnnotationItem, { kind: 'step' }>, event: PointerEvent) {
  if (event.button !== 0 || pendingText.value) return
  event.preventDefault()
  event.stopPropagation()
  selectedId.value = item.id
  resizeState = { kind: 'step', id: item.id, centerX: item.x, centerY: item.y }
  svgRef.value?.setPointerCapture?.(event.pointerId)
}

function handleTextResizeDown(item: Extract<AnnotationItem, { kind: 'text' }>, event: PointerEvent) {
  if (event.button !== 0 || pendingText.value) return
  event.preventDefault()
  event.stopPropagation()
  const pt = pointerToImageCoords(event)
  if (!pt) return
  selectedId.value = item.id
  resizeState = { kind: 'text', id: item.id, startY: pt.y, startFontSize: resolveTextFontSize(item) }
  svgRef.value?.setPointerCapture?.(event.pointerId)
}

function editPlacedText(item: Extract<AnnotationItem, { kind: 'text' }>, event: MouseEvent) {
  event.preventDefault()
  event.stopPropagation()
  moveState = null
  resizeState = null
  selectItemAndSyncControls(item)
  pendingText.value = {
    id: item.id,
    x: item.x,
    y: item.y,
    value: item.text,
    openedAt: Date.now(),
  }
  nextTick(() => {
    requestAnimationFrame(() => {
      textInputRef.value?.focus()
      textInputRef.value?.select()
    })
  })
}

function handlePointerDown(event: PointerEvent) {
  if (event.button !== 0) return
  if (pendingText.value) {
    commitPendingText()
    return
  }
  const pt = pointerToImageCoords(event)
  if (!pt) return

  if (activeTool.value === 'step') {
    const id = nextId()
    annotations.value = [
      ...annotations.value,
      {
        id,
        kind: 'step',
        color: activeColor.value,
        size: activeStrokeSize.value,
        x: pt.x,
        y: pt.y,
        number: nextStepBadge.value,
      },
    ]
    selectedId.value = id
    redoStack.value = []
    return
  }

  if (activeTool.value === 'text') {
    event.preventDefault()
    event.stopPropagation()
    if (selectedId.value) {
      selectedId.value = null
      return
    }
    ;(event.currentTarget as Element | null)?.setPointerCapture?.(event.pointerId)
    dragOrigin = pt
    draftTextBox.value = { x: pt.x, y: pt.y, w: 0, h: 0 }
    return
  }

  selectedId.value = null
  ;(event.currentTarget as Element | null)?.setPointerCapture?.(event.pointerId)
  dragOrigin = pt

  if (activeTool.value === 'pen' || activeTool.value === 'highlighter') {
    draftItem.value = {
      id: nextId(),
      kind: activeTool.value,
      color: activeColor.value,
      size: activeStrokeSize.value,
      points: [[pt.x, pt.y, event.pressure || 0.5]],
    }
  }
  else if (activeTool.value === 'line' || activeTool.value === 'arrow') {
    draftItem.value = {
      id: nextId(),
      kind: activeTool.value,
      color: activeColor.value,
      size: activeStrokeSize.value,
      x1: pt.x,
      y1: pt.y,
      x2: pt.x,
      y2: pt.y,
    }
  }
  else if (activeTool.value === 'rect') {
    draftItem.value = {
      id: nextId(),
      kind: 'rect',
      color: activeColor.value,
      size: activeStrokeSize.value,
      x: pt.x,
      y: pt.y,
      w: 0,
      h: 0,
    }
  }
  else if (activeTool.value === 'pixelate') {
    draftItem.value = {
      id: nextId(),
      kind: 'pixelate',
      x: pt.x,
      y: pt.y,
      w: 0,
      h: 0,
      blockSize: Math.max(10, Math.round(Math.min(naturalWidth.value, naturalHeight.value) / 48)),
    }
  }
  else if (activeTool.value === 'crop') {
    draftCrop.value = { x: pt.x, y: pt.y, w: 0, h: 0 }
  }
}

function handlePointerMove(event: PointerEvent) {
  const pt = pointerToImageCoords(event)
  if (!pt) return

  if (resizeState) {
    const rs = resizeState
    if (rs.kind === 'rect') {
      const next = event.shiftKey
        ? constrainRectToSquare(rs.anchorX, rs.anchorY, pt.x, pt.y)
        : normalizeRect(rs.anchorX, rs.anchorY, pt.x, pt.y)
      annotations.value = annotations.value.map(item =>
        item.id === rs.id && (item.kind === 'rect' || item.kind === 'pixelate')
          ? { ...item, x: next.x, y: next.y, w: Math.max(8, next.w), h: Math.max(8, next.h) }
          : item,
      )
    }
    else if (rs.kind === 'line') {
      annotations.value = annotations.value.map((item) => {
        if (item.id !== rs.id || (item.kind !== 'line' && item.kind !== 'arrow')) return item
        if (rs.endpoint === 'start') {
          if (event.shiftKey) {
            const snapped = constrainLineToAngle(item.x2, item.y2, pt.x, pt.y)
            return { ...item, x1: snapped.x2, y1: snapped.y2 }
          }
          return { ...item, x1: pt.x, y1: pt.y }
        }
        if (event.shiftKey) {
          const snapped = constrainLineToAngle(item.x1, item.y1, pt.x, pt.y)
          return { ...item, x2: snapped.x2, y2: snapped.y2 }
        }
        return { ...item, x2: pt.x, y2: pt.y }
      })
    }
    else if (rs.kind === 'step') {
      const dist = Math.hypot(pt.x - rs.centerX, pt.y - rs.centerY)
      const nextSize = Math.max(4, Math.min(28, Math.round(dist / 2.8)))
      activeStrokeSize.value = nextSize
      annotations.value = annotations.value.map(item =>
        item.id === rs.id && item.kind === 'step'
          ? { ...item, size: nextSize }
          : item,
      )
    }
    else if (rs.kind === 'text') {
      const nextSize = clampTextFontSize(rs.startFontSize + (pt.y - rs.startY) * 0.65)
      activeTextSize.value = nextSize
      annotations.value = annotations.value.map(item =>
        item.id === rs.id && item.kind === 'text'
          ? { ...item, fontSize: nextSize }
          : item,
      )
    }
    return
  }

  if (moveState) {
    const dx = pt.x - moveState.startX
    const dy = pt.y - moveState.startY
    const snap = moveState.snapshot
    const targetId = moveState.id
    annotations.value = annotations.value.map((item) => {
      if (item.id !== targetId) return item
      if ((snap.kind === 'rect' || snap.kind === 'pixelate') && item.kind === snap.kind) {
        return {
          ...item,
          x: Math.max(0, Math.min(naturalWidth.value - snap.w, snap.x + dx)),
          y: Math.max(0, Math.min(naturalHeight.value - snap.h, snap.y + dy)),
        }
      }
      if ((snap.kind === 'line' || snap.kind === 'arrow') && item.kind === snap.kind) {
        return {
          ...item,
          x1: Math.max(0, Math.min(naturalWidth.value, snap.x1 + dx)),
          y1: Math.max(0, Math.min(naturalHeight.value, snap.y1 + dy)),
          x2: Math.max(0, Math.min(naturalWidth.value, snap.x2 + dx)),
          y2: Math.max(0, Math.min(naturalHeight.value, snap.y2 + dy)),
        }
      }
      if ((snap.kind === 'step' || snap.kind === 'text') && item.kind === snap.kind) {
        return {
          ...item,
          x: Math.max(0, Math.min(naturalWidth.value - 8, snap.x + dx)),
          y: Math.max(0, Math.min(naturalHeight.value - 8, snap.y + dy)),
        }
      }
      return item
    })
    return
  }

  if (!dragOrigin) return

  if (activeTool.value === 'text' && draftTextBox.value) {
    draftTextBox.value = normalizeRect(dragOrigin.x, dragOrigin.y, pt.x, pt.y)
    if (draftTextBox.value.h >= 12) {
      activeTextSize.value = clampTextFontSize(draftTextBox.value.h * 0.78)
    }
    return
  }

  if (activeTool.value === 'crop' && draftCrop.value) {
    draftCrop.value = normalizeRect(dragOrigin.x, dragOrigin.y, pt.x, pt.y)
    return
  }

  const draft = draftItem.value
  if (!draft) return

  if (draft.kind === 'pen' || draft.kind === 'highlighter') {
    draft.points = [...draft.points, [pt.x, pt.y, event.pressure || 0.5]]
  }
  else if (draft.kind === 'line' || draft.kind === 'arrow') {
    if (event.shiftKey) {
      const snapped = constrainLineToAngle(draft.x1, draft.y1, pt.x, pt.y)
      draft.x2 = snapped.x2
      draft.y2 = snapped.y2
    }
    else {
      draft.x2 = pt.x
      draft.y2 = pt.y
    }
  }
  else if (draft.kind === 'rect' || draft.kind === 'pixelate') {
    const r = event.shiftKey && draft.kind === 'rect'
      ? constrainRectToSquare(dragOrigin.x, dragOrigin.y, pt.x, pt.y)
      : normalizeRect(dragOrigin.x, dragOrigin.y, pt.x, pt.y)
    draft.x = r.x
    draft.y = r.y
    draft.w = r.w
    draft.h = r.h
  }
}

function handlePointerUp() {
  if (resizeState) {
    resizeState = null
    return
  }

  if (moveState) {
    moveState = null
    return
  }

  if (!dragOrigin) return
  const origin = dragOrigin
  dragOrigin = null

  if (activeTool.value === 'text' && draftTextBox.value) {
    const box = draftTextBox.value
    draftTextBox.value = null
    const placeX = box.w >= 10 || box.h >= 10 ? box.x : origin.x
    const placeY = box.w >= 10 || box.h >= 10 ? box.y : origin.y
    if (box.h >= 12) {
      activeTextSize.value = clampTextFontSize(box.h * 0.78)
    }
    pendingText.value = {
      id: null,
      x: placeX,
      y: placeY,
      value: '',
      initialWidth: box.w >= 10 ? box.w : undefined,
      openedAt: Date.now(),
    }
    nextTick(() => {
      requestAnimationFrame(() => {
        textInputRef.value?.focus()
      })
    })
    return
  }

  if (activeTool.value === 'crop' && draftCrop.value) {
    const clamped = clampCropRect(draftCrop.value, naturalWidth.value, naturalHeight.value)
    activeCrop.value = clamped
    draftCrop.value = null
    return
  }

  const draft = draftItem.value
  draftItem.value = null
  if (!draft) return

  if ((draft.kind === 'rect' || draft.kind === 'pixelate') && (draft.w < 4 || draft.h < 4)) {
    return
  }
  if ((draft.kind === 'line' || draft.kind === 'arrow') && Math.hypot(draft.x2 - draft.x1, draft.y2 - draft.y1) < 4) {
    return
  }

  annotations.value = [...annotations.value, draft]
  if (draft.kind !== 'pen' && draft.kind !== 'highlighter') {
    selectedId.value = draft.id
  }
  redoStack.value = []
}

function handleTextBlur() {
  const current = pendingText.value
  if (!current) return
  if (Date.now() - current.openedAt < 180) {
    requestAnimationFrame(() => textInputRef.value?.focus())
    return
  }
  commitPendingText()
}

function commitPendingText() {
  const current = pendingText.value
  pendingText.value = null
  if (!current) return
  const trimmed = current.value.trim()
  if (current.id) {
    if (!trimmed) {
      annotations.value = annotations.value.filter(item => item.id !== current.id)
      if (selectedId.value === current.id) selectedId.value = null
    }
    else {
      annotations.value = annotations.value.map(item =>
        item.id === current.id && item.kind === 'text'
          ? {
              ...item,
              text: trimmed,
              color: activeColor.value,
              fontSize: activeTextSize.value,
              textStyle: activeTextStyle.value,
            }
          : item,
      )
      selectedId.value = current.id
    }
    return
  }
  if (!trimmed) return
  const id = nextId()
  annotations.value = [
    ...annotations.value,
    {
      id,
      kind: 'text',
      color: activeColor.value,
      size: activeStrokeSize.value,
      fontSize: activeTextSize.value,
      textStyle: activeTextStyle.value,
      x: current.x,
      y: current.y,
      text: trimmed,
    },
  ]
  selectedId.value = id
  redoStack.value = []
}

function deleteSelectedItem() {
  if (!selectedId.value) return
  const target = annotations.value.find(item => item.id === selectedId.value)
  if (!target) return
  annotations.value = annotations.value.filter(item => item.id !== selectedId.value)
  redoStack.value = [...redoStack.value, target]
  selectedId.value = null
}

function duplicateSelectedItem() {
  const target = selectedItem.value
  if (!target || target.kind === 'pen' || target.kind === 'highlighter') return
  const offset = 18
  const id = nextId()
  let copy: AnnotationItem
  if (target.kind === 'rect' || target.kind === 'pixelate') {
    copy = {
      ...target,
      id,
      x: Math.min(Math.max(0, naturalWidth.value - target.w), target.x + offset),
      y: Math.min(Math.max(0, naturalHeight.value - target.h), target.y + offset),
    }
  }
  else if (target.kind === 'line' || target.kind === 'arrow') {
    copy = {
      ...target,
      id,
      x1: Math.min(naturalWidth.value, target.x1 + offset),
      y1: Math.min(naturalHeight.value, target.y1 + offset),
      x2: Math.min(naturalWidth.value, target.x2 + offset),
      y2: Math.min(naturalHeight.value, target.y2 + offset),
    }
  }
  else if (target.kind === 'step') {
    copy = {
      ...target,
      id,
      x: Math.min(naturalWidth.value - 12, target.x + offset),
      y: Math.min(naturalHeight.value - 12, target.y + offset),
      number: nextStepBadge.value,
    }
  }
  else if (target.kind === 'text') {
    copy = {
      ...target,
      id,
      x: Math.min(naturalWidth.value - 24, target.x + offset),
      y: Math.min(naturalHeight.value - 24, target.y + offset),
    }
  }
  else {
    return
  }
  annotations.value = [...annotations.value, copy]
  selectedId.value = id
  redoStack.value = []
}

function undo() {
  if (annotations.value.length > 0) {
    const last = annotations.value[annotations.value.length - 1]!
    annotations.value = annotations.value.slice(0, -1)
    if (selectedId.value === last.id) selectedId.value = null
    redoStack.value = [...redoStack.value, last]
  }
  else if (activeCrop.value) {
    activeCrop.value = null
  }
}

function redo() {
  if (redoStack.value.length === 0) return
  const next = redoStack.value[redoStack.value.length - 1]!
  redoStack.value = redoStack.value.slice(0, -1)
  annotations.value = [...annotations.value, next]
}

function clearAll() {
  annotations.value = []
  redoStack.value = []
  activeCrop.value = null
  draftCrop.value = null
  draftTextBox.value = null
  pendingText.value = null
  selectedId.value = null
}

function svgStrokePath(item: Extract<AnnotationItem, { kind: 'pen' | 'highlighter' }>): string {
  if (!getStrokeFn || item.points.length === 0) return ''
  const isHighlight = item.kind === 'highlighter'
  const outline = getStrokeFn(item.points, {
    size: isHighlight ? item.size * 3.4 : item.size * 1.4,
    thinning: isHighlight ? 0.05 : 0.45,
    smoothing: 0.55,
    streamline: 0.5,
  })
  return strokePointsToSvgPath(outline)
}

function arrowHeadPoints(item: Extract<AnnotationItem, { kind: 'line' | 'arrow' }>): string {
  return computeArrowHead(item.x1, item.y1, item.x2, item.y2, item.size)
    .map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`)
    .join(' ')
}

function arrowLineEnd(item: Extract<AnnotationItem, { kind: 'line' | 'arrow' }>): { x2: number, y2: number } {
  const angle = Math.atan2(item.y2 - item.y1, item.x2 - item.x1)
  const shorten = Math.max(8, item.size * 1.8)
  return {
    x2: item.x2 - shorten * Math.cos(angle),
    y2: item.y2 - shorten * Math.sin(angle),
  }
}

const visibleItems = computed(() =>
  draftItem.value ? [...annotations.value, draftItem.value] : annotations.value,
)

watch(
  visibleItems,
  () => {
    nextTick(() => redrawLivePixelatePreview())
  },
  { deep: true },
)

const displayCrop = computed(() => draftCrop.value ?? activeCrop.value)

function handleKeydown(event: KeyboardEvent) {
  if (!props.open) return
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    if (pendingText.value) {
      pendingText.value = null
      return
    }
    if (backdropPopoverOpen.value) {
      backdropPopoverOpen.value = false
      return
    }
    requestClose()
    return
  }
  if (pendingText.value) return

  const keyLower = event.key.toLowerCase()
  if ((event.ctrlKey || event.metaKey) && keyLower === 'z') {
    event.preventDefault()
    if (event.shiftKey) redo()
    else undo()
    return
  }
  if ((event.ctrlKey || event.metaKey) && keyLower === 'd' && selectedId.value) {
    event.preventDefault()
    event.stopPropagation()
    duplicateSelectedItem()
    return
  }
  if ((event.ctrlKey || event.metaKey) && (event.key === '=' || event.key === '+')) {
    event.preventDefault()
    setZoom(zoom.value + ZOOM_STEP)
    return
  }
  if ((event.ctrlKey || event.metaKey) && event.key === '-') {
    event.preventDefault()
    setZoom(zoom.value - ZOOM_STEP)
    return
  }
  if ((event.ctrlKey || event.metaKey) && event.key === '0') {
    event.preventDefault()
    setZoom(1)
    return
  }
  if ((event.key === 'Delete' || event.key === 'Backspace') && selectedId.value) {
    event.preventDefault()
    deleteSelectedItem()
    return
  }
  if (!event.ctrlKey && !event.metaKey && !event.altKey) {
    if (keyLower === 'b') {
      event.preventDefault()
      backdropPopoverOpen.value = !backdropPopoverOpen.value
      return
    }
    const matchedTool = TOOL_BY_KEY.get(keyLower)
    if (matchedTool) {
      event.preventDefault()
      activeTool.value = matchedTool
    }
  }
}

onMounted(() => window.addEventListener('keydown', handleKeydown, true))
onBeforeUnmount(() => window.removeEventListener('keydown', handleKeydown, true))

async function exportAndSave(mode: 'save' | 'copy-paste') {
  if (!props.clip || !imageElRef.value || saving.value) return
  if (pendingText.value) commitPendingText()
  saving.value = true
  try {
    await ensureFreehandLoaded()
    if (!getStrokeFn) throw new Error('Freehand engine not loaded')
    const rendered = await renderAnnotatedPng(
      imageElRef.value,
      annotations.value,
      activeCrop.value,
      getStrokeFn,
      backdrop.value,
    )
    const updated = await bridge.saveAnnotatedImage({
      clipId: props.clip.id,
      pngBytes: rendered.bytes,
      width: rendered.width,
      height: rendered.height,
      copyToClipboard: mode === 'copy-paste',
      pasteAfter: mode === 'copy-paste',
    })
    emit('saved', updated)
    toast.add({
      title: mode === 'copy-paste' ? 'Annotated image copied' : 'Annotated image saved',
    })
    requestClose()
  }
  catch (err) {
    toast.add({
      title: 'Could not save image',
      description: formatUserError(err, 'Try exporting again.'),
      color: 'error',
    })
  }
  finally {
    saving.value = false
  }
}
</script>

<template>
  <UModal
    v-model:open="modalOpen"
    title="Annotate image"
    description="Draw callouts, step numbers, pixelate redactions, backdrops, or crop before pasting."
    :fullscreen="true"
    :transition="false"
    :ui="{
      overlay: 'bg-[var(--tote-surface)]',
      content: 'inset-0 w-screen h-screen max-w-none max-h-none overflow-hidden rounded-none border-0 p-0 bg-[var(--tote-surface)] shadow-none ring-0 translate-x-0 translate-y-0',
    }"
  >
    <template #content>
      <div
        class="flex h-full w-full flex-col overflow-hidden bg-[var(--tote-surface)] text-[var(--tote-text)] transition-[opacity,transform] duration-150 ease-[var(--tote-ease)]"
        :class="stageReady ? 'scale-100 opacity-100' : 'scale-[0.985] opacity-0'"
      >
        <!-- Single slim toolbar -->
        <div class="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--tote-border)] bg-[var(--tote-surface)] px-3 py-2">
          <div class="flex items-center gap-1.5">
            <UButton
              size="xs"
              color="neutral"
              variant="ghost"
              @click="requestClose()"
            >
              Done
              <template #trailing>
                <UKbd value="Esc" size="sm" />
              </template>
            </UButton>
          </div>

          <!-- Center tool strip -->
          <div class="flex flex-wrap items-center gap-1 rounded-md border border-[var(--tote-border)] bg-[var(--tote-bg)] p-1">
            <UTooltip v-for="tool in TOOLS" :key="tool.id" :text="tool.label">
              <UButton
                size="xs"
                :color="activeTool === tool.id ? 'primary' : 'neutral'"
                :variant="activeTool === tool.id ? 'soft' : 'ghost'"
                :icon="tool.icon"
                :aria-label="tool.label"
                :aria-pressed="activeTool === tool.id"
                @click="activeTool = tool.id"
              >
                <span v-if="tool.id === 'step'" class="tote-meta-mono font-mono text-[11px] tabular-nums">
                  {{ nextStepBadge }}
                </span>
              </UButton>
            </UTooltip>

            <div class="mx-0.5 h-4 w-px bg-[var(--tote-border)]" />

            <!-- Backdrop popover (Ambient Blur, Gradients, Solid Color, Padding, Corners, Shadow) -->
            <UPopover v-model:open="backdropPopoverOpen" :content="{ align: 'center', sideOffset: 6 }">
              <UTooltip text="Backdrop (B)">
                <UButton
                  size="xs"
                  :color="hasBackdrop ? 'primary' : 'neutral'"
                  :variant="hasBackdrop ? 'soft' : 'ghost'"
                  icon="i-lucide-frame"
                  :aria-pressed="hasBackdrop"
                  aria-label="Screenshot backdrop"
                />
              </UTooltip>

              <template #content>
                <div class="flex w-[248px] flex-col gap-3 p-3 text-xs">
                  <div class="flex items-center justify-between">
                    <span class="font-semibold text-[var(--tote-text)]">Backdrop</span>
                    <button
                      v-if="hasBackdrop"
                      type="button"
                      class="cursor-pointer text-[11px] text-[var(--tote-text-muted)] hover:text-[var(--tote-text)]"
                      @click="backdrop.kind = 'none'"
                    >
                      Remove
                    </button>
                  </div>

                  <!-- Quick mode row: None / Ambient Blur / Solid -->
                  <div class="grid grid-cols-3 gap-1">
                    <UButton
                      size="xs"
                      :color="backdrop.kind === 'none' ? 'primary' : 'neutral'"
                      :variant="backdrop.kind === 'none' ? 'soft' : 'outline'"
                      class="justify-center"
                      @click="backdrop.kind = 'none'"
                    >
                      None
                    </UButton>
                    <UButton
                      size="xs"
                      :color="backdrop.kind === 'blur' ? 'primary' : 'neutral'"
                      :variant="backdrop.kind === 'blur' ? 'soft' : 'outline'"
                      class="justify-center"
                      @click="backdrop.kind = 'blur'"
                    >
                      Blur
                    </UButton>
                    <UButton
                      size="xs"
                      :color="backdrop.kind === 'solid' ? 'primary' : 'neutral'"
                      :variant="backdrop.kind === 'solid' ? 'soft' : 'outline'"
                      class="justify-center"
                      @click="backdrop.kind = 'solid'"
                    >
                      Solid
                    </UButton>
                  </div>

                  <!-- Curated soft gradients -->
                  <div class="flex flex-col gap-1.5">
                    <span class="text-[11px] text-[var(--tote-text-muted)]">Gradients</span>
                    <div class="grid grid-cols-6 gap-1.5">
                      <UTooltip v-for="grad in BACKDROP_GRADIENTS" :key="grad.id" :text="grad.label">
                        <button
                          type="button"
                          class="h-7 w-full cursor-pointer rounded-sm border transition-transform hover:scale-105"
                          :class="backdrop.kind === 'gradient' && backdrop.gradientId === grad.id
                            ? 'border-[var(--tote-accent)] ring-1 ring-[var(--tote-accent)]'
                            : 'border-[var(--tote-border-strong)]'"
                          :style="{ background: grad.css }"
                          :aria-label="grad.label"
                          @click="backdrop.kind = 'gradient'; backdrop.gradientId = grad.id"
                        />
                      </UTooltip>
                    </div>
                  </div>

                  <!-- Solid color picker -->
                  <div v-if="backdrop.kind === 'solid'" class="pt-0.5">
                    <UColorPicker v-model="backdrop.solidColor" format="hex" size="xs" :throttle="30" />
                  </div>

                  <!-- Padding / Corners / Shadow -->
                  <template v-if="hasBackdrop">
                    <div class="flex items-center justify-between gap-2 border-t border-[var(--tote-border)] pt-2">
                      <span class="text-[11px] text-[var(--tote-text-muted)]">Padding</span>
                      <div class="flex items-center gap-0.5">
                        <UButton
                          v-for="p in BACKDROP_PADDINGS"
                          :key="p.value"
                          size="xs"
                          :color="backdrop.padding === p.value ? 'primary' : 'neutral'"
                          :variant="backdrop.padding === p.value ? 'soft' : 'ghost'"
                          class="tote-meta-mono px-1.5 font-mono text-[11px]"
                          @click="backdrop.padding = p.value"
                        >
                          {{ p.label }}
                        </UButton>
                      </div>
                    </div>

                    <div class="flex items-center justify-between gap-2">
                      <span class="text-[11px] text-[var(--tote-text-muted)]">Corners</span>
                      <div class="flex items-center gap-0.5">
                        <UButton
                          v-for="r in BACKDROP_RADII"
                          :key="r.value"
                          size="xs"
                          :color="backdrop.radius === r.value ? 'primary' : 'neutral'"
                          :variant="backdrop.radius === r.value ? 'soft' : 'ghost'"
                          class="px-1.5 text-[11px]"
                          @click="backdrop.radius = r.value"
                        >
                          {{ r.label }}
                        </UButton>
                      </div>
                    </div>

                    <div class="flex items-center justify-between gap-2">
                      <span class="text-[11px] text-[var(--tote-text-muted)]">Shadow</span>
                      <div class="flex items-center gap-0.5">
                        <UButton
                          v-for="s in BACKDROP_SHADOWS"
                          :key="s.value"
                          size="xs"
                          :color="backdrop.shadow === s.value ? 'primary' : 'neutral'"
                          :variant="backdrop.shadow === s.value ? 'soft' : 'ghost'"
                          class="px-1.5 text-[11px]"
                          @click="backdrop.shadow = s.value"
                        >
                          {{ s.label }}
                        </UButton>
                      </div>
                    </div>
                  </template>
                </div>
              </template>
            </UPopover>

            <!-- Tool color picker popover -->
            <UPopover :content="{ align: 'center', sideOffset: 6 }">
              <UTooltip text="Tool color">
                <button
                  type="button"
                  class="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-sm border border-[var(--tote-border-strong)] p-0.5 transition-opacity hover:opacity-90"
                  aria-label="Pick tool color"
                >
                  <span
                    class="block h-full w-full rounded-[2px] border border-black/15"
                    :style="{ backgroundColor: activeColor }"
                  />
                </button>
              </UTooltip>

              <template #content>
                <div class="flex flex-col gap-2.5 p-2.5">
                  <div class="flex items-center gap-1.5">
                    <button
                      v-for="preset in EDITOR_COLOR_PRESETS"
                      :key="preset"
                      type="button"
                      class="h-5 w-5 cursor-pointer rounded-xs border transition-transform hover:scale-105"
                      :class="activeColor.toLowerCase() === preset ? 'border-[var(--tote-accent)] ring-1 ring-[var(--tote-accent)]' : 'border-[var(--tote-border-strong)]'"
                      :style="{ backgroundColor: preset }"
                      :aria-label="`Color ${preset}`"
                      @click="activeColor = preset"
                    />
                  </div>
                  <UColorPicker v-model="activeColor" format="hex" size="xs" :throttle="30" />
                </div>
              </template>
            </UPopover>

            <!-- Text font size + style controls (when Text tool or a text label is active) -->
            <div v-if="showTextSizeControls" class="flex items-center gap-0.5">
              <UTooltip text="Smaller text">
                <UButton
                  size="xs"
                  color="neutral"
                  variant="ghost"
                  icon="i-lucide-minus"
                  :disabled="activeTextSize <= MIN_TEXT_FONT_SIZE"
                  aria-label="Decrease text size"
                  @click="setActiveTextSize(activeTextSize - 4)"
                />
              </UTooltip>
              <span class="tote-meta-mono min-w-[34px] text-center font-mono text-[11px] tabular-nums text-[var(--tote-text)]">
                {{ activeTextSize }}px
              </span>
              <UTooltip text="Larger text">
                <UButton
                  size="xs"
                  color="neutral"
                  variant="ghost"
                  icon="i-lucide-plus"
                  :disabled="activeTextSize >= MAX_TEXT_FONT_SIZE"
                  aria-label="Increase text size"
                  @click="setActiveTextSize(activeTextSize + 4)"
                />
              </UTooltip>
              <div class="mx-0.5 h-3.5 w-px bg-[var(--tote-border)]" />
              <UButton
                v-for="style in EDITOR_TEXT_STYLES"
                :key="style.id"
                size="xs"
                :color="activeTextStyle === style.id ? 'primary' : 'neutral'"
                :variant="activeTextStyle === style.id ? 'soft' : 'ghost'"
                class="px-1.5 text-[11px]"
                :style="{ fontFamily: style.fontFamily }"
                @click="setActiveTextStyle(style.id)"
              >
                {{ style.label }}
              </UButton>
            </div>

            <!-- Stroke size S / M / L -->
            <div v-else class="flex items-center gap-0.5">
              <UButton
                v-for="sz in EDITOR_STROKE_SIZES"
                :key="sz.id"
                size="xs"
                :color="activeStrokeSize === sz.value ? 'primary' : 'neutral'"
                :variant="activeStrokeSize === sz.value ? 'soft' : 'ghost'"
                class="tote-meta-mono px-1.5 font-mono text-[11px]"
                @click="setActiveStrokeSize(sz.value)"
              >
                {{ sz.label }}
              </UButton>
            </div>

            <UTooltip v-if="selectedItem" text="Delete selected (Del)">
              <UButton
                size="xs"
                color="neutral"
                variant="ghost"
                icon="i-lucide-x"
                aria-label="Delete selected annotation"
                @click="deleteSelectedItem()"
              />
            </UTooltip>

            <div class="mx-0.5 h-4 w-px bg-[var(--tote-border)]" />

            <UTooltip text="Undo (Ctrl+Z)">
              <UButton
                size="xs"
                color="neutral"
                variant="ghost"
                icon="i-lucide-undo-2"
                :disabled="!canUndo"
                aria-label="Undo"
                @click="undo()"
              />
            </UTooltip>
            <UTooltip text="Redo (Ctrl+Shift+Z)">
              <UButton
                size="xs"
                color="neutral"
                variant="ghost"
                icon="i-lucide-redo-2"
                :disabled="!canRedo"
                aria-label="Redo"
                @click="redo()"
              />
            </UTooltip>
            <UTooltip v-if="canUndo" text="Clear annotations">
              <UButton
                size="xs"
                color="neutral"
                variant="ghost"
                icon="i-lucide-trash-2"
                aria-label="Clear annotations"
                @click="clearAll()"
              />
            </UTooltip>
          </div>

          <!-- Right save/copy actions -->
          <div class="flex items-center gap-1.5">
            <UButton
              size="xs"
              color="neutral"
              variant="soft"
              :loading="saving"
              :disabled="saving || !imageObjUrl"
              @click="void exportAndSave('save')"
            >
              Save
            </UButton>
            <UButton
              size="xs"
              color="primary"
              variant="solid"
              icon="i-lucide-clipboard-check"
              :loading="saving"
              :disabled="saving || !imageObjUrl"
              @click="void exportAndSave('copy-paste')"
            >
              Copy &amp; Paste
            </UButton>
          </div>
        </div>

        <!-- Stage -->
        <div
          class="relative flex min-h-0 flex-1 items-center justify-center overflow-auto bg-[var(--tote-bg)] p-4"
          @wheel="handleStageWheel"
        >
          <div v-if="loadingImage" class="text-xs text-[var(--tote-text-muted)]">
            Loading image...
          </div>

          <div
            v-else-if="imageObjUrl"
            class="relative inline-flex shrink-0 items-center justify-center overflow-hidden rounded-md transition-[padding] duration-150"
            :style="backdropOuterStyle"
          >
            <!-- Ambient blur backdrop image layer -->
            <img
              v-if="backdrop.kind === 'blur'"
              :src="imageObjUrl"
              alt=""
              aria-hidden="true"
              draggable="false"
              class="pointer-events-none absolute -inset-8 h-[calc(100%+4rem)] w-[calc(100%+4rem)] scale-110 object-cover blur-2xl saturate-125 brightness-90"
            >

            <div
              class="relative inline-block shrink-0 select-none overflow-hidden bg-[var(--tote-surface-subtle)]"
              :class="hasBackdrop ? '' : 'rounded-sm border border-[var(--tote-border-strong)]'"
              :style="[
                backdropFrameStyle,
                zoom !== 1 && naturalWidth > 0 ? { width: `${Math.round(naturalWidth * zoom)}px` } : undefined,
              ]"
            >
              <img
                ref="imageElRef"
                :src="imageObjUrl"
                alt="Annotate target"
                draggable="false"
                class="block object-contain"
                :class="zoom === 1 ? (hasBackdrop ? 'max-h-[calc(100vh-220px)] max-w-full' : 'max-h-[calc(100vh-120px)] max-w-full') : 'h-auto w-full'"
                @load="handleImageLoaded"
              >

            <!-- Live mosaic pixelate layer -->
            <canvas
              ref="pixelateCanvasRef"
              class="pointer-events-none absolute inset-0 h-full w-full"
            />

            <svg
              v-if="naturalWidth > 0 && naturalHeight > 0"
              ref="svgRef"
              :viewBox="`0 0 ${naturalWidth} ${naturalHeight}`"
              class="absolute inset-0 h-full w-full touch-none"
              :class="activeTool === 'text' ? 'cursor-text' : 'cursor-crosshair'"
              @pointerdown="handlePointerDown"
              @pointermove="handlePointerMove"
              @pointerup="handlePointerUp"
            >
              <defs>
                <pattern
                  id="tote-pixelate-preview"
                  width="14"
                  height="14"
                  patternUnits="userSpaceOnUse"
                >
                  <rect width="7" height="7" fill="rgba(18, 21, 20, 0.72)" />
                  <rect x="7" width="7" height="7" fill="rgba(238, 241, 239, 0.72)" />
                  <rect y="7" width="7" height="7" fill="rgba(238, 241, 239, 0.72)" />
                  <rect x="7" y="7" width="7" height="7" fill="rgba(18, 21, 20, 0.72)" />
                </pattern>
                <mask v-if="displayCrop" id="tote-crop-mask">
                  <rect x="0" y="0" :width="naturalWidth" :height="naturalHeight" fill="white" />
                  <rect :x="displayCrop.x" :y="displayCrop.y" :width="displayCrop.w" :height="displayCrop.h" fill="black" />
                </mask>
              </defs>

              <!-- Annotations -->
              <template v-for="item in visibleItems" :key="item.id">
                <!-- Pixelate redaction box (live mosaic rendered on canvas behind; movable + 4-corner resizable) -->
                <g
                  v-if="item.kind === 'pixelate'"
                  :class="canSelectExistingShapes() ? 'cursor-move' : ''"
                  @pointerdown="handleShapePointerDown(item, $event)"
                >
                  <rect
                    :x="item.x"
                    :y="item.y"
                    :width="item.w"
                    :height="item.h"
                    fill="transparent"
                    :stroke="selectedId === item.id ? '#4c9a7c' : 'rgba(255,255,255,0.45)'"
                    :stroke-width="selectedId === item.id ? 2 : 1.25"
                    stroke-dasharray="4 3"
                  />
                  <template v-if="selectedId === item.id">
                    <rect :x="item.x - 5" :y="item.y - 5" width="10" height="10" rx="2" fill="#ffffff" stroke="#295244" stroke-width="2" class="cursor-nwse-resize" @pointerdown="handleRectResizeDown(item, 'nw', $event)" />
                    <rect :x="item.x + item.w - 5" :y="item.y - 5" width="10" height="10" rx="2" fill="#ffffff" stroke="#295244" stroke-width="2" class="cursor-nesw-resize" @pointerdown="handleRectResizeDown(item, 'ne', $event)" />
                    <rect :x="item.x - 5" :y="item.y + item.h - 5" width="10" height="10" rx="2" fill="#ffffff" stroke="#295244" stroke-width="2" class="cursor-nesw-resize" @pointerdown="handleRectResizeDown(item, 'sw', $event)" />
                    <rect :x="item.x + item.w - 5" :y="item.y + item.h - 5" width="10" height="10" rx="2" fill="#ffffff" stroke="#295244" stroke-width="2" class="cursor-nwse-resize" @pointerdown="handleRectResizeDown(item, 'se', $event)" />
                  </template>
                </g>

                <!-- Freehand pen / highlighter (non-movable) -->
                <path
                  v-else-if="item.kind === 'pen' || item.kind === 'highlighter'"
                  :d="svgStrokePath(item)"
                  :fill="item.color"
                  :fill-opacity="item.kind === 'highlighter' ? 0.38 : 1"
                  pointer-events="none"
                />

                <!-- Rectangle (movable + 4-corner resizable) -->
                <g
                  v-else-if="item.kind === 'rect'"
                  :class="canSelectExistingShapes() ? 'cursor-move' : ''"
                  @pointerdown="handleShapePointerDown(item, $event)"
                >
                  <!-- Generous transparent stroke hit target for easy dragging -->
                  <rect
                    :x="item.x"
                    :y="item.y"
                    :width="item.w"
                    :height="item.h"
                    fill="transparent"
                    stroke="transparent"
                    :stroke-width="Math.max(14, item.size + 8)"
                  />
                  <rect
                    :x="item.x"
                    :y="item.y"
                    :width="item.w"
                    :height="item.h"
                    fill="none"
                    :stroke="item.color"
                    :stroke-width="item.size"
                    stroke-linejoin="round"
                  />
                  <template v-if="selectedId === item.id">
                    <rect :x="item.x - 5" :y="item.y - 5" width="10" height="10" rx="2" fill="#ffffff" stroke="#295244" stroke-width="2" class="cursor-nwse-resize" @pointerdown="handleRectResizeDown(item, 'nw', $event)" />
                    <rect :x="item.x + item.w - 5" :y="item.y - 5" width="10" height="10" rx="2" fill="#ffffff" stroke="#295244" stroke-width="2" class="cursor-nesw-resize" @pointerdown="handleRectResizeDown(item, 'ne', $event)" />
                    <rect :x="item.x - 5" :y="item.y + item.h - 5" width="10" height="10" rx="2" fill="#ffffff" stroke="#295244" stroke-width="2" class="cursor-nesw-resize" @pointerdown="handleRectResizeDown(item, 'sw', $event)" />
                    <rect :x="item.x + item.w - 5" :y="item.y + item.h - 5" width="10" height="10" rx="2" fill="#ffffff" stroke="#295244" stroke-width="2" class="cursor-nwse-resize" @pointerdown="handleRectResizeDown(item, 'se', $event)" />
                  </template>
                </g>

                <!-- Line (movable + 2 endpoint handles) -->
                <g
                  v-else-if="item.kind === 'line'"
                  :class="canSelectExistingShapes() ? 'cursor-move' : ''"
                  @pointerdown="handleShapePointerDown(item, $event)"
                >
                  <line
                    :x1="item.x1"
                    :y1="item.y1"
                    :x2="item.x2"
                    :y2="item.y2"
                    stroke="transparent"
                    :stroke-width="Math.max(16, item.size + 10)"
                    stroke-linecap="round"
                  />
                  <line
                    :x1="item.x1"
                    :y1="item.y1"
                    :x2="item.x2"
                    :y2="item.y2"
                    :stroke="item.color"
                    :stroke-width="item.size"
                    stroke-linecap="round"
                  />
                  <template v-if="selectedId === item.id">
                    <rect :x="item.x1 - 5" :y="item.y1 - 5" width="10" height="10" rx="2" fill="#ffffff" stroke="#295244" stroke-width="2" class="cursor-grab" @pointerdown="handleLineResizeDown(item, 'start', $event)" />
                    <rect :x="item.x2 - 5" :y="item.y2 - 5" width="10" height="10" rx="2" fill="#ffffff" stroke="#295244" stroke-width="2" class="cursor-grab" @pointerdown="handleLineResizeDown(item, 'end', $event)" />
                  </template>
                </g>

                <!-- Arrow (movable + 2 endpoint handles) -->
                <g
                  v-else-if="item.kind === 'arrow'"
                  :class="canSelectExistingShapes() ? 'cursor-move' : ''"
                  @pointerdown="handleShapePointerDown(item, $event)"
                >
                  <line
                    :x1="item.x1"
                    :y1="item.y1"
                    :x2="item.x2"
                    :y2="item.y2"
                    stroke="transparent"
                    :stroke-width="Math.max(18, item.size + 12)"
                    stroke-linecap="round"
                  />
                  <line
                    :x1="item.x1"
                    :y1="item.y1"
                    :x2="arrowLineEnd(item).x2"
                    :y2="arrowLineEnd(item).y2"
                    :stroke="item.color"
                    :stroke-width="item.size"
                    stroke-linecap="round"
                  />
                  <polygon :points="arrowHeadPoints(item)" :fill="item.color" />
                  <template v-if="selectedId === item.id">
                    <rect :x="item.x1 - 5" :y="item.y1 - 5" width="10" height="10" rx="2" fill="#ffffff" stroke="#295244" stroke-width="2" class="cursor-grab" @pointerdown="handleLineResizeDown(item, 'start', $event)" />
                    <rect :x="item.x2 - 5" :y="item.y2 - 5" width="10" height="10" rx="2" fill="#ffffff" stroke="#295244" stroke-width="2" class="cursor-grab" @pointerdown="handleLineResizeDown(item, 'end', $event)" />
                  </template>
                </g>

                <!-- Circled step number (movable + radius resize handle) -->
                <g
                  v-else-if="item.kind === 'step'"
                  :class="canSelectExistingShapes() ? 'cursor-move' : ''"
                  @pointerdown="handleShapePointerDown(item, $event)"
                >
                  <circle
                    v-if="selectedId === item.id"
                    :cx="item.x"
                    :cy="item.y"
                    :r="stepRadius(item.size) + 5"
                    fill="none"
                    stroke="#4c9a7c"
                    stroke-width="1.75"
                    stroke-dasharray="4 3"
                  />
                  <circle
                    :cx="item.x"
                    :cy="item.y"
                    :r="stepRadius(item.size)"
                    :fill="item.color"
                    :stroke="textColorForBadge(item.color) === '#ffffff' ? 'rgba(255,255,255,0.9)' : 'rgba(27,33,31,0.35)'"
                    :stroke-width="Math.max(2, stepRadius(item.size) * 0.14)"
                  />
                  <text
                    :x="item.x"
                    :y="item.y"
                    text-anchor="middle"
                    dominant-baseline="central"
                    :fill="textColorForBadge(item.color)"
                    :font-size="Math.round(stepRadius(item.size) * (item.number >= 10 ? 0.96 : 1.08))"
                    font-weight="700"
                    font-family="Inter, ui-sans-serif, system-ui, sans-serif"
                    style="font-variant-numeric: tabular-nums;"
                  >
                    {{ item.number }}
                  </text>
                  <rect
                    v-if="selectedId === item.id"
                    :x="item.x + stepRadius(item.size) * 0.72 - 5"
                    :y="item.y + stepRadius(item.size) * 0.72 - 5"
                    width="10"
                    height="10"
                    rx="2"
                    fill="#ffffff"
                    stroke="#295244"
                    stroke-width="2"
                    class="cursor-nwse-resize"
                    @pointerdown="handleStepResizeDown(item, $event)"
                  />
                </g>

                <!-- Placed text (movable + corner resize handle + double-click in-canvas edit) -->
                <g
                  v-else-if="item.kind === 'text' && pendingText?.id !== item.id"
                  :class="canSelectExistingShapes() ? 'cursor-move' : ''"
                  @pointerdown="handleShapePointerDown(item, $event)"
                  @dblclick="editPlacedText(item, $event)"
                >
                  <rect
                    v-if="selectedId === item.id"
                    :x="estimateTextBox(item).x"
                    :y="estimateTextBox(item).y"
                    :width="estimateTextBox(item).w"
                    :height="estimateTextBox(item).h"
                    rx="4"
                    fill="rgba(76, 154, 124, 0.12)"
                    stroke="#4c9a7c"
                    stroke-width="1.75"
                    stroke-dasharray="5 3"
                  />
                  <text
                    :x="item.x"
                    :y="item.y"
                    dominant-baseline="hanging"
                    :fill="item.color"
                    :font-size="resolveTextFontSize(item)"
                    :font-weight="getTextStyle(item.textStyle).fontWeight"
                    :font-family="getTextStyle(item.textStyle).fontFamily"
                    :stroke="getTextStyle(item.textStyle).hasBacking ? (textColorForBadge(item.color) === '#1b211f' ? 'rgba(18,21,20,0.85)' : 'rgba(255,255,255,0.92)') : 'none'"
                    :stroke-width="getTextStyle(item.textStyle).hasBacking ? 4 : 0"
                    paint-order="stroke"
                  >
                    {{ item.text }}
                  </text>
                  <rect
                    v-if="selectedId === item.id"
                    :x="estimateTextBox(item).x + estimateTextBox(item).w - 5"
                    :y="estimateTextBox(item).y + estimateTextBox(item).h - 5"
                    width="10"
                    height="10"
                    rx="2"
                    fill="#ffffff"
                    stroke="#295244"
                    stroke-width="2"
                    class="cursor-nwse-resize"
                    @pointerdown="handleTextResizeDown(item, $event)"
                  />
                </g>
              </template>

              <!-- Minimalist drag-to-size preview box when placing new text -->
              <rect
                v-if="draftTextBox && (draftTextBox.w > 4 || draftTextBox.h > 4)"
                :x="draftTextBox.x"
                :y="draftTextBox.y"
                :width="draftTextBox.w"
                :height="draftTextBox.h"
                rx="4"
                fill="rgba(76, 154, 124, 0.1)"
                stroke="#4c9a7c"
                stroke-width="1.75"
                stroke-dasharray="5 3"
              />

              <!-- Borderless in-canvas text editor inside SVG coordinate space -->
              <foreignObject
                v-if="pendingText"
                :x="pendingText.x"
                :y="pendingText.y - 1"
                :width="pendingTextBoxWidth"
                :height="Math.ceil(activeTextSize * 1.35)"
                @pointerdown.stop
              >
                <input
                  ref="textInputRef"
                  v-model="pendingText.value"
                  type="text"
                  autocomplete="off"
                  spellcheck="false"
                  class="tote-canvas-text-input block h-full w-full border-0 bg-transparent p-0"
                  :style="{
                    color: activeColor,
                    caretColor: activeColor,
                    fontSize: `${activeTextSize}px`,
                    fontWeight: activeTextStyleDef.fontWeight,
                    fontFamily: activeTextStyleDef.fontFamily,
                    lineHeight: '1.1',
                    textShadow: pendingTextShadow,
                  }"
                  @keydown.enter.prevent.stop="commitPendingText()"
                  @keydown.escape.prevent.stop="pendingText = null"
                  @blur="handleTextBlur()"
                >
              </foreignObject>

              <!-- Crop overlay -->
              <g v-if="displayCrop">
                <rect
                  x="0"
                  y="0"
                  :width="naturalWidth"
                  :height="naturalHeight"
                  fill="rgba(18, 21, 20, 0.55)"
                  mask="url(#tote-crop-mask)"
                />
                <rect
                  :x="displayCrop.x"
                  :y="displayCrop.y"
                  :width="displayCrop.w"
                  :height="displayCrop.h"
                  fill="none"
                  stroke="#ffffff"
                  stroke-width="2"
                  stroke-dasharray="6 4"
                />
              </g>
            </svg>
            </div>
          </div>

          <div
            v-if="activeCrop"
            class="absolute bottom-3 left-1/2 flex -translate-x-1/2 items-center gap-2 rounded-md border border-[var(--tote-border-strong)] bg-[var(--tote-surface)] px-2.5 py-1 text-xs"
          >
            <span class="tote-meta-mono font-mono tabular-nums text-[var(--tote-text-muted)]">
              Crop {{ activeCrop.w }}×{{ activeCrop.h }}
            </span>
            <UButton size="xs" color="neutral" variant="ghost" @click="activeCrop = null">
              Clear crop
            </UButton>
          </div>
          <!-- Compact zoom control pill (bottom-right) -->
          <div class="absolute bottom-3 right-3 flex items-center gap-0.5 rounded-md border border-[var(--tote-border-strong)] bg-[var(--tote-surface)]/95 px-1 py-0.5 text-xs">
            <UTooltip text="Zoom out (Ctrl+-)">
              <UButton
                size="xs"
                color="neutral"
                variant="ghost"
                icon="i-lucide-minus"
                :disabled="zoom <= MIN_ZOOM"
                aria-label="Zoom out"
                @click="setZoom(zoom - ZOOM_STEP)"
              />
            </UTooltip>
            <UTooltip text="Reset zoom (Ctrl+0)">
              <button
                type="button"
                class="tote-meta-mono min-w-[42px] cursor-pointer rounded-xs px-1 py-0.5 text-center font-mono text-[11px] tabular-nums text-[var(--tote-text)] hover:bg-[var(--tote-surface-hover)]"
                @click="setZoom(1)"
              >
                {{ Math.round(zoom * 100) }}%
              </button>
            </UTooltip>
            <UTooltip text="Zoom in (Ctrl++)">
              <UButton
                size="xs"
                color="neutral"
                variant="ghost"
                icon="i-lucide-plus"
                :disabled="zoom >= MAX_ZOOM"
                aria-label="Zoom in"
                @click="setZoom(zoom + ZOOM_STEP)"
              />
            </UTooltip>
          </div>
        </div>
      </div>
    </template>
  </UModal>
</template>

<style scoped>
.tote-canvas-text-input,
.tote-canvas-text-input:focus,
.tote-canvas-text-input:focus-visible {
  outline: none !important;
  box-shadow: none !important;
  border: 0 !important;
}
</style>
