<script setup lang="ts">
const ScratchpadView = defineAsyncComponent(() => import('~/components/ScratchpadView.vue'))
const McpView = defineAsyncComponent(() => import('~/components/McpView.vue'))
const TransformPalette = defineAsyncComponent(() => import('~/components/TransformPalette.vue'))
const SettingsModal = defineAsyncComponent(() => import('~/components/SettingsModal.vue'))
const CollectionPickerModal = defineAsyncComponent(() => import('~/components/CollectionPickerModal.vue'))
const CollectionManagerModal = defineAsyncComponent(() => import('~/components/CollectionManagerModal.vue'))
const TemplateFillModal = defineAsyncComponent(() => import('~/components/TemplateFillModal.vue'))

const store = useToteStore()
const colorMode = useColorMode()
const revealing = ref(false)
// Keep TransformPalette unmounted until first Ctrl+K or AI preview request so
// UCommandPalette and AiPreviewModal stay out of cold startup.
const paletteMounted = ref(false)
watch(
  [() => store.paletteOpen.value, () => store.aiPreviewRequest.value],
  ([open, req]) => {
    if (open || req) paletteMounted.value = true
  },
  { immediate: true },
)

function hasOpenNestedPopup(): boolean {
  return Boolean(document.querySelector('[role="menu"][data-state="open"], [data-state="open"] [role="menu"], [role="listbox"][data-state="open"]'))
}

function hasAnyOpenDialog(): boolean {
  return Boolean(document.querySelector('[role="dialog"][data-state="open"]'))
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT') return true
  if (target.isContentEditable) return true
  return Boolean(target.closest('.cm-editor, .cm-content, [contenteditable="true"]'))
}

function handleGlobalContextMenu(event: MouseEvent) {
  if (isEditableTarget(event.target)) return
  event.preventDefault()
}

const templateFillClipboard = ref('')
watch(
  () => store.templateFillClip.value,
  async (clip) => {
    if (!clip || !clip.content.includes('{{clipboard}}')) {
      templateFillClipboard.value = ''
      return
    }
    const latest = store.clips.value.find(c => c.id !== clip.id && c.kind !== 'image' && c.kind !== 'file')
    if (!latest) {
      templateFillClipboard.value = ''
      return
    }
    const hydrated = latest.summary ? await store.ensureClipLoaded(latest) : latest
    templateFillClipboard.value = hydrated && !hydrated.summary ? hydrated.content : ''
  },
)

function handleEscapeKey(event: KeyboardEvent) {
  // Let nested popups (select lists, context menus, filter menus) dismiss before calling preventDefault.
  if (hasOpenNestedPopup()) return
  if (store.templateFillClip.value !== null) {
    event.preventDefault()
    store.templateFillClip.value = null
    store.templateFillOptions.value = undefined
    return
  }
  if (store.helpOpen.value) {
    event.preventDefault()
    store.helpOpen.value = false
    return
  }
  if (store.settingsOpen.value) {
    event.preventDefault()
    store.settingsOpen.value = false
    return
  }
  if (store.collectionManagerOpen.value) {
    event.preventDefault()
    store.collectionManagerOpen.value = false
    return
  }
  if (store.collectionPickerClip.value !== null) {
    event.preventDefault()
    store.collectionPickerClip.value = null
    return
  }
  if (store.paletteOpen.value) {
    event.preventDefault()
    store.paletteOpen.value = false
    return
  }
  // Let self-managed modals (AI preview, image annotation) handle their own Escape without preventDefault.
  if (hasAnyOpenDialog()) return
  if (store.editingClip.value) {
    event.preventDefault()
    store.editingClip.value = false
    return
  }
  if (store.activeTab.value !== 'clips') {
    event.preventDefault()
    store.activeTab.value = 'clips'
    return
  }
  if (store.searchQuery.value) {
    event.preventDefault()
    store.searchQuery.value = ''
    return
  }
  if (store.previewOpen.value) {
    event.preventDefault()
    store.previewOpen.value = false
    return
  }
  if (!store.docked.value) {
    event.preventDefault()
    void store.hideWindow()
  }
}

function handleGlobalKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && !event.ctrlKey && !event.metaKey && !event.altKey) {
    handleEscapeKey(event)
    return
  }
  if (event.key !== '?' || event.ctrlKey || event.metaKey || event.altKey) return
  if (isEditableTarget(event.target)) {
    const isEmptySearchInput = event.target instanceof HTMLInputElement
      && store.activeTab.value === 'clips'
      && event.target.value.length === 0
    if (!isEmptySearchInput) return
  }
  if (
    store.settingsOpen.value
    || store.paletteOpen.value
    || store.collectionPickerClip.value !== null
    || store.collectionManagerOpen.value
    || store.templateFillClip.value !== null
    || hasAnyOpenDialog()
  ) return
  event.preventDefault()
  store.helpOpen.value = !store.helpOpen.value
}

onMounted(() => {
  void store.init()
  window.addEventListener('keydown', handleGlobalKeydown)
})

let revealRafId: number | null = null

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleGlobalKeydown)
  if (revealRafId !== null && typeof cancelAnimationFrame === 'function') {
    cancelAnimationFrame(revealRafId)
    revealRafId = null
  }
  store.dispose()
})

watch(() => store.revealTick.value, () => {
  revealing.value = false
  if (revealRafId !== null && typeof cancelAnimationFrame === 'function') {
    cancelAnimationFrame(revealRafId)
  }
  revealRafId = requestAnimationFrame(() => {
    revealRafId = null
    revealing.value = true
  })
})

function toggleTheme() {
  colorMode.preference = colorMode.value === 'dark' ? 'light' : 'dark'
}

defineShortcuts({
  meta_1: {
    usingInput: true,
    handler: () => {
      if (hasAnyOpenDialog()) return
      store.activeTab.value = 'clips'
    },
  },
  meta_2: {
    usingInput: true,
    handler: () => {
      if (hasAnyOpenDialog()) return
      store.activeTab.value = 'scratchpad'
    },
  },
  meta_3: {
    usingInput: true,
    handler: () => {
      if (hasAnyOpenDialog()) return
      store.activeTab.value = 'mcp'
    },
  },
  meta_d: {
    usingInput: true,
    handler: () => {
      if (hasAnyOpenDialog()) return
      void store.toggleDocked()
    },
  },
  meta_shift_t: {
    usingInput: true,
    handler: () => {
      if (hasAnyOpenDialog()) return
      toggleTheme()
    },
  },
  meta_k: {
    usingInput: true,
    handler: () => {
      if (store.aiPreviewOpen.value || store.activeTab.value !== 'clips') return
      if (!store.paletteOpen.value && hasAnyOpenDialog()) return
      const clip = store.selectedClip.value
      if (clip && clip.kind !== 'image' && clip.kind !== 'file') {
        store.paletteOpen.value = !store.paletteOpen.value
      }
    },
  },
  meta_p: {
    usingInput: true,
    handler: () => {
      if (store.aiPreviewOpen.value || hasAnyOpenDialog()) return
      if (store.activeTab.value === 'clips' && store.selectedClip.value) {
        void store.togglePin(store.selectedClip.value)
      }
    },
  },
  'meta_m': {
    usingInput: true,
    handler: () => {
      if (store.aiPreviewOpen.value || hasAnyOpenDialog()) return
      const clip = store.selectedClip.value
      if (store.activeTab.value === 'clips' && clip && clip.kind !== 'image' && clip.kind !== 'file') {
        void store.applyTransform(clip, 'html-to-markdown', 'copy')
      }
    },
  },
  'meta_b': {
    usingInput: true,
    handler: () => {
      if (store.aiPreviewOpen.value || hasAnyOpenDialog()) return
      if (store.activeTab.value === 'clips' && store.selectedClip.value) {
        store.toggleBundleClip(store.selectedClip.value)
      }
    },
  },
  'meta_,': {
    usingInput: true,
    handler: () => {
      if (store.aiPreviewOpen.value) return
      if (store.settingsOpen.value) {
        store.settingsOpen.value = false
      }
      else if (!hasAnyOpenDialog()) {
        store.openSettings('general')
      }
    },
  },
  'meta_/': {
    usingInput: true,
    handler: () => {
      if (
        store.settingsOpen.value
        || store.paletteOpen.value
        || store.collectionPickerClip.value !== null
        || store.collectionManagerOpen.value
        || store.templateFillClip.value !== null
        || hasAnyOpenDialog()
      ) return
      store.helpOpen.value = !store.helpOpen.value
    },
  },
})
</script>

<template>
  <main
    class="flex h-screen flex-col overflow-hidden bg-[var(--tote-bg)] text-[var(--tote-text)]"
    :class="{ 'tote-reveal': revealing }"
    @animationend="revealing = false"
    @contextmenu="handleGlobalContextMenu"
  >
    <ToteHeader />

    <div class="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--tote-bg)]">
      <Transition name="tote-view">
        <div
          v-if="store.activeTab.value === 'clips'"
          key="clips"
          class="flex min-h-0 flex-1 flex-col bg-[var(--tote-bg)]"
        >
          <ClipsView />
        </div>

        <div
          v-else-if="store.activeTab.value === 'scratchpad'"
          key="scratchpad"
          class="flex min-h-0 flex-1 flex-col bg-[var(--tote-bg)]"
        >
          <Suspense>
            <ScratchpadView />
            <template #fallback>
              <div class="flex flex-1 items-center justify-center text-xs text-[var(--tote-text-muted)]">
                Loading scratchpad...
              </div>
            </template>
          </Suspense>
        </div>

        <div
          v-else
          key="mcp"
          class="flex min-h-0 flex-1 flex-col bg-[var(--tote-bg)]"
        >
          <Suspense>
            <McpView />
            <template #fallback>
              <div class="flex flex-1 items-center justify-center text-xs text-[var(--tote-text-muted)]">
                Loading MCP...
              </div>
            </template>
          </Suspense>
        </div>
      </Transition>
    </div>

    <TransformPalette v-if="paletteMounted" />
    <SettingsModal v-if="store.settingsOpen.value" />
    <CollectionPickerModal v-if="store.collectionPickerClip.value !== null" />
    <CollectionManagerModal v-if="store.collectionManagerOpen.value" />
    <TemplateFillModal
      v-if="store.templateFillClip.value !== null"
      :clip="store.templateFillClip.value"
      :clipboard-text="templateFillClipboard"
      :copy-only="Boolean(store.templateFillOptions.value?.copyOnly)"
      @close="() => {
        store.templateFillClip.value = null
        store.templateFillOptions.value = undefined
      }"
      @paste-filled="(text) => void store.pasteFilledTemplate(text)"
      @paste-raw="(clip) => {
        const opts = store.templateFillOptions.value
        store.templateFillClip.value = null
        store.templateFillOptions.value = undefined
        void store.pasteClip(clip, { ...opts, skipTemplate: true })
      }"
    />
  </main>
</template>
