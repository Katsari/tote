import { describe, expect, it } from 'vitest'
import { createSeedClips } from '../app/utils/mockData'
import { buildCollectionTree, matchesCollectionFilter } from '../app/utils/collections'
import { formatRelativeAge } from '../app/utils/format'

describe('2000-clip scale checks', () => {
  it('generates 2000 deterministic clips with unique ids and hashes', () => {
    const a = createSeedClips(2000)
    const b = createSeedClips(2000)

    expect(a).toHaveLength(2000)
    expect(new Set(a.map(c => c.id)).size).toBe(2000)
    expect(new Set(a.map(c => c.contentHash)).size).toBe(2000)
    expect(a.map(c => c.id)).toEqual(b.map(c => c.id))
    expect(a.map(c => c.kind)).toEqual(b.map(c => c.kind))
  })

  it('builds collection tree and filters 2000 clips quickly', () => {
    const clips = createSeedClips(2000)
    const started = performance.now()
    const collections = Array.from(
      new Set(clips.map(c => c.collection).filter((v): v is string => Boolean(v))),
    )
    const tree = buildCollectionTree(collections)
    const workClips = clips.filter(c => matchesCollectionFilter(c.collection, 'Work'))
    const elapsed = performance.now() - started

    expect(tree.length).toBeGreaterThanOrEqual(10)
    expect(workClips.length).toBeGreaterThan(200)
    expect(elapsed).toBeLessThan(100)
  })

  it('formats 2000 relative ages quickly using the cached formatter', () => {
    const clips = createSeedClips(2000)
    const now = Date.now()
    const started = performance.now()
    const ages = clips.map(c => formatRelativeAge(c.updatedAt, now))
    const elapsed = performance.now() - started

    expect(ages).toHaveLength(2000)
    expect(ages[0]).toBeTruthy()
    expect(elapsed).toBeLessThan(100)
  })
})
