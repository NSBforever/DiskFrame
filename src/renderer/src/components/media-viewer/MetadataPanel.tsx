import React, { useState, useEffect } from 'react'
import exifr from 'exifr'
import { mediaUrl } from '../../../../main/mediaUrl'

interface ScannedFile {
  path: string
  name: string
  ext: string
  size: number
  date: string
  year: string
  month: string
  lat: number | null
  lng: number | null
  drive: string
  favourited: number
  thumb: string | null
  /** The row's own volume: media URLs name it, so another volume's file at the same path is never shown. */
  volume_id?: string | null
}

/**
 * What the catalogue date actually is (main/captureTime.ts DateSource). Most
 * files have no capture time at all, and calling a modification time "Date
 * Taken" claimed something nobody knows.
 */
function dateProvenance(source: string | null | undefined, offsetMin: number | null | undefined): { heading: string; note: string } {
  const tz = (m: number): string => `UTC${m < 0 ? '-' : '+'}${String(Math.floor(Math.abs(m) / 60)).padStart(2, '0')}:${String(Math.abs(m) % 60).padStart(2, '0')}`
  switch (source) {
    case 'exif-offset':
      return { heading: 'Date Taken', note: `From the camera, taken at ${tz(offsetMin ?? 0)}` }
    case 'exif':
      return { heading: 'Date Taken', note: 'From the camera (no time zone recorded)' }
    case 'quicktime':
      return { heading: 'Date Recorded', note: 'From the video file' }
    case 'birthtime':
      return { heading: 'Date', note: 'File created - the file records no capture time' }
    case 'mtime':
      return { heading: 'Date', note: 'File last modified - the file records no capture time' }
    default:
      // Not in the catalogue (or not answered yet): say nothing rather than guess.
      return { heading: 'Date Taken', note: '' }
  }
}

interface MetadataPanelProps {
  file: ScannedFile
  isOpen: boolean
  onClose: () => void
  naturalDimensions: { width: number; height: number } | null
}

interface ParsedMetadata {
  camera?: string
  lens?: string
  iso?: string
  exposure?: string
  focalLength?: string
  dateTaken?: string
  location?: { lat: number; lng: number }
  dimensions?: string
  colorSpace?: string
  fileSize: string
  resolution?: string
}

function formatExposureTime(sec: any): string {
  const s = Number(sec)
  if (!s || isNaN(s)) return ''
  if (s >= 0.5) return s.toFixed(1) + 's'
  const denom = Math.round(1 / s)
  return `1/${denom}s`
}

function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 Bytes'
  const k = 1024
  const sizes = ['Bytes', 'KB', 'MB', 'GB']
  const i = Math.floor(Math.log(bytes) / Math.log(k))
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i]
}

export const MetadataPanel: React.FC<MetadataPanelProps> = ({
  file,
  isOpen,
  onClose,
  naturalDimensions
}) => {
  const [meta, setMeta] = useState<ParsedMetadata | null>(null)
  const [loading, setLoading] = useState(false)
  const [prov, setProv] = useState<{ source: string | null; offsetMin: number | null } | null>(null)

  useEffect(() => {
    if (!isOpen) return
    let live = true
    setProv(null)
    window.api
      .dateProvenance(file.path, file.volume_id)
      .then((p) => live && setProv(p))
      .catch(() => live && setProv(null))
    return () => {
      live = false
    }
  }, [file.path, isOpen])
  const dateInfo = dateProvenance(prov?.source, prov?.offsetMin)

  // A position the owner corrected on the map wins over what the file says.
  const [stored, setStored] = useState<{ lat: number | null; lng: number | null; corrected: boolean } | null>(null)
  const [restoring, setRestoring] = useState(false)
  const volumeId = file.volume_id ?? null
  useEffect(() => {
    if (!isOpen) return
    let live = true
    window.api
      .fileLocation(file.path, volumeId)
      .then((s) => live && setStored(s))
      .catch(() => live && setStored(null))
    return () => {
      live = false
      setStored(null)
    }
  }, [file.path, volumeId, isOpen])
  const restoreLocation = (): void => {
    setRestoring(true)
    void window.api
      .restoreFileLocation(file.path, volumeId)
      .then(() => window.api.fileLocation(file.path, volumeId))
      .then((s) => {
        setStored(s)
        // The map under the viewer re-reads its pins (MapPage).
        window.dispatchEvent(new Event('df-locations-changed'))
      })
      .catch(() => undefined)
      .finally(() => setRestoring(false))
  }

  useEffect(() => {
    if (!isOpen) return
    setLoading(true)

    const fetchExif = async () => {
      try {
        const isPhoto = ['.jpg', '.jpeg', '.png', '.webp', '.heic'].includes(file.ext.toLowerCase())
        let exifData: any = {}

        if (isPhoto) {
          const url = mediaUrl(file.path, file.volume_id)
          const res = await fetch(url)
          const buffer = await res.arrayBuffer()
          exifData = await exifr.parse(buffer, true) || {}
        }

        const sizeStr = formatBytes(file.size)

        // Determine dimensions
        let dimStr = ''
        let resStr = ''
        const w = naturalDimensions?.width || exifData.ExifImageWidth || exifData.ImageWidth
        const h = naturalDimensions?.height || exifData.ExifImageHeight || exifData.ImageHeight
        if (w && h) {
          dimStr = `${w} × ${h}`
          const mp = ((w * h) / 1000000).toFixed(1)
          resStr = `${mp} MP`
        }

        // Camera strings
        const make = exifData.Make || ''
        const model = exifData.Model || ''
        const camera = make || model ? `${make} ${model}`.trim() : undefined

        // Lens
        const lens = exifData.LensModel || exifData.LensInfo || undefined

        // ISO
        const iso = exifData.ISOSpeedRatings || exifData.ISO || undefined

        // Exposure / Shutter Speed
        const exposure = formatExposureTime(exifData.ExposureTime)

        // Focal Length
        const focalLength = exifData.FocalLength ? `${exifData.FocalLength} mm` : undefined

        // Date taken
        const dateTaken = exifData.DateTimeOriginal
          ? new Date(exifData.DateTimeOriginal).toLocaleString()
          : file.date
            ? new Date(file.date).toLocaleString()
            : undefined

        // Location coordinates
        let location: { lat: number; lng: number } | undefined = undefined
        const lat = exifData.latitude ?? exifData.GPSLatitude ?? file.lat
        const lng = exifData.longitude ?? exifData.GPSLongitude ?? file.lng
        if (typeof lat === 'number' && typeof lng === 'number') {
          location = { lat, lng }
        }

        // Color Space
        let colorSpace: string | undefined = undefined
        if (exifData.ColorSpace === 1) {
          colorSpace = 'sRGB'
        } else if (exifData.ColorSpace === 2 || exifData.ColorSpace === 65535) {
          colorSpace = 'Adobe RGB'
        }

        setMeta({
          camera,
          lens,
          iso: iso ? String(iso) : undefined,
          exposure,
          focalLength,
          dateTaken,
          location,
          dimensions: dimStr || undefined,
          resolution: resStr || undefined,
          colorSpace,
          fileSize: sizeStr
        })
      } catch (err) {
        console.error('Error parsing EXIF metadata', err)
        setMeta({
          fileSize: formatBytes(file.size),
          dateTaken: file.date ? new Date(file.date).toLocaleString() : undefined
        })
      } finally {
        setLoading(false)
      }
    }

    fetchExif()
  }, [file, isOpen, naturalDimensions])

  if (!isOpen) return null

  return (
    <div
      className="glass-panel glass-panel--drawer"
      style={{
        position: 'absolute',
        top: 0,
        right: 0,
        width: '320px',
        height: '100%',
        // Was an opaque #0c0c0f with no blur at all, which is why this never
        // read as glass. Surface now comes from .glass-panel.
        zIndex: 1500,
        display: 'flex',
        flexDirection: 'column',
        color: 'var(--app-fg, #f2f2f0)',
        overflowY: 'auto',
        // Stops a scroll that reaches the end of this list from continuing
        // into the gallery underneath.
        overscrollBehavior: 'contain',
        fontFamily: 'system-ui, sans-serif'
      }}
    >
      {/* Header */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '16px 20px',
          borderBottom: '1px solid rgba(255,255,255,0.04)'
        }}
      >
        <div style={{ fontSize: '15px', fontWeight: 600, color: '#ffffff' }}>Info</div>
        <button
          onClick={onClose}
          type="button"
          aria-label="Close info panel"
          title="Close info panel (I)"
          style={{
            background: 'transparent',
            border: 'none',
            color: 'var(--app-fg-dim, #8a8a8f)',
            fontSize: '18px',
            cursor: 'pointer',
            padding: '4px',
            borderRadius: '6px',
            display: 'flex',
            alignItems: 'center'
          }}
          onMouseEnter={(e) => (e.currentTarget.style.color = '#e11d2e')}
          onMouseLeave={(e) => (e.currentTarget.style.color = 'var(--app-fg-dim, #8a8a8f)')}
        >
          ✕
        </button>
      </div>

      {loading ? (
        <div
          style={{
            flex: 1,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            color: '#e11d2e',
            fontSize: '13px'
          }}
        >
          Loading metadata...
        </div>
      ) : (
        <div style={{ padding: '20px', display: 'flex', flexDirection: 'column', gap: '24px' }}>
          {/* File details */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
            <div style={{ fontSize: '11px', color: '#e11d2e', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.5px' }}>File Details</div>
            <div style={{ fontSize: '14px', fontWeight: 500, color: '#fff', wordBreak: 'break-all' }}>{file.name}</div>
            <div style={{ fontSize: '12px', color: 'var(--app-fg-dim, #8a8a8f)', marginTop: '4px', overflowWrap: 'anywhere', wordBreak: 'break-word' }}>
              Path: {file.path}
            </div>
            <div style={{ fontSize: '12px', color: 'var(--app-fg-dim, #8a8a8f)' }}>Size: {meta?.fileSize}</div>
            {meta?.dimensions && (
              <div style={{ fontSize: '12px', color: 'var(--app-fg-dim, #8a8a8f)' }}>
                Dimensions: {meta.dimensions} {meta.resolution ? `(${meta.resolution})` : ''}
              </div>
            )}
            {meta?.colorSpace && <div style={{ fontSize: '12px', color: 'var(--app-fg-dim, #8a8a8f)' }}>Color Space: {meta.colorSpace}</div>}
          </div>

          {/* EXIF */}
          {(meta?.camera || meta?.lens || meta?.iso || meta?.exposure || meta?.focalLength) && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              <div style={{ fontSize: '11px', color: 'var(--app-fg-dim, #8a8a8f)', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.5px' }}>Camera Properties</div>
              {meta.camera && (
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                  <span style={{ fontSize: '16px' }}>📷</span>
                  <div style={{ fontSize: '13px' }}>
                    <div style={{ color: '#fff', fontWeight: 500 }}>{meta.camera}</div>
                    <div style={{ fontSize: '11px', color: 'var(--app-fg-dim, #8a8a8f)' }}>Camera</div>
                  </div>
                </div>
              )}
              {meta.lens && (
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginTop: '4px' }}>
                  <span style={{ fontSize: '16px' }}>🔍</span>
                  <div style={{ fontSize: '13px' }}>
                    <div style={{ color: '#fff', fontWeight: 500 }}>{meta.lens}</div>
                    <div style={{ fontSize: '11px', color: 'var(--app-fg-dim, #8a8a8f)' }}>Lens</div>
                  </div>
                </div>
              )}
              {(meta.exposure || meta.iso || meta.focalLength) && (
                <div style={{ display: 'flex', gap: '16px', background: 'var(--app-surface-2, var(--app-surface-2, #161619))', padding: '10px 12px', borderRadius: '8px', marginTop: '6px' }}>
                  {meta.exposure && (
                    <div style={{ flex: 1, textAlign: 'center' }}>
                      <div style={{ fontSize: '12px', color: '#fff', fontWeight: 600 }}>{meta.exposure}</div>
                      <div style={{ fontSize: '10px', color: 'var(--app-fg-dim, #8a8a8f)' }}>Shutter</div>
                    </div>
                  )}
                  {meta.focalLength && (
                    <div style={{ flex: 1, textAlign: 'center' }}>
                      <div style={{ fontSize: '12px', color: '#fff', fontWeight: 600 }}>{meta.focalLength}</div>
                      <div style={{ fontSize: '10px', color: 'var(--app-fg-dim, #8a8a8f)' }}>Focal</div>
                    </div>
                  )}
                  {meta.iso && (
                    <div style={{ flex: 1, textAlign: 'center' }}>
                      <div style={{ fontSize: '12px', color: '#fff', fontWeight: 600 }}>ISO {meta.iso}</div>
                      <div style={{ fontSize: '10px', color: 'var(--app-fg-dim, #8a8a8f)' }}>ISO</div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Date Taken */}
          {meta?.dateTaken && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
              <div style={{ fontSize: '11px', color: 'var(--app-fg-dim, #8a8a8f)', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.5px' }}>
                {dateInfo.heading}
              </div>
              <div style={{ fontSize: '13px', color: 'var(--app-fg, #f2f2f0)', display: 'flex', alignItems: 'center', gap: '8px' }}>
                <span>📅</span> {meta.dateTaken}
              </div>
              {dateInfo.note && (
                <div data-date-source={prov?.source ?? ''} style={{ fontSize: '10px', color: 'var(--app-fg-dim, #8a8a8f)' }}>
                  {dateInfo.note}
                </div>
              )}
            </div>
          )}

          {stored?.corrected && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
              <div style={{ fontSize: '11px', color: 'var(--app-fg-dim, #8a8a8f)', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.5px' }}>Location</div>
              <div style={{ fontSize: '12px' }}>
                {stored.lat !== null && stored.lng !== null
                  ? `${stored.lat.toFixed(5)}, ${stored.lng.toFixed(5)}`
                  : 'Not shown on the map'}
              </div>
              <div style={{ fontSize: '10px', color: 'var(--app-fg-dim, #8a8a8f)' }}>
                Corrected by you in DiskFrame. The file itself is unchanged.
              </div>
              <button
                type="button"
                className="df-button"
                style={{ alignSelf: 'flex-start' }}
                disabled={restoring}
                onClick={restoreLocation}
              >
                {restoring ? 'Restoring…' : "Use the file's own location"}
              </button>
            </div>
          )}

          {/* GPS Location */}
          {!stored?.corrected && meta?.location && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
              <div style={{ fontSize: '11px', color: 'var(--app-fg-dim, #8a8a8f)', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.5px' }}>Location</div>
              <div style={{ fontSize: '12px', color: '#e11d2e', display: 'flex', alignItems: 'center', gap: '8px' }}>
                <span>📍</span>
                <a
                  href={`https://www.google.com/maps/search/?api=1&query=${meta.location.lat},${meta.location.lng}`}
                  target="_blank"
                  rel="noreferrer"
                  style={{ color: '#e11d2e', textDecoration: 'none', fontWeight: 500 }}
                  onMouseEnter={(e) => (e.currentTarget.style.textDecoration = 'underline')}
                  onMouseLeave={(e) => (e.currentTarget.style.textDecoration = 'none')}
                >
                  {meta.location.lat.toFixed(5)}, {meta.location.lng.toFixed(5)}
                </a>
              </div>
              <div style={{ fontSize: '10px', color: 'var(--app-fg-dim, #8a8a8f)', marginTop: '2px' }}>Opens external map view</div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
