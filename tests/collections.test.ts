import { describe, expect, it } from 'vitest'
import {
  buildCollectionTree,
  formatCollectionBreadcrumb,
  formatCollectionMenuLabel,
  joinCollectionPath,
  matchesCollectionFilter,
  normalizeCollectionPath,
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
})
