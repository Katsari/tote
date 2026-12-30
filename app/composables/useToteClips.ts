import { computed, ref, shallowRef, watch, type Ref } from 'vue'
import type {
  Clip,
  ClipFilter,
  ClipQuickFilter,
  ClipSortOrder,
  OcrStatus,
  PasteOptions,
  TransformId,
} from '~/types/tote'
import {
  isDescendantOrSameCollection,
  matchesCollectionFilter,
  rewriteCollectionPrefix,
} from '~/utils/collections'
import { redactSecrets, runTransform } from '~/utils/transforms'
import { recordMcpAudit } from '~/utils/audit'
import { formatUserError } from '~/utils/format'
import { elapsedMs, logClientError, logClientEvent, nowMs } from '~/utils/logger'
import { extractTemplateVariables, hasTemplatePlaceholders, renderTemplate } from '~/utils/templates'
import type { ToteBridge } from '~/composables/useToteBridge'
import { writeSystemClipboard } from '~/composables/useToteBridge'

export interface TransformReceipt {
  clipId: string
  label: string
  icon: string
  steps: number
  canUndo: boolean
}

export interface UseToteClipsDeps {
  bridge: ToteBridge
  toast: ReturnType<typeof useToast>
  previewOpen: Ref<boolean>
  clipSortOrder: Ref<ClipSortOrder>
  announce?: (message: string) => void
  onBundleRemove: (clipId: string) => void
  onMcpChanged: () => void
  onTemplateFillRequested?: (clip: Clip, options?: PasteOptions) => void
}

export function useToteClips({
  bridge,
  toast,
  previewOpen,
  clipSortOrder,
  announce,
  onBundleRemove,
  onMcpChanged,
  onTemplateFillRequested,
}: UseToteClipsDeps) {
  const clips = shallowRef<Clip[]>([])
  const loadingClips = ref(true)
  const searchQuery = ref('')
  const quickFilter = ref<ClipQuickFilter>('all')
  const selectedCollection = ref<string | null>(null)
  const collections = shallowRef<string[]>([])
  const collectionOrder = shallowRef<string[]>([])
  const selectedClipId = ref<string | null>(null)
  const ocrStatus = ref<OcrStatus | null>(null)
  const ocrRunningId = ref<string | null>(null)
  const pulsedClipId = ref<string | null>(null)
  const copiedClipId = ref<string | null>(null)
  const transformReceipt = ref<TransformReceipt | null>(null)

  let pulseTimer: ReturnType<typeof setTimeout> | null = null
  let copiedTimer: ReturnType<typeof setTimeout> | null = null
  let pulseRafId: number | null = null
  const pendingImageCleanups = new Map<string, ReturnType<typeof setTimeout>>()
  const clipUndoStacks = new Map<string, string[]>()
  const inFlightDeletes = new Set<string>()
  const hydratingPromises = new Map<string, Promise<Clip | null>>()
  const DELETE_TOAST_ID = 'tote-clip-deleted'
  let deletedBatch: { count: number, restorable: Clip[] } = { count: 0, restorable: [] }
  let undoingTransform = false
  let refreshSeq = 0

  function clearDeletedBatch() {
    deletedBatch = { count: 0, restorable: [] }
  }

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
    for (const timer of pendingImageCleanups.values()) {
      clearTimeout(timer)
    }
    pendingImageCleanups.clear()
    clipUndoStacks.clear()
    clearDeletedBatch()
  }

  function cancelPendingImageCleanup(clipId: string) {
    const timer = pendingImageCleanups.get(clipId)
    if (timer) {
      clearTimeout(timer)
      pendingImageCleanups.delete(clipId)
    }
  }

  function scheduleImageCleanup(clipId: string, paths: Array<string | null | undefined>) {
    const cleanPaths = [...new Set(paths.map(p => p?.trim()).filter((p): p is string => Boolean(p)))]
    if (cleanPaths.length === 0) return
    cancelPendingImageCleanup(clipId)
    const timer = setTimeout(() => {
      pendingImageCleanups.delete(clipId)
      for (const p of cleanPaths) {
        void bridge.cleanupOrphanedImage(p).catch(() => {})
      }
    }, 10_000)
    pendingImageCleanups.set(clipId, timer)
  }

  function clearTransformReceipt() {
    transformReceipt.value = null
  }

  watch(selectedClipId, (nextId) => {
    if (transformReceipt.value && transformReceipt.value.clipId !== nextId) {
      transformReceipt.value = null
    }
  })

  const clipIndexById = computed(() => {
    const map = new Map<string, number>()
    const list = clips.value
    for (let i = 0; i < list.length; i++) {
      map.set(list[i]!.id, i)
    }
    return map
  })

  function getClipById(id: string): Clip | undefined {
    const idx = clipIndexById.value.get(id)
    return idx !== undefined ? clips.value[idx] : undefined
  }

  const selectedIndex = computed(() => {
    if (clips.value.length === 0) return -1
    if (!selectedClipId.value) return 0
    const idx = clipIndexById.value.get(selectedClipId.value)
    return idx === undefined ? 0 : idx
  })

  const selectedClip = computed<Clip | null>(() => {
    const idx = selectedIndex.value
    return idx >= 0 ? (clips.value[idx] ?? null) : null
  })

  function matchesActiveFilter(clip: Clip): boolean {
    if (quickFilter.value === 'pins' && !clip.pinned) return false
    if (quickFilter.value === 'images' && clip.kind !== 'image') return false
    if (quickFilter.value === 'code' && clip.kind !== 'code') return false
    if (selectedCollection.value && !matchesCollectionFilter(clip.collection, selectedCollection.value)) return false
    return true
  }

  function buildFilter(): ClipFilter {
    const filter: ClipFilter = { limit: 2000 }
    if (quickFilter.value === 'pins') filter.pinned = true
    else if (quickFilter.value === 'images') filter.kind = 'image'
    else if (quickFilter.value === 'code') filter.kind = 'code'
    if (selectedCollection.value) filter.collection = selectedCollection.value
    return filter
  }

  function syncSelection(resetToFirst = false) {
    if (clips.value.length === 0) {
      selectedClipId.value = null
      return
    }
    if (resetToFirst || !selectedClipId.value || !clipIndexById.value.has(selectedClipId.value)) {
      selectedClipId.value = clips.value[0]?.id ?? null
    }
  }

  function selectFirstClip() {
    syncSelection(true)
  }

  function shouldGroupPinned(): boolean {
    return quickFilter.value === 'all'
      && searchQuery.value.trim().length === 0
      && clipSortOrder.value === 'pinned-first'
  }

  function orderClips(list: Clip[]): Clip[] {
    if (searchQuery.value.trim().length > 0) return list
    if (!shouldGroupPinned()) {
      return list.slice().sort((a, b) => b.updatedAt - a.updatedAt)
    }
    const pinned: Clip[] = []
    const recent: Clip[] = []
    for (const c of list) {
      if (c.pinned) pinned.push(c)
      else recent.push(c)
    }
    if (pinned.length === 0 || recent.length === 0) {
      return list.slice().sort((a, b) => b.updatedAt - a.updatedAt)
    }
    pinned.sort((a, b) => b.updatedAt - a.updatedAt)
    recent.sort((a, b) => b.updatedAt - a.updatedAt)
    return pinned.concat(recent)
  }

  function reorderClips() {
    clips.value = orderClips(clips.value)
    syncSelection()
  }

  function replaceLocalClip(updated: Clip) {
    const idx = clipIndexById.value.get(updated.id)
    if (idx === undefined) {
      prependOrBumpClip(updated)
      return
    }
    const next = clips.value.slice()
    next[idx] = updated
    clips.value = orderClips(next)
  }

  function prependOrBumpClip(clip: Clip): boolean {
    if (searchQuery.value.trim().length > 0) return false
    const matches = matchesActiveFilter(clip)
    const existingIdx = clipIndexById.value.get(clip.id)
    if (!matches) {
      if (existingIdx !== undefined) {
        const next = clips.value.slice()
        next.splice(existingIdx, 1)
        clips.value = next
        syncSelection()
      }
      return true
    }
    const next = clips.value.slice()
    if (existingIdx !== undefined) {
      next.splice(existingIdx, 1)
    }
    next.unshift(clip)
    if (next.length > 2000) next.length = 2000
    clips.value = orderClips(next)
    if (!selectedClipId.value) {
      selectedClipId.value = clip.id
    }
    return true
  }

  async function ensureClipLoaded(clipOrId: Clip | string): Promise<Clip | null> {
    const id = typeof clipOrId === 'string' ? clipOrId : clipOrId.id
    const current = getClipById(id) ?? (typeof clipOrId === 'string' ? null : clipOrId)
    if (current && !current.summary) return current
    const existing = hydratingPromises.get(id)
    if (existing) return existing

    const promise = (async (): Promise<Clip | null> => {
      try {
        const full = await bridge.getClip(id)
        if (full) {
          const hydrated = { ...full, summary: false }
          const latest = getClipById(id)
          if (!latest) return null
          if (!latest.summary && latest.updatedAt >= hydrated.updatedAt) {
            return latest
          }
          replaceLocalClip(hydrated)
          return hydrated
        }
        return current
      }
      catch {
        return current
      }
      finally {
        hydratingPromises.delete(id)
      }
    })()

    hydratingPromises.set(id, promise)
    return promise
  }

  watch(selectedClipId, (nextId) => {
    if (nextId) {
      const current = getClipById(nextId)
      if (current?.summary) {
        void ensureClipLoaded(nextId)
      }
    }
  }, { immediate: true })

  async function refreshClips(options?: { resetSelection?: boolean }) {
    const seq = ++refreshSeq
    const filter = buildFilter()
    const query = searchQuery.value.trim()
    try {
      const next = query ? await bridge.searchClipSummaries(query, filter) : await bridge.listClipSummaries(filter)
      if (seq !== refreshSeq) return
      // Preserve already-hydrated full clips when refreshing the list.
      const prevById = new Map<string, Clip>()
      for (const c of clips.value) {
        if (!c.summary) prevById.set(c.id, c)
      }
      const merged = next.map((item) => {
        const prev = prevById.get(item.id)
        if (prev && prev.updatedAt === item.updatedAt && prev.contentHash === item.contentHash) {
          return { ...prev, collection: item.collection, pinned: item.pinned, mcpShared: item.mcpShared }
        }
        return item
      })
      const ordered = orderClips(merged)
      const prevList = clips.value
      let unchanged = prevList.length === ordered.length
      if (unchanged) {
        for (let i = 0; i < ordered.length; i++) {
          const a = prevList[i]!
          const b = ordered[i]!
          if (
            a.id !== b.id
            || a.updatedAt !== b.updatedAt
            || a.contentHash !== b.contentHash
            || a.pinned !== b.pinned
            || a.collection !== b.collection
            || a.mcpShared !== b.mcpShared
            || a.summary !== b.summary
          ) {
            unchanged = false
            break
          }
        }
      }
      if (!unchanged) {
        clips.value = ordered
      }
      syncSelection(Boolean(options?.resetSelection))
      const active = selectedClip.value
      if (active?.summary) {
        void ensureClipLoaded(active.id)
      }
    }
    catch (err) {
      if (seq !== refreshSeq) return
      logClientError('clip.search', err, { hasQuery: query.length > 0 })
      toast.add({
        title: 'Could not load clips',
        description: formatUserError(err, 'Try again or restart Tote.'),
        color: 'error',
      })
    }
    finally {
      if (seq === refreshSeq) {
        loadingClips.value = false
      }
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

  async function refreshCollectionOrder() {
    try {
      collectionOrder.value = await bridge.getCollectionOrder()
    }
    catch {
      // Non-fatal metadata fetch.
    }
  }

  async function setCollectionOrder(order: string[]) {
    const previous = collectionOrder.value
    collectionOrder.value = order
    try {
      collectionOrder.value = await bridge.setCollectionOrder(order)
    }
    catch (err) {
      collectionOrder.value = previous
      toast.add({
        title: 'Could not save collection order',
        description: formatUserError(err, 'Try reordering again.'),
        color: 'error',
      })
    }
  }

  async function renameCollection(from: string, to: string): Promise<boolean> {
    try {
      const count = await bridge.renameCollection(from, to)
      if (selectedCollection.value && isDescendantOrSameCollection(from, selectedCollection.value)) {
        selectedCollection.value = rewriteCollectionPrefix(selectedCollection.value, from, to)
      }
      await Promise.all([refreshCollections(), refreshCollectionOrder(), refreshClips()])
      toast.add({
        title: 'Collection updated',
        description: count > 0 ? `Updated ${count} ${count === 1 ? 'clip' : 'clips'}.` : undefined,
      })
      return true
    }
    catch (err) {
      toast.add({
        title: 'Could not update collection',
        description: formatUserError(err, 'Choose a valid destination and try again.'),
        color: 'error',
      })
      return false
    }
  }

  async function deleteCollection(path: string): Promise<boolean> {
    try {
      const count = await bridge.deleteCollection(path)
      if (selectedCollection.value && isDescendantOrSameCollection(path, selectedCollection.value)) {
        selectedCollection.value = null
      }
      await Promise.all([refreshCollections(), refreshCollectionOrder(), refreshClips()])
      toast.add({
        title: 'Collection removed',
        description: count > 0 ? `Cleared from ${count} ${count === 1 ? 'clip' : 'clips'}. Clips were kept.` : undefined,
      })
      return true
    }
    catch (err) {
      toast.add({
        title: 'Could not remove collection',
        description: formatUserError(err, 'Try again in a moment.'),
        color: 'error',
      })
      return false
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

  async function resolveLatestClipboardText(excludeClipId?: string): Promise<string> {
    const latest = clips.value.find(c => c.id !== excludeClipId && c.kind !== 'image' && c.kind !== 'file')
    if (!latest) return ''
    if (!latest.summary) return latest.content
    const hydrated = await ensureClipLoaded(latest)
    return hydrated && !hydrated.summary ? hydrated.content : ''
  }

  async function pasteClip(clip: Clip, options?: PasteOptions) {
    const startedAt = nowMs()
    try {
      if (!options?.skipTemplate && clip.pinned && (clip.kind === 'text' || clip.kind === 'code')) {
        const fullClip = clip.summary ? (await bridge.getClip(clip.id)) ?? clip : clip
        const vars = extractTemplateVariables(fullClip.content)
        if (vars.length > 0 && onTemplateFillRequested) {
          onTemplateFillRequested(fullClip, options)
          return
        }
        if (hasTemplatePlaceholders(fullClip.content)) {
          const clipboardText = fullClip.content.includes('{{clipboard}}')
            ? await resolveLatestClipboardText(fullClip.id)
            : ''
          const rendered = renderTemplate(fullClip.content, {}, { clipboard: clipboardText })
          await writeSystemClipboard(rendered)
          triggerClipPulse(fullClip.id)
          triggerClipCopied(fullClip.id)
          toast.add({ title: 'Snippet rendered and copied' })
          return
        }
      }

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
      else if (res.reason === 'windows-focus-not-restored') {
        triggerClipPulse(clip.id)
        triggerClipCopied(clip.id)
        toast.add({ title: 'Copied. Switch to your app and press Ctrl+V.' })
      }
      else if (res.reason === 'windows-clipboard-only') {
        triggerClipPulse(clip.id)
        triggerClipCopied(clip.id)
        toast.add({ title: 'Copied. Press Ctrl+V to paste.' })
      }
      else if (res.reason === 'macos-accessibility-required') {
        triggerClipPulse(clip.id)
        triggerClipCopied(clip.id)
        toast.add({
          title: 'Copied. Press Cmd+V to paste.',
          description: 'Enable Tote in System Settings → Privacy & Security → Accessibility for auto-paste.',
        })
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

  async function restoreClips(snapshots: Clip[]) {
    if (snapshots.length === 0) return
    let lastRestored: Clip | null = null
    let restoredCount = 0
    let lastErr: unknown = null
    for (const snapshot of snapshots) {
      try {
        lastRestored = await bridge.restoreClip(snapshot)
        restoredCount += 1
      }
      catch (err) {
        lastErr = err
        logClientError('clip.restore', err, { clip: { id: snapshot.id, kind: snapshot.kind } })
      }
    }
    if (restoredCount > 0) {
      await refreshClips()
      if (lastRestored) {
        selectedClipId.value = lastRestored.id
      }
      void refreshCollections()
      onMcpChanged()
      toast.add({
        title: restoredCount === 1 ? 'Clip restored' : `${restoredCount} clips restored`,
      })
    }
    if (lastErr && restoredCount < snapshots.length) {
      toast.add({
        title: restoredCount === 0 ? 'Could not restore clip' : 'Could not restore all clips',
        description: formatUserError(lastErr, 'Try again in a moment.'),
        color: 'error',
      })
    }
  }

  async function restoreClip(snapshot: Clip) {
    await restoreClips([snapshot])
  }

  async function deleteClip(clip: Clip) {
    if (inFlightDeletes.has(clip.id)) return
    inFlightDeletes.add(clip.id)
    try {
      // Hydrate summary rows before deleting so Undo never restores an empty-content shell.
      let snapshot: Clip = { ...clip }
      if (snapshot.summary) {
        const hydrated = await ensureClipLoaded(snapshot)
        if (hydrated && !hydrated.summary) {
          snapshot = { ...hydrated }
        }
        else {
          const fetched = await bridge.getClip(snapshot.id).catch(() => null)
          if (fetched) {
            snapshot = { ...fetched, summary: false }
          }
        }
      }

      const ok = await bridge.deleteClip(clip.id)
      if (ok) {
        const idx = clipIndexById.value.get(clip.id) ?? -1
        const next = clips.value.slice()
        if (idx !== -1) next.splice(idx, 1)
        clips.value = next
        onBundleRemove(clip.id)
        if (selectedClipId.value === clip.id) {
          const nextIdx = Math.min(Math.max(idx, 0), next.length - 1)
          selectedClipId.value = next[nextIdx]?.id ?? null
        }
        if (snapshot.kind === 'image' && (snapshot.imagePath || snapshot.originalImagePath)) {
          scheduleImageCleanup(snapshot.id, [snapshot.imagePath, snapshot.originalImagePath])
        }
        deletedBatch.count += 1
        if (!snapshot.summary) {
          deletedBatch.restorable.push(snapshot)
        }
        const batchCount = deletedBatch.count
        const restorableCount = deletedBatch.restorable.length
        toast.add({
          id: DELETE_TOAST_ID,
          title: batchCount === 1 ? 'Clip deleted' : `${batchCount} clips deleted`,
          // Toggle duration by 1ms on consecutive deletes so Reka UI resets the auto-dismiss timer.
          duration: 3200 + (batchCount % 2),
          'onUpdate:open': (open: boolean) => {
            if (!open) clearDeletedBatch()
          },
          actions: restorableCount > 0
            ? [
                {
                  label: 'Undo',
                  color: 'neutral',
                  variant: 'soft',
                  onClick: () => {
                    const toRestore = deletedBatch.restorable.slice()
                    if (toRestore.length === 0) return
                    clearDeletedBatch()
                    for (const item of toRestore) {
                      cancelPendingImageCleanup(item.id)
                    }
                    void restoreClips(toRestore)
                  },
                },
              ]
            : undefined,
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
      onMcpChanged()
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
      const colLabel = updated.collection
        ? (updated.collection.length > 32 ? `${updated.collection.slice(0, 29)}...` : updated.collection)
        : null
      toast.add({ title: colLabel ? `Clip moved to ${colLabel}` : 'Clip removed from collection' })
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

  async function replaceClipWithUndo(
    clip: Clip,
    nextContent: string,
    opts: { label: string, icon?: string, copy?: boolean, toastTitle?: string },
  ): Promise<boolean> {
    const icon = opts.icon ?? 'i-coolicons-magic-wand-round'
    const shouldCopy = opts.copy !== false
    if (nextContent === clip.content) {
      if (shouldCopy) {
        await writeSystemClipboard(nextContent)
        triggerClipPulse(clip.id)
        triggerClipCopied(clip.id)
      }
      const existingSteps = clipUndoStacks.get(clip.id)?.length ?? 0
      transformReceipt.value = {
        clipId: clip.id,
        label: opts.label,
        icon,
        steps: existingSteps,
        canUndo: existingSteps > 0,
      }
      if (!previewOpen.value) {
        toast.add({ title: opts.toastTitle ?? opts.label })
      }
      else {
        announce?.(opts.label)
      }
      return true
    }

    const previous = clip.content
    const ok = await updateClipContent(clip, nextContent, { silent: true })
    if (!ok) return false

    const stack = clipUndoStacks.get(clip.id) ?? []
    stack.push(previous)
    if (stack.length > 15) stack.shift()
    clipUndoStacks.set(clip.id, stack)

    if (shouldCopy) {
      await writeSystemClipboard(nextContent)
      triggerClipPulse(clip.id)
      triggerClipCopied(clip.id)
    }

    transformReceipt.value = {
      clipId: clip.id,
      label: opts.label,
      icon,
      steps: stack.length,
      canUndo: true,
    }

    if (!previewOpen.value) {
      toast.add({
        title: opts.toastTitle ?? opts.label,
        actions: [
          {
            label: 'Undo',
            color: 'neutral',
            variant: 'soft',
            onClick: () => {
              void undoLastTransform(clip.id)
            },
          },
        ],
      })
    }
    else {
      announce?.(opts.label)
    }
    return true
  }

  async function undoLastTransform(clipId?: string) {
    const targetId = clipId ?? transformReceipt.value?.clipId ?? selectedClipId.value
    if (!targetId || undoingTransform) return
    const stack = clipUndoStacks.get(targetId)
    if (!stack || stack.length === 0) return

    undoingTransform = true
    const previous = stack.pop()!
    try {
      const updated = await bridge.updateClipContent(targetId, previous)
      replaceLocalClip(updated)
      await writeSystemClipboard(previous).catch(() => {})
      if (stack.length === 0) {
        clipUndoStacks.delete(targetId)
        if (transformReceipt.value?.clipId === targetId) {
          transformReceipt.value = null
        }
      }
      else {
        transformReceipt.value = {
          clipId: targetId,
          label: 'Reverted previous step',
          icon: 'i-coolicons-undo-round',
          steps: stack.length,
          canUndo: true,
        }
      }
      if (!previewOpen.value) {
        toast.add({ title: 'Transform undone' })
      }
      else {
        announce?.('Transform undone')
      }
    }
    catch (err) {
      stack.push(previous)
      toast.add({
        title: 'Could not undo transform',
        description: formatUserError(err, 'Try again in a moment.'),
        color: 'error',
      })
    }
    finally {
      undoingTransform = false
    }
  }

  const REDACTION_CATEGORY_LABELS: Record<string, string> = {
    PRIVATE_KEY: 'private key',
    BEARER_TOKEN: 'bearer token',
    BASIC_AUTH: 'Basic auth',
    JWT: 'JWT',
    API_KEY: 'API key',
    URL_PASSWORD: 'URL password',
    SECRET: 'secret',
    PAYMENT: 'payment info',
  }

  function formatRedactionSummary(count: number, categories: string[]): string {
    if (count === 0) return 'No secrets found'
    const noun = count === 1 ? 'item' : 'items'
    const uniqueCats = Array.from(new Set(categories)).map(cat => REDACTION_CATEGORY_LABELS[cat] ?? cat)
    return uniqueCats.length > 0
      ? `Masked ${count} ${noun}: ${uniqueCats.join(', ')}`
      : `Masked ${count} ${noun}`
  }

  const TRANSFORM_LABELS: Partial<Record<TransformId, string>> = {
    'fix-wrapped-lines': 'Unwrapped and copied',
    'json-pretty': 'Formatted JSON and copied',
    'html-to-markdown': 'Converted to Markdown and copied',
    'plain-text': 'Stripped formatting and copied',
    'sort-dedupe-lines': 'Sorted unique lines and copied',
    'strip-tracking': 'Cleaned URL and copied',
    'wrap-code-fence': 'Wrapped as code block and copied',
    'url-decode': 'Decoded URL and copied',
    'base64-decode': 'Decoded Base64 and copied',
  }

  async function applyTransform(clip: Clip, transformId: TransformId, mode: 'copy' | 'replace' = 'replace') {
    const startedAt = nowMs()
    const targetClip = (clip.summary ? await ensureClipLoaded(clip) : clip) ?? clip
    if (targetClip.summary) {
      toast.add({
        title: 'Could not load clip',
        description: 'Try selecting the clip again before running a transform.',
        color: 'error',
      })
      return
    }
    try {
      let output: string
      let redactedCount: number | undefined
      let redactedCategories: string[] | undefined

      if (transformId === 'redact-secrets') {
        const res = redactSecrets(targetClip.content)
        output = res.output
        redactedCount = res.count
        redactedCategories = res.categories
      }
      else {
        output = await runTransform(transformId, targetClip.content, {
          language: targetClip.language,
          htmlContent: targetClip.htmlContent,
        })
      }

      if (transformId === 'redact-secrets') {
        const summary = formatRedactionSummary(redactedCount ?? 0, redactedCategories ?? [])
        if (mode === 'replace') {
          await replaceClipWithUndo(targetClip, output, {
            label: (redactedCount ?? 0) > 0 ? `${summary}, copied` : summary,
            icon: 'i-coolicons-shield-check-round',
            copy: true,
            toastTitle: (redactedCount ?? 0) > 0 ? 'Redacted and copied' : 'No secrets found',
          })
        }
        else {
          await writeSystemClipboard(output)
          triggerClipPulse(targetClip.id)
          triggerClipCopied(targetClip.id)
          toast.add({
            title: (redactedCount ?? 0) > 0 ? 'Redacted and copied' : 'Copied (no secrets found)',
            description: (redactedCount ?? 0) > 0 ? summary : undefined,
          })
        }
      }
      else if (mode === 'replace') {
        const label = TRANSFORM_LABELS[transformId] ?? 'Transformed and copied'
        await replaceClipWithUndo(targetClip, output, {
          label,
          icon: 'i-coolicons-magic-wand-round',
          copy: true,
        })
      }
      else {
        await writeSystemClipboard(output)
        triggerClipPulse(targetClip.id)
        triggerClipCopied(targetClip.id)
        toast.add({ title: TRANSFORM_LABELS[transformId] ?? 'Transformed and copied' })
      }

      logClientEvent(transformId === 'redact-secrets' ? 'clip.redact' : 'clip.transform', {
        clip: { id: targetClip.id, kind: targetClip.kind, byteSize: targetClip.byteSize },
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
        clip: { id: targetClip.id, kind: targetClip.kind },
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
    collectionOrder,
    selectedClipId,
    selectedIndex,
    selectedClip,
    ocrStatus,
    ocrRunningId,
    pulsedClipId,
    copiedClipId,
    transformReceipt,
    triggerClipPulse,
    triggerClipCopied,
    clearTransformReceipt,
    replaceClipWithUndo,
    undoLastTransform,
    refreshClips,
    selectFirstClip,
    refreshCollections,
    refreshCollectionOrder,
    setCollectionOrder,
    renameCollection,
    deleteCollection,
    ensureClipLoaded,
    getClipById,
    replaceClip: replaceLocalClip,
    reorderClips,
    prependOrBumpClip,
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
