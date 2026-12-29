import { ref } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Clip, ClipSortOrder } from '~/types/tote'
import type { ToteBridge } from '~/composables/useToteBridge'
import { useToteClips } from '~/composables/useToteClips'

const clipboardMocks = vi.hoisted(() => ({
  writeSystemClipboard: vi.fn(async () => {}),
}))

vi.mock('~/composables/useToteBridge', async (importOriginal) => {
  const actual = await importOriginal<typeof import('~/composables/useToteBridge')>()
  return {
    ...actual,
    writeSystemClipboard: clipboardMocks.writeSystemClipboard,
  }
})

vi.mock('evlog/client', () => ({
  log: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}))

function makeClip(overrides: Partial<Clip>): Clip {
  return {
    id: 'clip-1',
    kind: 'text',
    content: 'hello world',
    preview: 'hello world',
    language: null,
    imagePath: null,
    width: null,
    height: null,
    byteSize: 11,
    ocrText: null,
    sourceApp: 'Ghostty',
    contentHash: 'hash-1',
    pinned: false,
    collection: null,
    mcpShared: false,
    expiresAt: null,
    createdAt: 1000,
    updatedAt: 1000,
    summary: false,
    ...overrides,
  }
}

describe('useToteClips core actions', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    clipboardMocks.writeSystemClipboard.mockClear()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('hydrates summary clips before deleting, restores full content on Undo, and omits Undo when hydration fails', async () => {
    const summaryClip = makeClip({
      id: 'c-sum',
      content: '',
      preview: 'secret note...',
      byteSize: 42,
      summary: true,
    })
    const fullClip = makeClip({
      id: 'c-sum',
      content: 'full untruncated clip content',
      preview: 'secret note...',
      byteSize: 42,
      summary: false,
    })

    const toastAdd = vi.fn()
    const restoreClip = vi.fn(async (snapshot: Clip) => snapshot)
    const bridge = {
      getClip: vi.fn(async (id: string) => (id === 'c-sum' ? fullClip : null)),
      deleteClip: vi.fn(async () => true),
      restoreClip,
      listClipSummaries: vi.fn(async () => [fullClip]),
      listCollections: vi.fn(async () => []),
      cleanupOrphanedImage: vi.fn(async () => {}),
    } as unknown as ToteBridge

    const store = useToteClips({
      bridge,
      toast: { add: toastAdd } as unknown as ReturnType<typeof useToast>,
      previewOpen: ref(false),
      clipSortOrder: ref<ClipSortOrder>('pinned-first'),
      onBundleRemove: vi.fn(),
      onMcpChanged: vi.fn(),
    })
    store.clips.value = [summaryClip]

    await store.deleteClip(summaryClip)

    expect(bridge.deleteClip).toHaveBeenCalledWith('c-sum')
    const deleteToast = toastAdd.mock.calls[0]![0] as { actions?: Array<{ label: string, onClick: () => void }> }
    const undoAction = deleteToast.actions?.find(a => a.label === 'Undo')
    expect(undoAction).toBeDefined()

    undoAction!.onClick()
    await Promise.resolve()
    await Promise.resolve()
    expect(restoreClip).toHaveBeenCalledWith(expect.objectContaining({
      id: 'c-sum',
      content: 'full untruncated clip content',
      summary: false,
    }))

    // When hydration fails for a summary clip, delete still succeeds but omits the destructive Undo action.
    toastAdd.mockClear()
    const unhydratable = makeClip({ id: 'c-broken', content: '', summary: true })
    store.clips.value = [unhydratable]
    await store.deleteClip(unhydratable)

    const noUndoToast = toastAdd.mock.calls[0]![0] as { actions?: unknown[] }
    expect(noUndoToast.actions).toBeUndefined()
    store.dispose()
  })

  it('reuses one delete toast ID across rapid deletions and restores the whole batch on Undo', async () => {
    const clipA = makeClip({ id: 'c-a', content: 'alpha' })
    const clipB = makeClip({ id: 'c-b', content: 'beta' })
    const clipC = makeClip({ id: 'c-c', content: 'gamma' })
    const toastAdd = vi.fn()
    const restoreClip = vi.fn(async (snap: Clip) => snap)
    const bridge = {
      deleteClip: vi.fn(async () => true),
      restoreClip,
      listClipSummaries: vi.fn(async () => [clipA, clipB, clipC]),
      listCollections: vi.fn(async () => []),
      cleanupOrphanedImage: vi.fn(async () => {}),
    } as unknown as ToteBridge

    const store = useToteClips({
      bridge,
      toast: { add: toastAdd } as unknown as ReturnType<typeof useToast>,
      previewOpen: ref(false),
      clipSortOrder: ref<ClipSortOrder>('pinned-first'),
      onBundleRemove: vi.fn(),
      onMcpChanged: vi.fn(),
    })
    store.clips.value = [clipA, clipB, clipC]

    await store.deleteClip(clipA)
    await store.deleteClip(clipB)
    await store.deleteClip(clipC)

    expect(toastAdd).toHaveBeenCalledTimes(3)
    const first = toastAdd.mock.calls[0]![0] as { id: string, title: string }
    const third = toastAdd.mock.calls[2]![0] as {
      id: string
      title: string
      actions?: Array<{ label: string, onClick: () => void }>
    }
    expect(first.id).toBe('tote-clip-deleted')
    expect(first.title).toBe('Clip deleted')
    expect(third.id).toBe('tote-clip-deleted')
    expect(third.title).toBe('3 clips deleted')

    third.actions?.find(a => a.label === 'Undo')?.onClick()
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
    expect(restoreClip).toHaveBeenCalledTimes(3)
    store.dispose()
  })

  it('cancels scheduled orphaned image cleanup when an image deletion is undone', async () => {
    const imgClip = makeClip({
      id: 'img-1',
      kind: 'image',
      content: 'Image 100x100',
      imagePath: '/tmp/tote-images/img-1.png',
      summary: false,
    })
    const cleanupOrphanedImage = vi.fn(async () => {})
    const toastAdd = vi.fn()
    const bridge = {
      deleteClip: vi.fn(async () => true),
      restoreClip: vi.fn(async (snap: Clip) => snap),
      listClipSummaries: vi.fn(async () => [imgClip]),
      listCollections: vi.fn(async () => []),
      cleanupOrphanedImage,
    } as unknown as ToteBridge

    const store = useToteClips({
      bridge,
      toast: { add: toastAdd } as unknown as ReturnType<typeof useToast>,
      previewOpen: ref(false),
      clipSortOrder: ref<ClipSortOrder>('pinned-first'),
      onBundleRemove: vi.fn(),
      onMcpChanged: vi.fn(),
    })
    store.clips.value = [imgClip]

    await store.deleteClip(imgClip)
    const undoAction = (toastAdd.mock.calls[0]![0] as { actions?: Array<{ onClick: () => void }> }).actions?.[0]
    undoAction?.onClick()

    vi.advanceTimersByTime(15_000)
    expect(cleanupOrphanedImage).not.toHaveBeenCalled()
    store.dispose()
  })

  it('hydrates pinned template clips on paste, rendering built-in placeholders or requesting named variable fill', async () => {
    const onTemplateFillRequested = vi.fn()
    const toastAdd = vi.fn()
    const latestText = makeClip({ id: 'latest-txt', content: 'PR #42', summary: false })
    const builtinSummary = makeClip({
      id: 'tpl-builtin',
      content: '',
      pinned: true,
      summary: true,
    })
    const builtinFull = makeClip({
      id: 'tpl-builtin',
      content: 'Reviewing {{clipboard}} today',
      pinned: true,
      summary: false,
    })
    const namedSummary = makeClip({
      id: 'tpl-named',
      content: '',
      pinned: true,
      summary: true,
    })
    const namedFull = makeClip({
      id: 'tpl-named',
      content: 'Hello {{name}}, check {{clipboard}}',
      pinned: true,
      summary: false,
    })

    const bridge = {
      getClip: vi.fn(async (id: string) => {
        if (id === 'tpl-builtin') return builtinFull
        if (id === 'tpl-named') return namedFull
        return null
      }),
      pasteClip: vi.fn(),
    } as unknown as ToteBridge

    const store = useToteClips({
      bridge,
      toast: { add: toastAdd } as unknown as ReturnType<typeof useToast>,
      previewOpen: ref(false),
      clipSortOrder: ref<ClipSortOrder>('pinned-first'),
      onBundleRemove: vi.fn(),
      onMcpChanged: vi.fn(),
      onTemplateFillRequested,
    })
    store.clips.value = [latestText, builtinSummary, namedSummary]

    await store.pasteClip(builtinSummary)
    expect(clipboardMocks.writeSystemClipboard).toHaveBeenCalledWith('Reviewing PR #42 today')
    expect(bridge.pasteClip).not.toHaveBeenCalled()

    await store.pasteClip(namedSummary)
    expect(onTemplateFillRequested).toHaveBeenCalledWith(namedFull, undefined)
    store.dispose()
  })

  it('applies transforms with undo stack support and reverts on undoLastTransform', async () => {
    const clip = makeClip({
      id: 'json-1',
      content: '{"b":2,"a":1}',
      summary: false,
    })
    const updateClipContent = vi.fn(async (id: string, content: string) => ({
      ...clip,
      id,
      content,
      updatedAt: 2000,
    }))
    const bridge = {
      updateClipContent,
    } as unknown as ToteBridge

    const store = useToteClips({
      bridge,
      toast: { add: vi.fn() } as unknown as ReturnType<typeof useToast>,
      previewOpen: ref(true),
      clipSortOrder: ref<ClipSortOrder>('pinned-first'),
      onBundleRemove: vi.fn(),
      onMcpChanged: vi.fn(),
    })
    store.clips.value = [clip]
    store.selectedClipId.value = clip.id

    await store.applyTransform(clip, 'json-pretty', 'replace')
    expect(updateClipContent).toHaveBeenCalledWith('json-1', '{\n  "b": 2,\n  "a": 1\n}')
    expect(store.transformReceipt.value?.canUndo).toBe(true)
    expect(store.clips.value[0]!.content).toBe('{\n  "b": 2,\n  "a": 1\n}')

    await store.undoLastTransform('json-1')
    expect(updateClipContent).toHaveBeenLastCalledWith('json-1', '{"b":2,"a":1}')
    expect(store.clips.value[0]!.content).toBe('{"b":2,"a":1}')
    expect(store.transformReceipt.value).toBeNull()
    store.dispose()
  })

  it('ignores stale out-of-order refreshClips responses and preserves already-hydrated clips', async () => {
    let resolveFirst!: (rows: Clip[]) => void
    let resolveSecond!: (rows: Clip[]) => void
    let callNum = 0

    const hydratedClip = makeClip({
      id: 'c1',
      content: 'full already loaded body',
      contentHash: 'h-same',
      updatedAt: 5000,
      summary: false,
    })
    const summarySame = makeClip({
      id: 'c1',
      content: '',
      contentHash: 'h-same',
      updatedAt: 5000,
      pinned: true,
      summary: true,
    })
    const staleOther = makeClip({
      id: 'c-stale',
      content: '',
      updatedAt: 1000,
      summary: true,
    })

    const bridge = {
      listClipSummaries: vi.fn(() => {
        callNum += 1
        return new Promise<Clip[]>((resolve) => {
          if (callNum === 1) resolveFirst = resolve
          else resolveSecond = resolve
        })
      }),
      getClip: vi.fn(async () => hydratedClip),
    } as unknown as ToteBridge

    const store = useToteClips({
      bridge,
      toast: { add: vi.fn() } as unknown as ReturnType<typeof useToast>,
      previewOpen: ref(false),
      clipSortOrder: ref<ClipSortOrder>('pinned-first'),
      onBundleRemove: vi.fn(),
      onMcpChanged: vi.fn(),
    })
    store.clips.value = [hydratedClip]

    const firstRefresh = store.refreshClips()
    const secondRefresh = store.refreshClips()

    // Newer refresh resolves first with updated metadata for c1.
    resolveSecond([summarySame])
    await secondRefresh

    expect(store.clips.value).toHaveLength(1)
    expect(store.clips.value[0]!.content).toBe('full already loaded body')
    expect(store.clips.value[0]!.summary).toBe(false)
    expect(store.clips.value[0]!.pinned).toBe(true)

    // Older refresh resolves later and must be discarded.
    resolveFirst([staleOther])
    await firstRefresh

    expect(store.clips.value.map(c => c.id)).toEqual(['c1'])
    store.dispose()
  })
})
