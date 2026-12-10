import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'

// 1.5.1-rc.5 showed "Could not check for updates: No published versions on GitHub"
// while v1.5.0 was published. electron-updater sets allowPrerelease for any version
// with a pre-release part and then accepts only releases on that channel ("rc");
// DiskFrame publishes only stable releases, so nothing matched.
const root = join(import.meta.dirname, '..', '..')
const req = createRequire(join(root, 'node_modules', 'electron-updater', 'package.json'))
// electron-updater's own semver: prerelease() ignores SemVer objects from another copy.
const semver = req('semver')
const { GitHubProvider } = req('./out/providers/GitHubProvider')

const FEED = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <entry><link rel="alternate" type="text/html" href="https://github.com/NSBforever/DiskFrame-releases/releases/tag/v1.6.0"/><title>DiskFrame 1.6.0</title></entry>
  <entry><link rel="alternate" type="text/html" href="https://github.com/NSBforever/DiskFrame-releases/releases/tag/build-deps"/><title>Build dependencies</title></entry>
  <entry><link rel="alternate" type="text/html" href="https://github.com/NSBforever/DiskFrame-releases/releases/tag/v1.5.0"/><title>DiskFrame 1.5.0</title></entry>
</feed>`
const LATEST_YML = `version: 1.6.0
files:
  - url: diskframe-1.6.0-setup.exe
    sha512: x
    size: 1
path: diskframe-1.6.0-setup.exe
sha512: x
releaseDate: '2026-12-08T00:00:00.000Z'
`
// Answers the three requests GitHubProvider makes, by URL path. No network.
const executor = {
  request: async (o: { path?: string }): Promise<string> => {
    const p = o.path ?? ''
    if (p.endsWith('.atom')) return FEED
    if (p.endsWith('/releases/latest')) return JSON.stringify({ tag_name: 'v1.6.0' })
    if (p.endsWith('/latest.yml')) return LATEST_YML
    throw new Error(`unexpected request ${p}`)
  }
}
const latest = (version: string, allowPrerelease: boolean): Promise<{ version: string }> =>
  new GitHubProvider(
    { provider: 'github', owner: 'NSBforever', repo: 'DiskFrame-releases' },
    { currentVersion: new semver.SemVer(version), allowPrerelease, channel: null },
    { executor, isUseMultipleRangeRequest: true, platform: 'win32' }
  ).getLatestVersion()

test('a pre-release build on the library default finds no stable release (the rc.5 bug)', async () => {
  await assert.rejects(latest('1.5.1-rc.5', true), { code: 'ERR_UPDATER_NO_PUBLISHED_VERSIONS' })
})

test('with allowPrerelease off, pre-release and stable builds both find the stable release', async () => {
  assert.equal((await latest('1.5.1-rc.5', false)).version, '1.6.0')
  assert.equal((await latest('1.6.1-rc.1', false)).version, '1.6.0')
  assert.equal((await latest('1.5.0', false)).version, '1.6.0')
})

test('the updater turns allowPrerelease off before any check', () => {
  const src = readFileSync(join(root, 'src', 'main', 'updater.ts'), 'utf8')
  const off = src.indexOf('autoUpdater.allowPrerelease = false')
  assert.ok(off > 0, 'autoUpdater.allowPrerelease = false is missing from updater.ts')
  assert.ok(
    off < src.indexOf('autoUpdater.checkForUpdates('),
    'it must be set before the first check'
  )
})
