#!/usr/bin/env node
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const CHANGELOG_PATH = resolve(ROOT, 'CHANGELOG.md')
const REPO_URL = 'https://github.com/Katsari/tote'

const rawTag = process.argv[2]?.trim()
if (!rawTag) {
  console.error('Usage: node scripts/extract-release-notes.mjs <tag-or-version>')
  process.exit(2)
}

const version = rawTag.replace(/^v/, '')
const tag = `v${version}`
const content = readFileSync(CHANGELOG_PATH, 'utf8').replace(/\r\n/g, '\n')
const headingRe = /^## \[([^\]]+)\](?:[^\n]*)$/gm

const sections = []
let match
while ((match = headingRe.exec(content)) !== null) {
  sections.push({
    name: match[1].trim(),
    start: match.index,
    bodyStart: match.index + match[0].length,
  })
}

const idx = sections.findIndex(s => s.name === version)
if (idx === -1) {
  process.exit(1)
}

const nextStart = sections[idx + 1]?.start ?? content.length
const body = content.slice(sections[idx].bodyStart, nextStart).trim()
if (!body) {
  process.exit(1)
}

const prev = sections.slice(idx + 1).find(s => /^\d+\.\d+\.\d+/.test(s.name))
const hasCompareLink = body.includes('/compare/')
const footer = prev && !hasCompareLink
  ? `\n\n**Full Changelog:** ${REPO_URL}/compare/v${prev.name}...${tag}`
  : ''

process.stdout.write(`${body}${footer}\n`)
