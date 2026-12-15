import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import './MapPage.css'
import type { ScannedFile } from '../App'
import type { CollectionCard } from '../../../main/collections'
import type { MapCluster } from '../../../main/libraryReads'
import { useReducedMotionPref } from '../hooks/useReducedMotionPref'
import { mediaUrl } from '../../../main/mediaUrl'
import { mergeOverlapping } from '../../../main/mapMerge'
import {
  WORLD,
  WHOLE_GLOBE_ALT,
  altitudeFor,
  flatBox,
  globeQuery,
  pinKey,
  type GlobeCamera
} from '../../../main/mapView'
import type { MapBounds } from '../../../main/libraryQuery'

export type { MapCluster, MapBounds }

// three.js and the globe are most of the renderer bundle: loaded only when the globe is shown.
const GlobeView = React.lazy(() => import('./GlobeView'))

/** The gallery query as the map needs it. Matches the preload bridge's shape. */
export interface MapQuery {
  drive: string
  nav: string
  search: string
  groupBy: string
  order: string
  bbox?: MapBounds | null
  cells?: { size: number; ids: number[] } | null
  collectionId?: number | null
}

/** One map place: exactly its cells, never a box. */
type PlaceQuery = MapQuery & { cells: { size: number; ids: number[] } }

/** Frame these photos on arrival (an event's "Show on map"); a new nonce frames again. */
export interface MapFocusRequest {
  bounds: MapBounds
  title: string
  /** Show only this event's files; "Show everything" lifts it. */
  collectionId: number
  nonce: number
}

export interface MapPageProps {
  /** The gallery's current query, minus any box. Filters and search apply here too. */
  query: MapQuery | null
  onOpenFile: (file: ScannedFile, list: ScannedFile[], e?: React.MouseEvent) => void
  focus?: MapFocusRequest | null
  /** Open an event (Events page) from a place's panel. */
  onOpenEvent?: (id: number) => void
}

/** How many files a place panel loads at a time. */
const PLACE_PAGE = 60
/** A pin's box (see .map-pin / .globe-pin); places closer than this on screen are merged. */
const PIN_BOX = { w: 56, h: 64 }
const GLOBE_PIN_BOX = { w: 46, h: 46 }
const MODE_KEY = 'df.mapMode'

function escapeAttr(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')
}

let webglProbe: boolean | undefined
/** Once per session; the probe's context is released at once, not left for GC. */
function hasWebGL(): boolean {
  if (webglProbe !== undefined) return webglProbe
  try {
    const c = document.createElement('canvas')
    const gl = c.getContext('webgl2') || c.getContext('webgl')
    gl?.getExtension('WEBGL_lose_context')?.loseContext()
    webglProbe = !!gl
  } catch {
    webglProbe = false
  }
  return webglProbe
}

const NAV_LABELS: Record<string, string> = {
  photos: 'Photos',
  videos: 'Videos',
  favourites: 'Favourites',
  docs: 'Documents',
  screenshots: 'Screenshots'
}

/** "Photos only, matching “beach”" for a filtered query; null for everything. */
function describeFilter(q: MapQuery | null): string | null {
  if (!q) return null
  const parts: string[] = []
  if (NAV_LABELS[q.nav]) parts.push(`${NAV_LABELS[q.nav]} only`)
  const term = q.search.trim()
  if (term) parts.push(`matching “${term}”`)
  return parts.length ? parts.join(', ') : null
}

function coordLabel(c: { lat: number; lng: number }): string {
  const ns = c.lat >= 0 ? 'N' : 'S'
  const ew = c.lng >= 0 ? 'E' : 'W'
  return `${Math.abs(c.lat).toFixed(3)}° ${ns}, ${Math.abs(c.lng).toFixed(3)}° ${ew}`
}

/**
 * The map: thumbnail clusters over a flat tile map or a 3D globe.
 *
 * Clusters are computed in SQLite for the visible box and the current zoom, so
 * the renderer never holds a marker or a thumbnail per file - panning over a
 * hundred thousand photos costs the same as over a hundred. Both views draw
 * the same clusters. Every request carries a generation number and late
 * replies from a superseded pan, zoom or view are dropped rather than painted.
 */
export default function MapPage({
  query: galleryQuery,
  onOpenFile,
  focus,
  onOpenEvent
}: MapPageProps): React.JSX.Element {
  // The map carries the gallery's section and search, but nothing on this page
  // showed it: arriving from Favourites quietly mapped 3 files, from Photos
  // only photos. The filter is named on the map now and can be lifted here.
  const filterLabel = describeFilter(galleryQuery)
  const filterKey = galleryQuery ? `${galleryQuery.nav}|${galleryQuery.search}` : ''
  // Remembered per filter, so a different section or search applies again.
  const [liftedFor, setLiftedFor] = useState<string | null>(null)
  const lifted = !!filterLabel && liftedFor === filterKey
  // An event's "Show on map" narrows the map to that event's files, so the
  // "Showing <event>" label, the pins and their counts all agree.
  const [focusCollection, setFocusCollection] = useState<number | null>(null)
  const query = useMemo<MapQuery | null>(() => {
    const base = galleryQuery && lifted ? { ...galleryQuery, nav: 'all', search: '' } : galleryQuery
    return base && focusCollection !== null
      ? { ...base, nav: 'all', search: '', collectionId: focusCollection }
      : base
  }, [galleryQuery, lifted, focusCollection])
  const hostRef = useRef<HTMLDivElement>(null)
  const mapRef = useRef<L.Map | null>(null)
  const layerRef = useRef<L.LayerGroup | null>(null)
  /** Pins on the map, by pinKey. A pin whose place is unchanged after a zoom
   *  or pan is kept as it is - not destroyed and rebuilt with its picture. */
  const pinsRef = useRef(new Map<string, L.Marker>())
  const reducedMotion = useReducedMotionPref()

  const [webgl] = useState(hasWebGL)
  const [mode, setMode] = useState<'flat' | 'globe'>(() =>
    webgl && localStorage.getItem(MODE_KEY) === 'globe' ? 'globe' : 'flat'
  )
  const [globeTrouble, setGlobeTrouble] = useState<string | null>(null)
  const [clusters, setClusters] = useState<MapCluster[]>([])
  const [loading, setLoading] = useState(true)
  /** null until the first answer, so "no location data" is never shown early. */
  const [anyLocated, setAnyLocated] = useState<boolean | null>(null)
  const allBoundsRef = useRef<MapBounds | null>(null)
  const reframeRef = useRef(false)
  const [tileTrouble, setTileTrouble] = useState(false)
  const [place, setPlace] = useState<MapCluster | null>(null)
  const [flyTo, setFlyTo] = useState<(GlobeCamera & { ms?: number }) | null>(null)
  const [focusTitle, setFocusTitle] = useState<string | null>(null)
  /** A place whose files are being moved: the next click on the flat map is where they go. */
  const [moving, setMoving] = useState<{ query: PlaceQuery; count: number } | null>(null)
  const movingRef = useRef(moving)
  useEffect(() => {
    movingRef.current = moving
  }, [moving])

  // Superseded requests must not paint. Bumped on every fetch and on unmount.
  const genRef = useRef(0)
  const debounceRef = useRef<number | undefined>(undefined)
  const queryRef = useRef(query)
  queryRef.current = query
  const modeRef = useRef(mode)
  modeRef.current = mode
  const focusRef = useRef(focus)
  focusRef.current = focus
  // Where the camera was before a place was opened, so Back can restore it.
  const cameraRef = useRef<{ center: L.LatLng; zoom: number } | null>(null)
  const globeCamRef = useRef<{
    pov: GlobeCamera
    toScreen: (lat: number, lng: number) => { x: number; y: number }
  } | null>(null)

  const queryKey = useMemo(() => JSON.stringify(query ?? null), [query])

  /** One fetch path for both views: clusters for a zoom and box, merged where pins would overlap on screen. */
  const request = useCallback(
    (
      zoom: number,
      bbox: MapBounds,
      toPoint: (lat: number, lng: number) => { x: number; y: number },
      pin: { w: number; h: number }
    ) => {
      const q = queryRef.current
      if (!q) return
      const generation = ++genRef.current
      setLoading(true)
      window.api
        .mapClusters(q, zoom, bbox)
        .then((res) => {
          if (generation !== genRef.current) return
          setClusters(mergeOverlapping(res?.clusters ?? [], toPoint, pin))
          setLoading(false)
        })
        .catch(() => {
          if (generation !== genRef.current) return
          setClusters([])
          setLoading(false)
        })
    },
    []
  )

  const fetchFlat = useCallback(() => {
    const map = mapRef.current
    if (!map || modeRef.current !== 'flat') return
    const b = map.getBounds()
    request(
      map.getZoom(),
      flatBox(b.getSouth(), b.getWest(), b.getNorth(), b.getEast()),
      (lat, lng) => map.latLngToContainerPoint([lat, lng]),
      PIN_BOX
    )
  }, [request])

  const fetchGlobe = useCallback(() => {
    const cam = globeCamRef.current
    if (!cam || modeRef.current !== 'globe') return
    const { zoom, bbox } = globeQuery(cam.pov, hostRef.current?.clientHeight)
    request(zoom, bbox, cam.toScreen, GLOBE_PIN_BOX)
  }, [request])

  /** The globe turns to where the photos are (not 0°, 0°) unless it was opened to show something. */
  const facePhotos = useCallback((force = false) => {
    const a = allBoundsRef.current
    if (!a || (focusRef.current && !force) || modeRef.current !== 'globe') return
    setFlyTo({
      lat: (a.minLat + a.maxLat) / 2,
      lng: (a.minLng + a.maxLng) / 2,
      altitude: WHOLE_GLOBE_ALT
    })
  }, [])

  const refetch = useCallback(
    () => (modeRef.current === 'globe' ? fetchGlobe() : fetchFlat()),
    [fetchFlat, fetchGlobe]
  )

  const scheduleFetch = useCallback(() => {
    window.clearTimeout(debounceRef.current)
    // Rapid pans and pinches produce a burst of moveend events; only the
    // settled viewport is worth a query.
    debounceRef.current = window.setTimeout(fetchFlat, 220)
  }, [fetchFlat])

  // ── flat map lifecycle ──────────────────────────────────────────────
  useEffect(() => {
    const host = hostRef.current
    if (!host || mapRef.current) return
    const pins = pinsRef.current
    const map = L.map(host, {
      zoomControl: true,
      attributionControl: false,
      worldCopyJump: true,
      zoomAnimation: !reducedMotion,
      fadeAnimation: !reducedMotion,
      // Leaflet's defaults zoom one whole level per wheel notch, and bunch fast
      // notches into one jump: zooming read as a series of lurches. Quarter
      // levels, a finer wheel and a short debounce follow the hand instead.
      zoomSnap: 0.25,
      zoomDelta: 0.5,
      wheelPxPerZoomLevel: 110,
      wheelDebounceTime: 16
    }).setView([20, 0], 2)
    mapRef.current = map
    layerRef.current = L.layerGroup().addTo(map)
    L.control.attribution({ prefix: false, position: 'bottomright' }).addTo(map)

    const tiles = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      crossOrigin: true,
      attribution:
        '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> contributors',
      // Not mid-animation: loading tiles for every in-between zoom step is
      // what stalled the frames; they load once the zoom settles. A wider
      // buffer keeps already-loaded tiles around for panning back.
      updateWhenZooming: false,
      keepBuffer: 4
    })
    // Tiles come from the network. If they cannot be fetched the map still
    // works - markers, zooming and places are all local - so this says so
    // rather than leaving the user looking at a blank grey square.
    tiles.on('tileerror', () => setTileTrouble(true))
    tiles.on('tileload', () => setTileTrouble(false))
    tiles.addTo(map)

    map.on('moveend', scheduleFetch)
    map.on('zoomend', scheduleFetch)
    // Moving a place's files: the clicked spot is their position from now on.
    const onMapClick = (e: L.LeafletMouseEvent): void => {
      const m = movingRef.current
      if (!m) return
      setMoving(null)
      const at = e.latlng.wrap()
      void window.api
        .setPlaceLocation(m.query, { lat: at.lat, lng: at.lng })
        .catch(() => undefined)
        .finally(fetchFlat)
    }
    map.on('click', onMapClick)

    // The map is built before its flex parent has been laid out, so Leaflet
    // measures a zero-sized container and every bound collapses to a single
    // point - which asked SQLite for clusters inside a box of no area and got
    // nothing back. Re-measure whenever the container resizes, including the
    // first time it gains a size, and ask again.
    const ro = new ResizeObserver(() => {
      map.invalidateSize({ animate: false })
      scheduleFetch()
    })
    ro.observe(host)
    fetchFlat()

    return () => {
      genRef.current++
      window.clearTimeout(debounceRef.current)
      ro.disconnect()
      map.off('moveend', scheduleFetch)
      map.off('zoomend', scheduleFetch)
      map.off('click', onMapClick)
      map.remove()
      mapRef.current = null
      layerRef.current = null
      pins.clear()
    }
    // Built once. Reduced-motion changes are picked up on the next mount,
    // which is the right trade for not tearing the map down mid-interaction.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Switching views: drop the other view's pins (their screen positions mean nothing here) and ask again.
  useEffect(() => {
    localStorage.setItem(MODE_KEY, mode)
    setClusters([])
    setPlace(null)
    if (mode === 'flat') {
      mapRef.current?.invalidateSize({ animate: false })
      fetchFlat()
    } else {
      facePhotos()
      fetchGlobe()
    }
  }, [mode, fetchFlat, fetchGlobe, facePhotos])

  // Re-query when the gallery's filter or search changes.
  useEffect(() => {
    setAnyLocated(null)
    refetch()
  }, [queryKey, refetch])

  // "No location data" is about the library, not about this viewport, so it is
  // decided by a separate unbounded look rather than by an empty pan.
  useEffect(() => {
    if (!query) return
    let cancelled = false
    window.api
      .mapClusters(query, 1, WORLD)
      .then((res) => {
        if (cancelled) return
        // "Show everything" after an event: these are the first unfiltered bounds, frame them.
        const reframe = reframeRef.current
        reframeRef.current = false
        const all = res?.clusters ?? []
        setAnyLocated(all.length > 0)
        if (!all.length) return
        allBoundsRef.current = {
          minLat: Math.min(...all.map((c) => c.minLat)),
          maxLat: Math.max(...all.map((c) => c.maxLat)),
          minLng: Math.min(...all.map((c) => c.minLng)),
          maxLng: Math.max(...all.map((c) => c.maxLng))
        }
        facePhotos(reframe)
        // Frame everything that does have coordinates, once - unless the map
        // was opened to show something in particular.
        const map = mapRef.current
        if (map && (reframe || !focusRef.current)) {
          const a = allBoundsRef.current
          map.invalidateSize({ animate: false })
          map.fitBounds(
            [
              [a.minLat, a.minLng],
              [a.maxLat, a.maxLng]
            ],
            { padding: [56, 56], maxZoom: 12, animate: false }
          )
        }
      })
      .catch(() => {
        if (!cancelled) setAnyLocated(null)
      })
    return () => {
      cancelled = true
    }
  }, [queryKey, query, facePhotos])

  // An event's "Show on map": frame its photos in whichever view is showing.
  useEffect(() => {
    if (!focus) return
    const b = focus.bounds
    setFocusTitle(focus.title)
    setFocusCollection(focus.collectionId)
    setPlace(null)
    const map = mapRef.current
    if (map) {
      map.invalidateSize({ animate: false })
      map.fitBounds(
        [
          [b.minLat, b.minLng],
          [b.maxLat, b.maxLng]
        ],
        { padding: [80, 80], maxZoom: 15, animate: false }
      )
    }
    setFlyTo({
      lat: (b.minLat + b.maxLat) / 2,
      lng: (b.minLng + b.maxLng) / 2,
      altitude: altitudeFor(b)
    })
  }, [focus])

  // ── flat markers ────────────────────────────────────────────────────
  const openCluster = useCallback((c: MapCluster) => {
    const map = mapRef.current
    if (map && modeRef.current === 'flat')
      cameraRef.current = { center: map.getCenter(), zoom: map.getZoom() }
    if (modeRef.current === 'globe') {
      const alt = globeCamRef.current?.pov.altitude ?? WHOLE_GLOBE_ALT
      setFlyTo({ lat: c.lat, lng: c.lng, altitude: Math.min(alt, 0.9) })
    }
    setPlace(c)
  }, [])

  // The open place's pins: itself, or after a zoom re-clusters it, every pin
  // standing inside the ground it covered.
  const selectedKeys = useMemo(() => {
    if (!place) return new Set<string>()
    const inside = (c: MapCluster): boolean =>
      c.lat >= place.minLat &&
      c.lat <= place.maxLat &&
      c.lng >= place.minLng &&
      c.lng <= place.maxLng
    return new Set(clusters.filter((c) => pinKey(c) === pinKey(place) || inside(c)).map(pinKey))
  }, [place, clusters])

  useEffect(() => {
    const map = mapRef.current
    const layer = layerRef.current
    if (!map || !layer) return
    const pins = pinsRef.current
    const shown = mode === 'flat' ? clusters : []
    // Every settled zoom or pan brings a fresh cluster list. Rebuilding every
    // pin from it made each one blink and reload its picture; now only pins
    // whose place changed are removed or added.
    const keep = new Set<string>()
    for (const c of shown) {
      const key = pinKey(c)
      keep.add(key)
      if (pins.has(key)) continue
      const badge =
        c.count > 1 ? `<span class="map-pin-count">${c.count.toLocaleString()}</span>` : ''
      const inner = c.thumb
        ? `<img src="${escapeAttr(mediaUrl(c.thumb))}" alt="" draggable="false" />`
        : '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="color:#8a8a8f"><path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/></svg>'
      const marker = L.marker([c.lat, c.lng], {
        icon: L.divIcon({
          className: '',
          html: `<div class="map-pin"><div class="map-pin-body">${inner}</div><span class="map-pin-tail"></span>${badge}</div>`,
          iconSize: [56, 64],
          iconAnchor: [28, 64]
        }),
        keyboard: true,
        title: `${c.count.toLocaleString()} file${c.count === 1 ? '' : 's'} near ${coordLabel(c)}`
      })
      // A pin is a place: clicking it shows exactly the files it counted.
      marker.on('click', () => openCluster(c))
      marker.addTo(layer)
      pins.set(key, marker)
    }
    for (const [key, marker] of pins) {
      if (keep.has(key)) continue
      layer.removeLayer(marker)
      pins.delete(key)
    }
  }, [clusters, mode, openCluster])

  // The open place's pin wears the red accent.
  useEffect(() => {
    for (const [key, marker] of pinsRef.current) {
      marker
        .getElement()
        ?.querySelector('.map-pin')
        ?.classList.toggle('is-selected', selectedKeys.has(key))
      marker.setZIndexOffset(selectedKeys.has(key) ? 1000 : 0)
    }
  }, [selectedKeys, clusters])

  const closePlace = useCallback(() => {
    setPlace(null)
    const map = mapRef.current
    const cam = cameraRef.current
    if (map && cam && modeRef.current === 'flat') {
      map.setView(cam.center, cam.zoom, { animate: !reducedMotion })
      cameraRef.current = null
    }
  }, [reducedMotion])

  const showEverything = useCallback(() => {
    setPlace(null)
    setFocusTitle(null)
    if (focusCollection !== null) {
      // allBoundsRef holds the event's files; the query without it frames everything when it answers.
      reframeRef.current = true
      setFocusCollection(null)
      return
    }
    const a = allBoundsRef.current
    if (modeRef.current === 'globe') {
      const pov = globeCamRef.current?.pov
      setFlyTo({
        lat: a ? (a.minLat + a.maxLat) / 2 : (pov?.lat ?? 20),
        lng: a ? (a.minLng + a.maxLng) / 2 : (pov?.lng ?? 0),
        altitude: WHOLE_GLOBE_ALT
      })
    } else if (a && mapRef.current) {
      mapRef.current.fitBounds(
        [
          [a.minLat, a.minLng],
          [a.maxLat, a.maxLng]
        ],
        { padding: [56, 56], maxZoom: 12, animate: !reducedMotion }
      )
    }
  }, [reducedMotion, focusCollection])

  const onGlobeCamera = useCallback(
    (pov: GlobeCamera, toScreen: (lat: number, lng: number) => { x: number; y: number }) => {
      globeCamRef.current = { pov, toScreen }
      fetchGlobe()
    },
    [fetchGlobe]
  )
  const onGlobeFail = useCallback((why: string) => {
    setGlobeTrouble(why)
    setMode('flat')
  }, [])

  const total = useMemo(() => clusters.reduce((n, c) => n + c.count, 0), [clusters])

  // A corrected place: its panel closes (its files are elsewhere now) and the pins are re-read.
  const placeChanged = useCallback(() => {
    setPlace(null)
    cameraRef.current = null
    refetch()
  }, [refetch])
  // Picking a spot is a click on the flat map, so the globe hands over to it.
  const startMove = useCallback((q: PlaceQuery, count: number) => {
    setPlace(null)
    setMode('flat')
    setMoving({ query: q, count })
  }, [])

  // A position restored from the viewer's Info panel, over this map.
  useEffect(() => {
    window.addEventListener('df-locations-changed', placeChanged)
    return () => window.removeEventListener('df-locations-changed', placeChanged)
  }, [placeChanged])

  useEffect(() => {
    if (!moving) return
    const k = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      setMoving(null)
    }
    window.addEventListener('keydown', k, true)
    return () => window.removeEventListener('keydown', k, true)
  }, [moving])

  return (
    <div className={`map-page is-${mode}${moving ? ' map-picking' : ''}`}>
      <div ref={hostRef} className="map-canvas" aria-hidden={mode !== 'flat'} />

      {mode === 'globe' && (
        <div className="map-globe">
          <GlobeBoundary onFail={onGlobeFail}>
            <React.Suspense fallback={<div className="map-globe-loading">Loading the globe…</div>}>
              <GlobeView
                clusters={clusters}
                selectedKeys={selectedKeys}
                onPick={openCluster}
                onCamera={onGlobeCamera}
                flyTo={flyTo}
                reducedMotion={reducedMotion}
                onFail={onGlobeFail}
              />
            </React.Suspense>
          </GlobeBoundary>
        </div>
      )}

      {anyLocated === false && (
        <div className="map-empty">
          <div className="map-empty-title">No location data</div>
          <div className="map-empty-note">
            None of the files in this view carry coordinates, so there is nothing to place on the
            map. Photos keep their location only if it was recorded when they were taken.
          </div>
        </div>
      )}

      {anyLocated !== false && (
        <div className="map-overlay map-status" aria-live="polite">
          {loading
            ? 'Loading places…'
            : `${clusters.length} place${clusters.length === 1 ? '' : 's'} · ${total.toLocaleString()} file${total === 1 ? '' : 's'}`}
        </div>
      )}

      {anyLocated !== false && (
        <div className="map-overlay map-modes" role="group" aria-label="Map view">
          <button
            type="button"
            className={`map-mode${mode === 'flat' ? ' is-active' : ''}`}
            aria-pressed={mode === 'flat'}
            onClick={() => setMode('flat')}
          >
            Map
          </button>
          <button
            type="button"
            className={`map-mode${mode === 'globe' ? ' is-active' : ''}`}
            aria-pressed={mode === 'globe'}
            disabled={!webgl}
            title={
              webgl
                ? 'A 3D globe of the same places'
                : 'The globe needs WebGL, which is not available on this computer'
            }
            onClick={() => {
              setGlobeTrouble(null)
              setMode('globe')
            }}
          >
            Globe
          </button>
          <button
            type="button"
            className="map-mode"
            onClick={showEverything}
            title="Show every place again"
          >
            {mode === 'globe' ? 'Whole globe' : 'Everything'}
          </button>
        </div>
      )}

      {(filterLabel || focusTitle) && (
        <div className="map-overlay map-filter" role="status">
          <span>
            {focusTitle
              ? `Showing ${focusTitle}`
              : lifted
                ? 'Showing all files'
                : `Showing ${filterLabel}`}
          </span>
          {focusTitle ? (
            <button type="button" className="map-btn" onClick={showEverything}>
              Show everything
            </button>
          ) : (
            <button
              type="button"
              className="map-btn"
              onClick={() => {
                setPlace(null)
                setLiftedFor(lifted ? null : filterKey)
              }}
            >
              {lifted ? `Only ${filterLabel!.replace(/ only/, '')}` : 'Show all'}
            </button>
          )}
        </div>
      )}

      {globeTrouble && (
        <div className="map-overlay map-tile-warning" role="status">
          The globe could not start ({globeTrouble}) - showing the flat map.
        </div>
      )}
      {!globeTrouble && tileTrouble && mode === 'flat' && anyLocated !== false && (
        <div className="map-overlay map-tile-warning">
          Map tiles unavailable — places are still plotted
        </div>
      )}

      {moving && (
        <div className="map-overlay map-move-hint" role="status">
          <span>
            Click where{' '}
            {moving.count === 1
              ? 'this file was'
              : `these ${moving.count.toLocaleString()} files were`}{' '}
            taken
          </span>
          <button type="button" className="map-btn" onClick={() => setMoving(null)}>
            Cancel
          </button>
        </div>
      )}

      {place && (
        <PlacePanel
          key={pinKey(place)}
          cluster={place}
          query={query}
          onClose={mode === 'globe' ? showEverything : closePlace}
          backLabel={mode === 'globe' ? 'Whole globe' : 'Back to map'}
          onOpenFile={onOpenFile}
          onOpenEvent={onOpenEvent}
          onChanged={placeChanged}
          onStartMove={startMove}
        />
      )}
    </div>
  )
}

/** A globe that throws while starting (no GPU, driver trouble) hands over to the flat map. */
class GlobeBoundary extends React.Component<
  { onFail: (why: string) => void; children: React.ReactNode },
  { failed: boolean }
> {
  state = { failed: false }
  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true }
  }
  componentDidCatch(e: unknown): void {
    this.props.onFail(e instanceof Error ? e.message : 'unknown error')
  }
  render(): React.ReactNode {
    return this.state.failed ? null : this.props.children
  }
}

const dayFmt = new Intl.DateTimeFormat(undefined, {
  day: 'numeric',
  month: 'short',
  year: 'numeric'
})

/**
 * The files at one place: exactly the files its pin counted (its map cells),
 * read a page at a time through the ordinary library query - so grouping,
 * ordering and pagination are the same code the gallery uses. Also the place's
 * name (offline) and the events its photos are in.
 */
function PlacePanel({
  cluster,
  query,
  onClose,
  backLabel,
  onOpenFile,
  onOpenEvent,
  onChanged,
  onStartMove
}: {
  cluster: MapCluster
  query: MapQuery | null
  onClose: () => void
  backLabel: string
  onOpenFile: (file: ScannedFile, list: ScannedFile[], e?: React.MouseEvent) => void
  onOpenEvent?: (id: number) => void
  /** The place's files were given another position, or none. */
  onChanged: () => void
  onStartMove: (q: PlaceQuery, count: number) => void
}): React.JSX.Element {
  const [fixing, setFixing] = useState(false)
  const [rows, setRows] = useState<ScannedFile[]>([])
  const [total, setTotal] = useState(cluster.count)
  const [busy, setBusy] = useState(false)
  const [label, setLabel] = useState<{ title: string; detail: string | null } | null>(null)
  const [events, setEvents] = useState<CollectionCard[]>([])
  const genRef = useRef(0)

  const cells = useMemo(() => ({ size: cluster.cell, ids: cluster.ids }), [cluster])
  const cellQuery = useMemo(() => (query ? { ...query, bbox: null, cells } : null), [query, cells])

  const loadMore = useCallback(
    (from: number) => {
      if (!cellQuery) return
      const generation = genRef.current
      setBusy(true)
      window.api
        .libraryPage(cellQuery, from, PLACE_PAGE)
        .then((res) => {
          if (generation !== genRef.current) return
          setRows((prev) => (from === 0 ? (res?.rows ?? []) : prev.concat(res?.rows ?? [])))
          setBusy(false)
        })
        .catch(() => {
          if (generation !== genRef.current) return
          setBusy(false)
        })
    },
    [cellQuery]
  )

  useEffect(() => {
    genRef.current++
    if (!cellQuery) return
    const generation = genRef.current
    window.api
      .librarySummary(cellQuery)
      .then((res) => {
        if (generation !== genRef.current) return
        setTotal(res?.total ?? cluster.count)
      })
      .catch(() => undefined)
    loadMore(0)
  }, [cellQuery, loadMore, cluster.count])

  // Name and events: each answer only for the place it was asked about (the panel is keyed by pin).
  useEffect(() => {
    let live = true
    void window.api.placeLabel([[cluster.lat, cluster.lng]]).then((l) => live && setLabel(l))
    if (query?.drive)
      void window.api.eventsInCells(query.drive, cells).then((e) => live && setEvents(e ?? []))
    return () => {
      live = false
    }
  }, [cluster.lat, cluster.lng, cells, query?.drive])

  return (
    <aside className="map-overlay map-place" aria-label="Files at this place">
      <div className="map-place-head">
        <div className="map-place-title">
          {label?.title ?? coordLabel(cluster)}
          <div className="map-place-sub">
            {total.toLocaleString()} file{total === 1 ? '' : 's'}
            {label ? ` · ${[label.detail, coordLabel(cluster)].filter(Boolean).join(' · ')}` : ''}
          </div>
        </div>
        <button type="button" className="map-btn" onClick={onClose}>
          {backLabel}
        </button>
      </div>

      {events.length > 0 && (
        <div className="map-place-events" aria-label="Events here">
          {events.slice(0, 12).map((e) => (
            <button
              key={e.id}
              type="button"
              className={`map-event-chip${e.status === 'suggested' ? ' is-suggested' : ''}`}
              disabled={!onOpenEvent}
              onClick={() => onOpenEvent?.(e.id)}
              title={e.status === 'suggested' ? 'Suggested event' : 'Event'}
            >
              <span className="map-event-name">
                {e.name ??
                  e.placeName ??
                  (e.kind === 'trip' ? 'Trip' : e.kind === 'place' ? 'Place' : 'Collection')}
              </span>
              {e.minDate && (
                <span className="map-event-when">{dayFmt.format(Date.parse(e.minDate))}</span>
              )}
            </button>
          ))}
        </div>
      )}

      {/* A position can only be as right as the file that carries it: a laptop
          camera writes the Windows location guess. The owner fixes it here, in
          DiskFrame only - the files themselves are never changed. Applies to
          exactly this place's cells: the files listed below. */}
      <div className="map-place-fix">
        {!fixing ? (
          <button type="button" className="map-btn map-btn-quiet" onClick={() => setFixing(true)}>
            Wrong location?
          </button>
        ) : (
          <>
            <div className="map-place-fix-note">
              Fix where{' '}
              {total === 1 ? 'this file appears' : `these ${total.toLocaleString()} files appear`}{' '}
              on the map. Only DiskFrame changes; your files are not edited.
            </div>
            <div className="map-place-fix-actions">
              <button
                type="button"
                className="map-btn"
                disabled={!cellQuery}
                onClick={() => cellQuery && onStartMove(cellQuery, total)}
              >
                Move to the right spot
              </button>
              <button
                type="button"
                className="map-btn"
                disabled={!cellQuery}
                onClick={() => {
                  if (!cellQuery) return
                  void window.api
                    .setPlaceLocation(cellQuery, null)
                    .catch(() => undefined)
                    .finally(onChanged)
                }}
              >
                Remove from map
              </button>
              <button
                type="button"
                className="map-btn map-btn-quiet"
                onClick={() => setFixing(false)}
              >
                Cancel
              </button>
            </div>
          </>
        )}
      </div>

      <div className="map-place-grid">
        {rows.map((f) => (
          <button
            key={`${f.volume_id ?? ''}|${f.path}`}
            type="button"
            className="map-place-tile"
            title={f.name}
            onClick={(e) => onOpenFile(f, rows, e)}
          >
            {f.thumb ? <img src={mediaUrl(f.thumb)} alt="" draggable={false} /> : null}
          </button>
        ))}
      </div>

      {rows.length < total && (
        <div className="map-place-foot">
          <button
            type="button"
            className="map-btn"
            disabled={busy}
            onClick={() => loadMore(rows.length)}
          >
            {busy ? 'Loading…' : `Load ${Math.min(PLACE_PAGE, total - rows.length)} more`}
          </button>
        </div>
      )}
    </aside>
  )
}
