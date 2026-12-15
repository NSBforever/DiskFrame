// Regression: map pins at wrong places / showing another place's photos.
// - Cells were CAST(lat / cell AS INTEGER), which truncates toward zero, so the
//   cell touching 0° lat or 0° lng was twice as wide and merged both sides
//   (the owner's Leicester photos at -1.1° shared a pin with France).
// - (0, 0) "no fix" rows were plotted at Null Island.
// - A pin's photos were read from its bounding box, which also held other pins' files.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { LibraryReads, EPOCH_SCHEMA_SQL, type ReadDb } from './libraryReads.ts'
import { countSql, pageSql, clusterCellSize, cellId, type LibraryQuery } from './libraryQuery.ts'
import { mergeOverlapping } from './mapMerge.ts'

const VOL = '\\\\?\\Volume{MAPS}\\'

/** Known places (lat, lng). */
const PLACES = {
  mysuru: [12.3052, 76.6552],
  goa: [15.4989, 73.8278],
  tokyo: [35.6764, 139.65],
  sydney: [-33.8568, 151.2153],
  rio: [-22.9519, -43.2105],
  newYork: [40.7484, -73.9857],
  leicester: [52.6369, -1.1398],
  paris: [48.8584, 2.2945],
  quito: [-0.1807, -78.4678],
  singapore: [1.2834, 103.8607],
  plymouth: [50.3755, -4.1427],
  rotterdam: [51.9244, 4.4777],
  jakarta: [-6.2088, 106.8456]
} as const

function makeDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:')
  db.exec(`
    CREATE TABLE files (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      path TEXT NOT NULL, name TEXT, ext TEXT, size INTEGER,
      date TEXT, year TEXT, month TEXT, lat REAL, lng REAL,
      drive TEXT, favourited INTEGER DEFAULT 0, thumb TEXT,
      locked INTEGER DEFAULT 0, hidden INTEGER DEFAULT 0, vault_path TEXT,
      trashed_at TEXT, mtime INTEGER, hash TEXT, ino INTEGER,
      volume_id TEXT, exif_checked INTEGER DEFAULT 0, thumb_fail_count INTEGER DEFAULT 0
    );
  `)
  db.exec(EPOCH_SCHEMA_SQL)
  return db
}

let n = 0
function add(
  db: DatabaseSync,
  place: string,
  lat: number | null,
  lng: number | null,
  count: number
): void {
  const st = db.prepare(
    `INSERT INTO files (path, name, ext, size, date, year, month, lat, lng, drive, thumb, volume_id)
     VALUES (?, ?, '.jpg', 1, ?, '2025', 'M', ?, ?, 'D:', ?, ?)`
  )
  for (let i = 0; i < count; i++) {
    const name = `${place}_${n++}.jpg`
    // Tiny jitter (~10 m) like real phone fixes; same timestamp everywhere on purpose.
    const j = lat === 0 && lng === 0 ? 0 : (i % 5) * 0.0001
    st.run(
      `D:\\${place}\\${name}`,
      name,
      '2025-03-01T10:00:00.000Z',
      lat === null ? null : lat + j,
      lng === null ? null : lng - j,
      `thumb-${place}`,
      VOL
    )
  }
}

const q = (over: Partial<LibraryQuery> = {}): LibraryQuery => ({
  drive: 'D:',
  volumeId: VOL,
  nav: 'all',
  search: '',
  groupBy: 'day',
  order: 'default',
  bbox: null,
  ...over
})
const WORLD = { minLat: -90, maxLat: 90, minLng: -180, maxLng: 180 }

function library(): { db: DatabaseSync; reads: LibraryReads } {
  const db = makeDb()
  const counts: Record<string, number> = {
    mysuru: 30,
    goa: 25,
    tokyo: 12,
    sydney: 9,
    rio: 8,
    newYork: 7,
    leicester: 6,
    paris: 5,
    quito: 4,
    singapore: 3,
    plymouth: 3,
    rotterdam: 3,
    jakarta: 3
  }
  for (const [k, [lat, lng]] of Object.entries(PLACES)) add(db, k, lat, lng, counts[k])
  add(db, 'nullisland', 0, 0, 20) // GPS chip "no fix"
  add(db, 'nogps', null, null, 10)
  add(db, 'broken', 123.4, 500, 2) // out of range
  return { db, reads: new LibraryReads(db as unknown as ReadDb) }
}

const near = (a: number, b: number, tol = 0.01): boolean => Math.abs(a - b) <= tol

test('every known place gets its own pin at its own position, at every zoom where they are apart', () => {
  const { reads } = library()
  const clusters = reads.clusters(q({ bbox: WORLD }), 6)
  for (const [k, [lat, lng]] of Object.entries(PLACES)) {
    const c = clusters.find((x) => near(x.lat, lat) && near(x.lng, lng))
    assert.ok(
      c,
      `${k} (${lat}, ${lng}) has a pin; got ${clusters.map((x) => `${x.lat.toFixed(2)},${x.lng.toFixed(2)}`).join(' ')}`
    )
    assert.equal(c.thumb, `thumb-${k}`, `${k}'s pin shows ${k}'s picture`)
  }
})

test('photos either side of the prime meridian and the equator are never one cell', () => {
  const { reads } = library()
  // Zoom 4 (cells ~6.2°): Plymouth (-4.1°) and Rotterdam (+4.5°) are 8.6° apart in longitude.
  const z4 = reads.clusters(q({ bbox: WORLD }), 4)
  const plymouth = z4.find((x) => x.thumb === 'thumb-plymouth')
  assert.ok(
    plymouth && plymouth.count === 3 && plymouth.lng < 0,
    'Plymouth pin alone, west of Greenwich'
  )
  // Zoom 3 (cells ~12.3°): Singapore (+1.3°) and Jakarta (-6.2°) straddle the equator.
  const z3 = reads.clusters(q({ bbox: WORLD }), 3)
  const jakarta = z3.find((x) => x.thumb === 'thumb-jakarta')
  assert.ok(
    jakarta && jakarta.count === 3 && jakarta.lat < 0,
    'Jakarta pin alone, south of the equator'
  )
  // And generally: no cell is wider than one cell.
  for (const [zoom, cs] of [
    [3, z3],
    [4, z4]
  ] as const) {
    const cell = clusterCellSize(zoom)
    for (const c of cs)
      assert.ok(
        c.maxLat - c.minLat < cell && c.maxLng - c.minLng < cell,
        `zoom ${zoom} cell at ${c.lat},${c.lng} spans one cell`
      )
  }
})

test('no pin for (0, 0), missing or out-of-range positions; counts add up', () => {
  const { reads } = library()
  for (const zoom of [1, 3, 6, 10]) {
    const c = reads.clusters(q({ bbox: WORLD }), zoom)
    assert.ok(
      !c.some((x) => x.thumb === 'thumb-nullisland' || x.thumb === 'thumb-broken'),
      `zoom ${zoom}: no Null Island or broken pin`
    )
    assert.ok(c.every((x) => Math.abs(x.lat) <= 90 && Math.abs(x.lng) <= 180))
    assert.equal(
      c.reduce((s, x) => s + x.count, 0),
      118,
      `zoom ${zoom}: exactly the valid located files`
    )
  }
})

test('the Places filter (nav=places) leaves out (0, 0) and broken positions too', () => {
  const { db } = library()
  const c = countSql(q({ nav: 'places' }))
  assert.equal((db.prepare(c.sql).get(...(c.params as never[])) as { n: number }).n, 118)
})

test('a pin opens exactly its own files, even after neighbouring pins were merged into it', () => {
  const { db, reads } = library()
  const zoom = 2
  const cell = clusterCellSize(zoom)
  const raw = reads.clusters(q({ bbox: WORLD }), zoom)
  // Merge everything within 40° of each other on a fake screen: Mysuru, Goa and Singapore fold together.
  const merged = mergeOverlapping(raw, (lat, lng) => ({ x: lng, y: -lat }), { w: 40, h: 40 })
  for (const pin of merged) {
    assert.ok(pin.ids.length >= 1)
    const page = pageSql(q({ cells: { size: cell, ids: pin.ids } }))
    const rows = db.prepare(page.sql).all(...(page.params as never[]), 1000, 0) as {
      lat: number
      lng: number
    }[]
    assert.equal(
      rows.length,
      pin.count,
      `pin at ${pin.lat.toFixed(2)},${pin.lng.toFixed(2)} opens its ${pin.count} files`
    )
    for (const r of rows) assert.ok(pin.ids.includes(cellId(r.lat, r.lng, cell)))
  }
})

test('cell ids are stable, and neighbouring columns and rows always differ, across 0°', () => {
  for (const zoom of [1, 4, 8, 14, 22]) {
    const size = clusterCellSize(zoom)
    for (const v of [-0.6 * size, -0.4 * size, 0.1 * size, 0.4 * size]) {
      assert.notEqual(
        cellId(10, v, size),
        cellId(10, v + size, size),
        `zoom ${zoom}: columns at lng ${v}`
      )
      assert.notEqual(
        cellId(v, 10, size),
        cellId(v + size, 10, size),
        `zoom ${zoom}: rows at lat ${v}`
      )
    }
    assert.equal(cellId(12.3, 76.6, size), cellId(12.3, 76.6, size))
    assert.ok(Number.isSafeInteger(cellId(90, 180, size)))
  }
})

test('an event\'s "Show on map" maps exactly its own files, never the rest of the area', () => {
  const { db, reads } = library()
  db.exec(
    `CREATE TABLE collection_files (collection_id INTEGER, path TEXT, volume_id TEXT, state TEXT)`
  )
  const goa = db
    .prepare(`SELECT path FROM files WHERE path LIKE 'D:\\goa\\%' ORDER BY id`)
    .all() as { path: string }[]
  const link = db.prepare(`INSERT INTO collection_files VALUES (7, ?, ?, ?)`)
  // Five Goa photos are the event; one more was removed from it by the owner.
  for (const r of goa.slice(0, 5)) link.run(r.path, VOL, 'auto')
  link.run(goa[5].path, VOL, 'removed')
  const pins = reads.clusters(q({ bbox: WORLD, collectionId: 7 }), 2)
  assert.equal(
    pins.reduce((s, p) => s + p.count, 0),
    5,
    'only the event: not the 20 other Goa photos, not Mysuru'
  )
  assert.equal(pins.length, 1)
  assert.ok(near(pins[0].lat, PLACES.goa[0]) && near(pins[0].lng, PLACES.goa[1]))
  const c = countSql(q({ collectionId: 7 }))
  assert.equal((db.prepare(c.sql).get(...(c.params as never[])) as { n: number }).n, 5)
  // Without the event, the whole area is back.
  assert.equal(
    reads.clusters(q({ bbox: WORLD }), 2).reduce((s, p) => s + p.count, 0),
    118
  )
})
