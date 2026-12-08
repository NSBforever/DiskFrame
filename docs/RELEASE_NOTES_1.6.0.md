## DiskFrame 1.6.0

### Music and voice recordings
- **MP3, M4A, FLAC, WAV, AAC, OGG, Opus and WMA files now appear in your library**, next to your photos and videos, filed by date like everything else.
- **Cover art becomes the tile.** A song with embedded artwork shows it; one without shows a music tile with its type, never a "no preview" warning.
- **Play them in the viewer** with the title, artist, album and year. Formats DiskFrame cannot play (WMA) say so plainly and point you to **Show in Folder**.

### Deleting files: Recycle Bin or permanent
- **Settings → Deleting files** decides what **Empty Trash** and **Delete Forever** do. **Move to Recycle Bin** is the default and works as before; **Delete permanently** also works on USB sticks, SD cards and network shares, which have no Recycle Bin.
- The automatic 30-day clean-up of DiskFrame Trash never deletes permanently, whatever you choose.
- Every confirmation now says what will really happen. Earlier wording said trashed files were "permanently deleted after 30 days"; they go to the Recycle Bin.

### Copying and moving
- **A new progress window** shows how many files are done, the current file and the real speed, and stays open to tell you how it ended: completed, stopped, or which files failed and why.
- **Pause and Resume.** Pause takes effect between files, so a file is never left half-written.
- **Nothing is overwritten.** When a name is taken the copy is saved as "name (1)", and DiskFrame now tells you, rather than leaving a renamed copy looking missing.
- A move between drives that cannot remove the original afterwards now removes the copy, so a file never ends up in both places.

### Drives
- **Safely eject a USB drive** from its card. DiskFrame lets go of the drive first, then asks Windows; if Windows refuses, the reason is shown. An ejected drive leaves the page with a short "you can unplug it" message.
- **All Drives** sits on its own strip under your drives.

### Gallery
- **Sort by size**, largest or smallest first, next to Grouping and View order.
- Changing Day/Month/Year, order or sort **keeps your place** instead of jumping to the top.
- Toolbar menus stay open while the gallery scrolls behind them.
- Tiles no longer go blank for a moment while the library is changing.

### Fixes
- **iPhone videos are dated by when they were recorded**, not when they were copied to the PC. Videos that seemed "skipped" were filed under the transfer day; they now sit with the photos taken beside them. Corrected dates appear when you press the gallery's **Refresh** button.
- **Deleting from the viewer:** the question now shows on top of a playing video, Escape closes only the question, and the arrow keys can no longer change which file Confirm deletes.
- The **Select** button on each day is no longer covered by the date scrubber.
- Reloading the window while a transfer is paused now stops that transfer cleanly and says so, instead of leaving it waiting until you quit.

### Update History and What's New
- **Settings → Updates → Update History** lists each DiskFrame release, newest first, with its notes, and marks the one you have installed. It reads DiskFrame's public release list from GitHub, as the updater already does, and keeps a copy so it still opens offline.
- **What's New, once.** After DiskFrame updates itself, the first start shows what the new version brings. A fresh install never shows it.

### Privacy
- **This release sends no usage data and no crash reports**, and never asks to. Settings → Privacy says so.

### Security
- **Updates are signed.** From this version on, DiskFrame installs an update only if it carries a valid DiskFrame signature for that exact installer and version; anything else is deleted unopened.
- DiskFrame now runs on **Electron 45**, with the page sandboxed and a strict content security policy, and every known advisory in its runtime dependencies cleared.
- Removed an unused, unreachable "hide files" feature that could have been misused to move files.

### Known limitations
- **PDF files show a blank page in the viewer.** Use **Show in Folder** to open them in another app.
- WMA, and any other audio DiskFrame cannot decode, does not play inside DiskFrame.
- Dates corrected in the background wait behind the gallery's **Refresh** button, so the grid never re-sorts while you are looking at it.

### Updating
- **From 1.1.0 or later:** DiskFrame offers this update by itself. Your library, thumbnails, favourites, collections and settings are kept. The first time each drive is opened, DiskFrame looks through it once more to pick up your music; after that it behaves as before.
- **From 1.0.0 or 1.0.1:** download `diskframe-1.6.0-setup.exe` below and run it once; your library and settings are kept, and later versions arrive automatically.
- **Where updates come from:** from this version on, DiskFrame updates from [NSBforever/DiskFrame-releases](https://github.com/NSBforever/DiskFrame-releases), which holds the installers. Nothing to do on your side. Settings → Updates → Update History starts at 1.6.0.

Windows 10/11, 64-bit. The installer is not code-signed yet, so Windows SmartScreen may show "Windows protected your PC" the first time: choose **More info → Run anyway**.
