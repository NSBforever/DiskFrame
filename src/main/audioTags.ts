/**
 * What the viewer shows for a music file: its tags and length, read from
 * ffprobe's JSON. Pure, so `npm test` can feed it real tag shapes.
 *
 * MP3 (ID3) and M4A put tags on the format in lower case; OGG/Opus/FLAC use
 * Vorbis comments, often upper case and on the audio stream. Embedded cover
 * art is a one-frame video stream marked attached_pic - the same stream the
 * thumbnail pass grabs a frame from.
 */
export interface AudioTags {
  title: string | null
  artist: string | null
  album: string | null
  year: string | null
  durationSec: number | null
  hasArtwork: boolean
}

const MAX_TAG = 200

type Obj = Record<string, unknown>
const obj = (v: unknown): Obj | null =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : null

/** First non-empty value of `key` in any tag set, case-insensitively, trimmed and capped. */
function tag(sets: Obj[], key: string): string | null {
  for (const s of sets) {
    for (const [k, v] of Object.entries(s)) {
      if (k.toLowerCase() !== key || typeof v !== 'string') continue
      const t = v.trim()
      if (t) return t.slice(0, MAX_TAG)
    }
  }
  return null
}

export function parseAudioTags(probe: unknown): AudioTags {
  const root = obj(probe)
  const format = obj(root?.format)
  const streams = Array.isArray(root?.streams)
    ? (root!.streams as unknown[]).map(obj).filter((s): s is Obj => !!s)
    : []
  const sets = [obj(format?.tags), ...streams.map((s) => obj(s.tags))].filter((s): s is Obj => !!s)
  const duration = Number(format?.duration)
  const year = /^\d{4}/.exec(tag(sets, 'date') ?? tag(sets, 'year') ?? '')?.[0] ?? null
  return {
    title: tag(sets, 'title'),
    artist: tag(sets, 'artist') ?? tag(sets, 'album_artist'),
    album: tag(sets, 'album'),
    year,
    durationSec: Number.isFinite(duration) && duration > 0 ? Math.round(duration) : null,
    hasArtwork: streams.some((s) => obj(s.disposition)?.attached_pic === 1)
  }
}
