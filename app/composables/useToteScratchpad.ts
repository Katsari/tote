import { computed, ref, type Ref } from 'vue'
import type { Clip, Scratchpad, ToteTab, TransformId } from '~/types/tote'
import { compileContextBundle } from '~/utils/bundle'
import { recordMcpAudit } from '~/utils/audit'
import { formatUserError } from '~/utils/format'
import { elapsedMs, logClientError, logClientEvent, nowMs } from '~/utils/logger'
import { formatRedactionSummary, redactSecrets, runTransform } from '~/utils/transforms'
import type { ToteBridge } from '~/composables/useToteBridge'
import { writeSystemClipboard } from '~/composables/useToteBridge'

export const MAX_SCRATCHPAD_TABS = 5
export const SCRATCHPAD_AUTOSAVE_MS = 400

export type ScratchpadSaveState = 'idle' | 'saving' | 'saved' | 'error'

const SCRATCHPAD_TRANSFORM_LABELS: Partial<Record<TransformId, string>> = {
  'fix-wrapped-lines': 'Lines unwrapped',
  'json-pretty': 'Formatted JSON',
  'html-to-markdown': 'Converted to Markdown',
  'plain-text': 'Formatting stripped',
  'sort-dedupe-lines': 'Sorted unique lines',
  'strip-tracking': 'Tracking parameters removed',
  'wrap-code-fence': 'Wrapped as code block',
  'url-decode': 'Decoded URL',
  'base64-decode': 'Decoded Base64',
}

export interface UseToteScratchpadDeps {
  bridge: ToteBridge
  toast: ReturnType<typeof useToast>
  getClipById: (id: string) => Clip | undefined
  activeTab: Ref<ToteTab>
  onBundleClipCreated: (clip: Clip) => void
  onShareBundleClip?: (clip: Clip) => Promise<void>
}

export function useToteScratchpad({ bridge, toast, getClipById, activeTab, onBundleClipCreated, onShareBundleClip }: UseToteScratchpadDeps) {
  const scratchpads = ref<Scratchpad[]>([])
  const activeScratchpadId = ref<string>('')
  const activeScratchpadLanguage = ref<string | null>(null)
  const scratchpadDrafts = ref<Record<string, string>>({})
  const scratchpadSaveStates = ref<Record<string, ScratchpadSaveState>>({})
  const pendingSaveTimers = new Map<string, ReturnType<typeof setTimeout>>()
  const padRevisions = new Map<string, number>()
  const bundleClipIds = ref<string[]>([])
  const compilingBundle = ref(false)

  const activeScratchpad = computed<Scratchpad | null>(() =>
    scratchpads.value.find(p => p.id === activeScratchpadId.value)
    ?? scratchpads.value[0]
    ?? null,
  )

  function hasScratchpadDraft(id: string): boolean {
    return Object.prototype.hasOwnProperty.call(scratchpadDrafts.value, id)
  }

  function getScratchpadContent(id: string): string {
    if (hasScratchpadDraft(id)) {
      return scratchpadDrafts.value[id] ?? ''
    }
    return scratchpads.value.find(p => p.id === id)?.content ?? ''
  }

  const activeScratchpadContent = computed<string>(() => {
    const pad = activeScratchpad.value
    return pad ? getScratchpadContent(pad.id) : ''
  })

  const activeScratchpadSaveState = computed<ScratchpadSaveState>(() => {
    const pad = activeScratchpad.value
    return pad ? (scratchpadSaveStates.value[pad.id] ?? 'idle') : 'idle'
  })

  function bumpPadRevision(id: string): number {
    const next = (padRevisions.get(id) ?? 0) + 1
    padRevisions.set(id, next)
    return next
  }

  function setPadSaveState(id: string, state: ScratchpadSaveState) {
    scratchpadSaveStates.value = {
      ...scratchpadSaveStates.value,
      [id]: state,
    }
  }

  function clearPadSaveState(id: string) {
    if (!Object.prototype.hasOwnProperty.call(scratchpadSaveStates.value, id)) return
    const next = { ...scratchpadSaveStates.value }
    delete next[id]
    scratchpadSaveStates.value = next
  }

  function cancelPendingSaveTimer(id: string) {
    const timer = pendingSaveTimers.get(id)
    if (timer) {
      clearTimeout(timer)
      pendingSaveTimers.delete(id)
    }
  }

  function setScratchpadDraft(id: string, content: string) {
    if (!id) return
    scratchpadDrafts.value = {
      ...scratchpadDrafts.value,
      [id]: content,
    }
  }

  function clearScratchpadDraft(id: string) {
    if (!hasScratchpadDraft(id)) return
    const next = { ...scratchpadDrafts.value }
    delete next[id]
    scratchpadDrafts.value = next
  }

  async function loadScratchpads() {
    try {
      scratchpads.value = await bridge.listScratchpads()
    }
    catch (err) {
      toast.add({
        title: 'Could not load tabs',
        description: formatUserError(err, 'Try reopening Scratchpad.'),
        color: 'error',
      })
    }
  }

  async function saveScratchpad(
    id: string,
    content: string,
    title?: string | null,
    pinned?: boolean | null,
    opts?: { expectedRevision?: number },
  ) {
    cancelPendingSaveTimer(id)
    const rev = opts?.expectedRevision ?? bumpPadRevision(id)
    const updated = await bridge.saveScratchpad(id, content, title, pinned)
    if (padRevisions.get(id) !== rev) {
      return updated
    }
    const idx = scratchpads.value.findIndex(p => p.id === id)
    if (idx !== -1) scratchpads.value[idx] = updated
    clearScratchpadDraft(id)
    setPadSaveState(id, 'saved')
    return updated
  }

  async function flushScratchpadSave(id?: string): Promise<void> {
    if (id) {
      const hasTimer = pendingSaveTimers.has(id)
      cancelPendingSaveTimer(id)
      if (!hasTimer || !hasScratchpadDraft(id)) return
      const content = scratchpadDrafts.value[id] ?? ''
      const rev = padRevisions.get(id) ?? bumpPadRevision(id)
      try {
        await saveScratchpad(id, content, undefined, undefined, { expectedRevision: rev })
      }
      catch (err) {
        if (padRevisions.get(id) === rev) {
          setPadSaveState(id, 'error')
          toast.add({
            title: 'Could not save tab',
            description: formatUserError(err, 'Try saving again.'),
            color: 'error',
          })
        }
      }
      return
    }

    const pendingIds = Array.from(pendingSaveTimers.keys())
    await Promise.all(pendingIds.map(padId => flushScratchpadSave(padId)))
  }

  function updateScratchpadContent(id: string, content: string) {
    if (!id) return
    bumpPadRevision(id)
    setScratchpadDraft(id, content)
    setPadSaveState(id, 'saving')
    cancelPendingSaveTimer(id)
    const timer = setTimeout(() => {
      void flushScratchpadSave(id)
    }, SCRATCHPAD_AUTOSAVE_MS)
    pendingSaveTimers.set(id, timer)
  }

  async function createScratchpad(title: string) {
    const created = await bridge.createScratchpad(title)
    scratchpads.value.push(created)
    return created
  }

  async function deleteScratchpad(id: string) {
    cancelPendingSaveTimer(id)
    const ok = await bridge.deleteScratchpad(id)
    if (ok) {
      scratchpads.value = scratchpads.value.filter(p => p.id !== id)
      clearScratchpadDraft(id)
      clearPadSaveState(id)
      padRevisions.delete(id)
    }
    return ok
  }

  async function replaceScratchpadWithUndo(
    padId: string,
    nextContent: string,
    opts?: {
      label?: string
      toastTitle?: string
      noChangeTitle?: string
      description?: string
    },
  ): Promise<boolean> {
    const pad = scratchpads.value.find(p => p.id === padId)
    if (!pad) return false
    const previous = getScratchpadContent(padId)
    if (nextContent === previous) {
      toast.add({
        title: opts?.noChangeTitle ?? 'No changes needed',
        description: opts?.description,
      })
      return false
    }

    const hadUnsavedDraft = hasScratchpadDraft(padId)
    const hadPendingTimer = pendingSaveTimers.has(padId)
    cancelPendingSaveTimer(padId)
    const rev = bumpPadRevision(padId)

    try {
      await saveScratchpad(padId, nextContent, undefined, undefined, { expectedRevision: rev })
    }
    catch (err) {
      if (padRevisions.get(padId) === rev && (hadUnsavedDraft || hadPendingTimer)) {
        setPadSaveState(padId, 'error')
      }
      toast.add({
        title: 'Could not update tab',
        description: formatUserError(err, 'Try again in a moment.'),
        color: 'error',
      })
      return false
    }

    if (padRevisions.get(padId) !== rev) {
      return false
    }

    let undone = false
    toast.add({
      title: opts?.toastTitle ?? opts?.label ?? 'Tab updated',
      description: opts?.description,
      duration: 5000,
      actions: [
        {
          label: 'Undo',
          color: 'neutral',
          variant: 'soft',
          onClick: async () => {
            if (undone) return
            if (!scratchpads.value.some(p => p.id === padId)) {
              toast.add({ title: 'Tab was closed' })
              return
            }
            if (getScratchpadContent(padId) !== nextContent) {
              toast.add({ title: 'Tab changed since transform. Kept your edits.' })
              return
            }
            undone = true
            const undoRev = bumpPadRevision(padId)
            try {
              await saveScratchpad(padId, previous, undefined, undefined, { expectedRevision: undoRev })
              toast.add({ title: 'Changes reverted' })
            }
            catch (err) {
              undone = false
              toast.add({
                title: 'Could not undo change',
                description: formatUserError(err, 'Try editing the tab manually.'),
                color: 'error',
              })
            }
          },
        },
      ],
    })
    return true
  }

  async function applyScratchpadTransform(
    padId: string,
    transformId: TransformId,
    opts?: { language?: string | null },
  ): Promise<boolean> {
    const startedAt = nowMs()
    const current = getScratchpadContent(padId)
    if (!current.trim()) return false

    try {
      let output: string
      let redactedCount: number | undefined
      let redactedCategories: string[] | undefined

      if (transformId === 'redact-secrets') {
        const res = redactSecrets(current)
        output = res.output
        redactedCount = res.count
        redactedCategories = res.categories
      }
      else {
        output = await runTransform(transformId, current, {
          language: opts?.language ?? null,
        })
      }

      if (getScratchpadContent(padId) !== current) {
        toast.add({ title: 'Tab changed during transform. Kept your edits.' })
        return false
      }

      let applied: boolean
      if (transformId === 'redact-secrets') {
        const summary = formatRedactionSummary(redactedCount ?? 0, redactedCategories ?? [])
        applied = await replaceScratchpadWithUndo(padId, output, {
          toastTitle: 'Secrets redacted',
          noChangeTitle: 'No secrets found',
          description: (redactedCount ?? 0) > 0 ? summary : undefined,
        })
      }
      else {
        applied = await replaceScratchpadWithUndo(padId, output, {
          toastTitle: SCRATCHPAD_TRANSFORM_LABELS[transformId] ?? 'Tab transformed',
          noChangeTitle: 'No changes needed',
        })
      }

      logClientEvent('scratchpad.transform', {
        transformId,
        durationMs: elapsedMs(startedAt),
        changed: applied,
        redactedCount,
        inputLength: current.length,
        outputLength: output.length,
      })
      return applied
    }
    catch (err) {
      logClientError('scratchpad.transform', err, {
        transformId,
        durationMs: elapsedMs(startedAt),
      })
      toast.add({
        title: 'Transform failed',
        description: formatUserError(err, 'Check that the tab matches the transform format.'),
        color: 'error',
      })
      return false
    }
  }

  async function openTextInScratchpad(content: string, title = 'AI Summary'): Promise<Scratchpad | null> {
    const trimmed = content.trim()
    if (!trimmed) return null
    try {
      await flushScratchpadSave()
      // Refresh first so edits written via MCP while Clips was active are not overwritten.
      scratchpads.value = await bridge.listScratchpads()
      const emptyPad = scratchpads.value.find(p => !getScratchpadContent(p.id).trim())
      let target: Scratchpad
      let appended = false
      if (emptyPad) {
        const nextTitle = /^Tab \d+$/.test(emptyPad.title.trim()) ? title : emptyPad.title
        target = await saveScratchpad(emptyPad.id, trimmed, nextTitle)
      }
      else if (scratchpads.value.length < MAX_SCRATCHPAD_TABS) {
        const created = await createScratchpad(title)
        target = await saveScratchpad(created.id, trimmed, title)
      }
      else {
        const current = scratchpads.value.find(p => p.id === activeScratchpadId.value)
          ?? scratchpads.value[0]!
        const currentContent = getScratchpadContent(current.id)
        const merged = `${currentContent.trimEnd()}\n\n---\n\n${trimmed}`
        target = await saveScratchpad(current.id, merged)
        appended = true
      }
      activeScratchpadId.value = target.id
      activeTab.value = 'scratchpad'
      toast.add({ title: appended ? `Appended to "${target.title}"` : 'Opened in Scratchpad' })
      return target
    }
    catch (err) {
      toast.add({
        title: 'Could not open in Scratchpad',
        description: formatUserError(err, 'Try copying the result instead.'),
        color: 'error',
      })
      return null
    }
  }

  function removeBundleClip(clipId: string) {
    bundleClipIds.value = bundleClipIds.value.filter(id => id !== clipId)
  }

  function toggleBundleClip(clip: Clip) {
    if (bundleClipIds.value.includes(clip.id)) {
      removeBundleClip(clip.id)
      return
    }
    bundleClipIds.value = [...bundleClipIds.value, clip.id]
  }

  function clearBundleSelection() {
    bundleClipIds.value = []
  }

  async function compileAndSaveBundle(note?: string): Promise<string | null> {
    if (compilingBundle.value) return null
    compilingBundle.value = true
    try {
      const selected: Clip[] = []
      for (const id of bundleClipIds.value) {
        const local = getClipById(id)
        const found = (local && !local.summary) ? local : await bridge.getClip(id)
        if (found) selected.push(found)
      }
      if (selected.length < 2) {
        toast.add({
          title: 'Pick at least 2 clips',
          description: 'Press Ctrl+B on clips or right-click and choose Add to bundle.',
        })
        return null
      }
      const compiled = compileContextBundle(selected, note)
      const created = await bridge.createBundleClip(compiled.markdown)
      bundleClipIds.value = []
      let copied = false
      try {
        await writeSystemClipboard(created.content)
        copied = true
      }
      catch {
        copied = false
      }
      logClientEvent('bundle.compile', {
        clipCount: compiled.clipCount,
        redactedCount: compiled.redactedCount,
        byteSize: created.content.length,
        copied,
      })
      recordMcpAudit({
        action: 'mcp.bundle.export',
        actor: { id: 'local-user', type: 'user' },
        target: { type: 'bundle', id: created.id },
        outcome: 'success',
      }, { clipCount: compiled.clipCount, redactedCount: compiled.redactedCount })
      onBundleClipCreated(created)
      let shared = false
      toast.add({
        title: copied ? 'Bundle created and copied' : 'Bundle created',
        description: compiled.redactedCount > 0
          ? `${compiled.clipCount} clips, ${compiled.redactedCount} ${compiled.redactedCount === 1 ? 'secret' : 'secrets'} redacted.`
          : `${compiled.clipCount} clips.`,
        duration: 5000,
        actions: onShareBundleClip
          ? [
              {
                label: 'Share with agents',
                color: 'neutral',
                variant: 'soft',
                onClick: () => {
                  if (shared || getClipById(created.id)?.mcpShared) return
                  shared = true
                  void onShareBundleClip(created)
                },
              },
            ]
          : undefined,
      })
      return created.content
    }
    finally {
      compilingBundle.value = false
    }
  }

  function dispose() {
    for (const timer of pendingSaveTimers.values()) {
      clearTimeout(timer)
    }
    pendingSaveTimers.clear()
  }

  return {
    scratchpads,
    activeScratchpadId,
    activeScratchpadLanguage,
    activeScratchpad,
    activeScratchpadContent,
    activeScratchpadSaveState,
    bundleClipIds,
    compilingBundle,
    getScratchpadContent,
    updateScratchpadContent,
    flushScratchpadSave,
    loadScratchpads,
    saveScratchpad,
    createScratchpad,
    deleteScratchpad,
    replaceScratchpadWithUndo,
    applyScratchpadTransform,
    openTextInScratchpad,
    removeBundleClip,
    toggleBundleClip,
    clearBundleSelection,
    compileAndSaveBundle,
    dispose,
  }
}
