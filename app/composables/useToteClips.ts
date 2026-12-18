import type { Ref } from 'vue'
import type {
  Clip,
  ClipFilter,
  ClipQuickFilter,
  OcrStatus,
  PasteOptions,
  TransformId,
} from '~/types/tote'
import { redactSecrets, runTransform } from '~/utils/transforms'
import { recordMcpAudit } from '~/utils/audit'
import { formatUserError } from '~/utils/format'
import { elapsedMs, logClientError, logClientEvent, nowMs } from '~/utils/logger'
import type { ToteBridge } from '~/composables/useToteBridge'
import { writeSystemClipboard } from '~/composables/useToteBridge'

export interface RedactionReceipt {
  clipId: string
  count: number
  categories: string[]
  mode: 'copy' | 'replace'
  previousContent: string
}

export interface UseToteClipsDeps {
  bridge: ToteBridge
  toast: ReturnType<typeof useToast>
  previewOpen: Ref<boolean>
  announce?: (message: string) => void
  onBundleRemove: (clipId: string) => void
  onMcpChanged: () => void
}

export function useToteClips({ bridge, toast, previewOpen, announce, onBundleRemove, onMcpChanged }: UseToteClipsDeps) {
  const clips: Ref<Clip[]> = ref([])
  const loadingClips = ref(true)
  const searchQuery = ref('')
  const quickFilter = ref<ClipQuickFilter>('all')
  const selectedCollection = ref<string | null>(null)
  const collections = ref<string[]>([])
  const selectedClipId = ref<string | null>(null)
  const ocrStatus = ref<OcrStatus | null>(null)
  const ocrRunningId = ref<string | null>(null)
  const pulsedClipId = ref<string | null>(null)
  const copiedClipId = ref<string | null>(null)
  const redactionReceipt = ref<RedactionReceipt | null>(null)

  let pulseTimer: ReturnType<typeof setTimeout> | null = null
  let copiedTimer: ReturnType<typeof setTimeout> | null = null
  let pulseRafId: number | null = null
  const inFlightDeletes = new Set<string>()
  let undoingRedaction = false

  function triggerClipPulse(clipId: string) {
    if (pulseTimer) {
      clearTimeout(pulseTimer)
      pulseTimer = null
    }
    if (pulseRafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(pulseRafId)
      pulseRafId = null
    }
    pulsedClipId.value = null
    const activate = () => {
      pulseRafId = null
      pulsedClipId.value = clipId
      pulseTimer = setTimeout(() => {
        if (pulsedClipId.value === clipId) pulsedClipId.value = null
        pulseTimer = null
      }, 190)
    }
    if (typeof requestAnimationFrame === 'function') {
      pulseRafId = requestAnimationFrame(activate)
    }
    else {
      activate()
    }
  }

  function triggerClipCopied(clipId: string) {
    if (copiedTimer) {
      clearTimeout(copiedTimer)
      copiedTimer = null
    }
    copiedClipId.value = clipId
    copiedTimer = setTimeout(() => {
      if (copiedClipId.value === clipId) copiedClipId.value = null
      copiedTimer = null
    }, 1200)
  }

  function dispose() {
    if (pulseTimer) {
      clearTimeout(pulseTimer)
      pulseTimer = null
    }
    if (copiedTimer) {
      clearTimeout(copiedTimer)
      copiedTimer = null
    }
    if (pulseRafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(pulseRafId)
      pulseRafId = null
    }
  }

  function clearRedactionReceipt() {
    redactionReceipt.value = null
  }

  watch(selectedClipId, (nextId) => {
    if (redactionReceipt.value && redactionReceipt.value.clipId !== nextId) {
      redactionReceipt.value = null
    }
  })

  const selectedIndex = computed(() => {
    if (!selectedClipId.value) return clips.value.length > 0 ? 0 : -1
    const idx = clips.value.findIndex(c => c.id === selectedClipId.value)
    return idx === -1 ? (clips.value.length > 0 ? 0 : -1) : idx
  })

  const selectedClip = computed<Clip | null>(() => {
    const idx = selectedIndex.value
    return idx >= 0 ? (clips.value[idx] ?? null) : null
  })

  function buildFilter(): ClipFilter {
    const filter: ClipFilter = { limit: 300 }
    if (quickFilter.value === 'pins') filter.pinned = true
    else if (quickFilter.value === 'images') filter.kind = 'image'
    else if (quickFilter.value === 'code') filter.kind = 'code'
    if (selectedCollection.value) filter.collection = selectedCollection.value
    return filter
  }

  function syncSelection() {
    if (clips.value.length === 0) {
      selectedClipId.value = null
      return
    }
    if (!selectedClipId.value || !clips.value.some(c => c.id === selectedClipId.value)) {
      selectedClipId.value = clips.value[0]?.id ?? null
    }
  }

  function replaceLocalClip(updated: Clip) {
    const idx = clips.value.findIndex(c => c.id === updated.id)
    if (idx !== -1) {
      clips.value[idx] = updated
    }
  }

  async function refreshClips() {
    const filter = buildFilter()
    const query = searchQuery.value.trim()
    try {
      const next = query ? await bridge.searchClips(query, filter) : await bridge.listClips(filter)
      clips.value = next
      syncSelection()
    }
    catch (err) {
      logClientError('clip.search', err, { hasQuery: query.length > 0 })
      toast.add({
        title: 'Could not load clips',
        description: formatUserError(err, 'Try again or restart Tote.'),
        color: 'error',
      })
    }
    finally {
      loadingClips.value = false
    }
  }

  async function refreshCollections() {
    try {
      collections.value = await bridge.listCollections()
    }
    catch {
      // Non-fatal metadata fetch.
    }
  }

  function selectIndex(index: number) {
    if (clips.value.length === 0) return
    const clamped = Math.max(0, Math.min(clips.value.length - 1, index))
    selectedClipId.value = clips.value[clamped]?.id ?? null
  }

  function moveSelection(delta: number) {
    if (clips.value.length === 0) return
    const next = selectedIndex.value < 0 ? 0 : selectedIndex.value + delta
    selectIndex(next)
  }

  async function pasteClip(clip: Clip, options?: PasteOptions) {
    const startedAt = nowMs()
    try {
      const res = await bridge.pasteClip(clip.id, options)
      logClientEvent('clip.paste', {
        clip: { id: clip.id, kind: clip.kind, byteSize: clip.byteSize },
        paste: {
          plainText: Boolean(options?.plainText),
          pasted: res.pasted,
          copied: res.copied,
          reason: res.reason ?? undefined,
        },
        durationMs: elapsedMs(startedAt),
      })
      if (res.pasted) {
        triggerClipPulse(clip.id)
        announce?.('Pasted')
        return
      }
      if (res.reason === 'wayland-clipboard-only') {
        triggerClipPulse(clip.id)
        triggerClipCopied(clip.id)
        toast.add({ title: 'Copied. Press Ctrl+V to paste on Wayland.' })
      }
      else if (res.copied) {
        triggerClipPulse(clip.id)
        triggerClipCopied(clip.id)
        announce?.('Copied')
      }
    }
    catch (err) {
      logClientError('clip.paste', err, {
        clip: { id: clip.id, kind: clip.kind },
        durationMs: elapsedMs(startedAt),
      })
      toast.add({
        title: options?.copyOnly ? 'Could not copy clip' : 'Could not paste clip',
        description: formatUserError(err, 'Try copying it again.'),
        color: 'error',
      })
    }
  }

  async function pasteSelected(options?: PasteOptions) {
    if (!selectedClip.value) return
    await pasteClip(selectedClip.value, options)
  }

  async function restoreClip(snapshot: Clip) {
    try {
      const restored = await bridge.restoreClip(snapshot)
      await refreshClips()
      selectedClipId.value = restored.id
      void refreshCollections()
      onMcpChanged()
      toast.add({ title: 'Clip restored' })
    }
    catch (err) {
      logClientError('clip.restore', err, { clip: { id: snapshot.id, kind: snapshot.kind } })
      toast.add({
        title: 'Could not restore clip',
        description: formatUserError(err, 'Try again in a moment.'),
        color: 'error',
      })
    }
  }

  async function deleteClip(clip: Clip) {
    if (inFlightDeletes.has(clip.id)) return
    inFlightDeletes.add(clip.id)
    const snapshot: Clip = { ...clip }
    try {
      const ok = await bridge.deleteClip(clip.id)
      if (ok) {
        const idx = clips.value.findIndex(c => c.id === clip.id)
        clips.value = clips.value.filter(c => c.id !== clip.id)
        onBundleRemove(clip.id)
        if (selectedClipId.value === clip.id) {
          const nextIdx = Math.min(Math.max(idx, 0), clips.value.length - 1)
          selectedClipId.value = clips.value[nextIdx]?.id ?? null
        }
        let undone = false
        toast.add({
          title: 'Clip deleted',
          actions: [
            {
              label: 'Undo',
              color: 'neutral',
              variant: 'soft',
              onClick: () => {
                if (undone) return
                undone = true
                void restoreClip(snapshot)
              },
            },
          ],
        })
        onMcpChanged()
      }
    }
    catch (err) {
      logClientError('clip.delete', err, { clip: { id: clip.id, kind: clip.kind } })
      toast.add({
        title: 'Could not delete clip',
        description: formatUserError(err, 'Try again in a moment.'),
        color: 'error',
      })
    }
    finally {
      inFlightDeletes.delete(clip.id)
    }
  }

  async function togglePin(clip: Clip) {
    try {
      const updated = await bridge.togglePin(clip.id)
      replaceLocalClip(updated)
      if (quickFilter.value === 'pins' && !updated.pinned) {
        void refreshClips()
      }
    }
    catch (err) {
      toast.add({
        title: 'Could not update pin',
        description: formatUserError(err, 'Try again in a moment.'),
        color: 'error',
      })
    }
  }

  async function setCollection(clip: Clip, collection: string | null) {
    try {
      const updated = await bridge.setCollection(clip.id, collection)
      replaceLocalClip(updated)
      await refreshCollections()
      toast.add({ title: updated.collection ? `Moved to ${updated.collection}` : 'Removed from collection' })
    }
    catch (err) {
      toast.add({
        title: 'Could not set collection',
        description: formatUserError(err, 'Try again in a moment.'),
        color: 'error',
      })
    }
  }

  async function toggleMcpShared(clip: Clip) {
    try {
      const updated = await bridge.toggleMcpShared(clip.id)
      replaceLocalClip(updated)
      recordMcpAudit({
        action: updated.mcpShared ? 'mcp.clip.share' : 'mcp.clip.unshare',
        actor: { id: 'local-user', type: 'user' },
        target: { type: 'clip', id: clip.id },
        outcome: 'success',
      }, { clip: { kind: clip.kind, byteSize: clip.byteSize } })
      toast.add({ title: updated.mcpShared ? 'Shared with agents' : 'Stopped sharing with agents' })
      onMcpChanged()
    }
    catch (err) {
      recordMcpAudit({
        action: clip.mcpShared ? 'mcp.clip.unshare' : 'mcp.clip.share',
        actor: { id: 'local-user', type: 'user' },
        target: { type: 'clip', id: clip.id },
        outcome: 'failure',
        reason: err instanceof Error ? err.message : String(err),
      })
      toast.add({
        title: 'Could not update sharing',
        description: formatUserError(err, 'Try again in a moment.'),
        color: 'error',
      })
    }
  }

  async function updateClipContent(clip: Clip, content: string, options?: { silent?: boolean }): Promise<boolean> {
    try {
      const updated = await bridge.updateClipContent(clip.id, content)
      replaceLocalClip(updated)
      if (!options?.silent) {
        toast.add({ title: 'Clip updated' })
      }
      return true
    }
    catch (err) {
      logClientError('clip.update', err, { clip: { id: clip.id, kind: clip.kind } })
      toast.add({
        title: 'Could not save clip',
        description: formatUserError(err, 'Check your edit and try again.'),
        color: 'error',
      })
      return false
    }
  }

  async function undoRedaction() {
    const receipt = redactionReceipt.value
    if (!receipt || undoingRedaction) return
    undoingRedaction = true
    try {
      if (receipt.mode === 'replace') {
        const updated = await bridge.updateClipContent(receipt.clipId, receipt.previousContent)
        replaceLocalClip(updated)
      }
      else {
        await writeSystemClipboard(receipt.previousContent)
      }
      redactionReceipt.value = null
      toast.add({ title: 'Redaction undone' })
    }
    catch (err) {
      toast.add({
        title: 'Could not undo redaction',
        description: formatUserError(err, 'Copy the original clip again.'),
        color: 'error',
      })
    }
    finally {
      undoingRedaction = false
    }
  }

  function formatRedactionSummary(count: number, categories: string[]): string {
    if (count === 0) return 'No secrets found'
    const noun = count === 1 ? 'item' : 'items'
    const uniqueCats = Array.from(new Set(categories))
    return uniqueCats.length > 0
      ? `Masked ${count} ${noun}: ${uniqueCats.join(', ')}`
      : `Masked ${count} ${noun}`
  }

  async function applyTransform(clip: Clip, transformId: TransformId, mode: 'copy' | 'replace' = 'copy') {
    const startedAt = nowMs()
    try {
      let output: string
      let redactedCount: number | undefined
      let redactedCategories: string[] | undefined

      if (transformId === 'redact-secrets') {
        const res = redactSecrets(clip.content)
        output = res.output
        redactedCount = res.count
        redactedCategories = res.categories
      }
      else {
        output = await runTransform(transformId, clip.content, { language: clip.language })
      }

      if (transformId === 'redact-secrets') {
        const summary = formatRedactionSummary(redactedCount ?? 0, redactedCategories ?? [])
        if (mode === 'replace') {
          const ok = await updateClipContent(clip, output, { silent: previewOpen.value })
          if (!ok) return
        }
        else {
          await writeSystemClipboard(output)
          triggerClipPulse(clip.id)
          triggerClipCopied(clip.id)
        }
        redactionReceipt.value = {
          clipId: clip.id,
          count: redactedCount ?? 0,
          categories: Array.from(new Set(redactedCategories ?? [])),
          mode,
          previousContent: clip.content,
        }
        if (!previewOpen.value) {
          toast.add({
            title: mode === 'replace' ? 'Clip redacted' : 'Redacted and copied',
            description: summary,
          })
        }
        else {
          announce?.(mode === 'replace' ? 'Redacted' : 'Redacted and copied')
        }
      }
      else if (mode === 'replace') {
        const ok = await updateClipContent(clip, output)
        if (ok && transformId === 'fix-wrapped-lines') {
          announce?.('Unwrapped')
        }
      }
      else {
        await writeSystemClipboard(output)
        triggerClipPulse(clip.id)
        if (transformId === 'fix-wrapped-lines') {
          announce?.('Unwrapped and copied')
        }
        toast.add({ title: 'Transformed and copied' })
      }

      logClientEvent(transformId === 'redact-secrets' ? 'clip.redact' : 'clip.transform', {
        clip: { id: clip.id, kind: clip.kind, byteSize: clip.byteSize },
        transform: {
          id: transformId,
          mode,
          ...(redactedCount != null ? { redactedCount, categories: redactedCategories } : {}),
        },
        durationMs: elapsedMs(startedAt),
      })
    }
    catch (err) {
      logClientError('clip.transform', err, {
        clip: { id: clip.id, kind: clip.kind },
        transform: { id: transformId, mode },
        durationMs: elapsedMs(startedAt),
      })
      toast.add({
        title: 'Transform failed',
        description: formatUserError(err, 'Check the clip format and try again.'),
        color: 'error',
      })
    }
  }

  async function refreshOcrStatus() {
    const next = await bridge.getOcrStatus().catch(() => null)
    if (next) {
      ocrStatus.value = next
    }
  }

  async function runClipOcr(clip: Clip) {
    if (clip.kind !== 'image' || ocrRunningId.value) return
    ocrRunningId.value = clip.id
    const startedAt = nowMs()
    try {
      const updated = await bridge.runClipOcr(clip.id)
      replaceLocalClip(updated)
      logClientEvent('clip.ocr', {
        clip: { id: clip.id, kind: clip.kind },
        hasText: Boolean(updated.ocrText?.trim()),
        durationMs: elapsedMs(startedAt),
      })
      toast.add({
        title: updated.ocrText?.trim() ? 'Text read from image' : 'No text found in image',
      })
    }
    catch (err) {
      logClientError('clip.ocr', err, {
        clip: { id: clip.id, kind: clip.kind },
        durationMs: elapsedMs(startedAt),
      })
      toast.add({
        title: 'Could not read image text',
        description: formatUserError(err, 'Try again or check OCR model availability.'),
        color: 'error',
      })
    }
    finally {
      ocrRunningId.value = null
      ocrStatus.value = await bridge.getOcrStatus().catch(() => ocrStatus.value)
    }
  }

  return {
    clips,
    loadingClips,
    searchQuery,
    quickFilter,
    selectedCollection,
    collections,
    selectedClipId,
    selectedIndex,
    selectedClip,
    ocrStatus,
    ocrRunningId,
    pulsedClipId,
    copiedClipId,
    redactionReceipt,
    triggerClipPulse,
    triggerClipCopied,
    clearRedactionReceipt,
    undoRedaction,
    refreshClips,
    refreshCollections,
    selectIndex,
    moveSelection,
    pasteClip,
    pasteSelected,
    deleteClip,
    restoreClip,
    togglePin,
    setCollection,
    toggleMcpShared,
    updateClipContent,
    applyTransform,
    refreshOcrStatus,
    runClipOcr,
    dispose,
  }
}
