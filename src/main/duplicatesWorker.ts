import { parentPort, workerData } from 'worker_threads'
import Database from 'better-sqlite3'
import { findDuplicates, type DupRow } from './duplicates.ts'

/**
 * Runs findDuplicates (duplicates.ts) off the main thread, over the indexed
 * files of the mounted volumes it is given. Reads the catalogue on its own
 * read-only connection; the main process writes the new hash cache. Terminating
 * the worker is the cancel.
 *
 * in:  { dbPath, letters: { [volumeId]: 'E:' } }  (only mounted volumes)
 * out: { type: 'progress', done, total, bytes }
 *      { type: 'done', groups: number[][] (row ids, same bytes), hashes: [id, cacheValue][] }
 */
const { dbPath, letters } = workerData as { dbPath: string; letters: Record<string, string> }
const post = (m: unknown): void => parentPort?.postMessage(m)

function readRows(): DupRow[] {
  const ids = Object.keys(letters)
  if (!ids.length) return []
  const db = new Database(dbPath, { readonly: true, fileMustExist: true })
  try {
    return db
      .prepare(
        `SELECT id, path, size, mtime, ino, volume_id, hash FROM files
         WHERE trashed_at IS NULL AND hidden = 0 AND size > 0
           AND volume_id IN (${ids.map(() => '?').join(',')})`
      )
      .all(...ids) as DupRow[]
  } finally {
    db.close()
  }
}

// Rows keep the drive letter they were indexed under; read each file where its volume is mounted now.
const livePath = (r: DupRow): string | null => {
  const l = r.volume_id ? letters[r.volume_id] : undefined
  return l ? l + r.path.slice(2) : null
}

findDuplicates(readRows(), livePath, (p) => post({ type: 'progress', ...p }))
  .then((r) => post({ type: 'done', ...r }))
  .catch((err) => post({ type: 'error', message: String(err?.message ?? err) }))
