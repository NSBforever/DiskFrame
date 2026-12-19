import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  cacheValue,
  cachedHash,
  findDuplicates,
  groupsOf,
  neededWhere,
  reclaimable,
  sizeGroups,
  withoutHardLinks,
  type DupRow
} from './duplicates.ts'

test('findDuplicates groups identical bytes only, reading real files', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'df-dup-'))
  try {
    const big = Buffer.alloc(200 * 1024, 7)
    const bigOther = Buffer.from(big)
    bigOther[100 * 1024] = 9 // same first and last 64 KB, different middle
    const files: Record<string, Buffer> = {
      a: Buffer.from('same bytes'),
      b: Buffer.from('same bytes'),
      c: Buffer.from('diff bytes'), // same size as a and b
      big1: big,
      big2: bigOther,
      big3: Buffer.from(big),
      cachedOld: Buffer.from('cached-one!'),
      cachedNew: Buffer.from('cached-one!')
    }
    for (const [n, b] of Object.entries(files)) writeFileSync(join(dir, n), b)
    const mtime = (n: string): number => Math.round(statSync(join(dir, n)).mtimeMs)
    const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex')
    const names = Object.keys(files)
    const rows: DupRow[] = names.map((n, i) => ({
      id: i + 1,
      path: join(dir, n),
      size: files[n].length,
      mtime: null,
      ino: null,
      volume_id: 'vol',
      hash: n === 'cachedOld' ? cacheValue(files[n].length, mtime(n), sha(files[n])) : null
    }))
    rows.push({
      id: 90,
      path: join(dir, 'gone'),
      size: 10,
      mtime: null,
      ino: null,
      volume_id: 'vol',
      hash: null
    })
    rows.push({
      id: 91,
      path: join(dir, 'a'),
      size: 10,
      mtime: null,
      ino: null,
      volume_id: 'offline',
      hash: null
    })
    const id = (n: string): number => names.indexOf(n) + 1

    const progress: { done: number; total: number }[] = []
    const r = await findDuplicates(
      rows,
      (row) => (row.volume_id === 'offline' ? null : row.path),
      (p) => progress.push(p)
    )
    const got = r.groups.map((g) => g.slice().sort((x, y) => x - y)).sort((x, y) => x[0] - y[0])
    assert.deepEqual(got, [
      [id('a'), id('b')],
      [id('big1'), id('big3')],
      [id('cachedOld'), id('cachedNew')]
    ])
    const hashed = new Set(r.hashes.map(([i]) => i))
    assert.ok(!hashed.has(id('cachedOld')), 'a valid cached hash is not recomputed')
    assert.ok(
      hashed.has(id('cachedNew')) && hashed.has(id('big2')),
      'new whole-file hashes are returned for caching'
    )
    assert.ok(!hashed.has(id('c')), 'a file whose sample matches nothing is never read whole')
    const last = progress.at(-1)!
    assert.ok(
      last.total > 0 && last.done === last.total,
      'the final progress report says every candidate was checked'
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

const row = (id: number, size: number, extra: Partial<DupRow> = {}): DupRow => ({
  id,
  path: `C:\\f${id}.jpg`,
  size,
  mtime: 1000,
  ino: null,
  volume_id: 'vol',
  hash: null,
  ...extra
})

test('only sizes shared by two or more files are worth reading', () => {
  const g = sizeGroups([row(1, 10), row(2, 10), row(3, 20), row(4, 0), row(5, 0)])
  assert.deepEqual(
    g.map((x) => x.map((r) => r.id)),
    [[1, 2]]
  )
})

test('hard links are one file, not duplicates', () => {
  const rows = [
    row(1, 10, { ino: 7 }),
    row(2, 10, { ino: 7 }),
    row(3, 10, { ino: 7, volume_id: 'other' })
  ]
  assert.deepEqual(
    withoutHardLinks(rows).map((r) => r.id),
    [1, 3]
  )
  assert.equal(sizeGroups([row(1, 10, { ino: 7 }), row(2, 10, { ino: 7 })]).length, 0)
})

test('a cached hash is trusted only for the same size and mtime', () => {
  const v = cacheValue(10, 1000, 'abc')
  assert.equal(cachedHash({ size: 10, mtime: 1000, hash: v }), 'abc')
  assert.equal(cachedHash({ size: 10, mtime: 1001, hash: v }), null, 'edited file')
  assert.equal(cachedHash({ size: 11, mtime: 1000, hash: v }), null, 'resized file')
  assert.equal(cachedHash({ size: 10, mtime: null, hash: v }), null)
  assert.equal(cachedHash({ size: 10, mtime: 1000, hash: null }), null)
})

test('groupsOf skips null keys and singletons', () => {
  assert.deepEqual(
    groupsOf([1, 2, 3, 4, 5], (n) => (n === 5 ? null : n % 2)),
    [
      [1, 3],
      [2, 4]
    ]
  )
})

test('reclaimable counts every copy but one', () => {
  assert.equal(
    reclaimable([
      { size: 100, count: 3 },
      { size: 5, count: 2 }
    ]),
    205
  )
})

test('neededWhere: installed apps and code projects keep their copies', async () => {
  const tree: Record<string, string[]> = {
    'C:\\Users\\me': ['package.json', 'Pictures', 'code'],
    'C:\\Users\\me\\code\\app': ['package.json', 'src'],
    'C:\\Users\\me\\code\\tool': ['Tool.sln'],
    'D:\\work\\site': ['.git']
  }
  const list = async (d: string): Promise<string[] | null> => tree[d] ?? []
  assert.equal(
    await neededWhere('C:\\Program Files\\App\\a.png', list),
    'Part of Windows or an installed app'
  )
  assert.equal(
    await neededWhere('C:\\Users\\me\\AppData\\Local\\x\\a.png', list),
    'Part of Windows or an installed app'
  )
  assert.equal(
    await neededWhere('C:\\Users\\me\\code\\app\\src\\assets\\a.png', list),
    'Part of the app project'
  )
  assert.equal(
    await neededWhere('C:\\Users\\me\\code\\tool\\res\\a.png', list),
    'Part of the tool project'
  )
  assert.equal(await neededWhere('D:\\work\\site\\img\\a.png', list), 'Part of the site project')
  // A stray package.json in the user's own folder does not make Pictures a project.
  assert.equal(await neededWhere('C:\\Users\\me\\Pictures\\a.png', list), null)
  assert.equal(await neededWhere('C:\\Users\\me\\Downloads\\a.mp4', async () => null), null)
})
