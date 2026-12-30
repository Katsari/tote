import { ref } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Scratchpad, ToteTab } from '~/types/tote'
import type { ToteBridge } from '~/composables/useToteBridge'
import { SCRATCHPAD_AUTOSAVE_MS, useToteScratchpad } from '~/composables/useToteScratchpad'

vi.mock('evlog/client', () => ({
  log: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}))

function makePad(overrides: Partial<Scratchpad> = {}): Scratchpad {
  return {
    id: 'pad-1',
    title: 'Notes',
    content: 'initial text',
    pinned: false,
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  }
}

function createDeferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function setupScratchpadStore(initialPads: Scratchpad[]) {
  const padsById = new Map(initialPads.map(p => [p.id, { ...p }]))
  const toastAdd = vi.fn()
  const saveScratchpad = vi.fn(async (id: string, content: string, title?: string | null) => {
    const existing = padsById.get(id)
    if (!existing) throw new Error('Tab not found')
    const updated: Scratchpad = {
      ...existing,
      content,
      title: title ?? existing.title,
      updatedAt: existing.updatedAt + 1,
    }
    padsById.set(id, updated)
    return updated
  })
  const createScratchpad = vi.fn(async (title: string) => {
    const created = makePad({ id: `pad-${padsById.size + 1}`, title, content: '' })
    padsById.set(created.id, created)
    return created
  })
  const listScratchpads = vi.fn(async () => Array.from(padsById.values()).map(p => ({ ...p })))
  const deleteScratchpad = vi.fn(async (id: string) => padsById.delete(id))

  const bridge = {
    listScratchpads,
    saveScratchpad,
    createScratchpad,
    deleteScratchpad,
  } as unknown as ToteBridge

  const store = useToteScratchpad({
    bridge,
    toast: { add: toastAdd } as unknown as ReturnType<typeof useToast>,
    getClipById: () => undefined,
    activeTab: ref<ToteTab>('scratchpad'),
    onBundleClipCreated: vi.fn(),
  })

  store.scratchpads.value = initialPads.map(p => ({ ...p }))
  store.activeScratchpadId.value = initialPads[0]?.id ?? ''

  return { store, bridge, toastAdd, saveScratchpad, padsById }
}

describe('useToteScratchpad autosave, transforms, and undo', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('debounces autosave, cancels pending timer on transform, and restores unsaved draft on Undo', async () => {
    const { store, toastAdd, saveScratchpad } = setupScratchpadStore([
      makePad({ id: 'pad-1', content: 'saved old text' }),
    ])

    const unsavedDraft = '  1. First item\n  continued line\n  2. Second item'
    store.updateScratchpadContent('pad-1', unsavedDraft)
    expect(store.activeScratchpadContent.value).toBe(unsavedDraft)
    expect(store.activeScratchpadSaveState.value).toBe('saving')

    // Transform inside the 400ms autosave window should cancel the pending timer.
    vi.advanceTimersByTime(SCRATCHPAD_AUTOSAVE_MS / 2)
    expect(saveScratchpad).not.toHaveBeenCalled()

    const applied = await store.applyScratchpadTransform('pad-1', 'fix-wrapped-lines')

    expect(applied).toBe(true)
    expect(saveScratchpad).toHaveBeenCalledTimes(1)
    expect(saveScratchpad).toHaveBeenCalledWith(
      'pad-1',
      '1. First item continued line\n2. Second item',
      undefined,
      undefined,
    )
    expect(store.activeScratchpadContent.value).toBe('1. First item continued line\n2. Second item')
    expect(store.activeScratchpadSaveState.value).toBe('saved')

    // Advancing timers past the old debounce window must not fire a stale autosave.
    await vi.advanceTimersByTimeAsync(SCRATCHPAD_AUTOSAVE_MS * 2)
    expect(saveScratchpad).toHaveBeenCalledTimes(1)

    const toastPayload = toastAdd.mock.calls[0]![0] as {
      title?: string
      actions?: Array<{ label: string, onClick: () => Promise<void> }>
    }
    expect(toastPayload.title).toBe('Lines unwrapped')
    const undoBtn = toastPayload.actions?.find(a => a.label === 'Undo')
    expect(undoBtn).toBeDefined()

    await undoBtn!.onClick()
    expect(store.activeScratchpadContent.value).toBe(unsavedDraft)
    expect(saveScratchpad).toHaveBeenLastCalledWith('pad-1', unsavedDraft, undefined, undefined)

    // Clicking Undo twice is a safe no-op.
    const callsAfterUndo = saveScratchpad.mock.calls.length
    await undoBtn!.onClick()
    expect(saveScratchpad.mock.calls.length).toBe(callsAfterUndo)
    store.dispose()
  })

  it('ignores stale in-flight autosave resolutions and rejections after a newer transform save', async () => {
    const { store, toastAdd, saveScratchpad } = setupScratchpadStore([
      makePad({ id: 'pad-1', content: 'start' }),
    ])

    const staleSave = createDeferred<Scratchpad>()
    saveScratchpad.mockImplementationOnce(() => staleSave.promise)

    store.updateScratchpadContent('pad-1', '  foo\n  bar')
    vi.advanceTimersByTime(SCRATCHPAD_AUTOSAVE_MS)
    expect(saveScratchpad).toHaveBeenCalledTimes(1)

    // While autosave #1 is still in flight, apply transform #2.
    const applied = await store.applyScratchpadTransform('pad-1', 'fix-wrapped-lines')
    expect(applied).toBe(true)
    expect(store.activeScratchpadContent.value).toBe('foo bar')
    expect(store.activeScratchpadSaveState.value).toBe('saved')

    // Late resolution of stale autosave #1 must not revert transformed content.
    staleSave.resolve(makePad({ id: 'pad-1', content: '  foo\n  bar', updatedAt: 1001 }))
    await Promise.resolve()
    await Promise.resolve()
    expect(store.activeScratchpadContent.value).toBe('foo bar')
    expect(store.activeScratchpadSaveState.value).toBe('saved')

    // Also verify a late rejection from a superseded autosave does not flip saveState to error.
    const staleReject = createDeferred<Scratchpad>()
    saveScratchpad.mockImplementationOnce(() => staleReject.promise)
    store.updateScratchpadContent('pad-1', '{"a":1}')
    vi.advanceTimersByTime(SCRATCHPAD_AUTOSAVE_MS)
    toastAdd.mockClear()

    await store.applyScratchpadTransform('pad-1', 'json-pretty')
    expect(store.activeScratchpadSaveState.value).toBe('saved')

    staleReject.reject(new Error('stale timeout'))
    await Promise.resolve()
    await Promise.resolve()
    expect(store.activeScratchpadSaveState.value).toBe('saved')
    expect(toastAdd.mock.calls.some(c => (c[0] as { title?: string }).title === 'Could not save tab')).toBe(false)
    store.dispose()
  })

  it('preserves unsaved drafts on save failure and never leaves zombie drafts on clean tabs', async () => {
    const { store, toastAdd, saveScratchpad, padsById } = setupScratchpadStore([
      makePad({ id: 'pad-1', content: 'persisted clean' }),
    ])

    // 1) Clean tab: failed replace leaves no zombie draft, so subsequent MCP reload reflects server text.
    saveScratchpad.mockRejectedValueOnce(new Error('disk full'))
    const cleanFail = await store.replaceScratchpadWithUndo('pad-1', 'new value')
    expect(cleanFail).toBe(false)
    expect(store.activeScratchpadContent.value).toBe('persisted clean')
    expect(store.activeScratchpadSaveState.value).not.toBe('saved')

    padsById.set('pad-1', makePad({ id: 'pad-1', content: 'updated by mcp', updatedAt: 2000 }))
    await store.loadScratchpads()
    expect(store.activeScratchpadContent.value).toBe('updated by mcp')

    // 2) Dirty tab with unsaved draft: failed replace preserves draft and sets error state.
    store.updateScratchpadContent('pad-1', 'unsaved local edit')
    saveScratchpad.mockRejectedValueOnce(new Error('io error'))
    toastAdd.mockClear()

    const dirtyFail = await store.replaceScratchpadWithUndo('pad-1', 'attempted transform')
    expect(dirtyFail).toBe(false)
    expect(store.activeScratchpadContent.value).toBe('unsaved local edit')
    expect(store.activeScratchpadSaveState.value).toBe('error')
    expect(toastAdd.mock.calls[0]![0]).toMatchObject({
      title: 'Could not update tab',
      color: 'error',
    })
    store.dispose()
  })

  it('guards Undo against subsequent edits, closed tabs, and failed Undo saves', async () => {
    const { store, toastAdd, saveScratchpad } = setupScratchpadStore([
      makePad({ id: 'pad-1', content: 'original' }),
      makePad({ id: 'pad-2', title: 'Tab 2', content: 'second' }),
    ])

    // A) Failed Undo save preserves current text and allows retrying Undo.
    await store.replaceScratchpadWithUndo('pad-1', 'transformed')
    const undoA = (toastAdd.mock.calls.at(-1)![0] as {
      actions?: Array<{ label: string, onClick: () => Promise<void> }>
    }).actions!.find(a => a.label === 'Undo')!

    saveScratchpad.mockRejectedValueOnce(new Error('busy'))
    toastAdd.mockClear()
    await undoA.onClick()
    expect(store.activeScratchpadContent.value).toBe('transformed')
    expect(toastAdd.mock.calls[0]![0]).toMatchObject({ title: 'Could not undo change', color: 'error' })

    // Retry Undo succeeds.
    await undoA.onClick()
    expect(store.activeScratchpadContent.value).toBe('original')

    // B) Typing after a transform prevents Undo from clobbering newer edits.
    toastAdd.mockClear()
    await store.replaceScratchpadWithUndo('pad-1', 'step 1')
    const undoB = (toastAdd.mock.calls.at(-1)![0] as {
      actions?: Array<{ label: string, onClick: () => Promise<void> }>
    }).actions!.find(a => a.label === 'Undo')!

    store.updateScratchpadContent('pad-1', 'step 1 + user typing')
    toastAdd.mockClear()
    await undoB.onClick()
    expect(store.activeScratchpadContent.value).toBe('step 1 + user typing')
    expect(toastAdd.mock.calls[0]![0]).toMatchObject({
      title: 'Tab changed since transform. Kept your edits.',
    })

    // C) Closing the tab before clicking Undo aborts cleanly.
    toastAdd.mockClear()
    await store.replaceScratchpadWithUndo('pad-2', 'updated tab 2')
    const undoC = (toastAdd.mock.calls.at(-1)![0] as {
      actions?: Array<{ label: string, onClick: () => Promise<void> }>
    }).actions!.find(a => a.label === 'Undo')!

    await store.deleteScratchpad('pad-2')
    toastAdd.mockClear()
    await undoC.onClick()
    expect(toastAdd.mock.calls[0]![0]).toMatchObject({ title: 'Tab was closed' })
    expect(store.getScratchpadContent('pad-2')).toBe('')
    store.dispose()
  })

  it('aborts async transform if the user edits the tab while runTransform is pending', async () => {
    const { store, toastAdd, saveScratchpad } = setupScratchpadStore([
      makePad({ id: 'pad-1', content: '<p><strong>Hello</strong> world</p>' }),
    ])

    // Start async html-to-markdown and immediately simulate typing before the promise settles.
    const transformPromise = store.applyScratchpadTransform('pad-1', 'html-to-markdown')
    store.updateScratchpadContent('pad-1', 'user kept typing right away')
    const applied = await transformPromise

    expect(applied).toBe(false)
    expect(saveScratchpad).not.toHaveBeenCalled()
    expect(store.activeScratchpadContent.value).toBe('user kept typing right away')
    expect(toastAdd.mock.calls[0]![0]).toMatchObject({
      title: 'Tab changed during transform. Kept your edits.',
    })
    store.dispose()
  })

  it('redacts secrets, uses noChangeTitle for unchanged AI output, and handles edge inputs', async () => {
    const { store, toastAdd, saveScratchpad } = setupScratchpadStore([
      makePad({ id: 'pad-1', content: 'token=ghp_1234567890abcdefghij1234567890abcd' }),
    ])

    const changed = await store.applyScratchpadTransform('pad-1', 'redact-secrets')
    expect(changed).toBe(true)
    expect(store.activeScratchpadContent.value).toBe('token=[API_KEY redacted]')
    expect(toastAdd.mock.calls[0]![0]).toMatchObject({
      title: 'Secrets redacted',
      description: 'Masked 1 item: API key',
    })

    toastAdd.mockClear()
    saveScratchpad.mockClear()
    expect(await store.applyScratchpadTransform('pad-1', 'redact-secrets')).toBe(false)
    expect(saveScratchpad).not.toHaveBeenCalled()
    expect(toastAdd.mock.calls[0]![0]).toMatchObject({ title: 'No secrets found' })

    // Unchanged AI replace should show "No changes needed", never "Tab updated".
    toastAdd.mockClear()
    const same = await store.replaceScratchpadWithUndo('pad-1', 'token=[API_KEY redacted]', {
      toastTitle: 'Tab updated',
    })
    expect(same).toBe(false)
    expect(toastAdd.mock.calls[0]![0]).toMatchObject({ title: 'No changes needed' })

    // Unknown pad and whitespace-only text return false safely.
    expect(await store.replaceScratchpadWithUndo('missing-pad', 'abc')).toBe(false)
    store.updateScratchpadContent('pad-1', '   \n\t  ')
    expect(await store.applyScratchpadTransform('pad-1', 'fix-wrapped-lines')).toBe(false)
    store.dispose()
  })

  it('passes activeScratchpadLanguage to wrap-code-fence and surfaces format errors cleanly', async () => {
    const { store, toastAdd, saveScratchpad } = setupScratchpadStore([
      makePad({ id: 'pad-1', content: 'SELECT * FROM clips;' }),
    ])

    const wrapped = await store.applyScratchpadTransform('pad-1', 'wrap-code-fence', { language: 'sql' })
    expect(wrapped).toBe(true)
    expect(store.activeScratchpadContent.value).toBe('```sql\nSELECT * FROM clips;\n```')

    toastAdd.mockClear()
    saveScratchpad.mockClear()
    const badJson = await store.applyScratchpadTransform('pad-1', 'json-pretty')
    expect(badJson).toBe(false)
    expect(saveScratchpad).not.toHaveBeenCalled()
    expect(toastAdd.mock.calls[0]![0]).toMatchObject({
      title: 'Transform failed',
      color: 'error',
    })
    store.dispose()
  })

  it('preserves unsaved drafts in openTextInScratchpad across empty-tab reuse, new tabs, and 5-tab append', async () => {
    // 1) Tab 1 is persisted empty but has an unsaved draft -> must flush and open AI output in a new tab.
    const { store: s1 } = setupScratchpadStore([
      makePad({ id: 'pad-1', title: 'Tab 1', content: '' }),
    ])
    s1.updateScratchpadContent('pad-1', 'my unsaved draft')
    const openedNew = await s1.openTextInScratchpad('AI result', 'Summary')
    expect(openedNew?.id).toBe('pad-2')
    expect(s1.getScratchpadContent('pad-1')).toBe('my unsaved draft')
    expect(s1.getScratchpadContent('pad-2')).toBe('AI result')
    s1.dispose()

    // 2) Full 5 tabs with unsaved draft on active tab -> flushes and appends without losing draft.
    const fullTabs = Array.from({ length: 5 }, (_, idx) =>
      makePad({ id: `pad-${idx + 1}`, title: `Tab ${idx + 1}`, content: `Body ${idx + 1}` }),
    )
    const { store: s2 } = setupScratchpadStore(fullTabs)
    s2.updateScratchpadContent('pad-1', 'Body 1 + unsaved note')
    const appended = await s2.openTextInScratchpad('Summary text', 'Summary')
    expect(appended?.id).toBe('pad-1')
    expect(s2.activeScratchpadContent.value).toBe('Body 1 + unsaved note\n\n---\n\nSummary text')
    s2.dispose()
  })

  it('cancels pending autosave timer and clears draft when deleting a tab', async () => {
    const { store, saveScratchpad } = setupScratchpadStore([
      makePad({ id: 'pad-1', content: 'one' }),
      makePad({ id: 'pad-2', title: 'Tab 2', content: 'two' }),
    ])

    store.updateScratchpadContent('pad-2', 'draft before close')
    await store.deleteScratchpad('pad-2')
    await vi.advanceTimersByTimeAsync(SCRATCHPAD_AUTOSAVE_MS * 2)

    expect(saveScratchpad).not.toHaveBeenCalled()
    expect(store.getScratchpadContent('pad-2')).toBe('')
    store.dispose()
  })
})
