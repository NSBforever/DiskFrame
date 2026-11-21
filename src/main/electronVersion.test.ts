// Security finding E-0: DiskFrame shipped Electron 39 after it left support,
// with published Chromium/Electron advisories. Electron supports the latest
// three majors; when a new major ships, raise SUPPORTED_FLOOR and upgrade.
// (Schedule: https://releases.electronjs.org/schedule)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const SUPPORTED_FLOOR = 43

const major = (v: string): number => Number(v.replace(/^[^\d]*/, '').split('.')[0])
const read = (p: string): { version?: string; devDependencies?: Record<string, string> } =>
  JSON.parse(readFileSync(join(process.cwd(), p), 'utf8'))

test('package.json asks for a supported Electron major', () => {
  assert.ok(major(read('package.json').devDependencies?.electron ?? '0') >= SUPPORTED_FLOOR)
})

test('the installed Electron is a supported major', () => {
  assert.ok(major(read('node_modules/electron/package.json').version ?? '0') >= SUPPORTED_FLOOR)
})
