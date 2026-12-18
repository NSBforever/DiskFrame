# DiskFrame on the Microsoft Store

DiskFrame ships through two separate pipelines. They share the app code; they
never share an update system or a library (catalogue) folder.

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

## Where the library lives

The direct download keeps its profile in `%APPDATA%\diskframe`: the catalogue
(`diskframe.db` + `-wal`/`-shm`), thumbnails, saved scans, settings and the
Google Calendar token (encrypted with Windows DPAPI). The Store copy keeps its
own in `%APPDATA%\diskframe-store` (`src/main/appProfile.ts`), and the package
uses ordinary MSIX AppData virtualization.

Why not share one folder: on Windows 10 1903+ an MSIX app changes existing
AppData files in place but writes NEW files to a private per-package folder
([how packaged desktop apps run](https://learn.microsoft.com/en-us/windows/msix/desktop/desktop-to-uwp-behind-the-scenes)).
One SQLite catalogue would be split: the database changed for real, its new
`-wal` file private, so the other copy would read a database without its last
changes. The restricted capability that turns this off,
`unvirtualizedResources`, is reserved by Microsoft for certain games and "not
intended to be used for other scenarios"
([capability declarations](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/app-capability-declarations)),
so certification would likely refuse it.

Consequences, all intended:

- **Moving from the direct download to the Store:** the Store copy starts with
  an empty library and the user adds their drives again (a scan; nothing on
  the drives is changed). The direct download's library stays as it was.
- **Both installed:** two separate libraries. Each copy takes the single-
  instance lock in its own folder, so both can run; neither writes the other's
  catalogue.
- **Uninstalling the Store copy:** Windows removes its private profile with
  the package. Media on the drives is never part of a profile and is never
  touched. The NSIS uninstaller never deletes `%APPDATA%\diskframe`.

Media on C:, D:, E: and external drives is ordinary file access for a
full-trust packaged app (`runFullTrust`). Drive eject, copy and move, mpv and
ffmpeg all run as they do in the direct build.

### Justification text for Partner Center (restricted capabilities)

- **runFullTrust:** DiskFrame is a Win32 desktop app (Electron) that reads
  photo and video libraries on internal and external drives the user chooses,
  plays them with bundled mpv and ffmpeg, and can safely eject external drives.

No other restricted capability is declared.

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
  PC. A sideloaded test copy is fine on a PC with a real library: it only ever
  opens `%APPDATA%\diskframe-store`.
- The Windows App Certification Kit (part of the Windows SDK, not installed
  here).
- Smart App Control, Microsoft's signing and Store-managed updates. These only
  exist after a real submission.
- arm64: only x64 is built, the same as the direct download.
