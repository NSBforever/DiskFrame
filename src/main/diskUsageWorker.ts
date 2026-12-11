import fs from 'fs'
import { promisify } from 'util'
import zlib from 'zlib'
import { parentPort, workerData } from 'worker_threads'
import { walkDisk } from './diskUsage.ts'

/**
 * Runs the disk usage walk (diskUsage.ts) off the main thread, and saves the
 * result for the next start, so the big tree is never serialised on the main
 * thread. Terminating the worker is the cancel (nothing is saved then).
 *
 * in:  { root: 'C:\\', save?: { data: '…/C.json.gz', meta: '…/C.json', drive: 'C:', volume } }
 * out: { type: 'progress', files, bytes, dir, used }
 *      { type: 'done', tree, files, denied, capacity?, free?, at }
 */
type Save = { data: string; meta: string; drive: string; volume: string }
const { root, save } = workerData as { root: string; save?: Save }
const post = (m: unknown): void => parentPort?.postMessage(m)
const gzip = promisify(zlib.gzip)

/** Written beside the file and renamed over it, so a crash never leaves half a file. */
async function writeAtomic(path: string, data: Buffer | string): Promise<void> {
  await fs.promises.writeFile(`${path}.tmp`, data)
  await fs.promises.rename(`${path}.tmp`, path)
}

walkDisk(root, (p) => post({ type: 'progress', ...p }))
  .then(async (r) => {
    const at = Date.now()
    if (save) {
      try {
        const body = JSON.stringify({ ...r, drive: save.drive, volume: save.volume, at })
        await writeAtomic(save.data, await gzip(body, { level: 1 }))
        await writeAtomic(save.meta, JSON.stringify({ drive: save.drive, volume: save.volume, at }))
      } catch {
        // The result still shows; it is just not kept for the next start.
      }
    }
    post({ type: 'done', ...r, at })
  })
  .catch((err) => post({ type: 'error', message: String(err?.message ?? err) }))
