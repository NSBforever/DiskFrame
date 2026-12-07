/**
 * What the transfer dialog says, worked out only from the main process's own
 * per-file events and its final result. Nothing here estimates: a speed needs
 * bytes that were really written (time spent paused excluded), and there is
 * no time remaining because the total size is never known up front.
 */

export interface TransferEvent {
  completed: number
  total: number
  currentFile: string
  /** True while `currentFile` is being worked on, false once it is finished. */
  active: boolean
  failed: number
  bytesWritten: number
  /** True while the transfer is waiting between files for Resume. */
  paused: boolean
  /** Total time spent waiting while paused, so it never counts against the speed. */
  pausedMs: number
  /** Files saved as "name (1)" because their name was already taken there. */
  renamed: number
}

export interface TransferResult {
  success: string[]
  failed: { path: string; error: string }[]
  cancelled: number
  renamed: number
}

export type TransferPhase =
  | 'preparing'
  | 'transferring'
  | 'pausing'
  | 'paused'
  | 'stopping'
  | 'completed'
  | 'cancelled'
  | 'partial'
  | 'failed'
  | 'interrupted'

export function transferPhase(o: {
  total: number
  event: TransferEvent | null
  result: TransferResult | null | undefined
  error: boolean
  stopping: boolean
  /** Pause pressed and not yet resumed. Takes effect between files. */
  pausing: boolean
}): TransferPhase {
  if (o.error) return 'interrupted'
  const r = o.result
  if (r) {
    const ok = r.success.length
    if (r.cancelled > 0) return 'cancelled'
    // Success only when every file is accounted for as done.
    if (ok > 0 && ok === o.total && r.failed.length === 0) return 'completed'
    return ok > 0 ? 'partial' : 'failed'
  }
  if (o.stopping) return 'stopping'
  if (o.pausing) return o.event?.paused ? 'paused' : 'pausing'
  return o.event ? 'transferring' : 'preparing'
}

/** Files that did not make it, whatever the reason given. */
export function notTransferred(total: number, r: TransferResult): number {
  return Math.max(0, total - r.success.length - r.cancelled)
}

const files = (n: number): string => `${n.toLocaleString()} ${n === 1 ? 'file' : 'files'}`

export function transferHeadline(
  phase: TransferPhase,
  mode: 'copy' | 'move',
  total: number,
  result: TransferResult | null | undefined,
  seen: number
): { title: string; detail: string } {
  const verbed = mode === 'copy' ? 'copied' : 'moved'
  const ok = result?.success.length ?? 0
  const bad = result ? notTransferred(total, result) : 0
  switch (phase) {
    case 'preparing':
      return {
        title: `Preparing to ${mode} ${files(total)}`,
        detail: 'Checking the destination folder'
      }
    case 'transferring':
      return {
        title: `${mode === 'copy' ? 'Copying' : 'Moving'} ${files(total)}`,
        detail:
          mode === 'copy'
            ? 'The originals stay where they are.'
            : 'Each original is removed only after its copy is complete.'
      }
    case 'pausing':
      return { title: 'Pausing after this file', detail: 'A file is never left half-copied.' }
    case 'paused':
      return {
        title: `Paused after ${seen.toLocaleString()} of ${files(total)}`,
        detail: 'Nothing is being written. Resume to carry on, or Cancel to stop here.'
      }
    case 'stopping':
      return { title: 'Stopping after this file', detail: 'Files not reached stay where they are.' }
    case 'completed':
      return { title: `${files(ok)} ${verbed}`, detail: 'Every file is at the destination.' }
    case 'cancelled':
      return {
        title: 'Transfer stopped',
        detail:
          `${ok.toLocaleString()} ${verbed} · ${result!.cancelled.toLocaleString()} left where they were` +
          (bad ? ` · ${bad.toLocaleString()} failed` : '')
      }
    case 'partial':
      return {
        title: `${ok.toLocaleString()} succeeded, ${bad.toLocaleString()} failed`,
        detail:
          mode === 'copy'
            ? 'Files that failed were not copied.'
            : 'Files that failed are still in their original folder.'
      }
    case 'failed':
      return {
        title: `No files were ${verbed}`,
        detail: result?.failed[0]
          ? failureReason(result.failed[0].error)
          : 'Nothing reached the destination.'
      }
    case 'interrupted':
      return {
        title: 'The transfer stopped unexpectedly',
        detail: `${seen.toLocaleString()} of ${files(total)} were processed before it stopped. Check both folders before trying again.`
      }
  }
}

/** A failure as a person would say it. The raw message stays available as a tooltip. */
export function failureReason(error: string): string {
  const code = /^([A-Z]{3,}):/.exec(error)?.[1]
  switch (code) {
    case 'EBUSY':
      return 'In use by another app'
    case 'EPERM':
    case 'EACCES':
      return 'Access denied'
    case 'ENOENT':
      return 'Not found - drive disconnected?'
    case 'ENOSPC':
      return 'The destination is full'
    case 'EIO':
      return 'The drive could not be read or written'
    case 'ENAMETOOLONG':
      return 'The path is too long'
    default:
      return error
  }
}

/** Whole percent of files processed; 100 only once the last one is. */
export function percentDone(completed: number, total: number): number {
  if (total <= 0) return 0
  return Math.min(100, Math.floor((completed / total) * 100))
}

/**
 * Bytes per second over the files finished so far, or null until there is at
 * least a second of real copying to measure.
 */
export function measuredSpeed(bytesWritten: number, elapsedMs: number): number | null {
  if (bytesWritten <= 0 || elapsedMs < 1000) return null
  return bytesWritten / (elapsedMs / 1000)
}

export function formatSpeed(bytesPerSec: number): string {
  const units = ['B/s', 'KB/s', 'MB/s', 'GB/s']
  let v = bytesPerSec
  let i = 0
  while (v >= 1000 && i < units.length - 1) {
    v /= 1024
    i++
  }
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`
}

const segments = (p: string): string[] => p.split(/[\\/]+/).filter(Boolean)

/** The last part of a folder path: "Holiday" for D:\Photos\Holiday, "D:" for D:\. */
export function folderName(dir: string): string {
  const s = segments(dir)
  return s[s.length - 1] ?? dir
}

/**
 * The folder the files come from: the parent they share, by name, and how
 * many different folders they are in.
 */
export function sourceFolder(paths: string[]): { name: string; path: string; folders: number } {
  let common: string[] | null = null
  const parents = new Set<string>()
  for (const p of paths) {
    const dir = segments(p).slice(0, -1)
    parents.add(dir.join('\\').toLowerCase())
    if (!common) {
      common = dir
      continue
    }
    let i = 0
    while (i < common.length && i < dir.length && common[i].toLowerCase() === dir[i].toLowerCase())
      i++
    common = common.slice(0, i)
  }
  const path = common && common.length ? common.join('\\') + (common.length === 1 ? '\\' : '') : ''
  return {
    name: common && common.length ? common[common.length - 1] : 'Several drives',
    path,
    folders: parents.size
  }
}

/**
 * A transfer never overwrites: a name already taken at the destination gets
 * " (1)" added. Said out loud, so a renamed file is not mistaken for missing.
 */
export function renamedNote(renamed: number): string {
  if (renamed <= 0) return ''
  return `${files(renamed)} ${renamed === 1 ? 'was' : 'were'} saved as “name (1)” because that name was already taken there. Nothing was overwritten.`
}
