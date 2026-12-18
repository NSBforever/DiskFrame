import { app, dialog } from 'electron'
import { join } from 'path'
import { PROFILES, isRealProfile } from './profileGuard'

/**
 * Imported first by index.ts: the catalogue is opened as scanner.ts loads, so
 * the profile folder has to be settled before any other module asks for it.
 *
 * A Microsoft Store copy (MSIX) keeps its own profile, %APPDATA%\diskframe-store.
 * Without the restricted unvirtualizedResources capability (meant for games,
 * per Microsoft, and likely refused in certification), Windows writes an MSIX
 * app's NEW files under AppData to a private per-package folder while changing
 * existing ones in place. Sharing %APPDATA%\diskframe with the direct download
 * would split one SQLite catalogue in two: the database changed in place, its
 * -wal file private, so the other copy reads a database without its last
 * changes. A folder that never existed outside the package is wholly private:
 * nothing is shared, and Windows removes it with the app. Media on the drives
 * is never part of a profile.
 *
 * A test build (scripts/build-test.cjs) uses %APPDATA%\diskframe-inttest and
 * refuses to start on the profile of an installed DiskFrame, however it was
 * started (installer, shortcut, --user-data-dir, a junction).
 */
export const profileFolderName = (store: boolean): string =>
  store ? PROFILES.store : PROFILES.direct

/** The profile this kind of copy uses unless --user-data-dir says otherwise. */
export const defaultUserData = (): string =>
  join(
    app.getPath('appData'),
    __DF_TEST_BUILD__ ? PROFILES.test : profileFolderName(!!process.windowsStore)
  )

if ((process.windowsStore || __DF_TEST_BUILD__) && !app.commandLine.hasSwitch('user-data-dir')) {
  app.setPath('userData', defaultUserData())
}

if (__DF_TEST_BUILD__ && isRealProfile(app.getPath('userData'), app.getPath('appData'))) {
  dialog.showErrorBox(
    'DiskFrame test build',
    `This is a test build. It will not open ${app.getPath('userData')}, the library of an installed DiskFrame.\n\nStart it with --user-data-dir set to a test folder.`
  )
  // Synchronous: nothing after this import (the catalogue) is ever opened.
  process.exit(1)
}
