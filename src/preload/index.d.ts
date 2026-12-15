import type { UpdateMode, UpdateState } from '../main/updateState'
import type { CalendarStatus, DayFile, EventDetail, EventsList, LinkOp } from '../main/calendarTypes'
import type { CollectionCard, CollectionKind, CollectionStatus, FileRef } from '../main/collections'
import type { DiscoveryPrefs } from '../main/discovery'
import type { DriveScope } from '../main/driveScope'
import type { PublishedRelease } from '../main/releaseHistory'
import type { FEATURES } from '../main/analytics'
import type { DuNode } from '../main/treemap'
import type { MapCluster } from '../main/libraryReads'

type Feature = (typeof FEATURES)[number]
interface PrivacyState {
  analytics: boolean | null
  crashes: boolean | null
  hasId: boolean
  available: boolean
}

interface DriveScopeInfo {
  scope: DriveScope
  volumes: {
    volumeId: string
    count: number
    /** Letter it was last seen at (volume_drives). */
    letter: string | null
    label: string | null
    lastSeen: string | null
    /** Where it is mounted now; null = not connected. */
    mountedLetter: string | null
    included: boolean
  }[]
}

/** Windows' answer to a safe-eject plan or request (see src/main/ejectPolicy.ts). */
interface EjectAnswer {
  ok: boolean
  error: string
  /** Every letter on the device; all of them go together. */
  letters: string[]
  deviceName: string | null
  vetoType: number
  /** Why not, in words; empty on success. */
  message: string
  hint: string
}

interface DriveInfo {
  name: string
  filesystem: string
  total: number
  used: number
  free: number
  /** Records indexed for the volume verified at this letter, sent with the list. */
  indexedCount?: number
}

interface ScannedFile {
  path: string
  name: string
  ext: string
  size: number
  date: string
  year: string
  month: string
  lat: number | null
  lng: number | null
  drive: string
  favourited: number
  thumb: string | null
  /** The volume this row was verified to come from; null/absent for a
   *  pre-identity legacy row. Passed back on single-file actions so a path
   *  shared by two different volumes can never be acted on ambiguously. */
  volume_id?: string | null
}

/**
 * The library query as it crosses the bridge. Loose on purpose: the renderer
 * assembles it from state, and the main process re-validates every field.
 */
type LibraryQueryLike = {
  /** Only this event's files (an event's "Show on map"). */
  collectionId?: number | null
  drive: string
  nav: string
  search: string
  groupBy: string
  order: string
  sort?: string
  /** Optional geographic box, used by the map and the place panel. */
  bbox?: { minLat: number; maxLat: number; minLng: number; maxLng: number } | null
  cells?: { size: number; ids: number[] } | null
  /** Folder view: only files under this folder. */
  folder?: string | null
}

declare global {
  interface Window {
    api: {
      getDrives: () => void
      getDriveFileCounts: () => Promise<Record<string, number>>
      getRuntimeMode: () => Promise<{
        safeMode: boolean
        allowed: string[]
        sampleFolder: string | null
        userDataPath: string
        isDefaultUserData: boolean
        appVersion: string
        buildCommit: string
      }>
      onDrivesUpdated: (callback: (drives: DriveInfo[]) => void) => () => void
      scanDrive: (drivePath: string) => void
      openDrive: (drivePath: string) => void
      reconcileDrive: (drivePath: string) => void
      /** Stops an in-flight drive scan. Rows already found are kept. */
      cancelScan: (drivePath: string) => Promise<{ cancelled: boolean }>
      /** Which device a safe eject of this letter would stop, and what it would interrupt. Changes nothing. */
      ejectPlan: (letter: string) => Promise<EjectAnswer & { blocking: string | null; stops: string[] }>
      /** Safely ejects the device the last ejectPlan resolved. ok only when Windows confirmed it. */
      ejectDrive: (letter: string) => Promise<EjectAnswer>
      /** An eject of these letters is starting: anything showing their files must let go. */
      onDriveEjecting: (callback: (data: { letters: string[] }) => void) => () => void
      rescanDrive: (drivePath: string) => void
      revealFile: (filePath: string) => void
      getTrashedFiles: (drivePath: string) => Promise<ScannedFile[]>
      getTrashCount: (drivePath: string) => Promise<number>
      /** Moves to DiskFrame's Trash (a row flag; nothing on disk moves). */
      trashFiles: (refs: unknown[]) => Promise<{ success?: string[]; failed?: string[] }>
      restoreFiles: (refs: unknown[]) => Promise<{ success?: string[]; failed?: string[] }>
      /** To the Windows Recycle Bin (fixed disks only), or deleted outright when
       *  Settings > Deleting files says so (see recycleBin.ts). */
      deleteFilesPermanently: (refs: unknown[]) => Promise<{ success?: string[]; failed?: string[] }>
      emptyTrash: (drivePath: string) => Promise<{ success: boolean; count: number; left: number }>
      /** Groups of byte-identical files (ScannedFile rows), or why there are none. */
      findDuplicates: (drivePath: string) => Promise<{ groups?: any[][]; error?: string; cancelled?: boolean }>
      /** The saved result of the drive's last search, and whether one is running now (also in the background). */
      duplicatesState: (drivePath: string) => Promise<{
        running: boolean
        progress?: { done: number; total: number; bytes: number }
        at?: number
        groups?: unknown[][]
      } | null>
      cancelDuplicates: (drivePath: string) => Promise<boolean>
      onDuplicatesProgress: (cb: (p: { drive: string; done: number; total: number; bytes: number }) => void) => () => void
      diskUsageScan: (drivePath: string) => Promise<{ ok?: boolean; error?: string; cancelled?: boolean }>
      /** A slice of the last walk of this drive at `path`, or null (no walk, or the folder is gone). */
      diskUsageView: (
        drivePath: string,
        path: string[]
      ) => Promise<{
        node: DuNode
        path: string[]
        /** Bytes the whole walk found on the drive. */
        total: number
        files: number
        denied: number
        capacity?: number
        free?: number
        at: number
      } | null>
      /** Whether a walk of the drive is running now (also in the background), and how far it got. */
      diskUsageState: (drivePath: string) => Promise<{
        running: boolean
        progress?: { files: number; bytes: number; dir: string; used: number }
      } | null>
      cancelDiskUsage: (drivePath: string) => Promise<boolean>
      onDiskUsageProgress: (cb: (p: { drive: string; files: number; bytes: number; dir: string; used: number }) => void) => () => void
      onDriveOpened: (
        callback: (data: {
          drive: string
          indexed: number
          needsInitialScan: boolean
          identityUnresolved: boolean
        }) => void
      ) => () => void
      getFiles: (drivePath: string) => void
      /** Folder view: subfolders one level below query.folder (see libraryQuery.FolderChild). */
      libraryFolders: (query: LibraryQueryLike) => Promise<import('../main/libraryQuery').FolderChild[]>
      librarySummary: (
        query: LibraryQueryLike,
        /** A file to locate in the result (see galleryAnchor.ts). */
        anchor?: { path: string; volumeId: string | null } | null
      ) => Promise<{
        total: number
        groups: {
          key: string
          count: number
          compactCount: number
          minDate: string
          maxDate: string
          offset: number
        }[]
        /**
         * Fingerprint of the catalogue these groups were read from. Pages
         * carry it too; the renderer keeps only pages that agree, so a file
         * cannot end up resident at two indices while discovery is committing.
         */
        version: string
        /** With an anchor: its row in this ordering, -1 when the result does not hold it. */
        anchorIndex?: number
      }>
      /** Folders the index expects that are not on the drive right now. */
      listUnresolvedRoots: (drive: string) => Promise<{
        roots: { root: string; count: number; sample: string }[]
      }>
      /** Opens a folder picker for a missing folder and records a verified relink. */
      locateFolder: (root: string) => Promise<{
        saved: boolean
        cancelled?: boolean
        checked: number
        found: number
        sizeMatches: number
        reason?: string
        target?: string
      }>
      /** Verifies and records a relink for an already-chosen folder. */
      applyFolderMapping: (
        root: string,
        target: string
      ) => Promise<{
        saved: boolean
        checked: number
        found: number
        sizeMatches: number
        reason?: string
      }>
      listFolderMappings: () => Promise<{ mappings: { from: string; to: string }[] }>
      forgetFolderMapping: (fromPrefix: string) => Promise<{ ok: boolean }>
      onFolderRelinked: (
        callback: (p: { root: string; target: string }) => void
      ) => () => void
      libraryPage: (
        query: LibraryQueryLike,
        offset: number,
        limit: number
      ) => Promise<{ offset: number; rows: ScannedFile[]; version: string }>
      /** Counts and bounds per cluster cell for one map viewport and zoom. */
      mapClusters: (
        query: LibraryQueryLike,
        zoom: number,
        bounds: { minLat: number; maxLat: number; minLng: number; maxLng: number }
      ) => Promise<{ clusters: MapCluster[] }>
      /** Moves (to a position) or removes (null) the location of one map place's files (its cells), in DiskFrame only. */
      setPlaceLocation: (
        query: LibraryQueryLike & { cells: { size: number; ids: number[] } },
        to: { lat: number; lng: number } | null
      ) => Promise<{ ok: boolean; changed: number }>
      fileLocation: (
        path: string,
        volumeId: string | null
      ) => Promise<{ lat: number | null; lng: number | null; corrected: boolean } | null>
      /** Undoes a correction: back to the position the file itself carries. */
      restoreFileLocation: (path: string, volumeId: string | null) => Promise<boolean>
      onScanProgress: (callback: (data: { count: number; drive: string }) => void) => () => void
      onScanComplete: (callback: (data: { count: number; drive: string }) => void) => () => void
      onFilesUpdated: (
        callback: (payload: {
          drive: string
          /** 'initial' = the user asked for this drive. 'background' = a scan or watcher found changes. */
          reason: 'initial' | 'background' | 'index-folder' | 'sync'
        }) => void
      ) => () => void
      toggleFavourite: (filePath: string, volumeId?: string | null) => void
      getFavourites: (drive: string) => void
      onFavouritesUpdated: (
        callback: (payload: { drive: string | null; files: ScannedFile[] }) => void
      ) => () => void
      onFavouriteToggled: (callback: (data: { filePath: string; isFav: boolean }) => void) => () => void
      openFile: (filePath: string) => void
      readFileBase64: (filePath: string) => Promise<string>
      /** volumeId: the volume the thumbnail was made from (the one mounted at that letter). */
      onThumbReady: (callback: (data: { filePath: string; thumbPath: string; volumeId?: string | null }) => void) => () => void
      calendarStatus: () => Promise<CalendarStatus>
      calendarConnect: () => Promise<CalendarStatus>
      calendarSyncNow: () => Promise<CalendarStatus>
      calendarDisconnect: () => Promise<CalendarStatus>
      calendarSetPrefs: (p: { autoSync?: boolean; bufferMin?: number }) => Promise<CalendarStatus>
      calendarEvents: (drive: string) => Promise<EventsList>
      calendarEvent: (drive: string, calendarId: string, eventId: string) => Promise<EventDetail | null>
      calendarEventCandidates: (drive: string, calendarId: string, eventId: string) => Promise<DayFile[]>
      calendarCover: (path: string) => Promise<string | null>
      calendarLink: (l: { op: LinkOp; path: string; calendarId: string; eventId: string }) => Promise<boolean>
      onCalendarStatus: (callback: (s: CalendarStatus) => void) => () => void
      calendarConsent: () => Promise<(Omit<DriveScopeInfo['volumes'][number], 'included'> & { allowed: boolean })[]>
      setCalendarConsent: (volumeId: string, allowed: boolean) => Promise<boolean>
      driveScope: () => Promise<DriveScopeInfo>
      setDriveScope: (scope: DriveScope) => Promise<DriveScopeInfo>
      eventsList: (drive: string) => Promise<{ cards: CollectionCard[]; volumeIds: string[]; prefs: DiscoveryPrefs }>
      eventsDiscover: (drive: string) => Promise<{ scope: string; items: number; added: number; updated: number; removed: number }[]>
      collectionFiles: (id: number) => Promise<ScannedFile[]>
      collectionCover: (ref: FileRef) => Promise<string | null>
      /** The town at these positions, offline (bundled cities file); null when none is close enough. */
      placeLabel: (spots: [number, number][]) => Promise<{ title: string; detail: string | null } | null>
      /** Events (kept or suggested) with photos in these map cells. */
      eventsInCells: (drive: string, cells: { size: number; ids: number[] }) => Promise<CollectionCard[]>
      collectionCreate: (c: { kind: CollectionKind; name: string; refs?: FileRef[] }) => Promise<number | null>
      collectionUpdate: (u: {
        id: number
        name?: string | null
        note?: string | null
        status?: CollectionStatus
        kind?: CollectionKind
        cover?: FileRef | null
        startMs?: number | null
        endMs?: number | null
      }) => Promise<boolean>
      collectionAdd: (id: number, refs: FileRef[]) => Promise<number>
      collectionRemove: (id: number, refs: FileRef[]) => Promise<number>
      collectionMerge: (into: number, from: number) => Promise<boolean>
      collectionSplit: (id: number, refs: FileRef[], name: string) => Promise<number | null>
      collectionDelete: (id: number) => Promise<boolean>
      discoveryPrefs: () => Promise<DiscoveryPrefs>
      setDiscoveryPrefs: (p: Partial<DiscoveryPrefs>) => Promise<DiscoveryPrefs>
      transcodeVideo: (inputPath: string) => Promise<string>
      onTranscodeDone: (callback: (data: { inputPath: string; outPath: string }) => void) => () => void
      onTranscodeProgress: (
        callback: (data: { inputPath: string; secs: number; totalSecs?: number }) => void
      ) => () => void
      onTranscodeError: (callback: (data: { inputPath: string }) => void) => () => void
      fsCopyPaste: (
        filePaths: string[],
        destDrive: string,
        destDir?: string
      ) => Promise<import('../main/transferProgress').TransferResult>
      fsCutPaste: (
        filePaths: string[],
        destDrive: string,
        destDir?: string
      ) => Promise<import('../main/transferProgress').TransferResult>
      onFsIoProgress: (
        callback: (data: import('../main/transferProgress').TransferEvent) => void
      ) => () => void
      getVideoPlayInfo: (
        filePath: string,
        startSecs?: number
      ) => Promise<{ mode: 'native' | 'stream'; url: string; duration: number; isRemux?: boolean }>
      stopVideoStream: () => Promise<boolean>
      getTileSize: () => Promise<number>
      setTileSize: (size: number) => Promise<void>
      getViewOrder: () => Promise<'default' | 'reverse'>
      setViewOrder: (order: 'default' | 'reverse') => Promise<void>
      getDeleteMode: () => Promise<'recycle' | 'permanent'>
      setDeleteMode: (mode: 'recycle' | 'permanent') => Promise<'recycle' | 'permanent'>
      getHoverPreviews: () => Promise<boolean>
      setHoverPreviews: (enabled: boolean) => Promise<void>
      onSyncFinished?: (
        cb: (d: { drive: string; reason: string; ok: boolean; removed: number; message: string }) => void
      ) => () => void
      getWindowFullscreen: () => Promise<boolean>
      setWindowFullscreen: (on: boolean) => Promise<boolean>
      minimizeWindow: () => Promise<void>
      closeWindow: () => Promise<void>
      setViewerFullscreen: (on: boolean | null) => Promise<boolean>
      onWindowFullscreenChanged: (cb: (on: boolean) => void) => () => void
      getStartFullscreen: () => Promise<boolean>
      setStartFullscreen: (on: boolean) => Promise<unknown>
      getUpdateMode: () => Promise<UpdateMode>
      setUpdateMode: (mode: UpdateMode) => Promise<UpdateMode>
      getUpdateState: () => Promise<UpdateState>
      onUpdateState: (cb: (s: UpdateState) => void) => () => void
      checkForUpdates: () => Promise<UpdateState>
      downloadUpdate: () => Promise<UpdateState>
      installUpdate: () => Promise<{ ok: boolean; reason?: 'busy' | 'not-ready' | 'unsupported' }>
      openReleaseNotes: () => Promise<void>
      releaseHistory: () => Promise<{ installed: string; latest: string | null; releases: PublishedRelease[]; fromCache: boolean }>
      whatsNew: () => Promise<PublishedRelease | null>
      privacyGet: () => Promise<PrivacyState>
      privacySet: (p: { analytics?: boolean; crashes?: boolean; resetId?: boolean }) => Promise<PrivacyState>
      trackFeature: (name: Feature) => void
      fsCancelTransfer: () => Promise<boolean>
      fsPauseTransfer: (paused: boolean) => Promise<boolean>
      fsTransferNotice: () => Promise<string | null>
      getAiSearchButton: () => Promise<boolean>
      setAiSearchButton: (enabled: boolean) => Promise<void>
      setOverlayMeta: (meta: { name?: string; isFav?: boolean; toast?: string; show?: boolean; hasPrev?: boolean; hasNext?: boolean; fullscreen?: boolean; info?: boolean }) => void
      onOverlayMeta: (
        cb: (m: { name?: string; isFav?: boolean; toast?: string; show?: boolean; hasPrev?: boolean; hasNext?: boolean; fullscreen?: boolean; info?: boolean }) => void
      ) => () => void
      overlayAction: (action: string) => void
      setOverlayInteractive: (on: boolean) => void
      onOverlayAction: (cb: (action: string) => void) => () => void
      prioritizeThumbnails: (req: {
        /** Tiles on screen now (plus the mount overscan). Generated first. */
        visible: string[]
        /** A wider band above and below, not mounted. Generated after `visible`. */
        prefetch: string[]
      }) => Promise<string[]>
      pickFolder: (opts?: { title?: string; startIn?: string }) => Promise<string | null>
      indexFolder: (
        folder: string,
        maxFiles?: number
      ) => Promise<{
        ok: boolean
        error?: string
        added?: number
        seen?: number
        visited?: number
        skipped?: number
        stoppedBy?: 'files' | 'entries' | 'cancelled' | null
        complete?: boolean
        drive?: string
        volumeId?: string | null
        truncated?: boolean
      }>
      driveAvailability: () => Promise<
        {
          drive: string
          rows: number
          mounted: boolean
          currentVolumeId: string | null
          recordedVolumeIds: string[]
          volumeMatches: boolean | null
        }[]
      >
      getAudioTags: (
        filePath: string,
        volumeId?: string | null
      ) => Promise<{
        title: string | null
        artist: string | null
        album: string | null
        year: string | null
        durationSec: number | null
        hasArtwork: boolean
      } | null>
      mediaStatus: (filePath: string, volumeId?: string | null) => Promise<{
        status: 'ok' | 'drive-offline' | 'volume-mismatch' | 'folder-missing' | 'no-access' | 'missing'
        volumeKnown: boolean
        resolved: string
        missingRoot: string | null
      }>
      dateProvenance: (filePath: string, volumeId?: string | null) => Promise<{ source: string | null; offsetMin: number | null }>
      cancelIndexFolder: () => Promise<boolean>
      favouritePaths: () => Promise<string[]>
      playMpv: (
        filePath: string,
        relativeBounds: { left: number; top: number; width: number; height: number },
        opts?: { deferShow?: boolean; volumeId?: string | null }
      ) => Promise<void>
      revealMpv: () => void
      sendMpvCommand: (command: string, args: any[]) => void
      resizeMpv: (bounds: { left: number; top: number; width: number; height: number }) => void
      closeMpv: () => void
      holdMpv: (hidden: boolean) => void
      onMpvPropertyChange: (callback: (data: { name: string; value: any }) => void) => () => void
      onMpvSessionLost: (callback: () => void) => () => void
      onMpvError: (callback: (data: { error: string }) => void) => () => void
      startNativeDrag: (filePaths: string[], image?: { dataUrl: string; scale: number }) => void
      onNativeDragEnd: (cb: () => void) => () => void
      pathForFile: (file: File) => string
      importDropped: (paths: string[]) => Promise<import('../main/dropImport').DropImportResult>
      onNativeDragError: (callback: (data: { error: string }) => void) => () => void
      incrementalSyncDrive: (
        drivePath: string
      ) => Promise<{ fullScanNeeded: boolean; count: number; volumeId: string | null }>
      getVolumeId: (drivePath: string) => Promise<string | null>
      onSafeModeSample: (
        callback: (data: { drive: string; folder: string; count: number }) => void
      ) => () => void
      onElevationStatus: (callback: (status: { isElevated: boolean; message: string }) => void) => () => void
    }
  }
}
