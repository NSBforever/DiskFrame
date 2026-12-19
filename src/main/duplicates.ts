/**
 * Exact-duplicate detection, the pure part (duplicatesWorker.ts does the I/O).
 *
 * Two files are duplicates when their bytes are identical: same size, then the
 * same SHA-256 of a sample (first and last 64 KB), then the same SHA-256 of the
 * whole file. Each step only reads files still tied with another, so a library
 * of 40k files with few same-size pairs reads almost nothing.
 *
 * Hard links (one file, two names: same volume and inode) are one file, not
 * duplicates: removing a name frees nothing. They are folded into one entry.
 *
 * The whole-file hash is cached in files.hash as `v1:<size>:<mtime>:<sha256>`,
 * trusted only while the file's size and mtime still match.
 */
import * as fs from 'fs'
import { createHash } from 'crypto'

export interface DupRow {
  id: number
  path: string
  size: number
  mtime: number | null
  ino: number | null
  volume_id: string | null
  hash: string | null
}

/** Groups of rows with the same key, keeping only groups of two or more. */
export function groupsOf<T>(items: T[], key: (t: T) => string | number | null): T[][] {
  const m = new Map<string | number, T[]>()
  for (const it of items) {
    const k = key(it)
    if (k === null) continue
    const g = m.get(k)
    if (g) g.push(it)
    else m.set(k, [it])
  }
  return [...m.values()].filter((g) => g.length > 1)
}

/** Drops the extra names of hard-linked files, keeping the first of each. */
export function withoutHardLinks(rows: DupRow[]): DupRow[] {
  const seen = new Set<string>()
  return rows.filter((r) => {
    if (!r.ino || !r.volume_id) return true
    const k = `${r.volume_id}|${r.ino}`
    if (seen.has(k)) return false
    seen.add(k)
    return true
  })
}

/** Same-size groups worth reading: empty files are left out (all identical, nothing to free). */
export function sizeGroups(rows: DupRow[]): DupRow[][] {
  return groupsOf(withoutHardLinks(rows.filter((r) => r.size > 0)), (r) => r.size)
}

export function cacheValue(size: number, mtime: number | null, sha: string): string {
  return `v1:${size}:${mtime ?? ''}:${sha}`
}

/** The cached whole-file hash, if it is still for this size and mtime. */
export function cachedHash(r: Pick<DupRow, 'size' | 'mtime' | 'hash'>): string | null {
  if (!r.hash || r.mtime == null) return null
  const prefix = `v1:${r.size}:${r.mtime}:`
  return r.hash.startsWith(prefix) ? r.hash.slice(prefix.length) : null
}

/** Space freed by keeping one copy of each group. */
export function reclaimable(groups: { size: number; count: number }[]): number {
  return groups.reduce((n, g) => n + g.size * (g.count - 1), 0)
}

const SAMPLE = 64 * 1024

export interface DupProgress {
  done: number
  total: number
  bytes: number
}

/**
 * Reads only what it must: same-size files get a sample hash, files still
 * tied get a whole-file hash. A file that cannot be stat-ed or read (moved,
 * locked, unreadable sector) is left out rather than guessed.
 *
 * @param livePath where the row's file is now, or null to skip it (offline volume)
 * @returns groups of row ids with identical bytes, and the new cache values to store
 */
export async function findDuplicates(
  rows: DupRow[],
  livePath: (r: DupRow) => string | null,
  onProgress: (p: DupProgress) => void = () => {}
): Promise<{ groups: number[][]; hashes: [number, string][] }> {
  const bySize = sizeGroups(rows)
  const p: DupProgress = { done: 0, total: bySize.reduce((n, g) => n + g.length, 0), bytes: 0 }
  let lastPost = 0
  const tick = (n: number, force = false): void => {
    p.bytes += n
    if (force || Date.now() - lastPost > 200) {
      lastPost = Date.now()
      onProgress({ ...p })
    }
  }
  tick(0, true)

  const sample = async (file: string, size: number): Promise<string> => {
    const fh = await fs.promises.open(file, 'r')
    try {
      const h = createHash('sha256')
      const head = Buffer.alloc(Math.min(SAMPLE, size))
      await fh.read(head, 0, head.length, 0)
      h.update(head)
      if (size > SAMPLE) {
        const tail = Buffer.alloc(Math.min(SAMPLE, size - SAMPLE))
        await fh.read(tail, 0, tail.length, size - tail.length)
        h.update(tail)
      }
      tick(head.length)
      return h.digest('hex')
    } finally {
      await fh.close()
    }
  }
  const whole = (file: string): Promise<string> =>
    new Promise((resolve, reject) => {
      const h = createHash('sha256')
      fs.createReadStream(file, { highWaterMark: 1024 * 1024 })
        .on('data', (c) => {
          h.update(c as Buffer)
          tick((c as Buffer).length)
        })
        .on('error', reject)
        .on('end', () => resolve(h.digest('hex')))
    })

  const groups: number[][] = []
  const hashes: [number, string][] = []
  for (const sameSize of bySize) {
    // Live stat: the catalogue's mtime can lag behind an edited file.
    const live: { r: DupRow; file: string; mtime: number; sha: string | null }[] = []
    for (const r of sameSize) {
      const file = livePath(r)
      if (!file) continue
      try {
        const st = await fs.promises.stat(file)
        if (st.size !== r.size) continue
        const mtime = Math.round(st.mtimeMs)
        live.push({ r, file, mtime, sha: cachedHash({ size: r.size, mtime, hash: r.hash }) })
      } catch {
        /* gone or unreadable */
      }
    }
    const samples = new Map<number, string>()
    for (const f of live) {
      if (f.sha) continue
      try {
        samples.set(f.r.id, await sample(f.file, f.r.size))
      } catch {
        /* unreadable */
      }
    }
    // Unhashed files tied on their sample need a whole-file hash. A sample
    // cannot be compared with a cached whole-file hash, so when the group has
    // any cached file, every readable unhashed file is hashed whole.
    const uncached = live.filter((f) => !f.sha && samples.has(f.r.id))
    const toHash = live.some((f) => f.sha)
      ? [uncached]
      : groupsOf(uncached, (f) => samples.get(f.r.id) ?? null)
    for (const g of toHash) {
      for (const f of g) {
        try {
          f.sha = await whole(f.file)
          hashes.push([f.r.id, cacheValue(f.r.size, f.mtime, f.sha)])
        } catch {
          /* unreadable */
        }
      }
    }
    for (const g of groupsOf(live, (f) => f.sha)) groups.push(g.map((f) => f.r.id))
    p.done += sameSize.length
    tick(0)
  }
  tick(0, true)
  return { groups, hashes }
}

/** Folders whose files belong to Windows or an installed program. */
const SYSTEM_DIRS = new Set([
  'windows',
  'program files',
  'program files (x86)',
  'programdata',
  'appdata'
])
/** Files that mark a folder as a code project's root. */
const PROJECT_MARKERS = new Set([
  '.git',
  'package.json',
  'cargo.toml',
  'pyproject.toml',
  'requirements.txt',
  'go.mod',
  'pom.xml',
  'build.gradle',
  'cmakelists.txt',
  'composer.json',
  'gemfile'
])

/**
 * Why a copy is likely needed where it is, or null: it sits inside Windows or
 * an installed program, or inside a code project (a folder above it holds
 * package.json, .git, a .sln and the like), where the project loads it by
 * that path. `list` gives a folder's names, or null if it cannot be listed.
 * A user's own folder (C:\Users\name) is never taken as a project, even with
 * a stray package.json in it.
 */
export async function neededWhere(
  path: string,
  list: (dir: string) => Promise<string[] | null>
): Promise<string | null> {
  const dirs = path.split(/[\\/]/).slice(0, -1)
  if (dirs.some((d) => SYSTEM_DIRS.has(d.toLowerCase())))
    return 'Part of Windows or an installed app'
  const home = dirs[1]?.toLowerCase() === 'users' ? 3 : 1
  for (let i = dirs.length; i > home; i--) {
    const names = await list(dirs.slice(0, i).join('\\'))
    if (names?.some((n) => PROJECT_MARKERS.has(n.toLowerCase()) || /\.sln$/i.test(n)))
      return `Part of the ${dirs[i - 1]} project`
  }
  return null
}
