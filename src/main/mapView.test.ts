import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pinKey, flatBox, globeQuery, altitudeFor, facesCamera, WORLD } from './mapView.ts'

const inBox = (b: ReturnType<typeof flatBox>, lat: number, lng: number): boolean =>
  lat >= b.minLat && lat <= b.maxLat && lng >= b.minLng && lng <= b.maxLng

test('a pin is known by its cells, not by where it sits in a list', () => {
  const a = { cell: 0.5, ids: [12, 13], count: 40, thumb: 't/a.jpg' }
  assert.equal(pinKey(a), pinKey({ ...a, ids: [12, 13] }))
  assert.notEqual(pinKey(a), pinKey({ ...a, ids: [12] }))
  assert.notEqual(pinKey(a), pinKey({ ...a, cell: 0.25 }))
  assert.notEqual(pinKey(a), pinKey({ ...a, count: 41 }))
})

test('a flat box panned across the antimeridian asks for every longitude', () => {
  assert.deepEqual(flatBox(-20, 170, 10, 190), {
    minLat: -20,
    maxLat: 10,
    minLng: -180,
    maxLng: 180
  })
  assert.deepEqual(flatBox(-100, -10, 100, 10), {
    minLat: -90,
    maxLat: 90,
    minLng: -10,
    maxLng: 10
  })
})

test('the globe camera asks for the places it can see, in every hemisphere', () => {
  assert.deepEqual(globeQuery({ lat: 10, lng: 20, altitude: 2.4 }).bbox, WORLD)
  const places: [string, number, number][] = [
    ['Tokyo', 35.68, 139.69],
    ['Sydney', -33.87, 151.21],
    ['Rio', -22.91, -43.17],
    ['New York', 40.71, -74.01],
    ['Mysuru', 12.3, 76.64]
  ]
  // From one Earth radius up on an 800 px view, a pin covers what it would at flat-map zoom ~2.4.
  assert.ok(Math.abs(globeQuery({ lat: 0, lng: 0, altitude: 1 }, 800).zoom - Math.log2(800 * 360 / (256 * 53.4))) < 1e-9)
  for (const [name, lat, lng] of places) {
    const near = globeQuery({ lat, lng, altitude: 0.3 })
    assert.ok(inBox(near.bbox, lat, lng), `${name} in its own view`)
    // Closer in means a finer cell size.
    assert.ok(globeQuery({ lat, lng, altitude: 0.05 }).zoom > near.zoom, name)
  }
  // Fiji, looking across 180°: both sides are asked for.
  const fiji = globeQuery({ lat: -17.7, lng: 179, altitude: 0.3 }).bbox
  assert.ok(inBox(fiji, -17.7, 179) && inBox(fiji, -17.7, -179.5))
})

test('framing a bigger box flies higher', () => {
  const town = altitudeFor({ minLat: 12.2, maxLat: 12.4, minLng: 76.5, maxLng: 76.7 })
  const state = altitudeFor({ minLat: 11, maxLat: 18, minLng: 74, maxLng: 78 })
  const world = altitudeFor(WORLD)
  assert.ok(town < state && state < world)
  assert.ok(world <= 2.4 && town >= 0.03)
})

test('only the side of the Earth facing the camera counts as seen', () => {
  const overIndia = { lat: 15, lng: 77, altitude: 2.4 }
  assert.ok(facesCamera(overIndia, 12.3, 76.64), 'Mysuru')
  assert.ok(facesCamera(overIndia, 35.68, 139.69), 'Tokyo, near the limb')
  assert.ok(!facesCamera(overIndia, -22.91, -43.17), 'Rio is behind')
  assert.ok(!facesCamera(overIndia, 40.71, -74.01), 'New York is behind')
  // Closer in, less of the Earth is in view.
  assert.ok(!facesCamera({ ...overIndia, altitude: 0.1 }, 35.68, 139.69))
})
