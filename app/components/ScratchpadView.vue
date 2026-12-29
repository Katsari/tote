<script setup lang="ts">
import type { DropdownMenuItem } from '@nuxt/ui'
import { useDebounceFn } from '@vueuse/core'
import { useToteBridge, writeSystemClipboard } from '~/composables/useToteBridge'
import { formatUserError } from '~/utils/format'
import {
  EDITOR_LANG_LABELS,
  EDITOR_LANG_ORDER,
  type EditorLang,
  type EditorLangMode,
  hasMarkdownSyntax,
  normalizeEditorLang,
} from '~/utils/cmLanguages'

const ToteCodeEditor = defineAsyncComponent(() => import('~/components/ToteCodeEditor.vue'))
const ToteMarkdownPreview = defineAsyncComponent(() => import('~/components/ToteMarkdownPreview.vue'))

const MAX_TABS = 5
const bridge = useToteBridge()
const store = useToteStore()
const toast = useToast()

const renameInputRef = ref<{ inputRef?: HTMLInputElement | null } | Array<{ inputRef?: HTMLInputElement | null }> | null>(null)
const activePadId = computed<string>({
  get: () => store.activeScratchpadId.value || store.scratchpads.value[0]?.id || '',
  set: (id: string) => {
    store.activeScratchpadId.value = id
  },
})
const editorContent = ref<string>(
  store.scratchpads.value.find(p => p.id === activePadId.value)?.content
  ?? store.scratchpads.value[0]?.content
  ?? '',
)
const tabLanguageModes = reactive<Record<string, EditorLangMode>>({})
const renamingPadId = ref<string | null>(null)
const renameDraft = ref('')
const saveState = ref<'idle' | 'saving' | 'saved' | 'error'>('idle')
const copiedTab = ref(false)
const addingTab = ref(false)
const deletingTab = ref(false)
const previewingMarkdown = ref(false)
let renameCancelled = false
let renaming = false
let copiedTabTimer: ReturnType<typeof setTimeout> | null = null

onMounted(() => {
  void store.loadScratchpads()
})

onBeforeUnmount(() => {
  void flushPendingSave()
  if (copiedTabTimer) {
    clearTimeout(copiedTabTimer)
    copiedTabTimer = null
  }
})

watch(
  () => store.scratchpads.value,
  (pads) => {
    if (pads.length > 0 && !pads.some(p => p.id === activePadId.value)) {
      activePadId.value = pads[0]!.id
      editorContent.value = pads[0]!.content
    }
    else {
      const active = pads.find(p => p.id === activePadId.value)
      if (active && saveState.value !== 'saving' && saveState.value !== 'error' && active.content !== editorContent.value) {
        editorContent.value = active.content
      }
    }
  },
  { immediate: true, deep: true },
)

const activePad = computed(() =>
  store.scratchpads.value.find(p => p.id === activePadId.value) ?? null,
)

const activeLanguageMode = computed<EditorLangMode>(() =>
  activePadId.value ? (tabLanguageModes[activePadId.value] ?? 'auto') : 'auto',
)

const detectedLanguage = ref<EditorLang>('markdown')
let detectSeq = 0

const scheduleLanguageDetect = useDebounceFn(async (content: string) => {
  const seq = ++detectSeq
  if (!content.trim()) {
    detectedLanguage.value = 'markdown'
    return
  }
  try {
    const raw = await bridge.detectLanguage(content)
    if (seq !== detectSeq) return
    detectedLanguage.value = normalizeEditorLang(raw) ?? 'markdown'
  }
  catch {
    if (seq === detectSeq) detectedLanguage.value = 'markdown'
  }
}, 150)

watch(
  [editorContent, activeLanguageMode],
  ([content, mode]) => {
    if (mode !== 'auto') return
    if (!content.trim()) {
      detectSeq++
      detectedLanguage.value = 'markdown'
      return
    }
    scheduleLanguageDetect(content)
  },
  { immediate: true },
)

const resolvedLanguage = computed<EditorLang>(() =>
  activeLanguageMode.value === 'auto' ? detectedLanguage.value : activeLanguageMode.value,
)

const canPreviewMarkdown = computed(() =>
  editorContent.value.trim().length > 0
  && (
    activeLanguageMode.value === 'markdown'
    || (resolvedLanguage.value === 'markdown' && hasMarkdownSyntax(editorContent.value))
  ),
)

watch(activePadId, () => {
  previewingMarkdown.value = false
})

watch(canPreviewMarkdown, (can) => {
  if (!can) previewingMarkdown.value = false
})

const languageButtonLabel = computed(() =>
  activeLanguageMode.value === 'auto'
    ? `Auto (${EDITOR_LANG_LABELS[detectedLanguage.value]})`
    : EDITOR_LANG_LABELS[activeLanguageMode.value],
)

const languageMenuItems = computed<DropdownMenuItem[][]>(() => {
  const autoItem: DropdownMenuItem = {
    label: `Auto (${EDITOR_LANG_LABELS[detectedLanguage.value]})`,
    icon: activeLanguageMode.value === 'auto' ? 'i-coolicons-check-round' : 'i-coolicons-sparkles-round',
    onSelect: () => {
      if (activePadId.value) tabLanguageModes[activePadId.value] = 'auto'
    },
  }
  const explicitItems: DropdownMenuItem[] = EDITOR_LANG_ORDER.map(lang => ({
    label: EDITOR_LANG_LABELS[lang],
    icon: activeLanguageMode.value === lang ? 'i-coolicons-check-round' : undefined,
    onSelect: () => {
      if (activePadId.value) tabLanguageModes[activePadId.value] = lang
    },
  }))
  return [[autoItem], explicitItems]
})

let pendingSave: { id: string, content: string } | null = null
let pendingSaveTimer: ReturnType<typeof setTimeout> | null = null
const inFlightSaves = new Map<string, string>()

async function flushPendingSave() {
  if (pendingSaveTimer) {
    clearTimeout(pendingSaveTimer)
    pendingSaveTimer = null
  }
  const job = pendingSave
  if (!job) return
  pendingSave = null
  inFlightSaves.set(job.id, job.content)
  try {
    await store.saveScratchpad(job.id, job.content)
    if (inFlightSaves.get(job.id) === job.content) {
      inFlightSaves.delete(job.id)
    }
    if (activePadId.value === job.id && !pendingSave) {
      saveState.value = 'saved'
    }
  }
  catch (err) {
    if (inFlightSaves.get(job.id) === job.content) {
      inFlightSaves.delete(job.id)
    }
    if (activePadId.value === job.id) {
      saveState.value = 'error'
    }
    toast.add({
      title: 'Could not save tab',
      description: formatUserError(err, 'Try saving again.'),
      color: 'error',
    })
  }
}

function scheduleSave(id: string, content: string) {
  pendingSave = { id, content }
  if (pendingSaveTimer) clearTimeout(pendingSaveTimer)
  pendingSaveTimer = setTimeout(() => {
    void flushPendingSave()
  }, 400)
}

function handleEditorUpdate(next: string) {
  editorContent.value = next
  if (!activePadId.value) return
  saveState.value = 'saving'
  scheduleSave(activePadId.value, next)
}

watch(activePadId, (nextId, prevId) => {
  if (prevId && prevId !== nextId) {
    void flushPendingSave()
  }
  if (renamingPadId.value && renamingPadId.value !== nextId) {
    renamingPadId.value = null
  }
  const pad = store.scratchpads.value.find(p => p.id === nextId)
  if (!pad) return
  const draft = (pendingSave?.id === nextId ? pendingSave.content : undefined) ?? inFlightSaves.get(nextId)
  editorContent.value = draft ?? pad.content
  saveState.value = draft !== undefined ? 'saving' : 'idle'
})

async function addTab() {
  if (addingTab.value || store.scratchpads.value.length >= MAX_TABS) return
  addingTab.value = true
  try {
    const nextNum = store.scratchpads.value.length + 1
    const created = await store.createScratchpad(`Tab ${nextNum}`)
    activePadId.value = created.id
  }
  catch (err) {
    toast.add({
      title: 'Could not create tab',
      description: formatUserError(err, 'Try again in a moment.'),
      color: 'error',
    })
  }
  finally {
    addingTab.value = false
  }
}

function getRenameInputElement(): HTMLInputElement | null {
  const refVal = renameInputRef.value
  if (!refVal) return null
  if (Array.isArray(refVal)) {
    return refVal[0]?.inputRef ?? null
  }
  return refVal.inputRef ?? null
}

function startRename(padId?: string) {
  const targetId = padId ?? activePadId.value
  const pad = store.scratchpads.value.find(p => p.id === targetId)
  if (!pad) return
  if (activePadId.value !== pad.id) {
    activePadId.value = pad.id
  }
  renameCancelled = false
  renameDraft.value = pad.title
  renamingPadId.value = pad.id
  nextTick(() => {
    const el = getRenameInputElement()
    if (el instanceof HTMLInputElement) {
      el.focus()
      el.select()
    }
  })
}

function cancelRename() {
  renameCancelled = true
  renamingPadId.value = null
  renameDraft.value = ''
}

async function commitRename() {
  if (renameCancelled) {
    renameCancelled = false
    return
  }
  if (renaming) return
  const padId = renamingPadId.value
  if (!padId) return
  renamingPadId.value = null

  const pad = store.scratchpads.value.find(p => p.id === padId)
  const nextTitle = Array.from(renameDraft.value.trim()).slice(0, 60).join('').trim()
  renameDraft.value = ''
  if (!pad || !nextTitle || nextTitle === pad.title) return

  renaming = true
  const currentContent = activePadId.value === pad.id ? editorContent.value : pad.content
  try {
    await store.saveScratchpad(pad.id, currentContent, nextTitle)
  }
  catch (err) {
    toast.add({
      title: 'Could not rename tab',
      description: formatUserError(err, 'Try again in a moment.'),
      color: 'error',
    })
  }
  finally {
    renaming = false
  }
}

async function removeTab(padId?: string) {
  const targetId = padId ?? activePadId.value
  const pads = store.scratchpads.value
  const padIndex = pads.findIndex(p => p.id === targetId)
  const pad = padIndex >= 0 ? pads[padIndex] : null
  if (deletingTab.value || !pad || pads.length <= 1) return

  deletingTab.value = true
  try {
    const wasActive = pad.id === activePadId.value
    const snapshot = {
      title: pad.title,
      content: wasActive ? editorContent.value : pad.content,
      langMode: tabLanguageModes[pad.id],
    }

    const ok = await store.deleteScratchpad(pad.id)
    if (!ok) {
      toast.add({
        title: 'Could not close tab',
        description: 'Try closing the tab again.',
        color: 'error',
      })
      return
    }
    if (pendingSave?.id === pad.id) {
      if (pendingSaveTimer) {
        clearTimeout(pendingSaveTimer)
        pendingSaveTimer = null
      }
      pendingSave = null
    }
    inFlightSaves.delete(pad.id)
    delete tabLanguageModes[pad.id]
    if (wasActive) {
      const remaining = store.scratchpads.value
      const nextPad = remaining[Math.min(padIndex, remaining.length - 1)] ?? remaining[0]
      activePadId.value = nextPad?.id ?? ''
    }

    let undone = false
    toast.add({
      title: 'Tab closed',
      duration: 5000,
      actions: [
        {
          label: 'Undo',
          color: 'neutral',
          variant: 'soft',
          onClick: async () => {
            if (undone) return
            undone = true
            try {
              const created = await store.createScratchpad(snapshot.title)
              await store.saveScratchpad(created.id, snapshot.content, snapshot.title)
              if (snapshot.langMode) {
                tabLanguageModes[created.id] = snapshot.langMode
              }
              activePadId.value = created.id
            }
            catch (err) {
              toast.add({
                title: 'Could not restore tab',
                description: formatUserError(err, 'Try creating a new tab.'),
                color: 'error',
              })
            }
          },
        },
      ],
    })
  }
  catch (err) {
    toast.add({
      title: 'Could not close tab',
      description: formatUserError(err, 'Try again in a moment.'),
      color: 'error',
    })
  }
  finally {
    deletingTab.value = false
  }
}

async function copyActiveTab() {
  const text = editorContent.value
  if (!text) return
  try {
    await writeSystemClipboard(text)
    copiedTab.value = true
    store.announce('Copied')
    if (copiedTabTimer) clearTimeout(copiedTabTimer)
    copiedTabTimer = setTimeout(() => {
      copiedTab.value = false
      copiedTabTimer = null
    }, 1200)
  }
  catch (err) {
    toast.add({
      title: 'Copy failed',
      description: formatUserError(err, 'Try copying it again.'),
      color: 'error',
    })
  }
}

function replaceEditorContent(next: string, targetPadId?: string) {
  const id = targetPadId ?? activePadId.value
  if (!id) return
  if (activePadId.value === id) {
    editorContent.value = next
    saveState.value = 'saving'
  }
  scheduleSave(id, next)
}

async function cleanupActiveTab() {
  const targetPadId = activePadId.value
  const originalText = editorContent.value
  if (!targetPadId || !originalText.trim() || store.aiRunning.value) return
  const cleaned = await store.runAiAction('cleanup-text', { text: originalText })
  if (!cleaned) return
  if (activePadId.value === targetPadId) {
    if (editorContent.value !== originalText) {
      toast.add({ title: 'Tab changed during cleanup. Kept your edits.' })
      return
    }
    replaceEditorContent(cleaned, targetPadId)
    toast.add({ title: 'Tab text cleaned up' })
    return
  }

  const targetPad = store.scratchpads.value.find(p => p.id === targetPadId)
  if (!targetPad || targetPad.content !== originalText) {
    toast.add({ title: 'Tab changed during cleanup. Kept your edits.' })
    return
  }
  try {
    await store.saveScratchpad(targetPadId, cleaned)
    toast.add({ title: 'Tab text cleaned up' })
  }
  catch (err) {
    toast.add({
      title: 'Could not save cleaned tab',
      description: formatUserError(err, 'Try saving again.'),
      color: 'error',
    })
  }
}
</script>

<template>
  <section class="flex min-h-0 flex-1 flex-col bg-[var(--tote-bg)]">
    <div class="flex h-11 shrink-0 items-center justify-between gap-2 bg-[var(--tote-bg)] px-3.5">
      <div
        role="tablist"
        aria-label="Scratchpad tabs"
        class="flex min-w-0 items-center gap-1.5 overflow-x-auto"
      >
        <TransitionGroup name="tote-tab-item" tag="div" class="flex min-w-0 items-center gap-1.5">
          <div
            v-for="pad in store.scratchpads.value"
            :key="pad.id"
            class="group flex h-8 shrink-0 items-center gap-1.5 rounded-md px-3 text-[13px] transition-colors duration-100"
            :class="
              activePadId === pad.id
                ? 'bg-[var(--tote-surface)] text-[var(--tote-text)]'
                : 'bg-transparent text-[var(--tote-text-muted)] hover:bg-[var(--tote-surface-hover)] hover:text-[var(--tote-text)]'
            "
          >
            <UInput
              v-if="renamingPadId === pad.id"
              ref="renameInputRef"
              v-model="renameDraft"
              size="xs"
              variant="subtle"
              :maxlength="60"
              autocomplete="off"
              spellcheck="false"
              aria-label="Rename tab"
              class="w-28"
              @pointerdown.stop
              @click.stop
              @keydown.stop
              @keydown.enter.prevent="void commitRename()"
              @keydown.esc.prevent="cancelRename()"
              @blur="void commitRename()"
            />
            <template v-else>
              <button
                type="button"
                role="tab"
                :aria-selected="activePadId === pad.id"
                class="max-w-[140px] cursor-pointer truncate font-medium focus-visible:outline-none"
                :title="pad.title"
                @click="activePadId = pad.id"
                @dblclick.stop="startRename(pad.id)"
              >
                {{ pad.title }}
              </button>

              <button
                v-if="activePadId === pad.id"
                type="button"
                class="inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-sm text-[var(--tote-text-muted)] opacity-0 transition-[opacity,color,background-color] duration-100 hover:bg-[var(--tote-surface-hover)] hover:text-[var(--tote-text)] group-hover:opacity-100 focus-visible:opacity-100"
                title="Rename tab"
                aria-label="Rename tab"
                @click.stop="startRename(pad.id)"
              >
                <UIcon name="i-coolicons-pencil-round" class="size-3" />
              </button>

              <button
                v-if="store.scratchpads.value.length > 1"
                type="button"
                class="inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-sm text-[var(--tote-text-muted)] transition-[opacity,color,background-color] duration-100 hover:bg-[var(--tote-surface-hover)] hover:text-[var(--tote-text)]"
                :class="activePadId === pad.id ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100'"
                :disabled="deletingTab"
                title="Close tab"
                aria-label="Close tab"
                @click.stop="void removeTab(pad.id)"
              >
                <UIcon name="i-coolicons-close-round" class="size-3" />
              </button>
            </template>
          </div>
        </TransitionGroup>

        <UTooltip v-if="store.scratchpads.value.length < MAX_TABS" text="New tab">
          <UButton
            size="xs"
            color="neutral"
            variant="ghost"
            icon="i-coolicons-plus-round"
            :disabled="addingTab"
            class="shrink-0"
            aria-label="New tab"
            @click="void addTab()"
          />
        </UTooltip>
      </div>

      <div class="flex shrink-0 items-center gap-1">
        <Transition name="tote-status-fade" mode="out-in">
          <span
            v-if="saveState !== 'idle'"
            :key="saveState"
            class="tote-meta-mono pr-1 text-[11px] text-[var(--tote-text-muted)]"
          >
            {{ saveState === 'saving' ? 'Saving...' : saveState === 'error' ? 'Save failed' : 'Saved' }}
          </span>
        </Transition>

        <UButton
          v-if="activePad && canPreviewMarkdown"
          size="sm"
          color="neutral"
          variant="ghost"
          :icon="previewingMarkdown ? 'i-coolicons-code-round' : 'i-coolicons-eye-round'"
          @click="previewingMarkdown = !previewingMarkdown"
        >
          {{ previewingMarkdown ? 'Edit' : 'Preview' }}
        </UButton>

        <UDropdownMenu v-if="activePad" :items="languageMenuItems">
          <UButton
            size="sm"
            color="neutral"
            variant="ghost"
            trailing-icon="i-coolicons-chevron-down-round"
            aria-label="Select editor language"
          >
            {{ languageButtonLabel }}
          </UButton>
        </UDropdownMenu>

        <UButton
          v-if="activePad"
          size="sm"
          :color="copiedTab ? 'primary' : 'neutral'"
          :variant="copiedTab ? 'soft' : 'ghost'"
          :icon="copiedTab ? 'i-coolicons-check-round' : 'i-coolicons-copy-round'"
          :disabled="!editorContent"
          @click="void copyActiveTab()"
        >
          {{ copiedTab ? 'Copied' : 'Copy tab' }}
        </UButton>

        <UButton
          v-if="activePad && store.aiConfigured.value"
          size="sm"
          color="neutral"
          variant="ghost"
          icon="i-coolicons-sparkles-round"
          :loading="store.aiRunning.value"
          :disabled="store.aiRunning.value || !editorContent.trim()"
          @click="void cleanupActiveTab()"
        >
          Clean up
        </UButton>
      </div>
    </div>

    <div class="relative min-h-0 flex-1 overflow-hidden">
      <div
        v-if="previewingMarkdown && canPreviewMarkdown"
        class="h-full overflow-y-auto bg-[var(--tote-bg)]"
      >
        <Suspense>
          <ToteMarkdownPreview :content="editorContent" aria-label="Scratchpad Markdown preview" />
          <template #fallback>
            <div class="flex flex-col gap-2 p-4">
              <div class="h-4 w-2/5 rounded-xs bg-[var(--tote-surface-subtle)]" />
              <div class="h-3.5 w-full rounded-xs bg-[var(--tote-surface-subtle)]" />
              <div class="h-3.5 w-4/5 rounded-xs bg-[var(--tote-surface-subtle)]" />
            </div>
          </template>
        </Suspense>
      </div>
      <Suspense v-else>
        <ToteCodeEditor
          :model-value="editorContent"
          :language="resolvedLanguage"
          placeholder="Write notes or paste text to edit..."
          aria-label="Scratchpad editor"
          @update:model-value="handleEditorUpdate"
        />
        <template #fallback>
          <div class="flex h-full items-center justify-center text-xs text-[var(--tote-text-muted)]">
            Loading editor...
          </div>
        </template>
      </Suspense>
    </div>
  </section>
</template>
