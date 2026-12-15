/**
 * What counts as a real position. Shared by ingestion (photos and videos), the
 * map, Places and discovery, so a file is either located everywhere or nowhere.
 *
 * (0, 0) is a GPS chip's "no fix" rather than a photo taken in the Gulf of
 * Guinea; NaN and out-of-range values come from broken EXIF rationals.
 */
export function validPosition(lat: unknown, lng: unknown): { lat: number; lng: number } | null {
  if (typeof lat !== 'number' || typeof lng !== 'number') return null
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null
  if (lat === 0 && lng === 0) return null
  return { lat, lng }
}

/** validPosition in SQL, for rows stored before ingestion checked (nothing is rewritten). */
export const VALID_GPS_SQL =
  'lat IS NOT NULL AND lng IS NOT NULL AND lat BETWEEN -90 AND 90 AND lng BETWEEN -180 AND 180 AND NOT (lat = 0 AND lng = 0)'
