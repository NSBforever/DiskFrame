/**
 * Pure predicates shared by the main process. Deliberately free of imports so
 * they can be exercised directly by `npm test` without booting Electron or
 * opening the database.
 */

export const photoExts = ['.jpg', '.jpeg', '.png', '.heic', '.raw', '.cr2', '.nef', '.webp']
/**
 * Every video container DiskFrame indexes - the one list. The scan, sync,
 * watcher, thumbnails, metadata, the Videos section and the viewer all read
 * this; it used to be copied into a dozen files that had drifted apart, and
 * none of them knew MPG, so a whole camera's worth of .MPG clips never
 * appeared. These are containers, not codecs: what is inside is read by
 * ffprobe at playback (streamServer.probeMedia), and mpv decodes all of them.
 * Matching is case-insensitive (extensions are lower-cased first).
 */
export const videoExts = [
  '.mp4',
  '.m4v',
  '.mov',
  '.mpg',
  '.mpeg',
  '.avi',
  '.mkv',
  '.wmv',
  '.webm',
  '.flv',
  '.3gp',
  '.3g2',
  '.mts',
  '.m2ts',
  '.ts',
  '.vob',
  '.ogv',
  '.asf'
]
/**
 * Extensions other software also uses: .ts and .mts are TypeScript sources as
 * often as MPEG transport streams. Files with these are indexed only when
 * their first bytes are transport-stream packets (see looksLikeMpegTs).
 */
export const SNIFFED_VIDEO_EXTS = ['.ts', '.mts']
/** Bytes of a file's head that looksLikeMpegTs needs (three 192-byte packets' sync bytes). */
export const MPEG_TS_HEAD_BYTES = 400

/**
 * Whether a file's first bytes are an MPEG transport stream: a 0x47 sync byte
 * every 188 bytes (broadcast .ts), or every 192 bytes after a 4-byte timecode
 * (BDAV .m2ts/.mts from camcorders and Blu-ray). Three packets must line up,
 * which no plausible text file does.
 */
export function looksLikeMpegTs(head: Uint8Array): boolean {
  const sync = (offsets: number[]): boolean => offsets.every((o) => o < head.length && head[o] === 0x47)
  return sync([0, 188, 376]) || sync([4, 196, 388])
}

export function isVideoExt(ext: string): boolean {
  return videoExts.includes(ext.toLowerCase())
}
export const docExts = ['.pdf', '.docx', '.doc', '.txt', '.xlsx', '.pptx', '.csv']
/**
 * Music and voice recordings. Shown in All files with their cover art (the
 * thumbnail pass grabs it like a video frame) or a music tile, and played in
 * the viewer by Chromium's own <audio>: WMA is indexed but Chromium cannot
 * decode it, so the viewer says so instead of playing it.
 */
export const audioExts = ['.mp3', '.m4a', '.flac', '.wav', '.aac', '.ogg', '.opus', '.wma']
export function isAudioExt(ext: string): boolean {
  return audioExts.includes(ext.toLowerCase())
}
export const allExts = [...photoExts, ...videoExts, ...docExts, ...audioExts]
/** Photos smaller than this are icons and slivers, not photos. Shared by the
 *  scan and reconciliation so the two cannot disagree about what is indexed. */
export const MIN_PHOTO_SIZE = 50 * 1024
/** Folder names neither the scan nor reconciliation descends into. */
export const SKIP_DIRS = [
  'windows',
  'program files',
  'program files (x86)',
  '$recycle.bin',
  'system volume information',
  'programdata',
  'node_modules',
  '.git',
  'appdata'
]
/** Formats a thumbnail can actually be produced from. */
export const thumbnailExts = ['.jpg', '.jpeg', '.png', '.webp', '.heic', ...videoExts, ...audioExts]

function extensionOf(filePath: string): string {
  const slash = Math.max(filePath.lastIndexOf('\\'), filePath.lastIndexOf('/'))
  const name = filePath.slice(slash + 1)
  const dot = name.lastIndexOf('.')
  // A leading dot is a dotfile, not an extension ("Local State" has none at all).
  return dot > 0 ? name.slice(dot).toLowerCase() : ''
}

/**
 * Whether this app indexes the file at all.
 *
 * The scan pass filters by extension, but the filesystem watcher did not, so
 * ordinary desktop activity filed .ts, .json, .db, settings.dat and
 * extensionless files like "Local State" into a media index - and then queued
 * each one for thumbnail generation.
 */
export function isIndexableMedia(filePath: string): boolean {
  const ext = extensionOf(filePath)
  // .ts/.mts cannot be decided from the name: only mediaSniff, which reads
  // the file, may index one (TypeScript sources share the extensions).
  return allExts.includes(ext) && !SNIFFED_VIDEO_EXTS.includes(ext)
}

/**
 * Whether the name is a media type DiskFrame knows, .ts/.mts included. For
 * rows ALREADY in the index (they passed the content check when indexed):
 * the startup purge and opening a file must not treat a real transport
 * stream as junk. Never use it to decide whether to index a new path.
 */
export function hasMediaExtension(filePath: string): boolean {
  return allExts.includes(extensionOf(filePath))
}

export function canHaveThumbnail(filePath: string): boolean {
  return thumbnailExts.includes(extensionOf(filePath))
}

/**
 * Assets DiskFrame produced itself, which must never enter the media index.
 *
 * Every generated thumbnail was being indexed as a photo in its own right, so
 * each video and photo appeared twice: once as itself, and once as a tile
 * showing its own thumbnail. Measured on a real library: 25,974 such rows, of
 * which 25,873 were exactly some other row's `thumb`.
 *
 * `vault/` is deliberately NOT excluded - that holds real user media the app
 * moved there, and those rows are genuine.
 */
const GENERATED_DIR_SEGMENTS = [
  'diskframe\\thumbs\\',
  'diskframe\\heic_cache\\',
  'diskframe\\transcoded\\',
  'diskframe-diagnostics\\thumbs\\',
  'node_modules\\',
  // The app's own build output, which ships sample imagery.
  'diskframe\\out\\',
  'diskframe\\dist\\'
]

export function isGeneratedAsset(filePath: string): boolean {
  if (typeof filePath !== 'string' || !filePath) return false
  const p = filePath.toLowerCase().replace(/\//g, '\\')
  for (const seg of GENERATED_DIR_SEGMENTS) if (p.includes(seg)) return true
  // Temporary frames extracted while building a video thumbnail.
  const slash = p.lastIndexOf('\\')
  const name = slash === -1 ? p : p.slice(slash + 1)
  if (name.startsWith('df_raw_')) return true
  // macOS AppleDouble sidecars ('._IMG_0167.MOV'): a few KB of Finder
  // metadata that a Mac writes beside every file it copies to a FAT/exFAT/NTFS
  // drive. They carry the media extension but hold no picture, so each one was
  // indexed as a photo or video and drawn as an empty tile next to the real
  // file - 2,833 of them in the owner's catalogue. Excluded here, every
  // indexing path skips them and the startup purge drops their rows (rows
  // only; the files stay on disk).
  if (name.startsWith('._')) return true
  return false
}

/** Indexable AND not something the app generated. */
export function isIndexableUserMedia(filePath: string): boolean {
  return isIndexableMedia(filePath) && !isGeneratedAsset(filePath)
}

/**
 * Directories whose churn is never user media, however media-shaped the
 * filenames look.
 *
 * The filesystem watcher used to get this from chokidar's `ignored` globs. It
 * now watches through the OS's own recursive notifications (which have no
 * filtering of their own), so the same exclusions live here - as a plain
 * segment match rather than a glob, because this runs once per notification.
 * AppData in particular is where browsers, mail clients and this app's own
 * database churn constantly, and it is full of .png and .jpg cache entries.
 */
const WATCH_IGNORED_SEGMENTS = [
  'appdata',
  'programdata',
  'windows',
  'program files',
  'program files (x86)',
  '$recycle.bin',
  'system volume information',
  'node_modules'
]

export function isWatchIgnoredPath(filePath: string): boolean {
  if (typeof filePath !== 'string' || !filePath) return true
  const segments = filePath.toLowerCase().replace(/\//g, '\\').split('\\')
  for (const seg of segments) {
    // Dotfiles and dot-directories (.git, .cache) are skipped the same way the
    // scan pass skips them.
    if (seg.startsWith('.') && seg.length > 1) return true
    if (WATCH_IGNORED_SEGMENTS.includes(seg)) return true
  }
  return false
}

const isNum = (v: unknown, min: number, max: number): boolean =>
  typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max
const isTrack = (v: unknown): boolean => v === 'no' || v === 'auto' || (Number.isInteger(v) && isNum(v, 0, 1000))
/** The properties the viewer and overlay set, each with the values it may take. */
const MPV_PROPERTIES: Record<string, (v: unknown) => boolean> = {
  pause: (v) => typeof v === 'boolean',
  mute: (v) => typeof v === 'boolean',
  volume: (v) => isNum(v, 0, 1000),
  speed: (v) => isNum(v, 0.01, 100),
  aid: isTrack,
  sid: isTrack,
  'sub-color': (v) => typeof v === 'string' && /^#[0-9A-Fa-f]{6}([0-9A-Fa-f]{2})?$/.test(v),
  'sub-back-color': (v) => typeof v === 'string' && /^#[0-9A-Fa-f]{6}([0-9A-Fa-f]{2})?$/.test(v)
}

/**
 * Commands the renderer may send to mpv. mpv's IPC also runs programs (`run`,
 * `subprocess`), loads files, URLs and scripts, and changes any option, so a
 * renderer is limited to driving playback.
 */
export function isAllowedMpvCommand(command: unknown, args: unknown): boolean {
  if (!Array.isArray(args)) return false
  switch (command) {
    case 'seek':
      return args.length === 2 && isNum(args[0], -1e7, 1e7) && args[1] === 'absolute'
    case 'cycle':
      return args.length === 1 && args[0] === 'sub'
    case 'add':
      return args.length === 2 && args[0] === 'sub-scale' && isNum(args[1], -1, 1)
    case 'frame-step':
    case 'frame-back-step':
      return args.length === 0
    case 'set_property':
      return args.length === 2 && typeof args[0] === 'string' && Object.hasOwn(MPV_PROPERTIES, args[0]) && MPV_PROPERTIES[args[0]](args[1])
    default:
      return false
  }
}

/**
 * Input options for every ffmpeg and ffprobe run on a user's file: read local
 * files only. A crafted "video" can be a playlist or another container that
 * names URLs; this keeps the decoders off the network whatever the file says.
 */
export const FF_LOCAL_INPUT = ['-protocol_whitelist', 'file']

/** Absolute local paths only - no UNC shares, no relative or traversal input. */
export function isSafeLocalPath(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 4096) return false
  if (value.includes('\0')) return false
  if (value.startsWith('\\\\')) return false
  // A ".." segment walks out of whatever folder the rest of the path names,
  // so a prefix check on it (the media protocol's cache folders) would mean
  // nothing. No real Windows path needs one.
  if (/(^|[\\/])\.\.([\\/]|$)/.test(value)) return false
  return /^[A-Za-z]:[\\/]/.test(value)
}

/** userData subfolders holding files the app made itself, which the media protocol serves unindexed. */
const APP_CACHE_DIRS = ['thumbs', 'covers', 'heic_cache', 'transcoded']

/**
 * Whether a path is inside one of the app's own cache folders. Everything
 * else under userData - the catalogue, its backups, the Calendar sign-in -
 * is not media and is never served.
 */
export function isAppCachePath(filePath: unknown, userData: string): boolean {
  if (!isSafeLocalPath(filePath)) return false
  const p = filePath.replace(/\//g, '\\').toLowerCase()
  const base = userData.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase()
  return APP_CACHE_DIRS.some((d) => p.startsWith(`${base}\\${d}\\`))
}

/** Drive letters only ("C:"). Everything crossing IPC as a drive is checked. */
export function normalizeDrive(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const m = value.trim().toUpperCase().match(/^([A-Z]):/)
  return m ? `${m[1]}:` : null
}

export function safePathList(value: unknown, limit = 10000): string[] {
  if (!Array.isArray(value)) return []
  return value.filter(isSafeLocalPath).slice(0, limit)
}

/**
 * Same validation as {@link safePathList}, but accepts either a bare path or
 * `{ path, volumeId }` - the shape a single-file action sends once it knows
 * which volume the row belongs to, so trash/restore/permanent-delete act on
 * exactly that row rather than whatever else shares its path. A batch action
 * built from paths alone (multi-select) still sends bare strings.
 */
export function safePathRefs(
  value: unknown,
  limit = 10000
): (string | { path: string; volumeId?: string | null })[] {
  if (!Array.isArray(value)) return []
  const out: (string | { path: string; volumeId?: string | null })[] = []
  for (const item of value) {
    if (out.length >= limit) break
    if (typeof item === 'string') {
      if (isSafeLocalPath(item)) out.push(item)
      continue
    }
    if (item && typeof item === 'object' && typeof (item as { path?: unknown }).path === 'string') {
      const path = (item as { path: string }).path
      if (!isSafeLocalPath(path)) continue
      const volumeId = (item as { volumeId?: unknown }).volumeId
      out.push({
        path,
        volumeId: typeof volumeId === 'string' ? volumeId : volumeId === null ? null : undefined
      })
    }
  }
  return out
}

/**
 * A capture date is only usable if it is real: not missing, not unparseable,
 * not an epoch-ish value (what a zeroed timestamp field decodes to) and not in
 * the future. Anything that fails leaves the existing filesystem date in place,
 * so a file is never stamped with "today" or 1970.
 */
export function isUsableCaptureDate(d: Date | null | undefined): boolean {
  if (!d || isNaN(d.getTime())) return false
  const t = d.getTime()
  // 1980-01-01: earlier than any digital camera photo, and safely past the
  // epoch values that zeroed or garbage timestamp fields decode to.
  if (t < 315532800000) return false
  if (t > Date.now() + 24 * 3600 * 1000) return false
  return true
}

/**
 * True when a sync's "these files are gone" result is too large to believe.
 *
 * An unplugged drive, or one whose letter was reassigned to a different volume,
 * makes every stat() fail, so the sync reports the entire index as removed.
 * Acting on that deletes the user's index - and their cached thumbnails - for
 * media that is still intact on the volume.
 */
export function isMassRemoval(removedCount: number, knownCount: number): boolean {
  return removedCount > 100 && removedCount > knownCount * 0.5
}

/**
 * Whether a file on disk is still the version a catalogue row recorded: same
 * size, same modification time to the millisecond. A change notification for
 * a file that passes this is an attribute or last-access change - reading a
 * file to thumbnail it produces one - not new content.
 */
export function isSameFileVersion(
  row: { size?: number | null; mtime?: number | null },
  stat: { size: number; mtimeMs: number }
): boolean {
  return row.size === stat.size && row.mtime != null && Math.round(row.mtime) === Math.round(stat.mtimeMs)
}

/**
 * Sent to the renderer (never written to the database) when the main process
 * has established that a file cannot produce a thumbnail - it is missing,
 * unreadable, or the decoder rejected it.
 *
 * Without this a video whose file is gone has no thumbnail and no <img> to
 * fail, so its tile is indistinguishable from one that is still waiting, and
 * stays "loading" for the rest of the session. Writing a marker like this into
 * the thumb *column* is what the old NO_FILE sentinel did; that poisoned the
 * backfill query and had to be migrated out, so this one stays in memory only.
 */
export const THUMB_UNAVAILABLE = '!unavailable'

/**
 * Sent instead of THUMB_UNAVAILABLE when the failure is that no volume is
 * mounted at that drive letter. Nothing can be concluded about the file
 * itself, so the UI must offer "reconnect the drive", not "missing".
 */
export const THUMB_VOLUME_OFFLINE = '!offline'

/**
 * The file's folder is not where the index recorded it, on a drive that is
 * connected. The user can point the app at the folder's new location, so this
 * is a question rather than a failure - quite different from a deleted file.
 */
export const THUMB_FOLDER_MISSING = '!folder-missing'

/** The file is there but cannot be read: a permission problem, not a miss. */
export const THUMB_NO_ACCESS = '!no-access'

/**
 * The file is there and was read, but no picture could be made from it: an
 * audio-only .mp4, a corrupt or unsupported video. These were reported as
 * THUMB_UNAVAILABLE, and the tile said "not found" for a file that is not
 * missing at all.
 */
export const THUMB_NO_PREVIEW = '!no-preview'
