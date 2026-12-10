/**
 * Disk usage treemap: the tree diskUsage.ts builds, the slice of it the page
 * draws, and the layout. Pure - no fs - so the renderer can import squarify.
 */

export interface DuNode {
  name: string
  /** Bytes, this node and everything under it. */
  size: number
  /** Files under this node; 1 for a file. */
  count: number
  /** Present on folders. */
  kids?: DuNode[]
  /** A lump of small files or folders, not one item. */
  rest?: true
}

/** The node at `path` (names from the root down), or null. */
export function findNode(root: DuNode, path: readonly string[]): DuNode | null {
  let n: DuNode | undefined = root
  for (const name of path) {
    n = n.kids?.find((k) => !k.rest && k.name === name)
    if (!n) return null
  }
  return n
}

/**
 * A copy of `node` down to `depth` levels of children, largest first. Items
 * under `minFrac` of the node's size are merged into one rest item per folder:
 * they would be too small to see, and the page sends only what it draws.
 */
export function duView(node: DuNode, depth = 2, minFrac = 0.001): DuNode {
  const min = node.size * minFrac
  const cut = (n: DuNode, d: number): DuNode => {
    const base: DuNode = { name: n.name, size: n.size, count: n.count }
    if (n.rest) base.rest = true
    if (!n.kids) return base
    base.kids = []
    if (d === 0) return base
    let restSize = 0
    let restCount = 0
    for (const k of [...n.kids].sort((a, b) => b.size - a.size)) {
      if (k.size >= min && !k.rest) base.kids.push(cut(k, d - 1))
      else {
        restSize += k.size
        restCount += k.count
      }
    }
    if (restSize > 0) base.kids.push({ name: '', size: restSize, count: restCount, rest: true })
    return base
  }
  return cut(node, depth)
}

/** 1.5 KB, 12.3 MB, 412 GB: three significant figures at most. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let v = bytes / 1024
  let i = 0
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i++
  }
  return `${v >= 100 ? Math.round(v) : v.toFixed(1)} ${units[i]}`
}

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

/**
 * Squarified treemap (Bruls, Huizing, van Wijk 2000): rows of items laid
 * along the shorter side, a row closed when adding the next item would make
 * its worst aspect ratio worse. Items of size 0 are left out.
 */
export function squarify<T extends { size: number }>(
  items: readonly T[],
  box: Rect
): Array<Rect & { item: T }> {
  const out: Array<Rect & { item: T }> = []
  const list = items.filter((i) => i.size > 0).sort((a, b) => b.size - a.size)
  const total = list.reduce((s, i) => s + i.size, 0)
  if (!total || box.w <= 0 || box.h <= 0) return out
  const scale = (box.w * box.h) / total
  let { x, y, w, h } = box
  let row: T[] = []
  let rowArea = 0
  const worst = (area: number, min: number, max: number, side: number): number =>
    Math.max((side * side * max) / (area * area), (area * area) / (side * side * min))
  const place = (): void => {
    if (w >= h) {
      const cw = rowArea / h
      let cy = y
      for (const it of row) {
        const ih = (it.size * scale) / cw
        out.push({ x, y: cy, w: cw, h: ih, item: it })
        cy += ih
      }
      x += cw
      w -= cw
    } else {
      const rh = rowArea / w
      let cx = x
      for (const it of row) {
        const iw = (it.size * scale) / rh
        out.push({ x: cx, y, w: iw, h: rh, item: it })
        cx += iw
      }
      y += rh
      h -= rh
    }
    row = []
    rowArea = 0
  }
  for (const it of list) {
    const a = it.size * scale
    if (row.length) {
      const side = Math.min(w, h)
      // Sorted largest first: the row's max is its first item, its min the last.
      const max = row[0].size * scale
      const min = row[row.length - 1].size * scale
      if (worst(rowArea + a, a, max, side) > worst(rowArea, min, max, side)) place()
    }
    row.push(it)
    rowArea += a
  }
  if (row.length) place()
  return out
}
