import { app } from 'electron'
import * as fs from 'fs'
import { join } from 'path'

/**
 * ffmpeg and ffprobe: the one place they are found.
 *
 * Both parse untrusted files from every drive (scan metadata, thumbnails,
 * playback), so the app ships a current, pinned build in resources/bin/win
 * rather than what ffmpeg-static and ffprobe-static carried (ffprobe 4.0.2
 * from 2018). The exact files are fixed by scripts/ffmpeg.sha256; CI fetches
 * and checks them, and scripts/verify-pack.cjs refuses a package without them.
 * Like mpv, they are not in git: see README for a local build.
 *
 * A packaged app uses only its own copies. An unpackaged run falls back to
 * whatever is on PATH so a checkout without the binaries still starts.
 */
function tool(name: 'ffmpeg' | 'ffprobe'): string {
  const root = app.getAppPath()
  const base = app.isPackaged ? root.replace('app.asar', 'app.asar.unpacked') : root
  const bundled = join(base, 'resources', 'bin', 'win', `${name}.exe`)
  return app.isPackaged || fs.existsSync(bundled) ? bundled : name
}

export const ffmpegExe = tool('ffmpeg')
export const ffprobeExe = tool('ffprobe')
