import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'fs'
import * as os from 'os'
import { join } from 'path'
import { copyToFreeName, partJournal } from './partFiles.ts'

const root = fs.mkdtempSync(join(os.tmpdir(), 'df-parts-'))
test.after(() => fs.rmSync(root, { recursive: true, force: true }))

let n = 0
function setup(): { dir: string; src: string; journalFile: string } {
  const dir = join(root, `case${n++}`)
  fs.mkdirSync(join(dir, 'dest'), { recursive: true })
  const src = join(dir, 'IMG_1.JPG')
  fs.writeFileSync(src, Buffer.alloc(4096, 7))
  return { dir: join(dir, 'dest'), src, journalFile: join(dir, 'pending-parts.json') }
}
const dfparts = (dir: string): string[] => fs.readdirSync(dir).filter((f) => f.endsWith('.dfpart'))

test('a completed copy lands under its real name and leaves nothing journaled', async () => {
  const { dir, src, journalFile } = setup()
  const j = partJournal(journalFile)
  const dest = await copyToFreeName(src, dir, j)
  assert.equal(dest, join(dir, 'IMG_1.JPG'))
  assert.deepEqual(fs.readFileSync(dest), fs.readFileSync(src))
  assert.deepEqual(dfparts(dir), [])
  assert.deepEqual(j.pending(), [])
  assert.deepEqual(JSON.parse(fs.readFileSync(journalFile, 'utf8')), [])
})

test('a name already taken is never overwritten', async () => {
  const { dir, src, journalFile } = setup()
  fs.writeFileSync(join(dir, 'IMG_1.JPG'), 'mine')
  const dest = await copyToFreeName(src, dir, partJournal(journalFile))
  assert.equal(dest, join(dir, 'IMG_1 (1).JPG'))
  assert.equal(fs.readFileSync(join(dir, 'IMG_1.JPG'), 'utf8'), 'mine')
})

test('a copy that fails midway while the destination is there leaves no part and no real-name file', async () => {
  const { dir, src, journalFile } = setup()
  const j = partJournal(journalFile)
  const halfThenFail = async (_from: string, to: string): Promise<void> => {
    fs.writeFileSync(to, Buffer.alloc(2048, 7))
    throw Object.assign(new Error('read error'), { code: 'EIO' })
  }
  await assert.rejects(copyToFreeName(src, dir, j, halfThenFail), /read error/)
  assert.deepEqual(fs.readdirSync(dir), [])
  assert.deepEqual(j.pending(), [])
})

test('a part on a drive that went away is kept in the journal and deleted once it is back', async () => {
  const { dir, src, journalFile } = setup()
  const away = dir + '-away'
  const j = partJournal(journalFile)
  // The destination folder disappears mid-copy, taking the half-written part with it.
  const unplug = async (_from: string, to: string): Promise<void> => {
    fs.writeFileSync(to, Buffer.alloc(2048, 7))
    fs.renameSync(dir, away)
    throw Object.assign(new Error('gone'), { code: 'ENOENT' })
  }
  await assert.rejects(copyToFreeName(src, dir, j, unplug))
  assert.equal(j.pending().length, 1, 'kept: the folder could not be read')
  assert.equal(await j.sweep(), 0, 'nothing to do while it is away')
  assert.equal(j.pending().length, 1)

  fs.renameSync(away, dir) // plugged back in
  // A restart reads the journal from disk.
  const after = partJournal(journalFile)
  assert.equal(after.pending().length, 1)
  assert.equal(await after.sweep(), 1)
  assert.deepEqual(dfparts(dir), [])
  assert.deepEqual(after.pending(), [])
  assert.deepEqual(JSON.parse(fs.readFileSync(journalFile, 'utf8')), [])
})

test('a part being written right now is not swept', async () => {
  const { dir, src, journalFile } = setup()
  const j = partJournal(journalFile)
  let swept = -1
  const sweepMidCopy = async (from: string, to: string, mode: number): Promise<void> => {
    await fs.promises.copyFile(from, to, mode)
    swept = await j.sweep()
  }
  await copyToFreeName(src, dir, j, sweepMidCopy)
  assert.equal(swept, 0)
  assert.ok(fs.existsSync(join(dir, 'IMG_1.JPG')))
})

test('a journaled path on another volume, or no longer a plain file, is never deleted', async () => {
  const { dir, journalFile } = setup()
  const onOther = join(dir, 'a.JPG.1-1.dfpart')
  const nowADir = join(dir, 'b.JPG.1-2.dfpart')
  fs.writeFileSync(onOther, 'someone else')
  fs.mkdirSync(nowADir)
  const serial = fs.statSync(dir, { bigint: true }).dev.toString()
  fs.writeFileSync(
    journalFile,
    JSON.stringify([
      { path: onOther, serial: serial + '9' }, // the letter now holds a different volume
      { path: nowADir, serial },
      { path: join(dir, 'not-a-part.jpg'), serial } // never written by us: dropped on load
    ])
  )
  const j = partJournal(journalFile)
  assert.deepEqual(j.pending(), [onOther, nowADir])
  assert.equal(await j.sweep(), 0)
  assert.ok(fs.existsSync(onOther))
  assert.ok(fs.statSync(nowADir).isDirectory())
  assert.deepEqual(
    j.pending(),
    [onOther],
    'the other volume may come back; the directory was never ours'
  )
})

test('copies that start or finish during a sweep keep the journal right', async () => {
  const { dir, journalFile } = setup()
  const left = join(dir, 'old.JPG.1-1.dfpart')
  fs.writeFileSync(left, 'x')
  const serial = fs.statSync(dir, { bigint: true }).dev.toString()
  fs.writeFileSync(journalFile, JSON.stringify([{ path: left, serial }]))
  const j = partJournal(journalFile)
  const finishing = join(dir, 'b.JPG.2-2.dfpart')
  await j.begin(finishing)
  const sweep = j.sweep()
  assert.equal(j.sweep(), sweep, 'one sweep at a time')
  const starting = join(dir, 'c.JPG.3-3.dfpart')
  await j.begin(starting)
  await j.end(finishing, true)
  assert.equal(await sweep, 1)
  assert.deepEqual(j.pending(), [starting])
  await j.end(starting, true)
  assert.deepEqual(JSON.parse(fs.readFileSync(journalFile, 'utf8')), [])
})

test('an unreadable journal means nothing to clean up', () => {
  const { journalFile } = setup()
  fs.writeFileSync(journalFile, '{not json')
  assert.deepEqual(partJournal(journalFile).pending(), [])
})
