# DiskFrame on the Microsoft Store

DiskFrame ships through two separate pipelines. They share the app code and
the library data folder; they never share an update system.

| | Pipeline A: Microsoft Store | Pipeline B: direct download (website, GitHub release) |
|---|---|---|
| Package | MSIX (`.appx`), x64 | NSIS `setup.exe` + portable `.exe`, x64 |
| Config | `electron-builder.store.yml` (extends `electron-builder.yml`) | `electron-builder.yml` (unchanged) |
| Build | `npm run build:store` -> `dist-store/` | `npm run build:win` -> `dist/` |
| Signing | Microsoft re-signs the package after certification; no certificate of ours | Ours to buy (Azure Artifact Signing or an OV certificate). Unsigned today |
| Updates | Microsoft Store only. `electron-updater` never runs (`process.windowsStore`) | `electron-updater` from DiskFrame-releases, with DiskFrame's Ed25519 signature check |
| Smart App Control | Store-installed apps are allowed | Blocks the unsigned installer |

## Building the Store package

Partner Center gives the app its identity (Product management -> Product
identity). Set the three values, then build:

```powershell
$env:MSSTORE_IDENTITY_NAME = '<Package/Identity/Name>'
$env:MSSTORE_PUBLISHER = 'CN=<Package/Identity/Publisher>'
$env:MSSTORE_PUBLISHER_NAME = '<PublisherDisplayName>'
npm run build:store
```

The package is `dist-store/diskframe <version>.appx`, unsigned. Upload it as
is; a package signed with any other certificate fails the publisher check.
`mpv.exe` (and any other binary `verify-pack.cjs` lists) must be in
`resources/bin/win` first, as for the direct build.

## Where the library lives, and why the package opts out of AppData virtualization

DiskFrame keeps everything in `%APPDATA%\diskframe`: the catalogue
(`diskframe.db` + `-wal`/`-shm`), thumbnails, saved scans, settings and the
Google Calendar token (encrypted with Windows DPAPI).

An MSIX app's new files under AppData are normally redirected to a private
per-package folder, and Windows deletes that folder on uninstall. For DiskFrame
that would:

- split the library: existing files read from the real folder, new ones
  (the database's WAL file, new thumbnails) written to the private one;
- delete the library on uninstall, with no warning.

So `build/AppxManifest.store.xml` declares the restricted capability
`unvirtualizedResources` and writes only `%APPDATA%\diskframe` for real
(`virtualization:ExcludedDirectory`, Windows 11), with the whole-AppData switch
(`desktop6:FileSystemWriteVirtualization`) for Windows 10. Microsoft:
[flexible virtualization](https://learn.microsoft.com/en-us/windows/msix/desktop/flexible-virtualization),
[how packaged desktop apps run](https://learn.microsoft.com/en-us/windows/msix/desktop/desktop-to-uwp-behind-the-scenes).

Consequences, all intended:

- **Moving from the direct download to the Store:** the Store copy opens the
  same library: favourites, settings, thumbnails and scans as they are, with
  nothing rebuilt or copied.
- **Both installed:** the copies share the folder, and Electron's
  single-instance lock (taken in that folder) stops them running at the same
  time, so two processes never write one database.
- **Uninstalling either copy:** the library stays. The NSIS uninstaller never
  deleted AppData, and the Store copy's folder is no longer the virtualized one.
  Media on the drives is never touched by either.

Everything else (writes elsewhere under AppData, HKCU) stays virtualized.
Media on C:, D:, E: and external drives is ordinary file access for a
full-trust packaged app (`runFullTrust`). Drive eject, copy and move, mpv and
ffmpeg all run as they do in the direct build.

### Justification text for Partner Center (restricted capabilities)

- **runFullTrust:** DiskFrame is a Win32 desktop app (Electron) that reads
  photo and video libraries on internal and external drives the user chooses,
  plays them with bundled mpv and ffmpeg, and can safely eject external drives.
- **unvirtualizedResources:** DiskFrame keeps the user's photo library index
  (database, thumbnails, settings) in `%APPDATA%\diskframe`. Many users already
  have that library from DiskFrame's direct-download version. Unvirtualizing
  only this folder lets the Store version open their existing library without
  copying or rebuilding it. It also keeps the library from being deleted when
  the app is uninstalled or reinstalled. No other folder or registry key is
  unvirtualized on Windows 11.

Certification may still question this capability. If it is refused, the
fallback is to keep virtualization and add an explicit
"import your existing library" step plus an uninstall warning. That is not
built.

## Submission checklist

1. Partner Center account: individual registration is free (ID and selfie
   verification). *User action.*
2. Reserve the name "DiskFrame"; copy the three Product identity values.
3. `npm run build:store` with those values; check the `.appx` installs on a
   test PC (see below).
4. Submission: pricing; properties (category Photo & video); age rating
   questionnaire; privacy policy URL (required: DiskFrame offers Google
   Calendar sign-in and opt-in analytics); Store listing (description,
   screenshots at 1920x1080 or larger, logo); restricted-capability
   justifications above.
5. Release to a **private audience** first. Install from the Store on a PC with
   Smart App Control on, and check the library, playback, eject, copy/move and
   Calendar before going public.
6. Each update: bump `version` in package.json (the Store needs a higher
   package version, last part `.0`), build, upload a new submission.

## Not verified yet

- Installing, upgrading and uninstalling the package on a PC. Sideloading an
  unsigned package needs Developer Mode, or a test certificate trusted on that
  PC. The test copy must run with its own `--user-data-dir`, because by design
  it opens the real library.
- The Windows App Certification Kit (part of the Windows SDK, not installed
  here).
- Smart App Control, Microsoft's signing and Store-managed updates. These only
  exist after a real submission.
- arm64: only x64 is built, the same as the direct download.
