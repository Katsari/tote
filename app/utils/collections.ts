export const DEFAULT_COLLECTIONS = ['Work', 'Notes', 'Commands', 'Prompts', 'Read later'] as const

export interface CollectionTreeNode {
  path: string
  name: string
  depth: number
  parent: string | null
}

/**
 * Normalizes a slash-delimited path (e.g. " Work / Client A / " to "Work/Client A").
 * Returns null when empty.
 */
export function normalizeCollectionPath(raw: string | null | undefined): string | null {
  if (!raw) return null
  const parts = raw
    .split('/')
    .map(segment => segment.trim())
    .filter(Boolean)
  return parts.length > 0 ? parts.join('/') : null
}

export function joinCollectionPath(parent: string | null | undefined, name: string): string | null {
  const cleanParent = normalizeCollectionPath(parent)
  const cleanName = normalizeCollectionPath(name)
  if (!cleanName) return cleanParent
  if (!cleanParent) return cleanName
  return `${cleanParent}/${cleanName}`
}

export function matchesCollectionFilter(
  clipCollection: string | null | undefined,
  filterCollection: string | null | undefined,
): boolean {
  const filter = normalizeCollectionPath(filterCollection)
  if (!filter) return true
  const clip = normalizeCollectionPath(clipCollection)
  if (!clip) return false
  return clip === filter || clip.startsWith(`${filter}/`)
}

export function formatCollectionBreadcrumb(path: string | null | undefined): string {
  const clean = normalizeCollectionPath(path)
  return clean ? clean.split('/').join(' / ') : ''
}

/**
 * Builds a depth-first flat tree from collection paths.
 * Synthesizes missing parent nodes. When `order` is provided, siblings follow
 * their index in `order` first and then sort alphabetically.
 */
export function buildCollectionTree(
  paths: readonly string[],
  order?: readonly string[],
): CollectionTreeNode[] {
  interface InternalNode {
    path: string
    name: string
    parent: string | null
    children: Map<string, InternalNode>
  }

  const rank = new Map<string, number>()
  if (order && order.length > 0) {
    for (let i = 0; i < order.length; i++) {
      const clean = normalizeCollectionPath(order[i])
      if (!clean) continue
      const key = clean.toLowerCase()
      if (!rank.has(key)) {
        rank.set(key, i)
      }
    }
  }

  const roots = new Map<string, InternalNode>()

  for (const raw of paths) {
    const clean = normalizeCollectionPath(raw)
    if (!clean) continue
    const segments = clean.split('/')
    let currentMap = roots
    let currentPath = ''

    for (const segment of segments) {
      const parentPath = currentPath || null
      currentPath = currentPath ? `${currentPath}/${segment}` : segment
      const key = segment.toLowerCase()
      let node = currentMap.get(key)
      if (!node) {
        node = {
          path: currentPath,
          name: segment,
          parent: parentPath,
          children: new Map(),
        }
        currentMap.set(key, node)
      }
      currentMap = node.children
    }
  }

  const out: CollectionTreeNode[] = []
  const visit = (map: Map<string, InternalNode>, depth: number) => {
    const sorted = Array.from(map.values()).sort((a, b) => {
      const ra = rank.get(a.path.toLowerCase()) ?? Number.POSITIVE_INFINITY
      const rb = rank.get(b.path.toLowerCase()) ?? Number.POSITIVE_INFINITY
      if (ra !== rb) return ra - rb
      return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
    })
    for (const node of sorted) {
      out.push({
        path: node.path,
        name: node.name,
        depth,
        parent: node.parent,
      })
      visit(node.children, depth + 1)
    }
  }

  visit(roots, 0)
  return out
}

function replaceParentSiblingOrder(
  nodes: readonly CollectionTreeNode[],
  parent: string | null,
  newSiblingPaths: readonly string[],
): string[] {
  const next: string[] = []
  let inserted = false
  for (const node of nodes) {
    if (node.parent === parent) {
      if (!inserted) {
        inserted = true
        next.push(...newSiblingPaths)
      }
    }
    else {
      next.push(node.path)
    }
  }
  return next
}

export function normalizeCollectionOrder(order: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of order) {
    const clean = normalizeCollectionPath(raw)
    if (!clean) continue
    const key = clean.toLowerCase()
    if (!seen.has(key)) {
      seen.add(key)
      out.push(clean)
    }
  }
  return out
}

/**
 * Moves a collection up (-1) or down (+1) among its siblings.
 * Returns null if the path is missing or the move is out of bounds.
 */
export function moveCollectionSibling(
  nodes: readonly CollectionTreeNode[],
  path: string,
  delta: -1 | 1,
): string[] | null {
  const target = nodes.find(n => n.path === path)
  if (!target) return null
  const siblings = nodes.filter(n => n.parent === target.parent).map(n => n.path)
  const fromIdx = siblings.indexOf(path)
  const toIdx = fromIdx + delta
  if (fromIdx < 0 || toIdx < 0 || toIdx >= siblings.length) return null
  const [item] = siblings.splice(fromIdx, 1)
  siblings.splice(toIdx, 0, item!)
  return replaceParentSiblingOrder(nodes, target.parent, siblings)
}

/**
 * Moves `dragPath` before or after `targetPath` when both share the same parent.
 * Returns null if invalid or unchanged.
 */
export function reorderCollectionSibling(
  nodes: readonly CollectionTreeNode[],
  dragPath: string,
  targetPath: string,
  placeAfter: boolean,
): string[] | null {
  if (!dragPath || !targetPath || dragPath === targetPath) return null
  const dragNode = nodes.find(n => n.path === dragPath)
  const targetNode = nodes.find(n => n.path === targetPath)
  if (!dragNode || !targetNode || dragNode.parent !== targetNode.parent) return null
  const siblings = nodes.filter(n => n.parent === dragNode.parent).map(n => n.path)
  const fromIdx = siblings.indexOf(dragPath)
  if (fromIdx < 0) return null
  siblings.splice(fromIdx, 1)
  let toIdx = siblings.indexOf(targetPath)
  if (toIdx < 0) return null
  if (placeAfter) toIdx += 1
  siblings.splice(toIdx, 0, dragPath)
  return replaceParentSiblingOrder(nodes, dragNode.parent, siblings)
}

export function isDescendantOrSameCollection(
  parent: string | null | undefined,
  candidate: string | null | undefined,
): boolean {
  const p = normalizeCollectionPath(parent)
  const c = normalizeCollectionPath(candidate)
  if (!p || !c) return false
  const pl = p.toLowerCase()
  const cl = c.toLowerCase()
  return cl === pl || cl.startsWith(`${pl}/`)
}

export function rewriteCollectionPrefix(path: string, from: string, to: string): string {
  const cleanPath = normalizeCollectionPath(path)
  const cleanFrom = normalizeCollectionPath(from)
  const cleanTo = normalizeCollectionPath(to)
  if (!cleanPath || !cleanFrom || !cleanTo) return path
  const pl = cleanPath.toLowerCase()
  const fl = cleanFrom.toLowerCase()
  if (pl === fl) return cleanTo
  if (pl.startsWith(`${fl}/`)) {
    return `${cleanTo}${cleanPath.slice(cleanFrom.length)}`
  }
  return cleanPath
}

export function formatCollectionMenuLabel(node: CollectionTreeNode): string {
  if (node.depth === 0) return node.name
  return `${'\u00A0\u00A0'.repeat(node.depth)}↳ ${node.name}`
}

export const ALL_COLLECTIONS_SENTINEL = '__all__'

/**
 * Resolves a multi-select update that includes an "All" sentinel option.
 * Returns `null` when all collections are allowed, or a normalized list of collection paths.
 */
export function resolveAllowedCollectionsSelection(
  current: readonly string[] | null | undefined,
  nextSelection: readonly string[],
  allSentinel = ALL_COLLECTIONS_SENTINEL,
): string[] | null {
  const wasAll = !current || current.length === 0
  const hasAll = nextSelection.includes(allSentinel)
  const specific: string[] = []
  const seen = new Set<string>()
  for (const raw of nextSelection) {
    if (raw === allSentinel) continue
    const clean = normalizeCollectionPath(raw)
    if (!clean) continue
    const key = clean.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    specific.push(clean)
  }

  if (!wasAll && hasAll) return null
  if (specific.length === 0) return null
  return specific
}
