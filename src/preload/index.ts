import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { UpdateMode, UpdateState } from '../main/updateState'
import type { DropImportResult } from '../main/dropImport'

const api = {
  getDrives: () => ipcRenderer.send('get-drives'),
  getDriveFileCounts: () => ipcRenderer.invoke('get-drive-file-counts'),
  getRuntimeMode: () => ipcRenderer.invoke('get-runtime-mode'),
  onDrivesUpdated: (cb: (drives: unknown[]) => void) => {
    const listener = (_e: unknown, d: any) => cb(d)
    ipcRenderer.on('drives-updated', listener)
    return () => {
      ipcRenderer.removeListener('drives-updated', listener)
    }
  },
  scanDrive: (p: string) => ipcRenderer.send('scan-drive', p),
  /** Cached-only open: reads the index, never scans or stats the drive. */
  openDrive: (p: string) => ipcRenderer.send('open-drive', p),
  /** Explicit reconciliation, separate from opening. */
  reconcileDrive: (p: string) => ipcRenderer.send('reconcile-drive', p),
  cancelScan: (p: string): Promise<{ cancelled: boolean }> => ipcRenderer.invoke('cancel-scan', p),
  /** Which device a safe eject of this letter would stop. Changes nothing. */
  ejectPlan: (letter: string) => ipcRenderer.invoke('eject-plan', letter),
  /** Safely ejects the device the last ejectPlan for this letter resolved. */
  ejectDrive: (letter: string) => ipcRenderer.invoke('eject-drive', letter),
  /** An eject of these letters is starting: anything showing their files must let go. */
  onDriveEjecting: (cb: (d: { letters: string[] }) => void) => {
    const listener = (_e: unknown, d: { letters: string[] }): void => cb(d)
    ipcRenderer.on('drive-ejecting', listener)
    return () => {
      ipcRenderer.removeListener('drive-ejecting', listener)
    }
  },
  /** A full rescan of the drive, as opposed to the reconciliation above. */
  rescanDrive: (p: string) => ipcRenderer.send('rescan-drive', p),
  revealFile: (p: string) => ipcRenderer.send('reveal-file', p),
  // Trash. Each is a named call: the page gets no generic way to reach any IPC
  // channel (the old window.electron.ipcRenderer bridge), only these.
  getTrashedFiles: (drive: string) => ipcRenderer.invoke('get-trashed-files', drive),
  getTrashCount: (drive: string): Promise<number> => ipcRenderer.invoke('get-trash-count', drive),
  trashFiles: (refs: unknown[]) => ipcRenderer.invoke('delete-files', refs),
  restoreFiles: (refs: unknown[]) => ipcRenderer.invoke('restore-files', refs),
  deleteFilesPermanently: (refs: unknown[]) => ipcRenderer.invoke('delete-files-permanently', refs),
  emptyTrash: (drive: string) => ipcRenderer.invoke('empty-trash', drive),
  /** Exact duplicates among the drive's (or All Drives') indexed files. */
  findDuplicates: (drive: string) => ipcRenderer.invoke('find-duplicates', drive),
  duplicatesState: (drive: string) => ipcRenderer.invoke('duplicates-state', drive),
  cancelDuplicates: (drive: string) => ipcRenderer.invoke('cancel-duplicates', drive),
  onDuplicatesProgress: (cb: (p: { drive: string; done: number; total: number; bytes: number }) => void) => {
    const listener = (_e: unknown, p: { drive: string; done: number; total: number; bytes: number }): void => cb(p)
    ipcRenderer.on('duplicates-progress', listener)
    return () => {
      ipcRenderer.removeListener('duplicates-progress', listener)
    }
  },
  /** Disk usage: walks the whole drive (sizes only), then serves slices of the tree. */
  diskUsageScan: (drive: string) => ipcRenderer.invoke('disk-usage-scan', drive),
  diskUsageView: (drive: string, path: string[]) => ipcRenderer.invoke('disk-usage-view', drive, path),
  diskUsageState: (drive: string) => ipcRenderer.invoke('disk-usage-state', drive),
  cancelDiskUsage: (drive: string) => ipcRenderer.invoke('cancel-disk-usage', drive),
  onDiskUsageProgress: (cb: (p: { drive: string; files: number; bytes: number; dir: string; used: number }) => void) => {
    const listener = (_e: unknown, p: { drive: string; files: number; bytes: number; dir: string; used: number }): void => cb(p)
    ipcRenderer.on('disk-usage-progress', listener)
    return () => {
      ipcRenderer.removeListener('disk-usage-progress', listener)
    }
  },
  onDriveOpened: (
    cb: (d: { drive: string; indexed: number; needsInitialScan: boolean; identityUnresolved: boolean }) => void
  ) => {
    const listener = (_e: unknown, d: any) => cb(d)
    ipcRenderer.on('drive-opened', listener)
    return () => {
      ipcRenderer.removeListener('drive-opened', listener)
    }
  },
  getFiles: (p: string) => ipcRenderer.send('get-files', p),
  /** Group counts + total for a query. Small: one row per group, no file rows. */
  librarySummary: (query: unknown, anchor?: unknown) => ipcRenderer.invoke('library-summary', query, anchor),
  libraryFolders: (query: unknown) => ipcRenderer.invoke('library-folders', query),
  listUnresolvedRoots: (drive: string) => ipcRenderer.invoke('list-unresolved-roots', drive),
  locateFolder: (root: string) => ipcRenderer.invoke('locate-folder', { root }),
  applyFolderMapping: (root: string, target: string) =>
    ipcRenderer.invoke('apply-folder-mapping', { root, target }),
  listFolderMappings: () => ipcRenderer.invoke('list-folder-mappings'),
  forgetFolderMapping: (fromPrefix: string) =>
    ipcRenderer.invoke('forget-folder-mapping', fromPrefix),
  onFolderRelinked: (callback: (p: { root: string; target: string }) => void) => {
    const h = (_e: unknown, p: { root: string; target: string }): void => callback(p)
    ipcRenderer.on('folder-relinked', h)
    return () => ipcRenderer.removeListener('folder-relinked', h)
  },
  mapClusters: (query: unknown, zoom: number, bounds: unknown) =>
    ipcRenderer.invoke('library-map-clusters', { query, zoom, bounds }),
  setPlaceLocation: (query: unknown, to: unknown) => ipcRenderer.invoke('set-place-location', { query, to }),
  fileLocation: (path: string, volumeId: string | null) => ipcRenderer.invoke('file-location', { path, volumeId }),
  restoreFileLocation: (path: string, volumeId: string | null) =>
    ipcRenderer.invoke('restore-file-location', { path, volumeId }),
  /** One bounded window of rows for a query. */
  libraryPage: (query: unknown, offset: number, limit: number) =>
    ipcRenderer.invoke('library-page', { query, offset, limit }),
  onScanProgress: (cb: (d: { count: number; drive: string }) => void) => {
    const listener = (_e: unknown, d: any) => cb(d)
    ipcRenderer.on('scan-progress', listener)
    return () => {
      ipcRenderer.removeListener('scan-progress', listener)
    }
  },
  onScanComplete: (cb: (d: { count: number; drive: string }) => void) => {
    const listener = (_e: unknown, d: any) => cb(d)
    ipcRenderer.on('scan-complete', listener)
    return () => {
      ipcRenderer.removeListener('scan-complete', listener)
    }
  },
  // Carries no rows - just which drive changed and why. The renderer re-reads
  // the library through librarySummary/libraryPage.
  onFilesUpdated: (cb: (payload: { drive: string; reason: string }) => void) => {
    const listener = (_e: unknown, g: any) => cb(g)
    ipcRenderer.on('files-updated', listener)
    return () => {
      ipcRenderer.removeListener('files-updated', listener)
    }
  },
  toggleFavourite: (p: string, volumeId?: string | null) =>
    ipcRenderer.send('toggle-favourite', p, volumeId),
  getFavourites: (drive: string) => ipcRenderer.send('get-favourites', drive),
  onFavouritesUpdated: (cb: (payload: { drive: string | null; files: unknown[] }) => void) => {
    const listener = (_e: unknown, payload: any) => cb(payload)
    ipcRenderer.on('favourites-updated', listener)
    return () => {
      ipcRenderer.removeListener('favourites-updated', listener)
    }
  },
  onFavouriteToggled: (cb: (d: { filePath: string; isFav: boolean }) => void) => {
    const listener = (_e: unknown, d: any) => cb(d)
    ipcRenderer.on('favourite-toggled', listener)
    return () => {
      ipcRenderer.removeListener('favourite-toggled', listener)
    }
  },
  openFile: (p: string) => ipcRenderer.send('open-file', p),
  // Google Calendar: status and actions only - no token ever reaches this side.
  calendarStatus: () => ipcRenderer.invoke('calendar-status'),
  calendarConnect: () => ipcRenderer.invoke('calendar-connect'),
  calendarSyncNow: () => ipcRenderer.invoke('calendar-sync-now'),
  calendarDisconnect: () => ipcRenderer.invoke('calendar-disconnect'),
  calendarSetPrefs: (p: { autoSync?: boolean; bufferMin?: number }) => ipcRenderer.invoke('calendar-set-prefs', p),
  calendarEvents: (drive: string) => ipcRenderer.invoke('calendar-events', drive),
  calendarEvent: (drive: string, calendarId: string, eventId: string) => ipcRenderer.invoke('calendar-event', drive, calendarId, eventId),
  calendarEventCandidates: (drive: string, calendarId: string, eventId: string) =>
    ipcRenderer.invoke('calendar-event-candidates', drive, calendarId, eventId),
  calendarCover: (path: string) => ipcRenderer.invoke('calendar-cover', path),
  calendarLink: (l: { op: 'confirm' | 'reject' | 'manual' | 'undo'; path: string; calendarId: string; eventId: string }) => ipcRenderer.invoke('calendar-link', l),
  onCalendarStatus: (cb: (s: unknown) => void) => {
    const listener = (_e: unknown, s: unknown): void => cb(s)
    ipcRenderer.on('calendar-status', listener)
    return () => {
      ipcRenderer.removeListener('calendar-status', listener)
    }
  },
  // Which drives Calendar matching may read (by volume, never by letter).
  calendarConsent: () => ipcRenderer.invoke('calendar-consent'),
  setCalendarConsent: (volumeId: string, allowed: boolean) => ipcRenderer.invoke('set-calendar-consent', volumeId, allowed),
  // All Drives: which indexed volumes are combined (stored by volume id).
  driveScope: () => ipcRenderer.invoke('drive-scope'),
  setDriveScope: (scope: unknown) => ipcRenderer.invoke('set-drive-scope', scope),
  // Events: Places, Trips and collections, found and kept on this machine only.
  eventsList: (drive: string) => ipcRenderer.invoke('events-list', drive),
  eventsDiscover: (drive: string) => ipcRenderer.invoke('events-discover', drive),
  collectionFiles: (id: number) => ipcRenderer.invoke('collection-files', id),
  collectionCover: (ref: { path: string; volumeId: string }) => ipcRenderer.invoke('collection-cover', ref),
  placeLabel: (spots: unknown) => ipcRenderer.invoke('place-label', spots),
  eventsInCells: (drive: string, cells: unknown) => ipcRenderer.invoke('events-in-cells', { drive, cells }),
  collectionCreate: (c: unknown) => ipcRenderer.invoke('collection-create', c),
  collectionUpdate: (u: unknown) => ipcRenderer.invoke('collection-update', u),
  collectionAdd: (id: number, refs: unknown) => ipcRenderer.invoke('collection-add', { id, refs }),
  collectionRemove: (id: number, refs: unknown) => ipcRenderer.invoke('collection-remove', { id, refs }),
  collectionMerge: (into: number, from: number) => ipcRenderer.invoke('collection-merge', { into, from }),
  collectionSplit: (id: number, refs: unknown, name: string) => ipcRenderer.invoke('collection-split', { id, refs, name }),
  collectionDelete: (id: number) => ipcRenderer.invoke('collection-delete', id),
  discoveryPrefs: () => ipcRenderer.invoke('discovery-prefs'),
  setDiscoveryPrefs: (p: unknown) => ipcRenderer.invoke('set-discovery-prefs', p),
  readFileBase64: (p: string) => ipcRenderer.invoke('read-file-base64', p),
  onThumbReady: (cb: (d: { filePath: string; thumbPath: string; volumeId?: string | null }) => void) => {
    const listener = (_e: unknown, d: any) => cb(d)
    ipcRenderer.on('thumb-ready', listener)
    return () => {
      ipcRenderer.removeListener('thumb-ready', listener)
    }
  },
  transcodeVideo: (path: string) => ipcRenderer.send('transcode-video', path),
  onTranscodeDone: (cb: (d: { inputPath: string; outPath: string }) => void) => {
    const listener = (_e: unknown, d: any) => cb(d)
    ipcRenderer.on('transcode-done', listener)
    return () => {
      ipcRenderer.removeListener('transcode-done', listener)
    }
  },
  onTranscodeProgress: (cb: (d: { inputPath: string; secs: number }) => void) => {
    const listener = (_e: unknown, d: any) => cb(d)
    ipcRenderer.on('transcode-progress', listener)
    return () => {
      ipcRenderer.removeListener('transcode-progress', listener)
    }
  },
  onTranscodeError: (cb: (d: { inputPath: string }) => void) => {
    const listener = (_e: unknown, d: any) => cb(d)
    ipcRenderer.on('transcode-error', listener)
    return () => {
      ipcRenderer.removeListener('transcode-error', listener)
    }
  },
  fsCopyPaste: (filePaths: string[], destDrive: string, destDir?: string) =>
    ipcRenderer.invoke('fs-copy-paste', { filePaths, destDrive, destDir }),
  fsCutPaste: (filePaths: string[], destDrive: string, destDir?: string) =>
    ipcRenderer.invoke('fs-cut-paste', { filePaths, destDrive, destDir }),
  /** Stop a copy or move after the file in hand. Files not reached stay where they are. */
  fsCancelTransfer: (): Promise<boolean> => ipcRenderer.invoke('fs-cancel-transfer'),
  /** Hold a copy or move after the file in hand (true), or carry on (false). */
  fsPauseTransfer: (paused: boolean): Promise<boolean> =>
    ipcRenderer.invoke('fs-pause-transfer', paused),
  fsTransferNotice: (): Promise<string | null> => ipcRenderer.invoke('fs-transfer-notice'),
  onFsIoProgress: (cb: (d: import('../main/transferProgress').TransferEvent) => void) => {
    const listener = (_e: unknown, d: any) => cb(d)
    ipcRenderer.on('fs-io-progress', listener)
    return () => {
      ipcRenderer.removeListener('fs-io-progress', listener)
    }
  },
  getVideoPlayInfo: (filePath: string, startSecs?: number) =>
    ipcRenderer.invoke('get-video-play-info', { filePath, startSecs }),
  stopVideoStream: () => ipcRenderer.invoke('stop-video-stream'),
  getTileSize: () => ipcRenderer.invoke('get-tile-size'),
  setTileSize: (size: number) => ipcRenderer.invoke('set-tile-size', size),
  getViewOrder: () => ipcRenderer.invoke('get-view-order'),
  setViewOrder: (order: 'default' | 'reverse') => ipcRenderer.invoke('set-view-order', order),
  getDeleteMode: (): Promise<'recycle' | 'permanent'> => ipcRenderer.invoke('get-delete-mode'),
  setDeleteMode: (mode: 'recycle' | 'permanent'): Promise<'recycle' | 'permanent'> =>
    ipcRenderer.invoke('set-delete-mode', mode),
  getHoverPreviews: () => ipcRenderer.invoke('get-hover-previews'),
  setHoverPreviews: (enabled: boolean) => ipcRenderer.invoke('set-hover-previews', enabled),
  /** The app window's own full screen - not the viewer's. */
  getWindowFullscreen: (): Promise<boolean> => ipcRenderer.invoke('get-window-fullscreen'),
  setWindowFullscreen: (on: boolean): Promise<boolean> => ipcRenderer.invoke('set-window-fullscreen', on),
  minimizeWindow: (): Promise<void> => ipcRenderer.invoke('window-minimize'),
  closeWindow: (): Promise<void> => ipcRenderer.invoke('window-close'),
  /** The viewer's own full screen while it is open; null hands the window back to the app's setting. */
  setViewerFullscreen: (on: boolean | null): Promise<boolean> => ipcRenderer.invoke('set-viewer-fullscreen', on),
  onWindowFullscreenChanged: (cb: (on: boolean) => void) => {
    const listener = (_e: unknown, on: boolean): void => cb(on)
    ipcRenderer.on('window-fullscreen-changed', listener)
    return () => ipcRenderer.removeListener('window-fullscreen-changed', listener)
  },
  getStartFullscreen: (): Promise<boolean> => ipcRenderer.invoke('get-start-fullscreen'),
  setStartFullscreen: (on: boolean) => ipcRenderer.invoke('set-start-fullscreen', on),
  // Updates: one state object, pushed whenever it changes (see main/updateState.ts).
  getUpdateMode: (): Promise<UpdateMode> => ipcRenderer.invoke('get-update-mode'),
  setUpdateMode: (mode: UpdateMode): Promise<UpdateMode> => ipcRenderer.invoke('set-update-mode', mode),
  getUpdateState: (): Promise<UpdateState> => ipcRenderer.invoke('update-get-state'),
  onUpdateState: (cb: (s: UpdateState) => void) => {
    const listener = (_e: unknown, s: UpdateState): void => cb(s)
    ipcRenderer.on('update-state', listener)
    return () => {
      ipcRenderer.removeListener('update-state', listener)
    }
  },
  checkForUpdates: (): Promise<UpdateState> => ipcRenderer.invoke('update-check'),
  downloadUpdate: (): Promise<UpdateState> => ipcRenderer.invoke('update-download'),
  /** Restart into the downloaded version. Refused while a file transfer is running. */
  installUpdate: (): Promise<{ ok: boolean; reason?: 'busy' | 'not-ready' | 'unsupported' }> => ipcRenderer.invoke('update-install'),
  openReleaseNotes: (): Promise<void> => ipcRenderer.invoke('update-open-release'),
  // 1.6.0: Update History, What's New, opt-in analytics
  releaseHistory: () => ipcRenderer.invoke('release-history'),
  whatsNew: () => ipcRenderer.invoke('whats-new'),
  privacyGet: () => ipcRenderer.invoke('privacy-get'),
  privacySet: (p: { analytics?: boolean; crashes?: boolean; resetId?: boolean }) => ipcRenderer.invoke('privacy-set', p),
  trackFeature: (name: string) => ipcRenderer.send('track-feature', name),
  getAiSearchButton: () => ipcRenderer.invoke('get-ai-search-button'),
  setAiSearchButton: (enabled: boolean) => ipcRenderer.invoke('set-ai-search-button', enabled),
  // Two tiers: tiles on screen, then the band being scrolled towards. The band
  // must never be able to displace what is visible - see thumbQueue.ts.
  prioritizeThumbnails: (req: { visible: string[]; prefetch: string[] }) =>
    ipcRenderer.invoke('prioritize-thumbnails', req),
  pickFolder: (opts?: { title?: string; startIn?: string }) => ipcRenderer.invoke('pick-folder', opts),
  indexFolder: (folder: string, maxFiles?: number) => ipcRenderer.invoke('index-folder', folder, maxFiles),
  cancelIndexFolder: () => ipcRenderer.invoke('cancel-index-folder'),
  driveAvailability: () => ipcRenderer.invoke('drive-availability'),
  /** Why one file would not paint - unavailable, unreadable, or decodable but
   *  broken. Reports only; never deletes a record or moves the file. */
  /** Tags and length of a music file; null when it cannot be read. */
  getAudioTags: (filePath: string, volumeId?: string | null) =>
    ipcRenderer.invoke('get-audio-tags', filePath, volumeId),
  mediaStatus: (
    filePath: string,
    volumeId?: string | null
  ): Promise<{
    status: 'ok' | 'drive-offline' | 'volume-mismatch' | 'folder-missing' | 'no-access' | 'missing'
    volumeKnown: boolean
    resolved: string
    missingRoot: string | null
  }> => ipcRenderer.invoke('media-status', filePath, volumeId),
  dateProvenance: (filePath: string, volumeId?: string | null): Promise<{ source: string | null; offsetMin: number | null }> =>
    ipcRenderer.invoke('date-provenance', filePath, volumeId),
  favouritePaths: () => ipcRenderer.invoke('favourite-paths'),
  playMpv: (
    filePath: string,
    relativeBounds: { left: number; top: number; width: number; height: number },
    opts: { deferShow?: boolean; volumeId?: string | null } = {}
  ) => ipcRenderer.invoke('start-mpv', { filePath, relativeBounds, deferShow: !!opts.deferShow, volumeId: opts.volumeId ?? null }),
  /** Shows a session started with deferShow, and unpauses it. */
  revealMpv: () => ipcRenderer.send('mpv-reveal'),
  // Used by the control overlay that runs inside the mpv window.
  setOverlayMeta: (meta: { name?: string; isFav?: boolean; toast?: string; show?: boolean; hasPrev?: boolean; hasNext?: boolean; fullscreen?: boolean; info?: boolean }) =>
    ipcRenderer.send('overlay-meta', meta),
  onOverlayMeta: (cb: (m: { name?: string; isFav?: boolean; toast?: string; show?: boolean; hasPrev?: boolean; hasNext?: boolean; fullscreen?: boolean; info?: boolean }) => void) => {
    const listener = (_e: unknown, m: { name?: string; isFav?: boolean; toast?: string; show?: boolean; hasPrev?: boolean; hasNext?: boolean; fullscreen?: boolean; info?: boolean }): void => cb(m)
    ipcRenderer.on('overlay-meta', listener)
    return () => ipcRenderer.removeListener('overlay-meta', listener)
  },
  overlayAction: (action: string) => ipcRenderer.send('overlay-action', action),
  setOverlayInteractive: (on: boolean) => ipcRenderer.send('overlay-interactive', on),
  onOverlayAction: (cb: (action: string) => void) => {
    const listener = (_e: unknown, action: string): void => cb(action)
    ipcRenderer.on('overlay-action', listener)
    return () => ipcRenderer.removeListener('overlay-action', listener)
  },
  sendMpvCommand: (command: string, args: any[]) =>
    ipcRenderer.send('mpv-command', { command, args }),
  resizeMpv: (bounds: { left: number; top: number; width: number; height: number }) =>
    ipcRenderer.send('mpv-resize', bounds),
  closeMpv: () =>
    ipcRenderer.send('mpv-close'),
  holdMpv: (hidden: boolean) => ipcRenderer.send('mpv-hold', hidden),
  onMpvPropertyChange: (cb: (d: { name: string; value: any }) => void) => {
    const listener = (_e: unknown, d: any) => cb(d)
    ipcRenderer.on('mpv-property-change', listener)
    return () => {
      ipcRenderer.removeListener('mpv-property-change', listener)
    }
  },
  /** The player is gone but the viewer still thinks it is playing - a crashed
   *  process or a closed pipe. The renderer starts it again rather than
   *  sending commands nobody receives. */
  onMpvSessionLost: (cb: () => void) => {
    const listener = (): void => cb()
    ipcRenderer.on('mpv-session-lost', listener)
    return () => {
      ipcRenderer.removeListener('mpv-session-lost', listener)
    }
  },
  onMpvError: (cb: (d: { error: string }) => void) => {
    const listener = (_e: unknown, d: any) => cb(d)
    ipcRenderer.on('mpv-error', listener)
    return () => {
      ipcRenderer.removeListener('mpv-error', listener)
    }
  },
  /** An OS drag of these files. `image` is the drag preview (PNG data URL at `scale`x); without one a plain icon is used. */
  startNativeDrag: (filePaths: string[], image?: { dataUrl: string; scale: number }) =>
    ipcRenderer.send('start-native-drag', filePaths, image),
  onNativeDragEnd: (cb: () => void) => {
    const listener = (): void => cb()
    ipcRenderer.on('native-drag-end', listener)
    return () => ipcRenderer.removeListener('native-drag-end', listener)
  },
  /** The file-system path of a File dropped from Explorer (Electron no longer puts it on File). */
  pathForFile: (file: File): string => {
    try {
      return webUtils.getPathForFile(file)
    } catch {
      return ''
    }
  },
  /** Index files and folders dropped on the window, with the same code the scan, watcher and Index Folder use. */
  importDropped: (paths: string[]): Promise<DropImportResult> => ipcRenderer.invoke('import-dropped', paths),
  onNativeDragError: (cb: (d: { error: string }) => void) => {
    const listener = (_e: unknown, d: any) => cb(d)
    ipcRenderer.on('native-drag-error', listener)
    return () => {
      ipcRenderer.removeListener('native-drag-error', listener)
    }
  },
  incrementalSyncDrive: (drivePath: string) => ipcRenderer.invoke('incremental-sync-drive', drivePath),
  getVolumeId: (drivePath: string) => ipcRenderer.invoke('get-volume-id', drivePath),
  onSafeModeSample: (cb: (d: { drive: string; folder: string; count: number }) => void) => {
    const listener = (_e: unknown, d: any) => cb(d)
    ipcRenderer.on('safe-mode-sample', listener)
    return () => {
      ipcRenderer.removeListener('safe-mode-sample', listener)
    }
  },
  /** A background reconciliation of a drive finished (or gave up). */
  onSyncFinished: (cb: (d: { drive: string; reason: string; ok: boolean; removed: number; message: string }) => void) => {
    const listener = (_e: unknown, d: any) => cb(d)
    ipcRenderer.on('sync-finished', listener)
    return () => {
      ipcRenderer.removeListener('sync-finished', listener)
    }
  },
  onElevationStatus: (cb: (d: { isElevated: boolean; message: string }) => void) => {
    const listener = (_e: unknown, d: any) => cb(d)
    ipcRenderer.on('elevation-status', listener)
    return () => {
      ipcRenderer.removeListener('elevation-status', listener)
    }
  }
}

// Both windows run sandboxed with context isolation, so this is the only way
// the page reaches the main process: the named calls above, nothing generic.
contextBridge.exposeInMainWorld('api', api)
