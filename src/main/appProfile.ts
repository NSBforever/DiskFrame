import { app } from 'electron'
import { join } from 'path'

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
 */
export const profileFolderName = (store: boolean): string =>
  store ? 'diskframe-store' : 'diskframe'

/** The profile this kind of copy uses unless --user-data-dir says otherwise. */
export const defaultUserData = (): string =>
  join(app.getPath('appData'), profileFolderName(!!process.windowsStore))

if (process.windowsStore && !app.commandLine.hasSwitch('user-data-dir')) {
  app.setPath('userData', defaultUserData())
}
