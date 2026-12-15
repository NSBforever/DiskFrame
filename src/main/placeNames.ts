/**
 * Offline place names: the nearest town or city to a position, from a cities
 * file bundled with the app (resources/geo/cities.tsv, built from GeoNames by
 * scripts/build-gazetteer.mjs). Nothing is looked up online and no position
 * leaves the machine.
 *
 * A name is given only when it is close enough to be true. Further than that,
 * there is no name and the caller says when instead - never a guess.
 *
 * File format, one place per line, tab-separated:
 *   name, region (admin1), ISO country code, lat, lng, population
 */
import { haversineM } from './discovery.ts'

export interface Gazetteer {
  /** 1° cells -> indexes into the arrays below. */
  cells: Map<number, number[]>
  name: string[]
  region: string[]
  country: string[]
  lat: Float64Array
  lng: Float64Array
  pop: Uint32Array
}

export interface PlaceName {
  /** The town or city: "Mysuru". */
  name: string
  /** A smaller place inside or next to it, when there is one closer: "Calangute". */
  locality: string | null
  region: string | null
  country: string | null
}

/** A town is the label within this distance. */
export const CITY_KM = 30
/** Population that makes a place a town rather than a neighbourhood or village. */
export const CITY_POP = 15_000
/** Any named place (village, neighbourhood) labels a spot this close, when no town does. */
export const LOCALITY_KM = 5

const cellKey = (lat: number, lng: number): number =>
  (Math.floor(lat) + 90) * 400 + (Math.floor(lng) + 180)

export function parseGazetteer(text: string): Gazetteer {
  const lines = text.split('\n')
  const g: Gazetteer = {
    cells: new Map(),
    name: [],
    region: [],
    country: [],
    lat: new Float64Array(lines.length),
    lng: new Float64Array(lines.length),
    pop: new Uint32Array(lines.length)
  }
  let i = 0
  for (const line of lines) {
    const f = line.split('\t')
    if (f.length < 6) continue
    const lat = Number(f[3])
    const lng = Number(f[4])
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || !f[0]) continue
    g.name.push(f[0])
    g.region.push(f[1])
    g.country.push(f[2])
    g.lat[i] = lat
    g.lng[i] = lng
    g.pop[i] = Math.max(0, Math.min(4e9, Number(f[5]) || 0))
    const k = cellKey(lat, lng)
    const c = g.cells.get(k)
    if (c) c.push(i)
    else g.cells.set(k, [i])
    i++
  }
  return g
}

const countryNames = (() => {
  try {
    return new Intl.DisplayNames(['en'], { type: 'region' })
  } catch {
    return null
  }
})()
function countryName(code: string): string | null {
  if (!/^[A-Z]{2}$/.test(code)) return null
  try {
    return countryNames?.of(code) ?? code
  } catch {
    return code
  }
}

/** Nearest place passing `ok` within `maxM`, searching the 1° cells around the position. */
function nearest(
  g: Gazetteer,
  lat: number,
  lng: number,
  maxM: number,
  ok: (i: number) => boolean
): { i: number; m: number } | null {
  const dLat = Math.ceil(maxM / 111_000)
  const dLng = Math.min(
    180,
    Math.ceil(maxM / (111_000 * Math.max(0.05, Math.cos((lat * Math.PI) / 180))))
  )
  let best: { i: number; m: number } | null = null
  for (let y = Math.floor(lat) - dLat; y <= Math.floor(lat) + dLat; y++) {
    if (y < -90 || y > 89) continue
    for (let x = Math.floor(lng) - dLng; x <= Math.floor(lng) + dLng; x++) {
      const wx = ((((x + 180) % 360) + 360) % 360) - 180 // across the antimeridian
      for (const i of g.cells.get(cellKey(y, wx)) ?? []) {
        if (!ok(i)) continue
        const m = haversineM({ lat, lng }, { lat: g.lat[i], lng: g.lng[i] })
        if (m <= maxM && (!best || m < best.m)) best = { i, m }
      }
    }
  }
  return best
}

/** The place name for one position, or null when nothing named is close enough. */
export function nameAt(g: Gazetteer, lat: number, lng: number): PlaceName | null {
  const city = nearest(g, lat, lng, CITY_KM * 1000, (i) => g.pop[i] >= CITY_POP)
  const local = nearest(g, lat, lng, LOCALITY_KM * 1000, () => true)
  const main = city ?? local
  if (!main) return null
  const i = main.i
  return {
    name: g.name[i],
    locality:
      city && local && g.name[local.i] !== g.name[i] && local.m < city.m ? g.name[local.i] : null,
    region: g.region[i] || null,
    country: countryName(g.country[i])
  }
}

/**
 * A label for a group of positions (an event's photos): the town most of them
 * were taken in, or the two most common when it is split between them. Null
 * when most positions have no name - an event in the middle of nowhere gets a
 * date, not the nearest name we happen to have.
 */
export function labelFor(
  g: Gazetteer,
  spots: readonly (readonly [number, number])[]
): { title: string; detail: string | null } | null {
  if (!spots.length) return null
  const tally = new Map<string, { n: number; p: PlaceName }>()
  let named = 0
  for (const [lat, lng] of spots) {
    const p = nameAt(g, lat, lng)
    if (!p) continue
    named++
    const k = `${p.name}|${p.region}|${p.country}`
    const t = tally.get(k)
    if (t) t.n++
    else tally.set(k, { n: 1, p })
  }
  if (named < spots.length / 2) return null
  const top = [...tally.values()].sort((a, b) => b.n - a.n)
  const [a, b] = top
  const where = (p: PlaceName): string | null =>
    [p.region, p.country].filter(Boolean).join(', ') || null
  if (a.n >= named * 0.6 || !b) {
    return {
      title: a.p.name,
      detail: [a.p.locality, where(a.p)].filter(Boolean).join(' · ') || null
    }
  }
  return { title: `${a.p.name} & ${b.p.name}`, detail: where(a.p) }
}
