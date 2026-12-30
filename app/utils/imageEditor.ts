import {
  type AnnotationItem,
  type BackdropConfig,
  type CropRect,
  DEFAULT_BACKDROP,
  type FreehandStrokeFn,
} from './editor/types'
import { exportDocumentBytes } from './editor/renderer'

export * from './editor/types'
export * from './editor/geometry'
export * from './editor/history'
export * from './editor/renderer'

export async function renderAnnotatedPng(
  img: HTMLImageElement,
  annotations: readonly AnnotationItem[],
  crop: CropRect | null,
  getStrokeFn: FreehandStrokeFn,
  backdrop?: BackdropConfig | null,
): Promise<{ bytes: Uint8Array, width: number, height: number }> {
  const res = await exportDocumentBytes(
    img,
    {
      version: 2,
      annotations: [...annotations],
      crop,
      backdrop: backdrop ? { ...DEFAULT_BACKDROP, ...backdrop } : { ...DEFAULT_BACKDROP },
    },
    getStrokeFn,
    'png',
  )
  return { bytes: res.bytes, width: res.width, height: res.height }
}
