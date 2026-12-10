import { parentPort, workerData } from 'worker_threads'
import { walkDisk } from './diskUsage.ts'

/**
 * Runs the disk usage walk (diskUsage.ts) off the main thread. Terminating the
 * worker is the cancel.
 *
 * in:  { root: 'C:\\' }
 * out: { type: 'progress', files, bytes, dir }
 *      { type: 'done', tree, files, denied, capacity?, free? }
 */
const { root } = workerData as { root: string }
const post = (m: unknown): void => parentPort?.postMessage(m)

walkDisk(root, (p) => post({ type: 'progress', ...p }))
  .then((r) => post({ type: 'done', ...r }))
  .catch((err) => post({ type: 'error', message: String(err?.message ?? err) }))
