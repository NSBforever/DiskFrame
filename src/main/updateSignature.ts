import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto'
import { closeSync, createReadStream, openSync, readSync } from 'node:fs'

/**
 * Update signing (security finding U-1).
 *
 * electron-updater only checks that the installer matches the SHA-512 in
 * latest.yml, and both come from the same GitHub release: whoever can write
 * that release could ship code to every installed copy. So the release job
 * also signs "this version is this installer" with DiskFrame's own Ed25519
 * key, the signature travels in latest.yml (`diskframeSignature`), and the
 * app installs an update only if one of the public keys below verifies it.
 *
 * Only PUBLIC keys live here (base64 SPKI DER), in two roles, each made with
 * scripts/update-signing-key.mts:
 *   1. the signing key: its private half is only the `DF_UPDATE_SIGNING_KEY`
 *      secret of the protected `release` environment (plus an offline backup);
 *   2. the recovery key: its private half is ONLY offline, never in GitHub.
 *      It signs the one release that replaces a lost or leaked signing key.
 * sign-update.mts refuses to sign while fewer than two keys are listed.
 * Rotation: a release signed with a trusted key ships the new list (e.g.
 * [recovery, new signing key]); from then on the dropped key is refused.
 * The first release containing this file is the bridge: copies older than it
 * check nothing; from it on, every update must carry a valid signature.
 * See docs/RELEASING.md "Update signing".
 */
export const UPDATE_PUBLIC_KEYS: readonly string[] = [
  // signing key (private half: DF_UPDATE_SIGNING_KEY in the `release` environment)
  'MCowBQYDK2VwAyEAMULcy66Jet++tM3yBFcH2Tsq1IXAB1g9MEiCwpp0YLw=',
  // recovery key (private half: offline only)
  'MCowBQYDK2VwAyEAiHNuA2KQiA5dZtwnOZ5WDHuuVaybS0GaqMa2FKcxTEw=',
]

/** The field in latest.yml that carries the signature. */
export const SIGNATURE_FIELD = 'diskframeSignature'

/** What is signed: the version AND the installer, so an older signed installer cannot pose as a newer version. */
export function updateMessage(version: string, sha512: string): Buffer {
  return Buffer.from(`DiskFrame update\nversion ${version}\nsha512 ${sha512}\n`, 'utf8')
}

export function signUpdate(privateKeyPem: string, version: string, sha512: string): string {
  return sign(null, updateMessage(version, sha512), createPrivateKey(privateKeyPem)).toString(
    'base64'
  )
}

/** True only for a well-formed Ed25519 signature by one of `publicKeys`. Never throws. */
export function verifyUpdate(
  publicKeys: readonly string[],
  version: string,
  sha512: string,
  signature: unknown
): boolean {
  if (typeof signature !== 'string' || !/^[A-Za-z0-9+/]{86}==$/.test(signature)) return false
  const message = updateMessage(version, sha512)
  const sig = Buffer.from(signature, 'base64')
  return publicKeys.some((k) => {
    try {
      const key = createPublicKey({ key: Buffer.from(k, 'base64'), format: 'der', type: 'spki' })
      return key.asymmetricKeyType === 'ed25519' && verify(null, message, key, sig)
    } catch {
      return false
    }
  })
}

/** SHA-512 of a file, base64 - the form latest.yml uses. Streamed: installers are ~150 MB. */
export function sha512File(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash('sha512')
    createReadStream(path)
      .on('error', reject)
      .on('data', (c) => h.update(c))
      .on('end', () => resolve(h.digest('base64')))
  })
}

/** The same hash, synchronously: the installer is re-checked at quit, where nothing async can run. */
export function sha512FileSync(path: string): string {
  const h = createHash('sha512')
  const buf = Buffer.allocUnsafe(1 << 20)
  const fd = openSync(path, 'r')
  try {
    let n: number
    while ((n = readSync(fd, buf, 0, buf.length, null)) > 0) h.update(buf.subarray(0, n))
  } finally {
    closeSync(fd)
  }
  return h.digest('base64')
}
