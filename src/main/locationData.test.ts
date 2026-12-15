import { test } from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { readPhotoMeta } from './photoGps.ts'
import { parseISO6709, parseVideoGpsTags } from './videoGps.ts'
import { validPosition } from './geo.ts'

const close = (a: number | null | undefined, b: number, tol = 1e-4): boolean => typeof a === 'number' && Math.abs(a - b) < tol

async function jpegWithGps(gps: Record<string, string>): Promise<Buffer> {
  return sharp({ create: { width: 8, height: 8, channels: 3, background: '#808080' } })
    .jpeg()
    .withExif({ IFD3: gps })
    .toBuffer()
}

test('photos: known places in all four hemispheres keep their signs', async () => {
  const cases: [string, Record<string, string>, number, number][] = [
    ['Mysuru (N, E)', { GPSLatitudeRef: 'N', GPSLatitude: '12/1 18/1 18/1', GPSLongitudeRef: 'E', GPSLongitude: '76/1 39/1 18/1' }, 12.305, 76.655],
    ['Tokyo (N, E)', { GPSLatitudeRef: 'N', GPSLatitude: '35/1 40/1 35/1', GPSLongitudeRef: 'E', GPSLongitude: '139/1 39/1 0/1' }, 35.6764, 139.65],
    ['Rio (S, W)', { GPSLatitudeRef: 'S', GPSLatitude: '22/1 57/1 7/1', GPSLongitudeRef: 'W', GPSLongitude: '43/1 12/1 38/1' }, -22.9519, -43.2106],
    ['Leicester (N, W)', { GPSLatitudeRef: 'N', GPSLatitude: '52/1 38/1 13/1', GPSLongitudeRef: 'W', GPSLongitude: '1/1 8/1 23/1' }, 52.6369, -1.1397]
  ]
  for (const [name, gps, lat, lng] of cases) {
    const m = await readPhotoMeta(await jpegWithGps(gps))
    assert.ok(close(m.lat, lat) && close(m.lng, lng), `${name}: got ${m.lat}, ${m.lng}`)
  }
})

test('photos: a (0, 0) "no fix" is no position', async () => {
  const m = await readPhotoMeta(await jpegWithGps({ GPSLatitudeRef: 'N', GPSLatitude: '0/1 0/1 0/1', GPSLongitudeRef: 'E', GPSLongitude: '0/1 0/1 0/1' }))
  assert.equal(m.lat, null)
  assert.equal(m.lng, null)
})

test('photos: a broken rational (0/0) is no position, never NaN', async () => {
  const m = await readPhotoMeta(await jpegWithGps({ GPSLatitudeRef: 'N', GPSLatitude: '0/0 0/0 0/0', GPSLongitudeRef: 'E', GPSLongitude: '77/1 0/1 0/1' }))
  assert.equal(m.lat, null)
  assert.equal(m.lng, null)
})

test('videos: ISO 6709 strings as phones write them', () => {
  const ok: [string, number, number][] = [
    ['+12.3052+076.6552/', 12.3052, 76.6552], // Apple, India
    ['+12.3052+076.6552+812.400/', 12.3052, 76.6552], // with altitude
    ['-33.8568+151.2153/', -33.8568, 151.2153], // Sydney
    ['-22.9519-043.2105/', -22.9519, -43.2105], // Rio
    ['+40.7484-073.9857/', 40.7484, -73.9857], // New York
    ['+52.6369-1.1398/', 52.6369, -1.1398], // Leicester, unpadded longitude
    ['+35.6764+139.6500CRSWGS_84/', 35.6764, 139.65], // CRS suffix
    ['+12.3052+076.6552', 12.3052, 76.6552], // no closing slash
    ['+1218.312+07639.312/', 12.3052, 76.6552], // DDMM.mmm form
    ['+121818.72+0763918.72/', 12.3052, 76.6552] // DDMMSS.ss form
  ]
  for (const [s, lat, lng] of ok) {
    const p = parseISO6709(s)
    assert.ok(p && close(p.lat, lat, 1e-3) && close(p.lng, lng, 1e-3), `${s} -> ${JSON.stringify(p)}`)
  }
  for (const bad of ['', 'garbage', '+0000.000+00000.000/', '+0+0/', '+95.0+010.0/', '+10.0+190.0/', '12.3 76.6']) {
    assert.equal(parseISO6709(bad), null, bad)
  }
})

test('videos: GPSLatitude/GPSLongitude tags only when they are plain decimals', () => {
  assert.deepEqual(parseVideoGpsTags({ GPSLatitude: '12.3052', GPSLongitude: '76.6552' }), { lat: 12.3052, lng: 76.6552 })
  assert.deepEqual(parseVideoGpsTags({ GPSLatitude: '33.8568 S', GPSLongitude: '151.2153 E' }), { lat: -33.8568, lng: 151.2153 })
  assert.deepEqual(parseVideoGpsTags({ GPSLatitude: '40.7484 N', GPSLongitude: '73.9857 W' }), { lat: 40.7484, lng: -73.9857 })
  // DMS prose used to be parseFloat'ed into "12" with no hemisphere and no minutes.
  assert.equal(parseVideoGpsTags({ GPSLatitude: `12 deg 18' 18.72" N`, GPSLongitude: `76 deg 39' 18.72" E` }), null)
  assert.equal(parseVideoGpsTags({}), null)
})

test('validPosition', () => {
  assert.deepEqual(validPosition(-0.18, -78.47), { lat: -0.18, lng: -78.47 })
  assert.equal(validPosition(0, 0), null)
  assert.equal(validPosition(NaN, 1), null)
  assert.equal(validPosition(91, 1), null)
  assert.equal(validPosition(1, -181), null)
  assert.equal(validPosition(null, 1), null)
  assert.equal(validPosition('12', '77'), null)
})
