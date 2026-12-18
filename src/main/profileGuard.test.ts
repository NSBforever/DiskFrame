import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isRealProfile, PROFILES } from './profileGuard.ts'

test('a test build refuses the installed profiles, in any spelling, and nothing else', () => {
  const appData = mkdtempSync(join(tmpdir(), 'df-appdata-'))
  try {
    mkdirSync(join(appData, PROFILES.direct))
    mkdirSync(join(appData, PROFILES.store))
    const real = join(appData, PROFILES.direct)
    assert.equal(isRealProfile(real, appData), true)
    assert.equal(isRealProfile(real + '\\', appData), true, 'trailing separator')
    assert.equal(isRealProfile(real.toUpperCase(), appData), true, 'case')
    assert.equal(isRealProfile(join(real, 'sub'), appData), true, 'inside the profile')
    assert.equal(isRealProfile(join(appData, PROFILES.store), appData), true, 'Store profile')
    const link = join(appData, 'link-to-real')
    symlinkSync(real, link, 'junction')
    assert.equal(isRealProfile(link, appData), true, 'a junction into the real profile')

    assert.equal(isRealProfile(join(appData, PROFILES.test), appData), false, 'the test profile')
    assert.equal(
      isRealProfile(join(appData, 'diskframe2'), appData),
      false,
      'a name that only starts the same'
    )
    assert.equal(isRealProfile('C:\\dfperf\\ud\\sec4', appData), false, 'a scratch profile')
  } finally {
    rmSync(appData, { recursive: true, force: true })
  }
})
