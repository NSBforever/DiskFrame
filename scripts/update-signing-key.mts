// Makes DiskFrame's update-signing key pair (security finding U-1). Run once,
// by the owner, on their own PC:
//
//   node scripts/update-signing-key.mts <path outside this repo>\diskframe-update-signing.pem
//
// Writes the PRIVATE key to that file (never overwrites one) and its public
// half to <file>.pub.txt, and prints only the public key. Then:
//   1. put the public key into UPDATE_PUBLIC_KEYS in src/main/updateSignature.ts
//   2. gh secret set DF_UPDATE_SIGNING_KEY --env release < <the .pem file>
//   3. keep an offline copy (password manager); then delete the .pem from disk
// Losing the private key means installed copies can only be updated by hand.
import { generateKeyPairSync } from 'node:crypto'
import { existsSync, writeFileSync } from 'node:fs'
import { dirname, relative, resolve, isAbsolute } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..')

export function makeSigningKey(file: string): string {
  const out = resolve(file)
  const rel = relative(REPO, out)
  if (!rel.startsWith('..') && !isAbsolute(rel))
    throw new Error('Write the private key outside the repository, never inside it')
  for (const f of [out, `${out}.pub.txt`]) {
    if (existsSync(f)) throw new Error(`${f} exists: refusing to overwrite a signing key`)
  }
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const pub = publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
  try {
    writeFileSync(out, privateKey.export({ type: 'pkcs8', format: 'pem' }), {
      flag: 'wx',
      mode: 0o600
    })
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST')
      throw new Error(`${out} exists: refusing to overwrite a signing key`)
    throw err
  }
  writeFileSync(`${out}.pub.txt`, pub + '\n', { flag: 'wx' })
  return pub
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const file = process.argv[2]
  if (!file) {
    console.error('usage: node scripts/update-signing-key.mts <path outside this repo>')
    process.exit(1)
  }
  const pub = makeSigningKey(file)
  console.log(`Private key written to ${resolve(file)} (not shown). Public key:\n\n  ${pub}\n`)
  console.log('Next: add the public key to UPDATE_PUBLIC_KEYS in src/main/updateSignature.ts, then')
  console.log(`  gh secret set DF_UPDATE_SIGNING_KEY --env release < "${resolve(file)}"`)
  console.log('and keep an offline backup of the private key before deleting the file.')
}
