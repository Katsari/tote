import {
  type AnnotationItem,
  type BackdropConfig,
  type BackdropFrameRatio,
  type BackdropKind,
  type BackdropShadow,
  type CropRect,
  DEFAULT_BACKDROP,
  type EditorDocumentState,
  type MagnifierZoom,
  type RedactMode,
  type SpotlightShape,
  type StepStyleId,
  type StrokePoint,
  type TextStyleId,
  clampBackdropPadding,
  clampOpacity,
  createEmptyDocument,
} from './types'

export interface EditorHistory {
  past: EditorDocumentState[]
  present: EditorDocumentState
  future: EditorDocumentState[]
}

const DEFAULT_MAX_HISTORY = 60

export function cloneDocumentState(state: EditorDocumentState): EditorDocumentState {
  return {
    version: 2,
    annotations: state.annotations.map((item) => {
      if (item.kind === 'pen' || item.kind === 'highlighter') {
        return { ...item, points: item.points.map(pt => [pt[0], pt[1], pt[2]] as StrokePoint) }
      }
      return { ...item }
    }),
    crop: state.crop ? { ...state.crop } : null,
    backdrop: { ...state.backdrop },
  }
}

export function createHistory(initial?: EditorDocumentState): EditorHistory {
  return {
    past: [],
    present: cloneDocumentState(initial ?? createEmptyDocument()),
    future: [],
  }
}

export function pushHistory(
  history: EditorHistory,
  next: EditorDocumentState,
  maxEntries = DEFAULT_MAX_HISTORY,
): EditorHistory {
  const past = [...history.past, cloneDocumentState(history.present)]
  if (past.length > maxEntries) {
    past.splice(0, past.length - maxEntries)
  }
  return {
    past,
    present: cloneDocumentState(next),
    future: [],
  }
}

export function undoHistory(history: EditorHistory): EditorHistory {
  if (history.past.length === 0) return history
  const previous = history.past[history.past.length - 1]!
  return {
    past: history.past.slice(0, -1),
    present: cloneDocumentState(previous),
    future: [cloneDocumentState(history.present), ...history.future],
  }
}

export function redoHistory(history: EditorHistory): EditorHistory {
  if (history.future.length === 0) return history
  const next = history.future[0]!
  return {
    past: [...history.past, cloneDocumentState(history.present)],
    present: cloneDocumentState(next),
    future: history.future.slice(1),
  }
}

export function serializeEditorState(state: EditorDocumentState): string {
  return JSON.stringify(cloneDocumentState(state))
}

function isFiniteNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v)
}

function isNonEmptyStr(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0
}

function parseOptionalOpacity(v: unknown): { opacity?: number } {
  if (!isFiniteNum(v)) return {}
  const clamped = clampOpacity(v)
  return clamped < 1 ? { opacity: clamped } : {}
}

function normalizeLegacyItem(raw: Record<string, unknown>): AnnotationItem | null {
  if (!isNonEmptyStr(raw.id) || !isNonEmptyStr(raw.kind)) return null
  const id = raw.id
  const kind = raw.kind
  const opacityProp = parseOptionalOpacity(raw.opacity)

  if (kind === 'pixelate') {
    const x = Number(raw.x)
    const y = Number(raw.y)
    const w = Number(raw.w)
    const h = Number(raw.h)
    const blockSize = isFiniteNum(raw.blockSize) ? Math.max(6, raw.blockSize) : 14
    if (![x, y, w, h].every(Number.isFinite) || w < 1 || h < 1) return null
    return { id, kind: 'redact', x, y, w, h, mode: 'pixelate', strength: blockSize }
  }

  if (kind === 'pen' || kind === 'highlighter') {
    if (!isNonEmptyStr(raw.color) || !isFiniteNum(raw.size) || !Array.isArray(raw.points)) return null
    const points: StrokePoint[] = []
    for (const pt of raw.points) {
      if (Array.isArray(pt) && isFiniteNum(pt[0]) && isFiniteNum(pt[1])) {
        points.push([pt[0], pt[1], isFiniteNum(pt[2]) ? pt[2] : 0.5])
      }
    }
    if (points.length === 0) return null
    return { id, kind, color: raw.color, size: Math.max(1, raw.size), ...opacityProp, points }
  }

  if (kind === 'line' || kind === 'arrow') {
    if (
      !isNonEmptyStr(raw.color)
      || !isFiniteNum(raw.size)
      || !isFiniteNum(raw.x1) || !isFiniteNum(raw.y1)
      || !isFiniteNum(raw.x2) || !isFiniteNum(raw.y2)
    ) return null
    return {
      id,
      kind,
      color: raw.color,
      size: Math.max(1, raw.size),
      ...opacityProp,
      x1: raw.x1,
      y1: raw.y1,
      x2: raw.x2,
      y2: raw.y2,
      ...(isFiniteNum(raw.cx) && isFiniteNum(raw.cy) ? { cx: raw.cx, cy: raw.cy } : {}),
      ...(typeof raw.dashed === 'boolean' ? { dashed: raw.dashed } : {}),
    }
  }

  if (kind === 'rect' || kind === 'ellipse') {
    if (
      !isNonEmptyStr(raw.color)
      || !isFiniteNum(raw.size)
      || !isFiniteNum(raw.x) || !isFiniteNum(raw.y)
      || !isFiniteNum(raw.w) || !isFiniteNum(raw.h)
      || raw.w < 1 || raw.h < 1
    ) return null
    return {
      id,
      kind,
      color: raw.color,
      size: Math.max(1, raw.size),
      ...opacityProp,
      x: raw.x,
      y: raw.y,
      w: raw.w,
      h: raw.h,
      ...(typeof raw.fillTint === 'boolean' ? { fillTint: raw.fillTint } : {}),
      ...(typeof raw.dashed === 'boolean' ? { dashed: raw.dashed } : {}),
      ...(kind === 'rect' && isFiniteNum(raw.cornerRadius) ? { cornerRadius: Math.max(0, raw.cornerRadius) } : {}),
    }
  }

  if (kind === 'step') {
    if (
      !isNonEmptyStr(raw.color)
      || !isFiniteNum(raw.size)
      || !isFiniteNum(raw.x) || !isFiniteNum(raw.y)
      || !isFiniteNum(raw.number)
    ) return null
    const stepStyle: StepStyleId | undefined = raw.stepStyle === 'tinted' || raw.stepStyle === 'solid' || raw.stepStyle === 'ring'
      ? raw.stepStyle
      : undefined
    return {
      id,
      kind: 'step',
      color: raw.color,
      size: Math.max(1, raw.size),
      ...opacityProp,
      x: raw.x,
      y: raw.y,
      number: Math.max(1, Math.round(raw.number)),
      ...(stepStyle ? { stepStyle } : {}),
    }
  }

  if (kind === 'text') {
    if (
      !isNonEmptyStr(raw.color)
      || !isFiniteNum(raw.x) || !isFiniteNum(raw.y)
      || typeof raw.text !== 'string'
    ) return null
    const textStyle: TextStyleId | undefined = raw.textStyle === 'clean' || raw.textStyle === 'badge' || raw.textStyle === 'code' || raw.textStyle === 'editorial'
      ? raw.textStyle
      : undefined
    return {
      id,
      kind: 'text',
      color: raw.color,
      size: isFiniteNum(raw.size) ? Math.max(1, raw.size) : 6,
      ...opacityProp,
      ...(isFiniteNum(raw.fontSize) ? { fontSize: raw.fontSize } : {}),
      ...(textStyle ? { textStyle } : {}),
      x: raw.x,
      y: raw.y,
      text: raw.text,
    }
  }

  if (kind === 'redact') {
    if (!isFiniteNum(raw.x) || !isFiniteNum(raw.y) || !isFiniteNum(raw.w) || !isFiniteNum(raw.h) || raw.w < 1 || raw.h < 1) {
      return null
    }
    const mode: RedactMode = raw.mode === 'blur' || raw.mode === 'pixelate' || raw.mode === 'solid' ? raw.mode : 'blur'
    const strength = isFiniteNum(raw.strength) ? Math.max(4, Math.min(48, raw.strength)) : 14
    return {
      id,
      kind: 'redact',
      x: raw.x,
      y: raw.y,
      w: raw.w,
      h: raw.h,
      mode,
      strength,
      ...(isNonEmptyStr(raw.color) ? { color: raw.color } : {}),
    }
  }

  if (kind === 'spotlight') {
    if (!isFiniteNum(raw.x) || !isFiniteNum(raw.y) || !isFiniteNum(raw.w) || !isFiniteNum(raw.h) || raw.w < 1 || raw.h < 1) {
      return null
    }
    const shape: SpotlightShape = raw.shape === 'ellipse' ? 'ellipse' : 'rect'
    const dimOpacity = isFiniteNum(raw.dimOpacity) ? Math.max(0.1, Math.min(0.95, raw.dimOpacity)) : 0.56
    return { id, kind: 'spotlight', x: raw.x, y: raw.y, w: raw.w, h: raw.h, shape, dimOpacity }
  }

  if (kind === 'magnifier') {
    if (
      !isFiniteNum(raw.srcX) || !isFiniteNum(raw.srcY)
      || !isFiniteNum(raw.x) || !isFiniteNum(raw.y)
      || !isFiniteNum(raw.radius) || raw.radius < 12
    ) return null
    const zoom: MagnifierZoom = raw.zoom === 2.5 || raw.zoom === 3 ? raw.zoom : 2
    return {
      id,
      kind: 'magnifier',
      srcX: raw.srcX,
      srcY: raw.srcY,
      x: raw.x,
      y: raw.y,
      radius: Math.min(300, raw.radius),
      zoom,
      ...(isNonEmptyStr(raw.borderColor) ? { borderColor: raw.borderColor } : {}),
    }
  }

  return null
}

function sanitizeBackdrop(raw: unknown): BackdropConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...DEFAULT_BACKDROP }
  }
  const b = raw as Record<string, unknown>
  const kind: BackdropKind = b.kind === 'none' || b.kind === 'blur' || b.kind === 'gradient' || b.kind === 'solid' || b.kind === 'auto'
    ? b.kind
    : DEFAULT_BACKDROP.kind
  const padding = isFiniteNum(b.padding)
    ? clampBackdropPadding(b.padding)
    : DEFAULT_BACKDROP.padding
  const radius: 0 | 12 | 20 = b.radius === 0 || b.radius === 12 || b.radius === 20
    ? b.radius
    : DEFAULT_BACKDROP.radius
  const shadow: BackdropShadow = b.shadow === 'none' || b.shadow === 'soft' || b.shadow === 'deep'
    ? b.shadow
    : DEFAULT_BACKDROP.shadow
  const frameRatio: BackdropFrameRatio = b.frameRatio === '16:9' || b.frameRatio === '4:3' || b.frameRatio === 'auto'
    ? b.frameRatio
    : 'auto'

  return {
    kind,
    gradientId: isNonEmptyStr(b.gradientId) ? b.gradientId : DEFAULT_BACKDROP.gradientId,
    solidColor: isNonEmptyStr(b.solidColor) ? b.solidColor : DEFAULT_BACKDROP.solidColor,
    padding,
    radius,
    shadow,
    frameRatio,
    innerBorder: typeof b.innerBorder === 'boolean' ? b.innerBorder : true,
    grain: typeof b.grain === 'boolean' ? b.grain : true,
  }
}

export function parseEditorState(rawJson?: string | null): EditorDocumentState {
  if (!rawJson || !rawJson.trim()) return createEmptyDocument()
  try {
    const parsed = JSON.parse(rawJson) as Record<string, unknown> | null
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return createEmptyDocument()

    const rawAnnotations = Array.isArray(parsed.annotations) ? parsed.annotations as unknown[] : []
    const annotations: AnnotationItem[] = rawAnnotations
      .filter((it): it is Record<string, unknown> => !!it && typeof it === 'object' && !Array.isArray(it))
      .map(normalizeLegacyItem)
      .filter((it): it is AnnotationItem => it !== null)

    let crop: CropRect | null = null
    if (parsed.crop && typeof parsed.crop === 'object' && !Array.isArray(parsed.crop)) {
      const c = parsed.crop as Record<string, unknown>
      if (isFiniteNum(c.x) && isFiniteNum(c.y) && isFiniteNum(c.w) && isFiniteNum(c.h) && c.w >= 8 && c.h >= 8) {
        crop = { x: c.x, y: c.y, w: c.w, h: c.h }
      }
    }

    return {
      version: 2,
      annotations,
      crop,
      backdrop: sanitizeBackdrop(parsed.backdrop),
    }
  }
  catch {
    return createEmptyDocument()
  }
}

export function hasDocumentContent(state: EditorDocumentState): boolean {
  return state.annotations.length > 0 || state.crop !== null || state.backdrop.kind !== 'none'
}
