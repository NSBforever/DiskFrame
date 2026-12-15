import type { MapBounds } from './libraryQuery'
import type { MapCluster } from './libraryReads'

/** The globe camera, as globe.gl reports it. */
export interface GlobeCamera {
  lat: number
  lng: number
  altitude: number
}

export const WORLD: MapBounds = { minLat: -90, maxLat: 90, minLng: -180, maxLng: 180 }
/** Far enough out to see a whole hemisphere. */
export const WHOLE_GLOBE_ALT = 2.4

/** A pin's identity: the cells it stands for at the cell size it was made with - never its index in a list. */
export const pinKey = (c: Pick<MapCluster, 'cell' | 'ids' | 'count' | 'thumb'>): string =>
  `${c.cell}:${c.ids.join(',')}:${c.count}:${c.thumb ?? ''}`

/**
 * The flat map's box. Leaflet's west/east run past ±180 when the map is panned
 * across the antimeridian; a box like that matched nothing, so ask for every
 * longitude instead (MAX_CLUSTERS still bounds the answer).
 */
export function flatBox(south: number, west: number, north: number, east: number): MapBounds {
  const wraps = east - west >= 360 || west < -180 || east > 180
  return {
    minLat: Math.max(-90, south),
    maxLat: Math.min(90, north),
    minLng: wraps ? -180 : west,
    maxLng: wraps ? 180 : east
  }
}

/**
 * The globe camera as a map zoom (for the cell size) and the box worth asking for.
 * globe.gl's camera sees 50° vertically, so the ground in view is about
 * 2 * tan(25°) * altitude Earth radii high: 53.4 * altitude degrees across
 * `heightPx` pixels. The flat map's zoom with the same degrees per pixel is
 * what makes a globe pin cover the same ground as a flat-map pin.
 */
export function globeQuery(p: GlobeCamera, heightPx = 800): { zoom: number; bbox: MapBounds } {
  const alt = Math.max(0.0005, p.altitude)
  const zoom = Math.max(
    1,
    Math.min(14, Math.log2((Math.max(200, heightPx) * 360) / (256 * 53.4 * alt)))
  )
  // From far away the whole visible hemisphere is in view.
  if (alt >= 1.2) return { zoom, bbox: WORLD }
  // Half the ground in view, with a little margin; the view is about twice as wide as high.
  const latSpan = Math.min(90, alt * 30)
  const lngSpan = Math.min(180, (latSpan * 2) / Math.max(0.1, Math.cos((p.lat * Math.PI) / 180)))
  return { zoom, bbox: flatBox(p.lat - latSpan, p.lng - lngSpan, p.lat + latSpan, p.lng + lngSpan) }
}

/** A camera altitude that shows a box of this size. */
export function altitudeFor(b: MapBounds): number {
  const span = Math.max(
    b.maxLat - b.minLat,
    (b.maxLng - b.minLng) * Math.cos((((b.minLat + b.maxLat) / 2) * Math.PI) / 180)
  )
  return Math.max(0.03, Math.min(WHOLE_GLOBE_ALT, (span / 60) * 1.6 + 0.03))
}

/**
 * Whether a point is on the side of the Earth the camera sees. Pins behind
 * the horizon are hidden, and must not be merged with the ones in front.
 */
export function facesCamera(p: GlobeCamera, lat: number, lng: number): boolean {
  const r = Math.PI / 180
  const cos =
    Math.sin(p.lat * r) * Math.sin(lat * r) +
    Math.cos(p.lat * r) * Math.cos(lat * r) * Math.cos((lng - p.lng) * r)
  // The horizon seen from altitude h (in Earth radii) is acos(1 / (1 + h)) from the point below.
  return cos > 1 / (1 + Math.max(0, p.altitude))
}
