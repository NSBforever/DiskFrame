import { validPosition } from './geo.ts'

type Pos = { lat: number; lng: number }

/**
 * One ISO 6709 coordinate: ±DD(.d), ±DDMM(.m) or ±DDMMSS(.s) for latitude
 * (`degDigits` 2), the same with three degree digits for longitude.
 */
function iso6709Part(s: string, degDigits: 2 | 3): number | null {
  const m = /^([+-])(\d+)(\.\d+)?$/.exec(s)
  if (!m) return null
  const sign = m[1] === '-' ? -1 : 1
  const int = m[2]
  const frac = m[3] ? parseFloat('0' + m[3]) : 0
  let v: number
  if (int.length === degDigits) v = parseInt(int, 10) + frac
  else if (int.length === degDigits + 2)
    v = parseInt(int.slice(0, degDigits), 10) + (parseInt(int.slice(degDigits), 10) + frac) / 60
  else if (int.length === degDigits + 4)
    v =
      parseInt(int.slice(0, degDigits), 10) +
      parseInt(int.slice(degDigits, degDigits + 2), 10) / 60 +
      (parseInt(int.slice(degDigits + 2), 10) + frac) / 3600
  // Phones write decimal degrees without zero padding ("+12.3-1.5/"): one digit fewer is still degrees.
  else if (int.length < degDigits) v = parseInt(int, 10) + frac
  else return null
  return sign * v
}

/**
 * A video's position from its ISO 6709 location string, as QuickTime and
 * Android write it ("+12.3017+076.6551+812.4/", optionally with "CRSxxx" and
 * without the closing slash). Latitude comes first; the sign is the hemisphere.
 */
export function parseISO6709(locStr: string): Pos | null {
  const m = /^([+-][\d.]+)([+-][\d.]+)([+-][\d.]+)?(?:CRS[\w_]+)?\/?$/.exec(locStr.trim())
  if (!m) return null
  return validPosition(iso6709Part(m[1], 2), iso6709Part(m[2], 3))
}

/** "12.3017", "-1.5", "12.3017 N", "1.5 W". Anything else (DMS prose) is no position rather than a guess. */
function decimalWithRef(v: unknown, neg: string): number | null {
  if (typeof v !== 'string' && typeof v !== 'number') return null
  const m = /^([+-]?\d+(?:\.\d+)?)\s*([NSEW])?$/i.exec(String(v).trim())
  if (!m) return null
  const x = parseFloat(m[1])
  return m[2] && m[2].toUpperCase() === neg ? -Math.abs(x) : x
}

/** The rarer GPSLatitude/GPSLongitude container tags. */
export function parseVideoGpsTags(tags: Record<string, unknown>): Pos | null {
  return validPosition(
    decimalWithRef(tags.GPSLatitude, 'S'),
    decimalWithRef(tags.GPSLongitude, 'W')
  )
}
