import { describe, expect, it } from 'vitest'
import { formatUserError, splitShortcutKeys } from '~/utils/format'

describe('formatUserError', () => {
  it('strips Tauri, JS, and Rust ToteError prefixes and appends recovery', () => {
    const msg = formatUserError(
      'Error invoking "paste_clip": TauriError: clipboard error: display server busy',
      'Try copying again.',
    )
    expect(msg).toBe('Display server busy. Try copying again.')
  })

  it('strips Error wrapper prefixes on Error instances', () => {
    const msg = formatUserError(
      new Error('invalid input: shortcut Super+Alt+V is already registered'),
      'Pick a different shortcut.',
    )
    expect(msg).toBe('Shortcut Super+Alt+V is already registered. Pick a different shortcut.')
  })

  it('maps poisoned lock errors to a calm internal state message', () => {
    const msg = formatUserError('internal state lock poisoned', 'Restart Tote if this repeats.')
    expect(msg).toBe('Tote hit an internal state issue. Restart Tote if this repeats.')
  })

  it('returns only the recovery step for empty or opaque errors', () => {
    expect(formatUserError('', 'Try again.')).toBe('Try again.')
    expect(formatUserError(null, 'Try again.')).toBe('Try again.')
    expect(formatUserError({}, 'Try again.')).toBe('Try again.')
  })

  it('does not duplicate punctuation or an already-present recovery phrase', () => {
    expect(formatUserError('Invalid JSON.', 'Check syntax.')).toBe('Invalid JSON. Check syntax.')
    expect(formatUserError('Failed. Try again.', 'Try again.')).toBe('Failed. Try again.')
  })

  it('handles whitespace-only, prefix-only, long tokens, emoji, CJK, and RTL text', () => {
    expect(formatUserError('   \n\t  ', 'Try again.')).toBe('Try again.')
    expect(formatUserError('Error invoking "save_clip":   ', 'Try again.')).toBe('Try again.')

    const longToken = 'k'.repeat(240)
    expect(formatUserError(longToken, 'Retry.')).toBe(`K${'k'.repeat(239)}. Retry.`)

    expect(formatUserError('👨‍👩‍👧‍👦 clip missing', 'Retry.')).toBe('👨‍👩‍👧‍👦 clip missing. Retry.')
    expect(formatUserError('日本語エラー', 'Retry.')).toBe('日本語エラー. Retry.')
    expect(formatUserError('مرحبا خطأ', 'Retry.')).toBe('مرحبا خطأ. Retry.')
  })
})

describe('splitShortcutKeys', () => {
  it('splits modifier chains into trimmed keycap tokens', () => {
    expect(splitShortcutKeys('Ctrl + Shift + V')).toEqual(['Ctrl', 'Shift', 'V'])
    expect(splitShortcutKeys('Super+Alt+V')).toEqual(['Super', 'Alt', 'V'])
  })

  it('falls back to the default shortcut when empty', () => {
    expect(splitShortcutKeys(null)).toEqual(['Super', 'Alt', 'V'])
    expect(splitShortcutKeys(undefined)).toEqual(['Super', 'Alt', 'V'])
    expect(splitShortcutKeys('  +  ')).toEqual(['Super', 'Alt', 'V'])
  })
})
