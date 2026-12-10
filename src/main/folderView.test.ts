import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { buildWhere, folderChildrenSql, ALL_DRIVES_KEY, type LibraryQuery } from './libraryQuery.ts'

const VOL = 'vol-c'
const q = (over: Partial<LibraryQuery> = {}): LibraryQuery => ({
  drive: 'C:',
  volumeId: VOL,
  nav: 'all',
  search: '',
  groupBy: 'day',
  order: 'default',
  ...over
})

function makeDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:')
  db.exec(`CREATE TABLE files (path TEXT, ext TEXT, thumb TEXT, date TEXT, volume_id TEXT,
    hidden INTEGER DEFAULT 0, trashed_at TEXT, favourited INTEGER DEFAULT 0, name TEXT, lat REAL, lng REAL)`)
  const add = db.prepare(
    'INSERT INTO files (path, ext, thumb, date, volume_id, hidden, trashed_at, name) VALUES (?,?,?,?,?,?,?,?)'
  )
  const rows: [string, string, string | null, string, string?, number?, string?][] = [
    ['C:\\Pictures\\Trip\\a.jpg', '.jpg', null, '2024-01-01'],
    ['C:\\Pictures\\Trip\\b.jpg', '.jpg', 'C:\\thumbs\\b.jpg', '2023-01-01'],
    ['C:\\Pictures\\Trip\\Day 2\\c.mp4', '.mp4', null, '2025-01-01'],
    ['C:\\Pictures\\top.jpg', '.jpg', null, '2022-01-01'],
    ['C:\\Pictures\\notes.pdf', '.pdf', null, '2026-01-01'],
    ['C:\\Videos\\x.mov', '.mov', null, '2021-01-01'],
    ['C:\\root.jpg', '.jpg', null, '2020-01-01'],
    // Never counted: hidden, trashed, another volume. "Pictures Old" is a
    // sibling whose name merely starts like "Pictures".
    ['C:\\Pictures\\hidden.jpg', '.jpg', null, '2020-01-01', VOL, 1],
    ['C:\\Pictures\\gone.jpg', '.jpg', null, '2020-01-01', VOL, 0, '2026-01-01'],
    ['C:\\Pictures\\other.jpg', '.jpg', null, '2020-01-01', 'vol-d'],
    ['C:\\Pictures Old\\old.jpg', '.jpg', null, '2020-01-01']
  ]
  for (const [path, ext, thumb, date, vol = VOL, hidden = 0, trashed = null] of rows)
    add.run(path, ext, thumb, date, vol, hidden, trashed, path.slice(path.lastIndexOf('\\') + 1))
  return db
}

const children = (db: DatabaseSync, query: LibraryQuery): Record<string, unknown>[] => {
  const s = folderChildrenSql(query)
  return db
    .prepare(s.sql)
    .all(...(s.params as (string | number)[]))
    .map((r) => ({ ...r }))
}

test('the drive root lists its folders with counts at any depth, files directly in it last', () => {
  const rows = children(makeDb(), q())
  assert.deepEqual(
    rows.map((r) => [r.name, r.n, r.photos, r.videos]),
    [
      ['Pictures', 5, 3, 1],
      ['Pictures Old', 1, 1, 0],
      ['Videos', 1, 0, 1],
      ['', 1, 1, 0]
    ]
  )
})

test('a subfolder lists its own children; the cover prefers a file with a thumbnail', () => {
  const rows = children(makeDb(), q({ folder: 'C:\\Pictures\\' }))
  assert.deepEqual(
    rows.map((r) => [r.name, r.n]),
    [
      ['Trip', 3],
      ['', 2]
    ]
  )
  assert.equal(rows[0].cover, 'C:\\Pictures\\Trip\\b.jpg')
  assert.equal(rows[0].cover_thumb, 'C:\\thumbs\\b.jpg')
  // No thumbnails directly in Pictures: the newest photo, not the newer PDF.
  assert.equal(rows[1].cover, 'C:\\Pictures\\top.jpg')
})

test('the nav filter applies: Videos counts only videos', () => {
  const rows = children(makeDb(), q({ nav: 'videos' }))
  assert.deepEqual(
    rows.map((r) => [r.name, r.n]),
    [
      ['Pictures', 1],
      ['Videos', 1]
    ]
  )
})

test('All Drives starts at the drive letters', () => {
  const rows = children(makeDb(), q({ drive: ALL_DRIVES_KEY, volumeId: null, volumeIds: [VOL] }))
  assert.deepEqual(
    rows.map((r) => [r.name, r.n]),
    [['C:', 8]]
  )
})

test('the gallery filter keeps exactly the files under a folder', () => {
  const db = makeDb()
  const w = buildWhere(q({ folder: 'C:\\Pictures\\' }))
  const paths = db
    .prepare(`SELECT path FROM files WHERE ${w.sql} ORDER BY path`)
    .all(...(w.params as (string | number)[]))
    .map((r) => (r as { path: string }).path)
  assert.deepEqual(paths, [
    'C:\\Pictures\\Trip\\Day 2\\c.mp4',
    'C:\\Pictures\\Trip\\a.jpg',
    'C:\\Pictures\\Trip\\b.jpg',
    'C:\\Pictures\\notes.pdf',
    'C:\\Pictures\\top.jpg'
  ])
})
