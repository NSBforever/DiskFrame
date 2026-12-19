import { test } from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import {
  parseExifOffset,
  wallAtOffset,
  fsEarliest,
  videoCaptureTime,
  firstTagValues
} from './captureTime.ts'
import { readPhotoMeta } from './photoGps.ts'

test('EXIF offsets parse to minutes east of UTC', () => {
  assert.equal(parseExifOffset('+05:30'), 330)
  assert.equal(parseExifOffset('-08:00'), -480)
  assert.equal(parseExifOffset('+0900'), 540)
  assert.equal(parseExifOffset('+00:00'), 0)
  for (const bad of [undefined, null, '', 'Z', '5:30', '+25:00', 330]) assert.equal(parseExifOffset(bad), null, String(bad))
})

test('a wall-clock time is placed at its own offset, whatever zone this runs in', () => {
  const wall = new Date(2026, 10, 18, 10, 15, 0) // 10:15 on the clock that took it
  assert.equal(wallAtOffset(wall, 540).toISOString(), '2026-11-18T01:15:00.000Z', 'Tokyo')
  assert.equal(wallAtOffset(wall, 330).toISOString(), '2026-11-18T04:45:00.000Z', 'India')
  assert.equal(wallAtOffset(wall, -480).toISOString(), '2026-11-18T18:15:00.000Z', 'California')
})

test('the filesystem date is the earlier of creation and modification', () => {
  const t = Date.parse('2026-11-18T05:00:00Z')
  assert.deepEqual(fsEarliest(t, t + 86_400_000), { ms: t, source: 'mtime' }, 'a copy: created later than modified')
  assert.deepEqual(fsEarliest(t, t - 600_000), { ms: t - 600_000, source: 'birthtime' }, 'a recording: created when it started')
  assert.deepEqual(fsEarliest(t, t - 1000), { ms: t, source: 'mtime' }, 'within rounding slack')
  assert.deepEqual(fsEarliest(t, 0), { ms: t, source: 'mtime' }, 'no creation time')
  assert.deepEqual(fsEarliest(t, null), { ms: t, source: 'mtime' })
})

// Tag shapes copied from real files on the owner's drive (ffprobe -show_format).
test('an iPhone video transferred to a PC is dated by its capture, not the transfer', () => {
  // G:\Pondy\IMG_1204.mov: creation_time is when iOS transcoded it for the
  // transfer (8 days after mtime); the photos either side were taken on the 20th.
  const mtime = Date.parse('2026-11-20T20:03:27Z')
  const t = videoCaptureTime(
    {
      creation_time: '2026-11-28T08:05:31.000000Z',
      'com.apple.quicktime.creationdate': '2026-11-21T01:33:20+0530'
    },
    undefined,
    mtime
  )
  assert.equal(t?.date.toISOString(), '2026-11-20T20:03:20.000Z')
  assert.equal(t?.offsetMin, 330)
})

test('Apple creation dates parse with either offset spelling', () => {
  const a = videoCaptureTime(
    {
      'com.apple.quicktime.creationdate': '2023-04-20T01:27:03-07:00',
      creation_time: '2025-10-22T08:28:42.000000Z'
    },
    undefined,
    null
  )
  assert.equal(a?.date.toISOString(), '2023-04-20T08:27:03.000Z')
  assert.equal(a?.offsetMin, -420)
  const z = videoCaptureTime(
    { 'com.apple.quicktime.creationdate': '2023-04-20T08:27:03Z' },
    undefined,
    null
  )
  assert.equal(z?.date.toISOString(), '2023-04-20T08:27:03.000Z')
  assert.equal(z?.offsetMin, null, 'Z says UTC, not where it was taken')
})

test('a video without the Apple tag still uses creation_time, format before stream', () => {
  const t = videoCaptureTime(
    { creation_time: '2024-06-14T09:23:29.000000Z' },
    { creation_time: '2001-01-01T00:00:00Z' },
    Date.parse('2024-06-14T09:30:00Z')
  )
  assert.equal(t?.date.toISOString(), '2024-06-14T09:23:29.000Z')
  assert.equal(t?.offsetMin, null)
  const s = videoCaptureTime({}, { creation_time: '2024-06-14T09:23:29Z' }, null)
  assert.equal(s?.date.toISOString(), '2024-06-14T09:23:29.000Z')
})

test('a creation_time a day or more after the file was last written is not a capture time', () => {
  const mtime = Date.parse('2026-11-20T20:03:27Z')
  assert.equal(videoCaptureTime({ creation_time: '2026-11-28T08:05:31Z' }, undefined, mtime), null)
  // A camera writing local wall time as UTC is hours out, not days: kept.
  assert.ok(videoCaptureTime({ creation_time: '2026-11-21T01:33:27Z' }, undefined, mtime))
})

test('unusable video tags give no capture time', () => {
  assert.equal(videoCaptureTime(undefined, undefined, null), null)
  assert.equal(videoCaptureTime({ creation_time: 'garbage' }, undefined, null), null)
  // A malformed Apple tag falls back to creation_time rather than failing.
  const t = videoCaptureTime(
    { 'com.apple.quicktime.creationdate': 'yesterday', creation_time: '2024-06-14T09:23:29Z' },
    undefined,
    null
  )
  assert.equal(t?.date.toISOString(), '2024-06-14T09:23:29.000Z')
})

async function jpegWithExif(exif: Record<string, string>): Promise<Buffer> {
  return sharp({ create: { width: 8, height: 8, channels: 3, background: '#808080' } }).jpeg().withExif({ IFD2: exif }).toBuffer()
}

test('a photo taken in Tokyo is stored at its real instant, not this machine\'s', async () => {
  // Regression: exifr ignores OffsetTimeOriginal, so this came out as 10:15
  // in whatever zone DiskFrame ran in (04:45Z at UTC+5:30).
  const m = await readPhotoMeta(await jpegWithExif({ DateTimeOriginal: '2026:11:18 10:15:00', OffsetTimeOriginal: '+09:00' }))
  assert.equal(m.date?.toISOString(), '2026-11-18T01:15:00.000Z')
  assert.equal(m.offsetMin, 540)
})

test('a photo with no recorded offset keeps the old local reading', async () => {
  const m = await readPhotoMeta(await jpegWithExif({ DateTimeOriginal: '2026:11:18 10:15:00' }))
  assert.equal(m.date?.getTime(), new Date(2026, 10, 18, 10, 15, 0).getTime())
  assert.equal(m.offsetMin, null)
})

// ffprobe 9 joins a repeated tag with ';'; ffprobe 4 printed one value.
test('a repeated video tag still gives its capture time', () => {
  const tags = firstTagValues({
    creation_time: '2020-05-01T10:00:00.000000Z;2020-05-01T10:00:00Z',
    'com.apple.quicktime.location.ISO6709': '+10.0000+020.0000/;+10.0000+020.0000/'
  })
  assert.equal(tags?.['com.apple.quicktime.location.ISO6709'], '+10.0000+020.0000/')
  assert.equal(
    videoCaptureTime(tags, undefined, null)?.date.toISOString(),
    '2020-05-01T10:00:00.000Z'
  )
  assert.equal(
    videoCaptureTime(
      { creation_time: '2020-05-01T10:00:00.000000Z;2020-05-01T10:00:00Z' },
      undefined,
      null
    ),
    null,
    'unnormalised it would be lost'
  )
  assert.equal(firstTagValues(undefined), undefined)
})
