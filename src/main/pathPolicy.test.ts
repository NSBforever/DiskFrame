import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'fs'
import * as os from 'os'
import { execFileSync } from 'child_process'
import { join } from 'path'
import {
  approveFolder,
  canonicalPath,
  checkDestination,
  hasLinkBelow,
  isSensitive,
  playbackRefusal,
  sensitiveRoots
} from './pathPolicy.ts'

// A throwaway tree: picked\ (the user's choice), system\ (stands in for a
// protected folder), elsewhere\ (never picked), and junctions between them.
// Junctions need no admin rights, unlike symlinks.
const root = fs.mkdtempSync(join(os.tmpdir(), 'df-pathpolicy-'))
const picked = join(root, 'picked')
const system = join(root, 'system')
const elsewhere = join(root, 'elsewhere')
for (const d of [picked, join(picked, 'sub'), system, elsewhere, join(root, 'ud', 'thumbs')])
  fs.mkdirSync(d, { recursive: true })
fs.symlinkSync(system, join(picked, 'to-system'), 'junction')
fs.symlinkSync(elsewhere, join(picked, 'to-elsewhere'), 'junction')
fs.symlinkSync(root, join(root, 'ud', 'thumbs', 'out'), 'junction')
fs.writeFileSync(join(root, 'secret.db'), 'x')
const drive = root.slice(0, 2).toUpperCase()
const roots = [system, join(root, 'ud')]
test.after(() => fs.rmSync(root, { recursive: true, force: true }))

test('a junction resolves to where it leads', async () => {
  assert.equal(
    (await canonicalPath(join(picked, 'to-system')))?.toLowerCase(),
    system.toLowerCase()
  )
  assert.equal(await canonicalPath(join(root, 'missing')), null)
})

test('transfers write only into a folder the user picked, or below it', async () => {
  assert.deepEqual(await checkDestination(elsewhere, drive, roots), {
    error: 'Choose the destination folder in the folder picker'
  })
  await approveFolder(picked)
  assert.ok('dir' in (await checkDestination(picked, drive, roots)))
  assert.ok('dir' in (await checkDestination(join(picked, 'sub'), drive, roots)))
})

test('a junction inside a picked folder cannot lead out of it', async () => {
  await approveFolder(picked)
  assert.deepEqual(await checkDestination(join(picked, 'to-system'), drive, roots), {
    error: 'DiskFrame does not copy into system or app folders'
  })
  assert.deepEqual(await checkDestination(join(picked, 'to-elsewhere'), drive, roots), {
    error: 'Choose the destination folder in the folder picker'
  })
})

test('traversal, other drives and missing folders are refused', async () => {
  await approveFolder(picked)
  assert.ok('error' in (await checkDestination(join(picked, '..', 'system'), drive, roots)))
  assert.ok('error' in (await checkDestination(`${picked}\\..\\elsewhere`, drive, roots)))
  assert.deepEqual(await checkDestination(picked, drive === 'Z:' ? 'Y:' : 'Z:', roots), {
    error: 'Destination folder is not on that drive'
  })
  assert.ok('error' in (await checkDestination(join(picked, 'nope'), drive, roots)))
  assert.ok('error' in (await checkDestination('\\\\server\\share', drive, roots)))
})

test('a drive root is a destination; the Windows folders never are', async () => {
  assert.ok('dir' in (await checkDestination(undefined, drive, roots)))
  const env = {
    SystemRoot: 'C:\\Windows',
    ProgramFiles: 'C:\\Program Files',
    APPDATA: 'C:\\Users\\user\\AppData\\Roaming'
  }
  const sys = sensitiveRoots('C:\\Users\\user\\AppData\\Roaming\\diskframe', env)
  assert.ok(isSensitive('C:\\Windows\\System32', sys))
  assert.ok(isSensitive('c:\\program files\\x', sys))
  assert.ok(
    isSensitive(
      'C:\\Users\\user\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Startup',
      sys
    )
  )
  assert.ok(!isSensitive('C:\\Users\\user\\Pictures', sys))
  assert.ok(!isSensitive('C:\\Windowsill', sys), 'prefix of a name is not inside it')
})

test('a link inside the cache folders is found', async () => {
  const ud = join(root, 'ud')
  assert.equal(await hasLinkBelow(join(ud, 'thumbs', 'out', 'secret.db'), ud), true)
  assert.equal(await hasLinkBelow(join(ud, 'thumbs', 'real.jpg'), ud), false)
  assert.equal(
    await hasLinkBelow(join(root, 'secret.db'), ud),
    true,
    'outside the base counts as a way out'
  )
})

// ── playback: get-video-play-info, start-mpv and open-file go through playbackRefusal ──
const lib = join(root, 'library')
fs.mkdirSync(lib, { recursive: true })
const clip = join(lib, 'clip.mp4')
const loose = join(lib, 'not-indexed.mp4')
const gone = join(lib, 'deleted.mp4')
fs.writeFileSync(clip, 'v')
fs.writeFileSync(loose, 'v')
fs.writeFileSync(join(system, 'secret.mp4'), 's')
fs.symlinkSync(system, join(lib, 'to-system'), 'junction')
const index = new Set(
  [clip, gone, join(lib, 'to-system', 'secret.mp4'), join(lib, 'linked.mp4')].map((p) =>
    p.toLowerCase()
  )
)
const isIndexed = (p: string): boolean => index.has(p.toLowerCase())

test('playback: an indexed file plays', async () => {
  assert.equal(await playbackRefusal(clip, clip, isIndexed, roots), null)
})

test('playback: a file that is not in the index is refused', async () => {
  assert.equal(await playbackRefusal(loose, loose, isIndexed, roots), 'Not a file in your library')
  assert.equal(
    await playbackRefusal('C:\\Windows\\notepad.exe', 'C:\\Windows\\notepad.exe', isIndexed, roots),
    'Not a file in your library'
  )
})

test('playback: an indexed file that was deleted is refused', async () => {
  assert.equal(await playbackRefusal(gone, gone, isIndexed, roots), 'File not found')
})

test('playback: traversal and non-local paths are refused before any lookup', async () => {
  let looked = false
  const spy = (p: string): boolean => ((looked = true), isIndexed(p))
  for (const bad of [
    `${lib}\\..\\system\\secret.mp4`,
    '\\\\server\\share\\a.mp4',
    'clip.mp4',
    42,
    null
  ]) {
    assert.equal(await playbackRefusal(bad, clip, spy, roots), 'Invalid file path', String(bad))
  }
  assert.equal(looked, false)
})

test('playback: an indexed path through a junction into a protected folder is refused', async () => {
  const p = join(lib, 'to-system', 'secret.mp4')
  assert.equal(await playbackRefusal(p, p, isIndexed, roots), 'Not a file DiskFrame can open')
})

test('playback: an indexed symlink into a protected folder is refused', async (t) => {
  const link = join(lib, 'linked.mp4')
  try {
    fs.symlinkSync(join(system, 'secret.mp4'), link, 'file')
  } catch {
    return t.skip('file symlinks need Developer Mode or admin here')
  }
  assert.equal(await playbackRefusal(link, link, isIndexed, roots), 'Not a file DiskFrame can open')
})

// ── subst: a drive letter that is really a folder inside a protected root ──
// Briefly maps a free letter to the test's own system\ folder, then removes it.
test('subst: a drive letter mapped into a protected folder is neither a destination nor playable', async (t) => {
  const taken = new Set(
    execFileSync('cmd', ['/c', 'subst'])
      .toString()
      .match(/^[A-Z]:/gm) ?? []
  )
  const letter = [...'QPONMLKJ']
    .map((c) => c + ':')
    .find((d) => !taken.has(d) && !fs.existsSync(d + '\\'))
  if (!letter) return t.skip('no free drive letter')
  execFileSync('cmd', ['/c', 'subst', letter, system])
  try {
    assert.deepEqual(await checkDestination(undefined, letter, roots), {
      error: 'DiskFrame does not copy into system or app folders'
    })
    const p = letter + '\\secret.mp4'
    assert.equal(await playbackRefusal(p, p, () => true, roots), 'Not a file DiskFrame can open')
  } finally {
    execFileSync('cmd', ['/c', 'subst', letter, '/d'])
  }
  assert.ok(!fs.existsSync(letter + '\\'), 'test letter removed')
})

test('subst: an ordinary drive letter is still a destination', async () => {
  assert.ok('dir' in (await checkDestination(undefined, drive, roots)))
})

// ── network drive: a letter mapped to this PC's own admin share (\\localhost\C$\...) ──
// Resolves to a UNC path, which never string-matches a local root. Briefly maps
// free letters to the test's system\ and elsewhere\ folders, then removes them.
test('network drive: a share of this PC leading into a protected folder is refused', async (t) => {
  const free = [...'IHGFEDBA'].map((c) => c + ':').filter((d) => !fs.existsSync(d + '\\'))
  if (free.length < 2) return t.skip('no free drive letters')
  const share = (p: string): string => `\\\\localhost\\${p[0]}$${p.slice(2)}`
  const mapped: string[] = []
  try {
    for (const [letter, folder] of [
      [free[0], system],
      [free[1], elsewhere]
    ]) {
      try {
        execFileSync('net', ['use', letter, share(folder), '/persistent:no'], { stdio: 'ignore' })
        mapped.push(letter)
      } catch {
        return t.skip('the admin share \\\\localhost\\C$ is not reachable here')
      }
    }
    const [toSystem, toElsewhere] = mapped
    assert.deepEqual(await checkDestination(undefined, toSystem, roots), {
      error: 'DiskFrame does not copy into system or app folders'
    })
    const p = toSystem + '\\secret.mp4'
    assert.equal(await playbackRefusal(p, p, () => true, roots), 'Not a file DiskFrame can open')
    assert.ok(
      'dir' in (await checkDestination(undefined, toElsewhere, roots)),
      'an ordinary folder is still a destination'
    )
  } finally {
    for (const l of mapped) execFileSync('net', ['use', l, '/delete', '/y'], { stdio: 'ignore' })
  }
  for (const l of mapped) assert.ok(!fs.existsSync(l + '\\'), 'test letter removed')
})
