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

## Store listing draft

Taken from the README; nothing here is a legal or privacy statement.

- **Name:** DiskFrame. **Category:** Photo & video. **Price:** free.
- **Short description:** Browse photos and videos on any drive like a phone
  gallery: no import, HEIC and HEVC built in.
- **Description:** Plug in a drive, open it, and scroll through it like a phone
  gallery. DiskFrame opens external HDDs and SSDs, SD cards, phone dumps and
  internal folders without importing anything. iPhone HEIC photos and 4K HEVC
  video are decoded inside the app; ProRes, MKV, AVI and WMV play in a bundled
  player. Timeline by day, month, year or place; a map and 3D globe for photos
  with GPS; Events named after the town they happened in; fuzzy search;
  favourites and collections per drive; duplicate finder and disk usage map.
  DiskFrame watches the open drive, so changes made outside the app appear
  without a rescan.
- **Screenshots:** 1920x1080 or larger, from generated sample libraries only
  (C:\dfperf\libs\showcase, libplaces), never a real library.
- **Logo and tiles:** `build/appx/*.png` (in the package); the Store logo
  upload is the 300x300 StoreLogo.

### What the privacy policy has to cover (facts from the code, for the owner to word)

| Contact | When | What is sent |
|---|---|---|
| `api.github.com` (DiskFrame-releases) | What's New / Update History | Nothing about the user. A Store copy never checks for updates there |
| `eu.i.posthog.com` | Only after the user says yes, and only in builds made with `DF_POSTHOG_KEY` | Feature names, app and OS version, crash summaries (separate yes), a random install id (`src/main/analytics.ts`) |
| `accounts.google.com`, `oauth2.googleapis.com`, `www.googleapis.com/calendar` | Only if the user connects Google Calendar | OAuth sign-in; read-only calendar events |
| `tile.openstreetmap.org` | Opening the flat map | Map tile requests (the user's IP address and the visible area) |

Photos, videos, file names and paths never leave the PC. **Owner to
confirm:** the policy's wording and URL; whether the Store build gets
`DF_POSTHOG_KEY`; the age rating answers; whether the Settings "Buy me a
coffee" link fits the Store's payment policy.

Also stale, for the owner: the README still says the update check is "the
only network request DiskFrame makes", which is true for 1.0-1.5 only.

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

## Checked locally (1.8.0, placeholder identity)

`npm run build:store` with `MSSTORE_IDENTITY_NAME=DiskFrame.LocalCheck`
(not for upload) gives `dist-store/diskframe 1.8.0.appx`, 346 MB, unsigned:

- Manifest: identity and publisher from the variables, version `1.8.0.0`,
  x64, Windows 10 1903 to 10.0.26100, only `runFullTrust`, entry point
  `app\diskframe.exe` (Windows.FullTrustApplication), all tile and logo
  assets present.
- `makeappx unpack` (Windows Kits 10.0.26100) accepts the package and its
  block map.
- Inside: app.asar, ffmpeg/ffprobe 9.1, mpv, cities.tsv, licences and
  notices. The packaged main process uses `%APPDATA%\diskframe-store`,
  checks `process.windowsStore` before any update, and has the test-build
  guard compiled out.
- A package built on a PC without the CI secrets has no Google Calendar
  client and no analytics key: Calendar shows as not set up, analytics
  never sends. A Store upload has to be built with `DF_GOOGLE_CLIENT_ID`,
  `DF_GOOGLE_CLIENT_SECRET` (and `DF_POSTHOG_KEY` if analytics is wanted),
  locally or in a CI job that does not exist yet.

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
