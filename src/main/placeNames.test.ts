import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseGazetteer, nameAt, labelFor } from './placeNames.ts'

// A slice of the real file's format: name, region, country, lat, lng, population.
const G = parseGazetteer(
  [
    ['Mysuru', 'Karnataka', 'IN', 12.2958, 76.6394, 920550],
    ['Srirangapatna', 'Karnataka', 'IN', 12.4141, 76.7042, 23448],
    ['Panaji', 'Goa', 'IN', 15.4909, 73.8278, 114405],
    ['Calangute', 'Goa', 'IN', 15.5439, 73.7553, 15746],
    ['Candolim', 'Goa', 'IN', 15.5181, 73.7624, 8596],
    ['Chikkaballapur', 'Karnataka', 'IN', 13.4355, 77.7315, 63000],
    ['Nandi', 'Karnataka', 'IN', 13.3833, 77.6833, 3000],
    ['Tokyo', 'Tokyo', 'JP', 35.6895, 139.6917, 8336599],
    ['Sydney', 'New South Wales', 'AU', -33.8679, 151.2073, 4627345],
    ['Rio de Janeiro', 'Rio de Janeiro', 'BR', -22.9064, -43.1822, 6747815],
    ['Leicester', 'England', 'GB', 52.6386, -1.1317, 508916],
    ['Suva', 'Central', 'FJ', -18.1416, 178.4419, 77366],
    ['broken line'],
    ['', 'x', 'IN', 1, 1, 1]
  ]
    .map((r) => r.join('\t'))
    .join('\n')
)

test('a photo in a city is named after the city, with region and country', () => {
  assert.deepEqual(nameAt(G, 12.3052, 76.6552), { name: 'Mysuru', locality: null, region: 'Karnataka', country: 'India' })
  assert.equal(nameAt(G, 35.6764, 139.65)?.name, 'Tokyo')
})

test('southern and western hemispheres', () => {
  assert.equal(nameAt(G, -33.8568, 151.2153)?.country, 'Australia')
  assert.equal(nameAt(G, -22.9519, -43.2105)?.name, 'Rio de Janeiro')
  assert.equal(nameAt(G, 52.6369, -1.1398)?.name, 'Leicester')
})

test('a village next to the spot is kept as the locality under the town', () => {
  const p = nameAt(G, 15.518, 73.762) // Candolim beach
  assert.equal(p?.name, 'Calangute')
  assert.equal(p?.locality, 'Candolim')
  const nandi = nameAt(G, 13.3702, 77.6835) // Nandi Hills
  assert.equal(nandi?.name, 'Chikkaballapur')
  assert.equal(nandi?.locality, 'Nandi')
})

test('nothing named close enough means no name - never the nearest name we happen to have', () => {
  assert.equal(nameAt(G, 14, 70), null) // Arabian Sea
  assert.equal(nameAt(G, 12.9, 75.9), null) // ~75 km from Mysuru
  assert.equal(nameAt(G, 0, 0), null)
})

test('the antimeridian does not hide a town on the other side', () => {
  assert.equal(nameAt(G, -18.15, 178.5)?.name, 'Suva')
})

test('an event is named after the town most of its photos are in', () => {
  const mysuru = Array.from({ length: 8 }, () => [12.3052, 76.6552] as const)
  const srp = Array.from({ length: 2 }, () => [12.4216, 76.6935] as const)
  assert.deepEqual(labelFor(G, [...mysuru, ...srp]), { title: 'Mysuru', detail: 'Karnataka, India' })
  assert.equal(labelFor(G, [...mysuru.slice(0, 5), ...Array.from({ length: 5 }, () => [12.4216, 76.6935] as const)])?.title, 'Mysuru & Srirangapatna')
})

test('an event mostly far from anything named has no place name', () => {
  const sea = Array.from({ length: 6 }, () => [14, 70] as const)
  assert.equal(labelFor(G, [...sea, [12.3052, 76.6552]]), null)
  assert.equal(labelFor(G, []), null)
})

test('an empty or missing cities file names nothing', () => {
  assert.equal(nameAt(parseGazetteer(''), 12.3, 76.65), null)
})
