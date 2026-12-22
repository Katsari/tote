import { describe, expect, it } from 'vitest'
import {
  extractTemplateVariables,
  hasTemplatePlaceholders,
  renderTemplate,
} from '../app/utils/templates'

describe('templates', () => {
  it('extracts unique user placeholders and excludes built-in tokens', () => {
    const text = 'git checkout -b {{branch}} # {{ticket}} on {{date}} by {{branch}}'
    expect(extractTemplateVariables(text)).toEqual(['branch', 'ticket'])
    expect(hasTemplatePlaceholders(text)).toBe(true)
  })

  it('returns empty list for plain text or built-in-only templates', () => {
    expect(extractTemplateVariables('plain text')).toEqual([])
    expect(hasTemplatePlaceholders('plain text')).toBe(false)
    expect(extractTemplateVariables('Today is {{date}}')).toEqual([])
    expect(hasTemplatePlaceholders('Today is {{date}}')).toBe(true)
  })

  it('renders user values and built-in date, time, datetime, and clipboard tokens', () => {
    const fixedNow = new Date(2026, 11, 22, 9, 5)
    const rendered = renderTemplate(
      'PR for {{ticket}} ({{date}} {{time}} / {{datetime}}): {{clipboard}}',
      { ticket: 'ENG-42' },
      { now: fixedNow, clipboard: 'fix null check' },
    )
    expect(rendered).toBe('PR for ENG-42 (2026-12-22 09:05 / 2026-12-22 09:05): fix null check')
  })

  it('preserves unknown placeholders when no value is supplied', () => {
    expect(renderTemplate('Hello {{name}}', {})).toBe('Hello {{name}}')
  })
})
