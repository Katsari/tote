<script setup lang="ts">
import { normalizeTaskListMarkdown } from '~/utils/markdownPreview'

const props = defineProps<{
  content: string
  ariaLabel?: string
}>()

const renderedContent = computed(() => normalizeTaskListMarkdown(props.content))

const editorUi = {
  root: 'w-full',
  content: 'w-full',
  base: [
    'w-full max-w-[68ch] outline-none px-4 py-3 sm:px-4 text-[13px] leading-[1.6] text-[var(--tote-text)] *:my-2.5 *:first:mt-0 *:last:mb-0',
    '[&_p]:leading-[1.6]',
    '[&_a]:text-[var(--tote-accent-text)] [&_a]:border-b [&_a]:border-[var(--tote-accent)]/40 [&_a]:font-medium [&_a]:hover:border-[var(--tote-accent)]',
    '[&_:is(h1,h2,h3,h4,h5,h6)]:text-[var(--tote-text)] [&_:is(h1,h2,h3,h4,h5,h6)]:font-semibold [&_:is(h1,h2,h3,h4,h5,h6)]:leading-snug [&_:is(h1,h2,h3,h4,h5,h6)]:mt-4 [&_:is(h1,h2,h3,h4,h5,h6)]:mb-1.5',
    '[&_h1]:text-[17px] [&_h1]:tracking-[-0.015em]',
    '[&_h2]:text-[15px] [&_h2]:tracking-[-0.01em]',
    '[&_h3]:text-[13.5px]',
    '[&_h4]:text-[13px] [&_h5]:text-[13px] [&_h6]:text-[13px]',
    '[&_:is(h1,h2,h3,h4,h5,h6)>code]:text-[0.88em] [&_:is(h1,h2,h3,h4,h5,h6)>code]:leading-[1.2] [&_:is(h1,h2,h3,h4,h5,h6)>code]:font-semibold [&_:is(h1,h2,h3,h4,h5,h6)>code]:px-1 [&_:is(h1,h2,h3,h4,h5,h6)>code]:py-[1px] [&_:is(h1,h2,h3,h4,h5,h6)>code]:border-0',
    '[&_h2>code]:text-[0.88em] [&_h2>code]:leading-[1.2]',
    '[&_h3>code]:text-[0.88em] [&_h3>code]:leading-[1.2]',
    '[&_blockquote]:border-s-2 [&_blockquote]:border-[var(--tote-border-strong)] [&_blockquote]:ps-3 [&_blockquote]:text-[var(--tote-text-muted)] [&_blockquote]:not-italic',
    '[&_[data-type=horizontalRule]]:my-4 [&_[data-type=horizontalRule]]:py-1',
    '[&_hr]:border-t [&_hr]:border-[var(--tote-border)]',
    '[&_pre]:rounded-md [&_pre]:border-0 [&_pre]:bg-[var(--tote-surface-subtle)] [&_pre]:px-3 [&_pre]:py-2.5 [&_pre]:font-mono [&_pre]:text-[12px] [&_pre]:leading-[1.55] [&_pre]:whitespace-pre-wrap [&_pre]:break-words',
    '[&_pre_code]:p-0 [&_pre_code]:border-0 [&_pre_code]:bg-transparent [&_pre_code]:text-inherit [&_pre_code]:inline',
    '[&_code]:inline [&_code]:rounded-sm [&_code]:border-0 [&_code]:bg-[var(--tote-surface-subtle)] [&_code]:px-1 [&_code]:py-[1px] [&_code]:font-mono [&_code]:text-[11.5px] [&_code]:font-normal [&_code]:text-[var(--tote-text)]',
    '[&_:is(ul,ol)]:ps-5 [&_li]:my-1 [&_li]:ps-1',
  ].join(' '),
}
</script>

<template>
  <UEditor
    :model-value="renderedContent"
    content-type="markdown"
    :editable="false"
    :image="false"
    :mention="false"
    :aria-label="props.ariaLabel || 'Markdown preview'"
    :ui="editorUi"
    class="w-full"
  />
</template>
