// The repository is public: nothing tracked may carry the owner's personal
// paths, logs or photos (security finding D-1). This walks `git ls-files`, so
// a debug log or a stray test photo fails CI before it is pushed.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim()
const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' })
  .split('\0')
  .filter(Boolean)

// Placeholder user names that may appear in docs and tests.
const PLACEHOLDERS = new Set([
  'user',
  'username',
  'me',
  'you',
  'test',
  'public',
  'default',
  'runneradmin',
  'name'
])
// C:\Users\<name>, C:/Users/<name>, C:\\Users\\<name> (JS strings), /c/Users/<name> (Git Bash)
// The name must be a folder (followed by a separator): `C:\Users\a.jpg` and
// `C:\Users\...\x` in tests and comments are not profiles.
const HOME =
  /(?:\b[A-Za-z]:|\/[a-z])(?:\\\\|\\|\/)Users(?:\\\\|\\|\/)([A-Za-z0-9][A-Za-z0-9._-]*)(?=[\\/])/g
const MEDIA = /\.(jpe?g|png|heic|heif|webp|gif|bmp|tiff?|mp4|mov|m4v|mkv|avi)$/i
const MEDIA_DIRS = ['assets/', 'build/', 'resources/', 'src/renderer/src/assets/']

export function personalHomeDirs(text: string): string[] {
  return [...text.matchAll(HOME)].map((m) => m[1]).filter((n) => !PLACEHOLDERS.has(n.toLowerCase()))
}

test('the home-path matcher finds real names and ignores placeholders', () => {
  assert.deepEqual(personalHomeDirs('C:\\Users\\alice\\x and C:/Users/<user>/y'), ['alice'])
  assert.deepEqual(personalHomeDirs("'C:\\\\Users\\\\bob\\\\AppData'"), ['bob'])
  assert.deepEqual(personalHomeDirs('/c/Users/carol/AppData'), ['carol'])
  assert.deepEqual(personalHomeDirs('C:\\Users\\Public\\x and C:\\Users\\user\\x'), [])
  assert.deepEqual(personalHomeDirs("'C:\\Users\\a.jpg' and C:\\Users\\...\\media"), [])
})

test('no tracked text file names a real user profile folder', () => {
  const hits: string[] = []
  for (const f of tracked) {
    // This file's own fixtures are made-up names.
    if (f === 'package-lock.json' || f === 'src/main/repoHygiene.test.ts' || MEDIA.test(f)) continue
    let buf: Buffer
    try {
      buf = readFileSync(join(root, f))
    } catch {
      continue // deleted in the working tree
    }
    if (buf.subarray(0, 8000).includes(0)) continue // binary
    const names = personalHomeDirs(buf.toString('utf8'))
    if (names.length) hits.push(`${f}: ${[...new Set(names)].join(', ')}`)
  }
  assert.deepEqual(hits, [])
})

test('no tracked UTF-16 text (console logs are written that way)', () => {
  const hits = tracked.filter((f) => {
    try {
      const b = readFileSync(join(root, f)).subarray(0, 2)
      return (b[0] === 0xff && b[1] === 0xfe) || (b[0] === 0xfe && b[1] === 0xff)
    } catch {
      return false
    }
  })
  assert.deepEqual(hits, [])
})

test('photos and videos are tracked only in the app and README asset folders', () => {
  const stray = tracked.filter((f) => MEDIA.test(f) && !MEDIA_DIRS.some((d) => f.startsWith(d)))
  assert.deepEqual(stray, [])
})
