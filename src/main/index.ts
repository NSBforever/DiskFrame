// First: settles the profile folder before scanner.ts opens the catalogue in it.
import { defaultUserData } from './appProfile'
import { app, shell, BrowserWindow, ipcMain, protocol, crashReporter, Menu, dialog, powerMonitor, nativeImage, net } from 'electron'
import { join, basename, extname } from 'path'
import { Worker } from 'worker_threads'
import { spawn, execFile } from 'child_process'
import * as fs from 'fs'
import { promisify } from 'util'
import * as zlib from 'zlib'
import { fileResponse } from './mediaRange'
import { mediaUrl, mediaUrlPath, mediaUrlVolume } from './mediaUrl'
import { initUpdates } from './updater'
import { initCalendar } from './calendarService'
import { eventCards } from './calendarEvents'
import { initEvents } from './eventsService'
import { parseGazetteer, labelFor, type Gazetteer } from './placeNames'
import { initReleaseHistory, initAnalytics } from './releaseAndPrivacy'
import { isMatchingAllowed, setMatchingAllowed, consentList, type ConsentDb } from './calendarConsent'
import { listCollections, collectionFiles, type ColDb } from './collections'
import { runDiscovery } from './discovery'
import { markOffline, parseScope, resolveScope } from './driveScope'
import { ALL_DRIVES_KEY, GROUP_BYS, SORT_KEYS } from './libraryQuery'
import { normalizeAnchor } from './galleryAnchor'
import { gpuSwitchFor, parseVideoControllers, readGpuSwitch, writeGpuSwitch, VIDEO_CONTROLLER_QUERY } from './gpuChoice'
import { isUpdateMode } from './updateState'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import icon from '../../resources/icon.png?asset'
import { listMountedVolumes, probeDrives, invalidateMountedVolumes, isEjectBlocked, setEjectBlocked } from './driveEnum'
import { runEjectHelper } from './driveEject'
import { canOfferEject, refusalMessage, vetoMessage, type EjectHelperResult } from './ejectPolicy'
import { ffmpegExe } from './mediaTools'
import { approveFolder, checkDestination, hasLinkBelow, leadsIntoProtected, playbackRefusal, sensitiveRoots } from './pathPolicy'
import { copyToFreeName, freeName, partJournal } from './partFiles'
import {
  spawnScanUtilityProcess,
  cancelScanUtilityProcess,
  whenScanExited,
  toggleFavourite,
  getFavourites,
  getFileCount,
  owedThumbnailPaths,
  recordThumbFailure,
  thumbCacheHit,
  exhaustedThumbPaths,
  generateThumbForFile,
  updateThumb,
  getSkipConfirm,
  setSkipConfirm,
  getTileSizePref,
  setTileSizePref,
  getViewOrderPref,
  setViewOrderPref,
  getHoverPreviewsPref,
  setHoverPreviewsPref,
  getDeleteModePref,
  setDeleteModePref,
  getAiSearchButtonPref,
  setAiSearchButtonPref,
  getStartFullscreenPref,
  setStartFullscreenPref,
  getUpdateModePref,
  setUpdateModePref,
  getTrashedFiles,
  getTrashCount,
  softDeleteFiles,
  restoreFiles,
  deleteFilesPermanently,
  emptyTrash,
  autoPurgeTrash,
  resolveMediaFile,
  getVolumeId,
  incrementalSyncDrive,
  enrichExifBackfill,
  recordCopiedFile,
  recordMovedFile,
  indexSampleFolder,
  SAMPLE_DRIVE_KEY,
  getLibrarySummary,
  getLibraryPage,
  getFolderChildren,
  MAX_PAGE_SIZE,
  purgeGeneratedAssetRows,
  clearThumbSentinels,
  indexFolderBounded,
  updateFileInPlace,
  isIndexedPath,
  hasIndexedRow,
  cancelFolderIndex,
  getDriveAvailability,
  checkPathAvailability,
  checkPathAvailabilityAsync,
  resolveStoredPath,
  listUnresolvedRoots,
  saveFolderMapping,
  removeFolderMapping,
  getFolderMappings,
  clearPathStateCache,
  refreshVolumeCache,
  primeVolumeCache,
  getCachedVolumeId,
  hasCachedVolumeId,
  reconcileDriveLetterForVolume,
  backupBeforeMigration,
  getFavouritePaths,
  getDateProvenance,
  coverForFile,
  getCalendarPrefs,
  setCalendarPrefs,
  getDriveScopePref,
  setDriveScopePref,
  getDiscoveryPrefs,
  getLastSeenVersion,
  setLastSeenVersion,
  getPrivacyPrefs,
  setPrivacyPrefs,
  setDiscoveryPrefs,
  getIndexedVolumes,
  catalogueDb,
  catalogueDbPath,
  filesByIdGroups,
  saveFileHashes
} from './scanner'
import type { LibraryQuery } from './libraryQuery'
import type { DuResult } from './diskUsage'
import type { ScannedFile } from './scanner'
import { duView, findNode } from './treemap'
import { neededWhere } from './duplicates'
import { ScanQueue } from './scanQueue'
import { getMapClusters, getCatalogueVersion, setPlaceLocation, restoreFileLocation, getFileLocation } from './scanner'
import { parseLocationTarget } from './locationFix'

import {
  initStreamServer,
  probeMedia,
  readAudioTags,
  killActiveStream,
  closeStreamServer,
  authorizeStreamPath
} from './streamServer'
import {
  initMpv,
  revealMpv,
  holdMpv,
  sendMpvCommand,
  updateMpvBounds,
  closeMpv,
  refreshMpvBounds,
  setOverlayInteractive,
  sendToOverlay
} from './mpvManager'
import { parseDeleteMode } from './recycleBin'
import { WatcherManager } from './watcher'
import { SyncService, catalogueRoot } from './syncService'
import {
  normalizeDrive,
  isSafeLocalPath,
  isAppCachePath,
  hasMediaExtension,
  safePathList,
  safePathRefs,
  THUMB_UNAVAILABLE,
  THUMB_VOLUME_OFFLINE,
  THUMB_FOLDER_MISSING,
  THUMB_NO_ACCESS,
  THUMB_NO_PREVIEW,
  videoExts,
  audioExts,
  isAudioExt,
  FF_LOCAL_INPUT
} from './validation'
import { parseSafeMode, subsystemEnabled } from './runtimeMode'
import { needsFullWalk, parseIndexFormats, withFormat, type IndexFormats } from './indexFormat'
import { importDropped, type DropImportResult } from './dropImport'
import { isIndexableMediaFile } from './mediaSniff'
import { resolveDriveLetters } from './driveIdentity'
import { ThumbStageStats } from './thumbStages'
import { heicToJpeg, stopHeicWorkers } from './heicPool'
import { pruneToBudget, touch, freeBytes } from './cacheBudget'

// Caches on the system drive, least recently used first out. Full-size HEIC
// conversions for the viewer are ~3MB each; transcodes ~25MB (measured: 650MB
// for 25 videos before this limit existed).
const HEIC_VIEW_CACHE_BYTES = 256e6
const TRANSCODE_CACHE_BYTES = 1e9
const TRANSCODE_MIN_FREE = 2e9
import { readLibrary, stopLibraryWorker } from './libraryWorkerClient'

/** Which extensions go down the ffmpeg path, so video decode time can be
 *  reported separately from photo decode time - they differ by an order of
 *  magnitude and one mean over both explains neither. */
// Music cover art comes out of ffmpeg too, so it shares the video lane.
const VIDEO_THUMB_EXTS = new Set([...videoExts, ...audioExts])

/** Logical cores, with a floor so a failure to read them cannot yield zero. */
function cpuCount(): number {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    return Math.max(2, require('os').cpus().length)
  } catch {
    return 4
  }
}
import {
  EMPTY_QUEUE,
  mergeThumbRequest,
  nextThumb,
  queuedCount,
  type ThumbQueueState
} from './thumbQueue'

const safeMode = parseSafeMode(process.argv, process.env)

// Diagnostic log goes to a file as well as stdout: an unresponsive window or a
// machine reset loses the console, and the last lines before that are exactly
// what identifies the responsible subsystem.
let diagStream: fs.WriteStream | null = null
function diag(subsystem: string, message: string): void {
  const line = `${new Date().toISOString()} [${subsystem}] ${message}`
  console.log(line)
  try {
    diagStream?.write(line + '\n')
  } catch {
    /* logging must never take the app down */
  }
}

// The scanner module opens and migrates the database as it is imported, so
// this is the cost of everything before Electron is ready, DB included.
diag('startup', `main module loaded at ${uptimeMs()}ms`)

/**
 * One-time removal of thumbnails no row can use. When the app's own thumbs
 * folder was indexed as photos, each thumbnail got a thumbnail of its own;
 * purgeGeneratedAssetRows() removed those rows but (rightly) not files, so the
 * thumbnails-of-thumbnails stayed (measured: 25,964 files, 418MB). Runs on the
 * library worker, never this thread; skipped entirely if the worker is down.
 * ponytail: once per marker version, not every launch - a relinked folder's
 * thumbnails are keyed by the resolved path, which the sweep cannot see, so
 * a recurring sweep would regenerate them forever. Bump the marker if a new
 * orphan source is ever found.
 */
function sweepThumbOrphansOnce(): void {
  const marker = join(app.getPath('userData'), 'thumbs-orphans-swept-1')
  if (fs.existsSync(marker)) return
  const thumbDir = join(app.getPath('userData'), 'thumbs')
  readLibrary<{ removed: number; freed: number } | null>(
    catalogueDbPath,
    { kind: 'thumbOrphans', thumbDir, before: Date.now() },
    () => null
  )
    .then((r) => {
      if (!r) return
      fs.writeFileSync(marker, JSON.stringify({ at: new Date().toISOString(), ...r }))
      diag('thumbs', `orphan sweep removed ${r.removed} files, ${(r.freed / 1e6).toFixed(1)}MB`)
    })
    .catch((err) => console.error('[thumbs] orphan sweep failed', err))
}

// A second launch (double-click, dev-mode relaunch) must not run alongside the
// first - two instances hold two DB connections, two watchers, two scanners,
// and accumulate as separate multi-GB Electron process trees. app.quit() alone
// isn't enough to stop this: 'ready' can still fire once before quit takes
// effect, so app.whenReady().then() below also checks gotLock and bails.
const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
}

// The one confirmed machine-level failure was bugcheck 0x19C
// (WIN32K_POWER_WATCHDOG_TIMEOUT) - the graphics/power stack failing a display
// power transition. Safe mode can take the GPU out of the picture entirely so
// that stack is ruled in or out rather than argued about.
if (safeMode.enabled && safeMode.disableGpu) {
  app.disableHardwareAcceleration()
}

// Render on the adapter the screens are attached to (gpuChoice.ts has the
// measurements). A GPU can only be chosen before the app is ready, so this run
// applies what the last one found and, once settled, finds out for the next.
// Not in safe mode: a diagnostic session runs Chromium's own defaults.
const gpuChoicePath = join(app.getPath('userData'), 'gpu-choice.json')

// Unfinished copies (.dfpart) left on a drive that was unplugged or by a closed
// app; deleted once their drive is back (see partFiles.ts and sendDrivesNow).
const parts = partJournal(join(app.getPath('userData'), 'pending-parts.json'))

// Per volume, the index format it was last fully walked at (see indexFormat.ts).
const indexFormatPath = join(app.getPath('userData'), 'index-format.json')
function readIndexFormats(): IndexFormats {
  try {
    return parseIndexFormats(fs.readFileSync(indexFormatPath, 'utf8'))
  } catch {
    return {}
  }
}
function recordIndexFormat(volumeId: string | null | undefined): void {
  if (!volumeId) return
  try {
    fs.writeFileSync(indexFormatPath, JSON.stringify(withFormat(readIndexFormats(), volumeId)))
  } catch (err) {
    diag('sync', `could not record the index format: ${err}`)
  }
}
const gpuSwitch = safeMode.enabled ? null : readGpuSwitch(gpuChoicePath, process.env.DF_GPU)
if (gpuSwitch) app.commandLine.appendSwitch(gpuSwitch)

function refreshGpuChoice(): void {
  if (process.platform !== 'win32' || safeMode.enabled) return
  setTimeout(() => {
    execFile(
      'powershell',
      ['-NoProfile', '-NonInteractive', '-Command', VIDEO_CONTROLLER_QUERY],
      { timeout: 15000, windowsHide: true },
      (err, stdout) => {
        if (err) return diag('gpu', `adapter query failed (${err.message})`)
        const next = gpuSwitchFor(parseVideoControllers(stdout))
        diag('gpu', `this run: ${gpuSwitch ?? 'default'}; next run: ${next ?? 'default'}`)
        writeGpuSwitch(gpuChoicePath, next)
      }
    )
  }, 20_000).unref()
}

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.focus()
  }
})

const watcherManager = new WatcherManager()
/**
 * Files the thumbnail pump has just read, so the watcher can drop the
 * last-access notifications those reads cause (see WatcherManager.isOwnRead).
 * Marked when generation starts and again when it ends; a change notification
 * within a few seconds of that is our own read, not an edit.
 */
const ownReads = new Map<string, number>()
const OWN_READ_MS = 5000
function markOwnRead(path: string): void {
  if (ownReads.size > 5000) {
    const cutoff = Date.now() - OWN_READ_MS
    for (const [k, t] of ownReads) if (t < cutoff) ownReads.delete(k)
  }
  ownReads.set(path.toLowerCase(), Date.now())
}
watcherManager.isOwnRead = (fullPath) => {
  const t = ownReads.get(fullPath.toLowerCase())
  return t !== undefined && Date.now() - t < OWN_READ_MS
}
/**
 * Which drive the user is looking at. Reconciliation, the watcher and the
 * deferred thumbnail pass only ever act for this one; a job started for a
 * drive the user has since left is cancelled or ignored.
 */
let currentOpenDrive: string | null = null

/** Coalesces "something changed" from reconciliation into one renderer re-read. */
const syncNotifyTimers = new Map<string, NodeJS.Timeout>()
const syncService = new SyncService({
  onChanged(drive) {
    if (syncNotifyTimers.has(drive)) return
    syncNotifyTimers.set(
      drive,
      setTimeout(() => {
        syncNotifyTimers.delete(drive)
        sendFilesUpdated(drive, 'sync')
      }, 300)
    )
  },
  onFinished(drive, reason, outcome) {
    // A complete walk on the current format: newly supported kinds of file in
    // untouched folders have been found, so this volume is not walked again.
    if ((reason === 'format upgrade' || reason === 'manual') && outcome.ok) recordIndexFormat(getCachedVolumeId(drive))
    if (!mainWindow || mainWindow.isDestroyed()) return
    mainWindow.webContents.send('sync-finished', { drive, reason, ...outcome })
    // An explicit "Check for changes" is waited on by the status bar.
    if (reason === 'manual') {
      mainWindow.webContents.send('scan-complete', { count: getFileCount(getCachedVolumeId(drive)), drive })
    }
  },
  log: (m) => diag('sync', m),
  async confirmMassRemoval(drive, removed, knownCount) {
    if (!mainWindow || mainWindow.isDestroyed()) return false
    // Name the folders that went, biggest first: "61,448 files" alone gives the
    // user nothing to check against what they did to the drive.
    const root = catalogueRoot(drive).toLowerCase()
    const byFolder = new Map<string, number>()
    for (const p of removed) {
      const rel = p.slice(root.length).replace(/^\\+/, '')
      const top = rel.includes('\\') ? rel.slice(0, rel.indexOf('\\')) : '(top of the drive)'
      byFolder.set(top, (byFolder.get(top) ?? 0) + 1)
    }
    const folders = [...byFolder.entries()].sort((a, b) => b[1] - a[1])
    const list = folders
      .slice(0, 6)
      .map(([name, n]) => `  ${name}  (${n.toLocaleString()} files)`)
      .join('\n')
    const more = folders.length > 6 ? `\n  …and ${folders.length - 6} more folders` : ''
    const { response } = await dialog.showMessageBox(mainWindow, {
      type: 'question',
      title: 'Files no longer on this drive',
      message: `${removed.length.toLocaleString()} of ${knownCount.toLocaleString()} files DiskFrame knows on ${drive} are no longer there.`,
      detail:
        `These folders were moved, renamed or deleted on the drive:\n${list}${more}\n\n` +
        'Remove them from DiskFrame? Nothing on the drive is touched - only DiskFrame’s list. ' +
        'A copy of the catalogue is saved first, so this can be undone.',
      // The safe answer is first and the default, so Enter, a reflex click on
      // the first button, or anything that auto-accepts dialogs keeps the rows.
      // Only an explicit click on "Remove" removes anything.
      buttons: ['Keep them', 'Remove from DiskFrame'],
      defaultId: 0,
      cancelId: 0,
      noLink: true
    })
    if (response !== 1) return false
    try {
      backupBeforeMigration('mass-removal')
    } catch (err) {
      console.error('[sync] backup before mass removal failed - nothing removed', err)
      dialog.showErrorBox('Nothing was removed', 'DiskFrame could not save a copy of its catalogue first (is the disk full?), so it left everything as it was.')
      return false
    }
    diag('sync', `${drive}: user confirmed removing ${removed.length} rows after a catalogue backup`)
    return true
  }
})

/**
 * Live notifications for the open drive, attached when it is opened (not only
 * after a scan, as before - so changes made in Explorer while browsing a
 * cached drive were never seen). Attaching is O(1): ReadDirectoryChangesW,
 * no traversal.
 */
function attachWatcherFor(drive: string): void {
  if (!subsystemEnabled(safeMode, 'watcher')) return
  const t = Date.now()
  watcherManager.watchDrive(catalogueRoot(drive))
  diag('watcher', `attached to ${catalogueRoot(drive)} in ${Date.now() - t}ms`)
}

/** The open drive, once it is known to have a catalogue worth watching. */
let watchWanted: string | null = null
/** Letters mounted at the previous drive poll, to see the open drive come and go. */
let mountedBefore = new Set<string>()

/**
 * The open drive was unplugged, or came back. Unplugging stops its watcher
 * and any reconciliation in progress (which applies nothing it had not
 * finished); coming back re-attaches the watcher and reconciles, because
 * anything could have changed while it was elsewhere.
 */
function trackOpenDriveMount(mounted: Set<string>): void {
  const d = watchWanted
  // Mid-eject the watcher is off on purpose; the poll after it decides.
  if (d && isEjectBlocked(d)) return
  if (d && currentOpenDrive === d) {
    const was = mountedBefore.has(d)
    const is = mounted.has(d)
    if (was && !is) {
      diag('sync', `${d}: disconnected - watcher released, nothing removed`)
      syncService.cancel(d)
      watcherManager.unwatchDrive(d)
    } else if (is && (!was || !watcherManager.isWatching(d))) {
      diag('sync', `${d}: ${was ? 'watcher lost' : 'reconnected'} - re-attaching and reconciling`)
      attachWatcherFor(d)
      syncService.request(d, { reason: was ? 'watcher restart' : 'reconnect', delayMs: 1500 })
    }
  }
  mountedBefore = mounted
}

watcherManager.onNeedsReconcile = (driveKey, reason) => {
  // An overflow prompts at most one run per 30s: under heavy churn elsewhere
  // in the watched tree (AppData is inside the home directory) the kernel
  // buffer can overflow over and over, and each overflow alone is not news. A
  // folder event is specific and is acted on promptly.
  if (driveKey === currentOpenDrive && !isQuitting) {
    syncService.request(driveKey, { reason, delayMs: 1500, minGapMs: reason === 'watcher overflow' ? 30_000 : undefined })
  }
}

let mainWindow: BrowserWindow
/** Copies and moves running right now. A restart to install an update waits for zero. */
let transfersInFlight = 0
let driveInterval: ReturnType<typeof setInterval> | null = null
let memoryLogInterval: ReturnType<typeof setInterval> | null = null
// Long-running background passes (thumbnails, capture dates) poll this so they
// stop promptly on quit instead of holding the process alive mid-file.
let isQuitting = false

/**
 * True while anything on or near the screen is owed a thumbnail, or the user
 * scrolled within the last moment. Background passes (the rest of the volume's
 * thumbnails, capture dates) hold off while it is true, so they never compete
 * with what the user is looking at for the drive or the CPU. Set once the
 * viewport pump is constructed (inside whenReady).
 */
let viewportBusy = (): boolean => false

async function whenViewportIdle(): Promise<void> {
  while (viewportBusy() && !isQuitting) await new Promise((r) => setTimeout(r, 250))
}

/**
 * Worst main-process event-loop delay seen since the last report.
 *
 * "Not Responding" is an event-loop property, not a memory or query-time one:
 * Windows paints that title bar when the window stops pumping messages. A
 * timer that should fire every 250ms and fires late by N tells us directly how
 * long the main process was unavailable, which is the number this fix is
 * actually about - a fast query that blocks for 700ms still freezes the window.
 */
let worstLoopLagMs = 0
let lastLoopTick = Date.now()
const LOOP_TICK_MS = 250
setInterval(() => {
  const now = Date.now()
  const lag = now - lastLoopTick - LOOP_TICK_MS
  lastLoopTick = now
  if (lag > worstLoopLagMs) worstLoopLagMs = lag
}, LOOP_TICK_MS).unref()

// Per-process memory, logged periodically so a reported "app uses N GB" can be
// traced to a specific process (renderer/GPU/main/utility) instead of guessed at.
function logMemoryMetrics(): void {
  const metrics = app.getAppMetrics()
  const parts = metrics
    .map((m) => `${m.type}${m.type === 'Utility' ? `(${m.name ?? m.serviceName ?? '?'})` : ''}=${Math.round(m.memory.workingSetSize / 1024)}MB`)
    .join(' ')
  const total = metrics.reduce((sum, m) => sum + m.memory.workingSetSize, 0)
  const lag = Math.max(0, worstLoopLagMs)
  worstLoopLagMs = 0
  console.log(`[memory] total=${Math.round(total / 1024)}MB | ${parts} | main-loop-worst-stall=${lag}ms`)
}

// Every files-updated payload says which drive it describes and whether the
// user asked for it. The renderer applies 'initial' immediately and offers
// 'background' as a refresh, so an unrelated drive's sync can neither replace
// the open gallery nor rearrange it mid-scroll.
/**
 * Tells the renderer that this drive's catalogue has changed. Carries no rows.
 *
 * It used to carry getGroupedFiles(drive) - every row for the volume, grouped.
 * Measured on the reporter's 2 TB drive (41k indexed files): 682ms of
 * synchronous SQLite work on the main process, then ~41k objects
 * structured-cloned across IPC, then flattened into an array and a Map in the
 * renderer. That fired on every open, every scan completion, every background
 * sync and every watcher quiet period, and it froze both processes for the
 * duration. The renderer reads the library through the paginated
 * library-summary/library-page handlers; this only needs to say "re-read".
 */
function sendFilesUpdated(drive: string, reason: 'initial' | 'background' | 'index-folder' | 'sync'): void {
  if (!mainWindow || mainWindow.isDestroyed()) return
  mainWindow.webContents.send('files-updated', {
    drive,
    reason
  })
}

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'media',
    privileges: {
      // Standard, so Chromium's media loader will play <video> from it; see
      // mediaUrl.ts for the URL form this implies.
      standard: true,
      secure: true,
      supportFetchAPI: true,
      bypassCSP: true,
      stream: true,
      corsEnabled: true
    }
  }
])

/**
 * Whether the user wants the window in full screen right now.
 *
 * Kept apart from the viewer's own full screen. The viewer uses the HTML
 * full-screen API on its element, and Chromium's exit from that restores the
 * window to whatever state it entered from - which, if anything goes wrong in
 * that bookkeeping, drops the whole app out of full screen. This is the user's
 * intent for the window, so leaving the viewer's full screen can put it back.
 */
let appFullscreen = false

function sendFullscreenState(): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('window-fullscreen-changed', appFullscreen)
  }
}

/** The one way the app's own full screen changes: F11, the menu, the in-app
 *  button and Settings all come here, so the intent above is always current. */
function setAppFullscreen(on: boolean): void {
  appFullscreen = on
  viewerFullscreen = null // F11 or Settings is the user's word on the window, viewer or not
  applyWindowFullscreen()
  sendFullscreenState()
}

/**
 * The viewer's F key: full screen (or not) for as long as the viewer is open,
 * without changing the app's own setting. null = follow the app. Native window
 * full screen, not the HTML API: only a real full-screen window hides the
 * taskbar, and only the window can sit under mpv's video window.
 */
let viewerFullscreen: boolean | null = null
function applyWindowFullscreen(): void {
  const want = viewerFullscreen ?? appFullscreen
  if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isFullScreen() !== want) mainWindow.setFullScreen(want)
}

function createWindow(): void {
  appFullscreen = getStartFullscreenPref()
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    show: false,
    fullscreen: appFullscreen,
    autoHideMenuBar: true,
    icon,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      // Sandboxed, with web security on (Electron's default): a page that is
      // compromised - a decoder bug in a photo or video, an injected script -
      // gets neither Node nor the filesystem, only the named calls in the
      // preload. Local media is served by the media: protocol, not file: reads.
      sandbox: true,
      webviewTag: false
    }
  })
  diag('startup', `window created at ${uptimeMs()}ms (fullscreen=${appFullscreen})`)
  watcherManager.setMainWindow(mainWindow)
  mainWindow.setBackgroundColor('#00000000')
  mainWindow.on('ready-to-show', () => {
    mainWindow.show()
    diag('startup', `window shown at ${uptimeMs()}ms`)
  })
  mainWindow.webContents.once('did-finish-load', () => diag('startup', `renderer loaded at ${uptimeMs()}ms`))
  // Leaving the viewer's (HTML) full screen must leave the app the way it was.
  mainWindow.on('leave-html-full-screen', () => {
    setTimeout(() => {
      if (mainWindow.isDestroyed()) return
      applyWindowFullscreen()
    }, 0)
  })
  mainWindow.on('move', () => refreshMpvBounds())
  mainWindow.on('resize', () => refreshMpvBounds())
  // Links open in the browser; nothing else reaches the OS. Passing any scheme
  // through would let page content launch file:, ms-settings: or any
  // registered protocol handler.
  mainWindow.webContents.setWindowOpenHandler((details) => {
    if (/^https?:\/\//i.test(details.url)) void shell.openExternal(details.url)
    return { action: 'deny' }
  })
  // The window only ever shows the app. A dropped file or a stray link would
  // otherwise navigate this privileged window away from it.
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (url !== mainWindow.webContents.getURL()) {
      event.preventDefault()
      diag('security', `blocked navigation to ${url.slice(0, 120)}`)
    }
  })
  // A renderer that dies leaves a blank window with no way back but a
  // restart. Reload it instead - unless it keeps dying, which would loop.
  let rendererDeaths = 0
  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    console.error('[renderer] process gone:', details.reason, details.exitCode)
    diag('crash', `renderer gone: ${details.reason} (exit ${details.exitCode})`)
    if (details.reason === 'clean-exit' || isQuitting || mainWindow.isDestroyed()) return
    if (++rendererDeaths <= 3) mainWindow.webContents.reload()
  })
  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

/** Letters presented to the user as drives. Aliases are not in here. */
let knownDriveLetters: Set<string> = new Set()

/** Physical medium. Deliberately separate from how the drive is attached:
 *  a USB-attached SSD is external AND an SSD. */
function classifyMediaType(mediaType: string): 'ssd' | 'hdd' | 'unknown' {
  const m = (mediaType || '').trim().toLowerCase()
  if (m === 'ssd' || m === '4') return 'ssd'
  if (m === 'hdd' || m === '3') return 'hdd'
  return 'unknown'
}

function classifyBusType(busType: string): 'internal' | 'external' | 'unknown' {
  const bt = (busType || '').trim().toLowerCase()
  if (bt === 'usb' || bt === 'sd') return 'external'
  // ponytail: bus-type heuristic - an NVMe/SATA drive in a Thunderbolt/USB4
  // external enclosure can still report its native bus here. Add an
  // enclosure-specific check (e.g. Get-Disk .IsBoot for the system disk vs.
  // deeper PNP hardware IDs) if that case matters.
  if (['nvme', 'sata', 'sas', 'raid', 'ata', 'scsi'].includes(bt)) return 'internal'
  return 'unknown'
}

export interface DriveHardware {
  connection: 'internal' | 'external' | 'unknown'
  /** Physical medium, kept separate from how it is attached. */
  media: 'ssd' | 'hdd' | 'unknown'
  model: string | null
}

/**
 * Asks Windows what each drive actually is.
 *
 * The previous query piped Get-Partition | Get-Disk | Get-PhysicalDisk. That
 * pipeline yields nothing for some disks (the USB-attached one here), so
 * `$phys.BusType.ToString()` threw "You cannot call a method on a null-valued
 * expression", the catch reported Unknown, and every drive rendered as
 * "Type unavailable". Get-Disk already carries BusType, so the extra hop was
 * never needed; MediaType is looked up separately and is allowed to be absent.
 *
 * Nothing here keys off a drive letter, and "fixed disk" is not treated as a
 * synonym for internal - a USB-attached drive reports as fixed too.
 */
function queryDriveHardware(letters: string[]): Promise<Record<string, DriveHardware>> {
  return new Promise((resolve) => {
    if (letters.length === 0) return resolve({})
    const { execFile } = require('child_process')
    const list = letters.map((l) => l.replace(/:$/, '')).join(',')

    // Written to a real .ps1 and run with -File. Passing a multi-statement
    // script through -Command means every newline has to become a separator and
    // every quote has to survive two levels of escaping; getting that subtly
    // wrong is what produced "Unexpected token 'foreach'" and left every drive
    // classified as unknown. A script file has none of those failure modes.
    const script = [
      `$ErrorActionPreference = 'SilentlyContinue'`,
      `$out = @()`,
      `foreach ($dl in '${list}'.Split(',')) {`,
      `  $bus = 'Unknown'`,
      `  $media = 'Unknown'`,
      `  $model = ''`,
      `  $vol = ''`,
      `  $err = ''`,
      `  try {`,
      `    $p = Get-Partition -DriveLetter $dl -ErrorAction Stop`,
      `    $d = Get-Disk -Number $p.DiskNumber -ErrorAction Stop`,
      `    if ($d.BusType) { $bus = [string]$d.BusType }`,
      `    if ($d.FriendlyName) { $model = [string]$d.FriendlyName }`,
      `    $pd = Get-PhysicalDisk | Where-Object { $_.DeviceId -eq [string]$p.DiskNumber }`,
      `    if ($pd -and $pd.MediaType) { $media = [string]$pd.MediaType }`,
      `  } catch {`,
      `    $err = $_.Exception.Message`,
      `  }`,
      // Identity (volume GUID, filesystem serial) is no longer asked for here:
      // it comes from mountvol and fs.stat in driveEnum.ts, in milliseconds,
      // before this script has even started.
      `  $out += [PSCustomObject]@{ DriveLetter = $dl; BusType = $bus; MediaType = $media; Model = $model; Err = $err }`,
      `}`,
      `$out | ConvertTo-Json -Compress`
    ].join(String.fromCharCode(13, 10))

    let scriptPath = ''
    try {
      scriptPath = join(app.getPath('temp'), `df-drives-${process.pid}.ps1`)
      fs.writeFileSync(scriptPath, script, 'utf8')
    } catch (e) {
      console.error('[driveHardware] could not write helper script', e)
      return resolve({})
    }

    execFile(
      'powershell',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath],
      { timeout: 15000, windowsHide: true },
      (err: any, stdout: string, stderr: string) => {
        try {
          fs.unlinkSync(scriptPath)
        } catch {
          /* temp file */
        }
        const result: Record<string, DriveHardware> = {}
        if (err) {
          console.error('[driveHardware] failed:', err.message, String(stderr).slice(0, 200))
          return resolve(result)
        }
        try {
          const parsed = JSON.parse(stdout)
          for (const item of Array.isArray(parsed) ? parsed : [parsed]) {
            const letter = `${String(item.DriveLetter).toUpperCase()}:`
            if (item.Err) console.warn(`[driveHardware] ${letter}: ${item.Err}`)
            result[letter] = {
              connection: classifyBusType(String(item.BusType || '')),
              media: classifyMediaType(String(item.MediaType || '')),
              model: item.Model ? String(item.Model) : null
            }
            console.log(`[driveHardware] ${letter} bus=${item.BusType} media=${item.MediaType} model=${item.Model}`)
          }
        } catch (parseErr) {
          console.error('[driveHardware] parse failed:', parseErr, String(stdout).slice(0, 200))
        }
        resolve(result)
      }
    )
  })
}

/**
 * Bus type, medium and model per volume, remembered across launches.
 *
 * They are facts about the physical disk, they cost a PowerShell process to
 * learn, and they never change for a given volume - so a card can show
 * "INTERNAL · SSD" the instant the drive is listed, from last time, while the
 * query that confirms it runs in the background.
 */
const hardwareCachePath = (): string => join(app.getPath('userData'), 'drive-hardware.json')
let hardwareByVolume: Record<string, DriveHardware> = {}
function loadHardwareCache(): void {
  try {
    hardwareByVolume = JSON.parse(fs.readFileSync(hardwareCachePath(), 'utf8')) ?? {}
  } catch {
    hardwareByVolume = {}
  }
}
let hardwareQuery: Promise<void> | null = null
/** Letter set the hardware facts were last asked for, so a plug or unplug asks again. */
let hardwareAskedFor = ''

function refreshHardware(letters: string[], volumes: Map<string, string>): void {
  if (hardwareQuery) return
  hardwareAskedFor = letters.join(',')
  const t = Date.now()
  hardwareQuery = queryDriveHardware(letters)
    .then((byLetter) => {
      let changed = false
      for (const [letter, hw] of Object.entries(byLetter)) {
        const vol = volumes.get(letter)
        // Keyed by the volume, not the letter: letters move between devices.
        if (!vol) continue
        const prev = hardwareByVolume[vol]
        if (!prev || prev.connection !== hw.connection || prev.media !== hw.media || prev.model !== hw.model) {
          hardwareByVolume[vol] = hw
          changed = true
        }
      }
      diag('drives', `hardware facts for ${letters.join(' ')} in ${Date.now() - t}ms${changed ? ' (changed)' : ''}`)
      if (changed) {
        try {
          fs.writeFileSync(hardwareCachePath(), JSON.stringify(hardwareByVolume))
        } catch {
          /* only a cache */
        }
        void sendDrives()
      }
    })
    .finally(() => {
      hardwareQuery = null
    })
}

/** Last list sent, so a renderer that asks again gets an answer immediately. */
let lastDrivesPayload: unknown[] | null = null
let drivesInFlight: Promise<void> | null = null
let drivesSentOnce = false

/**
 * Lists the drives. Never waits on PowerShell: capacity comes from fs.statfs and
 * identity from mountvol (see driveEnum.ts), each letter on its own timeout.
 * Bus/medium/model are filled from the per-volume cache and confirmed in the
 * background, which re-sends the list if anything changed.
 */
function sendDrives(): Promise<void> {
  if (drivesInFlight) return drivesInFlight
  drivesInFlight = sendDrivesNow().finally(() => {
    drivesInFlight = null
  })
  return drivesInFlight
}

async function sendDrivesNow(): Promise<void> {
  try {
    const t0 = Date.now()
    // null means mountvol could not run, which is not the same as "no volumes":
    // every letter is then listed as unverified rather than hidden.
    const volumes = (await listMountedVolumes()) ?? new Map<string, string>()
    const probed = await probeDrives(volumes.keys())
    const letters = probed.map((p) => p.letter)

    // Identity for every mounted letter, and an explicit "nothing here" for a
    // previously indexed letter that is not mounted - so the drive page's
    // counts and an open of this letter both read a verified answer.
    const mounted = new Set(letters)
    for (const l of letters) primeVolumeCache(l, volumes.get(l) ?? null)
    for (const known of knownDriveLetters) if (!mounted.has(known)) primeVolumeCache(known, null)
    // A drive that just appeared (every drive, at the first poll) may hold an
    // unfinished copy from when it was unplugged or the app was closed.
    if (parts.pending().length && letters.some((l) => !mountedBefore.has(l))) {
      void parts.sweep().then((n) => n && diag('transfer', `deleted ${n} unfinished cop${n === 1 ? 'y' : 'ies'} (.dfpart)`))
    }
    trackOpenDriveMount(mounted)

    // Not every drive letter is storage. Windows hands out a letter for a SUBST
    // mapping too, and such a letter answers with the backing volume's capacity
    // and free space - because it IS that volume - while having no volume of
    // its own in mountvol. Presenting it as another drive claims storage the
    // user does not have. Resolution is by verified volume identity, never by
    // capacity, label or letter; see driveIdentity.ts.
    const resolved = resolveDriveLetters(
      probed.map((p) => ({ letter: p.letter, volumeId: volumes.get(p.letter) ?? null, fsSerial: p.fsSerial }))
    )
    const byLetter = new Map(resolved.map((r) => [r.letter, r]))
    for (const r of resolved) {
      if (!r.independent) {
        diag('drives', `${r.letter} is an alias of ${r.aliasOf} (same volume) - not listed as a drive`)
      } else if (r.identityUnverified && !knownDriveLetters.has(r.letter)) {
        diag('drives', `${r.letter} has no verifiable volume identity - listed, but unverified`)
      }
    }

    const GB = 1024 * 1024 * 1024
    const drivesWithType = probed
      .filter((p) => byLetter.get(p.letter)?.independent !== false)
      .map((p) => {
        const volumeId = volumes.get(p.letter) ?? null
        const hw = volumeId ? hardwareByVolume[volumeId] : undefined
        return {
          name: p.letter,
          filesystem: '',
          total: Math.round(p.totalBytes / GB),
          used: Math.round((p.totalBytes - p.freeBytes) / GB),
          free: Math.round(p.freeBytes / GB),
          connectionType: hw?.connection ?? 'unknown',
          mediaType: hw?.media ?? 'unknown',
          model: hw?.model ?? null,
          volumeId,
          // So the card can say "this drive could not be verified" rather than
          // implying its catalogue state is known.
          identityUnverified: byLetter.get(p.letter)?.identityUnverified ?? false,
          // Offered on the card; Windows still decides (see ejectPolicy.ts).
          ejectable: canOfferEject(
            {
              name: p.letter,
              connectionType: hw?.connection ?? 'unknown',
              volumeId,
              identityUnverified: byLetter.get(p.letter)?.identityUnverified ?? false
            },
            process.env.SystemDrive ?? 'C:'
          ),
          // Counted by the verified volume, one indexed COUNT each. Sent with
          // the list so a card never shows "Not indexed yet" while a separate
          // request for its count is still on the way.
          indexedCount: getFileCount(volumeId)
        }
      })

    // Only the letters actually presented as drives. An alias must not get its
    // own file count either - that count belongs to the backing volume's card.
    knownDriveLetters = new Set(drivesWithType.map((d) => d.name))
    lastDrivesPayload = drivesWithType
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('drives-updated', drivesWithType)
    if (!drivesSentOnce) {
      drivesSentOnce = true
      diag('startup', `first drive list (${drivesWithType.map((d) => d.name).join(' ') || 'none'}) at ${uptimeMs()}ms, enumeration ${Date.now() - t0}ms`)
    }

    // Asked once per launch and again only when the set of letters changes -
    // never per poll, even for a disk that will not say what it is.
    if (letters.join(',') !== hardwareAskedFor) refreshHardware(letters, volumes)
  } catch (err) {
    console.error('Error getting disk info:', err)
  }
}

/** Milliseconds since this process started, for startup stage logging. */
function uptimeMs(): number {
  return Math.round(process.uptime() * 1000)
}

/**
 * Thumbnails for the rest of the open volume, behind everything on or near
 * the screen. Set when a drive is opened (or a scan of it finishes); the
 * viewport pump feeds this into its lowest tier - see startBackgroundThumbs,
 * defined with the pump inside whenReady.
 */
let startBackgroundThumbs: (drive: string) => void = () => {}

function generateThumbsForDrive(drivePath: string): void {
  startBackgroundThumbs(drivePath)
}

app.whenReady().then(() => {
  if (!gotLock) return
  refreshGpuChoice()
  diag('startup', `electron ready at ${uptimeMs()}ms`)

  // The window first. Everything below this is synchronous registration, so
  // every IPC handler and the media protocol still exist before the renderer
  // can send its first message - but the renderer's 0.5s+ of loading now
  // overlaps all of it instead of starting after it.
  createWindow()
  // Drive enumeration starts now too, in parallel with the renderer loading,
  // so the list is usually ready before the drive page asks for it.
  loadHardwareCache()
  void sendDrives()

  if (safeMode.verboseLog) {
    try {
      const logPath = join(app.getPath('userData'), `diskframe-diagnostic-${Date.now()}.log`)
      diagStream = fs.createWriteStream(logPath, { flags: 'a' })
      diag('safe-mode', `diagnostic log: ${logPath}`)
    } catch (err) {
      console.error('[safe-mode] could not open diagnostic log', err)
    }
  }

  // Without this the app produces no crash dumps of its own: the confirmed
  // sharp native-module crash left nothing behind but a Windows event record.
  try {
    crashReporter.start({ submitURL: '', uploadToServer: false, compress: false })
    diag('startup', `crash dumps: ${app.getPath('crashDumps')}`)
  } catch (err) {
    console.error('[startup] crashReporter unavailable', err)
  }
  // Startup maintenance runs after the first paint, not before the window:
  // purgeGeneratedAssetRows reads every row's path (85k here) and the two of
  // them were ~200ms of synchronous work in front of createWindow().
  mainWindow.webContents.once('did-finish-load', () => {
    setTimeout(() => {
      if (isQuitting) return
      // One-time (idempotent) cleanup of index rows for the app's own generated
      // thumbnails and cache files. Rows only - nothing on disk is removed.
      try {
        clearThumbSentinels()
        const purged = purgeGeneratedAssetRows()
        if (purged.removed > 0) {
          diag('purge', `removed ${purged.removed} generated-asset rows of ${purged.scanned} scanned`)
          if (currentOpenDrive) sendFilesUpdated(currentOpenDrive, 'background')
        }
      } catch (err) {
        console.error('[purge] failed', err)
      }
      // Auto-purge permanently deletes trashed files older than 30 days. A
      // diagnostic session must never destroy anything, so it stays off there.
      if (safeMode.enabled) {
        diag('safe-mode', 'startup trash auto-purge suppressed (no destructive work in diagnostic mode)')
      } else {
        autoPurgeTrash().catch((err) => console.error('Error running auto-purge on startup:', err))
        sweepThumbOrphansOnce()
      }
    }, 1500)
  })
  protocol.handle('media', async (request) => {
    // A query string names no part of the file. The viewer's Retry adds one so
    // that Blink stops serving its cached failure for the same URL; without
    // stripping it the '?retry=1' would be decoded as part of the path and
    // every retry would look for a file that does not exist.
    let filePath = mediaUrlPath(request.url)
    if (filePath === null) return new Response('Bad request', { status: 400 })

    // Any page content that reaches the renderer could ask this handler for an
    // arbitrary file (the media: scheme is the page's one way to read local
    // files). Only absolute local paths are served - no UNC shares, no null
    // bytes, nothing relative - and only indexed ones, by the check below.
    if (!isSafeLocalPath(filePath)) {
      console.warn('[media protocol] Rejected non-local path request')
      return new Response('Forbidden', { status: 403 })
    }

    // Everything that paints or plays a file comes through here, so this is
    // where volume identity has to be enforced rather than merely recorded.
    // Serving a path whose letter now points at a different volume would show
    // one file under another's record; a distinct status lets the renderer say
    // which of those happened instead of showing a blank tile either way.
    //
    // Thumbnails and other files we generated ourselves live in the app's
    // cache folders in userData, not on the indexed volume, so they are
    // exempt. Only those folders: the rest of userData is the catalogue, its
    // backups and the Calendar sign-in.
    const userData = app.getPath('userData')
    if (isAppCachePath(filePath, userData)) {
      // Our own folders hold no links; one there would lead out of them.
      if (await hasLinkBelow(filePath, userData)) return new Response('Forbidden', { status: 403 })
    } else {
      // `?v=` names the volume of the row being shown (All Drives can show two
      // volumes' files at one literal path). Without it, the volume mounted at
      // the letter now is assumed, as before.
      const volume = mediaUrlVolume(request.url)
      const availability = checkPathAvailability(filePath, volume ?? undefined)
      if (availability.status === 'drive-offline') {
        return new Response('Drive not connected', { status: 503 })
      }
      if (availability.status === 'volume-mismatch') {
        return new Response('Different volume', { status: 409 })
      }
      // Only files in the index. A `?v=` is the page's own claim, so it is
      // honoured only when that volume really has a row at this path.
      if (!(volume ? isIndexedPath(filePath, volume) : hasIndexedRow(filePath))) {
        console.warn('[media protocol] Rejected unindexed path request')
        return new Response('Forbidden', { status: 403 })
      }
      // A relinked folder is served from where the user said it is, using the
      // same resolver the thumbnail and playback paths use.
      filePath = availability.resolved
      // An indexed path that runs through a link or a subst letter is followed
      // only to somewhere that is not a system or app folder.
      if (await leadsIntoProtected(filePath, sensitiveRoots(userData))) {
        console.warn('[media protocol] Rejected link into a protected folder')
        return new Response('Forbidden', { status: 403 })
      }
    }

    const lower = filePath.toLowerCase()
    if (lower.endsWith('.heic') || lower.endsWith('.heif')) {
      try {
        const heicCacheDir = join(app.getPath('userData'), 'heic_cache')
        await fs.promises.mkdir(heicCacheDir, { recursive: true })
        const { createHash } = await import('crypto')
        const hash = createHash('md5').update(filePath).digest('hex')
        const cachePath = join(heicCacheDir, `${hash}.jpg`)
        const cached = await fs.promises.stat(cachePath).then((s) => s.size > 0, () => false)
        // Decoded on the HEIC worker, never here - the viewer used to freeze the
        // whole app for ~7s per photo while heic-convert ran on this thread. The
        // user is waiting on this one, so it goes ahead of queued thumbnails.
        if (cached) {
          touch(cachePath)
          return fileResponse(cachePath, null)
        }
        if (await heicToJpeg(filePath, cachePath, { quality: 92, urgent: true })) {
          pruneToBudget(heicCacheDir, HEIC_VIEW_CACHE_BYTES, cachePath)
          return fileResponse(cachePath, null)
        }
      } catch (err) {
        console.error('[media protocol HEIC convert error]:', filePath, err)
      }
    }

    return fileResponse(filePath, request.headers.get('range'))
  })

  // A Microsoft Store (MSIX) copy takes its identity from the package; overriding it
  // would split its taskbar button and notifications from the Start menu entry.
  if (!process.windowsStore) electronApp.setAppUserModelId('com.electron')
  app.on('browser-window-created', (_, window) => {
    optimizer.watchWindowShortcuts(window)
  })

  // ── DRIVE / SCAN ──
  // Answer at once with the last list (enumeration has usually finished before
  // the renderer mounts), and refresh behind it.
  ipcMain.on('get-drives', () => {
    if (lastDrivesPayload && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('drives-updated', lastDrivesPayload)
    }
    void sendDrives()
  })
  // Per-letter, but the count itself is looked up by the volume currently
  // proven to be at that letter - a stale or foreign catalogue under the same
  // letter is never reported as this drive's count.
  // Async, and it primes identity first.
  //
  // This is what made every card read "Not indexed yet" on a drive that had
  // plainly been browsed. The count for a letter is looked up by the volume
  // proven to be AT that letter, and that identity is resolved by PowerShell
  // shell-outs during sendDrives(). The renderer mounts and asks long before
  // those finish, so the answer was computed against an empty volume cache -
  // every letter resolving to null, every count 0, every card "Not indexed
  // yet". The renderer asked once, so it never corrected itself. A cold start
  // therefore reported an empty library for a full one, which is the one thing
  // the drive screen must never do.
  ipcMain.handle('get-drive-file-counts', async () => {
    const letters = [...knownDriveLetters]
    // Only shell out when something is actually missing, so the 3-second poll
    // does not run PowerShell forever.
    if (letters.some((l) => !hasCachedVolumeId(l))) {
      await refreshVolumeCache(letters)
    }
    const out: Record<string, number> = {}
    for (const letter of letters) {
      out[letter] = getFileCount(getCachedVolumeId(letter))
    }
    diag(
      'drives',
      'file counts: ' +
        (letters.length === 0
          ? '(no drives enumerated yet)'
          : letters.map((l) => `${l}=${out[l]}`).join(' '))
    )
    return out
  })

  // Queried by the renderer on mount rather than pushed once at load time.
  // The push could be missed if the renderer subscribed after it fired, which
  // is how a diagnostic session ended up looking like a normal one showing an
  // empty library.
  ipcMain.handle('get-runtime-mode', () => ({
    safeMode: safeMode.enabled,
    allowed: [...safeMode.allow],
    sampleFolder: safeMode.sampleFolder,
    userDataPath: app.getPath('userData'),
    isDefaultUserData: app.getPath('userData').toLowerCase() === defaultUserData().toLowerCase(),
    // The actual installed version, not a value baked into the renderer bundle -
    // this reads the packaged app's own version in a built install too.
    appVersion: app.getVersion(),
    // Distinguishes two installs that share the same package.json version -
    // baked in at build time (see electron.vite.config.ts), 'unknown' for a
    // build made outside a git checkout.
    buildCommit: __DF_COMMIT__
  }))
  ipcMain.on('reveal-file', (_event, filePath: string) => {
    if (isSafeLocalPath(filePath)) shell.showItemInFolder(resolveStoredPath(filePath))
  })
  // Media only: shell.openPath on an .exe or .bat would run it.
  ipcMain.on('open-file', (_event, filePath: string) => {
    if (!isSafeLocalPath(filePath) || !hasMediaExtension(filePath)) return
    const target = resolveStoredPath(filePath)
    void playbackRefusal(filePath, target, hasIndexedRow, sensitiveRoots(app.getPath('userData'))).then((no) => {
      if (no) console.warn('[open-file] refused: ' + no)
      else void shell.openPath(target)
    })
  })

  // ── relinking a moved folder ──
  ipcMain.handle('list-unresolved-roots', async (_event, drive: unknown) => {
    const d = normalizeDrive(drive)
    if (!d) return { roots: [] }
    // While reconciliation is still deciding, a missing folder may be one the
    // user deleted on purpose - it is about to be confirmed and dropped, not
    // something to ask them to locate. The banner asks again when it finishes.
    if (syncService.isRunning(d)) return { roots: [], pending: true }
    try {
      return { roots: await listUnresolvedRoots(getCachedVolumeId(d)) }
    } catch (err) {
      diag('relink', 'listing failed: ' + String(err))
      return { roots: [] }
    }
  })

  ipcMain.handle('list-folder-mappings', () => ({ mappings: getFolderMappings() }))

  /**
   * Verifies and records a relink for a folder the user has already chosen.
   *
   * Separated from the picker so the decision - does this folder actually hold
   * the files the index expects? - can be exercised without a dialog.
   */
  function applyFolderMapping(
    root: string,
    target: string
  ): ReturnType<typeof saveFolderMapping> {
    const result = saveFolderMapping(root, target)
    if (result.saved) {
      // Anything that failed under the old location must be free to retry.
      thumbFailed.clear()
      clearPathStateCache()
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('folder-relinked', { root, target })
      }
    }
    diag(
      'relink',
      `${root} -> ${target}: ${result.saved ? 'saved' : 'refused'} ` +
        `(${result.found}/${result.checked} sampled files found)`
    )
    return result
  }

  ipcMain.handle('apply-folder-mapping', (_event, raw) => {
    const { root, target } = (raw ?? {}) as { root?: unknown; target?: unknown }
    if (typeof root !== 'string' || typeof target !== 'string' || !root || !target) {
      return { saved: false, checked: 0, found: 0, sizeMatches: 0, reason: 'missing paths' }
    }
    return applyFolderMapping(root, target)
  })

  ipcMain.handle('forget-folder-mapping', (_event, fromPrefix: unknown) => {
    if (typeof fromPrefix !== 'string' || !fromPrefix) return { ok: false }
    removeFolderMapping(fromPrefix)
    return { ok: true }
  })

  /**
   * Asks the user where a folder went, then records it only if the files the
   * index expects are actually there. The folder is always their explicit
   * pick - nothing is matched by name or size to find it.
   */
  ipcMain.handle('locate-folder', async (_event, raw) => {
    const { root } = (raw ?? {}) as { root?: unknown }
    if (typeof root !== 'string' || !root) return { saved: false, reason: 'no folder given' }
    if (!mainWindow || mainWindow.isDestroyed()) return { saved: false, reason: 'no window' }
    const picked = await dialog.showOpenDialog(mainWindow, {
      title: 'Locate ' + root,
      message: 'Select the folder that used to be at ' + root,
      properties: ['openDirectory'],
      buttonLabel: 'Use this folder'
    })
    if (picked.canceled || picked.filePaths.length === 0) {
      return { saved: false, cancelled: true }
    }
    const result = applyFolderMapping(root, picked.filePaths[0])
    return { ...result, target: picked.filePaths[0] }
  })

  // Opening the same drive twice (double-click, or a re-open while the first
  // pass is still running) used to start a second full scan alongside the
  // first: two utility processes walking the same volume, two thumbnail
  // backfills, and two sets of progress events fighting over the status bar.
  const scansInFlight = new Set<string>()

  async function runScan(rawDrive: unknown, opts: { forceFull: boolean }): Promise<void> {
    const drivePath = normalizeDrive(rawDrive)
    if (!drivePath) return
    if (isEjectBlocked(drivePath)) return diag('eject', `${drivePath}: scan refused - the drive is being ejected`)
    if (!subsystemEnabled(safeMode, 'scan')) {
      diag('safe-mode', `scan request for ${drivePath} refused (scan subsystem off)`)
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('scan-complete', {
          count: getFileCount(getCachedVolumeId(drivePath)),
          drive: drivePath
        })
      }
      sendFilesUpdated(drivePath, 'initial')
      return
    }
    if (scansInFlight.has(drivePath)) {
      diag('scan', `${drivePath} already scanning - ignoring duplicate request`)
      return
    }
    scansInFlight.add(drivePath)
    try {
      const { homedir } = await import('os')
      // C: is scanned (and watched) from the user's home directory rather than
      // the volume root - watching all of C:\ recursively is enormously more
      // expensive and almost all of it is system files we skip anyway.
      const scanPath = drivePath === 'C:' ? homedir() : `${drivePath}\\`

      // Resolved and cached before anything can record a row for this drive.
      // The scan utility is handed this identity directly, and the watcher
      // (attached further down, after discovery) reads it from this same cache
      // to stamp volume_id on whatever it sees. Priming it first closes the gap
      // where a row could be tagged with a previous device's identity.
      const liveVolumeId = await getVolumeId(drivePath)
      primeVolumeCache(drivePath, liveVolumeId)
      if (liveVolumeId) reconcileDriveLetterForVolume(liveVolumeId, drivePath)

      /**
       * Live change notifications, attached only once discovery is done.
       *
       * Nothing about browsing a drive needs a watcher: opening one has never
       * attached it, and during a first scan the walk that is happening right
       * now is what finds the files, so a watcher would at best duplicate it.
       * Attaching it first was how a minutes-long chokidar traversal of the
       * volume root got in front of the first results; it is cheap now
       * (fs.watch attaches through the kernel in single-digit milliseconds),
       * but "cheap" is not a reason to put anything at all ahead of showing
       * the user their files. It runs after, and never blocks first results.
       */
      const attachWatcher = (): void => {
        if (!subsystemEnabled(safeMode, 'watcher')) {
          diag('safe-mode', `watcher suppressed for ${scanPath}`)
          return
        }
        const t = Date.now()
        watcherManager.watchDrive(scanPath)
        diag('watcher', `attached to ${scanPath} in ${Date.now() - t}ms`)
      }

      // "Check for changes" on a drive that is already indexed is a full
      // reconciliation - every folder listed and every file stat()ed, with the
      // same evidence rules as the background runs - not a stat-everything
      // pass that also re-read every file whose thumbnail happened to be
      // missing. syncService answers with scan-complete when it finishes.
      if (!opts.forceFull && liveVolumeId && getFileCount(liveVolumeId) > 0) {
        attachWatcher()
        syncService.request(drivePath, { reason: 'manual', full: true })
        return
      }

      let count = 0
      await spawnScanUtilityProcess(
        drivePath,
        scanPath,
        liveVolumeId,
        (progress) => {
          count = progress
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('scan-progress', { count, drive: drivePath })
          }
        },
        (status) => {
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('elevation-status', status)
          }
        }
      )
      // Stopped by a safe eject: the walk did not finish, so it is not recorded
      // as one, and nothing re-opens the drive. The rows it found are kept.
      const stoppedForEject = isEjectBlocked(drivePath)
      if (!stoppedForEject) {
        attachWatcher()
        // A fresh full scan already walked every folder with today's formats.
        recordIndexFormat(liveVolumeId)
      }
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('scan-complete', { count, drive: drivePath })
      }
      if (stoppedForEject) return diag('eject', `${drivePath}: scan stopped for the eject after ${count} files`)
      generateThumbsForDrive(drivePath)
      // Corrected dates re-sort the gallery: say so, or a scan's videos stay
      // filed under today until the drive is opened again.
      enrichExifBackfill(() => isQuitting, whenViewportIdle)
        .then((corrected) => corrected > 0 && sendFilesUpdated(drivePath, 'background'))
        .catch((err) => console.error('[exif backfill]', err))
    } finally {
      scansInFlight.delete(drivePath)
    }
  }

  // ── OPENING A DRIVE IS NOT SCANNING IT ────────────────────────────────────
  // Opening used to fire scan-drive as well, so every click reconciled the
  // whole drive: stat() on every indexed file plus a readdir of every known
  // folder. That is minutes of I/O on a large library and it ran before the
  // user had even decided to stay. Opening now reads the cached index and
  // nothing else; reconciliation is a separate, explicitly requested job.
  // Which drive the user is actually looking at. A deferred job started for one
  // drive must not run after the user has moved to another.

  ipcMain.on('open-drive', (_event, drivePath: string) => {
    if (drivePath === ALL_DRIVES_KEY) {
      void openAllDrives().catch((err) => diag('open-drive', `All Drives: ${String(err)}`))
      return
    }
    const drive = normalizeDrive(drivePath)
    if (!drive || isEjectBlocked(drive)) return
    currentOpenDrive = drive
    ;(async () => {
      const t0 = Date.now()
      // The drive-select grid already primed this letter's identity before
      // the user could even see, let alone click, the card (sendDrives()
      // resolves every mounted letter before the next 'drives-updated' tick).
      // Trusting that cache is what makes opening instant; a fresh
      // PowerShell shell-out here on every single click was the one thing
      // still standing between "cached index" and "on screen" - still "no
      // scan" in the sense the comment above means, just not a live WMI
      // round trip when a good answer is already sitting in memory.
      const fromCache = hasCachedVolumeId(drive)
      const liveVolumeId = fromCache ? getCachedVolumeId(drive) : await getVolumeId(drive)
      const tIdentity = Date.now()
      primeVolumeCache(drive, liveVolumeId)
      if (liveVolumeId) reconcileDriveLetterForVolume(liveVolumeId, drive)
      const tReconcile = Date.now()

      const indexed = getFileCount(liveVolumeId)
      const tCount = Date.now()
      sendFilesUpdated(drive, 'initial')
      const tFiles = Date.now()
      diag(
        'open-drive',
        `${drive}: ${indexed} cached records, volume ${liveVolumeId ?? 'unresolved'} ` +
          `(${fromCache ? 'cache' : 'live'}) - identity ${tIdentity - t0}ms, reconcile ${tReconcile - tIdentity}ms, ` +
          `count ${tCount - tReconcile}ms, full fetch ${tFiles - tCount}ms, total ${tFiles - t0}ms`
      )
      // Backfill the rest of this volume's thumbnails, now that we know which
      // volume it is - scoped to it, re-entrancy guarded, yielding to anything
      // the viewport asks for, and delayed so it cannot compete with getting
      // the first page of the gallery on screen. Reading the cached index is
      // still all that opening a drive does to the drive itself.
      if (indexed > 0 && subsystemEnabled(safeMode, 'thumbnails')) {
        setTimeout(() => {
          if (isQuitting || currentOpenDrive !== drive) return
          void generateThumbsForDrive(drive)
        }, 3000)
      }
      // Capture dates and GPS for this volume's files that were never read.
      // This only ran after a full scan, so a drive that was indexed once and
      // then only ever opened - or whose rows were just repaired onto its new
      // letter - never got its locations, and the map stayed empty for it.
      // Yields to anything on screen, and stops if the user opens another drive.
      if (liveVolumeId && indexed > 0 && subsystemEnabled(safeMode, 'exif')) {
        setTimeout(() => {
          if (isQuitting || currentOpenDrive !== drive) return
          enrichExifBackfill(
            () => isQuitting || currentOpenDrive !== drive,
            whenViewportIdle,
            liveVolumeId
          )
            .then((corrected) => corrected > 0 && sendFilesUpdated(drive, 'background'))
            .catch((err) => console.error('[exif backfill]', err))
        }, 5000)
      }
      // Changes made outside DiskFrame - in Explorer, by another app, or while
      // DiskFrame was closed. Only the open drive is watched and reconciled;
      // a run for a drive just left is cancelled. Delayed so the first page
      // of the gallery is on screen first. After the first run this is one
      // stat per known folder; see reconcile.ts.
      if (liveVolumeId && indexed > 0) {
        syncService.cancel()
        watchWanted = drive
        attachWatcherFor(drive) // releases any other drive's watcher
        if (subsystemEnabled(safeMode, 'scan')) {
          // First open after an upgrade that indexes new kinds of file: one
          // full walk, in the background, so they appear in untouched folders.
          if (needsFullWalk(readIndexFormats(), liveVolumeId)) {
            diag('sync', `${drive}: index format behind - one full walk to pick up newly supported formats`)
            syncService.request(drive, { reason: 'format upgrade', full: true, delayMs: 1500 })
          } else {
            syncService.request(drive, { reason: 'open', delayMs: 1500 })
          }
        }
      }
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('drive-opened', {
          drive,
          indexed,
          // A drive with no records needs a first scan, but the user asks for it.
          needsInitialScan: indexed === 0,
          // Distinct from "not indexed yet": we could not verify what is
          // actually mounted here at all, so even a scan would be a guess.
          identityUnresolved: !liveVolumeId
        })
      }
    })()
  })

  // ── PAGINATED LIBRARY READS ───────────────────────────────────────────────
  // The summary is small (one row per group) and lets the renderer lay out the
  // whole grid without holding any file rows. Pages are fetched only for what
  // is actually on screen.
  // ── ALL DRIVES ────────────────────────────────────────────────────────────
  // One library over the records already indexed for several volumes. Nothing
  // is copied: a query names the volumes, by id, and SQLite does the rest. The
  // selection is stored by volume id (driveScope.ts); which ids it stands for
  // is re-read whenever the catalogue changes, so "all" includes a volume
  // indexed later and never one whose records are gone.
  let scopeCache: { key: string; ids: string[] } | null = null
  const indexedVolumes = (): Promise<ReturnType<typeof getIndexedVolumes>> =>
    readLibrary(catalogueDbPath, { kind: 'volumes' }, () => getIndexedVolumes())
  async function allDrivesIds(): Promise<string[]> {
    const stored = getDriveScopePref()
    const key = getCatalogueVersion() + '|' + (stored ?? '')
    if (scopeCache?.key === key) return scopeCache.ids
    const ids = resolveScope(parseScope(stored), await indexedVolumes())
    scopeCache = { key, ids }
    return ids
  }
  /** The volume ids a drive key stands for: All Drives' selection, or the volume verifiably at a letter. */
  async function volumesFor(raw: unknown): Promise<string[]> {
    if (raw === ALL_DRIVES_KEY) return allDrivesIds()
    const drive = normalizeDrive(raw)
    const v = drive ? getCachedVolumeId(drive) : null
    return v ? [v] : []
  }
  /** Where a volume is mounted right now, if anywhere. */
  function mountedLetterOf(volumeId: string): string | null {
    for (const l of knownDriveLetters) if (getCachedVolumeId(l) === volumeId) return l
    return null
  }
  /**
   * Marks rows whose own volume is not the one mounted at their letter now:
   * its drive is unplugged, or that letter now belongs to another drive. The
   * row stays listed with any thumbnail it already has; without one it shows
   * as "drive not connected" rather than asking for a thumbnail that would be
   * made from whatever the letter holds now.
   */
  function annotateOffline<T extends Record<string, unknown>>(rows: T[]): T[] {
    markOffline(rows as unknown as { path: string }[], (letter) => getCachedVolumeId(letter))
    return rows
  }
  async function driveScopeInfo(): Promise<unknown> {
    const vols = await indexedVolumes()
    const scope = parseScope(getDriveScopePref())
    const included = new Set(resolveScope(scope, vols))
    return {
      scope,
      volumes: vols.map((v) => ({ ...v, mountedLetter: mountedLetterOf(v.volumeId), included: included.has(v.volumeId) }))
    }
  }
  ipcMain.handle('drive-scope', () => driveScopeInfo())
  ipcMain.handle('set-drive-scope', (_event, raw: unknown) => {
    setDriveScopePref(JSON.stringify(parseScope(raw)))
    scopeCache = null
    return driveScopeInfo()
  })
  /**
   * Opening All Drives reads nothing from any drive. It only brings each
   * mounted, selected volume's records onto the letter it has now (the same
   * repair opening that drive alone does), so a drive that came back under a
   * different letter shows its files, not a stranger's at its old one.
   */
  async function openAllDrives(): Promise<void> {
    currentOpenDrive = ALL_DRIVES_KEY
    syncService.cancel()
    const t0 = Date.now()
    await refreshVolumeCache()
    const ids = await allDrivesIds()
    let mounted = 0
    for (const id of ids) {
      const letter = mountedLetterOf(id)
      if (!letter) continue
      mounted++
      reconcileDriveLetterForVolume(id, letter)
    }
    const vols = await indexedVolumes()
    const chosen = new Set(await allDrivesIds())
    const indexed = vols.filter((v) => chosen.has(v.volumeId)).reduce((n, v) => n + v.count, 0)
    diag('open-drive', `All Drives: ${ids.length} volume(s), ${mounted} connected, ${indexed} records, ${Date.now() - t0}ms`)
    if (currentOpenDrive !== ALL_DRIVES_KEY) return
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('drive-opened', { drive: ALL_DRIVES_KEY, indexed, needsInitialScan: false, identityUnresolved: false })
    }
  }

  async function normalizeQuery(raw: unknown): Promise<LibraryQuery | null> {
    const q = (raw ?? {}) as Partial<LibraryQuery>
    if (q.drive === ALL_DRIVES_KEY) {
      const navs = ['all', 'photos', 'videos', 'docs', 'screenshots', 'places', 'favourites']
      return {
        drive: ALL_DRIVES_KEY,
        volumeId: null,
        volumeIds: await allDrivesIds(),
        nav: (navs.includes(String(q.nav)) ? q.nav : 'all') as LibraryQuery['nav'],
        search: typeof q.search === 'string' ? q.search.slice(0, 200) : '',
        groupBy: (GROUP_BYS as readonly string[]).includes(String(q.groupBy)) ? (q.groupBy as LibraryQuery['groupBy']) : 'day',
        order: q.order === 'reverse' ? 'reverse' : 'default',
        sort: (SORT_KEYS as readonly string[]).includes(String(q.sort)) ? (q.sort as LibraryQuery['sort']) : 'date',
        bbox: normalizeBounds((q as { bbox?: unknown }).bbox),
        cells: normalizeCells((q as { cells?: unknown }).cells),
        collectionId: normalizeCollectionId(q.collectionId),
        folder: normalizeFolder(q.folder)
      }
    }
    const drive = q.drive === SAMPLE_DRIVE_KEY ? SAMPLE_DRIVE_KEY : normalizeDrive(q.drive)
    if (!drive) return null
    const navs = ['all', 'photos', 'videos', 'docs', 'screenshots', 'places', 'favourites']
    return {
      drive,
      // Read from the same live cache open-drive/scan primed - never trusted
      // from the renderer, and never re-resolved per page/summary/cluster
      // request (that would mean a PowerShell shell-out per keystroke).
      volumeId: drive === SAMPLE_DRIVE_KEY ? null : getCachedVolumeId(drive),
      nav: (navs.includes(String(q.nav)) ? q.nav : 'all') as LibraryQuery['nav'],
      search: typeof q.search === 'string' ? q.search.slice(0, 200) : '',
      groupBy: (GROUP_BYS as readonly string[]).includes(String(q.groupBy)) ? (q.groupBy as LibraryQuery['groupBy']) : 'day',
      order: q.order === 'reverse' ? 'reverse' : 'default',
      sort: (SORT_KEYS as readonly string[]).includes(String(q.sort)) ? (q.sort as LibraryQuery['sort']) : 'date',
      bbox: normalizeBounds((q as { bbox?: unknown }).bbox),
      cells: normalizeCells((q as { cells?: unknown }).cells),
      collectionId: normalizeCollectionId(q.collectionId),
      folder: normalizeFolder(q.folder)
    }
  }

  /** One event's id (a positive integer), or nothing. Only ever a bound SQL parameter. */
  function normalizeCollectionId(raw: unknown): number | null {
    return Number.isSafeInteger(raw) && (raw as number) > 0 ? (raw as number) : null
  }

  /** A folder prefix ("C:\Pictures\") or nothing. Only ever a bound SQL parameter. */
  function normalizeFolder(raw: unknown): string | null {
    return typeof raw === 'string' && raw.length <= 4096 && /^[A-Za-z]:\\/.test(raw) && raw.endsWith('\\')
      ? raw
      : null
  }

  /** A map pin's cells: a real cell size and integer ids, or nothing. Only ever bound SQL parameters. */
  function normalizeCells(raw: unknown): { size: number; ids: number[] } | null {
    const c = raw as { size?: unknown; ids?: unknown } | null | undefined
    if (!c || typeof c !== 'object' || !Array.isArray(c.ids)) return null
    const size = Number(c.size)
    if (!Number.isFinite(size) || size <= 0 || size > 360) return null
    const ids = c.ids.slice(0, 5000).filter((v): v is number => Number.isSafeInteger(v) && (v as number) >= 0)
    return ids.length ? { size, ids } : null
  }

  /** Four finite edges or nothing - a half-specified box must not widen a query. */
  function normalizeBounds(raw: unknown): {
    minLat: number
    maxLat: number
    minLng: number
    maxLng: number
  } | null {
    const b = raw as Record<string, unknown> | null | undefined
    if (!b || typeof b !== 'object') return null
    const n = (v: unknown): number | null => (Number.isFinite(Number(v)) ? Number(v) : null)
    const minLat = n(b.minLat)
    const maxLat = n(b.maxLat)
    const minLng = n(b.minLng)
    const maxLng = n(b.maxLng)
    if (minLat === null || maxLat === null || minLng === null || maxLng === null) return null
    return { minLat, maxLat, minLng, maxLng }
  }

  // Summaries, pages and map clusters are read on the library worker, never on
  // this thread (see libraryWorker.ts); each answer carries the version it was
  // read at, from the same snapshot as its rows.
  // An optional anchor (a file the renderer had at the top of the viewport)
  // comes back as anchorIndex: where that file sits in this query's ordering.
  ipcMain.handle('library-summary', async (_event, raw, rawAnchor) => {
    const q = await normalizeQuery(raw)
    if (!q) return { total: 0, groups: [], version: getCatalogueVersion() }
    const anchor = normalizeAnchor(rawAnchor)
    const t0 = Date.now()
    const res = await readLibrary(catalogueDbPath, { kind: 'summary', query: q, anchor }, () => getLibrarySummary(q, anchor))
    diag('library', `summary ${q.drive}/${q.nav}/${q.groupBy}: ${res.total} files in ${res.groups.length} groups (${Date.now() - t0}ms)`)
    return res
  })

  // Folder view: one folder's subfolders, read on the library worker.
  ipcMain.handle('library-folders', async (_event, raw) => {
    const q = await normalizeQuery(raw)
    if (!q) return []
    const t0 = Date.now()
    const rows = await readLibrary(catalogueDbPath, { kind: 'folderChildren', query: q }, () => getFolderChildren(q))
    diag('library', `folders ${q.folder ?? q.drive}: ${rows.length} entries (${Date.now() - t0}ms)`)
    return rows
  })

  ipcMain.handle('library-map-clusters', async (_event, raw) => {
    const { query, zoom, bounds } = (raw ?? {}) as {
      query?: unknown
      zoom?: number
      bounds?: { minLat: number; maxLat: number; minLng: number; maxLng: number }
    }
    const q = await normalizeQuery(query)
    if (!q) return { clusters: [] }
    const num = (v: unknown): number | null => (Number.isFinite(Number(v)) ? Number(v) : null)
    const minLat = num(bounds?.minLat)
    const maxLat = num(bounds?.maxLat)
    const minLng = num(bounds?.minLng)
    const maxLng = num(bounds?.maxLng)
    // A viewport is only applied when all four edges are real numbers -
    // a partial box would silently widen the query to the whole world.
    const bbox =
      minLat !== null && maxLat !== null && minLng !== null && maxLng !== null
        ? { minLat, maxLat, minLng, maxLng }
        : null
    const z = Math.max(0, Math.min(22, Math.floor(Number(zoom) || 2)))
    const t0 = Date.now()
    const clusters = await readLibrary(catalogueDbPath, { kind: 'clusters', query: { ...q, bbox }, zoom: z }, () =>
      getMapClusters({ ...q, bbox }, z)
    )
    diag('map', `clusters z${z}: ${clusters.length} cells (${Date.now() - t0}ms)`)
    return { clusters }
  })

  // A wrong position, corrected by hand (locationFix.ts). The place's files are
  // exactly its cells - what its panel lists; without cells nothing is written.
  ipcMain.handle('set-place-location', async (_event, raw) => {
    const { query, to } = (raw ?? {}) as { query?: unknown; to?: unknown }
    const q = await normalizeQuery(query)
    const target = parseLocationTarget(to)
    if (!q || !q.cells || target === undefined) return { ok: false, changed: 0 }
    const changed = setPlaceLocation(q, target) ?? 0
    diag('map', `location ${target ? 'moved' : 'removed'} for ${changed} files`)
    return { ok: true, changed }
  })

  ipcMain.handle('file-location', (_event, raw) => {
    const { path: p, volumeId } = (raw ?? {}) as { path?: unknown; volumeId?: unknown }
    if (typeof p !== 'string') return null
    return getFileLocation(p, typeof volumeId === 'string' ? volumeId : null)
  })

  ipcMain.handle('restore-file-location', async (_event, raw) => {
    const { path: p, volumeId } = (raw ?? {}) as { path?: unknown; volumeId?: unknown }
    if (typeof p !== 'string') return false
    return restoreFileLocation(p, typeof volumeId === 'string' ? volumeId : null)
  })

  ipcMain.handle('library-page', async (_event, raw) => {
    const { query, offset, limit } = (raw ?? {}) as { query?: unknown; offset?: number; limit?: number }
    const q = await normalizeQuery(query)
    if (!q) return { offset: 0, rows: [], version: getCatalogueVersion() }
    const from = Math.max(0, Math.floor(Number(offset) || 0))
    const size = Math.max(1, Math.min(Math.floor(Number(limit) || 100), MAX_PAGE_SIZE))
    const page = await readLibrary(catalogueDbPath, { kind: 'page', query: q, offset: from, limit: size }, () =>
      getLibraryPage(q, from, size)
    )
    // A single drive is open because it is mounted, so only All Drives can hold offline rows.
    if (q.drive === ALL_DRIVES_KEY) annotateOffline(page.rows as unknown as Record<string, unknown>[])
    return { offset: from, ...page }
  })

  // Explicit reconciliation. Never triggered by opening a drive.
  ipcMain.on('reconcile-drive', (_event, drivePath: string) => {
    runScan(drivePath, { forceFull: false }).catch((err) => diag('reconcile', String(err)))
  })

  ipcMain.on('scan-drive', (_event, drivePath: string) => {
    runScan(drivePath, { forceFull: false }).catch((err) => console.error('[scan-drive]', err))
  })

  // Discovery has to be stoppable, not just waitable. Rows already committed
  // are kept: they are files that were really found.
  ipcMain.handle('cancel-scan', (_event, drivePath: unknown) => {
    const drive = normalizeDrive(drivePath)
    if (!drive) return { cancelled: false }
    const cancelled = cancelScanUtilityProcess(drive)
    diag('scan', `${drive}: cancel requested (${cancelled ? 'stopped' : 'nothing running'})`)
    return { cancelled }
  })

  ipcMain.on('rescan-drive', (_event, drivePath: string) => {
    runScan(drivePath, { forceFull: true }).catch((err) => console.error('[rescan-drive]', err))
  })

  ipcMain.handle('incremental-sync-drive', async (_event, drivePath: string) => {
    const drive = normalizeDrive(drivePath)
    if (!drive) return { fullScanNeeded: false, count: 0, volumeId: null }
    return incrementalSyncDrive(drive)
  })

  ipcMain.handle('get-volume-id', async (_event, drivePath: string) => {
    const drive = normalizeDrive(drivePath)
    return drive ? getVolumeId(drive) : null
  })

  // The user explicitly asked for this drive, so it applies straight away.
  // The diagnostic sample is addressed by its own key rather than a drive
  // letter, so it has to bypass normalizeDrive (which only accepts "C:" forms).
  ipcMain.on('get-files', (_event, drivePath: string) => {
    if (drivePath === SAMPLE_DRIVE_KEY) {
      sendFilesUpdated(SAMPLE_DRIVE_KEY, 'initial')
      return
    }
    const drive = normalizeDrive(drivePath)
    if (drive) sendFilesUpdated(drive, 'initial')
  })

  ipcMain.on('toggle-favourite', (_event, filePath: string, volumeId?: unknown) => {
    if (!isSafeLocalPath(filePath)) return
    // Reads back through the scanner's existing connection. Opening a second
    // better-sqlite3 handle per toggle meant a fresh WAL attach, page cache and
    // teardown for a single-row read, on the main thread, per click.
    const isFav = toggleFavourite(filePath, typeof volumeId === 'string' ? volumeId : volumeId === null ? null : undefined)
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('favourite-toggled', { filePath, isFav })
    }
  })

  // Favourites and trash are scoped per volume, never merged across drives -
  // the renderer always names the drive it means, resolved here to the same
  // live-cached identity every other query uses, and every response is
  // tagged with that drive so a renderer that has since switched drives can
  // tell a late answer apart from a current one instead of briefly showing
  // it.
  ipcMain.on('get-favourites', async (_event, drivePath: unknown) => {
    if (drivePath === ALL_DRIVES_KEY) {
      // Marked like gallery rows: a disconnected drive's favourite is never opened or revealed.
      const files = annotateOffline(getFavourites(await allDrivesIds()) as unknown as Record<string, unknown>[])
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('favourites-updated', { drive: ALL_DRIVES_KEY, files })
      return
    }
    const drive = normalizeDrive(drivePath)
    const volumeId = drive ? getCachedVolumeId(drive) : null
    const files = getFavourites(volumeId)
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('favourites-updated', { drive, files })
    }
  })

  // ── SOFT DELETE (TRASH) ──
  /**
   * Re-push the favourites list for one volume. Trashing or restoring a
   * favourited file changes what the badge and the Favourites view should
   * show, and both read this one push - so it has to be resent, not just
   * recomputed on next launch.
   */
  // Tagged with the drive, like every other favourites push. It used to carry
  // only volumeId, and the renderer - which drops a favourites list not
  // tagged with the open drive - discarded it, so a trashed favourite stayed
  // in the Favourites view and its count.
  const pushFavourites = (volumeId: string | null, refs: ReturnType<typeof safePathRefs>): void => {
    if (!mainWindow || mainWindow.isDestroyed()) return
    if (currentOpenDrive === ALL_DRIVES_KEY) {
      void allDrivesIds().then((ids) => {
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('favourites-updated', { drive: ALL_DRIVES_KEY, files: annotateOffline(getFavourites(ids) as unknown as Record<string, unknown>[]) })
      })
      return
    }
    const first = refs[0]
    const drive = first ? normalizeDrive(typeof first === 'string' ? first : first.path) : null
    mainWindow.webContents.send('favourites-updated', { drive, files: getFavourites(volumeId) })
  }

  // The refs a batch operates on all come from one open drive in practice;
  // the first ref that actually carries an identity (set by a single-file
  // action that already knew its row's volume) is trusted, falling back to
  // whatever the ref's own letter currently resolves to for a plain-path
  // batch (multi-select) that never carried one.
  const resolveVolumeIdForRefs = (refs: ReturnType<typeof safePathRefs>): string | null => {
    for (const r of refs) {
      if (typeof r !== 'string' && r.volumeId !== undefined) return r.volumeId
    }
    const first = refs[0]
    if (!first) return null
    const path = typeof first === 'string' ? first : first.path
    return getCachedVolumeId(path.slice(0, 2))
  }

  // Reports what actually happened per file: the renderer has already taken
  // the tiles away, and puts back exactly the ones listed as failed.
  ipcMain.handle('delete-files', (_event, filePaths: unknown) => {
    const refs = safePathRefs(filePaths)
    const r = softDeleteFiles(refs)
    pushFavourites(resolveVolumeIdForRefs(refs), refs)
    if (r.failed.length) diag('trash', `${r.failed.length} of ${refs.length} could not be moved to Trash (no live record)`)
    return r
  })

  // ── TRASH IPC HANDLERS ──
  ipcMain.handle('restore-files', (_event, filePaths: unknown) => {
    const refs = safePathRefs(filePaths)
    const r = restoreFiles(refs)
    pushFavourites(resolveVolumeIdForRefs(refs), refs)
    return { ...r, ok: r.failed.length === 0 }
  })

  ipcMain.handle('delete-files-permanently', async (_event, filePaths: unknown) => {
    const refs = safePathRefs(filePaths)
    const r = await deleteFilesPermanently(refs, getDeleteModePref())
    pushFavourites(resolveVolumeIdForRefs(refs), refs)
    return r
  })

  // All Drives: the trash of every selected volume, each file still on its own.
  ipcMain.handle('empty-trash', async (_event, drivePath: unknown) => {
    const out = { success: true, count: 0, left: 0 }
    for (const v of await volumesFor(drivePath)) {
      const r = await emptyTrash(v, getDeleteModePref())
      out.success &&= r.success
      out.count += r.count
      out.left += r.left
    }
    return out
  })

  ipcMain.handle('get-trashed-files', async (_event, drivePath: unknown) => {
    const files = (await volumesFor(drivePath)).flatMap((v) => getTrashedFiles(v))
    if (drivePath === ALL_DRIVES_KEY) annotateOffline(files as unknown as Record<string, unknown>[])
    return files.sort((a, b) => String(b.trashed_at ?? '').localeCompare(String(a.trashed_at ?? '')))
  })

  ipcMain.handle('get-trash-count', async (_event, drivePath: unknown) =>
    (await volumesFor(drivePath)).reduce((n, v) => n + getTrashCount(v), 0)
  )

  // ── BACKGROUND SCANS ── (duplicates and disk usage). Each kind runs through a
  // ScanQueue, so leaving the page never stops a scan. The last result of each
  // drive is saved, shown at once (also after a restart) and refreshed in the
  // background when the app starts (refreshScansOnStart).
  const toRenderer = (channel: string, payload: unknown): void => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload)
  }
  /** A drive key: a letter, or All Drives. */
  const scanKey = (raw: unknown): string | null => (raw === ALL_DRIVES_KEY ? ALL_DRIVES_KEY : normalizeDrive(raw))
  const sameVolumes = (a: string[], b: string[]): boolean => a.length > 0 && a.join('|') === b.join('|')
  const writeJsonAtomic = (path: string, data: unknown): void => {
    try {
      fs.writeFileSync(`${path}.tmp`, JSON.stringify(data))
      fs.renameSync(`${path}.tmp`, path)
    } catch (err) {
      diag('scans', `could not save ${path}: ${err}`)
    }
  }

  // ── DUPLICATES ── (duplicatesWorker.ts)
  type DupSaved = { volumes: string[]; at: number; groups: number[][] }
  const dupSavedPath = join(app.getPath('userData'), 'duplicates.json')
  let dupSaved: Record<string, DupSaved> = {}
  try {
    dupSaved = JSON.parse(fs.readFileSync(dupSavedPath, 'utf8'))
  } catch {
    // No search saved yet.
  }
  const duplicates = new ScanQueue<{ groups: number[][] } | { error: string }>(
    (key, onProgress) => {
      let w: Worker | null = null
      let stopped = false
      const done = (async () => {
        const volumes = await volumesFor(key)
        const letters: Record<string, string> = {}
        for (const v of volumes) {
          const l = mountedLetterOf(v)
          if (l) letters[v] = l
        }
        if (stopped) return { cancelled: true as const }
        const worker = new Worker(join(__dirname, 'duplicatesWorker.js'), { workerData: { dbPath: catalogueDbPath, letters } })
        w = worker
        return new Promise<{ groups: number[][] } | { error: string } | { cancelled: true }>((resolve) => {
          worker.on('message', (m: { type: string; groups?: number[][]; hashes?: [number, string][]; message?: string }) => {
            if (m.type === 'progress') onProgress(m)
            else if (m.type === 'done') {
              saveFileHashes(m.hashes ?? [])
              dupSaved[key] = { volumes, at: Date.now(), groups: m.groups ?? [] }
              writeJsonAtomic(dupSavedPath, dupSaved)
              resolve({ groups: m.groups ?? [] })
              void worker.terminate()
            } else if (m.type === 'error') {
              diag('duplicates', `search failed: ${m.message}`)
              resolve({ error: m.message ?? 'The search failed.' })
            }
          })
          worker.on('error', (e) => resolve({ error: e.message }))
          // Terminated before 'done': the user cancelled.
          worker.on('exit', () => resolve({ cancelled: true }))
        })
      })()
      return {
        done,
        stop: () => {
          stopped = true
          void w?.terminate()
        }
      }
    },
    (key, p) => toRenderer('duplicates-progress', { drive: key, ...(p as object) })
  )
  /** The saved result of a drive, if it was made on the drive mounted there now. */
  async function savedDuplicates(key: string): Promise<DupSaved | null> {
    const s = dupSaved[key]
    if (!s) return null
    return key === ALL_DRIVES_KEY || sameVolumes(await volumesFor(key), s.volumes) ? s : null
  }
  /** Each copy marked with why it is likely needed where it is, if it is. Folders are listed fresh each time. */
  async function withNeeded(groups: ScannedFile[][]): Promise<ScannedFile[][]> {
    const listed = new Map<string, Promise<string[] | null>>()
    const list = (dir: string): Promise<string[] | null> => {
      let p = listed.get(dir)
      if (!p) listed.set(dir, (p = fs.promises.readdir(dir).catch(() => null)))
      return p
    }
    await Promise.all(
      groups.flat().map(async (f) => {
        const why = await neededWhere(f.path, list)
        if (why) f.needed = why
      })
    )
    return groups
  }
  ipcMain.handle('find-duplicates', async (_event, raw: unknown) => {
    const key = scanKey(raw)
    if (!key) return { error: 'Pick a drive first.' }
    const r = await duplicates.run(key)
    return 'groups' in r ? { groups: await withNeeded(filesByIdGroups(r.groups)) } : r
  })
  /** What the page shows on opening: the saved result, and whether a search is running. */
  ipcMain.handle('duplicates-state', async (_event, raw: unknown) => {
    const key = scanKey(raw)
    if (!key) return null
    const s = await savedDuplicates(key)
    return {
      running: duplicates.has(key),
      progress: duplicates.progress.get(key),
      at: s?.at,
      groups: s ? await withNeeded(filesByIdGroups(s.groups)) : undefined
    }
  })
  ipcMain.handle('cancel-duplicates', (_event, raw: unknown) => {
    const key = scanKey(raw)
    if (key) duplicates.cancel(key)
    return true
  })

  // ── DISK USAGE ── (diskUsageWorker.ts). The worker saves each drive's last walk
  // as disk-usage/<letter>.json.gz (with <letter>.json saying which drive it was);
  // the walk last viewed stays in memory, so revisiting the page is instant.
  type DuSaved = DuResult & { drive: string; volume: string; at: number }
  const duDir = join(app.getPath('userData'), 'disk-usage')
  const duFiles = (drive: string): { data: string; meta: string } => ({
    data: join(duDir, `${drive[0]}.json.gz`),
    meta: join(duDir, `${drive[0]}.json`)
  })
  let duMem: DuSaved | null = null
  /** The drive's saved walk, if it was made on the drive mounted at that letter now. */
  function savedDiskUsageMeta(drive: string): { volume: string; at: number } | null {
    const volume = getCachedVolumeId(drive)
    if (!volume) return null
    try {
      const m = JSON.parse(fs.readFileSync(duFiles(drive).meta, 'utf8'))
      return m.volume === volume ? m : null
    } catch {
      return null
    }
  }
  // A load in flight, so the start-up warm-up and a page opening meanwhile parse the file once.
  let duLoad: { key: string; p: Promise<DuSaved | null> } | null = null
  async function savedDiskUsage(drive: string): Promise<DuSaved | null> {
    const meta = savedDiskUsageMeta(drive)
    if (!meta) return null
    if (duMem?.drive === drive && duMem.volume === meta.volume && duMem.at === meta.at) return duMem
    const key = `${drive}|${meta.volume}|${meta.at}`
    if (duLoad?.key !== key) {
      const p = loadSavedDiskUsage(drive).finally(() => {
        // Dropped once settled: duMem holds the walk, and a failed read is tried again next time.
        if (duLoad?.p === p) duLoad = null
      })
      duLoad = { key, p }
    }
    return duLoad.p
  }
  async function loadSavedDiskUsage(drive: string): Promise<DuSaved | null> {
    try {
      const raw = await promisify(zlib.gunzip)(await fs.promises.readFile(duFiles(drive).data))
      const t = Date.now()
      duMem = JSON.parse(raw.toString()) as DuSaved
      diag('disk-usage', `loaded the saved walk of ${drive}: ${raw.length} bytes parsed in ${Date.now() - t} ms`)
      return duMem
    } catch (err) {
      diag('disk-usage', `could not read the saved walk of ${drive}: ${err}`)
      return null
    }
  }
  const diskUsage = new ScanQueue<{ ok: true } | { error: string }>(
    (drive, onProgress) => {
      const volume = getCachedVolumeId(drive) ?? ''
      const started = Date.now()
      try {
        fs.mkdirSync(duDir, { recursive: true })
      } catch {
        // Saving then fails quietly in the worker; the walk still shows.
      }
      const w = new Worker(join(__dirname, 'diskUsageWorker.js'), {
        workerData: { root: `${drive}\\`, save: volume ? { ...duFiles(drive), drive, volume } : undefined }
      })
      const done = new Promise<{ ok: true } | { error: string } | { cancelled: true }>((resolve) => {
        w.on('message', (m: { type: string; message?: string; at?: number } & Partial<DuResult>) => {
          if (m.type === 'progress') onProgress(m)
          else if (m.type === 'done' && m.tree) {
            duMem = { tree: m.tree, files: m.files ?? 0, denied: m.denied ?? 0, capacity: m.capacity, free: m.free, drive, volume, at: m.at ?? Date.now() }
            diag('disk-usage', `${drive} ${duMem.files} files, ${duMem.denied} folders unreadable, ${Date.now() - started} ms`)
            resolve({ ok: true })
            void w.terminate()
          } else if (m.type === 'error') {
            diag('disk-usage', `walk failed: ${m.message}`)
            resolve({ error: m.message ?? 'The scan failed.' })
          }
        })
        w.on('error', (e) => resolve({ error: e.message }))
        // Terminated before 'done': the user cancelled.
        w.on('exit', () => resolve({ cancelled: true }))
      })
      return { done, stop: () => void w.terminate() }
    },
    (drive, p) => toRenderer('disk-usage-progress', { drive, ...(p as object) })
  )
  ipcMain.handle('disk-usage-scan', async (_event, raw: unknown) => {
    const drive = normalizeDrive(raw)
    if (!drive) return { error: 'Pick a drive first.' }
    return diskUsage.run(drive)
  })
  ipcMain.handle('disk-usage-state', (_event, raw: unknown) => {
    const drive = normalizeDrive(raw)
    if (!drive) return null
    return { running: diskUsage.has(drive), progress: diskUsage.progress.get(drive) }
  })
  ipcMain.handle('disk-usage-view', async (_event, raw: unknown, rawPath: unknown) => {
    const drive = normalizeDrive(raw)
    const r = drive ? await savedDiskUsage(drive) : null
    if (!r) return null
    const path =
      Array.isArray(rawPath) && rawPath.length <= 256 && rawPath.every((s) => typeof s === 'string')
        ? (rawPath as string[])
        : []
    const node = findNode(r.tree, path)
    if (!node) return null
    return { node: duView(node, 4), path, total: r.tree.size, files: r.files, denied: r.denied, capacity: r.capacity, free: r.free, at: r.at }
  })
  ipcMain.handle('cancel-disk-usage', (_event, raw: unknown) => {
    const drive = normalizeDrive(raw)
    if (drive) diskUsage.cancel(drive)
    return true
  })

  /**
   * When the app starts, refresh in the background each connected drive that
   * has a saved result: duplicates first (quick, saved fingerprints), then disk
   * usage, one drive at a time. A drive that is unplugged, or whose letter now
   * belongs to another drive, is left alone.
   */
  async function refreshScansOnStart(): Promise<void> {
    const dups: Promise<unknown>[] = []
    for (const key of Object.keys(dupSaved)) if (await savedDuplicates(key)) dups.push(duplicates.run(key))
    await Promise.all(dups)
    let names: string[] = []
    try {
      names = fs.readdirSync(duDir)
    } catch {
      // No walk saved yet.
    }
    const drives = names
      .map((n) => /^([A-Z])\.json$/.exec(n)?.[1])
      .filter((l): l is string => !!l && !!savedDiskUsageMeta(`${l}:`))
      .map((l) => `${l}:`)
    // Open the first saved walk now (a second or so for a system drive), so the
    // Disk usage page shows it at once instead of while the refresh below runs.
    if (drives[0]) await savedDiskUsage(drives[0])
    for (const d of drives) void diskUsage.run(d)
  }
  mainWindow.webContents.once('did-finish-load', () => {
    // After the start-up work (drive detection, sync) has had its turn.
    setTimeout(() => {
      if (isQuitting || safeMode.enabled) return
      refreshScansOnStart().catch((err) => diag('scans', `start-up refresh failed: ${err}`))
    }, 20_000)
  })

  // ── SKIP CONFIRM PREF ──
  ipcMain.handle('get-skip-confirm', () => getSkipConfirm())
  ipcMain.handle('set-skip-confirm', (_event, skip: boolean) => {
    setSkipConfirm(skip)
    return true
  })

  ipcMain.handle('get-tile-size', () => getTileSizePref())
  ipcMain.handle('set-tile-size', (_event, size: number) => {
    setTileSizePref(size)
    return true
  })

  ipcMain.handle('get-view-order', () => getViewOrderPref())
  ipcMain.handle('set-view-order', (_event, order: 'default' | 'reverse') => {
    setViewOrderPref(order)
    return true
  })

  ipcMain.handle('get-delete-mode', () => getDeleteModePref())
  ipcMain.handle('set-delete-mode', (_event, mode: unknown) => {
    setDeleteModePref(parseDeleteMode(mode))
    return getDeleteModePref()
  })
  ipcMain.handle('get-hover-previews', () => getHoverPreviewsPref())
  ipcMain.handle('set-hover-previews', (_event, enabled: boolean) => {
    setHoverPreviewsPref(enabled)
    return true
  })

  // The app's own full screen: current state, and the preference for launch.
  ipcMain.handle('get-window-fullscreen', () => appFullscreen)
  ipcMain.handle('set-viewer-fullscreen', (_event, on: unknown) => {
    viewerFullscreen = on === true ? true : on === false ? false : null
    applyWindowFullscreen()
    return viewerFullscreen ?? appFullscreen
  })
  ipcMain.handle('set-window-fullscreen', (_event, on: unknown) => {
    setAppFullscreen(on === true)
    return appFullscreen
  })
  // The corner controls. Close takes the same path as the frame's own X.
  ipcMain.handle('window-minimize', () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.minimize()
  })
  ipcMain.handle('window-close', () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close()
  })
  ipcMain.handle('get-start-fullscreen', () => getStartFullscreenPref())
  ipcMain.handle('set-start-fullscreen', (_event, on: unknown) => {
    setStartFullscreenPref(on === true)
    return true
  })
  ipcMain.handle('get-update-mode', () => getUpdateModePref())
  // Read at every scheduled check, so a change applies without a restart.
  ipcMain.handle('set-update-mode', (_event, mode: unknown) => {
    if (isUpdateMode(mode)) setUpdateModePref(mode)
    return getUpdateModePref()
  })
  // Registered with the other handlers, so the renderer can always ask for the
  // state; the first check waits until startup has settled. Not in safe mode:
  // a diagnostic session must not change the app under test.
  initUpdates({
    getWindow: () => mainWindow,
    log: (m) => diag('updates', m),
    getMode: getUpdateModePref,
    isBusy: () => transfersInFlight > 0,
    safeMode: safeMode.enabled
  })
  // 1.6.0: Update History / What's New and opt-in analytics (releaseAndPrivacy.ts).
  // The version the user had before is read once and this one recorded at once,
  // so an update is counted and announced once even if DiskFrame quits early.
  const previousVersion = getLastSeenVersion()
  if (previousVersion !== app.getVersion()) setLastSeenVersion(app.getVersion())
  initReleaseHistory({
    ipcMain,
    fetch: (url, init) => net.fetch(url, init),
    userData: app.getPath('userData'),
    currentVersion: app.getVersion(),
    previousVersion,
    log: (m) => diag('updates', m)
  })
  initAnalytics({
    app,
    ipcMain,
    fetch: (url, init) => net.fetch(url, init),
    // No key in a build without one, and none in safe mode: then nothing is ever sent.
    projectKey: safeMode.enabled ? '' : __DF_POSTHOG_KEY__,
    currentVersion: app.getVersion(),
    previousVersion,
    getPrefs: getPrivacyPrefs,
    setPrefs: setPrivacyPrefs,
    log: (m) => diag('privacy', m)
  })
  initCalendar({
    db: catalogueDb,
    getWindow: () => mainWindow,
    prefs: { get: getCalendarPrefs, set: setCalendarPrefs },
    log: (m) => diag('calendar', m),
    safeMode: safeMode.enabled,
    // Only a drive the user allowed is ever matched (calendarConsent.ts); any
    // other drive resolves to no volume, so the matcher reads none of its files.
    volumeOf: (drive) => {
      const v = getCachedVolumeId(drive)
      return isMatchingAllowed(catalogueDb as unknown as ConsentDb, v) ? v : null
    },
    isSafeLocalPath,
    coverFor: coverForFile,
    // Off the main thread; answered on it only if the worker is unavailable.
    readEvents: (volumeId, bufferMin) =>
      readLibrary(catalogueDbPath, { kind: 'events', volumeId, bufferMin }, () => eventCards(catalogueDb, volumeId, bufferMin))
  })
  // Which drives Calendar matching may read. Choices are by volume, for indexed volumes only.
  ipcMain.handle('calendar-consent', async () => {
    const allowed = new Map(consentList(catalogueDb as unknown as ConsentDb).map((c) => [c.volumeId, c.allowed]))
    return (await indexedVolumes()).map((v) => ({ ...v, mountedLetter: mountedLetterOf(v.volumeId), allowed: allowed.get(v.volumeId) === true }))
  })
  ipcMain.handle('set-calendar-consent', async (_event, volumeId: unknown, allowed: unknown) => {
    if (typeof volumeId !== 'string' || typeof allowed !== 'boolean') return false
    if (!(await indexedVolumes()).some((v) => v.volumeId === volumeId)) return false
    setMatchingAllowed(catalogueDb as unknown as ConsentDb, volumeId, allowed, new Date())
    diag('calendar', `matching ${allowed ? 'allowed' : 'not allowed'} for a drive`)
    return true
  })
  // The bundled cities file, read once on first use (~150k lines). Missing or
  // unreadable means no place names - events are then titled by date.
  let gaz: Gazetteer | null | undefined
  const gazetteer = (): Gazetteer | null => {
    if (gaz !== undefined) return gaz
    try {
      const t0 = Date.now()
      // resources/** is unpacked from app.asar (electron-builder.yml asarUnpack).
      const root = app.getAppPath().replace('app.asar', 'app.asar.unpacked')
      gaz = parseGazetteer(fs.readFileSync(join(root, 'resources', 'geo', 'cities.tsv'), 'utf8'))
      diag('events', `cities file: ${gaz.name.length} places in ${Date.now() - t0}ms`)
    } catch {
      gaz = null
      diag('events', 'no cities file bundled: events are titled by date')
    }
    return gaz
  }
  initEvents({
    ipcMain,
    db: catalogueDb as unknown as ColDb,
    volumesFor,
    // Reads and discovery on the library worker; the main thread answers only if it is unavailable.
    listCards: (volumeIds, crossDrive) =>
      readLibrary(catalogueDbPath, { kind: 'collections', volumeIds, crossDrive }, () =>
        listCollections(catalogueDb as unknown as ColDb, volumeIds, { crossDrive })
      ),
    members: (id) => readLibrary(catalogueDbPath, { kind: 'collectionFiles', collectionId: id }, () => collectionFiles(catalogueDb as unknown as ColDb, id)),
    discover: (scopes, home) =>
      readLibrary(catalogueDbPath, { kind: 'discover', scopes, home }, () =>
        runDiscovery(catalogueDb as unknown as ColDb, catalogueDb as unknown as ColDb, scopes, { home }, new Date().toISOString(), (t) => -new Date(t).getTimezoneOffset())
      ),
    annotate: annotateOffline,
    cover: async (r) => {
      const a = checkPathAvailability(r.path, r.volumeId)
      return a.status === 'ok' ? coverForFile(a.resolved, extname(r.path), r.volumeId) : null
    },
    getPrefs: getDiscoveryPrefs,
    setPrefs: setDiscoveryPrefs,
    isSafeLocalPath,
    placeLabel: (spots) => {
      const g = gazetteer()
      return g ? labelFor(g, spots) : null
    },
    log: (m) => diag('events', m)
  })

  ipcMain.handle('get-ai-search-button', () => getAiSearchButtonPref())
  ipcMain.handle('set-ai-search-button', (_event, enabled: boolean) => {
    setAiSearchButtonPref(enabled)
    return true
  })

  // Bumps thumbnail generation for specific (currently-visible) files ahead of
  // the background backfill queue, instead of waiting for the DB-order pass.
  // Bounded concurrency (measured: unbounded Promise.all here could fire 50+
  // simultaneous sharp/ffmpeg spawns for one screen of thumbless tiles,
  // starving the renderer of CPU worse than the startup backfill did).
  // On-demand thumbnails for what is on screen.
  //
  // Scrolling re-asks for overlapping sets constantly, so without these guards
  // the same file is re-generated repeatedly and work for a viewport the user
  // has already left keeps running:
  //   - inFlight dedupes concurrent requests for the same path
  //   - failed remembers paths that could not produce a thumbnail, so a missing
  //     or unreadable file is not retried on every scroll (bounded, and cleared
  //     when the set gets large so a reconnected drive gets a fresh chance)
  //   - each call takes a token; when a newer call arrives the older one stops
  //     between files rather than finishing work nobody is looking at
  const thumbInFlight = new Set<string>()
  const thumbFailed = new Set<string>()
  // Pending work in three tiers - what is on screen, the band the user is
  // scrolling towards, then the rest of the open volume. See thumbQueue.ts.
  let thumbQueue: ThumbQueueState = EMPTY_QUEUE
  // The background tier yields to scrolling, not only to queued work: a burst
  // of wheel input is followed by requests, and the drive should be free for
  // them rather than busy with a file nobody is looking at.
  const BACKGROUND_AFTER_REQUEST_MS = 1500
  const BACKGROUND_MAX_IN_FLIGHT = 2
  let lastViewportRequestAt = 0
  let backgroundInFlight = 0
  viewportBusy = () =>
    queuedCount(thumbQueue) > 0 ||
    thumbInFlight.size > backgroundInFlight ||
    Date.now() - lastViewportRequestAt < BACKGROUND_AFTER_REQUEST_MS
  // When each path entered the queue. Queue wait and decode time are different
  // problems with opposite fixes, so they are never added together.
  const thumbEnqueuedAt = new Map<string, number>()
  const thumbStages = new ThumbStageStats()
  let thumbStageTimer: NodeJS.Timeout | null = null
  /** Summarised on a trailing timer rather than per thumbnail: one log line per
   *  burst of scrolling, instead of hundreds. */
  const scheduleStageReport = (): void => {
    if (thumbStageTimer) return
    thumbStageTimer = setTimeout(() => {
      thumbStageTimer = null
      const line = thumbStages.report()
      // Queue depth per tier and busy slots per kind, so a slow screen can be
      // told apart as "waiting behind other work" or "the work itself is slow".
      const q = thumbQueue
      if (line) {
        diag(
          'thumbs',
          `${line} | queued visible=${q.visible.length} prefetch=${q.prefetch.length} background=${q.background.length}` +
            ` | busy photo=${activeSlots.photo} video=${activeSlots.video} heic=${activeSlots.heic} (background ${backgroundInFlight})`
        )
      }
      thumbStages.reset()
    }, 3000)
  }

  /**
   * Bounded slots per kind of work, refilled on every request and every
   * completion.
   *
   * This replaced a per-request token that aborted the previous batch. That
   * scheme deadlocked: the token was bumped before the in-flight filter ran,
   * so a request whose paths were *all* already in flight did no work of its
   * own yet still cancelled the batch generating exactly those thumbnails.
   * Nothing re-requested them, because the visible set had stopped changing -
   * measured as 107 tiles pending indefinitely while the same files generated
   * in ~1s each when asked for directly. It then became one Promise.all round,
   * which served a request arriving as a round wound down with whichever one or
   * two workers were still alive; slots are now refilled every time instead.
   *
   * Three kinds over one priority order, because they load the machine in
   * completely different ways:
   *   photo  sharp inside this process, on its libuv pool. Four concurrent
   *          sharp/ffmpeg operations once starved the renderer badly enough to
   *          stall main-thread JS for seconds; the limit stays at two.
   *   video  one ffmpeg subprocess with -threads 1 each, scheduled by the OS
   *          and touching neither this event loop nor its pool. Queue WAIT,
   *          not decode, was the bottleneck there (cold 30-tile screen: 205ms
   *          mean generation, 1559ms mean wait), hence more slots.
   *   heic   the HEIC worker (heicPool.ts) - seconds of a core per photo, so a
   *          slot of its own: it must not hold a photo slot that a JPEG could
   *          use, and its pool is no deeper than this.
   */
  const SLOTS = { photo: 2, video: Math.min(6, Math.max(2, cpuCount() - 2)), heic: 1 }
  type ThumbKind = keyof typeof SLOTS
  // Slots only on-screen work may take. Without them, every slot could be
  // holding the band around the screen the user just left - measured after a
  // timeline jump: all six video slots on the previous screen's band, and the
  // first tile at the destination waiting 12.5s for one to come free.
  const RESERVED: Record<ThumbKind, number> = { photo: 1, video: 2, heic: 0 }
  const activeSlots: Record<ThumbKind, number> = { photo: 0, video: 0, heic: 0 }
  const speculativeSlots: Record<ThumbKind, number> = { photo: 0, video: 0, heic: 0 }
  const kindOf = (path: string): ThumbKind => {
    const ext = extname(path).toLowerCase()
    return VIDEO_THUMB_EXTS.has(ext) ? 'video' : ext === '.heic' ? 'heic' : 'photo'
  }
  let backgroundRetry: NodeJS.Timeout | null = null

  function pumpThumbs(): void {
    if (isQuitting) return
    for (const kind of Object.keys(SLOTS) as ThumbKind[]) {
      while (activeSlots[kind] < SLOTS[kind]) {
        const allowBackground = !viewportBusy() && backgroundInFlight < BACKGROUND_MAX_IN_FLIGHT
        const visibleOnly = speculativeSlots[kind] >= SLOTS[kind] - RESERVED[kind]
        const before = thumbQueue.background.length
        const visibleBefore = thumbQueue.visible.length
        const p = nextThumb(thumbQueue, (path) => kindOf(path) === kind, allowBackground, visibleOnly)
        if (p === undefined) break
        const background = thumbQueue.background.length < before
        const speculative = thumbQueue.visible.length === visibleBefore
        // Background work is only ever for the drive on screen.
        if (thumbInFlight.has(p) || thumbFailed.has(p) || (background && p.slice(0, 2) !== currentOpenDrive)) continue
        activeSlots[kind]++
        if (speculative) speculativeSlots[kind]++
        if (background) backgroundInFlight++
        void generateOne(p, background).finally(() => {
          activeSlots[kind]--
          if (speculative) speculativeSlots[kind]--
          if (background) {
            backgroundInFlight--
            if (thumbQueue.background.length === 0 && backgroundInFlight === 0) void refillBackground()
          }
          setImmediate(pumpThumbs)
        })
      }
    }
    // Background work held back by recent scrolling is looked at again once
    // that window has passed, without needing another request to arrive.
    if (thumbQueue.background.length > 0 && !backgroundRetry) {
      backgroundRetry = setTimeout(() => {
        backgroundRetry = null
        pumpThumbs()
      }, 500)
    }
  }

  /** Rows owed a thumbnail on the open drive, fed into the background tier a
   *  batch at a time. Stops at a batch that made no progress (every row failed
   *  or its drive went away), so the same rows are not re-read forever. */
  let backgroundDrive: string | null = null
  let backgroundProgress = 0
  let refilling = false
  async function refillBackground(): Promise<void> {
    const drive = backgroundDrive
    if (refilling) return
    if (!drive || drive !== currentOpenDrive || backgroundProgress === 0 || isQuitting) {
      backgroundDrive = null
      return
    }
    backgroundProgress = 0
    const volumeId = getCachedVolumeId(drive)
    refilling = true
    let owed: string[] = []
    try {
      owed = volumeId ? await owedThumbnailPaths(volumeId) : []
    } finally {
      refilling = false
    }
    // The user may have moved to another drive while the query ran.
    if (backgroundDrive !== drive || drive !== currentOpenDrive) return
    const paths = owed.filter((p) => !thumbInFlight.has(p) && !thumbFailed.has(p))
    thumbQueue = { ...thumbQueue, background: paths }
    if (paths.length === 0) {
      backgroundDrive = null
      return
    }
    diag('thumbs', `background: ${paths.length} owed on ${drive}`)
    pumpThumbs()
  }
  startBackgroundThumbs = (drive: string): void => {
    if (!subsystemEnabled(safeMode, 'thumbnails')) return
    backgroundDrive = drive
    backgroundProgress = 1
    if (backgroundInFlight === 0) void refillBackground()
  }

  let thumbRequestSeq = 0

  async function generateOne(p: string, background: boolean): Promise<void> {
    thumbInFlight.add(p)
    markOwnRead(p)
    const tPicked = Date.now()
    const waitMs = tPicked - (thumbEnqueuedAt.get(p) ?? tPicked)
    thumbEnqueuedAt.delete(p)
    let lookupMs = 0
    let generateMs = 0
    let writeMs = 0
    let deliverMs = 0
    let cacheHit = false
    let failed = false
    const pathVolumeId = getCachedVolumeId(p.slice(0, 2))
    // Tagged with the volume mounted at that letter - the only one a thumbnail
    // is ever made from - so All Drives patches that volume's tile and never
    // another volume's tile that shares the literal path.
    const send = (thumbPath: string): void => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('thumb-ready', { filePath: p, thumbPath, volumeId: pathVolumeId })
    }
    /** Remembers the failure; resolves to whether the file is there at all. */
    const recordFailure = (): Promise<boolean> => {
      thumbFailed.add(p)
      return recordThumbFailure(p, pathVolumeId).catch((err) => {
        console.error('[thumb] could not record failure', p, err)
        return false
      })
    }
    try {
      // Shared with the media protocol and file actions, so a tile, a preview
      // and an action all agree on why a path did not resolve. Asynchronous: a
      // busy or sleeping drive delays this tile, never the main thread.
      const tLookup = Date.now()
      const availability = await checkPathAvailabilityAsync(p)
      lookupMs = Date.now() - tLookup
      if (availability.status !== 'ok') {
        failed = true
        if (process.env.DF_TRACE_THUMBS) diag('thumbs', `unavailable ${availability.status}: ${p}`)
        // Anything that can come back on its own - a disconnected drive, a
        // relettered volume, a folder the user can still point us at - is never
        // remembered as failed, or it would stay broken after the situation is
        // fixed. Only a real miss on the right volume is remembered.
        const recoverable =
          availability.status === 'drive-offline' ||
          availability.status === 'volume-mismatch' ||
          availability.status === 'folder-missing'
        if (!recoverable) thumbFailed.add(p)
        send(
          availability.status === 'folder-missing'
            ? THUMB_FOLDER_MISSING
            : availability.status === 'no-access'
              ? THUMB_NO_ACCESS
              : recoverable
                ? THUMB_VOLUME_OFFLINE
                : THUMB_UNAVAILABLE
        )
        return
      }
      // Generated from wherever the original actually is now. A cached
      // thumbnail that has gone missing is regenerated from a readable original
      // rather than marking that original unavailable. A cache hit and a cold
      // generation both come back from here; whether the file already existed
      // is what separates "warm display" from "cold generation" in a measurement.
      const tGen = Date.now()
      const existedBefore = thumbCacheHit(availability.resolved, pathVolumeId)
      const thumbPath = await generateThumbForFile(availability.resolved, extname(p).toLowerCase(), pathVolumeId)
      generateMs = Date.now() - tGen
      cacheHit = existedBefore && thumbPath !== null
      if (thumbPath) {
        // Delivered to the renderer BEFORE being recorded. The tile only needs
        // the path; the catalogue write is bookkeeping, and making the pixels
        // wait for it is what the write stage used to cost.
        const tDeliver = Date.now()
        send(thumbPath)
        deliverMs = Date.now() - tDeliver
        const tWrite = Date.now()
        updateThumb(p, thumbPath, pathVolumeId)
        writeMs = Date.now() - tWrite
        if (background) backgroundProgress++
      } else {
        failed = true
        // Also remembered on disk. In-memory only meant every launch retried
        // every undecodable file, and the generation slots went to work already
        // known to be hopeless while visible video waited behind it. Bounded -
        // see MAX_THUMB_ATTEMPTS.
        // Availability checks folders, not files, so whether this one is
        // missing or merely has no picture in it is only known from the stat.
        send((await recordFailure()) ? THUMB_NO_PREVIEW : THUMB_UNAVAILABLE)
      }
    } catch (err) {
      void recordFailure()
      console.error('[thumb:onDemand]', p, err)
      send(THUMB_UNAVAILABLE)
    } finally {
      thumbStages.add({ waitMs, lookupMs, generateMs, writeMs, deliverMs, cacheHit, failed, video: kindOf(p) === 'video' })
      scheduleStageReport()
      thumbInFlight.delete(p)
      markOwnRead(p)
    }
  }

  /**
   * What the grid wants thumbnails for: the tiles on screen, and the band it is
   * scrolling towards. Ordering and bounds live in thumbQueue.ts.
   *
   * Accepts the older bare-array form too, so a renderer from a previous build
   * talking to this main process still gets its visible tiles.
   *
   * Requests can finish out of order now that the exhausted check awaits stats;
   * only the newest viewport may set the queue.
   */
  ipcMain.handle('prioritize-thumbnails', async (_event, raw: unknown) => {
    const seq = ++thumbRequestSeq
    lastViewportRequestAt = Date.now()
    if (thumbFailed.size > 5000) thumbFailed.clear()
    const payload = Array.isArray(raw)
      ? { visible: raw, prefetch: [] }
      : ((raw ?? {}) as { visible?: unknown; prefetch?: unknown })
    const requested = {
      visible: safePathList(payload.visible, 300),
      prefetch: safePathList(payload.prefetch, 900)
    }
    // Files that have exhausted their attempts never enter the queue, so a
    // screen holding a few undecodable sidecars cannot push decodable video
    // behind them. One indexed lookup for the whole request, not per file.
    const exhausted = await exhaustedThumbPaths([...requested.visible, ...requested.prefetch])
    if (seq !== thumbRequestSeq) return []
    if (exhausted.size > 0) {
      diag('thumbs', `skipped ${exhausted.size} path(s) with exhausted thumbnail attempts`)
    }
    const request = {
      visible: requested.visible.filter((p) => !exhausted.has(p)),
      prefetch: requested.prefetch.filter((p) => !exhausted.has(p))
    }
    thumbQueue = mergeThumbRequest(thumbQueue, request, (p) => thumbInFlight.has(p) || thumbFailed.has(p))
    diag('thumbs', `request: ${request.visible.length} on screen, ${request.prefetch.length} in the band`)
    const queuedNow = Date.now()
    for (const path of [...thumbQueue.visible, ...thumbQueue.prefetch]) {
      if (!thumbEnqueuedAt.has(path)) thumbEnqueuedAt.set(path, queuedNow)
    }
    // Paths the merge dropped must not keep a timestamp alive.
    if (thumbEnqueuedAt.size > 4000) {
      const live = new Set([...thumbQueue.visible, ...thumbQueue.prefetch, ...thumbInFlight])
      for (const key of thumbEnqueuedAt.keys()) if (!live.has(key)) thumbEnqueuedAt.delete(key)
    }
    // The renderer still has to stop showing a spinner for them.
    if (mainWindow && !mainWindow.isDestroyed()) {
      for (const [p, present] of exhausted) {
        mainWindow.webContents.send('thumb-ready', {
          filePath: p,
          thumbPath: present ? THUMB_NO_PREVIEW : THUMB_UNAVAILABLE,
          volumeId: getCachedVolumeId(p.slice(0, 2))
        })
      }
    }
    void pumpThumbs()
    return []
  })

  // Pick one folder and index just that folder, through the normal library
  // path. Bounded by file count and depth; no drive-wide traversal, and no
  // thumbnail work - those are produced on demand for what is on screen.
  // Also the destination picker for Transfer, which opens it on the chosen
  // drive and lets the user make a new folder there.
  ipcMain.handle('pick-folder', async (_event, opts: unknown) => {
    if (!mainWindow || mainWindow.isDestroyed()) return null
    const { title, startIn } = (opts ?? {}) as { title?: unknown; startIn?: unknown }
    const res = await dialog.showOpenDialog(mainWindow, {
      title: typeof title === 'string' ? title.slice(0, 120) : 'Choose a folder to index',
      defaultPath: typeof startIn === 'string' && isSafeLocalPath(startIn) ? startIn : undefined,
      properties: ['openDirectory', 'createDirectory']
    })
    if (res.canceled || !res.filePaths.length) return null
    // The user's own choice: a transfer may write here (pathPolicy).
    await approveFolder(res.filePaths[0])
    return res.filePaths[0]
  })

  ipcMain.handle('index-folder', async (_event, folder: string, maxFiles?: number) => {
    if (typeof folder !== 'string' || !isSafeLocalPath(folder)) {
      return { ok: false, error: 'unsafe path' }
    }
    if (!fs.existsSync(folder)) return { ok: false, error: 'folder not found' }
    const cap = Math.min(Math.max(Number(maxFiles) || 5000, 1), 20000)
    if (isEjectBlocked(folder)) return { ok: false, error: 'the drive is being ejected' }
    folderIndexDrive = folder.slice(0, 2).toUpperCase()
    try {
      const r = await indexFolderBounded(folder, cap)
      sendFilesUpdated(r.drive, 'index-folder')
      // The new records carry a volume id, so refresh the letter map that
      // availability checks read.
      void refreshVolumeCache()
      return { ok: true, ...r }
    } catch (err) {
      console.error('[index-folder]', err)
      return { ok: false, error: String(err) }
    } finally {
      folderIndexDrive = null
    }
  })
  /** The drive a folder is being added from, which an eject must wait for. */
  let folderIndexDrive: string | null = null

  // Files and folders dropped on the window from Explorer (see dropImport.ts).
  let dropImporting = false
  ipcMain.handle('import-dropped', async (_event, paths: unknown): Promise<DropImportResult> => {
    const empty: DropImportResult = { added: 0, already: 0, unsupported: 0, missing: 0, folders: 0, capped: false, drives: [] }
    if (dropImporting) return { ...empty, busy: true }
    const list = safePathList(paths)
    if (list.length === 0) return empty
    dropImporting = true
    try {
      // Rows are keyed by (volume, path): know each drive's volume before asking "already indexed?".
      for (const d of new Set(list.map((p) => p.slice(0, 2).toUpperCase()))) {
        const vid = await getVolumeId(d)
        if (vid) primeVolumeCache(d, vid)
      }
      const r = await importDropped(list, {
        stat: (p) => fs.promises.stat(p).then((st) => ({ isDirectory: st.isDirectory() }), () => null),
        isMedia: (p) => isIndexableMediaFile(p),
        isIndexed: async (p) => isIndexedPath(p, getCachedVolumeId(p.slice(0, 2).toUpperCase())),
        indexFile: async (p) => !!(await updateFileInPlace(p)),
        indexFolder: async (p) => {
          const f = await indexFolderBounded(p, 5000)
          return { added: f.added, seen: f.seen ?? f.added, capped: f.stoppedBy === 'files' || f.stoppedBy === 'entries' }
        },
        yieldNow: () => new Promise((res) => setImmediate(res))
      })
      for (const d of r.drives) sendFilesUpdated(d, 'index-folder')
      if (r.added) void refreshVolumeCache()
      diag('drop', `${list.length} dropped: +${r.added}, ${r.already} already, ${r.unsupported} unsupported, ${r.missing} missing, ${r.folders} folders`)
      return r
    } catch (err) {
      console.error('[import-dropped]', err)
      return { ...empty, missing: list.length }
    } finally {
      dropImporting = false
    }
  })

  // Keep the letter -> volume map current; everything that resolves a path
  // reads it synchronously, so it must be refreshed when drives come and go.
  void refreshVolumeCache()
  setInterval(() => void refreshVolumeCache(), 30000)

  // The control overlay runs in the mpv window; its clicks and key presses
  // are relayed to the main renderer so there is a single place that decides
  // what each action means.
  ipcMain.on('overlay-action', (_e, action: string) => {
    if (typeof action !== 'string' || action.length > 64) return
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('overlay-action', action)
    }
  })

  // Filename, favourite state, toasts and "reveal the bars" all go the other
  // way: main renderer -> overlay, because the overlay is the only surface
  // that can actually be seen over the video.
  ipcMain.on('overlay-meta', (_e, meta: unknown) => {
    sendToOverlay('overlay-meta', meta)
  })

  ipcMain.on('overlay-interactive', (_e, on: unknown) => {
    setOverlayInteractive(!!on)
  })

  ipcMain.handle('cancel-index-folder', () => {
    cancelFolderIndex()
    return true
  })

  // ── SAFE EJECT ────────────────────────────────────────────────────────────
  // A real Windows safe removal (driveEject.ps1). DiskFrame first lets go of
  // the drive - every handle it could hold there is one of the things below -
  // and only Windows' own confirmation counts as ejected. Nothing in the
  // catalogue is touched: an ejected drive is simply a drive not connected.
  const ejectPlans = new Map<string, EjectHelperResult>()
  let ejecting = false
  const onLetters = (letters: string[]) => (p: string | null | undefined): boolean =>
    !!p && letters.includes(p.slice(0, 2).toUpperCase())

  /** What must finish first (`blocking`) and what the eject will stop (`stops`). */
  function ejectBusy(letters: string[]): { blocking: string | null; stops: string[] } {
    const on = onLetters(letters)
    // Never interrupted: a copy or move is refused-around, not stopped.
    if (transfersInFlight > 0) return { blocking: 'transfer-running', stops: [] }
    if (dropImporting || on(folderIndexDrive)) return { blocking: 'import-running', stops: [] }
    const stops: string[] = []
    if (letters.some((l) => scansInFlight.has(l))) stops.push('scan')
    if (letters.some((l) => syncService.isRunning(l))) stops.push('check')
    if (on(playingPath) || on(streamingPath)) stops.push('playback')
    return { blocking: null, stops }
  }

  function ejectAnswer(r: EjectHelperResult | null, error?: string): Record<string, unknown> {
    const err = error ?? r?.error ?? 'failed'
    const veto = r && r.error === 'vetoed' ? vetoMessage(r.vetoType, r.vetoName, r.blockers) : null
    return {
      ok: !error && !!r?.ok,
      error: error ? err : (r?.error ?? ''),
      letters: r?.letters ?? [],
      deviceName: r?.instanceId ? r.deviceName : null,
      vetoType: r?.vetoType ?? 0,
      message: !error && r?.ok ? '' : veto ? veto.reason : refusalMessage(err),
      hint: veto?.hint ?? ''
    }
  }

  /**
   * Lets go of everything DiskFrame has open on these letters. Each kind of
   * handle is stopped where it is owned; the block set before this call stops
   * any of them from starting again (driveEnum.ts).
   */
  async function quiesceForEject(letters: string[]): Promise<string[]> {
    const on = onLetters(letters)
    const stopped: string[] = []
    const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
    // A viewer showing a file from these drives closes, which stops its playback.
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('drive-ejecting', { letters })
    // Asking a process or worker to stop is not the same as it having stopped:
    // its folder handles close only when it exits, and Windows vetoes until then.
    const exits: Promise<unknown>[] = []
    for (const l of letters) {
      // The scan's rows so far are kept; the reconcile applies nothing unfinished.
      if (cancelScanUtilityProcess(l)) stopped.push(`scan of ${l}`)
      exits.push(whenScanExited(l))
      if (syncService.isRunning(l)) stopped.push(`check of ${l}`)
      exits.push(syncService.cancel(l))
      if (watcherManager.isWatching(l)) stopped.push(`watcher on ${l}`)
      watcherManager.unwatchDrive(l)
    }
    const tExit = Date.now()
    await Promise.race([Promise.all(exits), sleep(10_000)])
    if (Date.now() - tExit > 50) stopped.push(`waited ${Date.now() - tExit}ms for them to exit`)
    if (on(playingPath)) {
      closeMpv()
      playingPath = null
      stopped.push('video playback')
    }
    if (on(streamingPath)) {
      killActiveStream()
      streamingPath = null
      stopped.push('video stream')
    }
    // Queued thumbnails are dropped; one being made right now has its file open
    // until it is done (sharp's cache is off, so nothing outlives it).
    thumbQueue = {
      visible: thumbQueue.visible.filter((p) => !on(p)),
      prefetch: thumbQueue.prefetch.filter((p) => !on(p)),
      background: thumbQueue.background.filter((p) => !on(p))
    }
    if (on(backgroundDrive)) backgroundDrive = null
    const t = Date.now()
    while ([...thumbInFlight].some(on) && Date.now() - t < 10_000) await sleep(100)
    if (Date.now() - t > 150) stopped.push(`thumbnails (${Date.now() - t}ms)`)
    // mpv and ffmpeg were killed without an exit to wait on; their handles go with them.
    await sleep(300)
    return stopped
  }

  ipcMain.handle('eject-plan', async (_event, raw: unknown) => {
    const letter = normalizeDrive(raw)
    const card = (lastDrivesPayload ?? []).find((d) => (d as { name?: string }).name === letter) as { ejectable?: boolean } | undefined
    if (!letter || !card?.ejectable) return ejectAnswer(null, 'not-removable')
    const plan = await runEjectHelper('plan', letter)
    diag('eject', `${letter}: plan ${plan.ok ? `${plan.instanceId} [${plan.letters.join(' ')}] "${plan.deviceName}"` : `refused (${plan.error}) ${plan.deviceName ?? ''}`}`)
    if (plan.ok) ejectPlans.set(letter, plan)
    else ejectPlans.delete(letter)
    return { ...ejectAnswer(plan), ...ejectBusy(plan.ok ? plan.letters : [letter]) }
  })

  ipcMain.handle('eject-drive', async (_event, raw: unknown) => {
    const letter = normalizeDrive(raw)
    // Only a device this session resolved and the user confirmed; the helper
    // refuses again if the letter now holds a different one.
    const plan = letter ? ejectPlans.get(letter) : undefined
    if (!letter || !plan?.instanceId) return ejectAnswer(null, 'not-removable')
    if (ejecting) return ejectAnswer(null, 'busy')
    const letters = plan.letters.length ? plan.letters : [letter]
    const busy = ejectBusy(letters)
    if (busy.blocking) return ejectAnswer(null, busy.blocking)
    ejecting = true
    setEjectBlocked(letters, true)
    let result: EjectHelperResult | null = null
    try {
      const t0 = Date.now()
      const stopped = await quiesceForEject(letters)
      diag('eject', `${letters.join(' ')}: DiskFrame let go in ${Date.now() - t0}ms - ${stopped.join(', ') || 'nothing was open'}`)
      const t1 = Date.now()
      // DiskFrame was just reading the drive: Windows can keep vetoing for some
      // seconds after every handle is closed, so it is given longer to agree.
      result = await runEjectHelper('eject', letter, plan.instanceId, stopped.length > 0 ? 20 : 4)
      diag(
        'eject',
        `${letter}: ${result.ok ? 'ejected, confirmed by Windows' : `not ejected (${result.error})`} in ${Date.now() - t1}ms - ` +
          `CR ${result.cmResult}, veto ${result.vetoType} "${result.vetoName ?? ''}", ${result.attempts} attempt(s)` +
          (result.blockers.length ? `, held by ${result.blockers.map((b) => `${b.Process} (${b.Pid})`).join(', ')}` : '')
      )
      if (result.ok) ejectPlans.delete(letter)
    } finally {
      setEjectBlocked(letters, false)
      ejecting = false
      invalidateMountedVolumes()
      // Ejected: its card goes, like any unplugged drive's. Kept: the next poll re-attaches
      // the watcher and reconciles, and the open drive's thumbnails resume.
      void sendDrives()
      if (!result?.ok && currentOpenDrive && letters.includes(currentOpenDrive)) startBackgroundThumbs(currentOpenDrive)
    }
    return ejectAnswer(result)
  })

  /**
   * Why one file would not paint.
   *
   * The viewer only learns that an <img> or a <video> failed, which is the
   * same event for a deleted original, an unplugged drive, a permission
   * refusal and a file that is present and readable but cannot be decoded.
   * Showing "Failed to load image" for all four sends the user looking for the
   * wrong thing - and in the reported case (Snipping Tool captures under
   * TempState\Snips, which Windows clears) it implied the app had lost a file
   * it never owned.
   *
   * Same resolver the thumbnails and the media protocol use, so a tile, a
   * preview and the viewer cannot disagree about one path. Reports only - it
   * never deletes a record and never copies the file anywhere.
   */
  // Both take the row's volume when the caller has it (All Drives can show two
  // volumes' files at one literal path).
  const rowVolume = (v: unknown): string | null | undefined => (typeof v === 'string' && v.length <= 512 ? v : v === null ? null : undefined)
  ipcMain.handle('date-provenance', (_event, raw: unknown, volumeId?: unknown) =>
    typeof raw === 'string' && raw.length < 32768 ? getDateProvenance(raw, rowVolume(volumeId)) : { source: null, offsetMin: null }
  )
  ipcMain.handle('media-status', (_event, raw: unknown, volumeId?: unknown) => {
    const filePath = typeof raw === 'string' ? raw : ''
    if (!isSafeLocalPath(filePath)) return { status: 'missing', volumeKnown: false, resolved: filePath }
    const a = checkPathAvailability(filePath, rowVolume(volumeId))
    return {
      status: a.status,
      volumeKnown: a.volumeKnown,
      resolved: a.resolved,
      missingRoot: a.missingRoot ?? null
    }
  })

  // Title, artist, album and length for the viewer's music player.
  ipcMain.handle('get-audio-tags', async (_event, raw: unknown, volumeId?: unknown) => {
    const filePath = typeof raw === 'string' ? raw : ''
    if (!isSafeLocalPath(filePath) || !isAudioExt(extname(filePath))) return null
    const a = checkPathAvailability(filePath, rowVolume(volumeId))
    return a.status === 'ok' ? readAudioTags(a.resolved) : null
  })

  ipcMain.handle('drive-availability', async () => {
    try {
      return await getDriveAvailability()
    } catch (err) {
      console.error('[drive-availability]', err)
      return []
    }
  })

  ipcMain.handle('favourite-paths', () => {
    try {
      return getFavouritePaths()
    } catch {
      return []
    }
  })

  // Copy and move differ only in the filesystem call and how the index row is
  // carried over, so they share one implementation. Both used to open their own
  // better-sqlite3 connection alongside the scanner's, which meant two writers
  // on one WAL database for the duration of a transfer. Copies go through a
  // journaled .dfpart name (partFiles.ts).

  // Stopping is only ever between files: a file is either wholly at its
  // destination or not there at all, and a move's original is removed only
  // after its copy is verified. Files not reached stay exactly where they were.
  let transferCancelRequested = false
  // Pausing is the same between-files stop, held open until Resume or Cancel.
  // The transfer still counts as running, so eject and update stay refused.
  let transferPauseRequested = false
  let resumeTransfer: (() => void) | null = null
  ipcMain.handle('fs-cancel-transfer', () => {
    if (transfersInFlight > 0) transferCancelRequested = true
    resumeTransfer?.()
    return transfersInFlight > 0
  })
  ipcMain.handle('fs-pause-transfer', (_event, paused: unknown) => {
    if (transfersInFlight === 0) return false
    transferPauseRequested = paused === true
    if (!transferPauseRequested) resumeTransfer?.()
    return true
  })
  // A reloaded window has lost the dialog and its Resume button, so a paused
  // transfer would wait forever (and keep eject and updates refused). Stop it
  // at the same between-files point Cancel uses, and tell the new page once.
  let transferNotice: string | null = null
  mainWindow?.webContents.on('did-start-loading', () => {
    if (!transferPauseRequested || !resumeTransfer) return
    transferCancelRequested = true
    resumeTransfer()
    transferNotice =
      'A paused transfer was stopped when the window reloaded. Files already transferred are complete.'
  })
  ipcMain.handle('fs-transfer-notice', () => {
    const n = transferNotice
    transferNotice = null
    return n
  })

  async function transferFiles(
    payload: unknown,
    mode: 'copy' | 'move'
  ): Promise<{
    success: string[]
    failed: { path: string; error: string }[]
    cancelled: number
    renamed: number
  }> {
    const { filePaths, destDrive, destDir } = (payload ?? {}) as {
      filePaths?: unknown
      destDrive?: unknown
      destDir?: unknown
    }
    // Only the library's own media. Any other path would let page content
    // copy a program into, say, the Startup folder, where Windows runs it.
    const requested = safePathList(filePaths)
    const sources = requested.filter((p) => hasMediaExtension(p) && hasIndexedRow(p))
    const refused = requested
      .filter((p) => !sources.includes(p))
      .map((p) => ({ path: p, error: 'Not a file in your library' }))
    const drive = normalizeDrive(destDrive)
    if (!drive || sources.length === 0) return { success: [], failed: refused, cancelled: 0, renamed: 0 }

    // The destination drive's root or a folder the user picked in the native
    // dialog, compared after resolving links, never a system or app folder.
    const dest = await checkDestination(typeof destDir === 'string' ? destDir : undefined, drive, sensitiveRoots(app.getPath('userData')))
    if ('error' in dest) {
      return { success: [], failed: [...refused, ...sources.map((p) => ({ path: p, error: dest.error }))], cancelled: 0, renamed: 0 }
    }
    const destRoot = dest.dir
    // Checked here, with no await before the count goes up, so an eject that
    // found no transfer running cannot have one start under it.
    if (isEjectBlocked(drive) || sources.some((p) => isEjectBlocked(p))) {
      return {
        success: [],
        failed: [...refused, ...sources.map((p) => ({ path: p, error: 'The drive is being ejected' }))],
        cancelled: 0,
        renamed: 0
      }
    }
    const success: string[] = []
    const failed: { path: string; error: string }[] = [...refused]
    let completed = 0
    let cancelled = 0
    // Saved under "name (1)" because the name was taken at the destination.
    let renamed = 0
    let pausedMs = 0
    // Bytes actually written at the destination, for the dialog's speed. A
    // same-drive move is a rename and writes nothing, so it adds nothing.
    let bytesWritten = 0
    // Running totals, not deltas, so the dialog may drop all but the latest.
    // `active` is true while `currentFile` is the file being worked on and
    // false once it is finished (either way).
    const progress = (currentFile: string, active: boolean, paused = false): void => {
      if (!mainWindow || mainWindow.isDestroyed()) return
      mainWindow.webContents.send('fs-io-progress', {
        completed,
        total: sources.length,
        currentFile,
        active,
        failed: failed.length,
        bytesWritten,
        paused,
        pausedMs,
        renamed
      })
    }
    // A file has arrived once the filesystem says so. Failing to update the
    // index a moment later (the drive just unplugged) is logged, not reported
    // as the file failing: for a move that would say the original is still in
    // place when it is not.
    const record = (fn: () => void): void => {
      try {
        fn()
      } catch (err) {
        console.error(`[fs-${mode}] Transferred, but the index was not updated:`, err)
      }
    }
    transfersInFlight++
    transferCancelRequested = false
    transferPauseRequested = false
    try {
      for (const src of sources) {
        if (transferPauseRequested && !transferCancelRequested) {
          const t0 = Date.now()
          const resumed = new Promise<void>((resolve) => (resumeTransfer = resolve))
          progress(completed > 0 ? basename(sources[completed - 1]) : '', false, true)
          // A window reload while paused cancels here (did-start-loading above).
          await resumed
          resumeTransfer = null
          pausedMs += Date.now() - t0
        }
        if (transferCancelRequested) {
          cancelled = sources.length - completed
          break
        }
        progress(basename(src), true)
        try {
          // The file as it is now, which for a relinked folder is not the stored path.
          const real = resolveStoredPath(src)
          if (!(await fs.promises.access(real).then(() => true, () => false))) throw new Error('Source file does not exist')

          if (mode === 'copy') {
            const dest = await copyToFreeName(real, destRoot, parts)
            if (basename(dest) !== basename(real)) renamed++
            bytesWritten += (await fs.promises.stat(dest).catch(() => null))?.size ?? 0
            record(() => recordCopiedFile(src, dest, drive))
          } else {
            let dest: string
            try {
              dest = await freeName(real, destRoot)
              await fs.promises.rename(real, dest)
            } catch (renameErr) {
              if ((renameErr as NodeJS.ErrnoException).code !== 'EXDEV') throw renameErr
              // Across drives a move is a copy and a delete. The original goes
              // only once the copy is complete; a short copy is removed instead.
              dest = await copyToFreeName(real, destRoot, parts)
              const [a, b] = await Promise.all([fs.promises.stat(real), fs.promises.stat(dest)])
              if (a.size !== b.size) {
                await fs.promises.unlink(dest).catch(() => {})
                throw new Error('Copy did not complete; the original was kept')
              }
              // An original that cannot be removed (open in another app, read-
              // only) stays, and so the copy goes: otherwise the file would be
              // in both places while being reported as not moved.
              try {
                await fs.promises.unlink(real)
              } catch (unlinkErr) {
                await fs.promises.unlink(dest).catch(() => {})
                throw unlinkErr
              }
              bytesWritten += b.size
            }
            if (basename(dest) !== basename(real)) renamed++
            record(() => recordMovedFile(src, dest, drive))
          }
          success.push(src)
        } catch (err: any) {
          console.error(`[fs-${mode}] Error on ${src}:`, err)
          failed.push({ path: src, error: err?.message || `${mode} failed` })
        }

        completed++
        progress(basename(src), false)
      }
    } finally {
      transfersInFlight--
      transferCancelRequested = false
      transferPauseRequested = false
      resumeTransfer = null
    }

    // The user initiated this, so the destination gallery applies it directly.
    sendFilesUpdated(drive, 'initial')
    return { success, failed, cancelled, renamed }
  }

  ipcMain.handle('fs-copy-paste', (_event, payload) => transferFiles(payload, 'copy'))
  ipcMain.handle('fs-cut-paste', (_event, payload) => transferFiles(payload, 'move'))

  ipcMain.handle('get-video-play-info', async (_event, { filePath, startSecs }: { filePath: string; startSecs?: number }) => {
    if (!isSafeLocalPath(filePath)) throw new Error('Invalid file path')
    if (isEjectBlocked(filePath)) throw new Error('Drive is being ejected')
    // Library files only: the stream server and ffmpeg open whatever this returns.
    // Asked before resolving, which may relink the row to the file's new place.
    const indexed = hasIndexedRow(filePath)
    const res = resolveMediaFile(filePath)
    if (!res.exists) {
      throw new Error(`File not found: ${filePath}`)
    }
    const targetPath = res.path
    const refusal = await playbackRefusal(filePath, targetPath, () => indexed, sensitiveRoots(app.getPath('userData')))
    if (refusal) throw new Error(refusal)
    streamingPath = targetPath
    const port = await initStreamServer()
    authorizeStreamPath(targetPath)
    const probe = await probeMedia(targetPath)
    if (probe.isNative) {
      return {
        mode: 'native',
        url: mediaUrl(targetPath),
        duration: probe.duration
      }
    }
    const queryPath = encodeURIComponent(targetPath)
    const startParam = startSecs && startSecs > 0 ? `&start=${startSecs}` : ''
    const url = `http://127.0.0.1:${port}/stream?path=${queryPath}${startParam}`
    return {
      mode: 'stream',
      url,
      duration: probe.duration,
      isRemux: probe.isRemux
    }
  })

  ipcMain.handle('stop-video-stream', () => {
    killActiveStream()
    streamingPath = null
    return true
  })
  /** What mpv and the stream server have open, so an eject stops only playback from that drive. */
  let playingPath: string | null = null
  let streamingPath: string | null = null

  ipcMain.handle('start-mpv', async (_event, { filePath, relativeBounds, deferShow, volumeId }) => {
    if (!subsystemEnabled(safeMode, 'mpv')) {
      diag('safe-mode', 'mpv start refused (mpv subsystem off)')
      throw new Error('mpv disabled in safe mode')
    }
    if (!isSafeLocalPath(filePath)) throw new Error('Invalid file path')
    if (isEjectBlocked(filePath)) throw new Error('Drive is being ejected')
    // The row's own volume, when the viewer knows it: never play another
    // volume's file that now sits at the same path (All Drives).
    if (typeof volumeId === 'string' && volumeId) {
      const a = checkPathAvailability(filePath, volumeId)
      if (a.status === 'drive-offline' || a.status === 'volume-mismatch') throw new Error('Drive not connected')
    }
    // Library files only, and the row of the volume the viewer named. Asked
    // before resolving, which may relink the row to the file's new place.
    const indexed = typeof volumeId === 'string' && volumeId ? isIndexedPath(filePath, volumeId) : hasIndexedRow(filePath)
    const res = resolveMediaFile(filePath)
    if (!res.exists) {
      throw new Error(`File not found on disk: ${filePath}`)
    }
    const refusal = await playbackRefusal(filePath, res.path, () => indexed, sensitiveRoots(app.getPath('userData')))
    if (refusal) throw new Error(refusal)
    playingPath = res.path
    return initMpv(res.path, relativeBounds, mainWindow, { deferShow: deferShow === true })
  })

  ipcMain.on('mpv-command', (_event, { command, args }) => {
    sendMpvCommand(command, args)
  })

  ipcMain.on('mpv-resize', (_event, bounds) => {
    updateMpvBounds(bounds)
  })

  ipcMain.on('mpv-reveal', () => revealMpv())

  ipcMain.on('mpv-hold', (_event, hidden: unknown) => holdMpv(hidden === true))

  ipcMain.on('mpv-close', () => {
    closeMpv()
    playingPath = null
  })

  ipcMain.on('start-native-drag', (event, filePaths: string[], image?: { dataUrl?: unknown; scale?: unknown }) => {
    const validFiles = safePathList(filePaths).filter((p) => fs.existsSync(p))

    if (validFiles.length === 0) {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('native-drag-error', {
          error: 'File(s) no longer exist on disk'
        })
      }
      return
    }

    const appPath = app.getAppPath()
    const unpackedPath = appPath.replace('app.asar', 'app.asar.unpacked')
    let iconPath = app.isPackaged
      ? join(unpackedPath, 'resources', 'drag-icon.png')
      : join(appPath, 'resources', 'drag-icon.png')

    if (!fs.existsSync(iconPath)) {
      iconPath = app.isPackaged
        ? join(unpackedPath, 'resources', 'icon.png')
        : join(appPath, 'resources', 'icon.png')
    }

    // The preview the renderer drew (the file's own thumbnail, a count for
    // several). Windows shows it as the drag image; a missing or malformed one
    // falls back to the plain icon - startDrag refuses an empty image.
    let icon: Electron.NativeImage | string = iconPath
    const url = image && typeof image.dataUrl === 'string' ? image.dataUrl : ''
    if (url.startsWith('data:image/png;base64,') && url.length < 2_000_000) {
      const scale = Math.min(4, Math.max(1, Number(image?.scale) || 1))
      const img = nativeImage.createFromBuffer(Buffer.from(url.slice(22), 'base64'), { scaleFactor: scale })
      if (!img.isEmpty()) icon = img
    }
    // Test seam (like DF_UPDATE_FEED): record the drag instead of starting a
    // real one, which synthetic test input could drop wherever the cursor is.
    const dryRun = process.env.DF_DRAG_DRYRUN
    if (dryRun) {
      fs.mkdirSync(dryRun, { recursive: true })
      const stem = join(dryRun, `drag-${Date.now()}`)
      fs.writeFileSync(`${stem}.json`, JSON.stringify({ files: validFiles, custom: typeof icon !== 'string', scale: Number(image?.scale) || 1 }))
      if (typeof icon !== 'string') fs.writeFileSync(`${stem}.png`, icon.toPNG())
      return
    }
    event.sender.startDrag({
      file: validFiles[0],
      files: validFiles,
      icon
    })
    // On Windows startDrag returns when the drag is over (dropped or cancelled).
    // The renderer stops treating incoming file drags as its own.
    if (!event.sender.isDestroyed()) event.sender.send('native-drag-end')
  })

  // ── TRANSCODE (improved: parse duration, reliable spawn) ──
  ipcMain.on('transcode-video', async (event, inputPath: string) => {
    if (!isSafeLocalPath(inputPath) || !fs.existsSync(inputPath)) return
    const { createHash } = await import('crypto')
    const hash = createHash('md5').update(inputPath).digest('hex')
    const transcodeDir = join(app.getPath('userData'), 'transcoded')
    if (!fs.existsSync(transcodeDir)) fs.mkdirSync(transcodeDir, { recursive: true })
    const outPath = join(transcodeDir, `${hash}.mp4`)

    if (fs.existsSync(outPath) && fs.statSync(outPath).size > 0) {
      touch(outPath)
      event.reply('transcode-done', { inputPath, outPath })
      return
    }

    // Remove partial output if exists
    if (fs.existsSync(outPath)) {
      try {
        fs.unlinkSync(outPath)
      } catch {}
    }

    // A transcode can be hundreds of MB on the system drive. Refuse rather
    // than fill it; the viewer shows its normal "cannot play" state.
    if (freeBytes(transcodeDir) < TRANSCODE_MIN_FREE) {
      console.warn('[transcode] refused: under', TRANSCODE_MIN_FREE / 1e9, 'GB free on the cache drive')
      event.reply('transcode-error', { inputPath })
      return
    }

    const ff = spawn(ffmpegExe, [
      ...FF_LOCAL_INPUT,
      '-i',
      inputPath,
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-crf',
      '32',
      '-vf',
      'scale=trunc(iw/4)*2:trunc(ih/4)*2',
      '-c:a',
      'aac',
      '-b:a',
      '64k',
      '-threads',
      '2',
      '-tune',
      'fastdecode',
      '-bufsize',
      '1M',
      '-maxrate',
      '4M',
      '-movflags',
      '+faststart',
      '-y',
      outPath
    ])

    let totalSecs = 0
    let stderrBuf = ''

    ff.stderr.on('data', (data: Buffer) => {
      const str = data.toString()
      stderrBuf += str

      // Parse total duration once from header
      if (!totalSecs) {
        const durMatch = stderrBuf.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/)
        if (durMatch) {
          totalSecs =
            parseInt(durMatch[1]) * 3600 + parseInt(durMatch[2]) * 60 + parseFloat(durMatch[3])
        }
      }

      // Parse current time
      const timeMatch = str.match(/time=(\d+):(\d+):(\d+(?:\.\d+)?)/)
      if (timeMatch) {
        const secs =
          parseInt(timeMatch[1]) * 3600 + parseInt(timeMatch[2]) * 60 + parseFloat(timeMatch[3])
        if (mainWindow)
          mainWindow.webContents.send('transcode-progress', { inputPath, secs, totalSecs })
      }
    })

    ff.on('close', (code: number) => {
      if (code === 0 && fs.existsSync(outPath) && fs.statSync(outPath).size > 0) {
        pruneToBudget(transcodeDir, TRANSCODE_CACHE_BYTES, outPath)
        if (mainWindow) mainWindow.webContents.send('transcode-done', { inputPath, outPath })
      } else {
        console.error('[transcode] failed code=', code, 'stderr:', stderrBuf.slice(-500))
        if (mainWindow) mainWindow.webContents.send('transcode-error', { inputPath })
      }
    })

    ff.on('error', (err) => {
      console.error('[transcode] spawn error', err)
      if (mainWindow) mainWindow.webContents.send('transcode-error', { inputPath })
    })
  })

  // An explicit Quit that runs the same teardown as closing the window:
  // watchers, the indexing timer, mpv and the stream server are all released
  // before the process exits, so nothing is left holding a drive or a decoder.
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: 'File',
        submenu: [
          {
            label: 'Quit DiskFrame',
            accelerator: 'CmdOrCtrl+Q',
            click: () => {
              diag('quit', 'explicit Quit - releasing workers and media processes')
              shutdown()
              app.quit()
            }
          }
        ]
      },
      { label: 'Edit', role: 'editMenu' },
      {
        label: 'View',
        submenu: [
          { role: 'reload' },
          { role: 'forceReload' },
          { role: 'toggleDevTools' },
          { type: 'separator' },
          { role: 'resetZoom' },
          { role: 'zoomIn' },
          { role: 'zoomOut' },
          { type: 'separator' },
          // Not the built-in togglefullscreen role: that would change the
          // window without updating the app's own record of what the user
          // wants (see appFullscreen).
          { label: 'Toggle Full Screen', accelerator: 'F11', click: () => setAppFullscreen(!appFullscreen) }
        ]
      },
      { label: 'Window', role: 'windowMenu' }
    ])
  )

  if (safeMode.enabled) {
    diag('safe-mode', `ENABLED. sampleFolder=${safeMode.sampleFolder ?? '(none)'} maxFiles=${safeMode.maxFiles} gpu=${safeMode.disableGpu ? 'disabled' : 'on'}`)
    diag('safe-mode', `subsystems allowed: ${safeMode.allow.size ? [...safeMode.allow].join(',') : '(none - window only)'}`)

    if (safeMode.sampleFolder) {
      mainWindow.webContents.once('did-finish-load', () => {
        try {
          const folder = safeMode.sampleFolder as string
          if (!isSafeLocalPath(folder) || !fs.existsSync(folder)) {
            diag('sample', `folder unusable: ${folder}`)
            return
          }
          const t0 = Date.now()
          const { count, skipped } = indexSampleFolder(folder, safeMode.maxFiles)
          diag('sample', `indexed ${count} media files (skipped ${skipped} non-media) from ${folder} in ${Date.now() - t0}ms`)
          // The renderer has to learn which drive it is showing before the file
          // payload arrives, otherwise it discards the payload as belonging to
          // some other drive. It re-requests via get-files once it is ready.
          mainWindow.webContents.send('safe-mode-sample', { drive: SAMPLE_DRIVE_KEY, folder, count })
        } catch (err) {
          diag('sample', `indexing failed: ${err}`)
        }
      })
    }
  }

  // Startup background work is deferred until the window has actually painted.
  // Running the thumbnail and capture-date passes immediately competed with the
  // renderer for CPU during the first seconds after launch - exactly the window
  // the "show cached files fast" target is measured in.
  mainWindow.webContents.once('did-finish-load', () => {
    setTimeout(() => {
      if (isQuitting) return
      // Thumbnails are no longer generated drive-wide at launch. That pass ran
      // across EVERY indexed drive two seconds after the window loaded -
      // before the user had even picked a drive - and spawned sharp/ffmpeg into
      // the exact window the "show cached files fast" target is measured in
      // (measured on this machine: a 475ms main-process stall at launch).
      // Thumbnails for what is on screen come from the viewport pump, and the
      // rest of a volume is backfilled when that volume is opened - scoped to
      // it, and yielding to the viewport. See the open-drive handler.
      const runThumbs = false
      // The capture-date backfill reads every indexed photo and spawns ffprobe
      // for every video - on a 110k-file library that is hours of sustained
      // I/O. It corrects real data, but starting it unannounced on every launch
      // is not something a media browser should do, so it is opt-in via
      // --backfill-capture-dates (or --safe-allow=exif in diagnostic mode).
      const runExif = safeMode.enabled
        ? subsystemEnabled(safeMode, 'exif')
        : process.argv.includes('--backfill-capture-dates')
      diag('startup', `background passes: thumbnails=${runThumbs} exif=${runExif}`)
      if (!runThumbs && !runExif) return
      Promise.resolve()
        .then(() => (runExif && !isQuitting ? enrichExifBackfill(() => isQuitting, whenViewportIdle) : undefined))
        .catch((err) => diag('startup', `background pass failed: ${err}`))
    }, 2000)
  })

  if (subsystemEnabled(safeMode, 'periodic')) {
    driveInterval = setInterval(() => sendDrives(), 3000)
    // A safety net for anything the watcher missed. Cheap: with the folder
    // snapshot this is one stat per known folder, and only changed folders
    // are listed. Replaces a 30-minute pass that stat()ed every indexed file
    // on every known drive.
    setInterval(() => {
      if (currentOpenDrive && !isQuitting) syncService.request(currentOpenDrive, { reason: 'periodic' })
    }, 15 * 60 * 1000)
  } else {
    // The drive list was still sent once above, so the window has something to show.
    diag('safe-mode', 'drive polling and periodic rescan suppressed')
  }
  memoryLogInterval = setInterval(logMemoryMetrics, safeMode.enabled ? 5000 : 20000)

  // After sleep the watcher's handle may be stale and anything could have
  // changed (a laptop's external drive used elsewhere). Re-attach and
  // reconcile once the system has settled - the reconcile itself refuses to
  // remove anything unless the volume is present and verified.
  powerMonitor.on('resume', () => {
    const d = watchWanted
    if (!d || currentOpenDrive !== d) return
    diag('sync', `${d}: system resumed - re-attaching watcher and reconciling`)
    watcherManager.unwatchDrive(d)
    invalidateMountedVolumes()
    setTimeout(() => {
      if (isQuitting || currentOpenDrive !== d || !fs.existsSync(catalogueRoot(d))) return
      attachWatcherFor(d)
      syncService.request(d, { reason: 'resume' })
    }, 3000)
  })

  app.on('activate', function () {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

function shutdown(): void {
  isQuitting = true
  watcherManager.closeAll()
  stopHeicWorkers()
  stopLibraryWorker()
  syncService.cancel()
  closeMpv()
  closeStreamServer()
  if (driveInterval) {
    clearInterval(driveInterval)
    driveInterval = null
  }
  if (memoryLogInterval) {
    clearInterval(memoryLogInterval)
    memoryLogInterval = null
  }
}

app.on('before-quit', shutdown)
app.on('will-quit', shutdown)
app.on('window-all-closed', () => {
  shutdown()
  if (process.platform !== 'darwin') app.quit()
})

export { generateThumbForFile, updateThumb, probeMedia, initStreamServer, killActiveStream, closeStreamServer }

