import { app, ipcMain, shell, type BrowserWindow } from 'electron'
import { autoUpdater } from 'electron-updater'
import { rm } from 'node:fs/promises'
import { releaseNotesText, releaseUrl, type UpdateMode, type UpdateState } from './updateState'
import { SIGNATURE_FIELD, UPDATE_PUBLIC_KEYS, sha512File, sha512FileSync, verifyUpdate } from './updateSignature'

/**
 * Updates from GitHub Releases (electron-builder's `publish: github`).
 *
 * One state, pushed to the renderer whenever it changes: checking, a version
 * available, downloading with a percentage, ready to install, or an error.
 * What happens on its own depends on the mode the user chose in Settings:
 *
 *   auto    check a little after startup and every six hours; download in the
 *           background; install when the app quits, or at once on request.
 *   notify  the same checks, but only say that a version exists - the download
 *           starts when the user asks for it.
 *   off     no checks unless the user presses "Check for updates".
 *
 * electron-updater verifies the download against the SHA-512 in the release's
 * latest.yml, and resumes or restarts an interrupted download on the next
 * attempt. Then DiskFrame hashes the file itself and checks the release's
 * Ed25519 signature (updateSignature.ts): without a valid one the download is
 * deleted and nothing is installed, not even on quit. Nothing about the user's files is sent: the
 * request is this repository's public release metadata, no account needed.
 *
 * The portable exe can check and announce, but cannot replace itself: for it
 * `canInstall` is false and the renderer offers the release page instead.
 * Unpackaged runs and safe mode do not check at all.
 *
 * DF_UPDATE_FEED=<url> points it at a generic feed instead of GitHub, for
 * testing check -> download -> ready end to end without publishing a release.
 * It also enables the updater in an unpackaged run, where a download is
 * verified but never installed.
 */
const CHECK_AFTER_START_MS = 15_000
const CHECK_EVERY_MS = 6 * 60 * 60 * 1000

export interface UpdaterOptions {
  getWindow: () => BrowserWindow | null
  log: (m: string) => void
  getMode: () => UpdateMode
  /** True while something must not be interrupted by a restart (a file transfer). */
  isBusy: () => boolean
  safeMode: boolean
}

/** Electron and Node network failures, in words. */
function describe(err: unknown): string {
  const m = String((err as Error)?.message ?? err)
  if (/ERR_INTERNET_DISCONNECTED|ERR_NAME_NOT_RESOLVED|ENOTFOUND|ERR_NETWORK_CHANGED|ERR_CONNECTION|ETIMEDOUT|ECONNRE/i.test(m)) {
    return 'no connection to GitHub. Check your internet connection and try again.'
  }
  if (/sha512|checksum|signature/i.test(m)) return 'the download did not match its checksum, so it was discarded.'
  // The connection dropped part-way: what arrived was discarded, nothing was installed.
  if (/CONTENT_LENGTH_MISMATCH|INCOMPLETE_CHUNKED|ERR_ABORTED|aborted|premature close/i.test(m)) {
    return 'the download was interrupted and has been discarded. Try again.'
  }
  if (/404|latest\.yml/i.test(m)) return 'the release information could not be found.'
  if (/403|rate limit/i.test(m)) return 'GitHub is limiting requests right now. Try again later.'
  return m.split('\n')[0].slice(0, 160)
}

export function initUpdates(opts: UpdaterOptions): void {
  const { getWindow, log } = opts
  const feed = process.env.DF_UPDATE_FEED
  // A Microsoft Store copy (MSIX) is updated by the Store alone: it never reads
  // the GitHub feed, so one copy never hears from two update systems.
  const store = !!process.windowsStore
  // A test build reads only a test feed given in DF_UPDATE_FEED: a production
  // installer would install into the real DiskFrame's folder.
  const supported =
    !store && !opts.safeMode && (__DF_TEST_BUILD__ ? !!feed : app.isPackaged || !!feed)
  const portable = !!process.env.PORTABLE_EXECUTABLE_DIR

  let state: UpdateState = supported
    ? { phase: 'idle', currentVersion: app.getVersion(), canInstall: !portable }
    : {
        phase: 'unsupported',
        currentVersion: app.getVersion(),
        canInstall: false,
        reason: store ? 'store' : opts.safeMode ? 'safe-mode' : 'development'
      }
  const set = (next: Partial<UpdateState>): void => {
    state = { ...state, ...next }
    const win = getWindow()
    if (win && !win.isDestroyed()) win.webContents.send('update-state', state)
  }
  /** A manual check reports "you are up to date" and errors; a background one stays quiet. */
  let checking = false
  let downloading = false
  // A version whose download failed is not fetched again on its own this
  // session: a release with a bad checksum would otherwise be downloaded in
  // full at every background check. 'Try Again' still works.
  let failedVersion: string | undefined
  // The exact installer that passed the signature check, and its hash. A new
  // download clears it; installing re-hashes the file against it first, so a
  // file replaced after the check is never run.
  let verified: { file: string; sha: string } | undefined
  const stillVerified = (): boolean => {
    if (!verified) return false
    try {
      return sha512FileSync(verified.file) === verified.sha
    } catch {
      return false
    }
  }

  ipcMain.handle('update-get-state', () => state)
  ipcMain.handle('update-open-release', () => {
    void shell.openExternal(releaseUrl(state.version))
  })

  if (!supported) {
    log(`updates: not checking (${state.reason})`)
    ipcMain.handle('update-check', () => state)
    ipcMain.handle('update-download', () => state)
    ipcMain.handle('update-install', () => ({ ok: false, reason: 'unsupported' }))
    return
  }

  if (feed) autoUpdater.setFeedURL({ provider: 'generic', url: feed })
  if (!app.isPackaged) autoUpdater.forceDevUpdateConfig = true
  // Downloads are started here, not by the library, so "available" is always
  // announced first and the notify mode can wait for the user.
  autoUpdater.autoDownload = false
  // A downloaded update installs when the app quits. Never from an unpackaged
  // run: there is no install to replace, only a developer's machine.
  autoUpdater.autoInstallOnAppQuit = app.isPackaged
  // DiskFrame publishes only stable releases. electron-updater turns this on
  // for any build whose version has a pre-release part (1.5.1-rc.5) and then
  // accepts only releases on that same "rc" channel, so such a build found
  // none and said "No published versions on GitHub".
  autoUpdater.allowPrerelease = false
  autoUpdater.logger = { info: (m) => log(`updates: ${m}`), warn: (m) => log(`updates: ${m}`), error: (m) => log(`updates: ${m}`), debug: () => {} }

  const download = (): void => {
    if (downloading || state.phase === 'ready' || !state.version) return
    if (!state.canInstall) return // portable: nothing to install into
    downloading = true
    set({ phase: 'downloading', percent: 0, error: undefined })
    autoUpdater
      .downloadUpdate()
      .catch((err) => {
        log(`updates: download failed (${err?.message ?? err})`)
        failedVersion = state.version
        set({ phase: 'error', error: describe(err) })
      })
      .finally(() => {
        downloading = false
      })
  }

  autoUpdater.on('update-available', (i) => {
    log(`updates: ${i.version} available`)
    set({ phase: 'available', version: i.version, notes: releaseNotesText(i.releaseNotes), checkedAt: Date.now(), error: undefined })
    if (opts.getMode() === 'auto' && state.canInstall && i.version !== failedVersion) download()
  })
  autoUpdater.on('update-not-available', () => {
    log(`updates: ${app.getVersion()} is current`)
    // A download already in hand is still in hand.
    if (state.phase !== 'ready' && state.phase !== 'downloading') set({ phase: 'current', version: undefined, notes: undefined, checkedAt: Date.now(), error: undefined })
  })
  autoUpdater.on('download-progress', (p) => {
    if (state.phase === 'downloading') set({ percent: Math.max(0, Math.min(100, p.percent)) })
  })
  autoUpdater.on('update-downloaded', (i) => {
    // electron-updater attaches its install-on-quit hook right after this event
    // and reads autoInstallOnAppQuit again when the app quits. Turn it off on
    // the next tick (after the hook exists) until the signature checks out.
    process.nextTick(() => {
      autoUpdater.autoInstallOnAppQuit = false
    })
    // Not "ready" until this file is checked, even if an earlier one was.
    verified = undefined
    set({ phase: 'downloading', percent: 100, error: undefined })
    const signature = (i as unknown as Record<string, unknown>)[SIGNATURE_FIELD]
    void sha512File(i.downloadedFile)
      .then((sha) => (verifyUpdate(UPDATE_PUBLIC_KEYS, i.version, sha, signature) ? sha : null))
      .catch(() => null)
      .then((sha) => {
        if (!sha) {
          log(`updates: ${i.version} refused: no valid DiskFrame signature; download deleted`)
          failedVersion = i.version
          void rm(i.downloadedFile, { force: true }).catch(() => {})
          set({ phase: 'error', error: 'the update could not be verified as coming from DiskFrame, so it was discarded.' })
          return
        }
        log(`updates: ${i.version} downloaded; checksum and signature verified`)
        verified = { file: i.downloadedFile, sha }
        autoUpdater.autoInstallOnAppQuit = app.isPackaged
        set({ phase: 'ready', version: i.version, percent: 100, error: undefined })
      })
  })

  const check = async (): Promise<UpdateState> => {
    // One check at a time, and never over a download or a finished one.
    if (checking || state.phase === 'downloading' || state.phase === 'ready') return state
    checking = true
    const before = state
    set({ phase: 'checking', error: undefined })
    try {
      await autoUpdater.checkForUpdates()
      // The events above have set the outcome; if none fired, nothing changed.
      if (state.phase === 'checking') set({ phase: 'current', checkedAt: Date.now() })
    } catch (err) {
      log(`updates: check failed (${(err as Error)?.message ?? err})`)
      // A version already known to exist is still on offer after a failed re-check.
      if (before.phase === 'available') set({ ...before })
      else set({ phase: 'error', version: undefined, error: describe(err), checkedAt: Date.now() })
    } finally {
      checking = false
    }
    return state
  }

  ipcMain.handle('update-check', () => check())
  ipcMain.handle('update-download', async () => {
    // A retry asks the feed again first: a release whose upload was broken may
    // since have been fixed, and the old metadata would only fail the same way.
    if (state.phase === 'error') await check()
    download()
    return state
  })
  ipcMain.handle('update-install', () => {
    if (state.phase !== 'ready') return { ok: false, reason: 'not-ready' }
    // Restarting now would cut a copy or a move off part-way.
    if (opts.isBusy()) return { ok: false, reason: 'busy' }
    if (!app.isPackaged) return { ok: false, reason: 'unsupported' }
    if (!stillVerified()) {
      log('updates: the installer changed after it was verified; not installing')
      verified = undefined
      autoUpdater.autoInstallOnAppQuit = false
      set({ phase: 'error', error: 'the downloaded update changed after it was checked, so it was not installed.' })
      return { ok: false, reason: 'not-ready' }
    }
    // Silent NSIS run, then start DiskFrame again.
    setImmediate(() => autoUpdater.quitAndInstall(true, true))
    return { ok: true }
  })

  // electron-updater installs on the 'quit' event; 'will-quit' comes first.
  // Re-check the installer there too (synchronously: the app is exiting).
  app.on('will-quit', () => {
    if (verified && autoUpdater.autoInstallOnAppQuit && !stillVerified()) {
      autoUpdater.autoInstallOnAppQuit = false
      log('updates: the installer changed after it was verified; not installing on quit')
    }
  })

  const background = (): void => {
    if (opts.getMode() !== 'off') void check()
  }
  // After startup has settled: the first screen of thumbnails matters more.
  setTimeout(background, CHECK_AFTER_START_MS).unref()
  setInterval(background, CHECK_EVERY_MS).unref()
}
