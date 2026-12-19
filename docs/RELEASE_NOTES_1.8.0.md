## DiskFrame 1.8.0

### Events and the Map know where you were
- **Real place names.** Events are named after the town they happened in, from a place list that ships with DiskFrame and works offline (GeoNames). "Unnamed place" is gone.
- **Videos count too.** Location saved in videos is read, so trips filmed on a phone show up on the Map and in Events.
- **One map, one answer.** Events and the Map use the same locations, and a map panel lists exactly the photos in that spot.
- **Fix a wrong location.** Move or remove a place's location, and undo it per file. Only DiskFrame's catalogue changes: your files are never edited, and a rescan keeps your corrections.
- **Show everything** after **Show on map** from an event now shows the whole library again, instead of staying zoomed on the event.
- The globe no longer uses more graphics memory each time you open it.

### Safer with your files
- **Copy and move only go where you chose.** The destination must be a drive, or a folder you picked in the copy dialog. DiskFrame refuses Windows, Program Files, ProgramData, AppData and its own data folder, including through shortcuts, drive letters made with `subst`, and network drives that point back at this PC.
- **No half-copied files.** A copy to another drive is written under a temporary name and only gets its real name once complete. If a copy is interrupted (the drive is unplugged, or DiskFrame closes), the unfinished file is removed the next time DiskFrame starts or the drive is plugged back in.
- **Playback only opens your library.** DiskFrame plays only files it has indexed, and a playlist disguised as a video can no longer make the player fetch anything from the internet.
- **Up-to-date video tools.** ffmpeg 9.1 is bundled and checked against its published checksum on every build. Electron 45.7.

### Disk usage and Duplicates
- **Disk usage opens your last scan straight away**, with a progress ring while a scan is running and nothing is ready to draw yet.
- **Duplicates marks copies an app or project needs.** A copy inside Windows, Program Files, ProgramData, AppData or a code project is labelled as probably needed where it is. Nothing is selected or removed because of it.

### Known limits
- A folder on a network share of this PC's system drive is refused as a copy destination even when it is safe, because DiskFrame cannot check where it leads.
- The first time Disk usage opens a very large drive's saved scan, the window can still pause briefly.

Nothing else changes: your library, thumbnails, favourites, collections, location corrections and settings are kept.

### Updating
- **From 1.1.0 or later:** DiskFrame offers this update by itself.
- **From 1.0.0 or 1.0.1:** download `diskframe-1.8.0-setup.exe` below and run it once; your library and settings are kept, and later versions arrive automatically.

Windows 10/11, 64-bit. The installer is not code-signed yet, so Windows SmartScreen may show "Windows protected your PC" the first time: choose **More info → Run anyway**.
