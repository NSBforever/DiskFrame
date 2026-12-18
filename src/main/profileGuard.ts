import { realpathSync } from 'fs'
import { resolve, sep } from 'path'

/** Profile folder names under %APPDATA%. */
export const PROFILES = {
  /** The direct download (NSIS installer, portable). */
  direct: 'diskframe',
  /** A Microsoft Store copy (see appProfile.ts). */
  store: 'diskframe-store',
  /** Test builds (scripts/build-test.cjs), which never open the two above. */
  test: 'diskframe-inttest'
} as const

const canonical = (p: string): string => {
  let r = resolve(p)
  try {
    r = realpathSync.native(r)
  } catch {
    // Not created yet: compare as given.
  }
  return r.replace(/[\\/]+$/, '').toLowerCase()
}

/**
 * Whether a profile folder is, or is inside, the profile of an installed
 * DiskFrame (direct download or Store). Long, short (8.3) and linked forms of
 * the same folder compare equal once the folder exists.
 */
export function isRealProfile(userData: string, appData: string): boolean {
  const dir = canonical(userData)
  return [PROFILES.direct, PROFILES.store].some((name) => {
    const real = canonical(resolve(appData, name))
    return dir === real || dir.startsWith(real + sep)
  })
}
