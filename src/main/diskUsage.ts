import fs from 'fs'
import { join } from 'path'
import type { DuNode } from './treemap.ts'

/**
 * The disk usage walk: every folder and file under a root, by size. It reads
 * folder listings and file sizes only, never a file's contents, and writes
 * nothing. Runs in diskUsageWorker.ts.
 */

export interface DuProgress {
  files: number
  bytes: number
  dir: string
  /** The volume's used bytes, for a progress bar; 0 if unknown. */
  used: number
}

export interface DuResult {
  tree: DuNode
  files: number
  /** Folders that could not be listed (System Volume Information, other users' folders). */
  denied: number
  /** The volume's own numbers, for "scanned X of Y used". Absent if Windows would not say. */
  capacity?: number
  free?: number
}

/** Files kept by name in each folder, largest first; the rest become one item. */
export const KEEP_FILES = 50
const MAX_DEPTH = 256

/**
 * Folder listings and file sizes in flight at once. Sequential reads leave a
 * cold SSD idle between requests: in parallel a cold walk measured ~4.5x faster
 * (9,500 vs 2,000 files/s, C:\Windows). libuv's 4-thread pool is the real cap.
 */
const CONCURRENCY = 32

export async function walkDisk(
  root: string,
  onProgress?: (p: DuProgress) => void
): Promise<DuResult> {
  // A file with several hard links (Windows' WinSxS is full of them) is one file on disk.
  const seen = new Set<string>()
  let files = 0
  let bytes = 0
  let denied = 0
  let last = Date.now()
  const result: Omit<DuResult, 'tree'> = { files: 0, denied: 0 }
  try {
    const s = fs.statfsSync(root)
    result.capacity = s.blocks * s.bsize
    result.free = s.bavail * s.bsize
  } catch {
    // Optional; the page leaves the line out.
  }
  const used = result.capacity != null && result.free != null ? result.capacity - result.free : 0

  // A FIFO of waiting calls. It can hold every file of the folders listed so
  // far, so it is read by index: shift() would copy the array each time.
  let active = 0
  let waiting: (() => void)[] = []
  let head = 0
  const limit = async <T>(fn: () => Promise<T>): Promise<T> => {
    if (active >= CONCURRENCY) await new Promise<void>((r) => waiting.push(r))
    active++
    try {
      return await fn()
    } finally {
      active--
      if (head < waiting.length) {
        const next = waiting[head++]
        if (head > 4096 && head * 2 > waiting.length) {
          waiting = waiting.slice(head)
          head = 0
        }
        next()
      }
    }
  }

  const walk = async (dir: string, name: string, depth: number): Promise<DuNode> => {
    const kids: DuNode[] = []
    const node: DuNode = { name, size: 0, count: 0, kids }
    let entries: fs.Dirent[]
    try {
      entries = await limit(() => fs.promises.readdir(dir, { withFileTypes: true }))
    } catch {
      denied++
      return node
    }
    const own: DuNode[] = []
    await Promise.all(
      entries.map(async (e) => {
        // Junctions and symlinks point at folders counted where they really are
        // ("My Documents" -> Documents); following them would count them twice or loop.
        if (e.isSymbolicLink()) return
        const p = join(dir, e.name)
        if (e.isDirectory()) {
          if (depth >= MAX_DEPTH) return
          const k = await walk(p, e.name, depth + 1)
          kids.push(k)
          node.size += k.size
          node.count += k.count
        } else if (e.isFile()) {
          let size: number
          try {
            // bigint: Windows file ids are 64-bit, past what a number holds exactly.
            const st = await limit(() => fs.promises.stat(p, { bigint: true }))
            if (st.nlink > 1n) {
              const key = `${st.dev}:${st.ino}`
              if (seen.has(key)) return
              seen.add(key)
            }
            size = Number(st.size)
          } catch {
            return
          }
          own.push({ name: e.name, size, count: 1 })
          node.size += size
          node.count++
          files++
          bytes += size
          if (onProgress && (files & 255) === 0) {
            const now = Date.now()
            if (now - last > 200) {
              last = now
              onProgress({ files, bytes, dir, used })
            }
          }
        }
      })
    )
    if (own.length > KEEP_FILES) {
      own.sort((a, b) => b.size - a.size)
      const rest = own.splice(KEEP_FILES)
      kids.push({
        name: '',
        size: rest.reduce((s, f) => s + f.size, 0),
        count: rest.length,
        rest: true
      })
    }
    kids.push(...own)
    return node
  }

  const tree = await walk(root, root.replace(/[\\/]+$/, ''), 0)
  return { ...result, tree, files, denied }
}
