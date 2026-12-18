import { describe, expect, it } from 'vitest'
import {
  buildCollectionTree,
  formatCollectionBreadcrumb,
  formatCollectionMenuLabel,
  isDescendantOrSameCollection,
  joinCollectionPath,
  matchesCollectionFilter,
  moveCollectionSibling,
  normalizeCollectionOrder,
  normalizeCollectionPath,
  reorderCollectionSibling,
  rewriteCollectionPrefix,
} from '../app/utils/collections'

describe('collections utilities', () => {
  it('normalizes whitespace and redundant slashes', () => {
    expect(normalizeCollectionPath('  Work / Client A /  ')).toBe('Work/Client A')
    expect(normalizeCollectionPath('Work//SQL///Queries')).toBe('Work/SQL/Queries')
    expect(normalizeCollectionPath('   /  / ')).toBeNull()
    expect(normalizeCollectionPath(null)).toBeNull()
  })

  it('joins parent and child paths cleanly', () => {
    expect(joinCollectionPath('Work', 'Client A')).toBe('Work/Client A')
    expect(joinCollectionPath('Work/Client A', 'SQL/Reports')).toBe('Work/Client A/SQL/Reports')
    expect(joinCollectionPath(null, 'Prompts')).toBe('Prompts')
  })

  it('matches exact collections and descendants without false prefix matches', () => {
    expect(matchesCollectionFilter('Work', 'Work')).toBe(true)
    expect(matchesCollectionFilter('Work/Client A', 'Work')).toBe(true)
    expect(matchesCollectionFilter('Work/Client A/SQL', 'Work')).toBe(true)
    expect(matchesCollectionFilter('Work/Client A/SQL', 'Work/Client A')).toBe(true)
    expect(matchesCollectionFilter('Workflow', 'Work')).toBe(false)
    expect(matchesCollectionFilter(null, 'Work')).toBe(false)
  })

  it('builds a sorted tree and synthesizes implicit parents', () => {
    const tree = buildCollectionTree([
      'Work/Client B',
      'Prompts',
      'Work/Client A/SQL',
      'work/client a',
    ])

    expect(tree.map(n => ({ path: n.path, depth: n.depth }))).toEqual([
      { path: 'Prompts', depth: 0 },
      { path: 'Work', depth: 0 },
      { path: 'Work/Client A', depth: 1 },
      { path: 'Work/Client A/SQL', depth: 2 },
      { path: 'Work/Client B', depth: 1 },
    ])

    expect(formatCollectionBreadcrumb('Work/Client A/SQL')).toBe('Work / Client A / SQL')
    expect(formatCollectionMenuLabel(tree[1]!)).toBe('Work')
    expect(formatCollectionMenuLabel(tree[2]!)).toContain('↳ Client A')
  })

  it('orders siblings by custom order and appends unranked collections alphabetically', () => {
    const paths = ['Commands', 'Prompts', 'SQL', 'Work', 'Work/Client A', 'Work/Client B', 'Work/Meetings']
    const tree = buildCollectionTree(paths, ['Work', 'Work/Meetings', 'Work/Client A', 'SQL'])

    expect(tree.map(n => n.path)).toEqual([
      'Work',
      'Work/Meetings',
      'Work/Client A',
      'Work/Client B',
      'SQL',
      'Commands',
      'Prompts',
    ])
  })

  it('normalizes order and moves or drops siblings strictly within the same parent', () => {
    expect(normalizeCollectionOrder([' Work / Client B ', 'work/client b', '  ', 'SQL'])).toEqual([
      'Work/Client B',
      'SQL',
    ])

    const tree = buildCollectionTree(['Commands', 'SQL', 'Work', 'Work/Client A', 'Work/Client B'])
    const nudged = moveCollectionSibling(tree, 'Work/Client B', -1)
    expect(nudged).toEqual(['Commands', 'SQL', 'Work', 'Work/Client B', 'Work/Client A'])

    // Out-of-bounds move returns null.
    expect(moveCollectionSibling(tree, 'Commands', -1)).toBeNull()

    // Drag across parents is ignored.
    expect(reorderCollectionSibling(tree, 'Work/Client A', 'SQL', false)).toBeNull()

    // Drag Work after Commands at root level.
    const dropped = reorderCollectionSibling(tree, 'Work', 'Commands', true)
    expect(dropped).toEqual(['Commands', 'Work', 'SQL', 'Work/Client A', 'Work/Client B'])
  })

  it('detects descendants and rewrites collection prefixes on rename/reparent', () => {
    expect(isDescendantOrSameCollection('Work', 'Work')).toBe(true)
    expect(isDescendantOrSameCollection('Work', 'Work/Client A')).toBe(true)
    expect(isDescendantOrSameCollection('Work', 'Workflow')).toBe(false)
    expect(rewriteCollectionPrefix('Work/Client A/SQL', 'Work', 'Projects')).toBe('Projects/Client A/SQL')
    expect(rewriteCollectionPrefix('Work', 'Work', 'Projects')).toBe('Projects')
    expect(rewriteCollectionPrefix('SQL', 'Work', 'Projects')).toBe('SQL')
  })
})
