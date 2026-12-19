<p align="center">
  <img src="assets/readme/banner.png" alt="DiskFrame: your drives, as a gallery. Photos and videos straight off any drive, nothing imported." width="100%">
</p>

<p align="center">
  <b><a href="#download">Download</a></b> ·
  <a href="#what-it-does">Features</a> ·
  <a href="#fast-on-big-drives">Performance</a> ·
  <a href="#how-its-built">How it's built</a> ·
  <a href="#made-by">Made by</a>
</p>

<p align="center">
  <img alt="Windows 10 and 11" src="https://img.shields.io/badge/Windows-10%20%7C%2011-f2f2f0?style=flat-square&logo=windows11&logoColor=white&labelColor=0a0a0c">
  <a href="https://github.com/NSBforever/DiskFrame-releases/releases/latest"><img alt="v1.8.0 released" src="https://img.shields.io/badge/v1.8.0-released-e11d2e?style=flat-square&labelColor=0a0a0c"></a>
  <img alt="Electron 39" src="https://img.shields.io/badge/Electron-39-f2f2f0?style=flat-square&logo=electron&logoColor=9feaf9&labelColor=0a0a0c">
  <img alt="React 19" src="https://img.shields.io/badge/React-19-f2f2f0?style=flat-square&logo=react&logoColor=61dafb&labelColor=0a0a0c">
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-5.9-f2f2f0?style=flat-square&logo=typescript&logoColor=3178c6&labelColor=0a0a0c">
  <img alt="Rust" src="https://img.shields.io/badge/Rust-NTFS%20reader-f2f2f0?style=flat-square&logo=rust&logoColor=white&labelColor=0a0a0c">
  <img alt="SQLite" src="https://img.shields.io/badge/SQLite-catalogue-f2f2f0?style=flat-square&logo=sqlite&logoColor=74c0fc&labelColor=0a0a0c">
  <img alt="FFmpeg" src="https://img.shields.io/badge/FFmpeg-video-f2f2f0?style=flat-square&logo=ffmpeg&logoColor=5cb85c&labelColor=0a0a0c">
</p>

<p align="center">
  <img src="assets/readme/stats.png" alt="0.46 s from drive to first thumbnail · 67 ms scroll response · 100% read in place · 0 codec packs needed" width="100%">
</p>

<p align="center">
  <img src="assets/readme/screenshot-grid.jpg" alt="DiskFrame's gallery grid: a drive's photos and videos grouped by day, with a year scrubber on the right and the dock at the bottom" width="49%">
  <img src="assets/readme/screenshot-viewer.jpg" alt="DiskFrame's viewer: a photo opened full size over the dimmed grid, with zoom, rotate, favourite and share controls" width="49%">
</p>
<p align="center"><sub>Shown with generated sample images.</sub></p>

> **Every phone dump I copied to a drive turned into folders of `IMG_4821.HEIC` I couldn't browse.** Windows Photos wants to import everything first, and it can't show iPhone HEIC photos or HEVC videos without a codec pack. So I built DiskFrame: plug in a drive, open it, and scroll through it like a phone gallery.

## Download

**[Download DiskFrame 1.8.0 for Windows](https://github.com/NSBforever/DiskFrame-releases/releases/latest/download/diskframe-1.8.0-setup.exe)** (installer, 290 MB). A portable build that runs without installing is on the [release page](https://github.com/NSBforever/DiskFrame-releases/releases/latest).

The installer is not code-signed yet, so Windows SmartScreen may say "Windows protected your PC". Choose **More info**, then **Run anyway**. Your catalogue and thumbnails live in `%APPDATA%\diskframe`; upgrading or uninstalling leaves them in place.

**Updates install themselves** from 1.1.0 on. When DiskFrame starts it asks GitHub whether there's a newer release, downloads it in the background, and installs it when you close the app (or straight away, from the banner). That's the only network request DiskFrame makes, and nothing about your files is sent. Turn it off in **Settings → Updates**. The portable build doesn't update itself. Coming from 1.0.x? Install the latest version once by hand.

### macOS and Linux

Not yet. DiskFrame 1.0 is Windows-only, and not just because of the installer: it finds drives through Windows volume IDs, works in drive letters, plays video by embedding mpv in a Windows window, and moves deleted files to the Windows Recycle Bin. A Mac version means porting those four parts. If you'd use one, [tell me in an issue](https://github.com/NSBforever/DiskFrame-releases/issues/new?title=macOS%20version&body=I%27d%20use%20DiskFrame%20on%20a%20Mac%20for%3A%20) (or 👍 an existing one). That's how I'll know it's worth building.

## What it does

| | |
|---|---|
| **💽 Open any drive** | External HDDs and SSDs (even asleep ones), SD cards, phone dumps and internal folders. Thumbnails for the screen you're looking at come first. |
| **🗓️ Timeline or grid** | Group by day, month, year or place, jump through years with the date scrubber, and resize tiles with Ctrl + scroll. |
| **📱 Phone formats, no extras** | iPhone HEIC photos and 4K HEVC video are decoded inside the app. Other formats (ProRes, MKV, AVI, WMV) fall back to a bundled mpv player. |
| **🗺️ Places** | Photos with GPS data appear on a map and a 3D globe. |
| **🔎 Search** | Fuzzy search across everything on the drive. |
| **⭐ Favourites and Trash** | Kept per drive. Trash removes a tile the moment you click, and counts, selection and the viewer follow along. |
| **🔄 Stays in sync** | DiskFrame watches the open drive, so files added, moved or deleted outside the app show up without a rescan. |
| **🎬 A viewer that feels native** | Photos and videos open from their tile as a shared-element transition, and close back into it. |

## Fast on big drives

Measured on a 40,000-file test drive on a Ryzen 7 laptop, before and after a profiling pass:

| | Before | Now |
|---|---:|---:|
| Open a drive to the first thumbnail | 6.9 s | **0.46 s** |
| Scroll input response (median) | 188 ms | **67 ms** |
| Longest main-thread stall while scrolling | 8.1 s | **87 ms** |

How it got there:
- thumbnails for the visible screen are scheduled first, and stale screens are dropped;
- catalogue reads, HEIC decoding and ffmpeg all run on worker threads;
- file-watcher events caused by DiskFrame's own reads are ignored.

## How it's built

- **Electron 39**, **React 19** and **TypeScript**, built with electron-vite. The gallery grid is virtualised with react-virtuoso.
- **SQLite** (better-sqlite3) holds the catalogue, keyed by volume and path. Reads are served from a library worker, so a drive letter that changes never mixes up two drives.
- **Thumbnails**:
  - **sharp** for photos;
  - **libheif** (WebAssembly) for HEIC, on its own worker;
  - **FFmpeg** for video frames, started from a worker thread.

  The thumbnail, transcode and HEIC caches each have a size budget.
- **Playback** uses a bundled **mpv** with hardware decoding. Chromium's own player, served by a byte-range `media:` protocol, takes over in safe mode or if mpv fails.
- An optional **Rust** module (napi-rs) reads the NTFS Master File Table directly, for very fast scans when DiskFrame runs as administrator.
- **Leaflet** and **react-globe.gl** for the places map and globe. EXIF is read with exifr.

## Status

**v1.8.0 is out.** What changed and what is still known to be limited: [1.8.0 notes](docs/RELEASE_NOTES_1.8.0.md), [1.7.1 notes](docs/RELEASE_NOTES_1.7.1.md), [1.7.0 notes](docs/RELEASE_NOTES_1.7.0.md), [1.6.1 notes](docs/RELEASE_NOTES_1.6.1.md), [1.6.0 notes](docs/RELEASE_NOTES_1.6.0.md), [1.5.0 notes](docs/RELEASE_NOTES_1.5.0.md), [1.4.1 notes](docs/RELEASE_NOTES_1.4.1.md), [1.4.0 notes](docs/RELEASE_NOTES_1.4.0.md), [1.3.0 notes](docs/RELEASE_NOTES_1.3.0.md), [1.1.0 notes](docs/RELEASE_NOTES_1.1.0.md), [1.0.1 notes](docs/RELEASE_NOTES_1.0.1.md), [1.0.0 notes](docs/RELEASE_NOTES_1.0.0.md) and the [engineering audit](docs/V1_AUDIT.md). Ideas and bug reports are welcome: [open an issue](https://github.com/NSBforever/DiskFrame-releases/issues).

Third-party licences, including mpv (GPLv2+), are listed in [NOTICE](NOTICE).

## Made by

**Sai Baba Nagi Reddy (NSB)**: [LinkedIn](https://www.linkedin.com/in/sai-baba-nagi-reddy-02257836a/) · [Instagram](https://www.instagram.com/nsbforever_7/) · [GitHub](https://github.com/NSBforever)

<p align="center"><sub>Also by me: <a href="https://github.com/NSBforever/stashley-showcase"><b>Stashley</b></a>, a bookmark library that sorts itself.</sub></p>

<details>
<summary>Build from source</summary>

```bash
npm install
npm run dev        # run in development
npm run build:win  # Windows installer (needs resources\bin\win\mpv.exe, see below)
```

better-sqlite3 ships a prebuilt Node-API binary, but `npm ci` still tries to compile it and fails without Visual Studio Build Tools. Without them, install with `npm ci --ignore-scripts`, then `node node_modules/esbuild/install.js`. Electron downloads itself on first run.

mpv.exe is about 117 MB and not in git; 1.0 ships mpv v0.41.0 from [mpv.io](https://mpv.io/installation/). ffmpeg.exe and ffprobe.exe are not in git either: take them from `ffmpeg-9.1-essentials_build.zip` in the [9.1 release of GyanD/codexffmpeg](https://github.com/GyanD/codexffmpeg/releases/tag/9.1), put them in `resources/bin/win`, and check them with `sha256sum --check scripts/ffmpeg.sha256`. An unpackaged run without them uses ffmpeg from PATH. `scripts/verify-pack.cjs` fails the build if mpv, ffmpeg, ffprobe, better-sqlite3 or sharp is missing from the package. Checks: `npm test`, `npm run typecheck`. Every push runs them in GitHub Actions (`.github/workflows/ci.yml`); pushing a version tag builds a draft release (`release.yml`). How a release is cut, and what it must contain for installed copies to update, is in [docs/RELEASING.md](docs/RELEASING.md).

</details>
