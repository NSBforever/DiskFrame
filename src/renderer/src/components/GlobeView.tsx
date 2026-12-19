import React, { useEffect, useRef, useState } from 'react'
import Globe, { type GlobeMethods } from 'react-globe.gl'
import earthDark from '../assets/earth-dark.jpg'
import { mediaUrl } from '../../../main/mediaUrl'
import type { MapCluster } from './MapPage'
import { facesCamera, pinKey, type GlobeCamera } from '../../../main/mapView'

/**
 * The 3D globe view of the map. It draws the same clusters the flat map does
 * (MapPage fetches them from SQLite for the camera's zoom and box), so a pin,
 * its count, its picture and the files it opens are identical in both views.
 *
 * Everything is local: three.js and globe.gl are bundled (MIT) and so is the
 * Earth texture, so the globe works offline. Loaded on demand (React.lazy).
 */
export type { GlobeCamera }

export interface GlobeViewProps {
  clusters: MapCluster[]
  /** Keys (pinKey) of the open place's pins; drawn with the red accent. */
  selectedKeys: Set<string>
  onPick: (c: MapCluster) => void
  /** Every settled camera move; MapPage turns it into a zoom and a box. */
  onCamera: (
    pov: GlobeCamera,
    toScreen: (lat: number, lng: number) => { x: number; y: number }
  ) => void
  /** Where to fly; a new object flies again. */
  flyTo: (GlobeCamera & { ms?: number }) | null
  reducedMotion: boolean
  onFail: (why: string) => void
}

/** Screen position of a point, or NaN for one behind the horizon - so it never merges with a pin in front. */
const toScreen =
  (g: GlobeMethods, pov: GlobeCamera) =>
  (lat: number, lng: number): { x: number; y: number } =>
    facesCamera(pov, lat, lng) ? g.getScreenCoords(lat, lng, 0.01) : { x: NaN, y: NaN }

function escapeAttr(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')
}

export default function GlobeView({
  clusters,
  selectedKeys,
  onPick,
  onCamera,
  flyTo,
  reducedMotion,
  onFail
}: GlobeViewProps): React.JSX.Element {
  const hostRef = useRef<HTMLDivElement>(null)
  const globeRef = useRef<GlobeMethods | undefined>(undefined)
  const [size, setSize] = useState({ w: 0, h: 0 })
  /** One element per pin, kept across fetches so a pin's picture never reloads or blinks. */
  const elsRef = useRef(new Map<string, HTMLElement>())
  const onPickRef = useRef(onPick)
  const onCameraRef = useRef(onCamera)
  useEffect(() => {
    onPickRef.current = onPick
    onCameraRef.current = onCamera
  }, [onPick, onCamera])
  const settleRef = useRef<number | undefined>(undefined)
  const disposingRef = useRef(false)
  /** The live globe, kept here because React clears globeRef before effect cleanups run. */
  const liveRef = useRef<GlobeMethods | null>(null)

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    const ro = new ResizeObserver(([e]) =>
      setSize({ w: Math.round(e.contentRect.width), h: Math.round(e.contentRect.height) })
    )
    ro.observe(host)
    return () => ro.disconnect()
  }, [])

  // A lost GPU context (driver reset, sleep) leaves a black canvas: say so and let the flat map take over.
  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    const lost = (e: Event): void => {
      e.preventDefault()
      if (!disposingRef.current) onFail('The graphics context was lost.')
    }
    host.addEventListener('webglcontextlost', lost, true)
    return () => host.removeEventListener('webglcontextlost', lost, true)
  }, [onFail])

  // Leaving the globe gives its GPU memory back. react-globe.gl's own teardown
  // only calls renderer.dispose(), which keeps the WebGL context: measured,
  // every visit left one live context and ~210 MB in the GPU process, even
  // after a forced GC. Losing the context frees it whatever still holds the JS.
  useEffect(
    () => () => {
      const g = liveRef.current
      liveRef.current = null
      if (!g) return
      disposingRef.current = true
      try {
        g.pauseAnimation()
        const r = g.renderer()
        r.forceContextLoss()
        r.domElement.width = r.domElement.height = 0
      } catch {
        // Already gone.
      }
    },
    []
  )

  useEffect(() => {
    const g = globeRef.current
    if (!g || !flyTo) return
    g.pointOfView(
      { lat: flyTo.lat, lng: flyTo.lng, altitude: flyTo.altitude },
      reducedMotion ? 0 : (flyTo.ms ?? 1200)
    )
  }, [flyTo, reducedMotion])

  // Selection is a class on the kept element, not a rebuild.
  useEffect(() => {
    for (const [k, el] of elsRef.current) el.classList.toggle('is-selected', selectedKeys.has(k))
  }, [selectedKeys, clusters])

  // Forget elements of pins that are gone.
  useEffect(() => {
    const live = new Set(clusters.map(pinKey))
    for (const k of elsRef.current.keys()) if (!live.has(k)) elsRef.current.delete(k)
  }, [clusters])

  useEffect(() => () => window.clearTimeout(settleRef.current), [])

  const element = (d: object): HTMLElement => {
    const c = d as MapCluster
    const key = pinKey(c)
    const kept = elsRef.current.get(key)
    if (kept) return kept
    const el = document.createElement('div')
    el.className = 'globe-pin'
    el.tabIndex = 0
    el.setAttribute('role', 'button')
    el.setAttribute(
      'aria-label',
      `${c.count.toLocaleString()} file${c.count === 1 ? '' : 's'} here`
    )
    const badge =
      c.count > 1 ? `<span class="map-pin-count">${c.count.toLocaleString()}</span>` : ''
    el.innerHTML = c.thumb
      ? `<div class="globe-pin-body"><img src="${escapeAttr(mediaUrl(c.thumb))}" alt="" draggable="false" /></div>${badge}`
      : `<div class="globe-pin-body is-empty"></div>${badge}`
    // The globe swallows pointer events for dragging; a pin takes its own.
    el.style.pointerEvents = 'auto'
    // The globe's controls capture the pointer on pointerdown, which sends the
    // click to the globe instead: a press on a pin is the pin's, not a drag.
    el.addEventListener('pointerdown', (e) => e.stopPropagation())
    el.addEventListener('click', (e) => {
      e.stopPropagation()
      onPickRef.current(c)
    })
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault()
        onPickRef.current(c)
      }
    })
    if (selectedKeys.has(key)) el.classList.add('is-selected')
    elsRef.current.set(key, el)
    return el
  }

  return (
    <div ref={hostRef} className="globe-host">
      {size.w > 0 && size.h > 0 && (
        <Globe
          ref={globeRef}
          width={size.w}
          height={size.h}
          globeImageUrl={earthDark}
          backgroundColor="rgba(0,0,0,0)"
          showAtmosphere
          atmosphereColor="#e11d2e"
          atmosphereAltitude={0.12}
          rendererConfig={{ antialias: true, alpha: true, powerPreference: 'low-power' }}
          htmlElementsData={clusters}
          htmlLat={(d: object) => (d as MapCluster).lat}
          htmlLng={(d: object) => (d as MapCluster).lng}
          htmlAltitude={0.01}
          htmlElement={element}
          htmlTransitionDuration={0}
          // Pins on the far side of the Earth are hidden, not drawn through it.
          htmlElementVisibilityModifier={(el: HTMLElement, visible: boolean) => {
            el.style.opacity = visible ? '1' : '0'
            el.style.pointerEvents = visible ? 'auto' : 'none'
          }}
          onGlobeReady={() => {
            const g = globeRef.current
            if (!g) return
            liveRef.current = g
            const ctl = g.controls()
            ctl.enableDamping = !reducedMotion
            ctl.zoomSpeed = 0.8
            ctl.rotateSpeed = 0.6
            ctl.minDistance = 101.5 // just above the surface (radius 100)
            ctl.maxDistance = 700
            // A fly-to asked for before the globe existed ("Show on map" into the globe) starts there.
            if (flyTo)
              g.pointOfView({ lat: flyTo.lat, lng: flyTo.lng, altitude: flyTo.altitude }, 0)
            const pov = g.pointOfView()
            onCameraRef.current(pov, toScreen(g, pov))
          }}
          onZoom={(pov) => {
            // Fires on every frame of a drag or zoom; ask for pins once it settles.
            window.clearTimeout(settleRef.current)
            settleRef.current = window.setTimeout(() => {
              const g = globeRef.current
              if (g) onCameraRef.current(pov, toScreen(g, pov))
            }, 200)
          }}
        />
      )}
    </div>
  )
}
