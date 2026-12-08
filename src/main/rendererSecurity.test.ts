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
