// Signs a release's installer for DiskFrame's own update check (security
// finding U-1) and writes the signature into latest.yml.
//
//   node scripts/sign-update.mts <dir>           sign (key in DF_UPDATE_SIGNING_KEY)
//   node scripts/sign-update.mts <dir> --check   verify only, no key needed
//
// Runs in the release workflow's `publish` job, never where npm install
// scripts run. Fails closed: no key, or a key the app would not accept, stops
// the release - an unsigned or wrongly signed update would be refused by every
// installed copy that has the check.
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  SIGNATURE_FIELD,
  UPDATE_PUBLIC_KEYS,
  sha512File,
  signUpdate,
  verifyUpdate
} from '../src/main/updateSignature.ts'

async function installer(
  dir: string,
  name: string,
  version: string
): Promise<{ yml: string; latestPath: string; sha: string }> {
  const latestPath = join(dir, 'latest.yml')
  const yml = readFileSync(latestPath, 'utf8')
  const sha = await sha512File(join(dir, `${name}-${version}-setup.exe`))
  if (!new RegExp(`^version: ${version.replace(/\./g, '\\.')}\\s*$`, 'm').test(yml))
    throw new Error(`latest.yml is not for version ${version}`)
  if (!yml.split(/\r?\n/).some((l) => l.trim() === `sha512: ${sha}`))
    throw new Error('latest.yml does not describe this installer (sha512)')
  return { yml, latestPath, sha }
}

export async function signReleaseDir(
  dir: string,
  name: string,
  version: string,
  privateKeyPem: string,
  publicKeys: readonly string[]
): Promise<void> {
  if (!privateKeyPem.trim())
    throw new Error(
      'DF_UPDATE_SIGNING_KEY is not set: refusing to publish an unsigned update (see docs/RELEASING.md)'
    )
  if (publicKeys.length === 0)
    throw new Error(
      'No update public key is built into the app (src/main/updateSignature.ts): run scripts/update-signing-key.mts first'
    )
  // Without a second, offline key already trusted by installed copies, a lost
  // or leaked signing key could never be replaced by a signed update.
  if (new Set(publicKeys).size < 2)
    throw new Error(
      'The app must trust a signing key AND an offline recovery key (UPDATE_PUBLIC_KEYS) before any release is signed'
    )
  const { yml, latestPath, sha } = await installer(dir, name, version)
  const sig = signUpdate(privateKeyPem, version, sha)
  if (!verifyUpdate(publicKeys, version, sha, sig)) {
    throw new Error(
      'The signing key does not match the public key built into the app: installed copies would refuse this update'
    )
  }
  const kept = yml.split(/\r?\n/).filter((l) => !l.startsWith(`${SIGNATURE_FIELD}:`))
  while (kept.length && kept[kept.length - 1] === '') kept.pop()
  writeFileSync(latestPath, [...kept, `${SIGNATURE_FIELD}: ${sig}`, ''].join('\n'))
}

export async function checkReleaseDir(
  dir: string,
  name: string,
  version: string,
  publicKeys: readonly string[]
): Promise<void> {
  const { yml, sha } = await installer(dir, name, version)
  const line = yml.split(/\r?\n/).find((l) => l.startsWith(`${SIGNATURE_FIELD}:`))
  const sig = line?.slice(SIGNATURE_FIELD.length + 1).trim()
  if (!verifyUpdate(publicKeys, version, sha, sig))
    throw new Error('latest.yml has no valid DiskFrame update signature for this installer')
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [dir, flag] = process.argv.slice(2)
  const { name, version } = JSON.parse(
    readFileSync(new URL('../package.json', import.meta.url), 'utf8')
  )
  const run =
    flag === '--check'
      ? checkReleaseDir(resolve(dir ?? 'dist'), name, version, UPDATE_PUBLIC_KEYS)
      : signReleaseDir(
          resolve(dir ?? 'dist'),
          name,
          version,
          process.env.DF_UPDATE_SIGNING_KEY ?? '',
          UPDATE_PUBLIC_KEYS
        )
  run.then(
    () =>
      console.log(
        flag === '--check' ? 'update signature: valid' : 'update signature: written to latest.yml'
      ),
    (err) => {
      console.error(`::error::${(err as Error).message}`)
      process.exit(1)
    }
  )
}
