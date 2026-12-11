## DiskFrame 1.7.1

### Duplicates and Disk usage keep working in the background
- **Leaving the page no longer stops a search.** Start Duplicates or Disk usage, go back to your photos, and the scan carries on. Come back at any time to see how far it got, or the result.
- **Results are kept.** The last result for each drive shows as soon as you open the page, also after you restart DiskFrame. There is no need to scan again each time.
- **Refreshed when DiskFrame starts.** Shortly after the app opens, each connected drive you have scanned before is checked again in the background, Duplicates first, then Disk usage. The last result stays on screen while it runs, and **Cancel** stops it. Drives you have never scanned, and drives that are not plugged in, are left alone.
- Disk usage still only reads folder listings and file sizes. Its saved result is kept in DiskFrame's own data folder, never on the drive.

### Known limits
- The first time you open Disk usage after starting DiskFrame, the window can pause for about a second while a large drive's saved result loads.
- If a background refresh of Duplicates finishes while you are choosing copies, your choices go back to the default (oldest copy kept). Nothing is moved to Trash until you press **Move to Trash**.
- Disk usage on a drive that cannot be read (for example one that was unplugged) shows an empty map instead of saying the drive cannot be read.

Nothing else changes: your library, thumbnails, favourites, collections and settings are kept.

### Updating
- **From 1.1.0 or later:** DiskFrame offers this update by itself.
- **From 1.0.0 or 1.0.1:** download `diskframe-1.7.1-setup.exe` below and run it once; your library and settings are kept, and later versions arrive automatically.

Windows 10/11, 64-bit. The installer is not code-signed yet, so Windows SmartScreen may show "Windows protected your PC" the first time: choose **More info → Run anyway**.
