import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  transferPhase,
  transferHeadline,
  percentDone,
  measuredSpeed,
  formatSpeed,
  folderName,
  failureReason,
  sourceFolder,
  renamedNote,
  type TransferEvent,
  type TransferResult
} from './transferProgress.ts'

const ev: TransferEvent = {
  completed: 3,
  total: 10,
  currentFile: 'a.jpg',
  active: true,
  failed: 0,
  bytesWritten: 0,
  paused: false,
  pausedMs: 0,
  renamed: 0
}
const res = (ok: number, failed: number, cancelled = 0): TransferResult => ({
  success: Array.from({ length: ok }, (_, i) => `C:\\s\\${i}.jpg`),
  failed: Array.from({ length: failed }, (_, i) => ({
    path: `C:\\s\\f${i}.jpg`,
    error: 'Access denied'
  })),
  cancelled,
  renamed: 0
})
const phase = (o: Partial<Parameters<typeof transferPhase>[0]>): string =>
  transferPhase({
    total: 10,
    event: null,
    result: null,
    error: false,
    stopping: false,
    pausing: false,
    ...o
  })

test('phase follows the events and the result, never ahead of them', () => {
  assert.equal(phase({}), 'preparing')
  assert.equal(phase({ event: ev }), 'transferring')
  assert.equal(phase({ event: ev, stopping: true }), 'stopping')
  assert.equal(phase({ result: res(10, 0) }), 'completed')
  assert.equal(phase({ result: res(7, 3) }), 'partial')
  assert.equal(phase({ result: res(0, 10) }), 'failed')
  assert.equal(phase({ result: res(4, 0, 6), stopping: true }), 'cancelled')
  // Cancel pressed during the last file: the result decides.
  assert.equal(phase({ result: res(10, 0), stopping: true }), 'completed')
  assert.equal(phase({ event: ev, error: true }), 'interrupted')
})

test('success is never claimed for files that are not accounted for', () => {
  // Fewer successes than files, and no failure reported: still not success.
  assert.equal(phase({ result: res(9, 0) }), 'partial')
  // An empty result (refused before any file) is a failure.
  assert.equal(phase({ result: res(0, 0) }), 'failed')
})

test('headlines carry the real counts', () => {
  assert.equal(transferHeadline('completed', 'copy', 1, res(1, 0), 1).title, '1 file copied')
  assert.equal(
    transferHeadline('partial', 'move', 10, res(7, 3), 10).title,
    '7 succeeded, 3 failed'
  )
  assert.equal(
    transferHeadline('cancelled', 'copy', 10, res(4, 1, 5), 5).detail,
    '4 copied · 5 left where they were · 1 failed'
  )
  assert.equal(transferHeadline('failed', 'copy', 10, res(0, 10), 10).detail, 'Access denied')
  assert.equal(transferHeadline('transferring', 'move', 88, null, 5).title, 'Moving 88 files')
})

test('percent reaches 100 only when the last file is done', () => {
  assert.equal(percentDone(0, 88), 0)
  assert.equal(percentDone(87, 88), 98)
  assert.equal(percentDone(199, 200), 99)
  assert.equal(percentDone(88, 88), 100)
  assert.equal(percentDone(0, 0), 0)
})

test('speed needs written bytes and at least a second', () => {
  assert.equal(measuredSpeed(0, 5000), null)
  assert.equal(measuredSpeed(5e6, 900), null)
  assert.equal(measuredSpeed(10e6, 2000), 5e6)
  assert.equal(formatSpeed(5 * 1024 * 1024), '5.0 MB/s')
  assert.equal(formatSpeed(512), '512 B/s')
  assert.equal(formatSpeed(150 * 1024), '150 KB/s')
})

test('folder names', () => {
  assert.equal(folderName('D:\\Photos\\Holiday'), 'Holiday')
  assert.equal(folderName('D:\\'), 'D:')
  assert.deepEqual(sourceFolder(['C:\\Pics\\2024\\a.jpg', 'C:\\Pics\\2024\\b.jpg']), {
    name: '2024',
    path: 'C:\\Pics\\2024',
    folders: 1
  })
  assert.deepEqual(sourceFolder(['C:\\Pics\\2024\\a.jpg', 'c:\\pics\\2023\\b.jpg']), {
    name: 'Pics',
    path: 'C:\\Pics',
    folders: 2
  })
  assert.deepEqual(sourceFolder(['C:\\a.jpg', 'C:\\x\\b.jpg']), {
    name: 'C:',
    path: 'C:\\',
    folders: 2
  })
  assert.equal(sourceFolder(['C:\\a\\1.jpg', 'D:\\b\\2.jpg']).name, 'Several drives')
})

test('failure reasons in plain words', () => {
  assert.equal(
    failureReason("EBUSY: resource busy or locked, copyfile 'a' -> 'b'"),
    'In use by another app'
  )
  assert.equal(failureReason('EPERM: operation not permitted, unlink'), 'Access denied')
  assert.equal(
    failureReason('Destination folder does not exist or cannot be opened'),
    'Destination folder does not exist or cannot be opened'
  )
})

test('pause waits for the current file, and says so until it has', () => {
  assert.equal(phase({ event: ev, pausing: true }), 'pausing')
  assert.equal(phase({ event: { ...ev, paused: true }, pausing: true }), 'paused')
  // Resumed: the last event may still say paused until the next one arrives.
  assert.equal(phase({ event: { ...ev, paused: true }, pausing: false }), 'transferring')
  // Stopping wins over pausing; a result wins over both.
  assert.equal(phase({ event: { ...ev, paused: true }, pausing: true, stopping: true }), 'stopping')
  assert.equal(phase({ result: res(4, 0, 6), pausing: true }), 'cancelled')
  assert.equal(transferHeadline('paused', 'copy', 10, null, 3).title, 'Paused after 3 of 10 files')
})

test('time spent paused is not counted in the speed', () => {
  // 10 MB in 12 s of which 10 s were paused: 5 MB/s, not 0.8 MB/s.
  assert.equal(measuredSpeed(10e6, 12_000 - 10_000), 5e6)
})

test('files saved under a new name are reported, never hidden', () => {
  assert.equal(renamedNote(0), '')
  assert.equal(
    renamedNote(1),
    '1 file was saved as “name (1)” because that name was already taken there. Nothing was overwritten.'
  )
  assert.match(renamedNote(3), /^3 files were saved as/)
})
