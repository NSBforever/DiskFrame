import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'

// The renderer shows untrusted media (photos, videos, file names) all day. If
// a decoder bug or an injected script ever runs in it, these settings decide
// whether it gets the user's files. They are easy to loosen "just to make one
// thing work", so they are pinned here.
const root = join(import.meta.dirname, '..', '..')
const read = (p: string): string => readFileSync(join(root, p), 'utf8')

function csp(): Map<string, string[]> {
  const html = read('src/renderer/index.html')
  const content = /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/.exec(html)?.[1]
  assert.ok(content, 'index.html has a CSP meta tag')
  return new Map(
    content
      .split(';')
      .map((d) => d.trim().split(/\s+/))
      .filter((p) => p[0])
      .map(([name, ...values]) => [name, values])
  )
}

test('CSP: no eval and no unhashed inline script', () => {
  const script = csp().get('script-src') ?? []
  assert.ok(!script.includes("'unsafe-eval'"))
  assert.ok(!script.includes("'unsafe-inline'"))
})

test('CSP: the one inline script is allowed by its exact hash', () => {
  const html = read('src/renderer/index.html')
  const inline = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1])
  const allowed = (csp().get('script-src') ?? []).filter((v) => v.startsWith("'sha256-"))
  for (const body of inline) {
    // The browser hashes the script as parsed: HTML turns CRLF into LF, so a
    // Windows checkout and CI's LF checkout must give the same hash.
    const parsed = body.replace(/\r\n?/g, '\n')
    const h = `'sha256-${createHash('sha256').update(parsed, 'utf8').digest('base64')}'`
    assert.ok(allowed.includes(h), `inline script changed: update its hash in the CSP to ${h}`)
  }
})

test('CSP: the page cannot read files or reach the internet on its own', () => {
  const p = csp()
  for (const d of ['default-src', 'connect-src']) {
    const v = p.get(d) ?? []
    assert.ok(!v.includes('https:') && !v.includes('http:') && !v.includes('file:') && !v.includes('*'), `${d}: ${v.join(' ')}`)
  }
  assert.deepEqual(p.get('object-src'), ["'none'"])
})

test('both windows are sandboxed with web security on', () => {
  for (const f of ['src/main/index.ts', 'src/main/mpvManager.ts']) {
    const src = read(f)
    assert.ok(!/sandbox:\s*false/.test(src), `${f}: sandbox off`)
    assert.ok(/sandbox:\s*true/.test(src), `${f}: sandbox not set`)
    assert.ok(!/webSecurity:\s*false/.test(src), `${f}: web security off`)
    assert.ok(!/nodeIntegration:\s*true/.test(src), `${f}: node integration on`)
  }
})

test('no IPC returns the vault PIN or moves files into the hidden vault', () => {
  const src = read('src/main/index.ts')
  for (const ch of ['get-pin', 'set-pin', 'verify-pin', 'hide-files', 'unhide-file']) {
    assert.ok(!src.includes(`'${ch}'`), `${ch} is back: it had no UI, moved user files and returned the PIN in plain text`)
  }
})

test('the preload exposes only the named API, nothing generic', () => {
  const src = read('src/preload/index.ts')
  assert.ok(!src.includes('@electron-toolkit/preload'), 'raw ipcRenderer bridge is back')
  const exposed = [...src.matchAll(/exposeInMainWorld\('([^']+)'/g)].map((m) => m[1])
  assert.deepEqual(exposed, ['api'])
})

// Audit 2026-12, C-3 and C-2: what a compromised page can reach through the
// media protocol and the transfer calls.
test('the media protocol serves the cache folders and indexed rows only', () => {
  const src = read('src/main/index.ts')
  const handler = src.slice(
    src.indexOf("protocol.handle('media'"),
    src.indexOf('return fileResponse(filePath, request.headers')
  )
  assert.ok(
    handler.includes('isAppCachePath(filePath'),
    'cache exemption narrowed to the cache folders'
  )
  assert.ok(
    !/startsWith\(app\.getPath\('userData'\)/.test(handler),
    'blanket userData exemption is back'
  )
  assert.ok(
    /isIndexedPath\(filePath, volume\)/.test(handler) &&
      handler.includes('hasIndexedRow(filePath)'),
    'index check missing'
  )
  assert.ok(
    handler.includes('hasLinkBelow(filePath, userData)'),
    'cache folders must not follow links'
  )
  assert.ok(
    /if \(await leadsIntoProtected\(filePath, sensitiveRoots\(userData\)\)\)/.test(handler),
    'indexed links and subst letters must not lead into protected folders'
  )
})

test('transfers take only indexed media as sources', () => {
  const src = read('src/main/index.ts')
  const fn = src.slice(
    src.indexOf('async function transferFiles'),
    src.indexOf("ipcMain.handle('fs-copy-paste'")
  )
  assert.ok(
    /requested\.filter\(\(p\) => hasMediaExtension\(p\) && hasIndexedRow\(p\)\)/.test(fn),
    'transfer source guard missing'
  )
  assert.ok(
    /const dest = await checkDestination\(/.test(fn) && fn.includes('const destRoot = dest.dir'),
    'transfer destination guard missing'
  )
  const pick = src.slice(
    src.indexOf("ipcMain.handle('pick-folder'"),
    src.indexOf("ipcMain.handle('index-folder'")
  )
  assert.ok(
    pick.includes('await approveFolder(res.filePaths[0])'),
    'picked folders must be recorded as approved'
  )
  // A copy cut off mid-file must not leave a truncated file under the real name.
  // Behaviour is covered in partFiles.test.ts; this pins that transfers use it.
  assert.equal(
    (src.match(/copyToFreeName\(real, destRoot, parts\)/g) ?? []).length,
    2,
    'copies and cross-drive moves go through a journaled .dfpart name'
  )
  assert.ok(!src.includes('fs.promises.copyFile('), 'no transfer copies straight to the real name')
})

// Audit 2026-12, C-1: ffmpeg and ffprobe parse untrusted files from every drive.
test('every ffmpeg and ffprobe run reads local files only', () => {
  let runs = 0
  for (const f of ['src/main/scanner.ts', 'src/main/streamServer.ts', 'src/main/index.ts']) {
    const src = read(f)
    for (const m of src.matchAll(/spawn\(\s*(ffmpegExe|ffprobeExe),/g)) {
      runs++
      const call = src.slice(m.index, m.index + 400)
      // An argument list built in a variable is checked where it is built.
      if (/^spawn\(\w+, args\)/.test(call)) continue
      assert.ok(call.includes('...FF_LOCAL_INPUT'), `${f}: ${call.slice(0, 60)}`)
    }
  }
  assert.ok(runs >= 7, `found only ${runs} runs: has the spawn style changed?`)
  assert.ok(
    read('src/main/streamServer.ts').includes("args.push(...FF_LOCAL_INPUT, '-i', filePath)"),
    'stream input'
  )
  assert.ok(
    /\.\.\.FF_LOCAL_INPUT,\s*'-i',\s*fullPath/.test(read('src/main/scanner.ts')),
    'thumbnail input'
  )
})

// Audit 2026-12: mpv follows URLs inside a playlist or EDL disguised as a video.
test('mpv opens local files only', () => {
  const src = read('src/main/mpvManager.ts')
  for (const opt of [
    '--stream-lavf-o=protocol_whitelist=file',
    '--demuxer-lavf-o=protocol_whitelist=file',
    '--ytdl=no'
  ]) {
    assert.ok(src.includes(`'${opt}'`), opt)
  }
})

// Audit 2026-12: playback and open-with took any safe local path from the renderer.
test('playback and open-with only reach library files', () => {
  const src = read('src/main/index.ts')
  const body = (name: string, end: string): string =>
    src.slice(src.indexOf(name), src.indexOf(end, src.indexOf(name)))
  const play = body("ipcMain.handle('get-video-play-info'", "ipcMain.handle('stop-video-stream'")
  // The index is asked about the requested path before resolveMediaFile, which
  // may relink the row to the file's new place.
  const indexedFirst = (h: string): boolean =>
    /const indexed = /.test(h) && h.indexOf('const indexed = ') < h.indexOf('resolveMediaFile(')
  assert.ok(
    indexedFirst(play) && /await playbackRefusal\(filePath, targetPath, \(\) => indexed,/.test(play),
    'get-video-play-info'
  )
  assert.ok(
    play.indexOf('playbackRefusal') < play.indexOf('authorizeStreamPath'),
    'checked before the stream server is told'
  )
  const mpv = body("ipcMain.handle('start-mpv'", "ipcMain.on('mpv-command'")
  assert.ok(
    indexedFirst(mpv) &&
      /await playbackRefusal\(filePath, res\.path, \(\) => indexed,/.test(mpv) &&
      mpv.indexOf('playbackRefusal') < mpv.indexOf('initMpv('),
    'start-mpv'
  )
  const open = body(
    "ipcMain.on('open-file'",
    '})' + String.fromCharCode(13, 10) + String.fromCharCode(13, 10)
  )
  assert.ok(
    open.includes('playbackRefusal(filePath, target, hasIndexedRow,') &&
      open.indexOf('playbackRefusal') < open.indexOf('shell.openPath'),
    'open-file'
  )
})

// A Store (MSIX) copy sharing %APPDATA%\diskframe with the direct download
// would split one SQLite catalogue between the real folder and the package's
// private one (appProfile.ts), and two update systems would fight over it.
test('a Store copy has its own profile and never runs electron-updater', () => {
  const index = read('src/main/index.ts')
  const firstImport = index.split('\n').find((l) => l.startsWith('import '))
  assert.match(
    firstImport ?? '',
    /from '\.\/appProfile'/,
    'appProfile must load before scanner.ts opens the catalogue'
  )
  const profile = read('src/main/appProfile.ts')
  assert.ok(profile.includes('store ? PROFILES.store : PROFILES.direct'))
  assert.ok(
    /if \(\(process\.windowsStore \|\| __DF_TEST_BUILD__\) && !app\.commandLine\.hasSwitch\('user-data-dir'\)\)/.test(
      profile
    )
  )
  assert.ok(
    /const supported =\s+!store &&/.test(read('src/main/updater.ts')),
    'a Store copy must not read the GitHub feed'
  )
  assert.ok(
    !read('electron-builder.store.yml').includes('customManifestPath'),
    'no custom manifest (no unvirtualizedResources)'
  )
})

// A test installer once installed over the owner's DiskFrame and opened their
// library: install folder and profile follow names a --config.productName
// override does not change (scripts/build-test.cjs).
test('a test build cannot reach an installed DiskFrame', () => {
  const profile = read('src/main/appProfile.ts')
  const guard = profile.indexOf('if (__DF_TEST_BUILD__ && isRealProfile(')
  assert.ok(guard > 0 && profile.indexOf('process.exit(1)', guard) > guard, 'refuses the real profile')
  assert.ok(
    /__DF_TEST_BUILD__ \? !!feed :/.test(read('src/main/updater.ts')),
    'reads only a test feed'
  )
  assert.ok(
    read('electron.vite.config.ts').includes("__DF_TEST_BUILD__: JSON.stringify(process.env.DF_TEST_BUILD === '1')")
  )
  assert.ok(!read('.github/workflows/release.yml').includes('DF_TEST_BUILD'), 'releases are never test builds')
  const script = read('scripts/build-test.cjs')
  for (const flag of [
    '--config.win.executableName=${ID}',
    '--config.extraMetadata.name=${ID}',
    '--config.extraMetadata.productName=${ID}',
    '--config.appId=com.diskframe.inttest',
    '--config.nsis.runAfterFinish=false'
  ]) {
    assert.ok(script.includes(flag), flag)
  }
})
