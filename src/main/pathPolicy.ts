import * as fs from 'fs'
import { join } from 'path'
import { promisify } from 'util'
import { isSafeLocalPath } from './validation.ts'

/**
 * Where the renderer may write to, and which links the media protocol follows.
 *
 * The renderer is the less trusted side: page content that got script into it
 * could ask for any path. Paths are compared after canonicalisation, so a
 * junction or symlink cannot make a permitted folder lead somewhere else.
 */

// fs.realpath's JavaScript implementation, not the native one: it resolves
// symlinks and junctions one component at a time but keeps a subst drive's
// letter, where realpath.native maps X:\ to the folder behind it and so would
// make every subst drive look like a different drive.
const realpathJs = promisify(fs.realpath)

/** The path with every link resolved, or null if it does not exist. */
export async function canonicalPath(p: string): Promise<string | null> {
  try {
    return await realpathJs(p)
  } catch {
    return null
  }
}

/**
 * The path as the volume manager sees it: a subst drive letter is replaced by
 * the folder behind it (T:\x -> C:\...\x). Used only to ask whether a
 * path really lands in a protected folder; null if it does not exist.
 */
export async function physicalPath(p: string): Promise<string | null> {
  try {
    return await fs.promises.realpath(p)
  } catch {
    return null
  }
}

/** Each root's long name, as realpath.native answers: a root given in 8.3 form
 *  (C:\Users\RUNNER~1\...) never string-matches a resolved path otherwise. */
const longNames = new Map<string, string>()
async function withLongNames(roots: string[]): Promise<string[]> {
  for (const r of roots) {
    if (longNames.has(r)) continue
    const long = await physicalPath(r)
    if (long) longNames.set(r, long)
  }
  return [...roots, ...roots.flatMap((r) => longNames.get(r) ?? [])]
}

/** Whether `p`, followed through links, a subst letter or a network drive, ends up in a protected root. */
export async function leadsIntoProtected(p: string, roots: string[]): Promise<boolean> {
  const all = await withLongNames(roots)
  const physical = await physicalPath(p)
  for (const real of [await canonicalPath(p), physical]) {
    if (real && !samePath(real, p) && isSensitive(real, all)) return true
  }
  return !!physical && physical.startsWith('\\\\') && (await uncIntoProtected(physical, all))
}

/** A volume's serial number (what fs.stat calls dev), or null if `p` cannot be read. */
async function volumeSerial(p: string): Promise<bigint | null> {
  return (await fs.promises.stat(p, { bigint: true }).catch(() => null))?.dev ?? null
}

/**
 * A mapped network drive resolves to a UNC path, which never string-matches a
 * local root. SMB does not pass file IDs through, but it does pass the volume
 * serial, so a share served by this PC from the volume that holds a protected
 * root is recognised whatever the host is called. An admin share (\\host\C$\x
 * is C:\x) is checked as the local path; any other share on that volume is
 * refused, because where its folder is cannot be read without admin rights.
 * Shares on other volumes, and real remote ones, are not affected.
 */
async function uncIntoProtected(unc: string, roots: string[]): Promise<boolean> {
  const serial = await volumeSerial(unc)
  if (serial === null) return false
  const protectedSerials = await Promise.all(roots.map(volumeSerial))
  if (!protectedSerials.includes(serial)) return false
  const admin = /^\\\\[^\\]+\\([a-z])\$(\\.*)?$/i.exec(unc)
  if (!admin || (await volumeSerial(`${admin[1]}:\\`)) !== serial) return true
  const local = `${admin[1]}:${admin[2] ?? '\\'}`
  return isSensitive((await physicalPath(local)) ?? local, roots)
}

const norm = (p: string): string => p.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase()

export function samePath(a: string, b: string): boolean {
  return norm(a) === norm(b)
}

export function isInside(child: string, parent: string): boolean {
  const c = norm(child)
  const p = norm(parent)
  return c === p || c.startsWith(p + '\\')
}

/**
 * Folders nothing is copied into and no link in the library may lead to:
 * Windows, programs, per-user and machine-wide application data (Startup is
 * under both), and DiskFrame's own profile.
 */
export function sensitiveRoots(userData: string, env: NodeJS.ProcessEnv = process.env): string[] {
  return [
    env.SystemRoot || env.windir || 'C:\\Windows',
    env.ProgramFiles,
    env['ProgramFiles(x86)'],
    env.ProgramW6432,
    env.ProgramData,
    env.APPDATA,
    env.LOCALAPPDATA,
    userData
  ].filter((r): r is string => !!r)
}

export function isSensitive(canon: string, roots: string[]): boolean {
  return roots.some((r) => isInside(canon, r))
}

/** True if any component of `p` below `base` is a symlink or junction. */
export async function hasLinkBelow(p: string, base: string): Promise<boolean> {
  if (!isInside(p, base)) return true
  const rest = p
    .replace(/\//g, '\\')
    .slice(base.replace(/[\\/]+$/, '').length)
    .split('\\')
    .filter(Boolean)
  let cur = base
  for (const part of rest) {
    cur = join(cur, part)
    const st = await fs.promises.lstat(cur).catch(() => null)
    if (!st) return false // missing: nothing to follow; the caller's 404 handles it
    if (st.isSymbolicLink()) return true
  }
  return false
}

// Folders the user chose in the native folder picker this session, canonical.
const approved = new Set<string>()

export async function approveFolder(folder: string): Promise<void> {
  const canon = await canonicalPath(folder)
  if (canon) approved.add(canon)
}

const isDriveRoot = (canon: string): boolean => /^[a-z]:\\?$/i.test(canon)

/**
 * Where a copy or move may write: the destination drive's root (the drive
 * the user dropped on or pasted into), or a folder the user picked in the
 * native dialog this session, or one inside it. Checked on the canonical
 * path, which must still be on the destination drive and outside the
 * sensitive roots. Returns the canonical folder to write into.
 */
export async function checkDestination(
  destDir: string | undefined,
  drive: string,
  roots: string[]
): Promise<{ dir: string } | { error: string }> {
  const target = destDir || `${drive}\\`
  const canon = isSafeLocalPath(target) ? await canonicalPath(target) : null
  const isDir =
    !!canon &&
    (await fs.promises.stat(canon).then(
      (s) => s.isDirectory(),
      () => false
    ))
  if (!canon || !isDir) return { error: 'Destination folder does not exist or cannot be opened' }
  if (canon.slice(0, 2).toUpperCase() !== drive)
    return { error: 'Destination folder is not on that drive' }
  if (isSensitive(canon, roots) || (await leadsIntoProtected(canon, roots)))
    return { error: 'DiskFrame does not copy into system or app folders' }
  if (!isDriveRoot(canon) && ![...approved].some((a) => isInside(canon, a))) {
    return { error: 'Choose the destination folder in the folder picker' }
  }
  return { dir: canon }
}

/**
 * Whether the renderer may have `requested` played or opened. It must be a
 * library row (`isIndexed` is the caller's index lookup, volume-aware where
 * the caller knows the volume), the file the handler will actually open
 * (`target`, after any relink) must exist, and neither a link nor a subst
 * letter may lead it into a protected folder. Returns why not, or null.
 */
export async function playbackRefusal(
  requested: unknown,
  target: string,
  isIndexed: (p: string) => boolean,
  roots: string[]
): Promise<string | null> {
  if (!isSafeLocalPath(requested) || !isSafeLocalPath(target)) return 'Invalid file path'
  if (!isIndexed(requested)) return 'Not a file in your library'
  if (!(await canonicalPath(target))) return 'File not found'
  if (await leadsIntoProtected(target, roots)) return 'Not a file DiskFrame can open'
  return null
}
