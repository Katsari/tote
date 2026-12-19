import { describe, expect, it } from 'vitest'
import { detectEditorLanguage, hasMarkdownSyntax, normalizeEditorLang } from '~/utils/cmLanguages'

describe('normalizeEditorLang', () => {
  it('maps short and full language tags case-insensitively', () => {
    expect(normalizeEditorLang('JSON')).toBe('json')
    expect(normalizeEditorLang('ts')).toBe('typescript')
    expect(normalizeEditorLang('py')).toBe('python')
    expect(normalizeEditorLang('rb')).toBe('ruby')
    expect(normalizeEditorLang('bash')).toBe('shell')
    expect(normalizeEditorLang('rs')).toBe('rust')
    expect(normalizeEditorLang('yml')).toBe('yaml')
    expect(normalizeEditorLang('MD')).toBe('markdown')
    expect(normalizeEditorLang('unknown-lang')).toBeNull()
    expect(normalizeEditorLang(null)).toBeNull()
  })
})

describe('detectEditorLanguage', () => {
  it('detects valid and partial JSON objects and arrays', () => {
    expect(detectEditorLanguage('{"name":"tote","count":3,"ok":true}')).toBe('json')
    expect(detectEditorLanguage('[1, 2, 3]')).toBe('json')
    expect(detectEditorLanguage('{\n  "name": "tote",\n  "items": [')).toBe('json')
  })

  it('detects shell, python, and ruby from shebangs and syntax', () => {
    expect(detectEditorLanguage('#!/usr/bin/env bash\nset -euo pipefail\necho hi')).toBe('shell')
    expect(detectEditorLanguage('export FOO=bar\necho "$FOO"')).toBe('shell')
    expect(detectEditorLanguage('def greet(name: str) -> str:\n    return f"hi {name}"')).toBe('python')
    expect(detectEditorLanguage('from pathlib import Path\nprint(Path.cwd())')).toBe('python')
    expect(detectEditorLanguage('def greet(name)\n  puts "hi #{name}"\nend')).toBe('ruby')
    expect(detectEditorLanguage('require "json"\nitems.each do |item|\n  puts item\nend')).toBe('ruby')
  })

  it('detects TypeScript and JavaScript', () => {
    expect(detectEditorLanguage('export interface Clip {\n  id: string\n}')).toBe('typescript')
    expect(detectEditorLanguage('type Mode = "auto" | "json"')).toBe('typescript')
    expect(detectEditorLanguage('const add = (a, b) => a + b')).toBe('javascript')
    expect(detectEditorLanguage('export function run() {\n  return 1\n}')).toBe('javascript')
  })

  it('detects SQL, HTML, CSS, Rust, YAML, and TOML', () => {
    expect(detectEditorLanguage('SELECT id, content FROM clips WHERE pinned = 1')).toBe('sql')
    expect(detectEditorLanguage('<!DOCTYPE html>\n<html><body>Hello</body></html>')).toBe('html')
    expect(detectEditorLanguage('<div class="card">Hi</div>')).toBe('html')
    expect(detectEditorLanguage('.btn {\n  color: red;\n  padding: 4px;\n}')).toBe('css')
    expect(detectEditorLanguage('pub fn add(a: i32, b: i32) -> i32 {\n    a + b\n}')).toBe('rust')
    expect(detectEditorLanguage('name: tote\nversion: 0.1.0\nprivate: true')).toBe('yaml')
    expect(detectEditorLanguage('[package]\nname = "tote"\nversion = "0.1.0"')).toBe('toml')
  })

  it('falls back to markdown for empty text, plain notes, headings, and fenced blocks', () => {
    expect(detectEditorLanguage('')).toBe('markdown')
    expect(detectEditorLanguage('   \n  ')).toBe('markdown')
    expect(detectEditorLanguage('Just a quick note about tomorrow.')).toBe('markdown')
    expect(detectEditorLanguage('# Notes\n\n- Check the build\n\n```python\ndef x(): pass\n```')).toBe('markdown')
    expect(detectEditorLanguage('```json\n{"a": 1}\n```')).toBe('markdown')
  })
})

describe('hasMarkdownSyntax', () => {
  it('distinguishes explicit Markdown from plain prose', () => {
    expect(hasMarkdownSyntax('')).toBe(false)
    expect(hasMarkdownSyntax('Just a quick note about tomorrow.')).toBe(false)
    expect(hasMarkdownSyntax('# Title\n\nBody text')).toBe(true)
    expect(hasMarkdownSyntax('- First item\n- Second item')).toBe(true)
    expect(hasMarkdownSyntax('Use **bold** or `code`.')).toBe(true)
    expect(hasMarkdownSyntax('See [Tote](https://tote.dev).')).toBe(true)
    expect(hasMarkdownSyntax('> Quoted line')).toBe(true)
    expect(hasMarkdownSyntax('```ts\nconst x = 1\n```')).toBe(true)
  })
})
