/**
 * PhotoGrid — Apple Photos–style gallery grid.
 *
 * - Own virtualization with fixed-geometry math (no per-row measuring), so
 *   positions are exact and zoom can keep the photo under your fingers in place.
 * - Trackpad pinch (Chromium delivers it as ctrl+wheel) scales the grid
 *   continuously on the compositor. When the visual tile size crosses the
 *   midpoint to the next zoom level, the column count is committed mid-gesture
 *   and tiles FLIP-animate to their new positions. On release it settles to 1x.
 * - Mouse ctrl+wheel steps one zoom level with the same animation.
 * - Two-finger touch pinch on touchscreens works the same way.
 */
import React, { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { orderBand, type BandCandidate, type ScrollDirection } from '../../../main/thumbBand'
import {
  AlertTriangle,
  Check,
  FileText,
  Film,
  Heart,
  Image as ImageIcon,
  Music,
  Play,
  Unplug
} from 'lucide-react'
import {
  THUMB_UNAVAILABLE,
  THUMB_VOLUME_OFFLINE,
  THUMB_FOLDER_MISSING,
  THUMB_NO_ACCESS,
  THUMB_NO_PREVIEW,
  audioExts,
  videoExts
} from '../../../main/validation'
import type { ScannedFile } from '../App'
import { cellCountOf, cellOfRow, cellSpan, mediaCountOf } from '../../../main/compactCells'
import type { GalleryAnchor } from '../../../main/galleryAnchor'
import type { AnchorTarget, LibraryGroup } from '../hooks/useLibrary'
import { useReducedMotionPref } from '../hooks/useReducedMotionPref'
import { mediaUrl } from '../../../main/mediaUrl'
import { startFileDrag } from '../dragPreview'
import './PhotoGrid.css'

// ─── Geometry ────────────────────────────────────────────────────────────────
const GAP = 2
const PAD_X = 20
const PAD_TOP = 8
const HEADER_H = 52
const SECTION_GAP = 18
const PAD_BOTTOM = 48
const MAX_COLS = 40
/** Zoom levels expressed as target tile sizes (largest → smallest). */
const LEVEL_TARGETS = [380, 290, 220, 170, 132, 104, 82, 64, 50, 40]

const PHOTO_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.heic', '.gif', '.bmp'])
const VIDEO_EXTS = new Set(videoExts)
const AUDIO_EXTS = new Set(audioExts)
const DOC_EXTS = new Set(['.pdf', '.docx', '.doc', '.txt', '.xlsx', '.pptx', '.csv'])

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v))
const tileFor = (width: number, cols: number): number => (width - GAP * (cols - 1)) / cols
const colsFor = (width: number, tile: number): number =>
  clamp(Math.round((width + GAP) / (tile + GAP)), 1, MAX_COLS)

/** Distinct column counts for this width, ascending (fewest cols = biggest tiles first). */
function levelsFor(width: number): number[] {
  const set = new Set<number>()
  for (const t of LEVEL_TARGETS) set.add(colsFor(width, t))
  return [...set].sort((a, b) => a - b)
}

// A section is described by its size and where its rows start in the overall
// ordering - never by the rows themselves. That is what lets the grid lay out a
// million files without holding any of them.
interface Section {
  key: string
  count: number
  /** Files in this section that get a full tile of their own. */
  mediaCount: number
  /** Files with no preview, four to a cell. */
  compactCount: number
  /** Laid-out cells: one per previewable file, one per four compact files. */
  cells: number
  /** Index of this section's first row in the overall ordering. */
  offset: number
  top: number
  rowsTop: number
  rows: number
  bottom: number
}

/** Which rows a laid-out cell stands for, in absolute row indices. */
function cellRows(s: Section, cell: number): { start: number; count: number } {
  const span = cellSpan({ count: s.count, compactCount: s.compactCount }, cell)
  return { start: s.offset + span.start, count: span.count }
}

interface Layout {
  cols: number
  tile: number
  pitch: number
  sections: Section[]
  height: number
}

function buildLayout(groups: LibraryGroup[], width: number, cols: number): Layout {
  const tile = tileFor(width, cols)
  const pitch = tile + GAP
  const sections: Section[] = []
  let y = PAD_TOP
  for (const g of groups) {
    if (g.count <= 0) continue
    const shape = { count: g.count, compactCount: g.compactCount ?? 0 }
    const mediaCount = mediaCountOf(shape)
    const compactCount = g.count - mediaCount
    const cells = cellCountOf(shape)
    const rows = Math.ceil(cells / cols)
    const rowsTop = y + HEADER_H
    const bottom = rowsTop + rows * pitch - GAP + SECTION_GAP
    sections.push({
      key: g.key,
      count: g.count,
      mediaCount,
      compactCount,
      cells,
      offset: g.offset,
      top: y,
      rowsTop,
      rows,
      bottom
    })
    y = bottom
  }
  return { cols, tile, pitch, sections, height: y + PAD_BOTTOM }
}

/** Last section starting at or before absolute row `row`. */
function sectionOfRow(sections: Section[], row: number): number {
  let lo = 0
  let hi = sections.length - 1
  let ans = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (sections[mid].offset <= row) {
      ans = mid
      lo = mid + 1
    } else hi = mid - 1
  }
  return ans
}

/** First section whose bottom is below y. */
function firstSectionAfter(sections: Section[], y: number): number {
  let lo = 0
  let hi = sections.length - 1
  let ans = sections.length
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (sections[mid].bottom > y) {
      ans = mid
      hi = mid - 1
    } else lo = mid + 1
  }
  return ans
}

function tilePos(layout: Layout, s: Section, i: number): { x: number; y: number } {
  return {
    x: PAD_X + (i % layout.cols) * layout.pitch,
    y: s.rowsTop + Math.floor(i / layout.cols) * layout.pitch
  }
}

/**
 * Rows (absolute indices) whose cells intersect a rectangle in content
 * coordinates - the drag-selection marquee. Works from the layout alone, so it
 * covers cells that are not rendered (virtualised) and needs no DOM reads.
 * A compact cell (up to four files without a preview) counts as one cell.
 */
function rowsInRect(
  layout: Layout,
  x0: number,
  y0: number,
  x1: number,
  y1: number
): Array<{ start: number; count: number }> {
  const out: Array<{ start: number; count: number }> = []
  const left = Math.min(x0, x1)
  const right = Math.max(x0, x1)
  const top = Math.min(y0, y1)
  const bottom = Math.max(y0, y1)
  const gridRight = PAD_X + layout.cols * layout.pitch - GAP
  if (right < PAD_X || left > gridRight || layout.cols <= 0) return out
  const c0 = clamp(Math.floor((left - PAD_X) / layout.pitch), 0, layout.cols - 1)
  const c1 = clamp(Math.floor((right - PAD_X) / layout.pitch), 0, layout.cols - 1)
  for (const sec of layout.sections) {
    const rowsBottom = sec.rowsTop + sec.rows * layout.pitch - GAP
    if (bottom < sec.rowsTop || top > rowsBottom) continue
    const r0 = clamp(Math.floor((top - sec.rowsTop) / layout.pitch), 0, sec.rows - 1)
    const r1 = clamp(Math.floor((bottom - sec.rowsTop) / layout.pitch), 0, sec.rows - 1)
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const cell = r * layout.cols + c
        if (cell < sec.cells) out.push(cellRows(sec, cell))
      }
    }
  }
  return out
}

interface Anchor {
  key: string
  index: number
  fx: number
  fy: number
}

function anchorAt(layout: Layout, cx: number, cy: number): Anchor | null {
  const { sections } = layout
  if (sections.length === 0) return null
  const si = Math.min(firstSectionAfter(sections, cy), sections.length - 1)
  const s = sections[si]
  if (cy < s.rowsTop) return { key: s.key, index: 0, fx: 0, fy: 0 }
  const row = clamp(Math.floor((cy - s.rowsTop) / layout.pitch), 0, s.rows - 1)
  const col = clamp(Math.floor((cx - PAD_X) / layout.pitch), 0, layout.cols - 1)
  const index = Math.min(s.count - 1, row * layout.cols + col)
  const p = tilePos(layout, s, index)
  return {
    key: s.key,
    index,
    fx: clamp((cx - p.x) / layout.tile, 0, 1),
    fy: clamp((cy - p.y) / layout.tile, 0, 1)
  }
}

function anchorContentPoint(layout: Layout, a: Anchor): { x: number; y: number } | null {
  const s = layout.sections.find(sec => sec.key === a.key)
  if (!s) return null
  const p = tilePos(layout, s, Math.min(a.index, s.count - 1))
  return { x: p.x + a.fx * layout.tile, y: p.y + a.fy * layout.tile }
}

// ─── Tile ────────────────────────────────────────────────────────────────────
export interface GridActions {
  open: (file: ScannedFile, index: number, e: React.MouseEvent) => void
  select: (file: ScannedFile, e: React.MouseEvent) => void
  fav: (file: ScannedFile) => void
  context: (file: ScannedFile, e: React.MouseEvent) => void
  dragPaths: (file: ScannedFile) => string[]
}


/**
 * The folder a file sits in, which is what distinguishes two copies of the same
 * camera file living in different trees on one drive. Returns the whole path if
 * there is no separator, so a malformed path still says something useful.
 */
function parentFolder(p: string): string {
  const cut = Math.max(p.lastIndexOf('\\'), p.lastIndexOf('/'))
  return cut > 0 ? p.slice(0, cut) : p
}

/**
 * Hover previews load over file: rather than the app's media: scheme.
 *
 * Chromium's media pipeline refuses a custom scheme as a video data source
 * even when the handler answers range requests correctly - it fails straight
 * away with "FFmpegDemuxer: data source error", which is why previews never
 * played. The same file over file: decodes fine. Images keep media:, which is
 * where HEIC conversion and the volume-identity checks live; a preview that
 * cannot load simply does not appear.
 */
function previewUrl(p: string): string {
  return 'file:///' + encodeURI(p.replace(/\\/g, '/')).replace(/#/g, '%23')
}

/**
 * Thumbnails load over file: too. They are DiskFrame's own generated files in
 * its own data folder, which the media: handler only ever forwarded to file:
 * after a prefix check - but that handler is JavaScript on the main process,
 * one task per image, so every tile scrolled past queued work on the thread
 * that also routes input and pumps the window. file: is served by Chromium off
 * that thread. Originals keep media:, where the volume checks and HEIC
 * conversion live.
 */
const thumbUrl = previewUrl

// Only one hover preview plays at a time, across the whole grid.
let stopActivePreview: (() => void) | null = null
const HOVER_DELAY_MS = 350
const PREVIEW_MAX_SECONDS = 5

/**
 * Where the gallery was last scrolled to.
 *
 * Module level on purpose: a React ref lives and dies with whichever component
 * holds it, and anything that remounts that component (navigating to Settings
 * and back, a library refresh) silently reset the position to the top. This
 * survives all of it, and there is only ever one gallery.
 */
let lastGalleryScrollTop = 0

/** "Financial Report 2026 final.pdf" -> "Financial R….pdf", keeping the type. */
function shortName(name: string): string {
  const dot = name.lastIndexOf('.')
  const stem = dot > 0 ? name.slice(0, dot) : name
  const ext = dot > 0 ? name.slice(dot) : ''
  if (stem.length <= 11) return stem + ext
  return stem.slice(0, 10) + '\u2026' + ext
}

/**
 * Up to four previewless files sharing one gallery cell.
 *
 * A PDF or a spreadsheet has nothing to show, so at full tile size a folder of
 * documents fills the screen with identical icons. Each mini-tile is still its
 * own control: it opens, selects, favourites and takes a context menu exactly
 * as a full tile does, and carries its full name for hover and screen readers.
 */
const CompactCell = memo(function CompactCell({
  files,
  firstIndex,
  x,
  y,
  size,
  selected,
  favourites,
  actions
}: {
  files: ScannedFile[]
  firstIndex: number
  x: number
  y: number
  size: number
  selected: Set<string>
  favourites: Set<string>
  actions: GridActions
}): React.JSX.Element {
  return (
    <div
      className="pg-doc-cell"
      data-n={files.length}
      // A quarter of a small tile has no room for a filename; the type still
      // fits, and the full name stays on the title attribute either way.
      data-small={size < 104 ? '1' : '0'}
      style={{ left: x, top: y, width: size, height: size }}
    >
      {files.map((f, k) => {
        const isSel = selected.has(f.path)
        return (
          <button
            key={f.path}
            type="button"
            data-tile={f.path}
            className={
              'pg-doc' +
              (isSel ? ' is-selected' : '')
            }
            title={`${f.name}\n${parentFolder(f.path)}`}
            aria-label={`${f.name} in ${parentFolder(f.path)}`}
            aria-pressed={isSel}
            onClick={(e) => {
              // Same modifier rules as a full tile: plain click opens, a
              // modified click extends the selection.
              if (e.ctrlKey || e.metaKey || e.shiftKey) actions.select(f, e)
              else actions.open(f, firstIndex + k, e)
            }}
            onContextMenu={(e) => actions.context(f, e)}
            onDragStart={(e) => {
              e.preventDefault() // the OS drag below replaces Chromium's own
              startFileDrag(actions.dragPaths(f), e.currentTarget)
            }}
            draggable
          >
            <span className="pg-doc-ext">{(f.ext || '').replace('.', '') || 'file'}</span>
            <span className="pg-doc-name">{shortName(f.name)}</span>
            {favourites.has(f.path) && <span className="pg-doc-fav" aria-hidden="true" />}
          </button>
        )
      })}
    </div>
  )
})

const GridTile = memo(function GridTile({
  file,
  x,
  y,
  size,
  isSelected,
  isFav,
  thumb,
  actions,
  hoverPreviewsEnabled,
  index
}: {
  file: ScannedFile
  thumb: string | null
  /** Global library index, so the viewer can page past this screen. */
  index: number
  x: number
  y: number
  size: number
  isSelected: boolean
  isFav: boolean
  actions: GridActions
  hoverPreviewsEnabled: boolean
}): React.JSX.Element {
  // Tracked per source. A single error used to latch one `failed` flag for the
  // whole tile, so one transient failure - a thumbnail read racing the write
  // that produced it - left the tile as a placeholder permanently, even though
  // both the thumbnail and the original were perfectly readable.
  const [thumbFailed, setThumbFailed] = useState(false)
  const [originalFailed, setOriginalFailed] = useState(false)
  // The media:// protocol is served by the MAIN process, so while it is busy
  // (thumbnail generation, scanning) image requests can fail for reasons that
  // have nothing to do with the file - it is readable again moments later.
  // Treating the first error as permanent left tiles blank for the rest of the
  // session. A couple of delayed retries cover the contention window.
  const [attempt, setAttempt] = useState(0)
  const retriesRef = useRef(0)
  const retryTimerRef = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(retryTimerRef.current), [])
  const press = useRef<{ x: number; y: number; dragged: boolean } | null>(null)
  const ext = file.ext.toLowerCase()
  const isPhoto = PHOTO_EXTS.has(ext)
  const isVideo = VIDEO_EXTS.has(ext)
  const isAudio = AUDIO_EXTS.has(ext)
  // Full-size originals are only used as a fallback for formats Chromium can decode.
  const canUseOriginal = isPhoto && ext !== '.heic'
  // 'NO_FILE' is a historical sentinel that older builds wrote into the
  // thumbnail *path* column. It is not a path, so it must never be requested.
  // THUMB_UNAVAILABLE is the live signal from the main process that no
  // thumbnail is coming for this file.
  const reportedUnavailable = thumb === THUMB_UNAVAILABLE
  // The volume is not plugged in. Nothing is known about the file itself, so
  // this must read as "reconnect the drive", never as "missing".
  const volumeOffline = thumb === THUMB_VOLUME_OFFLINE
  // The drive is connected but the folder is not where it was recorded. That
  // is a question the user can answer, so it must not read as "not found".
  const folderMissing = thumb === THUMB_FOLDER_MISSING
  // Present but unreadable: a permission problem, not a missing file.
  const noAccess = thumb === THUMB_NO_ACCESS
  // Present and read, but nothing to show (an audio-only .mp4, say). Shown as
  // unavailable, but it must not say "not found" about a file that is there.
  const noPreview = thumb === THUMB_NO_PREVIEW
  const usableThumb =
    thumb &&
    thumb !== 'NO_FILE' &&
    !reportedUnavailable &&
    !noPreview &&
    !volumeOffline &&
    !folderMissing &&
    !noAccess
      ? thumb
      : null
  // The original is a last resort, for a thumbnail that was attempted and
  // failed - never for one that simply has not been made yet. Falling back
  // while it was pending meant every JPEG/PNG without a thumbnail streamed its
  // full-size original off the drive (6.6MB on average on the reporter's drive,
  // up to 45MB) through the main process and decoded it at up to 24MP, for a
  // tile a few hundred pixels wide - on every screen scrolled past.
  const thumbAttemptFailed = reportedUnavailable || noPreview || thumbFailed
  const src =
    usableThumb && !thumbFailed ? usableThumb : canUseOriginal && thumbAttemptFailed && !originalFailed ? file.path : null
  const showImg = !!src
  // Every way of showing this file has been tried and failed. Distinguishing
  // this from "no thumbnail yet" is the difference between a library that
  // looks broken and one that tells you which files are gone.
  const unavailable =
    !src &&
    !volumeOffline &&
    !folderMissing &&
    !noAccess &&
    (reportedUnavailable || (noPreview && !isAudio) || thumbFailed || originalFailed)
  const compact = size < 72
  const reducedMotion = useReducedMotionPref()
  const imgRef = useRef<HTMLImageElement>(null)

  useEffect(() => {
    setThumbFailed(false)
  }, [thumb])
  useEffect(() => {
    setOriginalFailed(false)
  }, [file.path])
  // Reset per source, not per file: the counter used to be shared, so a
  // thumbnail that burned both retries left the original fallback with none -
  // its first transient error was treated as final.
  useEffect(() => {
    retriesRef.current = 0
  }, [src])

  // Blanking src on unmount hints Blink to release the decoded bitmap now
  // rather than keeping it in its resource cache for possible scroll-back -
  // measured: unmounting the DOM node alone did not bound renderer memory,
  // since that cache is keyed by "recently touched", not "currently mounted".
  //
  // The element is captured when the effect runs. Reading imgRef in the
  // cleanup got the wrong one both ways: on unmount React has already
  // detached the ref (so nothing was released), and when a thumbnail arrived
  // the ref already pointed at the NEW <img> - which was blanked, failed, and
  // only appeared after the 400ms retry.
  useEffect(() => {
    const img = imgRef.current
    return () => {
      if (img) img.src = ''
    }
  }, [src, attempt])

  // Video hover preview - thumbnail stays visible underneath until the video
  // actually has a decoded frame ready, then fades in on top of it.
  const [previewing, setPreviewing] = useState(false)
  const [previewReady, setPreviewReady] = useState(false)
  const hoverTimerRef = useRef<number | undefined>(undefined)

  const stopPreview = useCallback(() => {
    window.clearTimeout(hoverTimerRef.current)
    if (stopActivePreview === stopPreview) stopActivePreview = null
    setPreviewing(false)
    setPreviewReady(false)
  }, [])

  // Unmount = scrolled out of view (virtualization), folder switched, or window closed.
  useEffect(() => stopPreview, [stopPreview])

  // Never for a file whose drive is not the one at its letter now (All Drives).
  const canPreview = isVideo && hoverPreviewsEnabled && !reducedMotion && !file.offline

  // Turning the setting off must stop whatever is already playing, not just
  // refuse the next hover.
  useEffect(() => {
    if (!canPreview) stopPreview()
  }, [canPreview, stopPreview])

  // The name, select ring and heart only exist while the pointer is on the
  // tile (or when they have something to show). They used to be in every
  // tile at opacity 0: half of each tile's DOM - an SVG heart, text to lay
  // out - created and destroyed for every tile scrolled past, which was most
  // of the renderer's JavaScript time during a fast scroll.
  const [hovered, setHovered] = useState(false)

  const onTileMouseEnter = (): void => {
    setHovered(true)
    if (!canPreview) return
    hoverTimerRef.current = window.setTimeout(() => {
      stopActivePreview?.()
      stopActivePreview = stopPreview
      setPreviewing(true)
    }, HOVER_DELAY_MS)
  }
  const onTileMouseLeaveForPreview = (): void => {
    window.clearTimeout(hoverTimerRef.current)
    if (stopActivePreview === stopPreview) stopActivePreview = null
    stopPreview()
  }

  const onMouseDown = (e: React.MouseEvent): void => {
    if (e.button !== 0) return
    press.current = { x: e.clientX, y: e.clientY, dragged: false }
  }
  const onMouseMove = (e: React.MouseEvent): void => {
    const p = press.current
    if (!p || p.dragged) return
    if (Math.hypot(e.clientX - p.x, e.clientY - p.y) > 5) {
      p.dragged = true
      startFileDrag(actions.dragPaths(file), e.currentTarget)
    }
  }
  const onMouseUp = (e: React.MouseEvent): void => {
    const p = press.current
    press.current = null
    if (e.button !== 0 || !p || p.dragged) return
    if (e.ctrlKey || e.metaKey || e.shiftKey) actions.select(file, e)
    else actions.open(file, index, e)
  }
  // Overlay buttons must not start a press on the tile (otherwise mouseup opens the viewer).
  const stop = (e: React.MouseEvent): void => e.stopPropagation()

  const cls = 'pg-tile' + (isSelected ? ' is-selected' : '') + (compact ? ' is-compact' : '')

  return (
    <div
      data-tile={file.path}
      className={cls}
      style={{ left: x, top: y, width: size, height: size }}
      onMouseDown={onMouseDown}
      onMouseMove={onMouseMove}
      onMouseUp={onMouseUp}
      onMouseEnter={onTileMouseEnter}
      onMouseLeave={() => { press.current = null; setHovered(false); onTileMouseLeaveForPreview() }}
      onContextMenu={e => actions.context(file, e)}
      title={
        folderMissing
          ? file.path + '\n\nThis file\u2019s folder is not where it was indexed. Use Locate folder to point DiskFrame at it.'
          : noAccess
            ? file.path + '\n\nThis file exists but could not be read.'
            : unavailable
              ? file.path + (noPreview ? '\n\nThis file is there, but no preview could be made from it.' : '\n\nNot found at this path.')
              : volumeOffline
                ? file.path + '\n\nThe drive holding this file is not connected.'
                : // A healthy tile used to carry no tooltip at all, which is
                  // fine until two of them are genuinely different files. A
                  // drive can hold the same filename, size, duration and frame
                  // in two folders - a camera transfer copied twice, say - and
                  // the grid then showed two identical tiles with nothing to
                  // tell them apart and no way to ask. The containing folder is
                  // what distinguishes them, so it is always available.
                  `${file.name}\n${parentFolder(file.path)}`
      }
    >
      <div className="pg-tile-inner">
        {showImg ? (
          <img
            ref={imgRef}
            key={src + ':' + attempt}
            src={src === usableThumb ? thumbUrl(src) : mediaUrl(src, file.volume_id)}
            decoding="async"
            draggable={false}
            onLoad={e => e.currentTarget.classList.add('pg-loaded')}
            // Retry a couple of times (the main process may simply have been
            // busy), then fall back thumbnail -> original -> placeholder rather
            // than dropping straight to a placeholder on the first failure.
            onError={() => {
              if (retriesRef.current < 2) {
                retriesRef.current++
                const delay = 400 * retriesRef.current
                window.clearTimeout(retryTimerRef.current)
                retryTimerRef.current = window.setTimeout(() => setAttempt(a => a + 1), delay)
                return
              }
              if (src === usableThumb) {
                setThumbFailed(true)
                // The catalogue names a thumbnail that is not on disk (lost, or
                // deleted along with a copy that shared it). Make it again, so
                // the next time this tile is drawn it is a thumbnail - not the
                // full-size original this tile falls back to meanwhile.
                if (!file.offline) window.api.prioritizeThumbnails({ visible: [file.path], prefetch: [] }).catch(() => {})
              } else setOriginalFailed(true)
            }}
          />
        ) : (
          <div
            className={
              'pg-placeholder' +
              (isVideo ? ' is-video' : isAudio ? ' is-audio' : DOC_EXTS.has(ext) ? ' is-doc' : '') +
              (unavailable ? ' is-unavailable' : '') +
              (volumeOffline ? ' is-offline' : '')
            }
            title={
              volumeOffline
                ? file.path + ' - drive not connected'
                : unavailable
                  ? file.path + (noPreview ? ' - no preview could be made from this file' : ' - unavailable, the file could not be read')
                  : undefined
            }
          >
            {volumeOffline ? (
              <Unplug size={compact ? 16 : 24} />
            ) : folderMissing || noAccess || unavailable ? (
              <AlertTriangle size={compact ? 16 : 24} />
            ) : isVideo ? (
              <Film size={compact ? 16 : 24} />
            ) : isAudio ? (
              <Music size={compact ? 16 : 24} />
            ) : DOC_EXTS.has(ext) ? (
              <FileText size={compact ? 16 : 24} />
            ) : (
              <ImageIcon size={compact ? 16 : 24} />
            )}
            {!compact && (
              <span>
                {volumeOffline
                  ? 'offline'
                  : folderMissing
                    ? 'folder moved'
                    : noAccess
                      ? 'no access'
                      : unavailable
                        ? noPreview
                          ? 'no preview'
                          : 'not found'
                        : ext.replace('.', '')}
              </span>
            )}
          </div>
        )}
        {file.offline && showImg && (
          // All Drives: its drive is not connected (or another drive has its
          // letter now). The thumbnail is the one made earlier, from this file.
          <div className="pg-offline-badge" title="Drive not connected">
            <Unplug size={compact ? 8 : 11} />
          </div>
        )}
        {isAudio && showImg && (
          // Cover art looks like any square photo; the note says it plays.
          <div className="pg-video-badge">
            <Music size={compact ? 8 : 10} color="#fff" />
          </div>
        )}
        {isVideo && showImg && !previewReady && (
          <div className="pg-video-badge">
            <Play size={compact ? 8 : 10} fill="#fff" stroke="none" />
          </div>
        )}
        {previewing && (
          <video
            className="pg-preview-video"
            style={{ opacity: previewReady ? 1 : 0 }}
            src={previewUrl(file.path)}
            muted
            autoPlay
            playsInline
            onLoadedData={() => setPreviewReady(true)}
            onTimeUpdate={e => { if (e.currentTarget.currentTime >= PREVIEW_MAX_SECONDS) stopPreview() }}
            onError={stopPreview}
          />
        )}
        {!compact && hovered && <div className="pg-name">{file.name}</div>}
      </div>
      {!compact && (hovered || isSelected) && (
        <div
          className="pg-check"
          onMouseDown={stop}
          onMouseUp={stop}
          onClick={e => {
            e.stopPropagation()
            actions.select(file, e)
          }}
        >
          {isSelected && <Check size={11} strokeWidth={3} />}
        </div>
      )}
      {!compact && (hovered || isFav) && (
        <div
          className={'pg-fav' + (isFav ? ' is-fav' : '')}
          onMouseDown={stop}
          onMouseUp={stop}
          onClick={e => {
            e.stopPropagation()
            actions.fav(file)
          }}
        >
          <Heart size={12} fill={isFav ? '#e11d2e' : 'none'} color={isFav ? '#e11d2e' : '#fff'} />
        </div>
      )}
      {compact && isFav && <div className="pg-fav-dot" />}
    </div>
  )
})

// ─── Grid ────────────────────────────────────────────────────────────────────
export interface PhotoGridProps {
  /** Group summary: sizes and offsets only, never the rows themselves. */
  groups: LibraryGroup[]
  /** Resident row for a global index, or undefined while its page loads. */
  getRow: (index: number) => ScannedFile | undefined
  /** Bumped when resident pages change; getRow is stable so this is the signal. */
  pageVersion: number
  /** Asks the library to keep this global index range resident. */
  ensureRange: (start: number, end: number) => void
  /** Label for a group key, formatted by the caller (locale stays out of SQL). */
  formatGroupKey: (key: string) => string
  selected: Set<string>
  favourites: Set<string>
  /** Preferred tile size in px (persisted). */
  tileSize: number
  onTileSizeCommit: (size: number) => void
  /** Pinched out past the densest level - caller coarsens the grouping. */
  onZoomOutBeyond: () => void
  /** Pinched in past the largest level - caller makes the grouping finer. */
  onZoomInBeyond?: () => void
  onOpen: (file: ScannedFile, index: number, e?: React.MouseEvent) => void
  onSelect: (file: ScannedFile, e: React.MouseEvent) => void
  onFav: (file: ScannedFile) => void
  onContextMenu: (file: ScannedFile, list: ScannedFile[], e: React.MouseEvent) => void
  onGroupCheckboxClick: (key: string, e: React.MouseEvent) => void
  /**
   * Drag selection on empty gallery space. `paths` is every file the marquee
   * touches now; `add` (Ctrl held) keeps what was selected before the drag.
   * Called as the marquee changes, and once more with `done` on release.
   */
  onMarquee?: (paths: string[], add: boolean, done: boolean) => void
  /** A plain click on empty gallery space. */
  onEmptyClick?: () => void
  scrollRequest: { key: string; nonce: number } | null
  /**
   * After a rearrangement (grouping, view order, sort): the row to bring back
   * and where. Arrives in the same render as the groups it refers to, and is
   * applied before paint - see galleryAnchor.ts.
   */
  anchorTarget?: AnchorTarget | null
  /** Filled with a function reporting what is at the top of the viewport, for the caller to capture before a rearrangement. */
  anchorProbeRef?: React.MutableRefObject<((mode: GalleryAnchor['mode']) => GalleryAnchor | null) | null>
  /** Bumped when thumbnails are patched into file objects in place. */
  thumbVersion: number
  hoverPreviewsEnabled: boolean
  /** Fired when the topmost visible section changes, for the floating date pill. */
  onVisibleKeyChange?: (key: string | null) => void
  /**
   * Fired on every scroll with true scroll progress (0 at the very top, 1 at
   * the very bottom), for the date scrubber's position indicator. Deliberately
   * not derived from "which section is at the top" - a short trailing group
   * (a handful of files after a long one) never reaches the top of a taller
   * viewport, so that signal gets permanently stuck on the second-to-last
   * group instead of ever reporting the last one.
   */
  onScrollFracChange?: (frac: number) => void
}

interface Pending {
  anchor: Anchor | null
  originY: number
  scrollTop: number
  residual: number
  oldRects: Map<string, DOMRect> | null
}

export default function PhotoGrid(props: PhotoGridProps): React.JSX.Element {
  const { groups, getRow, ensureRange, formatGroupKey, selected, favourites, tileSize, hoverPreviewsEnabled } = props

  const outerRef = useRef<HTMLDivElement>(null)
  const scrollerRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)

  const [viewport, setViewport] = useState({ width: 0, height: 0 })
  const [cols, setCols] = useState(0)
  const [scrollTop, setScrollTop] = useState(0)
  const scrollTopRef = useRef(0)
  scrollTopRef.current = scrollTop
  // Which way the viewport is travelling, for prefetch ranking only. A ref, not
  // state: it must not trigger a render of its own, and the band is recomputed
  // during render anyway. Small movements leave it alone so that settling or a
  // one-pixel jitter does not flip the bias back and forth.
  const scrollDirRef = useRef<ScrollDirection>('none')
  const lastDirTopRef = useRef(0)

  const gridWidth = Math.max(0, viewport.width - PAD_X * 2)
  const effectiveCols = cols || (gridWidth > 0 ? colsFor(gridWidth, tileSize) : 1)

  const layout = useMemo(
    () => buildLayout(groups, Math.max(gridWidth, 1), effectiveCols),
    [groups, gridWidth, effectiveCols]
  )
  const layoutRef = useRef(layout)
  layoutRef.current = layout

  // Latest props for stable callbacks (keeps tiles memoized).
  const propsRef = useRef(props)
  propsRef.current = props

  const actions = useMemo<GridActions>(
    () => ({
      open: (f, i, e) => propsRef.current.onOpen(f, i, e),
      select: (f, e) => propsRef.current.onSelect(f, e),
      fav: f => propsRef.current.onFav(f),
      context: (f, e) => propsRef.current.onContextMenu(f, [f], e),
      dragPaths: f => {
        const sel = propsRef.current.selected
        return sel.has(f.path) ? [...sel] : [f.path]
      }
    }),
    []
  )

  // ── Tile-size preference ↔ columns ──
  const lastEmittedRef = useRef<number | null>(null)
  useEffect(() => {
    if (gridWidth <= 0) return
    if (lastEmittedRef.current === tileSize) return
    setCols(colsFor(gridWidth, tileSize))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tileSize])

  const emitTimer = useRef<number | undefined>(undefined)
  const emitTileSize = useCallback((c: number, w: number) => {
    window.clearTimeout(emitTimer.current)
    emitTimer.current = window.setTimeout(() => {
      const size = Math.round(tileFor(w, c))
      lastEmittedRef.current = size
      propsRef.current.onTileSizeCommit(size)
    }, 400)
  }, [])
  useEffect(() => () => window.clearTimeout(emitTimer.current), [])

  // ── Pending commit (anchor + FLIP), applied after React renders the new layout ──
  const pendingRef = useRef<Pending | null>(null)
  const scaleRef = useRef(1)
  const originRef = useRef({ x: 0, y: 0 })

  const setScale = useCallback((s: number, animate: boolean) => {
    const el = scrollerRef.current
    if (!el) return
    scaleRef.current = s
    el.style.transition = animate ? 'transform 260ms cubic-bezier(0.2, 0.8, 0.2, 1)' : 'none'
    el.style.transformOrigin = `${originRef.current.x}px ${originRef.current.y}px`
    el.style.transform = s === 1 ? '' : `scale(${s})`
  }, [])

  const captureRects = (): Map<string, DOMRect> => {
    const map = new Map<string, DOMRect>()
    contentRef.current?.querySelectorAll<HTMLElement>('[data-tile]').forEach(el => {
      map.set(el.dataset.tile!, el.getBoundingClientRect())
    })
    return map
  }

  const commitCols = useCallback(
    (newCols: number, residual: number, flip: boolean) => {
      const scroller = scrollerRef.current
      const old = layoutRef.current
      if (!scroller || newCols === old.cols || gridWidth <= 0) return
      const o = originRef.current
      const anchor = anchorAt(old, o.x, scroller.scrollTop + o.y)
      const next = buildLayout(propsRef.current.groups, gridWidth, newCols)
      let top = scroller.scrollTop
      if (anchor) {
        const p = anchorContentPoint(next, anchor)
        if (p) top = p.y - o.y
      }
      top = clamp(top, 0, Math.max(0, next.height - scroller.clientHeight))
      pendingRef.current = {
        anchor,
        originY: o.y,
        scrollTop: top,
        residual,
        oldRects: flip ? captureRects() : null
      }
      setScrollTop(top)
      setCols(newCols)
      emitTileSize(newCols, gridWidth)
    },
    [gridWidth, emitTileSize]
  )

  useLayoutEffect(() => {
    const pending = pendingRef.current
    const scroller = scrollerRef.current
    if (!pending || !scroller) return
    pendingRef.current = null
    scroller.scrollTop = pending.scrollTop
    setScale(pending.residual, false)
    const oldRects = pending.oldRects
    if (!oldRects) return
    const s = pending.residual
    const els = [...(contentRef.current?.querySelectorAll<HTMLElement>('[data-tile]') ?? [])]
    // Every position is read before any animation starts. Reading one tile's
    // rect after starting the previous tile's animation forced a fresh style
    // and layout pass per tile - measured as 280-400ms frames on each zoom step.
    const afterRects = els.map(el => (oldRects.has(el.dataset.tile!) ? el.getBoundingClientRect() : null))
    els.forEach((el, i) => {
      const before = oldRects.get(el.dataset.tile!)
      if (!before) {
        el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 220, easing: 'ease-out' })
        return
      }
      const after = afterRects[i]!
      if (after.width === 0) return
      const dx = (before.left - after.left) / s
      const dy = (before.top - after.top) / s
      const k = before.width / after.width
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5 && Math.abs(k - 1) < 0.01) return
      el.animate(
        [{ transform: `translate(${dx}px, ${dy}px) scale(${k})` }, { transform: 'translate(0, 0) scale(1)' }],
        { duration: 300, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' }
      )
    })
  })

  // ── Viewport size (keeps the top-left photo in place on resize) ──
  const viewportRef = useRef(viewport)
  viewportRef.current = viewport
  useLayoutEffect(() => {
    const outer = outerRef.current
    if (!outer) return
    const measure = (): void => {
      const scroller = scrollerRef.current
      const width = scroller ? scroller.clientWidth : outer.clientWidth
      const height = outer.clientHeight
      const prev = viewportRef.current
      if (prev.width === width && prev.height === height) return
      if (prev.width !== width && prev.width > 0 && scroller) {
        const old = layoutRef.current
        const newGridWidth = Math.max(1, width - PAD_X * 2)
        const anchor = anchorAt(old, PAD_X + 1, scroller.scrollTop + PAD_TOP)
        // Keep the same tile size; the column count adapts to the new width.
        const c = colsFor(newGridWidth, old.tile)
        const next = buildLayout(propsRef.current.groups, newGridWidth, c)
        const p = anchor && anchorContentPoint(next, { ...anchor, fx: 0, fy: 0 })
        if (anchor && p) {
          const top = Math.max(0, p.y - PAD_TOP - (anchor.index === 0 ? HEADER_H : 0))
          pendingRef.current = { anchor, originY: 0, scrollTop: top, residual: 1, oldRects: null }
          setScrollTop(top)
        }
        setCols(c)
      }
      viewportRef.current = { width, height }
      setViewport({ width, height })
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(outer)
    return () => ro.disconnect()
  }, [])

  // ── Scroll tracking (one state update per frame) ──
  useEffect(() => {
    const el = scrollerRef.current
    if (!el) return
    let raf = 0
    let settleTimer: number | undefined
    const onScroll = (): void => {
      // Tiles take no pointer input while the grid is moving. A wheel scroll
      // leaves the cursor parked over the grid, so every tile sliding under it
      // was hovered for a frame: a hit test, mouseenter/leave, a React update
      // mounting the name/check/heart overlay and a hover transition promoting
      // a compositor layer, then all of it undone. Measured on a fast scroll:
      // input acknowledgement p50 222ms -> 96ms with tiles inert. Hover (and
      // the video preview it arms) comes back once scrolling has stopped.
      el.classList.add('is-scrolling')
      window.clearTimeout(settleTimer)
      settleTimer = window.setTimeout(() => el.classList.remove('is-scrolling'), 150)
      if (raf) return
      raf = requestAnimationFrame(() => {
        raf = 0
        setScrollTop(el.scrollTop)
        // Remember the position so it survives this grid being unmounted -
        // visiting Settings and coming back used to drop the user at the top.
        // Not before the restore has run: a freshly mounted scroller emits a
        // scroll at 0 as its content grows, which would erase the target.
        if (restoredRef.current) lastGalleryScrollTop = el.scrollTop
      })
    }
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      el.removeEventListener('scroll', onScroll)
      cancelAnimationFrame(raf)
      window.clearTimeout(settleTimer)
    }
  }, [])

  // Restore the remembered position once, on mount, before paint so there is
  // no visible jump from the top.
  const restoredRef = useRef(false)
  // Read at the first render of this instance, before any scroll event of it.
  const wantRef = useRef(lastGalleryScrollTop)
  useLayoutEffect(() => {
    if (restoredRef.current) return
    const el = scrollerRef.current
    const want = wantRef.current
    if (!el || want <= 0) {
      restoredRef.current = true
      return
    }
    // The layout has to be tall enough to actually hold the target, not just
    // scrollable - restoring into a half-built layout gets clamped back to 0.
    if (el.scrollHeight - el.clientHeight < want) return
    el.scrollTop = want
    setScrollTop(want)
    restoredRef.current = true
  })

  // Changing the grouping rebuilds the section layout, often to a very
  // different height. When the content shrinks the browser clamps scrollTop
  // silently - no scroll event - so the virtualiser went on rendering rows
  // from an offset that no longer exists and the grid came up blank until the
  // user scrolled. Resync from the element whenever the height changes.
  //
  // Keyed on the height alone. It used to run after every render while
  // scrolling too: reading scrollTop straight after a commit forces a
  // synchronous layout of the freshly mounted tiles, and the scroll state lags
  // the element by a frame, so it nearly always set state again - a second full
  // grid render per frame. Measured as the single hottest function in the
  // renderer during fast scrolling.
  useLayoutEffect(() => {
    // Not while the restore above is still waiting for a tall enough layout,
    // or this would sync the state to the 0 it is trying to move away from.
    if (!restoredRef.current) return
    const el = scrollerRef.current
    if (el && el.scrollTop !== scrollTopRef.current) setScrollTop(el.scrollTop)
  }, [layout.height])

  // ── Keeping the user's place across a rearrangement ──
  // What is at the top of the viewport: the first tile row at least half on
  // screen (a sliver of the row above is not what the user is looking at),
  // its first file, and how far down its tile sits.
  // The caller captures this just before changing grouping/order/sort.
  const anchorProbeRef = props.anchorProbeRef
  useEffect(() => {
    if (!anchorProbeRef) return
    const probe = (mode: GalleryAnchor['mode']): GalleryAnchor | null => {
      const el = scrollerRef.current
      const lay = layoutRef.current
      if (!el || lay.sections.length === 0 || lay.cols <= 0) return null
      const top = el.scrollTop
      let si = Math.min(firstSectionAfter(lay.sections, top), lay.sections.length - 1)
      let s = lay.sections[si]
      let row = top <= s.rowsTop ? 0 : Math.floor((top - s.rowsTop) / lay.pitch)
      if (s.rowsTop + row * lay.pitch + lay.tile / 2 <= top) row++
      if (row >= s.rows) {
        if (si + 1 < lay.sections.length) {
          s = lay.sections[++si]
          row = 0
        } else row = s.rows - 1
      }
      const abs = cellRows(s, row * lay.cols).start
      const f = propsRef.current.getRow(abs)
      const g = propsRef.current.groups.find((x) => x.key === s.key)
      return {
        path: f?.path ?? null,
        volumeId: f?.volume_id ?? null,
        // A skeleton tile has no row yet; its group's date still finds the place.
        date: f?.date ?? g?.maxDate ?? null,
        offsetPx: s.rowsTop + row * lay.pitch - top,
        mode
      }
    }
    anchorProbeRef.current = probe
    return () => {
      if (anchorProbeRef.current === probe) anchorProbeRef.current = null
    }
  }, [anchorProbeRef])

  // Applied in a layout effect, in the render that brings the new groups, so
  // the new arrangement is never painted at the old offset (or at the top)
  // first. Exact geometry from the layout arithmetic - no rows, no DOM reads.
  // A grid mounted later (back from Timeline or Settings) treats the target
  // that already exists as handled: it belongs to the arrangement the user
  // has since scrolled away from, and the mount restore owns that position.
  const appliedAnchorRef = useRef<number | null>(props.anchorTarget?.nonce ?? null)
  useLayoutEffect(() => {
    const t = props.anchorTarget
    const el = scrollerRef.current
    if (!t || !el || gridWidth <= 0 || appliedAnchorRef.current === t.nonce) return
    appliedAnchorRef.current = t.nonce
    const si = sectionOfRow(layout.sections, t.row)
    if (si < 0) return
    const s = layout.sections[si]
    let top: number
    if (t.toGroupTop) top = s.top - PAD_TOP
    else {
      const cell = cellOfRow(s, t.row - s.offset)
      top = s.rowsTop + Math.floor(cell / layout.cols) * layout.pitch - t.offsetPx
    }
    top = clamp(Math.round(top), 0, Math.max(0, layout.height - el.clientHeight))
    el.scrollTop = top
    // This IS the position now; a pending mount restore must not override it.
    restoredRef.current = true
    lastGalleryScrollTop = top
    setScrollTop(top)
  }, [props.anchorTarget, layout, gridWidth])

  // ── Pinch / ctrl+wheel zoom ──
  const gesture = useRef({ active: false, raw: 1, endTimer: 0 as number | undefined, lastStep: 0, startedAtDensest: false, startedAtLargest: false, edgeNotches: 0, edgeNotchesIn: 0 })

  const neighbours = useCallback((): { bigger?: number; denser?: number } => {
    const levels = levelsFor(gridWidth)
    const c = layoutRef.current.cols
    let bigger: number | undefined
    let denser: number | undefined
    for (const l of levels) {
      if (l < c) bigger = l
      else if (l > c && denser === undefined) denser = l
    }
    return { bigger, denser }
  }, [gridWidth])

  const pointerToLocal = (clientX: number, clientY: number): { x: number; y: number } => {
    const r = outerRef.current!.getBoundingClientRect()
    return { x: clientX - r.left, y: clientY - r.top }
  }

  const beginGesture = useCallback(
    (clientX: number, clientY: number) => {
      const g = gesture.current
      window.clearTimeout(g.endTimer)
      if (g.active) return
      g.active = true
      const nb = neighbours()
      g.startedAtDensest = nb.denser === undefined
      g.startedAtLargest = nb.bigger === undefined
      const el = scrollerRef.current
      // If a settle animation is running, continue from the scale currently on screen.
      if (el && scaleRef.current !== 1) {
        const current = new DOMMatrix(getComputedStyle(el).transform === 'none' ? undefined : getComputedStyle(el).transform).a
        g.raw = current || 1
        setScale(g.raw, false)
      } else {
        g.raw = 1
        originRef.current = pointerToLocal(clientX, clientY)
      }
    },
    [setScale, neighbours]
  )

  const updateGesture = useCallback(
    (factor: number) => {
      const g = gesture.current
      g.raw = clamp(g.raw * factor, 0.3, 4)
      const tile = layoutRef.current.tile
      const visual = tile * g.raw
      const { bigger, denser } = neighbours()
      if (bigger !== undefined) {
        const tb = tileFor(gridWidth, bigger)
        if (visual > Math.sqrt(tile * tb)) {
          g.raw = visual / tb
          commitCols(bigger, g.raw, true)
          return
        }
      }
      if (denser !== undefined) {
        const td = tileFor(gridWidth, denser)
        if (visual < Math.sqrt(tile * td)) {
          g.raw = visual / td
          commitCols(denser, g.raw, true)
          return
        }
      }
      // Rubber-band at the ends.
      let shown = g.raw
      if (bigger === undefined && g.raw > 1) shown = 1 + Math.min(0.25, (g.raw - 1) * 0.35)
      if (denser === undefined && g.raw < 1) shown = 1 - Math.min(0.2, (1 - g.raw) * 0.35)
      setScale(shown, false)
    },
    [commitCols, gridWidth, neighbours, setScale]
  )

  const endGesture = useCallback(() => {
    const g = gesture.current
    if (!g.active) return
    g.active = false
    const { denser, bigger } = neighbours()
    // Only change grouping if the pinch *started* at that end, so one long
    // pinch doesn't fly through every zoom level and several grouping levels.
    const pinchedPastDense = g.startedAtDensest && denser === undefined && g.raw < 0.8
    const pinchedPastLarge = g.startedAtLargest && bigger === undefined && g.raw > 1.25
    g.raw = 1
    setScale(1, true)
    if (pinchedPastDense) propsRef.current.onZoomOutBeyond()
    else if (pinchedPastLarge) propsRef.current.onZoomInBeyond?.()
  }, [neighbours, setScale])

  const stepZoom = useCallback(
    (dir: 'in' | 'out', clientX: number, clientY: number) => {
      const now = performance.now()
      const g = gesture.current
      if (now - g.lastStep < 160) return
      g.lastStep = now
      const { bigger, denser } = neighbours()
      originRef.current = pointerToLocal(clientX, clientY)
      const target = dir === 'in' ? bigger : denser
      if (target === undefined) {
        // Two notches at the end of the range before the grouping changes.
        // One notch would flip grouping on an ordinary overscroll.
        if (dir === 'out') {
          g.edgeNotchesIn = 0
          if (++g.edgeNotches >= 2) {
            g.edgeNotches = 0
            propsRef.current.onZoomOutBeyond()
          }
        } else {
          g.edgeNotches = 0
          if (++g.edgeNotchesIn >= 2) {
            g.edgeNotchesIn = 0
            propsRef.current.onZoomInBeyond?.()
          } else {
            setScale(1.04, false)
            requestAnimationFrame(() => setScale(1, true))
          }
        }
        return
      }
      g.edgeNotches = 0
      g.edgeNotchesIn = 0
      commitCols(target, 1, true)
    },
    [commitCols, neighbours, setScale]
  )

  const handlersRef = useRef({ beginGesture, updateGesture, endGesture, stepZoom })
  handlersRef.current = { beginGesture, updateGesture, endGesture, stepZoom }

  useEffect(() => {
    const outer = outerRef.current
    if (!outer) return
    // Passive, so plain scrolling never waits for this thread. A listener that
    // may call preventDefault makes the browser hold every wheel event until
    // the page has answered it - measured as a 74 ms median wait per event
    // during a fast scroll, 54 ms with this passive. Nothing is lost: with
    // Ctrl held (or a trackpad pinch, which arrives the same way) the wheel
    // does not scroll, and Electron does not zoom the page on it either.
    const onWheel = (e: WheelEvent): void => {
      if (!e.ctrlKey) return
      const h = handlersRef.current
      // Mouse wheels send large integer line/notch deltas; trackpad pinch sends small fractional ones.
      const isNotch = e.deltaMode !== 0 || (Math.abs(e.deltaY) >= 50 && Number.isInteger(e.deltaY))
      if (isNotch) {
        h.stepZoom(e.deltaY > 0 ? 'out' : 'in', e.clientX, e.clientY)
        return
      }
      h.beginGesture(e.clientX, e.clientY)
      h.updateGesture(Math.exp(-clamp(e.deltaY, -25, 25) * 0.012))
      const g = gesture.current
      g.endTimer = window.setTimeout(() => handlersRef.current.endGesture(), 140)
    }

    // Touchscreen pinch
    const touches = new Map<number, { x: number; y: number }>()
    let lastDist = 0
    const dist = (): number => {
      const [a, b] = [...touches.values()]
      return Math.hypot(a.x - b.x, a.y - b.y)
    }
    const onPointerDown = (e: PointerEvent): void => {
      if (e.pointerType !== 'touch') return
      touches.set(e.pointerId, { x: e.clientX, y: e.clientY })
      if (touches.size === 2) {
        const [a, b] = [...touches.values()]
        handlersRef.current.beginGesture((a.x + b.x) / 2, (a.y + b.y) / 2)
        lastDist = dist()
      }
    }
    const onPointerMove = (e: PointerEvent): void => {
      if (!touches.has(e.pointerId)) return
      touches.set(e.pointerId, { x: e.clientX, y: e.clientY })
      if (touches.size === 2 && lastDist > 0) {
        const d = dist()
        handlersRef.current.updateGesture(d / lastDist)
        lastDist = d
      }
    }
    const onPointerUp = (e: PointerEvent): void => {
      if (!touches.delete(e.pointerId)) return
      if (touches.size < 2 && lastDist > 0) {
        lastDist = 0
        handlersRef.current.endGesture()
      }
    }

    outer.addEventListener('wheel', onWheel, { passive: true })
    outer.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('pointerup', onPointerUp)
    window.addEventListener('pointercancel', onPointerUp)
    return () => {
      outer.removeEventListener('wheel', onWheel)
      outer.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('pointercancel', onPointerUp)
      window.clearTimeout(gesture.current.endTimer)
    }
  }, [])

  // ── External "scroll to group" requests (e.g. clicking a year) ──
  const handledRequest = useRef<number | null>(null)
  useEffect(() => {
    const req = props.scrollRequest
    if (!req || gridWidth <= 0 || handledRequest.current === req.nonce) return
    handledRequest.current = req.nonce
    const s = layoutRef.current.sections.find(sec => sec.key === req.key)
    // Deliberately instant. A smooth scroll across the content walks every row
    // between here and the target, mounting (and decoding a thumbnail for)
    // each one on the way past - the opposite of what a date jump is for.
    // Section offsets come from the layout arithmetic, so the destination is
    // exact without touching any intervening file.
    if (s) scrollerRef.current?.scrollTo({ top: Math.max(0, s.top - PAD_TOP), behavior: 'auto' })
  }, [props.scrollRequest, gridWidth])

  // ── Visible range ──
  // Buffer of ~2 rows each direction, not a fraction of viewport height - the
  // previous 0.6*viewport formula kept 5+ rows mounted each way, and every
  // extra mounted tile is a decoded thumbnail Chromium's renderer process
  // holds in its image/compositor cache (measured: this was the dominant
  // driver of multi-GB renderer growth during scrolling, not a JS heap leak).
  if (Math.abs(scrollTop - lastDirTopRef.current) > layout.pitch / 2) {
    scrollDirRef.current = scrollTop > lastDirTopRef.current ? 'down' : 'up'
    lastDirTopRef.current = scrollTop
  }

  const overscan = 2 * layout.pitch
  const y0 = scrollTop - overscan
  const y1 = scrollTop + viewport.height + overscan
  const headers: React.ReactNode[] = []
  const tiles: React.ReactNode[] = []
  const visiblePaths: string[] = []
  const visibleThumblessPaths: string[] = []
  // Mounted but outside the viewport (the overscan rows). Asked for after the
  // tiles actually on screen: in render order the rows ABOVE the viewport came
  // first, and after a timeline jump the generation slots spent their first
  // seconds on tiles nobody could see.
  const overscanThumblessPaths: string[] = []
  // Global index range actually on screen. Only these pages are kept resident.
  let rangeStart = Infinity
  let rangeEnd = -Infinity
  if (gridWidth > 0) {
    for (let si = firstSectionAfter(layout.sections, y0); si < layout.sections.length; si++) {
      const s = layout.sections[si]
      if (s.top > y1) break
      if (s.top + HEADER_H > y0) {
        headers.push(
          <div key={'h:' + s.key} className="pg-header" style={{ top: s.top, left: PAD_X, right: PAD_X, height: HEADER_H }}>
            <div className="pg-header-title">{formatGroupKey(s.key)}</div>
            <div className="pg-header-count">{s.count.toLocaleString()} items</div>
            <button
              className="pg-header-select"
              onClick={e => props.onGroupCheckboxClick(s.key, e)}
            >
              Select
            </button>
          </div>
        )
      }
      const r0 = clamp(Math.floor((y0 - s.rowsTop) / layout.pitch), 0, s.rows)
      const r1 = clamp(Math.floor((y1 - s.rowsTop) / layout.pitch), -1, s.rows - 1)
      const end = Math.min(s.cells, (r1 + 1) * layout.cols)
      const from = r0 * layout.cols
      if (end > from) {
        // A compact cell stands for up to four rows, so the range the pages
        // must cover is wider than the cell indices.
        const first = cellRows(s, from)
        const last = cellRows(s, end - 1)
        rangeStart = Math.min(rangeStart, first.start)
        rangeEnd = Math.max(rangeEnd, last.start + Math.max(0, last.count - 1))
      }
      for (let i = from; i < end; i++) {
        const p = tilePos(layout, s, i)
        const span = cellRows(s, i)

        if (i >= s.mediaCount) {
          const cellFiles: ScannedFile[] = []
          for (let k = 0; k < span.count; k++) {
            const row = getRow(span.start + k)
            if (row) cellFiles.push(row)
          }
          if (cellFiles.length === 0) {
            tiles.push(
              <div
                key={'skel:' + span.start}
                className="pg-tile is-skeleton"
                style={{ left: p.x, top: p.y, width: layout.tile, height: layout.tile }}
              />
            )
            continue
          }
          for (const f of cellFiles) visiblePaths.push(f.path)
          tiles.push(
            <CompactCell
              key={'doc:' + cellFiles[0].path}
              files={cellFiles}
              firstIndex={span.start}
              x={p.x}
              y={p.y}
              size={layout.tile}
              selected={selected}
              favourites={favourites}
              actions={actions}
            />
          )
          continue
        }

        const globalIndex = span.start
        const f = getRow(globalIndex)
        if (!f) {
          // The page covering this index has not arrived yet. A sized, inert
          // placeholder keeps the geometry exact so nothing shifts when it does.
          tiles.push(
            <div
              key={'skel:' + globalIndex}
              className="pg-tile is-skeleton"
              style={{ left: p.x, top: p.y, width: layout.tile, height: layout.tile }}
            />
          )
          continue
        }
        visiblePaths.push(f.path)
        if (!f.thumb) {
          const onScreen = p.y + layout.tile > scrollTop && p.y < scrollTop + viewport.height
          ;(onScreen ? visibleThumblessPaths : overscanThumblessPaths).push(f.path)
        }
        tiles.push(
          <GridTile
            key={f.path}
            file={f}
            x={p.x}
            y={p.y}
            size={layout.tile}
            isSelected={selected.has(f.path)}
            isFav={favourites.has(f.path)}
            thumb={f.thumb}
            actions={actions}
            hoverPreviewsEnabled={hoverPreviewsEnabled}
            index={globalIndex}
          />
        )
      }
    }
  }
  visibleThumblessPaths.push(...overscanThumblessPaths)

  // ── Prefetch band ──
  //
  // A band of PREFETCH_ROWS rows above and below the mounted range. Nothing in
  // it is mounted - the mount overscan stays at 2 rows, because every mounted
  // tile is a decoded bitmap the renderer holds - but its rows are made
  // resident and its thumbnails are generated at lower priority, so scrolling
  // into them finds pictures rather than placeholders.
  const PREFETCH_ROWS = 30
  const bandCells = PREFETCH_ROWS * layout.cols
  const prefetchStart = Math.max(0, rangeStart - bandCells)
  const prefetchEnd = rangeEnd + bandCells

  // Ask for the pages covering the band, not just what is on screen. Eviction
  // is distance-based against this same window, so a page about to be read is
  // never the one dropped. Requests for a superseded query are discarded by the
  // library hook, so fast scrolling and drive switches cannot paint stale rows.
  useEffect(() => {
    if (rangeEnd >= rangeStart) ensureRange(prefetchStart, prefetchEnd)
  }, [prefetchStart, prefetchEnd, rangeStart, rangeEnd, ensureRange])

  // Thumbless paths in the band, excluding what is already on screen (those are
  // the visible tier). Reads only resident rows - a row whose page has not
  // arrived simply is not asked for yet, and the next pass picks it up.
  //
  // Computed when the request is sent, not on every render: it walks and sorts
  // the whole band (500-800 rows), and while scrolling the grid renders every
  // frame but only asks once the screen has settled.
  const bandRef = useRef({ prefetchStart, prefetchEnd, rangeStart, rangeEnd, visibleThumblessPaths })
  bandRef.current = { prefetchStart, prefetchEnd, rangeStart, rangeEnd, visibleThumblessPaths }
  const bandThumbless = (): string[] => {
    const { prefetchStart, prefetchEnd, rangeStart, rangeEnd, visibleThumblessPaths } = bandRef.current
    if (rangeEnd < rangeStart) return []
    const onScreen = new Set(visibleThumblessPaths)
    const candidates: BandCandidate[] = []
    for (let i = prefetchStart; i <= prefetchEnd; i++) {
      if (i >= rangeStart && i <= rangeEnd) continue
      const r = getRow(i)
      if (r && !r.thumb && !onScreen.has(r.path)) candidates.push({ index: i, path: r.path })
    }
    // Ranked by distance from the viewport, with the direction of travel
    // discounted rather than the other side dropped - see thumbBand.ts. Index
    // order would make a downward scroll wait on rows already behind it.
    return orderBand(candidates, rangeStart, rangeEnd, scrollDirRef.current)
  }

  // Bump thumbnail generation for whatever's on screen right now ahead of the
  // background backfill queue, instead of waiting for it to reach these files
  // in DB order. Debounced so fast scrolling doesn't spam IPC calls.
  //
  // Keyed on which files are on screen, NOT on which of them still lack a
  // thumbnail. The main process treats each call as superseding the last and
  // abandons the batch it was working on, so keying this on the thumbless set
  // was self-defeating: every thumbnail that arrived shrank the set, re-ran
  // this effect, and cancelled generation of the rest. Fast formats finished
  // and slow ones never did - a screen of videos (seconds of ffmpeg each) was
  // cancelled by every photo that completed beside it and stayed blank.
  const visiblePathsKey = visiblePaths.join('|')
  const visibleThumblessRef = useRef<string[]>(visibleThumblessPaths)
  visibleThumblessRef.current = visibleThumblessPaths
  useEffect(() => {
    if (!visiblePathsKey) return
    const t = window.setTimeout(() => {
      // Read at fire time: thumbnails that landed during the debounce are
      // already excluded, without that exclusion re-triggering the effect.
      const visible = visibleThumblessRef.current
      const prefetch = bandThumbless()
      if (visible.length || prefetch.length) {
        window.api.prioritizeThumbnails({ visible, prefetch }).catch(() => {})
      }
    }, 250)
    return () => window.clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visiblePathsKey])

  // ── Drag selection (marquee) ──
  // Pointer down on empty space (not a tile, header control or button), drag,
  // and every tile the rectangle touches is selected; Ctrl keeps the earlier
  // selection. Mouse only: touch and pen keep scrolling the grid. The pointer
  // is captured, so the drag survives leaving the grid, and near the top or
  // bottom edge the grid scrolls and the rectangle grows with it.
  const [marquee, setMarquee] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null)
  const dragRef = useRef<{
    id: number
    x0: number
    y0: number
    cx: number
    cy: number
    add: boolean
    active: boolean
    key: string
    raf: number
  } | null>(null)

  const marqueeHits = useCallback((x0: number, y0: number, x1: number, y1: number): { paths: string[]; key: string } => {
    const spans = rowsInRect(layoutRef.current, x0, y0, x1, y1)
    const paths: string[] = []
    let lo = Infinity
    let hi = -1
    let missing = false
    for (const sp of spans) {
      for (let k = 0; k < sp.count; k++) {
        const row = propsRef.current.getRow(sp.start + k)
        if (row) paths.push(row.path)
        else {
          missing = true
          lo = Math.min(lo, sp.start + k)
          hi = Math.max(hi, sp.start + k)
        }
      }
    }
    // Rows not paged in yet (a long auto-scroll): ask for them; the drag is
    // re-evaluated when they arrive (pageVersion below).
    if (missing) propsRef.current.ensureRange(lo, hi)
    return { paths, key: paths.length + ':' + (paths[0] ?? '') + ':' + (paths[paths.length - 1] ?? '') }
  }, [])

  const updateMarquee = useCallback(
    (done: boolean) => {
      const d = dragRef.current
      const content = contentRef.current
      if (!d || !content) return
      const r = content.getBoundingClientRect()
      const x1 = d.cx - r.left
      const y1 = clamp(d.cy - r.top, 0, layoutRef.current.height)
      setMarquee({ x0: d.x0, y0: d.y0, x1, y1 })
      const { paths, key } = marqueeHits(d.x0, d.y0, x1, y1)
      if (done || key !== d.key) {
        d.key = key
        propsRef.current.onMarquee?.(paths, d.add, done)
      }
    },
    [marqueeHits]
  )

  const autoScroll = useCallback(() => {
    const d = dragRef.current
    const scroller = scrollerRef.current
    if (!d || !d.active || !scroller) return
    const r = scroller.getBoundingClientRect()
    const EDGE = 48
    let dy = 0
    if (d.cy < r.top + EDGE) dy = -Math.ceil((r.top + EDGE - d.cy) / 3)
    else if (d.cy > r.bottom - EDGE) dy = Math.ceil((d.cy - (r.bottom - EDGE)) / 3)
    if (dy !== 0) {
      const before = scroller.scrollTop
      scroller.scrollTop = before + clamp(dy, -28, 28)
      if (scroller.scrollTop !== before) updateMarquee(false)
    }
    d.raf = requestAnimationFrame(autoScroll)
  }, [updateMarquee])

  const onGridPointerDown = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (e.button !== 0 || e.pointerType !== 'mouse') return
    const target = e.target as HTMLElement
    // Tiles, compact cells and every control keep their own click behaviour.
    if (target.closest('.pg-tile, .pg-doc-cell, button, a, input, select, textarea, [role="checkbox"], [role="button"]')) return
    const content = contentRef.current
    if (!content) return
    const r = content.getBoundingClientRect()
    // The scrollbar is part of the scroller but not of the content.
    if (e.clientX > r.right) return
    e.preventDefault() // no text selection, no native drag
    e.currentTarget.setPointerCapture(e.pointerId)
    dragRef.current = {
      id: e.pointerId,
      x0: e.clientX - r.left,
      y0: e.clientY - r.top,
      cx: e.clientX,
      cy: e.clientY,
      add: e.ctrlKey || e.metaKey,
      active: false,
      key: '',
      raf: 0
    }
  }
  const onGridPointerMove = (e: React.PointerEvent<HTMLDivElement>): void => {
    const d = dragRef.current
    if (!d || d.id !== e.pointerId) return
    d.cx = e.clientX
    d.cy = e.clientY
    if (!d.active) {
      const content = contentRef.current
      if (!content) return
      const r = content.getBoundingClientRect()
      if (Math.hypot(e.clientX - r.left - d.x0, e.clientY - r.top - d.y0) < 5) return
      d.active = true
      d.raf = requestAnimationFrame(autoScroll)
    }
    updateMarquee(false)
  }
  const endDrag = (e: React.PointerEvent<HTMLDivElement>, cancelled: boolean): void => {
    const d = dragRef.current
    if (!d || d.id !== e.pointerId) return
    cancelAnimationFrame(d.raf)
    // Settle first, release after: releasing fires lostpointercapture, which
    // lands here again and must find the drag already over. A cancelled drag
    // keeps what the rectangle covered, and still tells the caller it ended.
    if (d.active) updateMarquee(true)
    else if (!cancelled && !e.ctrlKey && !e.metaKey && !e.shiftKey) propsRef.current.onEmptyClick?.()
    dragRef.current = null
    setMarquee(null)
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId)
  }
  // Rows that arrive mid-drag join the selection without another mouse move.
  useEffect(() => {
    if (dragRef.current?.active) updateMarquee(false)
  }, [props.pageVersion, updateMarquee])
  useEffect(() => () => cancelAnimationFrame(dragRef.current?.raf ?? 0), [])

  // Floating date pill: names the section under the top edge once its own header has scrolled away.
  const probe = layout.sections[firstSectionAfter(layout.sections, scrollTop + PAD_TOP)]
  const topSection = probe && probe.top < scrollTop - 4 ? probe : undefined

  const lastReportedKeyRef = useRef<string | null | undefined>(undefined)
  useEffect(() => {
    const key = probe?.key ?? null
    if (lastReportedKeyRef.current === key) return
    lastReportedKeyRef.current = key
    props.onVisibleKeyChange?.(key)
  })

  // True scroll progress, not "which section's header is at the top" - the
  // latter can never reach a short trailing group once the viewport is
  // taller than that group's own content, since nothing pushes its header up
  // past the top edge. 0 and 1 are always reachable: at max scroll,
  // scrollTop equals exactly layout.height - viewport.height (browsers clamp
  // to that), so frac is exactly 1 there regardless of section sizes.
  const scrollableHeight = Math.max(1, layout.height - viewport.height)
  const scrollFrac = viewport.height > 0 ? Math.max(0, Math.min(1, scrollTop / scrollableHeight)) : 0
  useEffect(() => {
    props.onScrollFracChange?.(scrollFrac)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scrollFrac])

  return (
    <div ref={outerRef} className="pg-outer">
      <div
        ref={scrollerRef}
        className={'pg-scroller' + (marquee ? ' is-marquee' : '')}
        onPointerDown={onGridPointerDown}
        onPointerMove={onGridPointerMove}
        onPointerUp={(e) => endDrag(e, false)}
        onPointerCancel={(e) => endDrag(e, true)}
        onLostPointerCapture={(e) => endDrag(e, true)}
      >
        <div ref={contentRef} className="pg-content" style={{ height: layout.height }}>
          {headers}
          {tiles}
          {marquee && (
            <div
              className="pg-marquee"
              style={{
                left: Math.min(marquee.x0, marquee.x1),
                top: Math.min(marquee.y0, marquee.y1),
                width: Math.abs(marquee.x1 - marquee.x0),
                height: Math.abs(marquee.y1 - marquee.y0)
              }}
            />
          )}
        </div>
      </div>
      {topSection && <div className="pg-date-pill">{formatGroupKey(topSection.key)}</div>}
    </div>
  )
}
