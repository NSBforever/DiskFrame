import { realpathSync } from 'fs'
import { basename, dirname, join, resolve, sep } from 'path'

/** Profile folder names under %APPDATA%. */
export const PROFILES = {
  /** The direct download (NSIS installer, portable). */
  direct: 'diskframe',
  /** A Microsoft Store copy (see appProfile.ts). */
  store: 'diskframe-store',
  /** Test builds (scripts/build-test.cjs), which never open the two above. */
  test: 'diskframe-inttest'
} as const

// The nearest folder that exists is resolved (long name, links followed) and
// the rest kept as given: a not-yet-created folder spelled in 8.3 form
// (C:\Users\RUNNER~1\...\diskframe\sub) still compares in long form.
const canonical = (p: string): string => {
  let head = resolve(p)
  const rest: string[] = []
  for (;;) {
    try {
      head = realpathSync.native(head)
      break
    } catch {
      const parent = dirname(head)
      if (parent === head) break // nothing on the path exists: compare as given
      rest.unshift(basename(head))
      head = parent
    }
  }
  return join(head, ...rest)
    .replace(/[\\/]+$/, '')
    .toLowerCase()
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
