import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  isSafeLocalPath,
  normalizeDrive,
  safePathList,
  safePathRefs,
  isUsableCaptureDate,
  isMassRemoval,
  isSameFileVersion,
  isIndexableMedia,
  canHaveThumbnail,
  isGeneratedAsset,
  isIndexableUserMedia,
  isAllowedMpvCommand,
  isAppCachePath
} from './validation.ts'

// Security finding E-1: mpv's JSON IPC also accepts `run`, `subprocess`,
// `loadfile <url>`, `load-script` and more. The renderer may only drive playback.
test('isAllowedMpvCommand admits exactly what the viewer and overlay send', () => {
  const ok: [string, unknown[]][] = [
    ['seek', [12.5, 'absolute']],
    ['seek', [0, 'absolute']],
    ['cycle', ['sub']],
    ['set_property', ['pause', true]],
    ['set_property', ['mute', false]],
    ['set_property', ['volume', 37]],
    ['set_property', ['speed', 1.5]],
    ['set_property', ['aid', 2]],
    ['set_property', ['sid', 1]],
    ['set_property', ['sid', 'no']],
    ['set_property', ['sub-back-color', '#000000CC']],
    ['set_property', ['sub-color', '#FFFF00']],
    ['add', ['sub-scale', 0.1]],
    ['add', ['sub-scale', -0.1]],
    ['frame-step', []],
    ['frame-back-step', []]
  ]
  for (const [c, a] of ok) assert.ok(isAllowedMpvCommand(c, a), `${c} ${JSON.stringify(a)}`)
})

// The allowlist once missed the viewer's frame-step keys. Read every mpv call
// the viewer and overlay make and require the allowlist to know each command
// and property, so a new control cannot be silently refused.
test('every mpv command and property the UI sends is on the allowlist', () => {
  const src = ['src/renderer/src/components/media-viewer/ImageLoader.tsx', 'resources/overlay/controls.html']
    .map((f) => readFileSync(join(process.cwd(), f), 'utf8'))
    .join('\n')
  const calls = [...src.matchAll(/\b(?:mpv|cmd|sendMpvCommand)\(([^,()]+),\s*(\[[^\]]*\])?/g)]
  const commands = new Set(calls.flatMap((m) => [...m[1].matchAll(/'([a-z_-]+)'/g)].map((x) => x[1])))
  const props = new Set([...src.matchAll(/'set_property',\s*\[\s*'([a-z-]+)'/g)].map((m) => m[1]))
  assert.ok(commands.size >= 5 && props.size >= 6, `parser found ${[...commands]} / ${[...props]}`)
  const probes: unknown[][] = [[], ['sub'], [0, 'absolute'], ['pause', true], ['sub-scale', 0.1]]
  for (const c of commands) assert.ok(probes.some((a) => isAllowedMpvCommand(c, a)), `command ${c}`)
  const values: unknown[] = [true, 1, '#FFFFFF', 'no']
  for (const p of props) assert.ok(values.some((v) => isAllowedMpvCommand('set_property', [p, v])), `property ${p}`)
})

test('isAllowedMpvCommand refuses anything that can run code, load or reconfigure', () => {
  const bad: [unknown, unknown][] = [
    ['run', ['cmd.exe', '/c', 'calc']],
    ['subprocess', [{ args: ['calc'] }]],
    ['loadfile', ['http://example.invalid/x.m3u8']],
    ['load-script', ['C:\\x.lua']],
    ['script-message', ['x']],
    ['quit', []],
    ['set_property', ['input-ipc-server', '\\\\.\\pipe\\x']],
    ['set_property', ['stream-open-filename', 'http://x']],
    ['set_property', ['pause', 'yes']],
    ['set_property', ['volume', Infinity]],
    ['set_property', ['volume', 1e6]],
    ['set_property', ['speed', -1]],
    ['set_property', ['sid', 'http://x']],
    ['set_property', ['pause', true, 'extra']],
    ['seek', ['10', 'absolute']],
    ['seek', [10, 'absolute+exact', 'x']],
    ['cycle', ['input-ipc-server']],
    ['set_property', ['sub-color', 'red; run calc']],
    ['add', ['volume-max', 1000]],
    ['add', ['sub-scale', 50]],
    ['frame-step', [1]],
    [undefined, undefined],
    ['seek', 'not-an-array']
  ]
  for (const [c, a] of bad) assert.ok(!isAllowedMpvCommand(c, a), `${String(c)} ${JSON.stringify(a)}`)
})

test('isSafeLocalPath accepts absolute local paths', () => {
  assert.ok(isSafeLocalPath('C:\\Users\\me\\photo.jpg'))
  assert.ok(isSafeLocalPath('D:/media/clip.mov'))
})

test('isSafeLocalPath rejects what must never reach the filesystem', () => {
  assert.ok(!isSafeLocalPath('\\\\server\\share\\secret.jpg'), 'UNC share')
  assert.ok(!isSafeLocalPath('../../etc/passwd'), 'relative traversal')
  assert.ok(!isSafeLocalPath('C:\\ok.jpg\0.png'), 'null byte')
  assert.ok(!isSafeLocalPath(''), 'empty')
  assert.ok(!isSafeLocalPath(null), 'null')
  assert.ok(!isSafeLocalPath(42), 'non-string')
  assert.ok(!isSafeLocalPath('C:' + 'a'.repeat(5000)), 'absurd length')
})

test('normalizeDrive reduces any drive-ish input to a bare letter', () => {
  assert.equal(normalizeDrive('c:'), 'C:')
  assert.equal(normalizeDrive('D:\\'), 'D:')
  assert.equal(normalizeDrive('E:\\photos\\2024'), 'E:')
  assert.equal(normalizeDrive('  f:  '), 'F:')
})

test('normalizeDrive rejects anything that is not a drive letter', () => {
  assert.equal(normalizeDrive('\\\\server\\share'), null)
  assert.equal(normalizeDrive('../..'), null)
  assert.equal(normalizeDrive(''), null)
  assert.equal(normalizeDrive(undefined), null)
  assert.equal(normalizeDrive({ toString: () => 'C:' }), null, 'non-string object')
})

test('safePathList filters and caps', () => {
  assert.deepEqual(safePathList(['C:\\a.jpg', '../b.jpg', null, 'D:/c.png']), [
    'C:\\a.jpg',
    'D:/c.png'
  ])
  assert.deepEqual(safePathList('not an array'), [])
  assert.equal(safePathList(Array(500).fill('C:\\a.jpg'), 200).length, 200)
})

// A single-file action sends { path, volumeId } so trash/restore/permanent-
// delete act on exactly the row the user meant, even if another volume has a
// row at the same path; a batch action built from a selection of paths alone
// still sends bare strings, and both must survive in one call.
test('safePathRefs accepts bare paths and volume-scoped refs together', () => {
  const refs = safePathRefs([
    'C:\\a.jpg',
    { path: 'D:\\b.jpg', volumeId: 'VOL-1' },
    { path: 'E:\\c.jpg', volumeId: null },
    { path: 'F:\\legacy.jpg' }
  ])
  assert.deepEqual(refs, [
    'C:\\a.jpg',
    { path: 'D:\\b.jpg', volumeId: 'VOL-1' },
    { path: 'E:\\c.jpg', volumeId: null },
    { path: 'F:\\legacy.jpg', volumeId: undefined }
  ])
})

test('safePathRefs drops unsafe paths in either shape, and non-array input', () => {
  assert.deepEqual(
    safePathRefs(['../etc/passwd', { path: '\\\\server\\share\\x.jpg', volumeId: 'V' }, { path: 'C:\\ok.jpg' }]),
    [{ path: 'C:\\ok.jpg', volumeId: undefined }]
  )
  assert.deepEqual(safePathRefs('not an array'), [])
  assert.deepEqual(safePathRefs([{ volumeId: 'V' }, 42, null]), [])
})

test('safePathRefs caps like safePathList', () => {
  assert.equal(safePathRefs(Array(500).fill('C:\\a.jpg'), 200).length, 200)
})

// Regression: files with no readable capture date were being stamped with
// new Date(), which filed 24k files under the current month.
test('isUsableCaptureDate accepts a real capture date', () => {
  assert.ok(isUsableCaptureDate(new Date('2019-07-04T11:30:00Z')))
  assert.ok(isUsableCaptureDate(new Date('1999-12-31T23:59:59Z')))
})

test('isUsableCaptureDate rejects fabricated and degenerate dates', () => {
  assert.ok(!isUsableCaptureDate(null), 'missing')
  assert.ok(!isUsableCaptureDate(undefined), 'undefined')
  assert.ok(!isUsableCaptureDate(new Date('not a date')), 'unparseable')
  assert.ok(!isUsableCaptureDate(new Date(0)), 'unix epoch')
  assert.ok(!isUsableCaptureDate(new Date('1970-01-01T00:00:00Z')), '1970')
  assert.ok(!isUsableCaptureDate(new Date(Date.now() + 7 * 86400000)), 'future')
})

test('isUsableCaptureDate tolerates small clock skew around now', () => {
  assert.ok(isUsableCaptureDate(new Date(Date.now() - 60000)), 'a minute ago')
  assert.ok(isUsableCaptureDate(new Date(Date.now() + 3600000)), 'an hour ahead')
})

// Regression: an unplugged or swapped drive made every stat fail, so the sync
// reported the whole index as removed and deleted it.
test('isMassRemoval flags a whole-volume disappearance', () => {
  assert.ok(isMassRemoval(40803, 40803), 'entire drive vanished')
  assert.ok(isMassRemoval(30000, 40803), 'most of the drive vanished')
})

test('isMassRemoval allows genuine deletions through', () => {
  assert.ok(!isMassRemoval(1, 40803), 'one file deleted')
  assert.ok(!isMassRemoval(500, 40803), 'a folder deleted')
  assert.ok(!isMassRemoval(100, 120), 'small index, under the absolute floor')
  assert.ok(!isMassRemoval(0, 40803), 'nothing removed')
})

test('isIndexableMedia accepts the formats the app is for', () => {
  assert.ok(isIndexableMedia('E:\\trip\\IMG_4614.MOV'), 'uppercase video')
  assert.ok(isIndexableMedia('C:\\Users\\me\\Pictures\\a.jpg'))
  assert.ok(isIndexableMedia('C:\\x\\b.HEIC'))
  assert.ok(isIndexableMedia('C:\\x\\notes.pdf'))
})

// Regression: the watcher indexed whatever changed on disk, so ordinary
// desktop activity filed source files, databases and browser state into a
// media index - and then spawned ffmpeg on each of them.
test('isIndexableMedia rejects the junk that polluted the index', () => {
  assert.ok(!isIndexableMedia('C:\\Users\\me\\diskframe\\src\\main\\index.ts'), 'source file')
  assert.ok(!isIndexableMedia('C:\\Users\\me\\AppData\\Roaming\\diskframe\\diskframe.db'), 'the app database')
  assert.ok(!isIndexableMedia('C:\\Users\\me\\AppData\\Local\\Brave\\User Data\\Local State'), 'no extension')
  assert.ok(!isIndexableMedia('C:\\x\\settings.dat'))
  assert.ok(!isIndexableMedia('C:\\x\\cache-break-state.json'))
  assert.ok(!isIndexableMedia('C:\\x\\HxStore.hxd'))
  assert.ok(!isIndexableMedia('C:\\x\\a.customDestinations-ms'))
})

test('isIndexableMedia does not mistake a dotfile for an extension', () => {
  assert.ok(!isIndexableMedia('C:\\Users\\me\\.gitignore'))
  assert.ok(!isIndexableMedia('C:\\Users\\me\\.jpg'), 'dotfile that looks like an extension')
})

test('isIndexableMedia is not fooled by dots in directory names', () => {
  assert.ok(isIndexableMedia('C:\\my.photos.2024\\shot.jpg'))
  assert.ok(!isIndexableMedia('C:\\my.photos.2024\\README'))
})

test('canHaveThumbnail excludes documents that reach the index legitimately', () => {
  assert.ok(canHaveThumbnail('C:\\x\\a.jpg'))
  assert.ok(canHaveThumbnail('C:\\x\\a.mov'))
  assert.ok(!canHaveThumbnail('C:\\x\\a.pdf'), 'indexed, but no thumbnail pipeline')
  assert.ok(!canHaveThumbnail('C:\\x\\a.txt'))
})

// Regression: the app's own generated thumbnails were indexed as photos, so
// every video and photo appeared a second time as a tile of its own thumbnail.
// Measured on a real library: 25,974 such rows, 25,873 of them exactly some
// other row's `thumb`.
test('isGeneratedAsset catches the app own output', () => {
  assert.ok(isGeneratedAsset('C:\\Users\\me\\AppData\\Roaming\\diskframe\\thumbs\\a257529c.jpg'))
  assert.ok(isGeneratedAsset('C:\\Users\\me\\AppData\\Roaming\\diskframe\\heic_cache\\x.jpg'))
  assert.ok(isGeneratedAsset('C:\\Users\\me\\AppData\\Roaming\\diskframe\\transcoded\\x.mp4'))
  assert.ok(isGeneratedAsset('C:\\Users\\me\\AppData\\Local\\DiskFrame-Diagnostics\\thumbs\\x.jpg'))
  assert.ok(isGeneratedAsset('C:\\Temp\\df_raw_1c5d198e_1789.png'), 'temp extraction frame')
  assert.ok(isGeneratedAsset('C:\\proj\\node_modules\\pkg\\demo.jpg'))
})

test('isGeneratedAsset handles forward slashes too', () => {
  assert.ok(isGeneratedAsset('C:/Users/me/AppData/Roaming/diskframe/thumbs/a.jpg'))
})

// The vault holds real user media the app relocated. Those rows are genuine.
test('isGeneratedAsset does not touch the vault or real media', () => {
  assert.ok(!isGeneratedAsset('C:\\Users\\me\\AppData\\Roaming\\diskframe\\vault\\abc.jpg'), 'vault is real media')
  assert.ok(!isGeneratedAsset('C:\\Users\\me\\Pictures\\thumbs of my trip\\a.jpg'), 'user folder merely named thumbs')
  assert.ok(!isGeneratedAsset('E:\\Camera Roll\\IMG_1131.mov'))
  assert.ok(!isGeneratedAsset(''))
})

test('isIndexableUserMedia combines both rules', () => {
  assert.ok(isIndexableUserMedia('E:\\trip\\IMG_1131.mov'))
  assert.ok(!isIndexableUserMedia('C:\\x\\AppData\\Roaming\\diskframe\\thumbs\\a.jpg'), 'generated')
  assert.ok(!isIndexableUserMedia('C:\\x\\notes.ts'), 'not media at all')
})

test('isGeneratedAsset excludes the app own build output', () => {
  assert.ok(isGeneratedAsset('C:\\Users\\me\\diskframe\\out\\renderer\\assets\\earth-dark.jpg'))
  assert.ok(isGeneratedAsset('C:\\Users\\me\\diskframe\\dist\\win-unpacked\\x.png'))
  assert.ok(!isGeneratedAsset('C:\\Users\\me\\Pictures\\out\\holiday.jpg'), 'a user folder named out')
})

test('a read is not a change: same size and mtime means the same file version', () => {
  // Windows updates last-access time when a file is read, and the watcher is
  // told. Generating a thumbnail therefore came back as a "change" that
  // deleted that thumbnail, regenerated it and overwrote the capture date.
  const row = { size: 2_000_000, mtime: 1_700_000_000_123 }
  assert.ok(isSameFileVersion(row, { size: 2_000_000, mtimeMs: 1_700_000_000_123.4 }))
  assert.ok(!isSameFileVersion(row, { size: 2_000_001, mtimeMs: 1_700_000_000_123 }), 'size changed')
  assert.ok(!isSameFileVersion(row, { size: 2_000_000, mtimeMs: 1_700_000_005_000 }), 'rewritten')
  assert.ok(!isSameFileVersion({ size: 2_000_000, mtime: null }, { size: 2_000_000, mtimeMs: 1 }), 'never recorded')
})

test('macOS AppleDouble sidecars are never indexed; the real file beside them is', () => {
  assert.ok(isGeneratedAsset('G:\\NSB Phone 2025\\._IMG_0167.MOV'))
  assert.ok(!isIndexableUserMedia('G:\\NSB Phone 2025\\._IMG_0167.MOV'))
  assert.ok(isIndexableUserMedia('G:\\NSB Phone 2025\\IMG_0167.MOV'))
  // Only the '._' prefix: other names starting with a dot or underscore stay.
  assert.ok(isIndexableUserMedia('G:\\Trips\\_IMG_0001.JPG'))
  // Real media is not a sidecar for having '._' elsewhere in its path.
  assert.ok(isIndexableUserMedia('G:\\Pondy\\IMG_1204.mov'), 'lower-case .mov')
  assert.ok(isIndexableUserMedia('G:\\Pondy\\IMG_1204._edit.mov'), "'._' inside the name")
  assert.ok(isIndexableUserMedia('G:\\._old copies\\IMG_1204.MOV'), "a folder starting with '._'")
})

// Audit 2026-12, C-3: a ".." segment walked out of userData past the media
// protocol's prefix check and served any file.
test('isSafeLocalPath rejects ".." segments in either separator', () => {
  assert.ok(
    !isSafeLocalPath('C:\\Users\\me\\AppData\\Roaming\\diskframe\\..\\..\\Documents\\a.txt')
  )
  assert.ok(!isSafeLocalPath('C:/a/../b.jpg'))
  assert.ok(!isSafeLocalPath('C:\\a\\..'))
  assert.ok(isSafeLocalPath('C:\\a..b\\c..jpg'), 'dots inside a name are fine')
  assert.ok(isSafeLocalPath('C:\\a\\.\\b.jpg'), 'a single dot does not leave the folder')
})

test('isAppCachePath admits only the cache folders under userData', () => {
  const ud = 'C:\\Users\\me\\AppData\\Roaming\\diskframe'
  assert.ok(isAppCachePath(ud + '\\thumbs\\ab.jpg', ud))
  assert.ok(
    isAppCachePath('c:/users/me/appdata/roaming/DISKFRAME/covers/x.jpg', ud),
    'case and slashes'
  )
  assert.ok(isAppCachePath(ud + '\\heic_cache\\h.jpg', ud + '\\'))
  assert.ok(isAppCachePath(ud + '\\transcoded\\t.mp4', ud))
  assert.ok(!isAppCachePath(ud + '\\diskframe.db', ud), 'the catalogue')
  assert.ok(!isAppCachePath(ud + '\\backups\\diskframe-x.db', ud), 'backups')
  assert.ok(!isAppCachePath(ud + '\\google-calendar.bin', ud), 'the Calendar sign-in')
  assert.ok(
    !isAppCachePath(ud + '\\thumbs\\..\\diskframe.db', ud),
    'traversal out of a cache folder'
  )
  assert.ok(!isAppCachePath(ud + '\\thumbs-old\\x.jpg', ud), 'a sibling sharing the prefix')
  assert.ok(!isAppCachePath(ud + '\\thumbs', ud), 'the folder itself')
  assert.ok(!isAppCachePath('D:\\thumbs\\x.jpg', ud))
})
