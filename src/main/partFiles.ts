import * as fs from 'fs'
import { basename, dirname, extname, join } from 'path'

/**
 * Copies are written to `<name>.<pid>-<ms>.dfpart` and renamed once complete,
 * so a copy cut off midway never leaves a truncated file under its real name.
 * A part that could not be deleted at the time (the drive was unplugged, or
 * the app was closed mid-copy) is journaled and deleted on a later sweep:
 * at startup and whenever a drive is connected.
 *
 * Only paths this journal recorded are ever deleted, only when they are still
 * plain files, and only on the volume they were written to: another drive
 * that now has the same letter is never touched.
 */

type Entry = { path: string; serial: string }
export type PartJournal = ReturnType<typeof partJournal>

const exists = (p: string): Promise<boolean> =>
  fs.promises.access(p).then(
    () => true,
    () => false
  )
const serialOf = async (p: string): Promise<string | null> =>
  (await fs.promises.stat(p, { bigint: true }).catch(() => null))?.dev.toString() ?? null

// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
export function partJournal(file: string) {
  let entries: Entry[] = []
  try {
    const saved: unknown = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (Array.isArray(saved))
      entries = saved.filter(
        (e): e is Entry =>
          typeof e?.path === 'string' && typeof e?.serial === 'string' && e.path.endsWith('.dfpart')
      )
  } catch {
    // No journal yet, or an unreadable one: nothing to clean up.
  }
  const active = new Set<string>()
  // One write at a time, each of the list as it is then: two transfers' writes
  // overlapping could otherwise leave a mix of both on disk.
  let saving = Promise.resolve()
  const save = (): Promise<void> =>
    (saving = saving.then(() =>
      fs.promises.writeFile(file, JSON.stringify(entries)).catch(() => {})
    ))
  let sweeping: Promise<number> | null = null

  async function sweepNow(): Promise<number> {
    let deleted = 0
    const drop = new Set<Entry>()
    // A snapshot: a copy that starts meanwhile adds an entry this pass leaves alone.
    for (const e of [...entries]) {
      if (active.has(e.path)) continue
      const serial = await serialOf(dirname(e.path))
      // The folder cannot be read (drive still away) or it is another volume.
      if (serial === null || serial !== e.serial) continue
      const st = await fs.promises.lstat(e.path).catch(() => null)
      if (st?.isFile()) {
        const ok = await fs.promises.unlink(e.path).then(
          () => true,
          () => false
        )
        if (!ok) continue
        deleted++
      }
      drop.add(e) // deleted, already gone, or not something we wrote
    }
    if (drop.size) {
      entries = entries.filter((e) => !drop.has(e))
      await save()
    }
    return deleted
  }

  return {
    /** Records a part before it is written. */
    async begin(part: string): Promise<void> {
      active.add(part)
      entries.push({ path: part, serial: (await serialOf(dirname(part))) ?? '' })
      await save()
    },
    /** The copy is over. `gone`: the part is no longer on disk (renamed or deleted). */
    async end(part: string, gone: boolean): Promise<void> {
      active.delete(part)
      if (!gone) return
      entries = entries.filter((e) => e.path !== part)
      await save()
    },
    /** Deletes recorded parts whose drive is back. Returns how many were deleted. */
    sweep(): Promise<number> {
      return (sweeping ??= sweepNow().finally(() => (sweeping = null)))
    },
    pending: (): string[] => entries.map((e) => e.path)
  }
}

/** A name that does not exist yet in `dir`: "IMG_1.JPG", then "IMG_1 (1).JPG"... */
export async function freeName(src: string, dir: string): Promise<string> {
  const ext = extname(src)
  const stem = basename(src, ext)
  for (let n = 0; n < 1000; n++) {
    const dest = join(dir, n === 0 ? `${stem}${ext}` : `${stem} (${n})${ext}`)
    if (!(await exists(dest))) return dest
  }
  throw new Error('No free file name at the destination')
}

/**
 * Copies `src` into `dir` under a name that does not exist yet. COPYFILE_EXCL
 * makes the check and the write one step, so nothing already at the
 * destination is ever overwritten. Asynchronous: a synchronous copy ran on
 * the main thread, which also routes input, and froze the window. A failed
 * copy's part is deleted at once if the destination is still there, and left
 * to the journal's sweep if not (SMB preallocates, so it can be full-size).
 */
export async function copyToFreeName(
  src: string,
  dir: string,
  journal: PartJournal,
  copy: (from: string, to: string, mode: number) => Promise<void> = fs.promises.copyFile
): Promise<string> {
  const part = join(dir, `${basename(src)}.${process.pid}-${Date.now()}.dfpart`)
  await journal.begin(part)
  let gone = false
  try {
    await copy(src, part, fs.constants.COPYFILE_EXCL)
    const dest = await freeName(src, dir)
    await fs.promises.rename(part, dest)
    gone = true
    return dest
  } catch (err) {
    await fs.promises.unlink(part).catch(() => {})
    // ENOENT from an unplugged drive is not proof the part is gone: only a
    // readable folder without it is.
    gone = (await exists(dir)) && !(await exists(part))
    throw err
  } finally {
    await journal.end(part, gone)
  }
}
