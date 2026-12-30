import { describe, expect, it } from 'vitest'
import type { Clip } from '~/types/tote'
import {
  activeModifiersFromKeyboardEvent,
  clipTypeIcon,
  formatBackupResultMeta,
  formatDurationMs,
  formatShortcutKeyCap,
  formatShortcutLabel,
  formatUserError,
  imageClipLabel,
  isSuperKeyEvent,
  shortcutFromKeyboardEvent,
  splitShortcutKeys,
} from '~/utils/format'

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

describe('imageClipLabel', () => {
  it('uses original filename when imagePath is not a UUID on Linux or Windows', () => {
    expect(imageClipLabel({ imagePath: '/tmp/dashboard-mock.png', ocrText: null, sourceApp: 'Firefox' })).toBe('dashboard-mock.png')
    expect(imageClipLabel({ imagePath: 'C:\\Users\\gaby\\Pictures\\release-notes.png', ocrText: null, sourceApp: 'Chrome' })).toBe('release-notes.png')
  })

  it('falls back to first OCR line, then timestamped Screenshot label, then Screenshot for UUID filenames', () => {
    expect(
      imageClipLabel({
        imagePath: '/home/user/.local/share/dev.tote.desktop/images/550e8400-e29b-41d4-a716-446655440000.png',
        ocrText: '  Release notes v2\nSecond line',
        sourceApp: 'Firefox',
      }),
    ).toBe('Release notes v2')

    const now = new Date(2026, 11, 30, 14, 15, 0).getTime()
    const earlierToday = new Date(2026, 11, 30, 11, 42, 0).getTime()
    const yesterday = new Date(2026, 11, 29, 9, 5, 0).getTime()

    const sameDayLabel = imageClipLabel(
      {
        imagePath: 'C:\\Users\\gaby\\AppData\\Roaming\\dev.tote.desktop\\images\\550e8400-e29b-41d4-a716-446655440000.png',
        ocrText: null,
        sourceApp: 'Edge',
        createdAt: earlierToday,
      },
      now,
    )
    expect(sameDayLabel.startsWith('Screenshot, ')).toBe(true)
    expect(sameDayLabel).toContain('42')
    expect(sameDayLabel).not.toContain('Edge')

    const olderDayLabel = imageClipLabel(
      {
        imagePath: '/home/user/images/550e8400-e29b-41d4-a716-446655440000.png',
        ocrText: null,
        sourceApp: 'Firefox',
        createdAt: yesterday,
      },
      now,
    )
    expect(olderDayLabel.startsWith('Screenshot, ')).toBe(true)
    expect(olderDayLabel).toContain('29')
    expect(olderDayLabel).not.toContain('Firefox')

    expect(
      imageClipLabel({
        imagePath: 'data:image/png;base64,abc',
        ocrText: null,
        sourceApp: null,
      }),
    ).toBe('Screenshot')
  })
})

describe('clipTypeIcon', () => {
  const base: Clip = {
    id: '1',
    kind: 'text',
    content: 'hi',
    preview: 'hi',
    language: null,
    imagePath: null,
    width: null,
    height: null,
    byteSize: 2,
    ocrText: null,
    sourceApp: null,
    contentHash: 'h',
    pinned: false,
    collection: null,
    mcpShared: false,
    expiresAt: null,
    createdAt: 0,
    updatedAt: 0,
  }

  it('maps clip kinds and code languages to bundled Lucide icons', () => {
    expect(clipTypeIcon({ ...base, kind: 'image' })).toBe('i-coolicons-image-round')
    expect(clipTypeIcon({ ...base, kind: 'link' })).toBe('i-coolicons-link-round')
    expect(clipTypeIcon({ ...base, kind: 'code', language: 'SH' })).toBe('i-coolicons-terminal-round')
    expect(clipTypeIcon({ ...base, kind: 'code', language: 'JSON' })).toBe('i-coolicons-braces-round')
    expect(clipTypeIcon({ ...base, kind: 'code', language: 'SQL' })).toBe('i-coolicons-database-round')
    expect(clipTypeIcon({ ...base, kind: 'code', language: 'TS' })).toBe('i-coolicons-file-code-round')
    expect(clipTypeIcon({ ...base, kind: 'code', language: 'MD' })).toBe('i-coolicons-file-text-round')
    expect(clipTypeIcon({ ...base, expiresAt: 12345 })).toBe('i-coolicons-key-round')
    expect(clipTypeIcon({ ...base, expiresAt: 12345, pinned: true })).toBe('i-coolicons-file-text-round')
  })
})

describe('shortcutFromKeyboardEvent', () => {
  it('captures canonical modifier + physical key combinations', () => {
    expect(shortcutFromKeyboardEvent({
      code: 'KeyX',
      key: 'X',
      ctrlKey: true,
      altKey: false,
      shiftKey: true,
      metaKey: false,
    })).toBe('Ctrl+Shift+X')

    expect(shortcutFromKeyboardEvent({
      code: 'KeyV',
      key: '√',
      ctrlKey: false,
      altKey: true,
      shiftKey: false,
      metaKey: true,
    })).toBe('Alt+Super+V')

    expect(shortcutFromKeyboardEvent({
      code: 'Space',
      key: ' ',
      ctrlKey: true,
      altKey: true,
      shiftKey: false,
      metaKey: false,
    })).toBe('Ctrl+Alt+Space')
  })

  it('ignores bare keys and modifier-only presses', () => {
    expect(shortcutFromKeyboardEvent({
      code: 'KeyV',
      key: 'v',
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      metaKey: false,
    })).toBeNull()

    expect(shortcutFromKeyboardEvent({
      code: 'ControlLeft',
      key: 'Control',
      ctrlKey: true,
      altKey: false,
      shiftKey: false,
      metaKey: false,
    })).toBeNull()

    expect(activeModifiersFromKeyboardEvent({
      code: 'ShiftLeft',
      key: 'Shift',
      ctrlKey: true,
      altKey: false,
      shiftKey: true,
      metaKey: false,
    })).toEqual(['Ctrl', 'Shift'])

    expect(shortcutFromKeyboardEvent({
      code: 'KeyX',
      key: 'x',
      ctrlKey: false,
      altKey: true,
      shiftKey: false,
      metaKey: false,
      getModifierState: mod => mod === 'OS',
    })).toBe('Alt+Super+X')

    expect(shortcutFromKeyboardEvent({
      code: 'KeyV',
      key: 'v',
      ctrlKey: false,
      altKey: true,
      shiftKey: false,
      metaKey: false,
    }, { forceSuper: true })).toBe('Alt+Super+V')

    expect(isSuperKeyEvent({ code: 'OSLeft', key: 'OS' })).toBe(true)
    expect(isSuperKeyEvent({ code: 'MetaLeft', key: 'Meta' })).toBe(true)
    expect(formatShortcutKeyCap('Super', 'windows')).toBe('Win')
    expect(formatShortcutKeyCap('Super', 'x11')).toBe('Super')
    expect(formatShortcutLabel('Super+Alt+V', 'windows')).toBe('Win+Alt+V')
    expect(formatShortcutLabel('Super+Alt+V', 'wayland')).toBe('Super+Alt+V')
  })
})

describe('backup summary formatting', () => {
  it('formats durations in ms below one second and seconds above', () => {
    expect(formatDurationMs(0)).toBe('0 ms')
    expect(formatDurationMs(184.4)).toBe('184 ms')
    expect(formatDurationMs(1000)).toBe('1.0 s')
    expect(formatDurationMs(2450)).toBe('2.5 s')
  })

  it('formats archive size, timing, and item counts without middle dots', () => {
    const full = formatBackupResultMeta({
      archiveBytes: 1_500_000,
      durationMs: 180,
      clipCount: 420,
      imageCount: 18,
      scratchpadCount: 3,
      ruleCount: 2,
    })
    expect(full).toBe('1.4 MB in 180 ms: 420 clips, 18 images, 3 scratchpads, 2 rules')
    expect(full).not.toContain('·')

    expect(
      formatBackupResultMeta({
        archiveBytes: 2048,
        durationMs: 1200,
        clipCount: 1,
        imageCount: 1,
        scratchpadCount: 0,
        ruleCount: 0,
      }),
    ).toBe('2.0 KB in 1.2 s: 1 clip, 1 image')

    expect(
      formatBackupResultMeta({
        archiveBytes: 0,
        durationMs: 42,
        clipCount: 0,
        imageCount: 0,
        scratchpadCount: 0,
        ruleCount: 0,
      }),
    ).toBe('Done in 42 ms: 0 clips')
  })
})
