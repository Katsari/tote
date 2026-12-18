import type { Extension } from '@codemirror/state'
import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete'
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import {
  HighlightStyle,
  bracketMatching,
  foldGutter,
  indentOnInput,
  syntaxHighlighting,
} from '@codemirror/language'
import {
  drawSelection,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
} from '@codemirror/view'
import { tags } from '@lezer/highlight'

/**
 * Custom Warm Obsidian / Warm Paper highlight style driven by `--tote-syntax-*`
 * CSS variables in `app/assets/css/main.css` so theme switching stays instant
 * and preview/edit share identical colors without basicSetup's light defaults.
 */
export const toteHighlightStyle = HighlightStyle.define([
  { tag: tags.comment, color: 'var(--tote-syntax-comment)', fontStyle: 'italic' },
  { tag: [tags.keyword, tags.controlKeyword, tags.moduleKeyword, tags.definitionKeyword], color: 'var(--tote-syntax-keyword)' },
  { tag: [tags.string, tags.special(tags.string), tags.regexp, tags.escape], color: 'var(--tote-syntax-string)' },
  { tag: [tags.number, tags.integer, tags.float, tags.bool, tags.null, tags.atom], color: 'var(--tote-syntax-number)' },
  { tag: [tags.propertyName, tags.attributeName, tags.labelName], color: 'var(--tote-syntax-property)' },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName)], color: 'var(--tote-syntax-function)' },
  { tag: [tags.typeName, tags.className, tags.namespace, tags.tagName], color: 'var(--tote-syntax-type)' },
  { tag: [tags.operator, tags.operatorKeyword, tags.compareOperator, tags.logicOperator], color: 'var(--tote-syntax-operator)' },
  { tag: [tags.punctuation, tags.separator, tags.bracket, tags.brace, tags.squareBracket, tags.angleBracket], color: 'var(--tote-syntax-punctuation)' },
  { tag: [tags.variableName, tags.definition(tags.variableName)], color: 'var(--tote-syntax-variable)' },
  { tag: [tags.meta, tags.annotation, tags.modifier], color: 'var(--tote-syntax-meta)' },
  { tag: tags.processingInstruction, color: 'var(--tote-syntax-heading-marker)' },
  {
    tag: [tags.heading, tags.heading1, tags.heading2, tags.heading3, tags.heading4, tags.heading5, tags.heading6],
    color: 'var(--tote-syntax-heading)',
    fontWeight: '600',
    textDecoration: 'none',
  },
  { tag: tags.strong, fontWeight: '600', color: 'var(--tote-text)' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.strikethrough, textDecoration: 'line-through', color: 'var(--tote-text-muted)' },
  { tag: [tags.link, tags.url], color: 'var(--tote-syntax-link)', textDecoration: 'underline', textUnderlineOffset: '2px' },
  { tag: tags.monospace, color: 'var(--tote-syntax-string)' },
  { tag: tags.quote, color: 'var(--tote-text-muted)', fontStyle: 'italic' },
  { tag: tags.list, color: 'var(--tote-syntax-heading-marker)' },
  { tag: tags.invalid, color: 'var(--tote-danger)' },
])

export function createToteEditorBaseExtensions(options: { showLineNumbers?: boolean, readonly?: boolean, compact?: boolean } = {}): Extension[] {
  const showLineNumbers = options.showLineNumbers ?? true
  const readonly = options.readonly ?? false
  const compact = options.compact ?? false

  if (readonly) {
    return [
      ...(showLineNumbers ? [lineNumbers()] : []),
      highlightSpecialChars(),
      drawSelection(),
      bracketMatching(),
      syntaxHighlighting(toteHighlightStyle),
    ]
  }

  return [
    ...(showLineNumbers ? [lineNumbers(), highlightActiveLineGutter()] : []),
    highlightSpecialChars(),
    history(),
    ...(!compact ? [foldGutter()] : []),
    drawSelection(),
    indentOnInput(),
    bracketMatching(),
    closeBrackets(),
    highlightActiveLine(),
    syntaxHighlighting(toteHighlightStyle),
    keymap.of([
      ...closeBracketsKeymap,
      ...defaultKeymap,
      ...historyKeymap,
    ]),
  ]
}
