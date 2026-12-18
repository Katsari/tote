export const DEFAULT_COLLECTIONS = ['Work', 'SQL', 'Commands', 'Prompts'] as const

export interface CollectionTreeNode {
  path: string
  name: string
  depth: number
  parent: string | null
}

/**
 * Normalizes a slash-delimited collection path (e.g. " Work / Client A / " -> "Work/Client A").
 * Returns null when empty or only slashes/whitespace.
 */
export function normalizeCollectionPath(raw: string | null | undefined): string | null {
  if (!raw) return null
  const parts = raw
    .split('/')
    .map(segment => segment.trim())
    .filter(Boolean)
  return parts.length > 0 ? parts.join('/') : null
}

/**
 * Joins an optional parent collection path and a child name or path.
 */
export function joinCollectionPath(parent: string | null | undefined, name: string): string | null {
  const cleanParent = normalizeCollectionPath(parent)
  const cleanName = normalizeCollectionPath(name)
  if (!cleanName) return cleanParent
  if (!cleanParent) return cleanName
  return `${cleanParent}/${cleanName}`
}

/**
 * Returns true if `clipCollection` equals `filterCollection` or lives inside it as a sub-collection.
 */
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

/**
 * Formats "Work/Client A/SQL" as "Work / Client A / SQL" for readable labels.
 */
export function formatCollectionBreadcrumb(path: string | null | undefined): string {
  const clean = normalizeCollectionPath(path)
  return clean ? clean.split('/').join(' / ') : ''
}

/**
 * Builds a depth-first flat list of tree nodes from collection paths.
 * Implicit parent collections (e.g. "Work" for "Work/Client A") are synthesized automatically.
 */
export function buildCollectionTree(paths: readonly string[]): CollectionTreeNode[] {
  interface InternalNode {
    path: string
    name: string
    parent: string | null
    children: Map<string, InternalNode>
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
    const sorted = Array.from(map.values()).sort((a, b) =>
      a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }),
    )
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

/**
 * Renders a compact indented label for menus so sub-collections read clearly at a glance.
 */
export function formatCollectionMenuLabel(node: CollectionTreeNode): string {
  if (node.depth === 0) return node.name
  return `${'\u00A0\u00A0'.repeat(node.depth)}↳ ${node.name}`
}
