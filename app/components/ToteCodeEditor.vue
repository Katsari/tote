<script setup lang="ts">
import { Compartment, EditorState, Prec } from '@codemirror/state'
import { EditorView, keymap, placeholder as cmPlaceholder } from '@codemirror/view'
import { type EditorLang, loadEditorLanguageExtension } from '~/utils/cmLanguages'
import { createToteEditorBaseExtensions } from '~/utils/cmTheme'

const props = withDefaults(defineProps<{
  modelValue: string
  language?: EditorLang
  placeholder?: string
  ariaLabel?: string
  compact?: boolean
  readonly?: boolean
  autofocus?: boolean
  showLineNumbers?: boolean
  saveOnModEnter?: boolean
  cancelOnEscape?: boolean
}>(), {
  language: 'markdown',
  placeholder: '',
  ariaLabel: 'Code editor',
  compact: false,
  readonly: false,
  autofocus: false,
  showLineNumbers: true,
  saveOnModEnter: false,
  cancelOnEscape: false,
})

const emit = defineEmits<{
  'update:modelValue': [value: string]
  save: []
  cancel: []
}>()

const hostRef = ref<HTMLElement | null>(null)
const languageCompartment = new Compartment()
const placeholderCompartment = new Compartment()
const ariaCompartment = new Compartment()

let view: EditorView | null = null
let suppressChange = false
let langLoadSeq = 0

async function applyLanguage(lang: EditorLang) {
  const seq = ++langLoadSeq
  try {
    const ext = await loadEditorLanguageExtension(lang)
    if (!view || seq !== langLoadSeq) return
    view.dispatch({
      effects: languageCompartment.reconfigure(ext),
    })
  }
  catch {
    // Keep the editor usable without highlighting if a language chunk fails to load.
  }
}

function mountEditor() {
  if (!hostRef.value) return
  view?.destroy()

  const shortcutKeymap = Prec.highest(
    keymap.of([
      {
        key: 'Mod-Enter',
        run: () => {
          if (!props.saveOnModEnter) return false
          emit('save')
          return true
        },
      },
      {
        key: 'Ctrl-Enter',
        run: () => {
          if (!props.saveOnModEnter) return false
          emit('save')
          return true
        },
      },
    ]),
  )

  const escapeStopper = EditorView.domEventHandlers({
    keydown(event) {
      if (event.key === 'Escape' && props.cancelOnEscape) {
        event.preventDefault()
        event.stopPropagation()
        emit('cancel')
        return true
      }
      return false
    },
  })

  const extensions = [
    ...(props.readonly ? [] : [shortcutKeymap, escapeStopper]),
    ...createToteEditorBaseExtensions({
      showLineNumbers: props.showLineNumbers,
      readonly: props.readonly,
      compact: props.compact,
    }),
    languageCompartment.of([]),
    placeholderCompartment.of(!props.readonly && props.placeholder ? cmPlaceholder(props.placeholder) : []),
    ariaCompartment.of(EditorView.contentAttributes.of({ 'aria-label': props.ariaLabel })),
    EditorView.lineWrapping,
    ...(props.readonly
      ? [EditorState.readOnly.of(true), EditorView.editable.of(false)]
      : [
          EditorView.updateListener.of((update) => {
            if (update.docChanged && !suppressChange) {
              emit('update:modelValue', update.state.doc.toString())
            }
          }),
        ]),
  ]

  view = new EditorView({
    doc: props.modelValue,
    extensions,
    parent: hostRef.value,
  })

  void applyLanguage(props.language)

  if (props.autofocus && !props.readonly) {
    view.focus()
  }
}

onMounted(() => {
  mountEditor()
})

onBeforeUnmount(() => {
  langLoadSeq += 1
  view?.destroy()
  view = null
})

watch(() => props.modelValue, (next) => {
  if (!view) return
  const current = view.state.doc.toString()
  if (current === next) return
  suppressChange = true
  view.dispatch({
    changes: { from: 0, to: current.length, insert: next },
    ...(props.readonly ? { selection: { anchor: 0 }, scrollIntoView: false } : {}),
  })
  if (props.readonly) {
    view.scrollDOM.scrollTop = 0
  }
  suppressChange = false
})

watch(() => props.language, (next) => {
  void applyLanguage(next)
})

watch(() => props.placeholder, (next) => {
  if (!view) return
  view.dispatch({
    effects: placeholderCompartment.reconfigure(next ? cmPlaceholder(next) : []),
  })
})

watch(() => props.ariaLabel, (next) => {
  if (!view) return
  view.dispatch({
    effects: ariaCompartment.reconfigure(EditorView.contentAttributes.of({ 'aria-label': next })),
  })
})

function focus() {
  view?.focus()
}

function getValue(): string {
  return view?.state.doc.toString() ?? props.modelValue
}

defineExpose({ focus, getValue })
</script>

<template>
  <div
    ref="hostRef"
    class="tote-cm"
    :class="[
      readonly ? 'tote-cm--readonly' : 'h-full overflow-hidden',
      { 'tote-cm--compact': compact },
    ]"
  />
</template>
