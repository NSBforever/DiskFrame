// Security finding U-1: installed copies must refuse an update that was not
// signed with DiskFrame's release key, even if it came from the right GitHub
// release with a matching checksum.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  UPDATE_PUBLIC_KEYS,
  sha512File,
  sha512FileSync,
  signUpdate,
  verifyUpdate
} from './updateSignature.ts'
import { signReleaseDir } from '../../scripts/sign-update.mts'
import { makeSigningKey } from '../../scripts/update-signing-key.mts'

test('makeSigningKey writes the private key outside the repo, never overwrites, and returns only the public key', () => {
  const dir = mkdtempSync(join(tmpdir(), 'df-key-'))
  try {
    const out = join(dir, 'diskframe-update-signing.pem')
    const pub = makeSigningKey(out)
    assert.match(pub, /^MCowBQYDK2VwAyEA[A-Za-z0-9+/]{43}=$/)
    assert.match(readFileSync(out, 'utf8'), /^-----BEGIN PRIVATE KEY-----/)
    assert.equal(readFileSync(`${out}.pub.txt`, 'utf8').trim(), pub)
    const sha = createHash('sha512').update('x').digest('base64')
    assert.equal(
      verifyUpdate([pub], '1.0.0', sha, signUpdate(readFileSync(out, 'utf8'), '1.0.0', sha)),
      true
    )
    assert.throws(() => makeSigningKey(out), /exists/, 'never overwrites a key')
    // A stray .pub.txt alone must not leave a fresh private key behind it.
    const lone = join(dir, 'second.pem')
    writeFileSync(`${lone}.pub.txt`, 'old\n')
    assert.throws(() => makeSigningKey(lone), /exists/)
    assert.throws(() => readFileSync(lone), /ENOENT/, 'no private key written')
    assert.throws(() => makeSigningKey(join(process.cwd(), 'key.pem')), /outside the repository/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

function keys(): { priv: string; pub: string } {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  return {
    priv: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    pub: publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
  }
}
const SHA = createHash('sha512').update('installer bytes').digest('base64')

test('a signature made with the release key verifies', () => {
  const k = keys()
  assert.equal(verifyUpdate([k.pub], '1.7.0', SHA, signUpdate(k.priv, '1.7.0', SHA)), true)
})

test('a signature is bound to its version and its file', () => {
  const k = keys()
  const sig = signUpdate(k.priv, '1.7.0', SHA)
  assert.equal(
    verifyUpdate([k.pub], '9.9.9', SHA, sig),
    false,
    'old installer relabelled as a newer version'
  )
  const other = createHash('sha512').update('something else').digest('base64')
  assert.equal(verifyUpdate([k.pub], '1.7.0', other, sig), false, 'different installer')
})

test('anything but a valid signature from a listed key is refused', () => {
  const k = keys()
  const stranger = keys()
  const sig = signUpdate(k.priv, '1.7.0', SHA)
  assert.equal(verifyUpdate([stranger.pub], '1.7.0', SHA, sig), false, 'key not built into the app')
  assert.equal(verifyUpdate([], '1.7.0', SHA, sig), false, 'no keys: fail closed')
  assert.equal(
    verifyUpdate([k.pub], '1.7.0', SHA, signUpdate(stranger.priv, '1.7.0', SHA)),
    false,
    'signed by someone else'
  )
  const flipped = Buffer.from(sig, 'base64')
  flipped[0] ^= 1
  assert.equal(
    verifyUpdate([k.pub], '1.7.0', SHA, flipped.toString('base64')),
    false,
    'tampered signature'
  )
  for (const bad of [undefined, null, '', 42, {}, 'not base64!', 'AAAA']) {
    assert.equal(
      verifyUpdate([k.pub], '1.7.0', SHA, bad),
      false,
      `signature ${JSON.stringify(bad)}`
    )
  }
  assert.equal(
    verifyUpdate(['garbage', k.pub], '1.7.0', SHA, sig),
    true,
    'a broken entry does not stop a good key'
  )
})

test('a second key can be added ahead of a key change', () => {
  const oldKey = keys()
  const newKey = keys()
  const sig = signUpdate(newKey.priv, '2.0.0', SHA)
  assert.equal(verifyUpdate([oldKey.pub, newKey.pub], '2.0.0', SHA, sig), true)
})

test('sha512File hashes the whole file like electron-updater does (base64)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'df-sig-'))
  try {
    const f = join(dir, 'x.exe')
    const data = Buffer.alloc(3 * 1024 * 1024 + 17, 7)
    writeFileSync(f, data)
    assert.equal(await sha512File(f), createHash('sha512').update(data).digest('base64'))
    // The synchronous form re-checks the installer at quit, where nothing async runs.
    assert.equal(sha512FileSync(f), await sha512File(f))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('every key built into the app is a valid Ed25519 public key', () => {
  for (const k of UPDATE_PUBLIC_KEYS) {
    assert.equal(verifyUpdate([k], '0.0.0', SHA, 'A'.repeat(86) + '=='), false)
    assert.match(k, /^MCowBQYDK2VwAyEA[A-Za-z0-9+/]{43}=$/, 'base64 SPKI DER of an Ed25519 key')
  }
})

function releaseDir(version: string): { dir: string; latest: string } {
  const dir = mkdtempSync(join(tmpdir(), 'df-rel-'))
  const exe = Buffer.from(`installer ${version}`)
  writeFileSync(join(dir, `diskframe-${version}-setup.exe`), exe)
  const sha = createHash('sha512').update(exe).digest('base64')
  const latest = `version: ${version}\nfiles:\n  - url: diskframe-${version}-setup.exe\n    sha512: ${sha}\n    size: ${exe.length}\npath: diskframe-${version}-setup.exe\nsha512: ${sha}\nreleaseDate: '2026-11-22T00:00:00.000Z'\n`
  writeFileSync(join(dir, 'latest.yml'), latest)
  return { dir, latest: join(dir, 'latest.yml') }
}

test('signReleaseDir adds a signature the app accepts, once', async () => {
  const k = keys()
  const recovery = keys()
  const r = releaseDir('1.7.0')
  try {
    await signReleaseDir(r.dir, 'diskframe', '1.7.0', k.priv, [k.pub, recovery.pub])
    await signReleaseDir(r.dir, 'diskframe', '1.7.0', k.priv, [k.pub, recovery.pub]) // re-run replaces, never duplicates
    const yml = readFileSync(r.latest, 'utf8')
    const lines = yml.split('\n').filter((l) => l.startsWith('diskframeSignature: '))
    assert.equal(lines.length, 1)
    const sha = await sha512File(join(r.dir, 'diskframe-1.7.0-setup.exe'))
    assert.equal(
      verifyUpdate([k.pub], '1.7.0', sha, lines[0].slice('diskframeSignature: '.length)),
      true
    )
    assert.match(yml, /^version: 1\.7\.0$/m, 'the rest of latest.yml is untouched')
  } finally {
    rmSync(r.dir, { recursive: true, force: true })
  }
})

// Recovery: the primary key leaks. A release signed with the OFFLINE recovery
// key is accepted by every copy that trusts [primary, recovery]; that release
// ships the key set [recovery, new primary], after which the leaked key is
// refused and the new one accepted.
test('a recovery-signed release is accepted, and after rotation the leaked key is refused', async () => {
  const primary = keys()
  const recovery = keys()
  const next = keys()
  const bridgeApp = [primary.pub, recovery.pub]
  const rotatedApp = [recovery.pub, next.pub]
  const r = releaseDir('1.8.0')
  try {
    await signReleaseDir(r.dir, 'diskframe', '1.8.0', recovery.priv, rotatedApp)
    const sha = await sha512File(join(r.dir, 'diskframe-1.8.0-setup.exe'))
    const sig = readFileSync(r.latest, 'utf8').match(/^diskframeSignature: (.+)$/m)?.[1]
    assert.equal(
      verifyUpdate(bridgeApp, '1.8.0', sha, sig),
      true,
      'copies on the old key set take the recovery release'
    )
    assert.equal(verifyUpdate(rotatedApp, '1.8.0', sha, sig), true)
    const leaked = signUpdate(primary.priv, '1.9.0', sha)
    assert.equal(
      verifyUpdate(bridgeApp, '1.9.0', sha, leaked),
      true,
      'before recovery the leaked key still works'
    )
    assert.equal(
      verifyUpdate(rotatedApp, '1.9.0', sha, leaked),
      false,
      'after recovery it is refused'
    )
    assert.equal(verifyUpdate(rotatedApp, '1.9.0', sha, signUpdate(next.priv, '1.9.0', sha)), true)
  } finally {
    rmSync(r.dir, { recursive: true, force: true })
  }
})

test('signReleaseDir fails closed: no key, or a key the app would not accept', async () => {
  const k = keys()
  const other = keys()
  const r = releaseDir('1.7.0')
  try {
    await assert.rejects(
      signReleaseDir(r.dir, 'diskframe', '1.7.0', '', [k.pub]),
      /DF_UPDATE_SIGNING_KEY/
    )
    await assert.rejects(
      signReleaseDir(r.dir, 'diskframe', '1.7.0', k.priv, []),
      /no update public key/i
    )
    await assert.rejects(
      signReleaseDir(r.dir, 'diskframe', '1.7.0', other.priv, [k.pub, keys().pub]),
      /does not match/
    )
    // No release ships before the app also trusts an offline recovery key.
    await assert.rejects(signReleaseDir(r.dir, 'diskframe', '1.7.0', k.priv, [k.pub]), /recovery/i)
    await assert.rejects(
      signReleaseDir(r.dir, 'diskframe', '1.7.0', k.priv, [k.pub, k.pub]),
      /recovery/i,
      'the same key twice is not a recovery key'
    )
    assert.doesNotMatch(
      readFileSync(r.latest, 'utf8'),
      /diskframeSignature/,
      'nothing written on failure'
    )
  } finally {
    rmSync(r.dir, { recursive: true, force: true })
  }
})
