import { join, basename, extname, dirname } from 'path'
import * as fs from 'fs'
import * as cp from 'child_process'
import { readPhotoMeta } from './photoGps'
import { fsEarliest, videoCaptureTime, type DateSource } from './captureTime'
import type { DiscoveryPrefs } from './discovery'
import { CALENDAR_SCHEMA_SQL } from './calendarStore'
import { ensureConsentSchema, type ConsentDb } from './calendarConsent'
import { COLLECTIONS_SCHEMA_SQL } from './collections'
import Database from 'better-sqlite3'
import { app, utilityProcess } from 'electron'
import sharp from 'sharp'
import { createHash } from 'crypto'
import { Worker } from 'worker_threads'
import { countSql, type LibraryQuery } from './libraryQuery'
import {
  LOC_OVERRIDE_COLUMN_SQL,
  REPAIR_GPS_SQL,
  RESTORE_LOCATION_SQL,
  UPDATE_EXIF_SQL,
  UPDATE_GPS_ONLY_SQL,
  setLocationSql,
  type LocationTarget
} from './locationFix'
import {
  applyMappings,
  folderChecks,
  missingRootOf,
  normalisePrefix,
  scoreMapping,
  type FolderMapping
} from './pathMapping'
import {
  isUsableCaptureDate,
  isMassRemoval,
  isSameFileVersion,
  hasMediaExtension,
  isGeneratedAsset,
  videoExts,
  audioExts,
  allExts,
  thumbnailExts
} from './validation'
import { listMountedVolumes, isEjectBlocked } from './driveEnum'
import { isIndexableMediaFile } from './mediaSniff'
import { heicToJpeg } from './heicPool'
import { readLibrary } from './libraryWorkerClient'
import { LibraryReads, EPOCH_SCHEMA_SQL, type MapCluster } from './libraryReads'
import { driveTypes, parseDeleteMode, removeFile, type DeleteMode } from './recycleBin'
import { UPDATE_THUMB_SQL, RECORD_THUMB_FAILURE_SQL } from './thumbRecords'
import { moveVolumeToLetter, type LetterDb } from './driveLetter'
import { thumbShape, THUMB_MAX_ASPECT } from './thumbShape'
import { modeFromPref, prefFromMode, type UpdateMode } from './updateState'

function resolveFfmpeg(): string {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const p = require('ffmpeg-static') as string
    if (p) {
      // Prioritize app.asar.unpacked path so Electron executes it successfully from disk rather than inside ASAR
      const candidates = [
        p.replace('app.asar', 'app.asar.unpacked'),
        p,
        p + '.exe'
      ]
      for (const c of candidates) if (fs.existsSync(c)) return c
    }
  } catch {}
  return 'ffmpeg'
}
const ffmpegExe = resolveFfmpeg()

function resolveFfprobe(): string {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const ffprobeStatic = require('ffprobe-static')
    const p = ffprobeStatic?.path as string
    if (p) {
      const candidates = [
        p.replace('app.asar', 'app.asar.unpacked'),
        p,
        p + '.exe'
      ]
      for (const c of candidates) if (fs.existsSync(c)) return c
    }
  } catch {}
  return 'ffprobe'
}
const ffprobeExe = resolveFfprobe()

// sharp is libvips in-process in the main process, so when it faults it takes
// the whole app with it - which is exactly what the confirmed crash was
// (electron.exe, faulting module sharp-win32-x64.node, 0xc0000409 / BEX64).
// Two defaults make that far more likely under a bulk thumbnail pass:
//   - concurrency defaults to one thread per CPU core, so a single call can
//     fan out to 16 native threads here, multiplied by our own queue width;
//   - cache() keeps decoded operation results in native memory, invisible to
//     V8 and to any JS-side accounting.
// Both are pinned down. Thumbnailing is throughput-insensitive background work.
try {
  sharp.concurrency(1)
  sharp.cache(false)
} catch (err) {
  console.error('[sharp] could not apply concurrency/cache limits', err)
}

function parseISO6709(locStr: string): { lat: number; lng: number } | null {
  const regex = /^([+-]\d+(?:\.\d+)?)([+-]\d+(?:\.\d+)?)(?:[+-]\d+(?:\.\d+)?)?\/$/
  const match = locStr.match(regex)
  if (match) {
    const lat = parseFloat(match[1])
    const lng = parseFloat(match[2])
    if (!isNaN(lat) && !isNaN(lng)) {
      return { lat, lng }
    }
  }
  return null
}

async function getMovMetadata(
  filePath: string,
  mtimeMs: number | null
): Promise<{
  date: Date | null
  offsetMin: number | null
  lat: number | null
  lng: number | null
  rotation: number
} | null> {
  return new Promise((resolve) => {
    const ffprobeProc = cp.spawn(ffprobeExe, [
      '-v',
      'quiet',
      '-print_format',
      'json',
      '-show_format',
      '-show_streams',
      filePath
    ])

    let stdout = ''
    let err = false

    ffprobeProc.stdout.on('data', (chunk) => {
      stdout += chunk.toString()
    })

    ffprobeProc.on('error', () => {
      err = true
    })

    ffprobeProc.on('close', (code) => {
      if (err || code !== 0 || stdout.trim().length === 0) {
        resolve(null)
        return
      }

      try {
        const data = JSON.parse(stdout)
        const streams = data.streams || []
        const format = data.format || {}

        const videoStream = streams.find((s: { codec_type?: string }) => s.codec_type === 'video')
        
        const capture = videoCaptureTime(format.tags, videoStream?.tags, mtimeMs)
        const date = capture?.date ?? null
        const offsetMin = capture?.offsetMin ?? null

        let lat: number | null = null
        let lng: number | null = null
        let locationStr = ''
        if (format.tags) {
          locationStr = format.tags['com.apple.quicktime.location.ISO6709'] ||
                        format.tags['location'] ||
                        format.tags['location-eng'] ||
                        ''
        }
        if (locationStr) {
          const parsedLoc = parseISO6709(locationStr)
          if (parsedLoc) {
            lat = parsedLoc.lat
            lng = parsedLoc.lng
          }
        } else if (format.tags) {
          if (format.tags.GPSLatitude && format.tags.GPSLongitude) {
            lat = parseFloat(format.tags.GPSLatitude)
            lng = parseFloat(format.tags.GPSLongitude)
          }
        }

        let rotation = 0
        if (videoStream) {
          if (videoStream.tags && videoStream.tags.rotate) {
            rotation = parseInt(videoStream.tags.rotate, 10)
          } else if (videoStream.side_data_list) {
            const displayMatrix = videoStream.side_data_list.find((sd: any) => sd.side_data_type === 'Display Matrix')
            if (displayMatrix && typeof displayMatrix.rotation === 'number') {
              rotation = (360 - displayMatrix.rotation) % 360
            }
          }
        }

        resolve({ date, offsetMin, lat, lng, rotation })
      } catch {
        resolve(null)
      }
    })
  })
}


const dbPath = join(app.getPath('userData'), 'diskframe.db')
/** For workers that open their own connection to the catalogue. */
export const catalogueDbPath = dbPath
const db = new Database(dbPath)
db.pragma('journal_mode = WAL')
db.pragma('synchronous = NORMAL')
// This connection never checkpoints. SQLite's automatic checkpoint runs inside
// whichever commit pushes the WAL past 1000 pages, so every few hundred
// thumbnail writes one of them stopped to copy the WAL into the database and
// fsync it - measured on a copy of a catalogue: 3 writes in 3000 over 20ms,
// worst 208ms, on the thread that routes input. The library worker does the
// same PASSIVE checkpoint on a timer instead; see checkpointCatalogue below.
db.pragma('wal_autocheckpoint = 0')

const thumbDir = join(app.getPath('userData'), 'thumbs')

/**
 * Thumbnail edge length in pixels, for both photos and video frames.
 *
 * The grid's tile is 55-120 CSS px (the zoom range), so 300px still covers a
 * 2x display at the largest tile with room to spare. It is deliberately one
 * constant: the photo and video paths used to hard-code 300 separately, which
 * is the kind of thing that drifts.
 */
const THUMB_SIZE = 300
if (!fs.existsSync(thumbDir)) fs.mkdirSync(thumbDir, { recursive: true })


db.exec(`
  CREATE TABLE IF NOT EXISTS files (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    path TEXT NOT NULL,
    name TEXT,
    ext TEXT,
    size INTEGER,
    date TEXT,
    year TEXT,
    month TEXT,
    lat REAL,
    lng REAL,
    drive TEXT,
    favourited INTEGER DEFAULT 0,
    thumb TEXT,
    locked INTEGER DEFAULT 0,
    hidden INTEGER DEFAULT 0,
    vault_path TEXT,
    trashed_at TEXT,
    mtime INTEGER,
    hash TEXT,
    ino INTEGER
  );

  CREATE TABLE IF NOT EXISTS vault_pin (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    pin TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS delete_prefs (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    skip_confirm INTEGER DEFAULT 0
  );

  -- Favourites keyed by (path, volume_id), independent of the files row.
  -- A favourite must survive an unresolved path, an offline volume, and any
  -- future record repair; keeping it only as a column on files ties it to a
  -- row that reconciliation might legitimately replace. volume_id keeps two
  -- different volumes that share a literal path from fighting over one
  -- favourite entry, the same reason files.path stopped being unique alone.
  CREATE TABLE IF NOT EXISTS favourite_paths (
    path TEXT NOT NULL,
    volume_id TEXT,
    added_at TEXT,
    PRIMARY KEY (path, volume_id)
  );

  CREATE TABLE IF NOT EXISTS volume_drives (
    volume_id TEXT PRIMARY KEY,
    drive_letter TEXT,
    label TEXT,
    last_seen TEXT
  );

  /* Each folder's mtime the last time reconciliation listed it. On NTFS a
     folder's mtime moves whenever an entry in it is added, removed or
     renamed, so a folder whose mtime still matches is skipped with one stat
     (see reconcile.ts). Losing this table costs one full listing, nothing more. */
  CREATE TABLE IF NOT EXISTS folder_snapshot (
    volume_id TEXT NOT NULL,
    path TEXT NOT NULL,
    mtime INTEGER,
    children TEXT,
    PRIMARY KEY (volume_id, path)
  );

  /* Folders the user has explicitly pointed at a new location. Only ever
     written from a folder the user picked in a dialog - never inferred. */
  CREATE TABLE IF NOT EXISTS folder_mappings (
    from_prefix TEXT PRIMARY KEY,
    to_prefix TEXT NOT NULL,
    drive TEXT,
    volume_id TEXT,
    created_at TEXT
  );

`)
// Every index `files` needs is created further down, once the volume_id
// column is guaranteed to exist (a brand new database has only the literal
// columns declared above at this point).
// volume_id-dependent indexes are created further down, after the column
// migration that adds it - a brand new database has no such column yet at
// this point, only the literal columns declared above.

/**
 * Backs the database up before the first schema change of a new app version.
 *
 * VACUUM INTO writes a consistent copy while WAL is active, so it is safe with
 * the app running and does not need the journal checkpointed first. Only taken
 * when there is actually a migration to run, so a normal launch costs nothing.
 */
export function backupBeforeMigration(tag: string): void {
  try {
    const dir = join(app.getPath('userData'), 'backups')
    fs.mkdirSync(dir, { recursive: true })
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    const target = join(dir, `diskframe-${stamp}-pre-${tag}.db`)
    if (fs.existsSync(target)) return
    db.prepare('VACUUM INTO ?').run(target)
    console.log('[migrate] backup written:', target)
    // Keep the five most recent; these are full copies of the library.
    const kept = fs
      .readdirSync(dir)
      .filter((f) => f.startsWith('diskframe-') && f.endsWith('.db'))
      .sort()
      .reverse()
    for (const old of kept.slice(5)) {
      try {
        fs.unlinkSync(join(dir, old))
      } catch {
        /* a backup we cannot remove is not a reason to block startup */
      }
    }
  } catch (e) {
    console.error('[migrate] backup FAILED, not migrating:', e)
    // Refusing to migrate without a copy is deliberate; this only makes the
    // startup error say why, instead of a bare SQLite stack.
    throw new Error(
      'DiskFrame needs to update its catalogue for this version, and backs it up first. ' +
        `The backup could not be written to ${join(app.getPath('userData'), 'backups')} (${(e as Error).message}). ` +
        'Usually this means the disk is full. Free some space and start DiskFrame again. Your catalogue has not been changed.'
    )
  }
}

// Migrate existing DB — add columns if missing.
//
// Every step is guarded by a check of the current schema, so the whole block is
// safe to run on every launch and safe to re-run after a partial failure. The
// work runs inside one transaction: SQLite makes ALTER TABLE ADD COLUMN
// transactional, so a crash midway leaves the schema as it was rather than
// half-migrated.
const cols = (db.prepare('PRAGMA table_info(files)').all() as { name: string }[]).map((c) => c.name)

// Which physical volume a record was indexed from.
//
// Until now a record was identified by its drive LETTER alone, and letters are
// assigned by Windows in connection order. Two volumes that were each mounted
// as E: at different times produce two record sets that look like one drive,
// and a path that no longer resolves is indistinguishable from a path that
// belongs to a volume which is not plugged in.
//
// Deliberately NOT backfilled. A historical row keeps volume_id NULL, meaning
// "the volume this came from was never recorded" - which is the truth. Filling
// those in from the letter that happens to be mounted now would assert exactly
// the thing that cannot be established, and would turn an unresolved record
// into a confident wrong one.
const pendingColumns: { name: string; sql: string }[] = [
  { name: 'locked', sql: 'ALTER TABLE files ADD COLUMN locked INTEGER DEFAULT 0' },
  { name: 'hidden', sql: 'ALTER TABLE files ADD COLUMN hidden INTEGER DEFAULT 0' },
  { name: 'vault_path', sql: 'ALTER TABLE files ADD COLUMN vault_path TEXT' },
  { name: 'trashed_at', sql: 'ALTER TABLE files ADD COLUMN trashed_at TEXT' },
  { name: 'mtime', sql: 'ALTER TABLE files ADD COLUMN mtime INTEGER' },
  { name: 'hash', sql: 'ALTER TABLE files ADD COLUMN hash TEXT' },
  { name: 'ino', sql: 'ALTER TABLE files ADD COLUMN ino INTEGER' },
  { name: 'volume_id', sql: 'ALTER TABLE files ADD COLUMN volume_id TEXT' }
].filter((c) => !cols.includes(c.name))

const favouritesNeedSeeding =
  (
    db
      .prepare(
        'SELECT COUNT(*) n FROM files WHERE favourited = 1 AND path NOT IN (SELECT path FROM favourite_paths)'
      )
      .get() as { n: number }
  ).n > 0

if (pendingColumns.length > 0 || favouritesNeedSeeding) {
  // Back up first. If the copy cannot be written the migration does not run:
  // browsing an older schema is recoverable, an interrupted migration with no
  // copy to fall back to is not.
  backupBeforeMigration(pendingColumns.map((c) => c.name).join('-') || 'favourites')
  db.transaction(() => {
    for (const c of pendingColumns) db.prepare(c.sql).run()
    // Seed favourite_paths from records favourited before that table existed.
    // Only ever adds; a favourite is never dropped here.
    db.prepare(
      `INSERT OR IGNORE INTO favourite_paths (path, added_at)
       SELECT path, datetime('now') FROM files WHERE favourited = 1`
    ).run()
  })()
  console.log('[migrate] applied:', pendingColumns.map((c) => c.name).join(', ') || '(favourites only)')
}
// Marks rows the capture-date backfill has already looked at, so the pass is
// resumable across launches instead of re-parsing the whole library each time.
if (!cols.includes('exif_checked'))
  db.prepare('ALTER TABLE files ADD COLUMN exif_checked INTEGER DEFAULT 0').run()
// Why a thumbnail could not be produced, remembered across launches.
//
// Failure was only ever held in memory, so every launch retried every file
// that cannot produce a thumbnail. This catalogue holds 3,022 AppleDouble
// stubs (macOS '._name' sidecars, ~4KB of metadata indexed as video because
// they carry a video extension). Each one costs two failed ffmpeg spawns,
// about 133ms, and there are only two generation slots - so a viewport
// containing a few of them repeatedly pushed real, decodable video behind
// work already known to be hopeless.
//
// fail_sig is the file as it was when it failed (size:mtime). If the file
// changes the signature stops matching and the retries start over, so this
// is a bounded memory of failure rather than a permanent verdict.
if (!cols.includes('thumb_fail_count'))
  db.prepare('ALTER TABLE files ADD COLUMN thumb_fail_count INTEGER DEFAULT 0').run()
if (!cols.includes('thumb_fail_sig'))
  db.prepare('ALTER TABLE files ADD COLUMN thumb_fail_sig TEXT').run()

// Where `date` came from (captureTime.ts DateSource) and, when the photo said,
// its UTC offset. Every scan path writes a modification time, hence the
// default; only the capture-date backfill, an in-place update and a copy
// change it. Existing rows are labelled from what is already stored - a date
// that differs from mtime after a capture-date read came from the file's own
// metadata - so no file is opened for this. Additive: older builds ignore it.
if (!cols.includes('date_source')) {
  db.transaction(() => {
    db.prepare("ALTER TABLE files ADD COLUMN date_source TEXT DEFAULT 'mtime'").run()
    db.prepare('ALTER TABLE files ADD COLUMN date_offset_min INTEGER').run()
    const videos = videoExts.map(() => '?').join(',')
    const r = db
      .prepare(
        `UPDATE files SET date_source = CASE WHEN lower(ext) IN (${videos}) THEN 'quicktime' ELSE 'exif' END
         WHERE exif_checked > 0 AND date IS NOT NULL AND mtime IS NOT NULL
           AND abs(CAST(strftime('%s', date) AS INTEGER) * 1000 - mtime) >= 2000`
      )
      .run(...videoExts)
    // Legacy rows with no stored mtime cannot be told apart without opening
    // the file: unknown, not a claim (35,972 rows in one real catalogue).
    const u = db.prepare('UPDATE files SET date_source = NULL WHERE mtime IS NULL').run()
    console.log(`[migrate] date_source: ${r.changes} from file metadata, ${u.changes} unknown, the rest mtime`)
  })()
}

// Left behind by an older schema that had an `is_vaulted` column. SQLite keeps
// the index definition around, and every write to `files` has to consider it.
try {
  db.prepare('DROP INDEX IF EXISTS idx_files_vaulted').run()
} catch {
  /* index referenced a dropped column - nothing to clean up */
}

// `path` was the sole identity of a record: UNIQUE on its own, so two
// volumes could never each keep a row at the same relative path (a second
// camera's DCIM\...\IMG_0001.JPG would simply fail to record once the first
// camera's had claimed that path). Identity is now (volume_id, path) - two
// verified-different volumes can each hold their own row there, while a
// legacy row (volume_id NULL) still cannot collide with another legacy row
// at the same path, since SQLite never treats two NULLs as equal in a unique
// index. Nothing is deleted or reassigned; every existing row keeps its id,
// its favourites (kept in the separate favourite_paths table, untouched by
// this rebuild) and every other column exactly as it was.
//
// SQLite cannot drop a column-level UNIQUE constraint with ALTER TABLE, so a
// table that still has one is rebuilt: a fresh table, the same rows copied
// across by name, the old one dropped, the new one renamed into place - the
// standard, safe pattern for a constraint change, done inside one
// transaction after the file backup above.
const filesTableSql =
  (
    db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='files'").get() as
      | { sql: string }
      | undefined
  )?.sql ?? ''

if (/path\s+TEXT\s+UNIQUE\b/i.test(filesTableSql)) {
  backupBeforeMigration('path-volume-identity')
  db.transaction(() => {
    db.exec(`
      CREATE TABLE files_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        path TEXT NOT NULL,
        name TEXT,
        ext TEXT,
        size INTEGER,
        date TEXT,
        year TEXT,
        month TEXT,
        lat REAL,
        lng REAL,
        drive TEXT,
        favourited INTEGER DEFAULT 0,
        thumb TEXT,
        locked INTEGER DEFAULT 0,
        hidden INTEGER DEFAULT 0,
        vault_path TEXT,
        trashed_at TEXT,
        mtime INTEGER,
        hash TEXT,
        ino INTEGER,
        volume_id TEXT,
        exif_checked INTEGER DEFAULT 0,
        -- Added above, before this rebuild runs: left out, they vanished for
        -- the rest of the launch and every statement naming them threw. Not
        -- copied - they are only failure counters, and start again at zero.
        thumb_fail_count INTEGER DEFAULT 0,
        thumb_fail_sig TEXT
      );
      INSERT INTO files_new
        (id, path, name, ext, size, date, year, month, lat, lng, drive, favourited, thumb, locked, hidden, vault_path, trashed_at, mtime, hash, ino, volume_id, exif_checked)
      SELECT
        id, path, name, ext, size, date, year, month, lat, lng, drive, favourited, thumb, locked, hidden, vault_path, trashed_at, mtime, hash, ino, volume_id, exif_checked
      FROM files;
      DROP TABLE files;
      ALTER TABLE files_new RENAME TO files;
    `)
  })()
  console.log('[migrate] rebuilt files table: identity is now (volume_id, path), not path alone')
}

// A position the owner corrected by hand (see locationFix.ts). After the
// rebuild above, which would otherwise drop it on a catalogue that old.
if (!(db.prepare('PRAGMA table_info(files)').all() as { name: string }[]).some((c) => c.name === 'loc_override'))
  db.prepare(LOC_OVERRIDE_COLUMN_SQL).run()

// Every index files needs. Rebuilding the table above drops its indexes with
// it, so these always run after - CREATE INDEX IF NOT EXISTS is a no-op when
// the table was not touched, and recreates everything when it was.
db.exec(`
  CREATE UNIQUE INDEX IF NOT EXISTS idx_files_identity ON files (volume_id, path);
  CREATE INDEX IF NOT EXISTS idx_files_drive_hidden_trashed_date ON files (drive, hidden, trashed_at, date DESC);
  CREATE INDEX IF NOT EXISTS idx_files_trashed ON files (trashed_at) WHERE trashed_at IS NOT NULL;
  CREATE INDEX IF NOT EXISTS idx_files_favourited ON files (favourited) WHERE favourited = 1;
  -- Covers the exact ORDER BY pagination uses (date, then the unique path
  -- tie-break). Without the path column SQLite has to re-sort each page, which
  -- is what makes deep OFFSET queries degrade on a large library.
  CREATE INDEX IF NOT EXISTS idx_files_page ON files (drive, hidden, trashed_at, date DESC, path ASC);
  CREATE INDEX IF NOT EXISTS idx_files_volume_page ON files (volume_id, hidden, trashed_at, date DESC, path ASC);
  -- Lookups by path alone, which is most of what the app does to one file at a
  -- time: the media protocol's volume check (once per image, video and
  -- preview request), the thumbnail write, the viewport's skip-list, the
  -- scan's per-file existence check, favourite/trash/hide/relink.
  --
  -- idx_files_identity is (volume_id, path), so path is not its leading column
  -- and none of those could seek: every one was a scan of the whole table.
  -- Measured on this catalogue (85,330 rows), before -> after:
  --   SELECT volume_id WHERE path=?      7.15ms -> 0.08ms   per media request
  --   UPDATE ... WHERE path=?           56.85ms -> 0.15ms   per thumbnail
  --   SELECT ... WHERE path IN (400)      271ms -> 2.8ms    per viewport
  --   SELECT 1 WHERE path=?              7.22ms -> 0.20ms   per file scanned
  -- The thumbnail write is the one that mattered most: it is a scan plus index
  -- maintenance, it ran once per tile even when the thumbnail was already
  -- cached, and at 57ms it capped the whole on-demand pump at ~27 tiles a
  -- second. That is what left visible tiles waiting 20+ seconds on a drive
  -- whose thumbnails were all on disk already.
  -- Costs ~6MB here and 342ms to build once.
  CREATE INDEX IF NOT EXISTS idx_files_path ON files (path);
  -- Whether any other row still shows a thumbnail, asked before deleting it
  -- (see dropThumb). Partial: rows without a thumbnail cost nothing.
  CREATE INDEX IF NOT EXISTS idx_files_thumb ON files (thumb) WHERE thumb IS NOT NULL;
`)

// The catalogue's version for paginated reads (see getCatalogueVersion), kept
// by the database itself: every change to which rows a query returns, or the
// order it returns them in, moves it - from any connection, including the scan
// utility process - and thumbnail and failure bookkeeping does not. Favourites
// are deliberately not in it (a heart must not re-layout the grid); queries
// that depend on them are never served from a cached ordering. Created after
// the table rebuild above for the same reason as the indexes: dropping the
// table drops its triggers.
db.exec(EPOCH_SCHEMA_SQL)

// Google Calendar cache (1.4.0). New tables only: older builds ignore them.
db.exec(CALENDAR_SCHEMA_SQL)
// Which drives Calendar matching may read (calendarConsent.ts). New table only.
ensureConsentSchema(db as unknown as ConsentDb, new Date())

// Places, Trips and collections (collections.ts). New tables only: older
// builds ignore them.
db.exec(COLLECTIONS_SCHEMA_SQL)

// favourite_paths needs the same (path, volume_id) identity as files, for the
// same reason: two different volumes can now share a literal path, and a
// favourite keyed on path alone could not tell them apart. Existing rows are
// backfilled from the current files.volume_id for that exact path - safe and
// unambiguous, since before this migration files.path was itself unique, so
// there is at most one candidate per row.
const favouritePathsSql =
  (
    db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='favourite_paths'").get() as
      | { sql: string }
      | undefined
  )?.sql ?? ''

if (favouritePathsSql && !/volume_id/i.test(favouritePathsSql)) {
  backupBeforeMigration('favourite-paths-volume-identity')
  db.transaction(() => {
    db.exec(`
      CREATE TABLE favourite_paths_new (
        path TEXT NOT NULL,
        volume_id TEXT,
        added_at TEXT,
        PRIMARY KEY (path, volume_id)
      );
      INSERT INTO favourite_paths_new (path, volume_id, added_at)
      SELECT fp.path, f.volume_id, fp.added_at
      FROM favourite_paths fp
      LEFT JOIN files f ON f.path = fp.path;
      DROP TABLE favourite_paths;
      ALTER TABLE favourite_paths_new RENAME TO favourite_paths;
    `)
  })()
  console.log('[migrate] rebuilt favourite_paths: identity is now (path, volume_id)')
}

// folder_snapshot gained its subfolder list after first being created.
if (!(db.prepare('PRAGMA table_info(folder_snapshot)').all() as { name: string }[]).some((c) => c.name === 'children')) {
  db.prepare('ALTER TABLE folder_snapshot ADD COLUMN children TEXT').run()
}

const deletePrefsCols = (db.prepare('PRAGMA table_info(delete_prefs)').all() as { name: string }[]).map((c) => c.name)
if (!deletePrefsCols.includes('tile_size')) {
  try {
    db.prepare('ALTER TABLE delete_prefs ADD COLUMN tile_size INTEGER DEFAULT 120').run()
  } catch (e) {
    console.error('Error migrating delete_prefs:', e)
  }
}
if (!deletePrefsCols.includes('view_order')) {
  try {
    db.prepare("ALTER TABLE delete_prefs ADD COLUMN view_order TEXT DEFAULT 'default'").run()
  } catch (e) {
    console.error('Error migrating delete_prefs (view_order):', e)
  }
}
if (!deletePrefsCols.includes('hover_previews')) {
  try {
    db.prepare('ALTER TABLE delete_prefs ADD COLUMN hover_previews INTEGER DEFAULT 1').run()
  } catch (e) {
    console.error('Error migrating delete_prefs (hover_previews):', e)
  }
}
if (!deletePrefsCols.includes('delete_mode')) {
  try {
    db.prepare("ALTER TABLE delete_prefs ADD COLUMN delete_mode TEXT DEFAULT 'recycle'").run()
  } catch (e) {
    console.error('Error migrating delete_prefs (delete_mode):', e)
  }
}
if (!deletePrefsCols.includes('ai_search_button')) {
  try {
    db.prepare('ALTER TABLE delete_prefs ADD COLUMN ai_search_button INTEGER DEFAULT 1').run()
  } catch (e) {
    console.error('Error migrating delete_prefs (ai_search_button):', e)
  }
}
if (!deletePrefsCols.includes('start_fullscreen')) {
  try {
    db.prepare('ALTER TABLE delete_prefs ADD COLUMN start_fullscreen INTEGER DEFAULT 1').run()
  } catch (e) {
    console.error('Error migrating delete_prefs (start_fullscreen):', e)
  }
}
if (!deletePrefsCols.includes('auto_update')) {
  try {
    db.prepare('ALTER TABLE delete_prefs ADD COLUMN auto_update INTEGER DEFAULT 1').run()
  } catch (e) {
    console.error('Error migrating delete_prefs (auto_update):', e)
  }
}
for (const [col, def] of [['calendar_auto_sync', 1], ['calendar_buffer_min', 30]] as const) {
  if (!deletePrefsCols.includes(col)) db.prepare(`ALTER TABLE delete_prefs ADD COLUMN ${col} INTEGER DEFAULT ${def}`).run()
}
// All Drives selection (driveScope.ts) and local discovery choices.
for (const [col, type] of [
  ['drive_scope', 'TEXT'],
  ['discovery_cross_drive', 'INTEGER DEFAULT 0'],
  ['home_lat', 'REAL'],
  ['home_lng', 'REAL'],
  // 1.6.0: What's New, and opt-in analytics (analytics.ts). Consent NULL = never asked = no.
  ['last_seen_version', 'TEXT'],
  ['analytics_consent', 'INTEGER'],
  ['crash_consent', 'INTEGER'],
  ['install_id', 'TEXT']
] as const) {
  if (!deletePrefsCols.includes(col)) db.prepare(`ALTER TABLE delete_prefs ADD COLUMN ${col} ${type}`).run()
}

export interface ScannedFile {
  path: string
  name: string
  ext: string
  size: number
  date: string
  year: string
  month: string
  lat: number | null
  lng: number | null
  drive: string
  favourited: number
  thumb: string | null
  locked: number
  hidden: number
  vault_path: string | null
  trashed_at: string | null
  mtime?: number
  hash?: string
  ino?: number | null
  volume_id?: string | null
  /** captureTime.ts DateSource */
  date_source?: string | null
  date_offset_min?: number | null
}


// ─── DELETE PREFS ─────────────────────────────────────────────────────────────
export function getSkipConfirm(): boolean {
  const row = db.prepare('SELECT skip_confirm FROM delete_prefs WHERE id = 1').get() as
    | { skip_confirm: number }
    | undefined
  return (row?.skip_confirm ?? 0) === 1
}

export function setSkipConfirm(skip: boolean): void {
  db.prepare('INSERT OR REPLACE INTO delete_prefs (id, skip_confirm) VALUES (1, ?)').run(
    skip ? 1 : 0
  )
}

export function getTileSizePref(): number {
  try {
    const row = db.prepare('SELECT tile_size FROM delete_prefs WHERE id = 1').get() as
      | { tile_size: number }
      | undefined
    return row?.tile_size ?? 120
  } catch (e) {
    return 120
  }
}

export function setTileSizePref(size: number): void {
  try {
    const exists = db.prepare('SELECT id FROM delete_prefs WHERE id = 1').get()
    if (exists) {
      db.prepare('UPDATE delete_prefs SET tile_size = ? WHERE id = 1').run(size)
    } else {
      db.prepare('INSERT OR REPLACE INTO delete_prefs (id, tile_size) VALUES (1, ?)').run(size)
    }
  } catch (e) {
    console.error('Error saving tile size pref:', e)
  }
}

export function getViewOrderPref(): 'default' | 'reverse' {
  try {
    const row = db.prepare('SELECT view_order FROM delete_prefs WHERE id = 1').get() as
      | { view_order: string }
      | undefined
    return row?.view_order === 'reverse' ? 'reverse' : 'default'
  } catch {
    return 'default'
  }
}

export function setViewOrderPref(order: 'default' | 'reverse'): void {
  try {
    const exists = db.prepare('SELECT id FROM delete_prefs WHERE id = 1').get()
    if (exists) {
      db.prepare('UPDATE delete_prefs SET view_order = ? WHERE id = 1').run(order)
    } else {
      db.prepare('INSERT OR REPLACE INTO delete_prefs (id, view_order) VALUES (1, ?)').run(order)
    }
  } catch (e) {
    console.error('Error saving view order pref:', e)
  }
}

export function getHoverPreviewsPref(): boolean {
  try {
    const row = db.prepare('SELECT hover_previews FROM delete_prefs WHERE id = 1').get() as
      | { hover_previews: number }
      | undefined
    return (row?.hover_previews ?? 1) === 1
  } catch {
    return true
  }
}

export function setHoverPreviewsPref(enabled: boolean): void {
  try {
    const exists = db.prepare('SELECT id FROM delete_prefs WHERE id = 1').get()
    if (exists) {
      db.prepare('UPDATE delete_prefs SET hover_previews = ? WHERE id = 1').run(enabled ? 1 : 0)
    } else {
      db.prepare('INSERT OR REPLACE INTO delete_prefs (id, hover_previews) VALUES (1, ?)').run(enabled ? 1 : 0)
    }
  } catch (e) {
    console.error('Error saving hover previews pref:', e)
  }
}

/** Settings > Deleting files: what Empty Trash and Delete permanently do. */
export function getDeleteModePref(): DeleteMode {
  try {
    const row = db.prepare('SELECT delete_mode FROM delete_prefs WHERE id = 1').get() as
      | { delete_mode: string | null }
      | undefined
    return parseDeleteMode(row?.delete_mode)
  } catch {
    return 'recycle'
  }
}

export function setDeleteModePref(mode: DeleteMode): void {
  const exists = db.prepare('SELECT id FROM delete_prefs WHERE id = 1').get()
  if (exists) db.prepare('UPDATE delete_prefs SET delete_mode = ? WHERE id = 1').run(mode)
  else db.prepare('INSERT OR REPLACE INTO delete_prefs (id, delete_mode) VALUES (1, ?)').run(mode)
}

/** The floating bottom-right button that opens the fuzzy/place-name search overlay. */
export function getAiSearchButtonPref(): boolean {
  try {
    const row = db.prepare('SELECT ai_search_button FROM delete_prefs WHERE id = 1').get() as
      | { ai_search_button: number }
      | undefined
    return (row?.ai_search_button ?? 1) === 1
  } catch {
    return true
  }
}

export function setAiSearchButtonPref(enabled: boolean): void {
  try {
    const exists = db.prepare('SELECT id FROM delete_prefs WHERE id = 1').get()
    if (exists) {
      db.prepare('UPDATE delete_prefs SET ai_search_button = ? WHERE id = 1').run(enabled ? 1 : 0)
    } else {
      db.prepare('INSERT OR REPLACE INTO delete_prefs (id, ai_search_button) VALUES (1, ?)').run(enabled ? 1 : 0)
    }
  } catch (e) {
    console.error('Error saving AI search button pref:', e)
  }
}

/** How DiskFrame keeps itself up to date: download and install on its own
 *  (the default), only say that a version exists, or never check unasked. The
 *  check is the only network request the app makes. See updateState.ts for
 *  how the three modes sit in what was a 0/1 column. */
export function getUpdateModePref(): UpdateMode {
  try {
    const row = db.prepare('SELECT auto_update FROM delete_prefs WHERE id = 1').get() as
      | { auto_update: number | null }
      | undefined
    return modeFromPref(row?.auto_update)
  } catch {
    return 'auto'
  }
}

export interface CalendarPrefs {
  autoSync: boolean
  /** Minutes before and after an event that still count toward it. */
  bufferMin: number
}

export function getCalendarPrefs(): CalendarPrefs {
  const row = db.prepare('SELECT calendar_auto_sync a, calendar_buffer_min b FROM delete_prefs WHERE id = 1').get() as
    | { a: number | null; b: number | null }
    | undefined
  return { autoSync: row?.a !== 0, bufferMin: typeof row?.b === 'number' ? row.b : 30 }
}

export function setCalendarPrefs(p: Partial<CalendarPrefs>): CalendarPrefs {
  db.prepare('INSERT OR IGNORE INTO delete_prefs (id) VALUES (1)').run()
  if (typeof p.autoSync === 'boolean') db.prepare('UPDATE delete_prefs SET calendar_auto_sync = ? WHERE id = 1').run(p.autoSync ? 1 : 0)
  if (typeof p.bufferMin === 'number' && Number.isFinite(p.bufferMin))
    db.prepare('UPDATE delete_prefs SET calendar_buffer_min = ? WHERE id = 1').run(Math.max(0, Math.min(120, Math.round(p.bufferMin))))
  return getCalendarPrefs()
}

/** The stored All Drives selection, as written (driveScope.ts parses it). */
export function getDriveScopePref(): string | null {
  const row = db.prepare('SELECT drive_scope s FROM delete_prefs WHERE id = 1').get() as { s: string | null } | undefined
  return row?.s ?? null
}
export function setDriveScopePref(json: string): void {
  db.prepare('INSERT OR IGNORE INTO delete_prefs (id) VALUES (1)').run()
  db.prepare('UPDATE delete_prefs SET drive_scope = ? WHERE id = 1').run(json)
}

/** The version whose What's New the user has seen (null on a fresh profile). */
export function getLastSeenVersion(): string | null {
  const row = db.prepare('SELECT last_seen_version v FROM delete_prefs WHERE id = 1').get() as { v: string | null } | undefined
  return row?.v ?? null
}
export function setLastSeenVersion(version: string): void {
  db.prepare('INSERT OR IGNORE INTO delete_prefs (id) VALUES (1)').run()
  db.prepare('UPDATE delete_prefs SET last_seen_version = ? WHERE id = 1').run(version)
}

/** Opt-in analytics state (analytics.ts). Consent null = never asked, which means no. */
export interface PrivacyPrefs {
  analytics: boolean | null
  crashes: boolean | null
  installId: string | null
}
export function getPrivacyPrefs(): PrivacyPrefs {
  const row = db.prepare('SELECT analytics_consent a, crash_consent c, install_id i FROM delete_prefs WHERE id = 1').get() as
    | { a: number | null; c: number | null; i: string | null }
    | undefined
  const flag = (v: number | null | undefined): boolean | null => (v === 1 ? true : v === 0 ? false : null)
  return { analytics: flag(row?.a), crashes: flag(row?.c), installId: row?.i ?? null }
}
export function setPrivacyPrefs(p: { analytics?: boolean; crashes?: boolean; installId?: string }): PrivacyPrefs {
  db.prepare('INSERT OR IGNORE INTO delete_prefs (id) VALUES (1)').run()
  if (typeof p.analytics === 'boolean') db.prepare('UPDATE delete_prefs SET analytics_consent = ? WHERE id = 1').run(p.analytics ? 1 : 0)
  if (typeof p.crashes === 'boolean') db.prepare('UPDATE delete_prefs SET crash_consent = ? WHERE id = 1').run(p.crashes ? 1 : 0)
  if (typeof p.installId === 'string') db.prepare('UPDATE delete_prefs SET install_id = ? WHERE id = 1').run(p.installId)
  return getPrivacyPrefs()
}

export function getDiscoveryPrefs(): DiscoveryPrefs {
  const row = db.prepare('SELECT discovery_cross_drive c, home_lat la, home_lng lo FROM delete_prefs WHERE id = 1').get() as
    | { c: number | null; la: number | null; lo: number | null }
    | undefined
  const home = typeof row?.la === 'number' && typeof row?.lo === 'number' ? { lat: row.la, lng: row.lo } : null
  return { crossDrive: row?.c === 1, home }
}
export function setDiscoveryPrefs(p: Partial<DiscoveryPrefs>): DiscoveryPrefs {
  db.prepare('INSERT OR IGNORE INTO delete_prefs (id) VALUES (1)').run()
  if (typeof p.crossDrive === 'boolean') db.prepare('UPDATE delete_prefs SET discovery_cross_drive = ? WHERE id = 1').run(p.crossDrive ? 1 : 0)
  if (p.home === null) db.prepare('UPDATE delete_prefs SET home_lat = NULL, home_lng = NULL WHERE id = 1').run()
  else if (p.home && Number.isFinite(p.home.lat) && Number.isFinite(p.home.lng) && Math.abs(p.home.lat) <= 90 && Math.abs(p.home.lng) <= 180)
    db.prepare('UPDATE delete_prefs SET home_lat = ?, home_lng = ? WHERE id = 1').run(p.home.lat, p.home.lng)
  return getDiscoveryPrefs()
}

/** The catalogue connection, for modules that keep their own SQL (calendarStore, collections). */
export const catalogueDb = db

export function setUpdateModePref(mode: UpdateMode): void {
  try {
    const exists = db.prepare('SELECT id FROM delete_prefs WHERE id = 1').get()
    if (exists) {
      db.prepare('UPDATE delete_prefs SET auto_update = ? WHERE id = 1').run(prefFromMode(mode))
    } else {
      db.prepare('INSERT OR REPLACE INTO delete_prefs (id, auto_update) VALUES (1, ?)').run(prefFromMode(mode))
    }
  } catch (e) {
    console.error('Error saving update mode pref:', e)
  }
}

/** Whether the window opens in full screen. Read before the window exists, so
 *  it lives here rather than in the renderer's localStorage. Default on. */
export function getStartFullscreenPref(): boolean {
  try {
    const row = db.prepare('SELECT start_fullscreen FROM delete_prefs WHERE id = 1').get() as
      | { start_fullscreen: number }
      | undefined
    return (row?.start_fullscreen ?? 1) === 1
  } catch {
    return true
  }
}

export function setStartFullscreenPref(enabled: boolean): void {
  try {
    const exists = db.prepare('SELECT id FROM delete_prefs WHERE id = 1').get()
    if (exists) {
      db.prepare('UPDATE delete_prefs SET start_fullscreen = ? WHERE id = 1').run(enabled ? 1 : 0)
    } else {
      db.prepare('INSERT OR REPLACE INTO delete_prefs (id, start_fullscreen) VALUES (1, ?)').run(enabled ? 1 : 0)
    }
  } catch (e) {
    console.error('Error saving start-fullscreen pref:', e)
  }
}

// The hidden/vault_path columns and the vault_pin table are kept for old
// databases. The "hide into a PIN vault" feature they belonged to never had a
// UI in any release; its IPC (which moved user files and returned the PIN in
// plain text) was reachable only through a raw ipcRenderer bridge, and was
// removed with it.

// ─── TRASH / RECYCLE BIN LIFECYCLE ───────────────────────────────────────────
/** Trashed rows for one volume - see getFavourites for why a legacy row with
 *  no recorded identity is left out rather than guessed. */
// Favourites and trash are a handful of rows; their partial indexes find them
// directly. Left to itself the planner preferred the volume index and walked
// every row of the volume (41k): measured 119ms (favourites), 90ms (trash) and
// 55ms (trash count) against 0.1-0.4ms forced - on the main thread, at every
// drive open and after every sync.
export function getTrashedFiles(volumeId: string | null): ScannedFile[] {
  if (!volumeId) return []
  return db
    .prepare('SELECT * FROM files INDEXED BY idx_files_trashed WHERE trashed_at IS NOT NULL AND volume_id = ? ORDER BY trashed_at DESC')
    .all(volumeId) as ScannedFile[]
}

/** Duplicates: the live rows of each group of ids, in id order; groups left with one row are dropped. */
export function filesByIdGroups(groups: number[][]): ScannedFile[][] {
  const stmt = db.prepare('SELECT * FROM files WHERE trashed_at IS NULL AND id IN (SELECT value FROM json_each(?)) ORDER BY id')
  return groups.map((g) => stmt.all(JSON.stringify(g)) as ScannedFile[]).filter((g) => g.length > 1)
}

/** Duplicates: stores whole-file hashes (duplicates.ts cacheValue) so the next search skips those files. */
export function saveFileHashes(hashes: [number, string][]): void {
  const stmt = db.prepare('UPDATE files SET hash = ? WHERE id = ?')
  db.transaction(() => {
    for (const [id, value] of hashes) stmt.run(value, id)
  })()
}

export function getTrashCount(volumeId: string | null): number {
  if (!volumeId) return 0
  const row = db
    .prepare('SELECT COUNT(*) as count FROM files INDEXED BY idx_files_trashed WHERE trashed_at IS NOT NULL AND volume_id = ?')
    .get(volumeId) as { count: number }
  return row?.count ?? 0
}

/** A path, or a path plus the volume it must belong to (see toggleFavourite). */
export type PathRef = string | { path: string; volumeId?: string | null }
function refPath(r: PathRef): string {
  return typeof r === 'string' ? r : r.path
}
function refVolumeId(r: PathRef): string | null | undefined {
  return typeof r === 'string' ? undefined : r.volumeId
}

/**
 * Moves rows to DiskFrame's Trash. Returns which paths actually changed: a
 * path with no live row (already trashed, removed by reconciliation, a stale
 * identity) is reported as failed rather than as a success the UI would then
 * show as gone. Nothing on disk is touched.
 */
/**
 * The volume a path-only reference means. A batch action from the grid knows
 * paths, not volumes, and two volumes can share a literal path (both were E:
 * once). It means the file on the volume mounted at that letter now; failing
 * that, the only row at that path. Undefined when it is ambiguous (several
 * disconnected volumes share it) - then nothing is touched.
 */
function pathOnlyVolume(path: string): string | null | undefined {
  const rows = db.prepare('SELECT volume_id FROM files WHERE path = ?').all(path) as { volume_id: string | null }[]
  if (rows.length <= 1) return rows[0]?.volume_id ?? null
  const mounted = getCachedVolumeId(path.slice(0, 2).toUpperCase())
  return rows.some((r) => r.volume_id === mounted) ? mounted : undefined
}

export function softDeleteFiles(refs: PathRef[]): { success: string[]; failed: string[] } {
  const stmtScoped = db.prepare('UPDATE files SET trashed_at = ? WHERE path = ? AND volume_id IS ? AND trashed_at IS NULL')
  const now = new Date().toISOString()
  const success: string[] = []
  const failed: string[] = []
  db.transaction(() => {
    for (const r of refs) {
      const volumeId = refVolumeId(r) ?? pathOnlyVolume(refPath(r))
      const res = volumeId !== undefined ? stmtScoped.run(now, refPath(r), volumeId) : { changes: 0 }
      ;(res.changes > 0 ? success : failed).push(refPath(r))
    }
  })()
  return { success, failed }
}

export function restoreFiles(refs: PathRef[]): { success: string[]; failed: string[] } {
  const stmtScoped = db.prepare('UPDATE files SET trashed_at = NULL WHERE path = ? AND volume_id IS ? AND trashed_at IS NOT NULL')
  const success: string[] = []
  const failed: string[] = []
  db.transaction(() => {
    for (const r of refs) {
      const volumeId = refVolumeId(r) ?? pathOnlyVolume(refPath(r))
      const res = volumeId !== undefined ? stmtScoped.run(refPath(r), volumeId) : { changes: 0 }
      ;(res.changes > 0 ? success : failed).push(refPath(r))
    }
  })()
  return { success, failed }
}

/**
 * Recycle Bin or nothing - see recycleBin.ts. This used to swallow a failed
 * recycle and unlink the file instead, so the 30-day auto-purge could destroy
 * media on an external drive at startup with no prompt. Now it throws and the
 * file stays put; every caller skips its row DELETE on a throw, so the row
 * stays in DiskFrame's Trash to be retried or reported.
 */
async function safeDelete(filePath: string, mode: DeleteMode = 'recycle'): Promise<void> {
  const types = mode === 'permanent' ? null : await driveTypes()
  await removeFile(filePath, mode, types, (await import('trash')).default)
}

export async function deleteFilesPermanently(
  refs: PathRef[],
  mode: DeleteMode = 'recycle'
): Promise<{ success: string[]; failed: string[] }> {
  const success: string[] = []
  const failed: string[] = []
  const selectAll = db.prepare('SELECT * FROM files WHERE path = ?')
  const selectScoped = db.prepare('SELECT * FROM files WHERE path = ? AND volume_id IS ?')
  const deletePlain = db.prepare('DELETE FROM files WHERE path = ?')
  const deleteScoped = db.prepare('DELETE FROM files WHERE path = ? AND volume_id IS ?')
  for (const r of refs) {
    const p = refPath(r)
    const requestedVolumeId = refVolumeId(r)
    try {
      // Row identity is now (volume_id, path): when the caller told us which
      // volume, look up exactly that row. If it no longer matches (the row
      // was backfilled with a real identity since the caller last read it),
      // fall back to path alone only when that is unambiguous - exactly one
      // row still at this path. Two or more candidates with no exact match
      // is a genuine collision: refuse rather than guess which one to
      // delete. A caller with no volume context at all (a legacy batch
      // action) keeps the old plain-path behaviour outright.
      let file: ScannedFile | undefined
      if (requestedVolumeId !== undefined) {
        file = selectScoped.get(p, requestedVolumeId) as ScannedFile | undefined
        if (!file) {
          const candidates = selectAll.all(p) as ScannedFile[]
          if (candidates.length === 1) file = candidates[0]
          else if (candidates.length > 1) {
            console.error(`[deletePermanent] ${p}: ${candidates.length} rows collide with no exact identity match - refusing to guess`)
            failed.push(p)
            continue
          }
        }
      } else {
        file = selectAll.get(p) as ScannedFile | undefined
      }
      if (file) {
        // A path can exist and still be the wrong file - a legacy row and an
        // unrelated device can share a common camera path (DCIM\...\IMG_0001.JPG).
        // Only delete once identity says this really is the recorded file.
        const availability = checkPathAvailability(p, file.volume_id ?? null).status
        if (availability !== 'ok' && availability !== 'missing') {
          // Cannot verify this is the recorded file (offline drive, unresolved
          // identity, a folder that moved). Forgetting the DB row now would
          // both leave the real file undeleted forever AND make it reappear,
          // no longer marked trashed, the next time its real volume is
          // properly scanned. Leave it queued in trash for a later attempt.
          failed.push(p)
          continue
        }
        if (availability === 'ok') {
          await safeDelete(p, mode)
        }
        if (file.vault_path && fs.existsSync(file.vault_path)) {
          await safeDelete(file.vault_path, mode)
        }
        dropThumb(file.thumb, p)
        // Deletes exactly the row just inspected above, by its own identity -
        // not a fresh path-only DELETE, which would remove every row at a
        // colliding path instead of only this one.
        deleteScoped.run(p, file.volume_id ?? null)
      } else {
        deletePlain.run(p)
      }
      success.push(p)
    } catch (e) {
      console.error('[deletePermanent] failed for', p, e)
      failed.push(p)
    }
  }
  return { success, failed }
}

/**
 * Empties trash for one volume only - "Empty Trash" inside a selected drive
 * must never touch another drive's trashed files. `volumeId` null (identity
 * unresolved) empties nothing rather than guessing.
 */
export async function emptyTrash(
  volumeId: string | null,
  mode: DeleteMode = 'recycle'
): Promise<{ success: boolean; count: number; left: number }> {
  if (!volumeId) return { success: true, count: 0, left: 0 }
  const toPurge = db
    .prepare('SELECT * FROM files INDEXED BY idx_files_trashed WHERE trashed_at IS NOT NULL AND volume_id = ?')
    .all(volumeId) as ScannedFile[]
  let count = 0
  for (const file of toPurge) {
    try {
      const availability = checkPathAvailability(file.path, file.volume_id ?? null).status
      if (availability !== 'ok' && availability !== 'missing') {
        // Can't verify this is the recorded file yet (offline drive, unresolved
        // identity). Leave it trashed rather than forgetting the row - that
        // would both skip the real delete and let the file reappear,
        // un-trashed, the next time its real volume is scanned.
        continue
      }
      if (availability === 'ok') {
        await safeDelete(file.path, mode)
      }
      if (file.vault_path && fs.existsSync(file.vault_path)) {
        await safeDelete(file.vault_path, mode)
      }
      dropThumb(file.thumb, file.path)
      // Scoped to this exact row's identity - a bare path DELETE would remove
      // every row at a colliding path, not only the one just inspected above.
      db.prepare('DELETE FROM files WHERE path = ? AND volume_id IS ?').run(file.path, file.volume_id ?? null)
      count++
    } catch (err) {
      console.error(`[emptyTrash] ${file.path} left in Trash:`, err)
    }
  }
  // `left` is what the renderer reports back: files still in Trash because they
  // could not be verified or could not go to the Recycle Bin.
  return { success: true, count, left: toPurge.length - count }
}

export async function autoPurgeTrash(): Promise<void> {
  const cutoff = new Date(Date.now() - 30 * 24 * 3600 * 1000).toISOString()
  const toPurge = db.prepare('SELECT * FROM files WHERE trashed_at IS NOT NULL AND trashed_at < ?').all(cutoff) as ScannedFile[]
  
  if (toPurge.length > 0) {
    console.log(`[auto-purge] Purging ${toPurge.length} files older than 30 days...`)
    let count = 0
    for (const file of toPurge) {
      try {
        const availability = checkPathAvailability(file.path, file.volume_id ?? null).status
        if (availability !== 'ok' && availability !== 'missing') {
          continue
        }
        if (availability === 'ok') {
          await safeDelete(file.path)
        }
        if (file.vault_path && fs.existsSync(file.vault_path)) {
          await safeDelete(file.vault_path)
        }
        dropThumb(file.thumb, file.path)
        db.prepare('DELETE FROM files WHERE path = ? AND volume_id IS ?').run(file.path, file.volume_id ?? null)
        count++
      } catch (err) {
        // Most often a drive with no Recycle Bin. The row stays trashed and is
        // retried next startup; the file is never removed any other way.
        console.error(`[auto-purge] ${file.path} left in Trash, retried next startup:`, err)
      }
    }
    console.log(`[auto-purge] Recycled ${count} files, ${toPurge.length - count} left in Trash.`)
  } else {
    console.log('[auto-purge] No files older than 30 days to purge.')
  }
}

// ─── GROUPED FILES (exclude hidden and trashed) ──────────────────────────────
// Only the columns the renderer actually reads. `SELECT *` also shipped id,
// locked, hidden, vault_path, mtime, hash and ino for every row - dead weight
// in a payload that is structured-cloned across the IPC boundary and then held
// in the renderer heap for the whole session (measured: ~17MB of JSON for a
// 40k-file drive before this).
const GROUPED_COLS =
  'path, name, ext, size, date, year, month, lat, lng, drive, favourited, thumb, volume_id'

/**
 * Files for one open drive, or the whole library when no drive is given.
 *
 * A drive letter is a mount point, not an identity - two different volumes can
 * each be "D:" at different times. Real drives are therefore scoped by
 * `volumeId`, resolved live by the caller for whatever is mounted at that
 * letter right now; rows from a volume that is not currently proven to be the
 * one at that letter (including pre-identity legacy rows with no volume_id at
 * all) are never included just because the letter matches. When identity
 * cannot be established (`volumeId` is null/undefined for a real drive) this
 * returns nothing rather than guessing - an honest empty catalogue, not a
 * borrowed one. The diagnostic sample bypasses this entirely: it has its own
 * key and no physical volume to verify.
 */
export function getGroupedFiles(drivePath?: string, volumeId?: string | null): Record<string, ScannedFile[]> {
  let files: ScannedFile[]
  if (!drivePath) {
    files = db
      .prepare(`SELECT ${GROUPED_COLS} FROM files WHERE hidden = 0 AND trashed_at IS NULL ORDER BY date DESC`)
      .all() as ScannedFile[]
  } else if (drivePath === SAMPLE_DRIVE_KEY) {
    files = db
      .prepare(`SELECT ${GROUPED_COLS} FROM files WHERE drive = ? AND hidden = 0 AND trashed_at IS NULL ORDER BY date DESC`)
      .all(drivePath) as ScannedFile[]
  } else if (volumeId) {
    files = db
      .prepare(`SELECT ${GROUPED_COLS} FROM files WHERE volume_id = ? AND hidden = 0 AND trashed_at IS NULL ORDER BY date DESC`)
      .all(volumeId) as ScannedFile[]
  } else {
    files = []
  }

  const grouped: Record<string, ScannedFile[]> = {}
  for (const file of files) {
    const year = file.year || 'Unknown'
    const month = file.month || 'Unknown'
    const key = `${year}-${month}`
    if (!grouped[key]) grouped[key] = []
    grouped[key].push(file)
  }
  return grouped
}

/**
 * Favourites for one volume - never every drive at once. A file with no
 * recorded identity (a legacy row never re-verified by a scan) is left out
 * rather than guessed into whichever volume happens to be open; it reappears
 * here on its own once that file is rediscovered by a real walk of its real
 * volume, the same self-healing backfill the rest of the library relies on.
 */
export function getFavourites(volumeId: string | string[] | null): ScannedFile[] {
  const ids = Array.isArray(volumeId) ? volumeId : volumeId ? [volumeId] : []
  if (!ids.length) return []
  return db
    .prepare(
      `SELECT * FROM files INDEXED BY idx_files_favourited WHERE favourited = 1 AND volume_id IN (${ids.map(() => '?').join(',')})
       AND hidden = 0 AND trashed_at IS NULL ORDER BY date DESC, path ASC, volume_id ASC`
    )
    .all(...ids) as ScannedFile[]
}


/**
 * Keeps path-keyed side tables in step when a record's path changes.
 *
 * favourite_paths is keyed by (path, volume_id) so it can outlive the files
 * row, which also means a relink would orphan it - the favourite would
 * silently point at a location that no longer holds the file. Every place
 * that rewrites files.path must call this. `volumeId` scopes the move to the
 * one row actually being renamed; passed as `undefined` it falls back to
 * moving every favourite at `oldPath`, which is only safe when the caller
 * cannot know which volume it belongs to.
 */
function repointPath(oldPath: string, newPath: string, volumeId?: string | null): void {
  if (!oldPath || !newPath || oldPath === newPath) return
  // Favourites, the user's calendar links and collection membership are all
  // decisions about a file, keyed by (path, volume_id), and follow it when it moves.
  for (const table of ['favourite_paths', 'event_file_links', 'collection_files']) {
    if (volumeId !== undefined) {
      db.prepare(`UPDATE OR REPLACE ${table} SET path = ? WHERE path = ? AND volume_id IS ?`).run(newPath, oldPath, volumeId)
    } else {
      db.prepare(`UPDATE OR REPLACE ${table} SET path = ? WHERE path = ?`).run(newPath, oldPath)
    }
  }
}

/**
 * Returns the resulting state, so callers don't need a second read.
 *
 * `volumeId` disambiguates when two different, verified volumes each hold a
 * row at the same path (possible since identity became (volume_id, path) -
 * see the migration note by the files table). Passed as `undefined` (not
 * supplied) this matches on path alone, same as before; passed `null` or a
 * real id, it only ever touches the one row that actually has that identity,
 * so a batch action working from paths alone never toggles a stranger's file
 * that happens to share one.
 */
export function toggleFavourite(filePath: string, requestedVolumeId?: string | null): boolean {
  // A path-only toggle means one file, never every volume's row at that path.
  const volumeId = requestedVolumeId !== undefined ? requestedVolumeId : pathOnlyVolume(filePath)
  if (volumeId === undefined) return false
  if (volumeId !== undefined) {
    db.prepare(
      'UPDATE files SET favourited = CASE WHEN favourited = 1 THEN 0 ELSE 1 END WHERE path = ? AND volume_id IS ?'
    ).run(filePath, volumeId)
  } else {
    db.prepare(
      'UPDATE files SET favourited = CASE WHEN favourited = 1 THEN 0 ELSE 1 END WHERE path = ?'
    ).run(filePath)
  }
  const row = (
    volumeId !== undefined
      ? db.prepare('SELECT favourited, volume_id FROM files WHERE path = ? AND volume_id IS ?').get(filePath, volumeId)
      : db.prepare('SELECT favourited, volume_id FROM files WHERE path = ?').get(filePath)
  ) as { favourited: number; volume_id: string | null } | undefined
  const on = (row?.favourited ?? 0) === 1
  // Mirror into the standalone table. The files row stays authoritative for
  // the UI; this copy is what survives if the record is ever replaced.
  // volume_id is stored even when the caller didn't supply one, read back
  // from the row just toggled - so this table stays as identity-scoped as
  // files itself, regardless of which callers know their volume up front.
  const rowVolumeId = volumeId !== undefined ? volumeId : (row?.volume_id ?? null)
  if (on) {
    db.prepare('INSERT OR REPLACE INTO favourite_paths (path, volume_id, added_at) VALUES (?, ?, ?)').run(
      filePath,
      rowVolumeId,
      new Date().toISOString()
    )
  } else {
    db.prepare('DELETE FROM favourite_paths WHERE path = ? AND volume_id IS ?').run(filePath, rowVolumeId)
  }
  return on
}

/** Where one file's catalogue date came from (captureTime.ts), for the Info panel.
 *  Not part of a gallery page: pages carry only what the grid draws. */
export function getDateProvenance(filePath: string, volumeId?: string | null): { source: string | null; offsetMin: number | null } {
  // The row the caller is showing, when it said which; else the one on the
  // volume mounted at that letter now.
  const row = db
    .prepare('SELECT date_source, date_offset_min FROM files WHERE path = ? ORDER BY (volume_id IS ?) DESC LIMIT 1')
    .get(filePath, volumeId !== undefined ? volumeId : getCachedVolumeId(filePath.slice(0, 2))) as { date_source: string | null; date_offset_min: number | null } | undefined
  return { source: row?.date_source ?? null, offsetMin: row?.date_offset_min ?? null }
}

/** Every favourited path, including ones whose file does not currently resolve. */
export function getFavouritePaths(): string[] {
  return (db.prepare('SELECT path FROM favourite_paths ORDER BY added_at').all() as { path: string }[]).map(
    (r) => r.path
  )
}

/**
 * Count for one volume's catalogue, or the whole library with no argument.
 *
 * Scoped by `volumeId`, not by letter, for the same reason as
 * {@link getGroupedFiles}. Pass `null`/`undefined` for a real drive whose
 * identity could not be verified and this reports 0, never a legacy or
 * foreign volume's count.
 */
export function getFileCount(volumeId?: string | null): number {
  if (volumeId === undefined) {
    const row = db.prepare('SELECT COUNT(*) as count FROM files WHERE trashed_at IS NULL').get() as {
      count: number
    }
    return row.count
  }
  if (!volumeId) return 0
  // The drive poll asks every 3s for every mounted indexed drive, and the count
  // walks the whole volume (62ms for 41k rows, on the main thread). It can only
  // change when the catalogue epoch does, so it is reused until then.
  const epoch = (db.prepare('SELECT n FROM catalogue_epoch').get() as { n: number }).n
  const hit = fileCountCache.get(volumeId)
  if (hit && hit.epoch === epoch) return hit.count
  const row = db
    .prepare('SELECT COUNT(*) as count FROM files WHERE volume_id = ? AND trashed_at IS NULL')
    .get(volumeId) as { count: number }
  fileCountCache.set(volumeId, { epoch, count: row.count })
  return row.count
}
const fileCountCache = new Map<string, { epoch: number; count: number }>()

/** Ceiling on one backfill pass, so a freshly scanned 2 TB volume cannot pull
 *  a hundred thousand rows into main-process memory in one query. The pass is
 *  re-run (newest-first again) when it finishes, so nothing is lost. */
export const THUMB_BACKFILL_BATCH = 2000

/**
 * Rows still owing a thumbnail, newest first.
 *
 * `volumeId` scopes the pass to the volume the user is actually looking at.
 * Unscoped, finishing a scan of a large external drive meant the backfill then
 * worked through every other drive's missing thumbnails too - spending the
 * machine's two thumbnail slots on files nobody was looking at.
 */
export function owedThumbnailPaths(volumeId: string, limit: number = THUMB_BACKFILL_BATCH): Promise<string[]> {
  // On the library worker: the query walks the whole volume (166ms for 41k
  // rows on the main thread, once per 2000 thumbnails).
  return readLibrary(
    catalogueDbPath,
    { kind: 'owed', volumeId, exts: thumbnailExts, maxAttempts: MAX_THUMB_ATTEMPTS, limit },
    () => mainReads.owedThumbnails(volumeId, thumbnailExts, MAX_THUMB_ATTEMPTS, limit)
  )
}

/**
 * Moves the WAL into the database file, on the library worker's thread.
 *
 * Stands in for the automatic checkpoint this process turned off (see the
 * pragmas at the top). PASSIVE, as the automatic one is: it copies what it can
 * without waiting for readers, and the next run picks up the rest. If the
 * worker is unavailable, the main connection goes back to checkpointing itself.
 */
function checkpointCatalogue(): void {
  void readLibrary(catalogueDbPath, { kind: 'checkpoint' }, () => {
    db.pragma('wal_autocheckpoint = 1000')
  })
}
setInterval(checkpointCatalogue, 30_000).unref()

/**
 * Clears the historical 'NO_FILE' sentinel out of the thumbnail path column.
 *
 * It was written when a file could not be read, but it lives in a column that
 * is supposed to hold a path. The renderer treated it as one, and the
 * "needs a thumbnail" query treated the row as already done - so those rows
 * could never recover, even once the file was readable again. Idempotent.
 */
export function clearThumbSentinels(): number {
  const info = db.prepare("UPDATE files SET thumb = NULL WHERE thumb = 'NO_FILE'").run()
  if (info.changes > 0) {
    console.log(`[thumb] cleared ${info.changes} 'NO_FILE' sentinels back to NULL`)
  }
  return info.changes
}

function makeHash(fullPath: string): string {
  return createHash('md5').update(fullPath).digest('hex')
}

const sharpExts = ['.jpg', '.jpeg', '.png', '.webp']

// ─── THUMBNAIL GENERATION ─────────────────────────────────────────────────────
/**
 * Where this file's thumbnail lives, and the legacy location to adopt from.
 *
 * The key used to be md5(path) alone. A drive letter is a mount point, not an
 * identity - this machine has had two different volumes as D: - so two files
 * at the same path on different volumes hashed to the same thumbnail, and
 * whichever was generated first was shown for both.
 *
 * The key is now scoped by the verified volume when one is known. The old key
 * is still checked, and a thumbnail found there is RENAMED into the scoped
 * key rather than regenerated: the existing cache (654MB, 42,231 files here)
 * stays useful and migrates as files are browsed, at the cost of one rename.
 * With no verified volume the legacy key is used unchanged - inventing a
 * scope would be asserting an identity that was never established.
 */
function thumbKeyFor(fullPath: string, volumeId?: string | null): { scoped: string; legacy: string } {
  const legacy = join(thumbDir, `${makeHash(fullPath)}.jpg`)
  if (!volumeId) return { scoped: legacy, legacy }
  // NUL cannot appear in either a volume GUID or a Windows path, so it is an
  // unambiguous separator - "A" + "BC" can never collide with "AB" + "C".
  return { scoped: join(thumbDir, `${makeHash(volumeId + String.fromCharCode(0) + fullPath)}.jpg`), legacy }
}

/** An existing thumbnail for this file, adopting the legacy key if that is
 *  where it is. Returns null when nothing is cached. */
function existingThumb(fullPath: string, volumeId?: string | null): string | null {
  const { scoped, legacy } = thumbKeyFor(fullPath, volumeId)
  try {
    if (fs.existsSync(scoped) && fs.statSync(scoped).size > 0) return scoped
    if (scoped !== legacy && fs.existsSync(legacy) && fs.statSync(legacy).size > 0) {
      // Migrate in place. If another volume adopted it first the rename
      // fails, and that volume simply generates its own.
      try {
        fs.renameSync(legacy, scoped)
        return scoped
      } catch {
        return legacy
      }
    }
  } catch {
    /* unreadable cache entry - treat as absent */
  }
  return null
}

/** Event covers (Events page): larger than a grid thumbnail, made on demand. */
const coverDir = join(app.getPath('userData'), 'covers')
const COVER_SIZE = 900

/**
 * A cover image for one file, short side COVER_SIZE, cached by volume, path
 * and modification time (an edited photo gets a new cover). Read with fs
 * first, never sharp(path) - see generateThumbForFile and the 1.3.0 crash.
 * Videos return null; the Events page uses their thumbnail instead.
 */
export async function coverForFile(fullPath: string, ext: string, volumeId: string | null): Promise<string | null> {
  const lowerExt = ext.toLowerCase()
  if (!sharpExts.includes(lowerExt) && lowerExt !== '.heic') return null
  try {
    const st = await fs.promises.stat(fullPath)
    const out = join(coverDir, `${makeHash(`${volumeId ?? ''}\u0000${fullPath}\u0000${Math.round(st.mtimeMs)}`)}.jpg`)
    if (fs.existsSync(out)) return out
    await fs.promises.mkdir(coverDir, { recursive: true })
    if (lowerExt === '.heic') return (await heicToJpeg(fullPath, out, { size: COVER_SIZE, quality: 82 })) ? out : null
    const data = await sharp(await fs.promises.readFile(fullPath))
      .rotate()
      .resize(COVER_SIZE, COVER_SIZE, { fit: 'outside', withoutEnlargement: true })
      .jpeg({ quality: 82 })
      .toBuffer()
    const tmp = `${out}.${process.pid}.tmp`
    await fs.promises.writeFile(tmp, data)
    await fs.promises.rename(tmp, out)
    return out
  } catch (e) {
    console.error('[cover] could not make cover', fullPath, (e as NodeJS.ErrnoException).code ?? String(e))
    return null
  }
}

export async function generateThumbForFile(
  fullPath: string,
  ext: string,
  volumeId?: string | null
): Promise<string | null> {
  const cached = existingThumb(fullPath, volumeId)
  if (cached) return cached
  const lowerExt = ext.toLowerCase()

  if (sharpExts.includes(lowerExt)) {
    try {
      const thumbPath = thumbKeyFor(fullPath, volumeId).scoped
      // The picture's own shape, short side THUMB_SIZE - see thumbShape.ts.
      // One decode: 'outside' scales without cropping, and only a panorama
      // past the 3:1 cap takes a second, tiny pass to crop it.
      //
      // Read with fs first, never sharp(path): libvips memory-maps the file,
      // and a bad sector under a mapped page raises EXCEPTION_IN_PAGE_ERROR
      // (0xC0000006) - not a JS error - which kills the main process and the
      // whole app (crash dump 2026-11-18, WD USB drive with bad blocks). fs
      // turns the same sector into a rejected EIO that lands in the catch below.
      // Costs no extra I/O: a JPEG/PNG decode reads the whole file anyway.
      // ponytail: whole file in memory per in-flight thumb; fine for photos,
      // stream via sharp's writable input if multi-GB images ever matter.
      let { data, info } = await sharp(await fs.promises.readFile(fullPath))
        .rotate()
        .resize(THUMB_SIZE, THUMB_SIZE, { fit: 'outside' })
        .jpeg({ quality: 80 })
        .toBuffer({ resolveWithObject: true })
      const shape = thumbShape(info.width, info.height, THUMB_SIZE)
      if (shape.width !== info.width || shape.height !== info.height) {
        ;({ data, info } = await sharp(data)
          .resize(shape.width, shape.height, { fit: 'cover', position: 'centre' })
          .jpeg({ quality: 80 })
          .toBuffer({ resolveWithObject: true }))
      }
      // Beside the target and renamed, so a tile never loads half a JPEG.
      const tmp = `${thumbPath}.${process.pid}.tmp`
      await fs.promises.writeFile(tmp, data)
      await fs.promises.rename(tmp, thumbPath)
      return thumbPath
    } catch (e) {
      // EIO here is the drive reporting an unreadable sector - worth a trace.
      console.error('[thumb] could not make thumbnail', fullPath, (e as NodeJS.ErrnoException).code ?? String(e))
      return null
    }
  }

  if (lowerExt === '.heic') {
    // Decoded on a worker thread - see heicWorker.ts for why never here.
    const thumbPath = thumbKeyFor(fullPath, volumeId).scoped
    return (await heicToJpeg(fullPath, thumbPath, { size: THUMB_SIZE, quality: 80 })) ? thumbPath : null
  }

  if (videoExts.includes(lowerExt) || audioExts.includes(lowerExt)) {
    return generateVideoThumb(fullPath, volumeId, audioExts.includes(lowerExt))
  }

  return null
}

/**
 * One video frame, already scaled and cropped, straight out of ffmpeg.
 *
 * This replaced a three-process pipeline: ffmpeg wrote a FULL-RESOLUTION PNG to
 * a temp file, ffprobe was spawned purely to read the rotation angle, and sharp
 * then read that PNG back off disk to resize it. Measured on disposable 1080p
 * and 4K fixtures (scratch/thumbbench.js): 535ms mean per file versus 303ms for
 * this, and the 4K case 971ms versus 521ms - while also no longer writing a
 * 0.3-1.2MB temp PNG per thumbnail.
 *
 * Rotation is ffmpeg's own job: it applies a stream's display matrix by default
 * (verified on a real `-display_rotation 90` fixture - a 1920x1080 source scales
 * to 300x533 portrait, and -noautorotate gives 300x169), and it does so BEFORE
 * the filter chain, so the crop is taken from the upright frame. That is what
 * the ffprobe call and sharp's rotate() were compensating for.
 *
 * scale(force_original_aspect_ratio=increase) makes the short side THUMB_SIZE and
 * keeps the frame's own shape; the crop only trims a strip longer than 3:1, the
 * same rule thumbShape() applies to photos.
 *
 * Written to a temp file and renamed, never straight to the cache key: the
 * renderer serves thumbnails off disk through the media: protocol, and a
 * half-written JPEG at the final path would be served as a broken image.
 */
/**
 * ffmpeg runs started from a worker thread (see ffmpegWorker.ts), so process
 * creation never blocks the main thread. null means the worker is unavailable
 * and the caller spawns here instead, as it always did.
 */
let ffmpegWorker: Worker | null = null
let ffmpegWorkerBroken = false
let ffmpegNextId = 1
const ffmpegPending = new Map<number, (ok: boolean) => void>()
function runFfmpegOffMain(args: string[], outPath: string, timeoutMs: number): Promise<boolean> | null {
  if (ffmpegWorkerBroken) return null
  if (!ffmpegWorker) {
    try {
      const w = new Worker(join(__dirname, 'ffmpegWorker.js'), { workerData: { ffmpegPath: ffmpegExe } })
      w.on('message', (m: { id: number; ok: boolean }) => {
        const settle = ffmpegPending.get(m.id)
        ffmpegPending.delete(m.id)
        settle?.(m.ok)
      })
      const fail = (): void => {
        ffmpegWorkerBroken = true
        ffmpegWorker = null
        for (const settle of ffmpegPending.values()) settle(false)
        ffmpegPending.clear()
      }
      w.on('error', fail)
      w.on('exit', fail)
      w.unref()
      ffmpegWorker = w
    } catch {
      ffmpegWorkerBroken = true
      return null
    }
  }
  const id = ffmpegNextId++
  const worker = ffmpegWorker
  return new Promise((settle) => {
    ffmpegPending.set(id, settle)
    worker.postMessage({ id, args, outPath, timeoutMs })
  })
}

function extractScaledFrame(
  fullPath: string,
  /** null: no seek - embedded cover art is dropped by any input seek, even to 0. */
  seekSecs: number | string | null,
  outPath: string,
  size: number
): Promise<boolean> {
  return new Promise((resolve) => {
    const args = [
      // One decoder thread. Several of these run at once by design, and
      // letting each fan out across every core is how thumbnailing starves the
      // renderer. It has to come before -i: ffmpeg options apply to the next
      // file named, so the -threads 1 below only ever limited the JPEG
      // encoder, and every 4K HEVC decode still started a thread per core.
      // Measured, six 4K HEVC clips at once: 3.5s -> 1.7s wall, same bytes out.
      '-threads',
      '1',
      // Before -i: ffmpeg seeks by keyframe without decoding the frames it
      // skips. After -i it would decode from zero every time.
      ...(seekSecs === null ? [] : ['-ss', seekSecs.toString()]),
      '-i',
      fullPath,
      '-vframes',
      '1',
      '-vf',
      // Short side `size`, the frame's own shape kept (see thumbShape.ts),
      // and anything wider than 3:1 centre-cropped to it.
      `scale=${size}:${size}:force_original_aspect_ratio=increase:force_divisible_by=2,crop='min(iw,${size * THUMB_MAX_ASPECT})':'min(ih,${size * THUMB_MAX_ASPECT})'`,
      '-f',
      'image2',
      '-vcodec',
      'mjpeg',
      '-q:v',
      '4',
      // And one encoder thread.
      '-threads',
      '1',
      '-y',
      outPath
    ]
    const offMain = runFfmpegOffMain(args, outPath, 15000)
    if (offMain) return void offMain.then(resolve)
    const ff = cp.spawn(ffmpegExe, args)
    // Drained but not accumulated: a stalled ffmpeg whose stderr nobody reads
    // blocks on a full pipe, and buffering it was only ever feeding a
    // per-thumbnail debug log.
    ff.stderr.resume()

    let settled = false
    const done = (ok: boolean): void => {
      if (settled) return
      settled = true
      clearTimeout(killTimer)
      resolve(ok)
    }
    const killTimer = setTimeout(() => {
      try {
        ff.kill()
      } catch {
        /* already gone */
      }
      done(false)
    }, 15000)

    ff.on('error', () => done(false))
    ff.on('close', () => {
      let ok = false
      try {
        ok = fs.existsSync(outPath) && fs.statSync(outPath).size > 0
      } catch {
        ok = false
      }
      done(ok)
    })
  })
}

async function generateVideoThumb(
  fullPath: string,
  volumeId?: string | null,
  /** Music: the "frame" is embedded cover art, a single picture at 0s. */
  audio = false
): Promise<string | null> {
  const thumbPath = thumbKeyFor(fullPath, volumeId).scoped
  const hash = makeHash(fullPath)
  const cached = existingThumb(fullPath, volumeId)
  if (cached) return cached

  const osTmp = app.getPath('temp') || require('os').tmpdir()
  const tempOut = join(osTmp, `df_raw_${hash}_${Date.now()}.jpg`)

  try {
    // 0.2s rather than 0: the very first frame of phone video is often black or
    // a partial keyframe. Falling back to 0 covers clips shorter than that and
    // containers whose timestamps do not start at zero.
    // Music has its cover art or nothing at all: one try, so a library of
    // songs without art costs one ffmpeg run each, not two.
    let ok = await extractScaledFrame(fullPath, audio ? null : 0.2, tempOut, THUMB_SIZE)
    if (!ok && !audio) ok = await extractScaledFrame(fullPath, 0, tempOut, THUMB_SIZE)

    if (!ok) {
      // A song without cover art is normal, not a failure worth a log line.
      if (!audio) console.warn(`[DIAG:FRAME_EXTRACT_FAILED] for: "${fullPath}"`)
      return null
    }

    // Rename onto the cache key only once the file is complete and valid.
    fs.renameSync(tempOut, thumbPath)
    return fs.existsSync(thumbPath) && fs.statSync(thumbPath).size > 0 ? thumbPath : null
  } catch (err) {
    console.error(`[DIAG:VIDEO_THUMB_FAILED] for: "${fullPath}"`, err)
    return null
  } finally {
    if (fs.existsSync(tempOut)) {
      try {
        fs.unlinkSync(tempOut)
      } catch {
        /* temp file */
      }
    }
  }
}

/** Hard ceiling on attempts before a file is left alone. Transient causes (a
 *  drive asleep, a locked file, a momentary decoder failure) get retried;
 *  something genuinely undecodable stops consuming generation slots. */
export const MAX_THUMB_ATTEMPTS = 3

/**
 * The file as it is now, so a changed file earns fresh attempts.
 *
 * Asynchronous: this stats the ORIGINAL, on whatever drive it lives on, and it
 * runs for every exhausted tile in every viewport request. A statSync here
 * held the main thread for as long as a sleeping external disk took to spin up.
 */
async function thumbFailSignature(filePath: string): Promise<string | null> {
  try {
    const st = await fs.promises.stat(filePath)
    return `${st.size}:${Math.round(st.mtimeMs)}`
  } catch {
    return null
  }
}

/**
 * Whether a thumbnail for this file is already on disk.
 *
 * Asked BEFORE generation so a warm display can be told apart from a cold
 * decode in the timings - generateThumbForFile returns an existing file and a
 * freshly made one identically, which is right for the caller but useless for
 * measuring. Reads nothing but the directory entry.
 */
export function thumbCacheHit(fullPath: string, volumeId?: string | null): boolean {
  try {
    return existingThumb(fullPath, volumeId) !== null
  } catch {
    return false
  }
}

export function updateThumb(filePath: string, thumbPath: string, volumeId: string | null): void {
  // Success clears the failure history: whatever was wrong no longer is.
  db.prepare(UPDATE_THUMB_SQL).run(thumbPath, filePath, volumeId, volumeId)
}

/**
 * Records that a thumbnail could not be produced for this file.
 *
 * Counts attempts rather than writing a verdict, and stores the file as it was
 * so that replacing or repairing the file starts the count again. Nothing is
 * written into the `thumb` column itself - an older build wrote a NO_FILE
 * sentinel into that path column, which the renderer then tried to load and
 * the backfill treated as done, so those rows could never recover.
 */
export async function recordThumbFailure(filePath: string, volumeId: string | null): Promise<boolean> {
  const sig = await thumbFailSignature(filePath)
  db.prepare(RECORD_THUMB_FAILURE_SQL).run(sig, sig, filePath, volumeId, volumeId)
  // Whether the file is there at all, which the caller reports differently.
  return sig !== null
}

/**
 * Of these paths, the ones that have exhausted their attempts and have not
 * changed since, each with whether the file is there at all. Callers skip them
 * so the generation slots go to work that can actually succeed.
 */
export async function exhaustedThumbPaths(paths: string[]): Promise<Map<string, boolean>> {
  const out = new Map<string, boolean>()
  if (paths.length === 0) return out
  // Chunked: SQLite has a bound-parameter limit and a viewport request can
  // carry hundreds of paths.
  const CHUNK = 400
  const rows: { path: string; volume_id: string | null; thumb_fail_sig: string | null }[] = []
  for (let i = 0; i < paths.length; i += CHUNK) {
    const slice = paths.slice(i, i + CHUNK)
    const ph = slice.map(() => "?").join(",")
    rows.push(
      ...(db
        .prepare(
          `SELECT path, volume_id, thumb_fail_sig FROM files
           WHERE path IN (${ph}) AND IFNULL(thumb_fail_count, 0) >= ?`
        )
        .all(...slice, MAX_THUMB_ATTEMPTS) as typeof rows)
    )
  }
  await Promise.all(
    rows.map(async (r) => {
      // Another volume's row at the same path says nothing about this file.
      const mounted = getCachedVolumeId(r.path.slice(0, 2))
      if (mounted && r.volume_id && r.volume_id !== mounted) return
      // Only still exhausted if the file is as it was when it failed.
      const sig = await thumbFailSignature(r.path)
      if (r.thumb_fail_sig === sig) out.set(r.path, sig !== null)
    })
  )
  return out
}

const EXIF_EXTS = new Set([
  '.jpg',
  '.jpeg',
  '.heic',
  '.raw',
  '.cr2',
  '.nef',
  '.png',
  '.webp',
  // Every video container: capture date and GPS come from ffprobe for all of them.
  ...videoExts
])

// Scoped to (path, volume_id): the file actually read from disk belongs to
// whichever volume is mounted right now, and a bare path WHERE would write
// its EXIF onto every row at a colliding path, including another volume's
// that is not even connected.
// A position the owner corrected is never overwritten here (locationFix.ts).
const updateExifStmt = db.prepare(UPDATE_EXIF_SQL)

// No capture metadata: the file's creation time, when it is earlier than the
// mtime the scan wrote (captureTime.fsEarliest). Only over an mtime date.
const updateBirthtimeStmt = db.prepare(
  `UPDATE files SET date=?, year=?, month=?, date_source='birthtime' WHERE path=? AND volume_id IS ? AND date_source='mtime'`
)

// A file with GPS but no capture date must keep whatever date it already has
// (the filesystem mtime from the scan pass). Writing new Date() here stamped it
// with "today", which is why a large share of the library collapsed into the
// current month and sorted above genuinely recent photos.
const updateGpsOnlyStmt = db.prepare(UPDATE_GPS_ONLY_SQL)

// Overwrites a stored position: only for rows being repaired (see below).
const repairGpsStmt = db.prepare(REPAIR_GPS_SQL)

// exif_checked: 0 = never read, 1 = read before the hemisphere fix (a photo's
// stored position may be mirrored), 2 = read with the GPS reference tags,
// 3 = re-read for its date provenance (below).
const markExifCheckedStmt = db.prepare('UPDATE files SET exif_checked = 2 WHERE path = ? AND volume_id IS ?')
const markRelabelledStmt = db.prepare('UPDATE files SET exif_checked = 3 WHERE path = ? AND volume_id IS ?')

// The date_source migration could only label from stored columns: a capture
// time EQUAL to the file's mtime (a photo never copied or edited) looked like
// "no metadata" and was labelled mtime. On a real catalogue sample, 103 of 300
// such photos had a camera time - and Events never suggests an mtime date.
// Those rows are read once more, for provenance only.
const relabelStmt = db.prepare(
  `UPDATE files SET date=?, year=?, month=?, date_source=?, date_offset_min=? WHERE path=? AND volume_id IS ? AND date_source='mtime'`
)

// Videos dated by a transfer or export instead of their recording (see
// captureTime.videoCaptureTime): the stored quicktime date is later than the
// file's own mtime, which no recording can be. Read once more and marked 4,
// so a file the re-read cannot improve is not selected again.
// ponytail: only catches dates AFTER mtime; a transcode whose mtime was also
// reset still has the export date until its file changes or is re-scanned.
const REDATE_SQL = `(exif_checked IN (1, 2, 3) AND date_source = 'quicktime' AND mtime IS NOT NULL
                     AND CAST(strftime('%s', date) AS INTEGER) * 1000 > mtime + 3600000)`
const redateStmt = db.prepare(
  `UPDATE files SET date=?, year=?, month=?, date_source=?, date_offset_min=? WHERE path=? AND volume_id IS ? AND date_source='quicktime'`
)
const markRedatedStmt = db.prepare(
  'UPDATE files SET exif_checked = 4 WHERE path = ? AND volume_id IS ?'
)

/** Extensions read with exifr; their positions needed the hemisphere fix. */
const VIDEO_EXIF_EXTS = new Set(videoExts)

let exifBackfillRunning = false

/**
 * Reads the real capture date (and GPS) for indexed files that have never been
 * checked, and corrects the placeholder date the scan pass wrote.
 *
 * The scan pass only records filesystem mtime, which is the *copy* time for
 * anything transferred off a phone or camera - that is what collapsed a large
 * share of the library into the current month. This replaces it with
 * DateTimeOriginal / a video's capture time where the file actually has one,
 * and leaves the mtime in place where it doesn't (never "today", never 1970).
 * `exif_checked` makes the pass resumable, so a relaunch continues instead of
 * re-parsing the whole library.
 */
export async function enrichExifBackfill(
  shouldStop?: () => boolean,
  /** Resolves when nothing the user is looking at needs the drive. Metadata
   *  is never more urgent than a visible thumbnail. */
  whenIdle?: () => Promise<void>,
  /** Only this volume's files - the drive actually connected. Unscoped, the
   *  pass also walked every unplugged drive's rows. */
  volumeId?: string
): Promise<number> {
  if (exifBackfillRunning) return 0
  exifBackfillRunning = true
  try {
    const extList = [...EXIF_EXTS]
    const placeholders = extList.map(() => '?').join(',')
    const videoList = [...VIDEO_EXIF_EXTS]
    // Never-read files, plus photos whose position was stored before the
    // hemisphere fix (exif_checked = 1 with coordinates). Those are re-read
    // once for their position only; videos were always read with a signed
    // ISO 6709 string and are not affected.
    const pending = db
      .prepare(
        `SELECT path, ext, volume_id, exif_checked, date_source FROM files
         WHERE trashed_at IS NULL AND ext IN (${placeholders})
           AND (exif_checked = 0
                OR (exif_checked = 1 AND lat IS NOT NULL AND ext NOT IN (${videoList.map(() => '?').join(',')}))
                OR (exif_checked IN (1, 2) AND date_source = 'mtime')
                OR ${REDATE_SQL})
           ${volumeId ? 'AND volume_id = ?' : ''}
         ORDER BY date DESC`
      )
      .all(...extList, ...videoList, ...(volumeId ? [volumeId] : [])) as {
      path: string
      ext: string
      volume_id: string | null
      exif_checked: number
      date_source: string | null
    }[]

    const total = pending.length
    if (total === 0) return 0
    console.log(`[exif:backfill:start] ${total} files need a capture-date check`)

    let checked = 0
    let corrected = 0
    // Bounded like the thumbnail backfill: exifr and ffprobe both compete with
    // the renderer for CPU, and browsing has to stay responsive while this runs.
    const CONCURRENCY = 2
    let cursor = 0

    async function worker(): Promise<void> {
      while (cursor < pending.length) {
        if (shouldStop?.()) return
        await whenIdle?.()
        if (shouldStop?.()) return
        const { path: fullPath, ext, volume_id: rowVolumeId, exif_checked: wasChecked, date_source: rowSource } = pending[cursor++]
        const relabel = wasChecked > 0 && rowSource === 'mtime'
        const redate = wasChecked > 0 && wasChecked < 4 && rowSource === 'quicktime'
        const lowerExt = ext.toLowerCase()
        // A file that cannot be reached right now (drive unplugged, path on a
        // letter the volume no longer has) is left unchecked for a later pass.
        // It used to be marked checked like a file with no metadata, so a
        // drive that was offline during one pass lost its dates and GPS for good.
        if (isEjectBlocked(fullPath) || !(await fs.promises.access(fullPath).then(() => true, () => false))) {
          checked++
          continue
        }
        try {
          let date: Date | null = null
          let lat: number | null = null
          let lng: number | null = null
          let offsetMin: number | null = null
          let source: DateSource = 'quicktime'

          if (VIDEO_EXIF_EXTS.has(lowerExt)) {
            const st = await fs.promises.stat(fullPath)
            const meta = await getMovMetadata(fullPath, st.mtimeMs)
            if (meta) ({ date, offsetMin, lat, lng } = meta)
            if (redate) {
              // No capture time survives the checks: the filesystem's own
              // earliest date, as for a video that never had one.
              const fsDate = isUsableCaptureDate(date)
                ? null
                : fsEarliest(st.mtimeMs, st.birthtimeMs)
              const d = fsDate ? new Date(fsDate.ms) : (date as Date)
              redateStmt.run(
                d.toISOString(),
                d.getFullYear().toString(),
                d.toLocaleString('default', { month: 'long' }),
                fsDate?.source ?? 'quicktime',
                fsDate ? null : offsetMin,
                fullPath,
                rowVolumeId
              )
              markRedatedStmt.run(fullPath, rowVolumeId)
              corrected++
              checked++
              continue
            }
          } else {
            ;({ date, offsetMin, lat, lng } = await readPhotoMeta(fullPath))
            source = offsetMin !== null ? 'exif-offset' : 'exif'
          }

          if (wasChecked === 1 && lat !== null && lng !== null) {
            // Repair: the date was already corrected on the first read; only
            // the position can be wrong, so only the position is rewritten.
            repairGpsStmt.run(lat, lng, fullPath, rowVolumeId)
          }
          if (relabel) {
            // Provenance only: the stored date already is this time (it equals
            // mtime), unless the photo records its time zone.
            if (isUsableCaptureDate(date)) {
              const d = date as Date
              relabelStmt.run(d.toISOString(), d.getFullYear().toString(), d.toLocaleString('default', { month: 'long' }), source, offsetMin, fullPath, rowVolumeId)
              corrected++
            }
          } else if (wasChecked === 1) {
            /* position-only repair, done above */
          } else if (isUsableCaptureDate(date)) {
            const d = date as Date
            updateExifStmt.run(
              d.toISOString(),
              d.getFullYear().toString(),
              d.toLocaleString('default', { month: 'long' }),
              lat,
              lng,
              source,
              offsetMin,
              fullPath,
              rowVolumeId
            )
            corrected++
          } else {
            if (lat !== null) updateGpsOnlyStmt.run(lat, lng, fullPath, rowVolumeId)
            const st = await fs.promises.stat(fullPath)
            const fsDate = fsEarliest(st.mtimeMs, st.birthtimeMs)
            const d = new Date(fsDate.ms)
            if (fsDate.source === 'birthtime' && isUsableCaptureDate(d)) {
              updateBirthtimeStmt.run(d.toISOString(), d.getFullYear().toString(), d.toLocaleString('default', { month: 'long' }), fullPath, rowVolumeId)
            }
          }
        } catch {
          /* unreadable, or simply has no metadata - the mtime date stands */
        }
        // Marked either way, so a file that genuinely has no EXIF is not
        // re-parsed on every launch for the rest of the library's life.
        if (redate) markRedatedStmt.run(fullPath, rowVolumeId)
        else if (relabel) markRelabelledStmt.run(fullPath, rowVolumeId)
        else markExifCheckedStmt.run(fullPath, rowVolumeId)

        checked++
        if (checked % 500 === 0) {
          console.log(`[exif:backfill] ${checked}/${total} checked, ${corrected} dates corrected`)
        }
        await new Promise((r) => setImmediate(r))
      }
    }

    await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()))
    console.log(`[exif:backfill:complete] ${checked} checked, ${corrected} capture dates corrected`)
    return corrected
  } finally {
    exifBackfillRunning = false
  }
}


export function resolveMediaFile(filePath: string): { path: string; relinked: boolean; exists: boolean } {
  if (!filePath) return { path: filePath, relinked: false, exists: false }

  // 1. Direct stat check
  if (fs.existsSync(filePath)) {
    return { path: filePath, relinked: false, exists: true }
  }

  console.warn(`[PathResilience] File not found at target path: "${filePath}". Searching index for moved/renamed file...`)

  const targetName = basename(filePath)
  // The specific row this call is about, so a relink below touches exactly
  // this one - never every row a bare `path = filePath` WHERE would match if
  // another volume happens to have had the same relative path.
  const missingRow = db.prepare('SELECT * FROM files WHERE path = ?').get(filePath) as ScannedFile | undefined
  const missingVolumeId = missingRow?.volume_id ?? null
  const relinkStmt = db.prepare('UPDATE files SET path = ?, name = ? WHERE path = ? AND volume_id IS ?')

  // 2. Search database for files matching exact filename or path
  const candidates = db
    .prepare('SELECT * FROM files WHERE name = ? OR path = ?')
    .all(targetName, filePath) as ScannedFile[]

  // Check if any candidate's path exists on disk right now
  for (const candidate of candidates) {
    if (fs.existsSync(candidate.path)) {
      console.log(`[PathResilience] Found moved file at indexed path: "${candidate.path}"`)
      relinkStmt.run(candidate.path, basename(candidate.path), filePath, missingVolumeId)
      repointPath(filePath, candidate.path, missingVolumeId)
      return { path: candidate.path, relinked: true, exists: true }
    }
  }

  // 3. Search sibling directories of the old parent folder (e.g. if parent folder was renamed or moved)
  const dirPath = dirname(filePath)
  const parentDirPath = dirname(dirPath)

  if (fs.existsSync(parentDirPath)) {
    try {
      const subdirs = fs.readdirSync(parentDirPath, { withFileTypes: true })
      for (const sub of subdirs) {
        if (sub.isDirectory()) {
          const candidatePath = join(parentDirPath, sub.name, targetName)
          if (fs.existsSync(candidatePath)) {
            console.log(`[PathResilience] Located moved file in renamed parent folder: "${candidatePath}"`)
            relinkStmt.run(candidatePath, targetName, filePath, missingVolumeId)
            repointPath(filePath, candidatePath, missingVolumeId)
            return { path: candidatePath, relinked: true, exists: true }
          }
        }
      }
    } catch {}
  }

  return { path: filePath, relinked: false, exists: false }
}

/**
 * Deletes a row's thumbnail file - unless another row still shows it.
 *
 * A copy made by Transfer starts with the original's thumbnail (see
 * recordCopiedFile), so two rows name one file. Deleting it with either row
 * took the other's picture too: remove or re-thumbnail a copy and the
 * original's tile went to a 404, then streamed its full-size original instead.
 * Call it with the row that is going away (or getting a new thumbnail); any
 * other row with the same thumbnail keeps the file.
 */
export function dropThumb(thumb: string | null | undefined, ownerPath: string): void {
  if (!thumb) return
  if (db.prepare('SELECT 1 FROM files WHERE thumb = ? AND path != ? LIMIT 1').get(thumb, ownerPath)) return
  try {
    fs.unlinkSync(thumb)
  } catch {
    /* already gone */
  }
}

/** `volumeId` disambiguates a colliding path the same way toggleFavourite does. */
export function removeFileRecord(filePath: string, volumeId?: string | null): void {
  // Matches the live volume's own row OR a still-legacy one at this path -
  // never a different, already-identified volume's row. A confirmed-gone
  // file might not have been backfilled with an identity yet (only a scan
  // walk does that), and an exact-only match would silently leave that row
  // behind forever as a ghost, believing nothing needed deleting.
  const row = (
    volumeId !== undefined
      ? db
          .prepare(
            'SELECT thumb FROM files WHERE path = ? AND (volume_id IS ? OR volume_id IS NULL) ORDER BY (volume_id IS NULL) LIMIT 1'
          )
          .get(filePath, volumeId)
      : db.prepare('SELECT thumb FROM files WHERE path = ?').get(filePath)
  ) as { thumb: string | null } | undefined
  dropThumb(row?.thumb, filePath)
  if (volumeId !== undefined) {
    db.prepare('DELETE FROM files WHERE path = ? AND (volume_id IS ? OR volume_id IS NULL)').run(filePath, volumeId)
  } else {
    db.prepare('DELETE FROM files WHERE path = ?').run(filePath)
  }
}

// ─── RECONCILIATION (see reconcile.ts) ───────────────────────────────────────

interface FoundRow {
  path: string
  name: string
  ext: string
  size: number
  mtime: number
  ino: number | null
}

/**
 * Applies one progressive batch: additions, moves, metadata changes and the
 * folder mtimes that are safe to record. One transaction. Additions follow the
 * scan exactly (mtime date, no thumbnail - those are made for what is on
 * screen), and claim a legacy row at the same path rather than duplicating it.
 */
export function applyReconcileBatch(
  volumeId: string,
  drive: string,
  batch: { added: FoundRow[]; moved: { from: string; to: FoundRow }[]; changed: FoundRow[]; folders: [string, number, string[]][] }
): { added: number; moved: number; changed: number } {
  const backfill = db.prepare('UPDATE files SET volume_id = ? WHERE path = ? AND volume_id IS NULL')
  const insert = db.prepare(`
    INSERT INTO files (path, name, ext, size, date, year, month, lat, lng, drive, thumb, locked, hidden, mtime, ino, volume_id)
    SELECT ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, NULL, 0, 0, ?, ?, ?
    WHERE NOT EXISTS (SELECT 1 FROM files WHERE path = ? AND volume_id IS ?)
  `)
  const destTaken = db.prepare('SELECT favourited FROM files WHERE path = ? AND volume_id IS ?')
  const dropDest = db.prepare('DELETE FROM files WHERE path = ? AND volume_id IS ?')
  const relink = db.prepare(
    'UPDATE files SET path = ?, name = ?, ext = ?, drive = ?, size = ?, mtime = ?, ino = ? WHERE path = ? AND volume_id IS ?'
  )
  const thumbOf = db.prepare('SELECT thumb FROM files WHERE path = ? AND volume_id IS ?')
  const update = db.prepare(
    'UPDATE files SET size = ?, mtime = ?, ino = ?, thumb = NULL, thumb_fail_count = 0, thumb_fail_sig = NULL WHERE path = ? AND volume_id IS ?'
  )
  const snap = db.prepare('INSERT OR REPLACE INTO folder_snapshot (volume_id, path, mtime, children) VALUES (?, ?, ?, ?)')
  let added = 0
  let moved = 0
  let changed = 0
  const staleThumbs: [thumb: string, path: string][] = []
  db.transaction(() => {
    for (const f of batch.added) {
      const d = new Date(f.mtime)
      backfill.run(volumeId, f.path)
      added += insert.run(
        f.path, f.name, f.ext, f.size, d.toISOString(), d.getFullYear().toString(),
        d.toLocaleString('default', { month: 'long' }), drive, f.mtime, f.ino, volumeId, f.path, volumeId
      ).changes
    }
    for (const m of batch.moved) {
      // The watcher may already have recorded the new path as a new file. The
      // old row is the one with history (favourite, thumbnail, capture date),
      // so it wins and the fresh duplicate goes.
      const taken = destTaken.get(m.to.path, volumeId) as { favourited: number } | undefined
      if (taken && taken.favourited !== 1) dropDest.run(m.to.path, volumeId)
      else if (taken) {
        // Already favourited at its new path: that row is the keeper.
        dropDest.run(m.from, volumeId)
        continue
      }
      const r = relink.run(m.to.path, m.to.name, m.to.ext, drive, m.to.size, m.to.mtime, m.to.ino, m.from, volumeId)
      if (r.changes > 0) {
        repointPath(m.from, m.to.path, volumeId)
        moved++
      }
    }
    for (const f of batch.changed) {
      const t = thumbOf.get(f.path, volumeId) as { thumb: string | null } | undefined
      if (t?.thumb) staleThumbs.push([t.thumb, f.path])
      changed += update.run(f.size, f.mtime, f.ino, f.path, volumeId).changes
    }
    for (const [p, m, c] of batch.folders) snap.run(volumeId, p, m, JSON.stringify(c))
  })()
  // A changed file's old thumbnail shows the old content; it is regenerated
  // from the new content when its tile is next on screen.
  for (const [t, p] of staleThumbs) dropThumb(t, p)
  return { added, moved, changed }
}

/**
 * Applies the confirmed removals of a run that finished, together with the
 * folder mtimes that waited for them. Favourites are kept in favourite_paths
 * (untouched here), so a file that comes back is a favourite again.
 */
export function applyReconcileRemovals(
  volumeId: string,
  removed: string[],
  folders: [string, number, string[]][],
  goneFolders: string[]
): number {
  const thumbOf = db.prepare('SELECT thumb FROM files WHERE path = ? AND volume_id IS ?')
  const del = db.prepare('DELETE FROM files WHERE path = ? AND volume_id IS ?')
  const snap = db.prepare('INSERT OR REPLACE INTO folder_snapshot (volume_id, path, mtime, children) VALUES (?, ?, ?, ?)')
  const dropSnap = db.prepare("DELETE FROM folder_snapshot WHERE volume_id = ? AND (path = ? OR path LIKE ? ESCAPE '!')")
  const thumbs: [thumb: string, path: string][] = []
  let n = 0
  db.transaction(() => {
    for (const p of removed) {
      const t = thumbOf.get(p, volumeId) as { thumb: string | null } | undefined
      const r = del.run(p, volumeId)
      if (r.changes > 0 && t?.thumb) thumbs.push([t.thumb, p])
      n += r.changes
    }
    for (const [p, m, c] of folders) snap.run(volumeId, p, m, JSON.stringify(c))
    for (const g of goneFolders) {
      const like = g.replace(/[!%_]/g, (c) => '!' + c) + '\\%'
      dropSnap.run(volumeId, g, like)
    }
  })()
  for (const [t, p] of thumbs) dropThumb(t, p)
  return n
}

export async function updateFileInPlace(filePath: string, statInput?: fs.Stats): Promise<ScannedFile | null> {
  // The scan pass filters by extension, but this function is also the watcher's
  // entry point and used to index whatever changed - so ordinary desktop
  // activity filed .ts, .json, .db, settings.dat and extensionless files like
  // "Local State" into a media index, then queued each one for thumbnail
  // generation. Guarding here covers every caller at once.
  // Also excludes the app's own thumbnails, cache and temp frames. Indexing
  // those made every photo and video appear twice: once as itself, and once as
  // a tile of its own generated thumbnail.
  if (!isIndexableMediaFile(filePath)) return null

  let stat = statInput
  if (!stat) {
    try {
      if (!fs.existsSync(filePath)) {
        removeFileRecord(filePath, getCachedVolumeId(filePath.slice(0, 2)))
        return null
      }
      stat = fs.statSync(filePath)
    } catch {
      return null
    }
  }

  const ext = extname(filePath).toLowerCase()
  const drive = filePath.slice(0, 2).toUpperCase()
  // Whatever is currently live at this letter, verified by the watcher
  // actually seeing this file appear/change there just now - never inferred
  // from the letter alone for a row that already has a different identity.
  const volumeId = getCachedVolumeId(drive)

  // Prefers the row that already carries this exact identity; failing that,
  // a legacy row at the path with no recorded identity is the backfill
  // candidate. Never a row that already belongs to a DIFFERENT verified
  // volume - two devices can share a relative path, and this is exactly the
  // case identity now keeps apart (see the files-table migration note).
  const existing = db
    .prepare(
      `SELECT * FROM files WHERE path = ? AND (volume_id IS ? OR volume_id IS NULL)
       ORDER BY (volume_id IS NULL) LIMIT 1`
    )
    .get(filePath, volumeId) as ScannedFile | undefined

  // Same size and modification time on a row that already has its identity:
  // the content did not change, so there is nothing to record. The watcher is
  // told about attribute and last-access changes too, and Windows updates last
  // access when a file is READ - so generating a thumbnail used to come back
  // here as a "change" that deleted the thumbnail it had just made,
  // regenerated it outside the bounded pump, overwrote an EXIF-corrected
  // capture date with mtime, and made the gallery re-read itself. Browsing
  // was feeding itself work.
  if (existing && existing.volume_id && isSameFileVersion(existing, stat)) return null

  // Invalidate old thumb if exists
  dropThumb(existing?.thumb, filePath)

  let newThumb: string | null = null
  try {
    newThumb = await generateThumbForFile(filePath, ext, volumeId)
  } catch (e) {
    console.error(`[updateFileInPlace] Thumb generation failed for ${filePath}:`, e)
  }

  const mtimeMs = Math.round(stat.mtimeMs)
  const date = new Date(stat.mtime)
  const year = date.getFullYear().toString()
  const month = date.toLocaleString('default', { month: 'long' })

  if (existing) {
    // Scoped to the exact row resolved above, by its own (possibly still
    // legacy-null) identity - never a bare path WHERE, which would touch
    // every row at a colliding path instead of only this one.
    db.prepare(`
      UPDATE files
      SET size = ?, date = ?, year = ?, month = ?, thumb = ?, mtime = ?, ino = ?,
          date_source = 'mtime', date_offset_min = NULL,
          volume_id = COALESCE(volume_id, ?)
      WHERE path = ? AND volume_id IS ?
    `).run(
      stat.size,
      date.toISOString(),
      year,
      month,
      newThumb,
      mtimeMs,
      stat.ino ? Number(stat.ino) : null,
      volumeId,
      filePath,
      existing.volume_id ?? null
    )
  } else {
    db.prepare(`
      INSERT OR REPLACE INTO files (path, name, ext, size, date, year, month, lat, lng, drive, thumb, locked, hidden, mtime, ino, volume_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?)
    `).run(filePath, basename(filePath), ext, stat.size, date.toISOString(), year, month, null, null, drive, newThumb, mtimeMs, stat.ino ? Number(stat.ino) : null, volumeId)
  }

  const updated = db
    .prepare('SELECT * FROM files WHERE path = ? AND (volume_id IS ? OR volume_id IS NULL) ORDER BY (volume_id IS NULL) LIMIT 1')
    .get(filePath, volumeId) as ScannedFile | undefined
  return updated || null
}

/**
 * Records a file that was just copied into `destDrive`, carrying the source
 * row's capture date and GPS across when we already know them.
 *
 * A copy resets the filesystem mtime to "now", so an unknown source would
 * otherwise land the new file in today's group. `exif_checked = 0` leaves it
 * queued for the capture-date backfill, which reads the real date out of the
 * file itself.
 */
export function recordCopiedFile(srcPath: string, destPath: string, destDrive: string): void {
  const row = db.prepare('SELECT * FROM files WHERE path = ?').get(srcPath) as ScannedFile | undefined
  const stat = fs.statSync(destPath)
  const fallback = new Date(stat.mtime)
  const date = row?.date ?? fallback.toISOString()
  const year = row?.year ?? fallback.getFullYear().toString()
  const month = row?.month ?? fallback.toLocaleString('default', { month: 'long' })

  db.prepare(
    `INSERT OR REPLACE INTO files
       (path, name, ext, size, date, year, month, lat, lng, drive, thumb, favourited, locked, hidden, vault_path, trashed_at, mtime, exif_checked, volume_id, date_source, date_offset_min)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, NULL, NULL, ?, ?, ?, ?, ?)`
  ).run(
    destPath,
    basename(destPath),
    extname(destPath).toLowerCase(),
    stat.size,
    date,
    year,
    month,
    row?.lat ?? null,
    row?.lng ?? null,
    destDrive,
    row?.thumb ?? null,
    Math.round(stat.mtimeMs),
    row ? 1 : 0,
    getCachedVolumeId(destDrive),
    // The carried date keeps its provenance; a fresh one is the copy's mtime.
    row ? (row.date_source ?? 'mtime') : 'mtime',
    row?.date_offset_min ?? null
  )
}

/** Moves an existing row to its new path, or indexes the file if it was untracked. */
export function recordMovedFile(srcPath: string, destPath: string, destDrive: string): void {
  const exists = db.prepare('SELECT 1 FROM files WHERE path = ?').get(srcPath)
  if (exists) {
    db.prepare('UPDATE files SET path = ?, name = ?, drive = ?, volume_id = ? WHERE path = ?').run(
      destPath,
      basename(destPath),
      destDrive,
      getCachedVolumeId(destDrive),
      srcPath
    )
    repointPath(srcPath, destPath)
    return
  }
  recordCopiedFile(srcPath, destPath, destDrive)
}

/**
 * Removes index rows for assets DiskFrame generated itself.
 *
 * Deliberately deletes ROWS ONLY. removeFileRecord() unlinks the thumbnail file
 * it finds in the row, and here the row's own path IS a thumbnail that some
 * other row still depends on - using it would delete the thumbnails of the very
 * media we are trying to fix. Nothing on disk is touched.
 *
 * Idempotent, so it can run on every launch as a migration.
 */
export function purgeGeneratedAssetRows(): { removed: number; scanned: number } {
  const candidates = db
    .prepare('SELECT id, path FROM files')
    .all() as { id: number; path: string }[]
  // Two classes of wrongly-indexed row: the app's own generated output, and
  // anything that was never media to begin with (.log/.db/.tmp and
  // extensionless files the old unfiltered watcher swept in).
  // hasMediaExtension, not isIndexableUserMedia: a .ts/.mts row is a
  // transport stream that passed the content check when it was indexed.
  const doomed = candidates.filter((r) => !hasMediaExtension(r.path) || isGeneratedAsset(r.path))
  if (doomed.length === 0) return { removed: 0, scanned: candidates.length }

  const del = db.prepare('DELETE FROM files WHERE id = ?')
  const tx = db.transaction((rows: { id: number }[]) => {
    for (const r of rows) del.run(r.id)
  })
  tx(doomed)
  console.log(
    `[purge] removed ${doomed.length} wrongly-indexed rows (generated assets + non-media); files on disk untouched`
  )
  return { removed: doomed.length, scanned: candidates.length }
}

// ─── PAGINATED LIBRARY READS ─────────────────────────────────────────────────
/** Hard ceiling on a single page, so a bad or hostile request cannot ask for
 *  the whole library in one call and undo the point of paginating. */
export const MAX_PAGE_SIZE = 500

/** Library reads on this (main) connection. The library worker serves these
 *  normally; this is its fallback, with the same once-per-version ordering. */
const mainReads = new LibraryReads(db as unknown as import('./libraryReads').ReadDb)

/** Main-thread fallback for the worker's volume listing (All Drives choices). */
export function getIndexedVolumes(): ReturnType<LibraryReads['volumes']> {
  return mainReads.volumes()
}

export function getLibrarySummary(
  q: LibraryQuery,
  anchor?: { path: string; volumeId: string | null } | null
): ReturnType<LibraryReads['summary']> & { anchorIndex?: number } {
  return db.transaction(() => {
    const s = mainReads.summary(q)
    return anchor ? { ...s, anchorIndex: mainReads.indexOf(q, anchor.path, anchor.volumeId) } : s
  })()
}

/**
 * A fingerprint of the catalogue's current contents: the database's own epoch,
 * moved only by changes to row membership or ordering (see EPOCH_SCHEMA_SQL).
 *
 * It exists so the renderer can tell that pages it holds were read against a
 * different set of rows - an OFFSET page read before a change and one read
 * after it could otherwise both stay resident and draw the same file twice. It
 * used to be PRAGMA data_version, which only moves for OTHER connections'
 * commits: right for the scan utility, blind to this process's own changes,
 * and unusable from the library worker, where every thumbnail write by this
 * process would have moved it (measured once: 16 versions in one walk of the
 * 40,960-row volume purely from thumbnails - a re-fetch storm).
 */
export function getCatalogueVersion(): string {
  return mainReads.version()
}

/** Main-thread fallback for the worker's folder view read. */
export function getFolderChildren(q: LibraryQuery): ReturnType<LibraryReads['folderChildren']> {
  return mainReads.folderChildren(q)
}

/** One page and the version it was read at, from the same snapshot. */
export function getLibraryPage(q: LibraryQuery, offset: number, limit: number): { rows: ScannedFile[]; version: string } {
  const bounded = Math.max(1, Math.min(Math.floor(limit) || 1, MAX_PAGE_SIZE))
  const from = Math.max(0, Math.floor(offset) || 0)
  return db.transaction(() => mainReads.page(q, from, bounded))() as unknown as { rows: ScannedFile[]; version: string }
}

export function getLibraryCount(q: LibraryQuery): number {
  const c = countSql(q)
  const row = db.prepare(c.sql).get(...(c.params as never[])) as { n: number }
  return row?.n ?? 0
}

export type { MapCluster }

export function getMapClusters(q: LibraryQuery, zoom: number): MapCluster[] {
  return mainReads.clusters(q, zoom)
}

/** Moves (or removes) the position of a map place's files. Catalogue only; null without a box. */
export function setPlaceLocation(q: LibraryQuery, to: LocationTarget): number | null {
  const s = setLocationSql(q, to)
  if (!s) return null
  return db.prepare(s.sql).run(...(s.params as never[])).changes
}

/** The stored position of one file, and whether the owner corrected it. */
export function getFileLocation(
  filePath: string,
  volumeId: string | null
): { lat: number | null; lng: number | null; corrected: boolean } | null {
  const row = db
    .prepare('SELECT lat, lng, loc_override FROM files WHERE path = ? AND volume_id IS ?')
    .get(filePath, volumeId) as { lat: number | null; lng: number | null; loc_override: number | null } | undefined
  return row ? { lat: row.lat, lng: row.lng, corrected: row.loc_override === 1 } : null
}

/**
 * Undoes a correction: the position the file itself carries, read again now.
 * Only for a row that was corrected, so the renderer cannot make DiskFrame
 * read an arbitrary file. False if the file cannot be read right now.
 */
export async function restoreFileLocation(filePath: string, volumeId: string | null): Promise<boolean> {
  const row = db
    .prepare('SELECT ext FROM files WHERE path = ? AND volume_id IS ? AND loc_override = 1')
    .get(filePath, volumeId) as { ext: string } | undefined
  if (!row) return false
  try {
    const meta = VIDEO_EXIF_EXTS.has(row.ext.toLowerCase())
      ? await getMovMetadata(filePath, null) // only the position is used here, not the date
      : await readPhotoMeta(filePath)
    db.prepare(RESTORE_LOCATION_SQL).run(meta?.lat ?? null, meta?.lng ?? null, filePath, volumeId)
    return true
  } catch {
    return false
  }
}

/** Drive key used for the diagnostic sample folder, kept apart from real drives. */
export const SAMPLE_DRIVE_KEY = 'SAMPLE:'

/**
 * Indexes one explicitly chosen folder, with a hard ceiling on how many files
 * are admitted. Nothing here touches a real drive, spawns a utility process or
 * starts a watcher - it is the smallest dataset that still exercises the grid,
 * the thumbnail path and the viewer.
 *
 * Rows live under their own drive key so the sample can be re-indexed or
 * cleared without disturbing the user's real index.
 */
export function indexSampleFolder(folder: string, maxFiles: number): { count: number; skipped: number } {
  db.prepare('DELETE FROM files WHERE drive = ?').run(SAMPLE_DRIVE_KEY)

  const insert = db.prepare(
    `INSERT OR IGNORE INTO files
       (path, name, ext, size, date, year, month, lat, lng, drive, thumb, locked, hidden, mtime, exif_checked)
     VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, NULL, 0, 0, ?, 1)`
  )

  const rows: Parameters<typeof insert.run>[] = []
  let skipped = 0
  // Iterative walk with an explicit stack and a depth cap: a deep or
  // symlink-looped tree must not become unbounded recursion here.
  const stack: { dir: string; depth: number }[] = [{ dir: folder, depth: 0 }]
  while (stack.length > 0 && rows.length < maxFiles) {
    const { dir, depth } = stack.pop()!
    if (depth > 6) continue
    let entries: fs.Dirent[] = []
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (rows.length >= maxFiles) break
      if (entry.isDirectory()) {
        if (!entry.name.startsWith('.')) stack.push({ dir: join(dir, entry.name), depth: depth + 1 })
        continue
      }
      if (!entry.isFile()) continue
      const fullPath = join(dir, entry.name)
      if (!isIndexableMediaFile(fullPath)) {
        skipped++
        continue
      }
      try {
        const stat = fs.statSync(fullPath)
        const date = new Date(stat.mtime)
        rows.push([
          fullPath,
          entry.name,
          extname(fullPath).toLowerCase(),
          stat.size,
          date.toISOString(),
          date.getFullYear().toString(),
          date.toLocaleString('default', { month: 'long' }),
          SAMPLE_DRIVE_KEY,
          Math.round(stat.mtimeMs)
        ])
      } catch {
        skipped++
      }
    }
  }

  const tx = db.transaction(() => {
    for (const r of rows) insert.run(...r)
  })
  tx()
  return { count: rows.length, skipped }
}

/**
 * Indexes ONE folder into the real library, bounded by file count and depth.
 *
 * This is the production path, not the diagnostic sample: records carry the
 * folder's actual drive letter and the volume id read from the mounted volume,
 * so they are identified by the disk they came from rather than by a letter
 * Windows happened to assign. Nothing outside `folder` is touched and no
 * existing record is modified - INSERT OR IGNORE leaves any row already
 * present exactly as it is, which keeps favourites, thumbs and EXIF intact.
 *
 * Thumbnails are deliberately NOT generated here. They are produced on demand
 * for what is actually on screen plus a buffer, so indexing a large folder
 * cannot turn into a long decode queue.
 */
let cancelIndexRequested = false
/** Asks an in-progress indexFolderBounded to stop at the next entry. */
export function cancelFolderIndex(): void {
  cancelIndexRequested = true
}

export interface FolderIndexResult {
  added: number
  /** Media files considered for indexing. */
  seen: number
  /** Directory entries visited, media or not. This is what bounds the walk. */
  visited: number
  skipped: number
  drive: string
  volumeId: string | null
  /** Why the walk stopped early, if it did. */
  stoppedBy: 'files' | 'entries' | 'cancelled' | null
  /** False when the walk stopped early, so callers never treat it as complete. */
  complete: boolean
}

/**
 * Indexes ONE folder into the real library, bounded by visited entries as well
 * as indexed files, and cancellable.
 *
 * This is the production path, not the diagnostic sample: records carry the
 * folder's actual drive letter and the volume id read from the mounted volume,
 * so they are identified by the disk they came from rather than by a letter
 * Windows happened to assign.
 *
 * Two separate bounds matter. A file cap alone does not bound the walk - a
 * folder of a million non-media files would be traversed in full while adding
 * nothing - so entries visited is capped too.
 *
 * Nothing is ever marked missing here. The walk may stop early, so anything
 * not visited is simply unknown; concluding otherwise would turn a truncated
 * walk into a claim that files were deleted. Only INSERT OR IGNORE is used, so
 * existing records keep their favourites, thumbnails and EXIF untouched.
 *
 * Thumbnails are deliberately NOT generated here - they are produced on demand
 * for what is on screen plus a small buffer.
 */
export async function indexFolderBounded(
  folder: string,
  maxFiles = 5000,
  maxEntries = 200000
): Promise<FolderIndexResult> {
  cancelIndexRequested = false
  const drive = folder.slice(0, 2).toUpperCase()
  const volumeId = await getVolumeId(drive)
  if (volumeId) {
    primeVolumeCache(drive, volumeId)
    reconcileDriveLetterForVolume(volumeId, drive)
  }

  // Identity is (volume_id, path), not path alone (see the migration note by
  // the files table), so a legacy row and a fresh insert for the volume this
  // walk is scanning are different keys and would never collide under ON
  // CONFLICT - and SQLite's unique index never treats two NULLs as equal, so
  // with volumeId unresolved (getVolumeId() can fail), a plain INSERT OR
  // IGNORE would stop deduping against an existing NULL-volume_id row and
  // duplicate it on every re-index instead. The backfill runs as its own
  // step first - claiming a legacy row at this exact path, verified by this
  // walk actually finding the file there - and the insert is conditioned on
  // an explicit existence check rather than relying on a constraint that no
  // longer covers the unresolved-identity case.
  const backfill = db.prepare(`UPDATE files SET volume_id = ? WHERE path = ? AND volume_id IS NULL`)
  const insert = volumeId
    ? db.prepare(
        `INSERT INTO files
           (path, name, ext, size, date, year, month, lat, lng, drive, thumb, locked, hidden, mtime, ino, volume_id, exif_checked)
         SELECT ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, NULL, 0, 0, ?, ?, ?, 0
         WHERE NOT EXISTS (SELECT 1 FROM files WHERE path = ? AND volume_id IS ?)`
      )
    : db.prepare(
        `INSERT INTO files
           (path, name, ext, size, date, year, month, lat, lng, drive, thumb, locked, hidden, mtime, ino, volume_id, exif_checked)
         SELECT ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, NULL, 0, 0, ?, ?, ?, 0
         WHERE NOT EXISTS (SELECT 1 FROM files WHERE path = ?)`
      )

  const rows: Parameters<typeof insert.run>[] = []
  let skipped = 0
  let seen = 0
  let visited = 0
  let stoppedBy: 'files' | 'entries' | 'cancelled' | null = null
  const stack: { dir: string; depth: number }[] = [{ dir: folder, depth: 0 }]

  outer: while (stack.length > 0) {
    const { dir, depth } = stack.pop()!
    if (depth > 8) continue
    let entries: fs.Dirent[] = []
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (cancelIndexRequested) {
        stoppedBy = 'cancelled'
        break outer
      }
      if (rows.length >= maxFiles) {
        stoppedBy = 'files'
        break outer
      }
      if (visited >= maxEntries) {
        stoppedBy = 'entries'
        break outer
      }
      visited++
      const fullPath = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (!entry.name.startsWith('.')) stack.push({ dir: fullPath, depth: depth + 1 })
        continue
      }
      if (!entry.isFile()) continue
      if (!isIndexableMediaFile(fullPath)) {
        skipped++
        continue
      }
      seen++
      try {
        const stat = fs.statSync(fullPath)
        const date = new Date(stat.mtime)
        rows.push([
          fullPath,
          entry.name,
          extname(fullPath).toLowerCase(),
          stat.size,
          date.toISOString(),
          date.getFullYear().toString(),
          date.toLocaleString('default', { month: 'long' }),
          drive,
          Math.round(stat.mtimeMs),
          stat.ino ? Number(stat.ino) : null,
          volumeId
        ])
      } catch {
        skipped++
      }
    }
  }

  // Whatever was gathered before stopping is still committed - a cancelled or
  // truncated run reports partial progress rather than discarding it.
  let added = 0
  db.transaction(() => {
    for (const r of rows) {
      if (volumeId) {
        backfill.run(volumeId, r[0])
        added += insert.run(...r, r[0], volumeId).changes
      } else {
        added += insert.run(...r, r[0]).changes
      }
    }
  })()
  cancelIndexRequested = false
  return { added, seen, visited, skipped, drive, volumeId, stoppedBy, complete: stoppedBy === null }
}

/** Whether this volume's index has a row for the path (uses idx_files_identity). */
export function isIndexedPath(filePath: string, volumeId: string | null): boolean {
  return !!db.prepare('SELECT 1 FROM files WHERE volume_id IS ? AND path = ?').get(volumeId, filePath)
}

export function getFileIno(filePath: string): number | null {
  const row = db.prepare('SELECT ino FROM files WHERE path = ?').get(filePath) as { ino: number | null } | undefined
  return row?.ino ?? null
}

export function relinkMovedFile(oldPath: string, newPath: string, stat: fs.Stats): ScannedFile | null {
  const existing = db.prepare('SELECT * FROM files WHERE path = ?').get(oldPath) as ScannedFile | undefined
  if (!existing) return null

  const mtimeMs = Math.round(stat.mtimeMs)
  const ext = extname(newPath).toLowerCase()
  const drive = newPath.slice(0, 2).toUpperCase()

  db.prepare(`
    UPDATE files
    SET path = ?, name = ?, ext = ?, drive = ?, size = ?, mtime = ?, ino = ?, volume_id = COALESCE(volume_id, ?)
    WHERE path = ? AND volume_id IS ?
  `).run(
    newPath,
    basename(newPath),
    ext,
    drive,
    stat.size,
    mtimeMs,
    stat.ino ? Number(stat.ino) : null,
    getCachedVolumeId(drive),
    oldPath,
    existing.volume_id ?? null
  )
  repointPath(oldPath, newPath, existing.volume_id ?? null)

  const updated = db
    .prepare('SELECT * FROM files WHERE path = ? AND (volume_id IS ? OR volume_id IS NULL) ORDER BY (volume_id IS NULL) LIMIT 1')
    .get(newPath, existing.volume_id ?? null) as ScannedFile | undefined
  return updated || null
}

export function getAllKnownDrives(): string[] {
  const rows = db.prepare("SELECT DISTINCT drive FROM files WHERE drive IS NOT NULL AND drive != ''").all() as {
    drive: string
  }[]
  return rows.map((r) => r.drive)
}

/**
 * The volume mounted at a letter, as `\\?\Volume{GUID}\`.
 *
 * Read from mountvol, which answers for every letter in ~50ms. This used to be
 * one PowerShell process per call - per letter, per drive poll, per open - and
 * those were most of the drive page's 4-8 second wait. The value is identical:
 * Win32_Volume has no VolumeSerialNumber property, so the old query always fell
 * through to DeviceID, which is this same GUID path. PowerShell remains only as
 * the fallback for a machine where mountvol cannot run at all.
 */
export async function getVolumeId(drivePath: string): Promise<string | null> {
  const letter = drivePath.slice(0, 2).toUpperCase()
  const volumes = await listMountedVolumes()
  if (volumes) return volumes.get(letter) ?? null
  return getVolumeIdPowerShell(letter)
}

function getVolumeIdPowerShell(letter: string): Promise<string | null> {
  return new Promise((resolve) => {
    const cmd = `powershell -NoProfile -Command "Get-CimInstance Win32_Volume | Where-Object { $_.DriveLetter -eq '${letter}' } | Select-Object DeviceID, VolumeSerialNumber, Label | ConvertTo-Json"`
    cp.exec(cmd, (err, stdout) => {
      if (err || !stdout) return resolve(null)
      try {
        const parsed = JSON.parse(stdout)
        const item = Array.isArray(parsed) ? parsed[0] : parsed
        if (item) {
          const serial = item.VolumeSerialNumber ? String(item.VolumeSerialNumber).trim() : ''
          const deviceId = item.DeviceID ? String(item.DeviceID).trim() : ''
          const volId = serial || deviceId || `${letter}_VOLUME`
          return resolve(volId)
        }
        resolve(null)
      } catch {
        resolve(null)
      }
    })
  })
}

export function saveVolumeDrive(volumeId: string, driveLetter: string, label: string = ''): void {
  db.prepare(`
    INSERT OR REPLACE INTO volume_drives (volume_id, drive_letter, label, last_seen)
    VALUES (?, ?, ?, ?)
  `).run(volumeId, driveLetter.toUpperCase(), label, new Date().toISOString())
}

export function getStoredVolumeId(driveLetter: string): string | null {
  const row = db.prepare('SELECT volume_id FROM volume_drives WHERE drive_letter = ?').get(driveLetter.toUpperCase()) as { volume_id: string } | undefined
  return row?.volume_id ?? null
}

// ponytail: module-level guard, single process. Fine for one Electron app instance.
const syncsInProgress = new Set<string>()

export async function incrementalSyncDrive(
  drivePath: string,
  onProgress?: (count: number) => void
): Promise<{ fullScanNeeded: boolean; count: number; volumeId: string | null }> {
  const driveKey = drivePath.slice(0, 2).toUpperCase()
  if (syncsInProgress.has(driveKey)) {
    const volumeId = getCachedVolumeId(driveKey)
    return { fullScanNeeded: false, count: getFileCount(volumeId), volumeId }
  }
  syncsInProgress.add(driveKey)
  try {
    return await incrementalSyncDriveInner(drivePath, onProgress)
  } finally {
    syncsInProgress.delete(driveKey)
  }
}

async function incrementalSyncDriveInner(
  drivePath: string,
  onProgress?: (count: number) => void
): Promise<{ fullScanNeeded: boolean; count: number; volumeId: string | null }> {
  const currentVolId = await getVolumeId(drivePath)
  primeVolumeCache(drivePath, currentVolId)

  // No identity, no honest scope to sync against - require an explicit scan
  // rather than falling back to whatever the letter happens to hold.
  if (!currentVolId) {
    console.warn(`[incrementalSync] Could not verify volume identity for ${drivePath}; requiring an explicit scan.`)
    return { fullScanNeeded: true, count: 0, volumeId: null }
  }

  const storedVolId = getStoredVolumeId(drivePath)
  if (storedVolId && storedVolId !== currentVolId) {
    console.log(`[incrementalSync] Volume ID mismatch for ${drivePath} (stored: ${storedVolId}, current: ${currentVolId}). Full scan required.`)
    return { fullScanNeeded: true, count: 0, volumeId: currentVolId }
  }

  reconcileDriveLetterForVolume(currentVolId, drivePath)
  saveVolumeDrive(currentVolId, drivePath)

  const driveNorm = drivePath.slice(0, 2).toUpperCase()
  const dbFiles = db
    .prepare('SELECT path, size, mtime, ino, thumb FROM files WHERE volume_id = ? AND trashed_at IS NULL')
    .all(currentVolId) as Pick<ScannedFile, 'path' | 'size' | 'mtime' | 'ino' | 'thumb'>[]

  // The expensive part - stat-ing every known file plus a readdir of every known
  // folder to catch new files - runs in a worker_thread so it never blocks the
  // main process (IPC, window, other drives) while checking thousands of files.
  const { changed, removed, added } = await runIncrementalSyncWorker(dbFiles, onProgress)

  // A drive that was unplugged (or whose letter was reassigned) mid-sync makes
  // every stat fail, so the worker reports the entire index as "removed".
  // Deleting those rows would destroy the user's index - and their cached
  // thumbnails - for media that is still perfectly intact on the volume.
  // Removals are only applied when the volume is still mounted AND the deletion
  // isn't implausibly large for an incremental pass.
  const driveMounted = fs.existsSync(`${driveNorm}\\`)
  if (!driveMounted || isMassRemoval(removed.length, dbFiles.length)) {
    console.warn(
      `[incrementalSync] Skipping ${removed.length} removals for ${driveNorm} ` +
        `(mounted=${driveMounted}, known=${dbFiles.length}). Treating as a disconnected or swapped volume, not a deletion.`
    )
  } else {
    for (const path of removed) {
      removeFileRecord(path, currentVolId)
    }
  }

  // Concurrent, yielding queue (mirrors backfillAllMissingThumbnails' pattern)
  // instead of one-at-a-time awaits - a large changed/added set (routine on a
  // dev drive with heavy file churn) would otherwise serialize thousands of
  // thumbnail regenerations on the main thread with no yielding in between.
  const toUpdate = [...changed, ...added]
  // Measured: 4 concurrent sharp/ffmpeg spawns is enough to starve the
  // renderer of CPU during active browsing - 2 leaves more headroom.
  const CONCURRENCY = 2
  let cursor = 0
  async function updateWorker(): Promise<void> {
    while (cursor < toUpdate.length) {
      const path = toUpdate[cursor++]
      try {
        await updateFileInPlace(path)
      } catch {
        /* skip errors */
      }
      await new Promise((resolve) => setImmediate(resolve))
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, () => updateWorker()))

  const totalCount = getFileCount(currentVolId)
  if (onProgress) onProgress(totalCount)
  return { fullScanNeeded: false, count: totalCount, volumeId: currentVolId }
}

function runIncrementalSyncWorker(
  files: Pick<ScannedFile, 'path' | 'size' | 'mtime' | 'ino' | 'thumb'>[],
  onProgress?: (count: number) => void
): Promise<{ changed: string[]; removed: string[]; added: string[] }> {
  return new Promise((resolve, reject) => {
    const workerScript = join(__dirname, 'incrementalSyncWorker.js')
    const worker = new Worker(workerScript, {
      workerData: { files, allExts }
    })

    worker.on('message', (msg) => {
      if (msg.type === 'progress') {
        if (onProgress) onProgress(msg.count)
      } else if (msg.type === 'complete') {
        // Without this the worker thread (and its copy of the file list) stays
        // resident for the life of the app; one per sync, per drive, forever.
        worker.terminate()
        resolve({ changed: msg.changed, removed: msg.removed, added: msg.added })
      }
    })
    worker.on('error', (err) => {
      console.error('[incrementalSyncWorker error]:', err)
      worker.terminate()
      reject(err)
    })
    worker.on('exit', (code) => {
      if (code !== 0) console.warn(`[incrementalSyncWorker] Worker stopped with exit code ${code}`)
    })
  })
}


/**
 * Scan utility processes currently running, by drive.
 *
 * A first scan of a large external drive is minutes long. Without a handle on
 * it there was no way to stop one: switching drives, or deciding the scan was a
 * mistake, left it walking the volume (and writing rows) with the UI offering
 * nothing but "wait".
 */
const liveScanProcesses = new Map<string, { kill: () => void }>()
/** Settles when a drive's scan process has really exited - kill() only asks. */
const scanExits = new Map<string, Promise<void>>()

/** Until the scan process for this drive is gone, its open folder handles are too. */
export function whenScanExited(drivePath: string): Promise<void> {
  return scanExits.get(drivePath) ?? Promise.resolve()
}

/** Stops an in-flight scan of this drive. Rows already committed are kept -
 *  they are real files that were really found. Returns whether one was running. */
export function cancelScanUtilityProcess(drivePath: string): boolean {
  const child = liveScanProcesses.get(drivePath)
  if (!child) return false
  liveScanProcesses.delete(drivePath)
  try {
    child.kill()
  } catch {
    /* already gone */
  }
  return true
}

export function spawnScanUtilityProcess(
  drivePath: string,
  scanPath: string,
  volumeId: string | null,
  onProgress: (count: number) => void,
  onElevationStatus?: (status: { isElevated: boolean; message: string }) => void
): Promise<number> {
  return new Promise((resolve, reject) => {
    const utilityScript = join(__dirname, 'scanUtility.js')
    console.log(`[spawnScanUtilityProcess] Spawning Electron utilityProcess for ${drivePath} (script: ${utilityScript}, volume: ${volumeId ?? 'unresolved'})`)

    const child = utilityProcess.fork(utilityScript, [drivePath, scanPath, dbPath, volumeId ?? ''])
    const exitPromise = new Promise<void>((res) => child.once('exit', () => res()))
    scanExits.set(drivePath, exitPromise)
    void exitPromise.then(() => {
      if (scanExits.get(drivePath) === exitPromise) scanExits.delete(drivePath)
    })
    liveScanProcesses.set(drivePath, { kill: () => child.kill() })
    let finalCount = 0
    let settled = false

    // The child was previously left running after it reported 'complete', and
    // was never killed on error either - so a scan that failed or was
    // superseded stayed resident holding its own SQLite connection. Each
    // subsequent scan added another.
    const finish = (fn: () => void): void => {
      if (settled) return
      settled = true
      liveScanProcesses.delete(drivePath)
      try {
        child.kill()
      } catch {
        /* already gone */
      }
      fn()
    }

    child.on('message', (msg: any) => {
      if (msg.type === 'elevation-status' && onElevationStatus) {
        onElevationStatus({ isElevated: msg.isElevated, message: msg.message })
      } else if (msg.type === 'progress') {
        onProgress(msg.count)
      } else if (msg.type === 'complete') {
        finalCount = msg.count
        onProgress(finalCount)
        finish(() => resolve(finalCount))
      } else if (msg.type === 'error') {
        console.error('[scanUtility error]:', msg.error)
        finish(() => reject(new Error(msg.error)))
      }
    })

    child.on('exit', (code) => {
      if (code !== 0) console.warn(`[scanUtility] Process exited with code ${code}`)
      // An exit without 'complete' must not leave the caller awaiting forever.
      finish(() => resolve(finalCount))
    })
  })
}

/**
 * Per-drive availability, so the UI can say why a record does not resolve.
 *
 * A path that fails to resolve because its volume is not plugged in is not the
 * same thing as a path that fails on a volume which IS plugged in, and the app
 * previously showed both as the same blank tile. The first is recoverable by
 * connecting the drive; only the second says anything about the file.
 *
 * `volumeMatches` is null when no record for that letter carries a volume id -
 * historical rows are deliberately left NULL, so the honest answer is "not
 * known", never "yes, because the letter is the same".
 */
export interface DriveAvailability {
  drive: string
  rows: number
  mounted: boolean
  currentVolumeId: string | null
  recordedVolumeIds: string[]
  volumeMatches: boolean | null
}

export async function getDriveAvailability(): Promise<DriveAvailability[]> {
  const counts = db
    .prepare(
      "SELECT drive, COUNT(*) n FROM files WHERE trashed_at IS NULL AND drive IS NOT NULL AND drive != '' GROUP BY drive"
    )
    .all() as { drive: string; n: number }[]

  const out: DriveAvailability[] = []
  for (const c of counts) {
    if (c.drive === SAMPLE_DRIVE_KEY) continue
    let mounted = false
    try {
      fs.statSync(c.drive + '\\')
      mounted = true
    } catch {
      mounted = false
    }
    const recorded = (
      db
        .prepare(
          "SELECT DISTINCT volume_id FROM files WHERE drive = ? AND volume_id IS NOT NULL AND volume_id != ''"
        )
        .all(c.drive) as { volume_id: string }[]
    ).map((r) => r.volume_id)

    const currentVolumeId = mounted ? await getVolumeId(c.drive) : null
    const volumeMatches =
      recorded.length === 0 || !currentVolumeId ? null : recorded.includes(currentVolumeId)

    out.push({
      drive: c.drive,
      rows: c.n,
      mounted,
      currentVolumeId,
      recordedVolumeIds: recorded,
      volumeMatches
    })
  }
  return out
}

/** True when no volume is mounted at that letter at all. */
export function isDriveMounted(drive: string): boolean {
  try {
    fs.statSync(drive.slice(0, 2).toUpperCase() + '\\')
    return true
  } catch {
    return false
  }
}

/**
 * Cached letter -> volume id, so availability can be decided synchronously.
 *
 * Reading the real volume id shells out to PowerShell, which is far too slow
 * to do per file. This is refreshed when drives change and consulted by
 * everything that resolves a path.
 */
const volumeByLetter = new Map<string, string | null>()

/**
 * Refreshes the letter -> volume id cache.
 *
 * Covers every previously-indexed drive plus `extraLetters` - the currently
 * mounted letters, so a drive that has never been indexed (a brand new
 * pendrive) still gets its live identity cached before the user can click it,
 * rather than only after its first scan.
 */
export async function refreshVolumeCache(extraLetters: string[] = []): Promise<void> {
  const letters = new Set<string>(getAllKnownDrives().map((d) => d.slice(0, 2).toUpperCase()))
  for (const l of extraLetters) letters.add(l.slice(0, 2).toUpperCase())
  for (const l of letters) {
    if (!/^[A-Z]:$/.test(l)) continue
    // mountvol already says when nothing is mounted at a letter. A synchronous
    // stat of the root in front of it ran on the main thread for every known
    // letter every 30s - and the first touch of a just-connected or spun-down
    // hard disk can take seconds.
    volumeByLetter.set(l, await getVolumeId(l))
  }
}

export function getCachedVolumeId(letter: string): string | null {
  return volumeByLetter.get(letter.slice(0, 2).toUpperCase()) ?? null
}

/**
 * Whether this letter has ever been resolved, so a caller can tell "checked,
 * unresolved" (cached as null - trust it) apart from "never looked at" (not
 * in the map at all - a live check is the only honest answer). `sendDrives`
 * primes every currently mounted letter before the renderer can see it in the
 * drive list, so in practice this is warm by the time a real click reaches
 * open-drive; only a letter no `drives-updated` tick has covered yet falls
 * through to a live PowerShell call.
 */
export function hasCachedVolumeId(letter: string): boolean {
  return volumeByLetter.has(letter.slice(0, 2).toUpperCase())
}

/** Sets one letter's cached identity immediately, from an already-resolved read. */
export function primeVolumeCache(letter: string, volumeId: string | null): void {
  volumeByLetter.set(letter.slice(0, 2).toUpperCase(), volumeId)
}

/**
 * Brings a volume's records onto its current letter when Windows has moved
 * it - "same volume, new letter" rather than a different device that happens
 * to share the old one.
 *
 * Gated entirely on a verified `volumeId` match, never on the letter alone:
 * this only ever touches rows the caller has already confirmed belong to the
 * volume now mounted at `newLetter`. Rows under any other volume, including
 * legacy rows with no recorded identity, are untouched.
 */
/** Volumes whose rows have been brought onto a letter this session. Every row
 *  written afterwards for that volume uses that same letter, so the check -
 *  a walk of every row of the volume, 118ms for 41k on the main thread, on
 *  every open - is needed once per (volume, letter) per session. A changed
 *  letter is a new key and is checked in full. */
const lettersReconciled = new Set<string>()

export function reconcileDriveLetterForVolume(volumeId: string, newLetter: string): void {
  const letter = newLetter.slice(0, 2).toUpperCase()
  const key = volumeId + '|' + letter
  if (lettersReconciled.has(key)) return
  lettersReconciled.add(key)
  const result = db.transaction(() => moveVolumeToLetter(db as unknown as LetterDb, volumeId, letter))()
  saveVolumeDrive(volumeId, letter)
  if (result.moved === 0 && result.left === 0) return
  clearPathStateCache()
  console.log(
    `[reconcile] ${volumeId} moved from ${result.oldLetters.join(', ')} to ${letter}: ${result.moved} rows moved, ${result.left} left in place`
  )
}

/**
 * Why a stored path did not open. Deliberately not collapsed into one
 * "missing": a disconnected drive, a moved folder, a permission refusal and a
 * genuinely deleted file each need a different answer from the user.
 */
export type PathStatus =
  | 'ok'
  | 'drive-offline'
  | 'volume-mismatch'
  | 'folder-missing'
  | 'no-access'
  | 'missing'

/**
 * Single answer to "can this record's file be used right now", shared by
 * thumbnails, the media protocol and file actions.
 *
 * The distinction that matters: a path that fails because its volume is not
 * connected, or because the letter now points at a DIFFERENT volume than the
 * record came from, says nothing about the file. Only a failure on the right,
 * mounted volume does. Treating those the same is what made unplugged and
 * relettered drives look like deleted files.
 *
 * A record with no recorded volume id is never claimed for whatever volume
 * happens to be mounted - it is reported honestly as unverified.
 */
/** Explicit relinks, cached because every tile asks. */
let mappingCache: FolderMapping[] | null = null

export function getFolderMappings(): FolderMapping[] {
  if (mappingCache) return mappingCache
  const rows = db
    .prepare('SELECT from_prefix, to_prefix FROM folder_mappings')
    .all() as { from_prefix: string; to_prefix: string }[]
  mappingCache = rows.map((r) => ({ from: r.from_prefix, to: r.to_prefix }))
  return mappingCache
}

function invalidateMappings(): void {
  mappingCache = null
}

/**
 * The path a stored row lives at today.
 *
 * Everything that touches a file on disk - thumbnails, the media protocol,
 * playback, reveal - goes through this, so they cannot disagree about where a
 * relinked file is.
 */
export function resolveStoredPath(storedPath: string): string {
  const maps = getFolderMappings()
  if (maps.length === 0) return storedPath
  return applyMappings(storedPath, maps)
}

/** Cheap memo so classifying a screenful of rows is a handful of stat calls. */
const dirExistsCache = new Map<string, boolean>()
let dirCacheStamp = 0
function dirExists(p: string): boolean {
  const now = Date.now()
  // Short-lived: a drive that comes back, or a folder the user just relinked,
  // must not stay "missing" because of a cached answer.
  if (now - dirCacheStamp > 5000) {
    dirExistsCache.clear()
    dirCacheStamp = now
  }
  const key = p.toLowerCase()
  const hit = dirExistsCache.get(key)
  if (hit !== undefined) return hit
  let ok = false
  try {
    ok = fs.existsSync(p)
  } catch {
    ok = false
  }
  dirExistsCache.set(key, ok)
  return ok
}

/** Forget cached existence answers, e.g. after a reconnect or a relink. */
export function clearPathStateCache(): void {
  dirExistsCache.clear()
  dirCacheStamp = 0
}

/**
 * checkPathAvailability for the thumbnail pump, which asks once per tile: the
 * read check goes through the thread pool instead of blocking the main thread
 * on the drive. Only a file that cannot be read - the rare case - falls back to
 * the synchronous classifier to say why (its folder checks are memoised).
 */
export async function checkPathAvailabilityAsync(
  filePath: string
): Promise<ReturnType<typeof checkPathAvailability>> {
  // Answered without touching the drive (see checkPathAvailability).
  if (isEjectBlocked(filePath) || isEjectBlocked(resolveStoredPath(filePath))) return checkPathAvailability(filePath)
  const readable = await fs.promises.access(resolveStoredPath(filePath), fs.constants.R_OK).then(
    () => true,
    () => false
  )
  return checkPathAvailability(filePath, undefined, readable || undefined)
}

export function checkPathAvailability(
  filePath: string,
  recordedVolumeId?: string | null,
  /** Already confirmed readable by the caller, so no filesystem call is made. */
  knownReadable?: true
): {
  status: PathStatus
  volumeKnown: boolean
  /** Where the file was looked for, after any relink. */
  resolved: string
  /** For 'folder-missing', the folder the user would be asked to locate. */
  missingRoot?: string
} {
  const letter = filePath.slice(0, 2).toUpperCase()
  const isLetterPath = /^[A-Z]:$/.test(letter)
  // A caller that did not say which row it means gets the row on the volume
  // mounted at that letter, if there is one. Two volumes can share a literal
  // path (both were E: at different times); taking whichever row SQLite found
  // first reported a live file as "different volume" half the time. A caller
  // showing a specific row (a media URL with ?v=, an All Drives tile) passes
  // that row's volume and is never served another volume's file.
  const recorded =
    recordedVolumeId !== undefined
      ? recordedVolumeId
      : ((
          db.prepare('SELECT volume_id FROM files WHERE path = ? ORDER BY (volume_id IS ?) DESC LIMIT 1').get(
            filePath,
            isLetterPath ? getCachedVolumeId(letter) : null
          ) as { volume_id: string | null } | undefined
        )?.volume_id ?? null)

  const resolved = resolveStoredPath(filePath)

  // A drive being safely ejected is treated as already gone: nothing opens a
  // file on it (any handle would veto the removal), and the answer is the
  // recoverable "not connected", so no tile or record is marked missing.
  if (isEjectBlocked(filePath) || isEjectBlocked(resolved)) {
    return { status: 'drive-offline', volumeKnown: !!recorded, resolved }
  }

  // A readable file means its drive is mounted; no need to stat the root.
  if (isLetterPath && !knownReadable && !isDriveMounted(letter)) {
    return { status: 'drive-offline', volumeKnown: !!recorded, resolved }
  }
  if (recorded) {
    const current = getCachedVolumeId(letter)
    if (current && current !== recorded) {
      return { status: 'volume-mismatch', volumeKnown: true, resolved }
    }
  }

  // Separate "cannot read it" from "it is not there": a permission problem on
  // a file that exists is not a missing file, and saying so sends the user
  // looking for the wrong thing.
  try {
    if (!knownReadable) fs.accessSync(resolved, fs.constants.R_OK)
    // A path that resolves but never had a recorded identity is not proof of
    // anything - a legacy row and an unrelated file on a different, currently
    // mounted device can share the exact same path (camera folders reuse
    // names like DCIM\100APPLE\IMG_0001.JPG constantly). Treated the same as
    // a confirmed mismatch: recoverable, never served or deleted as if it
    // were verified.
    if (!recorded && isLetterPath && (knownReadable || isDriveMounted(letter))) {
      return { status: 'volume-mismatch', volumeKnown: false, resolved }
    }
    return { status: 'ok', volumeKnown: !!recorded, resolved }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code === 'EACCES' || code === 'EPERM') {
      return { status: 'no-access', volumeKnown: !!recorded, resolved }
    }
  }

  const root = missingRootOf(resolved, dirExists)
  if (root) {
    return {
      status: 'folder-missing',
      volumeKnown: !!recorded,
      resolved,
      missingRoot: root.missingRoot
    }
  }
  return { status: 'missing', volumeKnown: !!recorded, resolved }
}

/**
 * Folders the index expects that are not on the drive, with how many files
 * each accounts for.
 *
 * Grouped by the folder rather than listed per file, because one answer from
 * the user fixes thousands of rows.
 *
 * Checks folders, never files, and never synchronously. This used to call
 * existsSync once per catalogued FILE on the main thread (the memo was keyed
 * by full path, so it never hit): measured 7-11s single blocks on a 41k-file
 * drive, twice per open - Windows' "Not Responding". A missing file under a
 * present folder is not a relink candidate, so each distinct folder answers
 * for every file in it (see folderChecks).
 */
const unresolvedInFlight = new Map<string, Promise<{ root: string; count: number; sample: string }[]>>()

export function listUnresolvedRoots(
  volumeId: string | null
): Promise<{ root: string; count: number; sample: string }[]> {
  if (!volumeId) return Promise.resolve([])
  // Asked again on every sync notification; one walk answers all of them.
  const running = unresolvedInFlight.get(volumeId)
  if (running) return running
  const p = listUnresolvedRootsNow(volumeId).finally(() => unresolvedInFlight.delete(volumeId))
  unresolvedInFlight.set(volumeId, p)
  return p
}

async function listUnresolvedRootsNow(
  volumeId: string
): Promise<{ root: string; count: number; sample: string }[]> {
  // Grouped by stored folder on the library worker (a few hundred groups, not
  // every row on this thread). A relink maps whole folders, so resolving one
  // sample resolves its folder.
  const groups = await readLibrary(catalogueDbPath, { kind: 'folders', volumeId }, () => mainReads.folders(volumeId))
  const byFolder = new Map<string, { count: number; sample: string; resolved: string }>()
  for (const g of groups) {
    const resolved = resolveStoredPath(g.sample)
    const folder = resolved.slice(0, resolved.lastIndexOf('\\'))
    const cur = byFolder.get(folder)
    if (cur) cur.count += g.count
    else byFolder.set(folder, { count: g.count, sample: g.sample, resolved })
  }

  // A few at a time on the thread pool, so a slow or busy drive delays only
  // this answer, never the main thread.
  const present = new Set<string>()
  const queue = folderChecks(byFolder.keys())
  await Promise.all(
    Array.from({ length: 8 }, async () => {
      for (let d = queue.pop(); d !== undefined; d = queue.pop()) {
        try {
          await fs.promises.access(d)
          present.add(d.toLowerCase())
        } catch {
          /* absent or unreadable: reported as missing, as existsSync did */
        }
      }
    })
  )

  const byRoot = new Map<string, { count: number; sample: string }>()
  for (const f of byFolder.values()) {
    const root = missingRootOf(f.resolved, (p) => present.has(p.toLowerCase()))
    if (!root) continue
    const cur = byRoot.get(root.missingRoot)
    if (cur) cur.count += f.count
    else byRoot.set(root.missingRoot, { count: f.count, sample: f.sample })
  }
  return [...byRoot.entries()]
    .map(([root, v]) => ({ root, count: v.count, sample: v.sample }))
    .sort((a, b) => b.count - a.count)
}

/**
 * Records a relink the user chose, once the files actually under it agree.
 *
 * The folder is always the user's pick. This only refuses one that clearly is
 * not the same folder, so a stray selection cannot silently redirect thousands
 * of rows at unrelated files.
 */
export function saveFolderMapping(
  fromPrefix: string,
  toPrefix: string
): { saved: boolean; checked: number; found: number; sizeMatches: number; reason?: string } {
  const from = normalisePrefix(fromPrefix)
  const to = normalisePrefix(toPrefix)
  if (!from || !to) return { saved: false, checked: 0, found: 0, sizeMatches: 0, reason: 'empty path' }
  if (from.toLowerCase() === to.toLowerCase()) {
    return { saved: false, checked: 0, found: 0, sizeMatches: 0, reason: 'same folder' }
  }

  const samples = db
    .prepare(
      'SELECT path, size FROM files WHERE path LIKE ? AND hidden = 0 AND trashed_at IS NULL LIMIT 40'
    )
    .all(from + '\\%') as { path: string; size: number }[]

  const score = scoreMapping(
    samples.map((r) => ({ storedPath: r.path, size: r.size })),
    { from, to },
    (p) => {
      try {
        const st = fs.statSync(p)
        return { size: st.size }
      } catch {
        return null
      }
    }
  )

  if (score.checked === 0) {
    return { saved: false, ...score, reason: 'no indexed files under that folder' }
  }
  // At least half of a sample must be present at the new location. A genuine
  // move matches nearly everything; an unrelated folder matches almost none.
  if (score.ratio < 0.5) {
    return {
      saved: false,
      ...score,
      reason: `only ${score.found} of ${score.checked} sampled files were found there`
    }
  }

  db.prepare(
    'INSERT OR REPLACE INTO folder_mappings (from_prefix, to_prefix, drive, volume_id, created_at) VALUES (?, ?, ?, ?, ?)'
  ).run(from, to, from.slice(0, 2).toUpperCase(), getCachedVolumeId(from.slice(0, 2).toUpperCase()), new Date().toISOString())
  invalidateMappings()
  clearPathStateCache()
  return { saved: true, ...score }
}

/** Drops a relink, e.g. if the user pointed it at the wrong folder. */
export function removeFolderMapping(fromPrefix: string): void {
  db.prepare('DELETE FROM folder_mappings WHERE from_prefix = ?').run(normalisePrefix(fromPrefix))
  invalidateMappings()
  clearPathStateCache()
}

