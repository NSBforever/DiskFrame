import { videoExts } from './validation.ts'
import { VALID_GPS_SQL } from './geo.ts'
/**
 * SQL for browsing the library without loading it.
 *
 * The renderer used to receive every row for a drive (~17MB for 40k files),
 * then filter, group and sort them in JavaScript on every change. That put the
 * whole index in the renderer heap and made a single favourite toggle re-sort
 * the library. Filtering, grouping, ordering and counting now happen in SQLite,
 * and the renderer asks for one bounded page at a time.
 *
 * Builders are pure and take no database handle, so they can be tested directly.
 */

export type NavFilter =
  | 'all'
  | 'photos'
  | 'videos'
  | 'docs'
  | 'screenshots'
  | 'places'
  | 'favourites'
/** 'none' lays the whole result out as one section, so a sort runs across all of it. */
export type GroupBy = 'day' | 'month' | 'year' | 'location' | 'favorites' | 'none'
/**
 * The view-order control ("Top to bottom" / "Bottom to top"): which end of the
 * timeline comes first - the order of the groups, and of dates inside them.
 */
export type SortOrder = 'default' | 'reverse'
/**
 * What orders the files INSIDE a group (or across everything when ungrouped).
 * Separate from SortOrder: "Size: smallest first" is a different question from
 * "oldest at the top", and the two combine - groups still follow the view
 * order, the files in each one follow the sort.
 */
export type SortKey = 'date' | 'size-desc' | 'size-asc'
export const SORT_KEYS: readonly SortKey[] = ['date', 'size-desc', 'size-asc']
export const GROUP_BYS: readonly GroupBy[] = ['day', 'month', 'year', 'location', 'favorites', 'none']

export interface MapBounds {
  minLat: number
  maxLat: number
  minLng: number
  maxLng: number
}

export interface MapCells {
  /** Cell width in degrees (clusterCellSize of the zoom the pin was made at). */
  size: number
  ids: number[]
}

export interface LibraryQuery {
  drive: string
  /**
   * The volume currently, verifiably mounted at `drive` - resolved by the
   * main process from live hardware, never trusted from the renderer. A
   * drive letter is a mount point, not an identity: two different volumes
   * can each be "D:" at different times, so every real query is scoped by
   * this instead of the letter. `null` means identity could not be
   * established and the query returns nothing rather than guessing.
   */
  volumeId: string | null
  /**
   * All Drives only (drive === ALL_DRIVES_KEY): the volumes in the user's
   * selection, resolved by the main process from the stored scope and the
   * catalogue - never taken from the renderer. Ignored for a single drive.
   */
  volumeIds?: string[] | null
  nav: NavFilter
  search: string
  groupBy: GroupBy
  order: SortOrder
  /** Order of files within a group. Absent means 'date', the order before sorting existed. */
  sort?: SortKey
  /**
   * Restricts the query to one geographic box. Opening a place on the map is
   * then just an ordinary library query, so it gets the existing grouping,
   * ordering and pagination for free instead of a parallel code path.
   */
  bbox?: MapBounds | null
  /**
   * Restricts the query to map cells (see cellId): exactly the files one map
   * pin counted, even when neighbouring pins were merged into it. A box could
   * not do that - a merged pin's box also held other pins' files.
   */
  cells?: MapCells | null
  /**
   * Only the files of one event (collection): an event's "Show on map". Its
   * members as the Events page counts them - removed ones excluded.
   */
  collectionId?: number | null
  /**
   * Folder view: only files under this folder, at any depth. A path prefix
   * ending in a backslash ("C:\Users\me\Pictures\"), taken from the
   * catalogue's own paths, so it matches them exactly.
   */
  folder?: string | null
}

/** One entry of a folder: a subfolder (name) or the files directly in it (name ''). */
export interface FolderChild {
  name: string
  /** Files under it, at any depth, that pass the query's filters. */
  n: number
  photos: number
  videos: number
  /** The newest file with a thumbnail (else the newest photo, else the newest file). */
  cover: string
  cover_thumb: string | null
  cover_volume: string | null
}

export const PHOTO_EXTS = ['.jpg', '.jpeg', '.png', '.webp', '.heic']
/** The one list (validation.ts), so the Videos section shows every container that is indexed. */
export const VIDEO_EXTS = videoExts
export const DOC_EXTS = ['.pdf', '.docx', '.doc', '.txt', '.xlsx', '.pptx', '.csv']

function inList(column: string, values: string[]): { sql: string; params: string[] } {
  return { sql: `${column} IN (${values.map(() => '?').join(',')})`, params: values }
}

/**
 * Extensions with no visual preview. The grid packs four of these into the
 * space of one normal tile, because a screen of identical generic icons at
 * full size is a screen that shows almost nothing.
 *
 * This is classified by extension, never by whether a thumbnail happens to be
 * present: a photo whose thumbnail is still generating, or whose drive is
 * disconnected, is still a photo and keeps its full tile.
 */
export const COMPACT_EXTS = DOC_EXTS

// These are module constants, never user input, so they are written into the
// SQL rather than bound - the alternative is threading four more positional
// parameters through every builder in a specific order. Asserted at load so a
// future edit cannot smuggle anything else in.
const COMPACT_EXT_LIST = (() => {
  for (const e of COMPACT_EXTS) {
    if (!/^\.[a-z0-9]{1,8}$/.test(e)) throw new Error(`unsafe compact extension: ${e}`)
  }
  return COMPACT_EXTS.map((e) => `'${e}'`).join(',')
})()

/** 1 for a file the grid draws compactly, 0 otherwise. */
export function compactExpr(): string {
  return `(CASE WHEN ext IN (${COMPACT_EXT_LIST}) THEN 1 ELSE 0 END)`
}

/**
 * WHERE clause for a query, as SQL plus positional parameters.
 * Every value is bound, never interpolated.
 */
// Kept as a literal rather than imported from scanner.ts, which imports this
// module - importing it back would make the two files circular. The
// diagnostic sample has no physical volume to verify identity against, so it
// is the one drive value still matched by letter.
const SAMPLE_DRIVE_KEY = 'SAMPLE:'
/** The virtual "drive" that browses several volumes' existing records as one library. */
export const ALL_DRIVES_KEY = 'ALL:'

export const isAllDrives = (q: Pick<LibraryQuery, 'drive'>): boolean => q.drive === ALL_DRIVES_KEY

export function buildWhere(q: LibraryQuery): { sql: string; params: unknown[] } {
  const clauses: string[] = ['hidden = 0', 'trashed_at IS NULL']
  const params: unknown[] = []
  if (q.drive === SAMPLE_DRIVE_KEY) {
    clauses.unshift('drive = ?')
    params.push(q.drive)
  } else if (isAllDrives(q)) {
    const ids = q.volumeIds ?? []
    if (ids.length) {
      clauses.unshift(`volume_id IN (${ids.map(() => '?').join(',')})`)
      params.push(...ids)
    } else clauses.unshift('0')
  } else if (q.volumeId) {
    clauses.unshift('volume_id = ?')
    params.push(q.volumeId)
  } else {
    // Identity unresolved (or this letter has never held a verified volume) -
    // an honest empty result, never a fallback to whatever the letter holds.
    clauses.unshift('0')
  }

  switch (q.nav) {
    case 'photos': {
      const p = inList('ext', PHOTO_EXTS)
      clauses.push(p.sql)
      params.push(...p.params)
      break
    }
    case 'videos': {
      const p = inList('ext', VIDEO_EXTS)
      clauses.push(p.sql)
      params.push(...p.params)
      break
    }
    case 'docs': {
      const p = inList('ext', DOC_EXTS)
      clauses.push(p.sql)
      params.push(...p.params)
      break
    }
    case 'screenshots':
      clauses.push("(instr(lower(path), 'screenshot') > 0 OR instr(lower(path), 'screen shot') > 0)")
      break
    case 'places':
      clauses.push(VALID_GPS_SQL)
      break
    case 'favourites':
      clauses.push('favourited = 1')
      break
  }

  const raw = q.search.trim().toLowerCase()
  if (raw) {
    if (raw === 'is:fav' || raw === 'fav:true') {
      clauses.push('favourited = 1')
    } else if (raw.startsWith('ext:')) {
      const e = raw.slice(4).trim()
      clauses.push('ext = ?')
      params.push(e.startsWith('.') ? e : '.' + e)
    } else if (raw.startsWith('date:')) {
      const d = raw.slice(5).trim()
      clauses.push('(instr(lower(date), ?) > 0 OR instr(lower(month), ?) > 0 OR year = ?)')
      params.push(d, d, d)
    } else if (raw.startsWith('camera:') || raw.startsWith('loc:')) {
      const term = raw.slice(raw.indexOf(':') + 1).trim()
      clauses.push('instr(lower(path), ?) > 0')
      params.push(term)
    } else {
      clauses.push('(instr(lower(name), ?) > 0 OR instr(lower(path), ?) > 0)')
      params.push(raw, raw)
    }
  }

  if (q.bbox) {
    const b = q.bbox
    clauses.push(`${VALID_GPS_SQL} AND lat BETWEEN ? AND ? AND lng BETWEEN ? AND ?`)
    params.push(
      Math.min(b.minLat, b.maxLat),
      Math.max(b.minLat, b.maxLat),
      Math.min(b.minLng, b.maxLng),
      Math.max(b.minLng, b.maxLng)
    )
  }

  if (q.cells) {
    const { size, ids } = q.cells
    clauses.push(`${VALID_GPS_SQL} AND ${CELL_ID_SQL} IN (${ids.map(() => '?').join(',') || 'NULL'})`)
    params.push(size, size, ...ids)
  }

  if (q.collectionId != null) {
    // A row-value IN rather than a correlated EXISTS: it needs no alias for the
    // outer files table, which some callers name f.
    clauses.push(
      `(volume_id, path) IN (SELECT cf.volume_id, cf.path FROM collection_files cf WHERE cf.collection_id = ? AND cf.state != 'removed')`
    )
    params.push(q.collectionId)
  }

  if (q.folder) {
    clauses.push('substr(path, 1, ?) = ?')
    params.push(q.folder.length, q.folder)
  }

  return { sql: clauses.join(' AND '), params }
}

/**
 * The first level below `q.folder` (the drive's root when it has none): one
 * row per subfolder, with counts at any depth and a cover, plus a row named ''
 * for files directly in the folder. For All Drives with no folder the first
 * level is the drive letters themselves.
 * ponytail: scans every row under the folder per call (~100s of ms at 200k
 * files, on the library worker); keep a folder table if it shows.
 */
export function folderChildrenSql(q: LibraryQuery): { sql: string; params: unknown[] } {
  const folder = q.folder || (isAllDrives(q) ? '' : `${q.drive}\\`)
  const w = buildWhere({ ...q, folder })
  const photo = inList('ext', PHOTO_EXTS)
  const video = inList('ext', VIDEO_EXTS)
  const sql = `
    WITH r AS (
      SELECT path, ext, thumb, volume_id, date, substr(path, ?) AS rest FROM files WHERE ${w.sql}
    ), s AS (
      SELECT *, CASE WHEN instr(rest, '\\') > 0 THEN substr(rest, 1, instr(rest, '\\') - 1) ELSE '' END AS name FROM r
    ), c AS (
      SELECT name, COUNT(*) AS n, SUM(${photo.sql}) AS photos, SUM(${video.sql}) AS videos FROM s GROUP BY name
    ), cov AS (
      SELECT name, path, thumb, volume_id, ROW_NUMBER() OVER (
        PARTITION BY name ORDER BY (thumb IS NOT NULL) DESC, (${photo.sql}) DESC, date DESC
      ) AS rn FROM s
    )
    SELECT c.name, c.n, c.photos, c.videos, cov.path AS cover, cov.thumb AS cover_thumb, cov.volume_id AS cover_volume
    FROM c JOIN cov ON cov.name = c.name AND cov.rn = 1
    ORDER BY c.name = '', c.name COLLATE NOCASE`
  return { sql, params: [folder.length + 1, ...w.params, ...photo.params, ...video.params, ...photo.params] }
}

/**
 * SQL expression producing a group key. Day/month/year are the LOCAL calendar
 * day/month/year of `date` (a UTC ISO string), so a key still sorts with the
 * date itself; the renderer turns the key into a human label so locale
 * formatting stays out of SQL.
 *
 * These used to slice the UTC string, so at UTC+5:30 anything taken between
 * midnight and 05:30 sat under the previous day - 15,148 of 206,499 files in
 * a real catalogue. 'localtime' is this process's zone, the same one the
 * year/month columns and the renderer's labels use. Measured on a 62k-file
 * volume (worker thread, once per query/catalogue version): summary 45 -> 67
 * ms, ordered ids 76 -> 108 ms.
 * ponytail: per-row strftime; store a local_day column if volumes reach ~1M.
 */
export function groupKeyExpr(groupBy: GroupBy): string {
  switch (groupBy) {
    case 'day':
      return "strftime('%Y-%m-%d', date, 'localtime')"
    case 'month':
      return "strftime('%Y-%m', date, 'localtime')"
    case 'year':
      return "strftime('%Y', date, 'localtime')"
    case 'location':
      return "CASE WHEN lat IS NULL OR lng IS NULL THEN 'none' ELSE (CAST(ROUND(lat * 2) / 2 AS TEXT) || ',' || CAST(ROUND(lng * 2) / 2 AS TEXT)) END"
    case 'favorites':
      return "CASE WHEN favourited = 1 THEN 'fav' ELSE 'other' END"
    case 'none':
      return "'all'"
  }
}

/**
 * Row ordering. `date` alone is not unique, so equal dates could be returned in
 * different orders by different page queries, which makes a paginated read skip
 * or repeat files at page boundaries. `path` is UNIQUE, so it is a total
 * tie-break and pagination is stable.
 */
export function orderExpr(order: SortOrder, multiVolume = false, sort: SortKey = 'date'): string {
  // Across volumes `path` is no longer unique - two drives that were each E:
  // at some point can both hold E:\DCIM\IMG_0001.JPG - so the volume is the
  // last tie-break there. A single drive keeps its exact old ordering.
  const tie = multiVolume ? ', volume_id ASC' : ''
  const byDate = (order === 'reverse' ? 'date ASC, path ASC' : 'date DESC, path ASC') + tie
  if (sort === 'date') return byDate
  // The stored byte count, never a stat of the file. Files whose size was never
  // recorded go last in both directions: an unknown size is not "smallest".
  // Equal sizes (burst shots, copies) fall back to the date order, then path,
  // so pagination stays stable.
  return `(size IS NULL) ASC, size ${sort === 'size-asc' ? 'ASC' : 'DESC'}, ${byDate}`
}

/** Groups ordered consistently with the rows inside them. */
export function summarySql(q: LibraryQuery): { sql: string; params: unknown[] } {
  const where = buildWhere(q)
  const key = groupKeyExpr(q.groupBy)
  const dir = q.order === 'reverse' ? 'ASC' : 'DESC'
  return {
    sql: `SELECT ${key} AS gkey, COUNT(*) AS n,
                 SUM(${compactExpr()}) AS n_compact,
                 MIN(date) AS min_date, MAX(date) AS max_date
          FROM files WHERE ${where.sql}
          GROUP BY gkey
          ORDER BY ${q.order === 'reverse' ? 'MIN(date)' : 'MAX(date)'} ${dir}, gkey ${dir}`,
    params: where.params
  }
}

export const PAGE_COLUMNS =
  'path, name, ext, size, date, year, month, lat, lng, drive, favourited, thumb, volume_id'

/**
 * Whether the group key is a prefix of `date`.
 *
 * For day, month and year it is, so ordering rows by date already clusters
 * them into their groups in the same order the summary lists them, and the
 * covering index on (drive, hidden, trashed_at, date DESC, path ASC) can
 * serve the page directly. Location and Favourites keys have nothing to do
 * with date, so they need explicit group ordering.
 */
export function groupIsDateDerived(groupBy: GroupBy): boolean {
  return groupBy === 'day' || groupBy === 'month' || groupBy === 'year'
}

/**
 * Whether rows can be ordered by the group key directly. True for the
 * date-derived keys, and for 'none', whose key is a constant.
 */
function groupOrdersDirectly(groupBy: GroupBy): boolean {
  return groupIsDateDerived(groupBy) || groupBy === 'none'
}

/**
 * One bounded window of rows, in the same order the summary implies.
 *
 * The summary orders GROUPS by MAX(date) (or MIN when reversed); rows were
 * ordered by date alone. For a date-derived key those agree. For Location and
 * Favourites they do not: rows from different groups interleave by date, while
 * groupOffsets() assumes the rows are laid out group after group. The headings
 * were right and the files under them were whatever happened to sit at that
 * offset. Ranking rows by the same aggregate the summary uses makes the two
 * agree by construction.
 */
export function pageSql(q: LibraryQuery): { sql: string; params: unknown[] } {
  const o = orderedSql(q)
  return { sql: o.sql + ' LIMIT ? OFFSET ?', params: o.params }
}

/**
 * The whole ordering behind pageSql, selecting `columns`, with no window.
 *
 * pageSql is this plus LIMIT/OFFSET. The library reader selects `id` alone to
 * sort once per catalogue version and then serve every page from that, instead
 * of re-sorting the whole volume for each 200-row page (the ORDER BY leads with
 * expressions, so no index can serve it: measured 86-231ms per page on a 41k
 * file volume, every page, on the main thread).
 */
export function orderedSql(q: LibraryQuery, columns: string = PAGE_COLUMNS): { sql: string; params: unknown[] } {
  const where = buildWhere(q)
  const rowOrder = orderExpr(q.order, isAllDrives(q), q.sort ?? 'date')
  const key = groupKeyExpr(q.groupBy)
  const dir = q.order === 'reverse' ? 'ASC' : 'DESC'

  // Files that get a compact cell are placed after the previewable ones inside
  // their own group. The grid needs that: it reserves one cell per previewable
  // file and one per four compact files, so a page has to hand it back in that
  // arrangement for cell N to mean the same rows on both sides. Grouping is
  // unaffected - nothing crosses a group boundary. A size sort therefore orders
  // the previewable files of a group, then its compact ones, each by size.
  if (groupOrdersDirectly(q.groupBy)) {
    return {
      sql: `SELECT ${columns} FROM files WHERE ${where.sql}
          ORDER BY ${key} ${dir}, ${compactExpr()} ASC, ${rowOrder}`,
      params: where.params
    }
  }

  const agg = q.order === 'reverse' ? 'MIN' : 'MAX'
  return {
    sql: `SELECT ${columns} FROM (
            SELECT id, ${PAGE_COLUMNS},
                   ${key} AS gkey,
                   ${compactExpr()} AS is_compact,
                   ${agg}(date) OVER (PARTITION BY ${key}) AS gsort
            FROM files WHERE ${where.sql}
          )
          ORDER BY gsort ${dir}, gkey ${dir}, is_compact ASC, ${rowOrder}`,
    params: where.params
  }
}

/**
 * Whether a query's rows or order depend on favourites. Favouriting does not
 * move the catalogue version (a heart must not re-layout the grid), so these
 * are never served from an ordering cached against that version.
 */
export function dependsOnFavourites(q: LibraryQuery): boolean {
  const s = q.search.trim().toLowerCase()
  return q.nav === 'favourites' || q.groupBy === 'favorites' || s === 'is:fav' || s === 'fav:true'
}

export function countSql(q: LibraryQuery): { sql: string; params: unknown[] } {
  const where = buildWhere(q)
  return { sql: `SELECT COUNT(*) AS n FROM files WHERE ${where.sql}`, params: where.params }
}

/**
 * Offset of the first row of a group, derived from the summary. Lets the
 * timeline scrubber jump straight to a date without reading the rows in
 * between.
 */
export function groupOffsets(groups: { gkey: string; n: number }[]): Map<string, number> {
  const offsets = new Map<string, number>()
  let running = 0
  for (const g of groups) {
    offsets.set(g.gkey, running)
    running += g.n
  }
  return offsets
}


/**
 * Width of one cluster cell, in degrees, for a map zoom level.
 *
 * Web Mercator puts 360 degrees of longitude across 256 * 2^zoom pixels, so
 * this is the degree span of a roughly 70px square. Clustering on that grid
 * keeps the number of markers proportional to the size of the viewport rather
 * than to the size of the library: zooming in splits cells, zooming out merges
 * them, and neither ever asks for a marker per file.
 */
export function clusterCellSize(zoom: number): number {
  const z = Math.max(0, Math.min(22, Number.isFinite(zoom) ? zoom : 2))
  return Math.max(0.00005, (360 / (256 * Math.pow(2, z))) * 70)
}

/**
 * Cells are counted from the south-west corner of the world, so the division
 * is never negative and CAST (which truncates toward zero) floors. Counting
 * from 0° made the cells touching the equator and Greenwich twice as wide:
 * -0.5 and +0.5 both truncated to cell 0, and one pin mixed both sides.
 */
const CELL_Y_SQL = 'CAST((lat + 90) / ? AS INTEGER)'
const CELL_X_SQL = 'CAST((lng + 180) / ? AS INTEGER)'
/** Room for 7.2M columns: the finest cell (0.00005°) across 360°. Ids stay below 2^53. */
export const CELL_ROW = 8_000_000
const CELL_ID_SQL = `(${CELL_Y_SQL} * ${CELL_ROW} + ${CELL_X_SQL})`

/**
 * Collections (not dismissed) with a visible member in these cells, on these
 * volumes: the events a map pin's photos belong to.
 */
export function collectionsInCellsSql(volumeIds: string[], size: number, ids: number[]): { sql: string; params: unknown[] } {
  const f = (sql: string): string => sql.replace(/\b(lat|lng)\b/g, 'f.$1')
  return {
    sql: `SELECT DISTINCT cf.collection_id AS id
          FROM collection_files cf
          JOIN collections c ON c.id = cf.collection_id AND c.status != 'dismissed'
          JOIN files f ON f.volume_id = cf.volume_id AND f.path = cf.path AND f.hidden = 0 AND f.trashed_at IS NULL
          WHERE cf.state != 'removed'
            AND f.volume_id IN (${volumeIds.map(() => '?').join(',') || 'NULL'})
            AND ${f(VALID_GPS_SQL)}
            AND ${f(CELL_ID_SQL)} IN (${ids.map(() => '?').join(',') || 'NULL'})`,
    params: [...volumeIds, size, size, ...ids]
  }
}

/** A position's cell id at a cell size: stable, and the same number SQL computes. */
export function cellId(lat: number, lng: number, size: number): number {
  return Math.trunc((lat + 90) / size) * CELL_ROW + Math.trunc((lng + 180) / size)
}

/** Ceiling on markers returned for one viewport, whatever the zoom. */
export const MAX_CLUSTERS = 120

/**
 * Counts and bounds per cluster cell inside the visible box.
 *
 * Rows with no coordinates are excluded here rather than plotted at (0, 0):
 * the map must never invent a location for a file that does not have one.
 */
export function mapClustersSql(
  q: LibraryQuery,
  cell: number
): { sql: string; params: unknown[] } {
  const where = buildWhere(q)
  return {
    sql: `SELECT ${CELL_Y_SQL} AS cy,
                 ${CELL_X_SQL} AS cx,
                 COUNT(*) AS n,
                 AVG(lat) AS lat, AVG(lng) AS lng,
                 MIN(lat) AS min_lat, MAX(lat) AS max_lat,
                 MIN(lng) AS min_lng, MAX(lng) AS max_lng,
                 MAX(date) AS max_date
          FROM files
          WHERE ${where.sql} AND ${VALID_GPS_SQL}
          GROUP BY cy, cx
          ORDER BY n DESC
          LIMIT ?`,
    // The two cell parameters bind first because they appear first in the SQL.
    params: [cell, cell, ...where.params]
  }
}

/**
 * One representative row per cluster cell: the newest file that actually has a
 * thumbnail, so a cluster shows a picture rather than a blank square whenever
 * any of its files can supply one.
 */
export function clusterThumbsSql(
  q: LibraryQuery,
  cell: number
): { sql: string; params: unknown[] } {
  const where = buildWhere(q)
  return {
    sql: `SELECT cy, cx, thumb, path, ext FROM (
            SELECT ${CELL_Y_SQL} AS cy,
                   ${CELL_X_SQL} AS cx,
                   thumb, path, ext,
                   ROW_NUMBER() OVER (
                     PARTITION BY ${CELL_Y_SQL}, ${CELL_X_SQL}
                     ORDER BY (thumb IS NULL) ASC, date DESC, path ASC
                   ) AS rn
            FROM files
            WHERE ${where.sql} AND ${VALID_GPS_SQL}
          ) WHERE rn = 1`,
    params: [cell, cell, cell, cell, ...where.params]
  }
}
