import { ref, type Ref } from 'vue'
import type { Clip, Scratchpad, ToteTab } from '~/types/tote'
import { compileContextBundle } from '~/utils/bundle'
import { recordMcpAudit } from '~/utils/audit'
import { formatUserError } from '~/utils/format'
import { logClientEvent } from '~/utils/logger'
import type { ToteBridge } from '~/composables/useToteBridge'
import { writeSystemClipboard } from '~/composables/useToteBridge'

export interface UseToteScratchpadDeps {
  bridge: ToteBridge
  toast: ReturnType<typeof useToast>
  getClipById: (id: string) => Clip | undefined
  activeTab: Ref<ToteTab>
  onBundleClipCreated: (clip: Clip) => void
}

export function useToteScratchpad({ bridge, toast, getClipById, activeTab, onBundleClipCreated }: UseToteScratchpadDeps) {
  const scratchpads = ref<Scratchpad[]>([])
  const activeScratchpadId = ref<string>('')
  const bundleClipIds = ref<string[]>([])
  const activeBundle = ref<string | null>(null)
  const compilingBundle = ref(false)
  let clearingBundle = false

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

  async function saveScratchpad(id: string, content: string, title?: string | null, pinned?: boolean | null) {
    const updated = await bridge.saveScratchpad(id, content, title, pinned)
    const idx = scratchpads.value.findIndex(p => p.id === id)
    if (idx !== -1) scratchpads.value[idx] = updated
    return updated
  }

  async function createScratchpad(title: string) {
    const created = await bridge.createScratchpad(title)
    scratchpads.value.push(created)
    return created
  }

  async function deleteScratchpad(id: string) {
    const ok = await bridge.deleteScratchpad(id)
    if (ok) {
      scratchpads.value = scratchpads.value.filter(p => p.id !== id)
    }
    return ok
  }

  async function openTextInScratchpad(content: string, title = 'AI Summary'): Promise<Scratchpad | null> {
    const trimmed = content.trim()
    if (!trimmed) return null
    try {
      // Refresh first so edits written via MCP while Clips was active are not overwritten.
      scratchpads.value = await bridge.listScratchpads()
      const emptyPad = scratchpads.value.find(p => !p.content.trim())
      let target: Scratchpad
      let appended = false
      if (emptyPad) {
        const nextTitle = /^Tab \d+$/.test(emptyPad.title.trim()) ? title : emptyPad.title
        target = await saveScratchpad(emptyPad.id, trimmed, nextTitle)
      }
      else if (scratchpads.value.length < 5) {
        const created = await createScratchpad(title)
        target = await saveScratchpad(created.id, trimmed, title)
      }
      else {
        const current = scratchpads.value.find(p => p.id === activeScratchpadId.value)
          ?? scratchpads.value[0]!
        const merged = `${current.content.trimEnd()}\n\n---\n\n${trimmed}`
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

  async function saveActiveBundle(markdown: string) {
    const normalized = markdown.trim() ? markdown : ''
    await bridge.saveActiveBundle(normalized)
    activeBundle.value = normalized || null
  }

  async function refreshActiveBundle() {
    try {
      activeBundle.value = await bridge.getActiveBundle()
    }
    catch {
      // Non-fatal metadata fetch.
    }
  }

  async function clearActiveBundle() {
    if (clearingBundle) return
    clearingBundle = true
    const previous = activeBundle.value
    try {
      await saveActiveBundle('')
      let undone = false
      toast.add({
        title: 'Active bundle cleared',
        description: 'Agents can no longer read it.',
        duration: 5000,
        actions: previous
          ? [
              {
                label: 'Undo',
                color: 'neutral',
                variant: 'soft',
                onClick: () => {
                  if (undone) return
                  undone = true
                  void saveActiveBundle(previous)
                },
              },
            ]
          : undefined,
      })
    }
    finally {
      clearingBundle = false
    }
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
      activeBundle.value = created.content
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
      toast.add({
        title: copied ? 'Bundle created and copied' : 'Bundle created',
        description: compiled.redactedCount > 0
          ? `${compiled.clipCount} clips, ${compiled.redactedCount} ${compiled.redactedCount === 1 ? 'secret' : 'secrets'} redacted.`
          : `${compiled.clipCount} clips.`,
      })
      return created.content
    }
    finally {
      compilingBundle.value = false
    }
  }

  return {
    scratchpads,
    activeScratchpadId,
    bundleClipIds,
    activeBundle,
    compilingBundle,
    loadScratchpads,
    saveScratchpad,
    createScratchpad,
    deleteScratchpad,
    openTextInScratchpad,
    removeBundleClip,
    toggleBundleClip,
    clearBundleSelection,
    saveActiveBundle,
    refreshActiveBundle,
    clearActiveBundle,
    compileAndSaveBundle,
  }
}
