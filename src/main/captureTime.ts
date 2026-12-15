/**
 * Where a file's `date` came from, best first. Stored in files.date_source so
 * calendar matching can weigh how far a timestamp can be trusted, and the Info
 * panel can say what the date actually is.
 *
 *   exif-offset  EXIF DateTimeOriginal + OffsetTimeOriginal: an exact instant
 *   exif         DateTimeOriginal without an offset, read as this machine's
 *                local time (right unless the photo was taken in another zone)
 *   quicktime    a video's capture time (videoCaptureTime): Apple's
 *                creationdate when present, else creation_time
 *   birthtime    file creation time, used when it is EARLIER than mtime
 *   mtime        file modification time (copies keep it, so it usually beats
 *                birthtime, which a copy resets) - the scan's default
 */
export type DateSource = 'exif-offset' | 'exif' | 'quicktime' | 'birthtime' | 'mtime'

/** EXIF OffsetTime* ("+05:30", "-08:00") to minutes east of UTC, or null. */
export function parseExifOffset(s: unknown): number | null {
  if (typeof s !== 'string') return null
  const m = /^\s*([+-])(\d{2}):?(\d{2})\s*$/.exec(s)
  if (!m) return null
  const min = Number(m[2]) * 60 + Number(m[3])
  if (min > 14 * 60) return null // no real zone is further than UTC+-14
  return m[1] === '-' ? -min : min
}

/**
 * The real instant of an EXIF wall-clock time taken at `offsetMin`.
 *
 * exifr returns DateTimeOriginal as a Date built from the wall clock in THIS
 * machine's zone and ignores OffsetTimeOriginal, so 10:15 in Tokyo read here
 * (UTC+5:30) came out as 04:45Z instead of 01:15Z. The local getters give the
 * wall clock back; it is then placed at the photo's own offset.
 * ponytail: a wall time inside this machine's DST gap can be off by the gap.
 */
export function wallAtOffset(localWall: Date, offsetMin: number): Date {
  const wallAsUtc = Date.UTC(
    localWall.getFullYear(),
    localWall.getMonth(),
    localWall.getDate(),
    localWall.getHours(),
    localWall.getMinutes(),
    localWall.getSeconds(),
    localWall.getMilliseconds()
  )
  return new Date(wallAsUtc - offsetMin * 60_000)
}

/**
 * The filesystem's best guess at when a file was made: the EARLIER of creation
 * and modification time. A Windows copy keeps mtime and resets birthtime to
 * the copy, so birthtime alone would date most copied photos by the day they
 * were copied; an edit moves mtime later, and then birthtime is the better
 * one. A recording is created when it starts and modified when it stops.
 * Two seconds of slack: NTFS and FAT round differently.
 */
export function fsEarliest(mtimeMs: number, birthtimeMs: number | null | undefined): { ms: number; source: 'birthtime' | 'mtime' } {
  if (typeof birthtimeMs === 'number' && birthtimeMs > 0 && birthtimeMs < mtimeMs - 2000) return { ms: birthtimeMs, source: 'birthtime' }
  return { ms: mtimeMs, source: 'mtime' }
}

const DAY_MS = 86_400_000
const APPLE_DATE = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?)(Z|[+-]\d\d:?\d\d)$/

/**
 * ffprobe 5 and later print a tag that appears twice in a file as both values
 * joined by ';' ("2020-05-01T10:00:00.000000Z;2020-05-01T10:00:00Z"). The
 * date and ISO 6709 parsers are anchored and would reject that, losing the
 * capture time or position. The first value is the container's own.
 */
export function firstTagValues(
  tags: Record<string, unknown> | undefined
): Record<string, string> | undefined {
  if (!tags || typeof tags !== 'object') return undefined
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(tags)) out[k] = String(v).split(';')[0]
  return out
}

/**
 * A video's capture time from its ffprobe tags.
 *
 * QuickTime's creation_time is when the FILE was made. On an iPhone video
 * that iOS transcoded while transferring it to a PC ("Automatic" transfer),
 * or exported from Photos, that is the transfer day - 1,825 videos in the
 * owner's catalogue were filed days or years from the photos taken with
 * them, which read as "DiskFrame skipped these files". Apple keeps the real
 * moment, with its zone, in com.apple.quicktime.creationdate, so that wins.
 *
 * Without it, a creation_time a day or more after the file was last written
 * is software stamping an export, not a camera (a recording cannot start
 * after it stopped being written); null lets the caller fall back to the
 * filesystem dates. Hours are tolerated: some cameras write local time as UTC.
 */
export function videoCaptureTime(
  formatTags: Record<string, string> | undefined,
  streamTags: Record<string, string> | undefined,
  mtimeMs: number | null
): { date: Date; offsetMin: number | null } | null {
  const apple = APPLE_DATE.exec(formatTags?.['com.apple.quicktime.creationdate'] ?? '')
  if (apple) {
    const offsetMin = apple[2] === 'Z' ? null : parseExifOffset(apple[2])
    const date = new Date(Date.parse(apple[1] + 'Z') - (offsetMin ?? 0) * 60_000)
    if (!isNaN(date.getTime()) && (apple[2] === 'Z' || offsetMin !== null))
      return { date, offsetMin }
  }
  const raw = formatTags?.creation_time || streamTags?.creation_time
  if (!raw) return null
  const date = new Date(raw)
  if (isNaN(date.getTime())) return null
  if (mtimeMs !== null && date.getTime() > mtimeMs + DAY_MS) return null
  return { date, offsetMin: null }
}
