import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { parseGazetteer, nameAt, type PlaceName } from './placeNames.ts'

// The shipped cities file (GeoNames, built by scripts/build-gazetteer.mjs).
// verify-pack refuses a build without it; here it is skipped when absent.
const FILE = new URL('../../resources/geo/cities.tsv', import.meta.url)
const G = fs.existsSync(FILE) ? parseGazetteer(fs.readFileSync(FILE, 'utf8')) : null
const skip = G ? false : 'resources/geo/cities.tsv not built'

test('real places are named from the shipped cities file', { skip }, () => {
  const at = (lat: number, lng: number): PlaceName | null => nameAt(G!, lat, lng)
  // Mysore Palace
  assert.equal(at(12.3052, 76.6552)?.name, 'Mysuru')
  // Baga beach, North Goa
  assert.deepEqual([at(15.5553, 73.7517)?.region, at(15.5553, 73.7517)?.country], ['Goa', 'India'])
  // Shibuya crossing
  assert.deepEqual(
    [at(35.6595, 139.7005)?.region, at(35.6595, 139.7005)?.country],
    ['Tokyo', 'Japan']
  )
  // Southern hemisphere: Sydney Opera House, Copacabana
  assert.equal(at(-33.8568, 151.2153)?.country, 'Australia')
  assert.equal(at(-22.9711, -43.1822)?.country, 'Brazil')
  // Western hemisphere: Times Square
  assert.equal(at(40.758, -73.9855)?.country, 'United States')
})

test('open ocean gets no name from the real file - never the nearest one', { skip }, () => {
  assert.equal(nameAt(G!, 0.5, -30), null) // mid-Atlantic
  assert.equal(nameAt(G!, -45, -140), null) // South Pacific
  assert.equal(nameAt(G!, 0, 0), null) // "Null Island"
})
