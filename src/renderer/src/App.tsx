import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import { Virtuoso } from 'react-virtuoso'

// ─── BROWSER MOCKS FOR TESTING & WEB ENVIRONMENT ──────────────────────────────────
if (typeof window !== 'undefined' && !window.api) {
  const drivesUpdatedListeners = new Set<(d: any[]) => void>()
  const favouritesUpdatedListeners = new Set<(f: { drive: string; files: any[] }) => void>()
  const scanProgressListeners = new Set<(p: any) => void>()
  const scanCompleteListeners = new Set<(c: any) => void>()
  const filesUpdatedListeners = new Set<(g: any) => void>()
  const thumbReadyListeners = new Set<(t: any) => void>()
  const favouriteToggledListeners = new Set<(t: any) => void>()
  const fsIoProgressListeners = new Set<(p: any) => void>()

  const generateMockFiles = (): Record<string, ScannedFile[]> => {
    const groups: Record<string, ScannedFile[]> = {}
    const extList = ['.jpg', '.png', '.mp4', '.pdf', '.mov']
    const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
    const years = ['2026', '2025', '2024']

    let fileIndex = 1
    years.forEach(year => {
      months.forEach(month => {
        const key = `${month} ${year}`
        groups[key] = []
        for (let i = 0; i < 35; i++) {
          const id = fileIndex++
          const ext = extList[id % extList.length]
          const dateStr = `${year}-${String(months.indexOf(month) + 1).padStart(2, '0')}-${String((id % 28) + 1).padStart(2, '0')}T10:00:00Z`
          groups[key].push({
            path: `C:\\MockMedia\\file_${id}${ext}`,
            name: `file_${id}`,
            ext: ext,
            size: 1024 * 1024 * (id % 15 + 1),
            date: dateStr,
            year: year,
            month: month,
            lat: id % 10 === 0 ? 37.7749 + (id % 5) * 0.1 : null,
            lng: id % 10 === 0 ? -122.4194 + (id % 5) * 0.1 : null,
            drive: 'C:',
            favourited: id % 13 === 0 ? 1 : 0,
            thumb: null
          })
        }
      })
    })
    return groups
  }

  (window as any).api = {
    getDrives: () => {
      const drives = [{ name: 'C:', total: 512, free: 256, used: 256, filesystem: 'NTFS' }]
      setTimeout(() => {
        drivesUpdatedListeners.forEach(l => l(drives))
      }, 50)
    },
    getFavourites: (drive: string) => {
      setTimeout(() => {
        favouritesUpdatedListeners.forEach(l => l({ drive, files: [] }))
      }, 50)
    },
    getFiles: (drive: string) => {
      const mockGroups = generateMockFiles()
      setTimeout(() => {
        filesUpdatedListeners.forEach(l => l({ drive, groups: mockGroups, reason: 'initial' }))
      }, 50)
    },
    scanDrive: (drive: string) => {
      let progress = 0
      const interval = setInterval(() => {
        progress += 200
        scanProgressListeners.forEach(l => l({ count: progress }))
        if (progress >= 1200) {
          clearInterval(interval)
          scanCompleteListeners.forEach(l => l({ drive, count: 1200 }))
        }
      }, 100)
    },
    toggleFavourite: (filePath: string) => {
      setTimeout(() => {
        favouriteToggledListeners.forEach(l => l({ filePath, isFav: true }))
      }, 50)
    },
    onDrivesUpdated: (cb: any) => { drivesUpdatedListeners.add(cb); return () => drivesUpdatedListeners.delete(cb) },
    onFavouritesUpdated: (cb: any) => { favouritesUpdatedListeners.add(cb); return () => favouritesUpdatedListeners.delete(cb) },
    onScanProgress: (cb: any) => { scanProgressListeners.add(cb); return () => scanProgressListeners.delete(cb) },
    onScanComplete: (cb: any) => { scanCompleteListeners.add(cb); return () => scanCompleteListeners.delete(cb) },
    onFilesUpdated: (cb: any) => { filesUpdatedListeners.add(cb); return () => filesUpdatedListeners.delete(cb) },
    onThumbReady: (cb: any) => { thumbReadyListeners.add(cb); return () => thumbReadyListeners.delete(cb) },
    onFavouriteToggled: (cb: any) => { favouriteToggledListeners.add(cb); return () => favouriteToggledListeners.delete(cb) },
    onFsIoProgress: (cb: any) => { fsIoProgressListeners.add(cb); return () => fsIoProgressListeners.delete(cb) },
    getTileSize: async () => 120,
    setTileSize: async () => {},
    getTrashedFiles: async () => [],
    getTrashCount: async () => 0
  }
}


import MediaViewer, { findTileBox } from './components/media-viewer/MediaViewer'
// three.js and the globe are most of the renderer bundle and only the Places
// globe uses them; loading them on demand keeps them out of startup parsing.
const GlobeView = React.lazy(() => import('./components/GlobeView'))
import SearchAgent from './components/SearchAgent'
import DriveSelectionView from './components/DriveSelectionView'
import DropOverlay from './components/DropOverlay'
import { dropSummary } from '../../main/dropImport'
import { startFileDrag } from './dragPreview'
import PhotoGrid from './components/PhotoGrid'
import MagneticDock from './components/MagneticDock'
import MapPage from './components/MapPage'
import { videoExts } from '../../main/validation'
import UnresolvedFolders from './components/UnresolvedFolders'
import AppearanceSetting from './components/AppearanceSetting'
import { CalendarSettings } from './components/CalendarSettings'
import { AddToCollectionDialog, EventsSection } from './components/Events'
import { DriveScopeChip } from './components/AllDrives'
import { ALL_DRIVES_KEY as ALL_DRIVES } from '../../main/libraryQuery'
import AboutConnect, { SupportCard } from './components/AboutConnect'
import DuplicatesPage from './components/Duplicates'
import DiskUsagePage from './components/DiskUsage'
import FoldersPage from './components/Folders'
import GlassSelect from './components/GlassSelect'
import { UpdateNotice, UpdateSettings } from './components/Updates'
import { PrivacySettings, StartupSheets } from './components/ReleaseAndPrivacy'
import DateScrubber from './components/DateScrubber'
import TransferMenu, { type TransferDrive } from './components/TransferMenu'
import TransferProgress, { type TransferJob } from './components/TransferProgress'
import { sourceFolder, type TransferResult } from '../../main/transferProgress'
import { progressiveUpdateAction, groupSelectionRange } from '../../main/progressiveLibrary'
import { useLibrary, groupYear, type AnchorTarget, type LibraryGroup, type LibraryQuery } from './hooks/useLibrary'
import type { GalleryAnchor } from '../../main/galleryAnchor'

/**
 * Group keys come out of SQL in a sortable form (an ISO date slice, rounded
 * coordinates, a flag). Turning them into something readable stays here so
 * locale formatting never has to happen in a query.
 */
function makeGroupFormatter(groupBy: string): (key: string) => string {
  if (groupBy === 'day') {
    const fmt = new Intl.DateTimeFormat(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })
    return (k) => { const d = new Date(k + 'T00:00:00'); return isNaN(d.getTime()) ? 'Unknown date' : fmt.format(d) }
  }
  if (groupBy === 'month') {
    const fmt = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'long' })
    return (k) => { const d = new Date(k + '-01T00:00:00'); return isNaN(d.getTime()) ? 'Unknown date' : fmt.format(d) }
  }
  if (groupBy === 'year') return (k) => k || 'Unknown year'
  if (groupBy === 'location') return (k) => (k === 'none' ? 'No location info' : `Coords (${k})`)
  if (groupBy === 'none') return () => 'All files'
  return (k) => (k === 'fav' ? 'Favourites' : 'Other files')
}

// Module level so the menu gets one stable array, not a new one per render.
const SORT_OPTIONS: { value: 'date' | 'size-desc' | 'size-asc'; label: string }[] = [
  { value: 'date', label: 'Sort by Date' },
  { value: 'size-desc', label: 'Size: largest first' },
  { value: 'size-asc', label: 'Size: smallest first' }
]
import {
  FolderArchive,
  Image as ImageIcon,
  Film,
  FileText,
  Camera,
  Map as MapIcon,
  Star,
  Heart,
  Trash2,
  AlertTriangle,
  RotateCcw,
  Sparkles,
  Check,
  Play,
  FolderOpen,
  Copy,
  X,
  Settings,
  ArrowLeft,
  PanelLeft,
  PanelLeftClose,
  Maximize2,
  Minimize2,
  Minus,
  Compass,
  LayoutGrid,
  Monitor,
  CirclePlay,
  Search as SearchIcon,
  ChartPie
} from 'lucide-react'
import { SettingsCard, SettingRow, SettingsSwitch, SettingsSlider } from './components/SettingsCard'
import { mediaUrl } from '../../main/mediaUrl'

/**
 * The window's corner controls, in the familiar three dots: close, minimise,
 * and the app's own full screen (F11 does the same). The glyphs show while the
 * pointer is over the group; each button is labelled with what it will do, so
 * leaving full screen is never a guess. Separate from the viewer's full screen,
 * which belongs to the viewer.
 */
function WindowControls({ on, onToggle, floating }: { on: boolean; onToggle: () => void; floating?: boolean }): React.JSX.Element {
  return (
    <div className={`df-window-controls${floating ? ' is-floating' : ''}`} role="group" aria-label="Window">
      <button type="button" className="df-wc df-wc-close" title="Close DiskFrame" aria-label="Close DiskFrame" onClick={() => void window.api.closeWindow()}>
        <X size={8} strokeWidth={3} aria-hidden />
      </button>
      <button type="button" className="df-wc df-wc-min" title="Minimize" aria-label="Minimize" onClick={() => void window.api.minimizeWindow()}>
        <Minus size={8} strokeWidth={3} aria-hidden />
      </button>
      <button
        type="button"
        className="df-wc df-wc-full"
        title={on ? 'Exit full screen (F11)' : 'Full screen (F11)'}
        aria-label={on ? 'Exit full screen' : 'Enter full screen'}
        onClick={onToggle}
      >
        {on ? <Minimize2 size={7} strokeWidth={3} aria-hidden /> : <Maximize2 size={7} strokeWidth={3} aria-hidden />}
      </button>
    </div>
  )
}

interface DriveInfo {
  name: string
  filesystem: string
  total: number
  used: number
  free: number
}

export interface ScannedFile {
  path: string
  name: string
  ext: string
  size: number
  /** Modified time (ms) when last indexed; rows from SELECT * carry it. */
  mtime?: number | null
  date: string
  year: string
  month: string
  lat: number | null
  lng: number | null
  drive: string
  favourited: number
  thumb: string | null
  trashed_at?: string | null
  /** The volume this row was verified to come from; null/absent for a
   *  pre-identity legacy row. Passed back on single-file actions so a path
   *  shared by two different volumes can never be acted on ambiguously. */
  volume_id?: string | null
  /** All Drives: this row's drive is not the one mounted at its letter now (set by the main process). */
  offline?: boolean
}

const photoExts = ['.jpg', '.jpeg', '.png', '.webp', '.heic']
/** What a Years card can show: photos and videos, never documents. */
const PREVIEW_EXTS = new Set([...photoExts, ...videoExts])
const docExts = ['.pdf', '.docx', '.doc', '.txt', '.xlsx', '.pptx', '.csv']

const ScanProgressDisplay: React.FC<{ scanning: boolean; scanCount: number }> = React.memo(({ scanning, scanCount }) => {
  if (!scanning) return null
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: '8px',
        fontSize: '10px',
        color: '#ffffff',
        fontWeight: 600,
        background: 'rgba(225, 29, 46, 0.15)',
        border: '1px solid rgba(225, 29, 46, 0.4)',
        borderRadius: '3px',
        padding: '2px 8px',
        letterSpacing: '0.5px'
      }}
    >
      <div
        style={{
          width: '8px',
          height: '8px',
          borderRadius: '50%',
          border: '2px solid rgba(255,255,255,0.2)',
          borderTop: '2px solid #e11d2e',
          animation: 'tileSpin 0.8s linear infinite'
        }}
      />
      <span>Fast Enumeration: <strong style={{ color: '#e11d2e' }}>{scanCount.toLocaleString()}</strong> files mapped</span>
    </div>
  )
})
function thumbUrl(file: ScannedFile): string {
  return file.thumb ? mediaUrl(file.thumb) : mediaUrl(file.path, file.volume_id)
}

export const FileTile = React.memo(({
  file, onOpen, onFav, isFav, isSelected, onSelect, onContextMenu, tileSize, isTrashView, onRestore, onDeletePermanently, onDragStart, selectedPaths
}: {
  file: ScannedFile
  /** Changes when file.thumb is patched in place, so memo re-renders. */
  thumbKey?: string | null
  onOpen: (f: ScannedFile, e: React.MouseEvent) => void
  onFav: (f: ScannedFile) => void
  isFav: boolean
  isSelected: boolean
  onSelect: (f: ScannedFile, e: React.MouseEvent) => void
  onContextMenu: (f: ScannedFile, e: React.MouseEvent) => void
  tileSize: number
  isTrashView?: boolean
  onRestore?: (f: ScannedFile) => void
  onDeletePermanently?: (f: ScannedFile) => void
  onDragStart?: (file: ScannedFile, e: React.DragEvent) => void
  selectedPaths?: string[]
}): React.JSX.Element => {
  // Loaded / failed are remembered PER IMAGE KEY, not reset in an effect:
  // the reset ran after paint, and a cached thumbnail's load event could fire
  // before it, so the reset wiped the flag and the tile kept its spinner
  // forever over a fully loaded image (found on the Events page).
  const [loadedKey, setLoadedKey] = useState<string | null>(null)
  const [errorKey, setErrorKey] = useState<string | null>(null)
  const [hovered, setHovered] = useState(false)
  const isPhoto = photoExts.includes(file.ext.toLowerCase())
  const isVideo = videoExts.includes(file.ext.toLowerCase())
  const isDoc = docExts.includes(file.ext.toLowerCase())
  const hasThumb = !!file.thumb
  const imgKey = file.thumb ?? 'no-thumb'
  const loaded = loadedKey === imgKey
  const error = errorKey === imgKey

  const iconSize = tileSize < 80 ? 20 : 28
  const subFontSize = tileSize < 80 ? '7px' : '9px'

  const dragInfoRef = useRef<{
    startX: number
    startY: number
    isDragging: boolean
    hasTriggered: boolean
  } | null>(null)

  const handleMouseDown = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0 || isTrashView) return
    e.currentTarget.style.transform = 'scale(0.97)'
    dragInfoRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      isDragging: false,
      hasTriggered: false
    }
  }, [isTrashView])

  const handleMouseMove = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    if (!dragInfoRef.current || dragInfoRef.current.hasTriggered || isTrashView) return
    const dx = e.clientX - dragInfoRef.current.startX
    const dy = e.clientY - dragInfoRef.current.startY
    const dist = Math.hypot(dx, dy)

    if (dist > 5) {
      dragInfoRef.current.isDragging = true
      dragInfoRef.current.hasTriggered = true
      e.preventDefault()
      e.currentTarget.style.transform = 'scale(1)'

      const filePaths = (isSelected && selectedPaths && selectedPaths.length > 0 && selectedPaths.includes(file.path))
        ? selectedPaths
        : [file.path]

      startFileDrag(filePaths, e.currentTarget)
    }
  }, [file.path, isSelected, selectedPaths, isTrashView])

  const handleMouseUp = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    e.currentTarget.style.transform = 'scale(1)'
    const wasDragging = dragInfoRef.current?.isDragging
    dragInfoRef.current = null
    if (!wasDragging) {
      onOpen(file, e)
    }
  }, [file, onOpen])

  const handleMouseLeave = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    setHovered(false)
    e.currentTarget.style.transform = 'scale(1)'
  }, [])

  return (
    <div
      onContextMenu={(e) => onContextMenu(file, e)}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={handleMouseLeave}
      onMouseDown={handleMouseDown}
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
      draggable={!isTrashView}
      onDragStart={(e) => onDragStart?.(file, e)}
      data-grid-tile={file.path}
      style={{
        borderRadius: '4px', // CRED style sharp corners
        aspectRatio: '1',
        cursor: 'pointer',
        overflow: 'hidden',
        background: 'var(--app-surface, var(--app-surface, #111114))',
        position: 'relative',
        border: `1px solid ${isSelected ? '#e11d2e' : hovered ? 'rgba(225,29,46,0.4)' : 'rgba(255,255,255,0.04)'}`,
        outline: isSelected ? '1px solid #e11d2e' : 'none',
        outlineOffset: '2px',
        transform: 'scale(1) translateY(0)',
        opacity: 1,
        boxShadow: 'none',
        transition: 'transform 0.15s cubic-bezier(0.34, 1.56, 0.64, 1), border-color 0.15s, opacity 0.35s',
        zIndex: hovered ? 2 : 1
      }}
    >
      {(isPhoto || isVideo) && (isPhoto ? !error : (hasThumb && !error)) ? (
        <>
          {!loaded && (
            <div style={{ position: 'absolute', inset: 0, background: 'var(--app-surface, var(--app-surface, #111114))', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <div style={{ width: '16px', height: '16px', border: '1.5px solid #202025', borderTop: '1.5px solid #e11d2e', borderRadius: '0%', animation: 'tileSpin 0.8s linear infinite' }} />
            </div>
          )}
          <img key={imgKey} src={thumbUrl(file)} loading="lazy" decoding="async"
            onLoad={() => setLoadedKey(imgKey)} onError={() => { setErrorKey(imgKey); setLoadedKey(imgKey) }}
            style={{ width: '100%', height: '100%', objectFit: 'cover', opacity: loaded ? 1 : 0, transition: 'opacity 0.2s', willChange: 'transform' }}
          />
          {isVideo && loaded && (
            <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(0,0,0,0.2)' }}>
              <div style={{ width: '26px', height: '26px', borderRadius: '4px', background: 'rgba(0,0,0,0.65)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '11px', transition: 'transform 0.15s cubic-bezier(0.34, 1.56, 0.64, 1)' }}>
                <Play size={12} fill="#ffffff" stroke="none" />
              </div>
            </div>
          )}
        </>
      ) : isVideo ? (
        <div style={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '4px', background: '#1b1212' }}>
          <Film size={iconSize} color="#e11d2e" />
          <div style={{ fontSize: subFontSize, color: 'var(--app-fg-dim, #8a8a8f)', textTransform: 'uppercase', letterSpacing: '0.5px' }}>{file.ext}</div>
          {tileSize >= 80 && <div style={{ fontSize: '8px', color: 'var(--app-fg-dim, #8a8a8f)', maxWidth: '90%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', textTransform: 'uppercase', letterSpacing: '0.5px' }}>{file.name}</div>}
        </div>
      ) : isDoc ? (
        <div style={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '4px', background: '#121a1b' }}>
          <FileText size={iconSize} color="#d0d0e0" />
          <div style={{ fontSize: subFontSize, color: 'var(--app-fg-dim, #8a8a8f)', textTransform: 'uppercase', letterSpacing: '0.5px' }}>{file.ext}</div>
          {tileSize >= 80 && <div style={{ fontSize: '8px', color: 'var(--app-fg-dim, #8a8a8f)', maxWidth: '90%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', textTransform: 'uppercase', letterSpacing: '0.5px' }}>{file.name}</div>}
        </div>
      ) : (
        <div style={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '4px' }}>
          <ImageIcon size={iconSize} color="var(--app-fg-dim, #8a8a8f)" />
          <div style={{ fontSize: subFontSize, color: 'var(--app-fg-dim, #8a8a8f)', textTransform: 'uppercase', letterSpacing: '0.5px' }}>{file.ext}</div>
        </div>
      )}

      {tileSize >= 70 && (
        <div style={{
          position: 'absolute', bottom: 0, left: 0, right: 0, padding: '20px 6px 5px',
          background: 'linear-gradient(to top, rgba(0,0,0,0.9) 0%, rgba(0,0,0,0.4) 50%, transparent 100%)',
          display: 'flex', alignItems: 'flex-end',
          opacity: hovered ? 1 : 0,
          transition: 'opacity 0.25s', pointerEvents: 'none'
        }}>
          <div style={{ fontSize: '9px', fontWeight: 600, color: 'var(--app-fg, #f2f2f0)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', width: '100%', textTransform: 'uppercase', letterSpacing: '0.5px' }}>{file.name}</div>
        </div>
      )}

      {/* Select item checkbox overlay */}
      {!isTrashView && (
        <div onClick={(e) => { e.stopPropagation(); onSelect(file, e) }}
          style={{ position: 'absolute', top: '4px', left: '4px', width: '16px', height: '16px', borderRadius: '2px', background: isSelected ? '#e11d2e' : 'rgba(0,0,0,0.6)', border: `1.5px solid ${isSelected ? '#e11d2e' : 'rgba(255,255,255,0.3)'}`, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '9px', cursor: 'pointer', color: 'var(--app-fg, #f2f2f0)', opacity: hovered || isSelected ? 1 : 0, transition: 'opacity 0.15s' }}
        >
          {isSelected && <Check size={10} strokeWidth={3} />}
        </div>
      )}

      {/* Favorite Heart or Restore Icon */}
      {tileSize >= 70 && (
        isTrashView ? (
          <div onClick={(e) => { e.stopPropagation(); onRestore?.(file) }}
            style={{ position: 'absolute', top: '4px', right: '4px', width: '20px', height: '20px', borderRadius: '4px', background: 'rgba(0,0,0,0.6)', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', opacity: hovered ? 1 : 0, transition: 'opacity 0.15s' }}
            title="Restore File"
          >
            <RotateCcw size={12} color="var(--app-fg, #f2f2f0)" />
          </div>
        ) : (
          <div onClick={(e) => { e.stopPropagation(); onFav(file) }}
            style={{ position: 'absolute', top: '4px', right: '4px', width: '20px', height: '20px', borderRadius: '4px', background: 'rgba(0,0,0,0.6)', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', opacity: hovered || isFav ? 1 : 0, transition: 'opacity 0.15s' }}
          >
            <Heart size={12} color={isFav ? '#e11d2e' : 'var(--app-fg, #f2f2f0)'} fill={isFav ? '#e11d2e' : 'none'} />
          </div>
        )
      )}

      {/* Hover action bar for Trash deletion */}
      {isTrashView && hovered && tileSize >= 70 && (
        <div
          onClick={(e) => { e.stopPropagation(); onDeletePermanently?.(file) }}
          style={{
            position: 'absolute',
            bottom: '4px',
            right: '4px',
            background: '#e11d2e',
            color: 'var(--app-fg, #f2f2f0)',
            borderRadius: '2px',
            fontSize: '8px',
            fontWeight: 700,
            textTransform: 'uppercase',
            letterSpacing: '1px',
            padding: '3px 6px',
            cursor: 'pointer'
          }}
        >
          Delete Forever
        </div>
      )}
    </div>
  )
})



/** A generated thumbnail path, as opposed to nothing yet or a '!' status sentinel. */
/** '2010s' for '2014'; anything that is not a four-digit year groups as itself. */
function decadeOf(year: string | undefined): string {
  return year && /^\d{4}$/.test(year) ? year.slice(0, 3) + '0s' : (year ?? '')
}

function isUsableThumb(thumb: string | null | undefined): thumb is string {
  return !!thumb && thumb !== 'NO_FILE' && !thumb.startsWith('!')
}

/**
 * One cell of a Years card. Thumbnails only - never the original, which for a
 * HEIC or a video meant a full decode (or a broken image) per cell - and over
 * file:, as the grid loads them, rather than through the main process.
 */
function YearThumb({ path }: { path: string }): React.JSX.Element {
  const [err, setErr] = useState(false)
  if (err) return <Camera size={18} aria-hidden="true" />
  const src = 'file:///' + encodeURI(path.replace(/\\/g, '/')).replace(/#/g, '%23')
  return <img src={src} alt="" loading="lazy" decoding="async" onError={() => setErr(true)} />
}

function MapView({ files, onOpen }: { files: ScannedFile[]; onOpen: (f: ScannedFile, list: ScannedFile[], e?: React.MouseEvent) => void }): React.JSX.Element {
  const mapRef = useRef<HTMLDivElement>(null)
  const mapInstanceRef = useRef<L.Map | null>(null)
  const geoFiles = files.filter(f => f.lat && f.lng)

  useEffect(() => {
    if (!mapRef.current) return
    if (mapInstanceRef.current) { mapInstanceRef.current.remove(); mapInstanceRef.current = null }

    const map = L.map(mapRef.current, { zoomControl: true, attributionControl: false }).setView([20, 0], 2)
    mapInstanceRef.current = map
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19 }).addTo(map)

    const grouped: Record<string, ScannedFile[]> = {}
    geoFiles.forEach(file => {
      if (!file.lat || !file.lng) return
      const key = `${Math.round(file.lat * 10) / 10},${Math.round(file.lng * 10) / 10}`
      if (!grouped[key]) grouped[key] = []
      grouped[key].push(file)
    })

    Object.entries(grouped).forEach(([, clusterFiles]) => {
      const first = clusterFiles[0]
      if (!first.lat || !first.lng) return
      const count = clusterFiles.length
      const hasThumb = !!first.thumb
      const iconHtml = hasThumb
        ? `<div style="width:44px;height:44px;border-radius:4px;overflow:hidden;border:2px solid #e11d2e;box-shadow:none;position:relative;"><img src="${mediaUrl(first.thumb!)}" style="width:100%;height:100%;object-fit:cover;" />${count > 1 ? `<div style="position:absolute;bottom:2px;right:2px;background:rgba(225,29,46,0.9);color:#fff;font-size:9px;font-weight:700;border-radius:2px;padding:1px 3px;">${count}</div>` : ''}</div>`
        : `<div style="width:36px;height:36px;border-radius:4px;background:#e11d2e;border:2px solid #fff;box-shadow:none;display:flex;align-items:center;justify-content:center;color:#fff;font-size:11px;font-weight:700;"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="color:white;"><path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/></svg></div>`
      const icon = L.divIcon({ html: iconHtml, className: '', iconSize: hasThumb ? [44, 44] : [36, 36], iconAnchor: hasThumb ? [22, 44] : [18, 36] })
      const marker = L.marker([first.lat, first.lng], { icon })
      const thumbsHtml = clusterFiles.slice(0, 4).map(f => {
        const src = f.thumb ? mediaUrl(f.thumb) : ''
        return src ? `<img src="${src}" style="width:56px;height:56px;object-fit:cover;border-radius:4px;" />` : `<div style="width:56px;height:56px;background:#222226;border-radius:4px;display:flex;align-items:center;justify-content:center;font-size:18px;">${videoExts.includes(f.ext.toLowerCase()) ? '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="color:var(--app-fg-dim, #8a8a8f);"><rect x="2" y="2" width="20" height="20" rx="2.18" ry="2.18"/><line x1="7" y1="2" x2="7" y2="22"/><line x1="17" y1="2" x2="17" y2="22"/><line x1="2" y1="12" x2="22" y2="12"/><line x1="2" y1="7" x2="7" y2="7"/><line x1="2" y1="7" x2="7" y2="7"/><line x1="2" y1="17" x2="7" y2="17"/><line x1="17" y1="17" x2="22" y2="17"/><line x1="17" y1="7" x2="22" y2="7"/></svg>' : '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="color:var(--app-fg-dim, #8a8a8f);"><path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z"/><polyline points="14 2 14 8 20 8"/></svg>'}</div>`
      }).join('')
      marker.bindPopup(`<div style="font-size:12px;min-width:140px;font-family:system-ui,sans-serif;"><div style="font-weight:600;margin-bottom:6px;color:var(--app-fg, #f2f2f0);">${count} file${count > 1 ? 's' : ''}</div><div style="display:flex;gap:4px;flex-wrap:wrap;margin-bottom:6px;">${thumbsHtml}</div><div style="font-size:10px;color:var(--app-fg-dim, #8a8a8f);">${new Date(first.date).toLocaleDateString()}</div>${count > 4 ? `<div style="font-size:10px;color:#e11d2e;margin-top:2px;">+${count - 4} more</div>` : ''}</div>`, { maxWidth: 200 })
      
      marker.on('click', (e) => {
        if (count > 1) {
          map.setView([first.lat!, first.lng!], map.getZoom() + 2)
        } else {
          onOpen(first, clusterFiles, e.originalEvent as any)
        }
      })
      marker.addTo(map)
    })

    if (geoFiles.length > 0) {
      const lats = geoFiles.map(f => f.lat!)
      const lngs = geoFiles.map(f => f.lng!)
      map.fitBounds(L.latLngBounds([Math.min(...lats), Math.min(...lngs)], [Math.max(...lats), Math.max(...lngs)]), { padding: [40, 40], maxZoom: 12 })
    }

    return () => { map.remove(); mapInstanceRef.current = null }
  }, [files, geoFiles, onOpen])

  return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
      {geoFiles.length === 0 ? (
        <div style={{ flex: 1, background: 'var(--app-surface, var(--app-surface, #111114))', borderRadius: '4px', border: '1px solid rgba(255,255,255,0.04)', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '12px' }}>
          <MapIcon size={48} style={{ color: 'var(--app-fg-muted, #52525b)' }} />
          <div style={{ fontSize: '13px', color: 'var(--app-fg-dim, #8a8a8f)', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '1px' }}>No Location Information</div>
          <div style={{ fontSize: '11px', color: 'var(--app-fg-muted, #52525b)' }}>Photos with GPS EXIF metadata will be plotted here.</div>
        </div>
      ) : (
        <div ref={mapRef} style={{ flex: 1, borderRadius: '4px', overflow: 'hidden', minHeight: '400px', border: '1px solid rgba(255,255,255,0.05)' }} />
      )}
    </div>
  )
}



// ─── MEMOIZED SCROLL CONTENT AREA TO ISOLATE RE-RENDERS ───────────────────────
const MainContentArea: React.FC<{
  activeNav: string
  activeView: string
  scanning: boolean
  scanCount: number
  selectedDrive: string | null
  drives: DriveInfo[]
  handleDriveClick: (name: string) => void
  /**
   * A bounded list of rows, for the few views that need a list rather than a
   * viewport: the map, the globe and the search overlay. Empty unless one of
   * them is open. `rowListTruncated` says the library is larger than this, so
   * those views can say so instead of presenting a slice as the whole drive.
   */
  rowList: ScannedFile[]
  rowListTruncated: boolean
  favourites: Set<string>
  /** Every favourite row across all drives, already filtered by the main process. */
  favRecords: ScannedFile[]
  selected: Set<string>
  handleTileOpen: (file: ScannedFile, indexOrList: number | ScannedFile[], e?: React.MouseEvent) => void
  handleFav: (file: ScannedFile) => void
  handleSelect: (file: ScannedFile, e: React.MouseEvent) => void
  handleTileContextMenu: (file: ScannedFile, currentList: ScannedFile[], e: React.MouseEvent) => void
  onOpenSettings: () => void
  trashedFiles: ScannedFile[]
  handleRestore: (file: ScannedFile) => void
  setShowEmptyTrashConfirm: (show: boolean) => void
  setFileToDeletePermanently: (file: ScannedFile) => void
  yearFilter: string | null
  setYearFilter: (year: string | null) => void
  tileSize: number
  setTileSize: (size: number) => void
  onTileSizeChange: (percent: number) => void
  onTileSizeCommit: (size: number) => void
  transitioning: boolean
  setTransitioning: (transitioning: boolean) => void
  libraryGroups: LibraryGroup[]
  getRow: (index: number) => ScannedFile | undefined
  pageVersion: number
  ensureRange: (start: number, end: number) => void
  /** Four thumbnails per year for the Years cards, read outside the page cache. */
  yearPreviews: Record<string, ScannedFile[]>
  /** The gallery's query, so the Map page honours the same filter and search. */
  libraryQuery: LibraryQuery | null
  /** Called after a folder relink, to re-read the library with the new paths. */
  onFoldersRelinked: () => void
  formatGroupKey: (key: string) => string
  handleWheel: (e: React.WheelEvent) => void
  handleGroupCheckboxClick: (groupKey: string, e: React.MouseEvent) => void
  handleMarquee: (paths: string[], add: boolean, done: boolean) => void
  handleEmptyGridClick: () => void
  groupBy: string
  onDragStart: (file: ScannedFile, e: React.DragEvent) => void
  setActiveView: (view: string) => void
  onGridZoomOutBeyond: () => void
  onGridZoomInBeyond: () => void
  /** Where to put the viewport after a rearrangement (useLibrary). */
  anchorTarget: AnchorTarget | null
  /** The active view's "what is at the top now" probe, for App to capture before a rearrangement. */
  anchorProbeRef: React.MutableRefObject<((mode: GalleryAnchor['mode']) => GalleryAnchor | null) | null>
  thumbVersion: number
  hoverPreviewsEnabled: boolean
  onHoverPreviewsChange: (enabled: boolean) => void
  deleteMode: 'recycle' | 'permanent'
  onDeleteModeChange: (mode: 'recycle' | 'permanent') => void
  /** Duplicates: sends these files to DiskFrame Trash, the same way the gallery does. */
  onTrashFiles: (files: ScannedFile[]) => Promise<void>
  aiSearchButtonEnabled: boolean
  onAiSearchButtonChange: (enabled: boolean) => void
  startFullscreen: boolean
  onStartFullscreenChange: (on: boolean) => void
  unresolvedKey: number
  libraryState: 'idle' | 'loading' | 'ready'
  /** Discovery is still running, so every count on screen is a lower bound. */
  discovering: boolean
  /** True once the lightweight group summary confirms this drive has files -
   *  long before the full row fetch (driveFiles) completes. Lets the grid
   *  itself appear promptly without waiting on that slower fetch. */
  librarySummaryHasData: boolean
  runtimeMode: {
    safeMode: boolean
    userDataPath: string
    isDefaultUserData: boolean
    appVersion: string
    buildCommit: string
  } | null
  driveOpened: { drive: string; indexed: number; needsInitialScan: boolean; identityUnresolved: boolean } | null
  onReconcile: () => void
  onCancelScan: () => void
}> = React.memo(({
  activeNav,
  activeView,
  scanning,
  scanCount,
  selectedDrive,
  drives,
  handleDriveClick,
  rowList,
  rowListTruncated,
  favourites,
  favRecords,
  selected,
  handleTileOpen,
  handleFav,
  handleSelect,
  handleTileContextMenu,
  onOpenSettings,
  trashedFiles,
  handleRestore,
  setShowEmptyTrashConfirm,
  setFileToDeletePermanently,
  yearFilter,
  setYearFilter,
  tileSize,
  onTileSizeChange,
  onTileSizeCommit,
  transitioning,
  libraryGroups,
  getRow,
  pageVersion,
  ensureRange,
  yearPreviews,
  libraryQuery,
  onFoldersRelinked,
  formatGroupKey,
  handleWheel,
  handleGroupCheckboxClick,
  handleMarquee,
  handleEmptyGridClick,
  groupBy,
  onDragStart,
  setActiveView,
  onGridZoomOutBeyond,
  onGridZoomInBeyond,
  anchorTarget,
  anchorProbeRef,
  thumbVersion,
  hoverPreviewsEnabled,
  onHoverPreviewsChange,
  deleteMode,
  onDeleteModeChange,
  onTrashFiles,
  aiSearchButtonEnabled,
  onAiSearchButtonChange,
  startFullscreen,
  onStartFullscreenChange,
  unresolvedKey,
  libraryState,
  discovering,
  librarySummaryHasData,
  runtimeMode,
  driveOpened,
  onReconcile,
  onCancelScan
}) => {
  const [placesSubView, setPlacesSubView] = useState<'map' | 'globe'>('map')
  const [windowWidth, setWindowWidth] = useState(window.innerWidth)

  const virtuosoRef = useRef<any>(null)
  // Timeline preview strips are sized to the row they sit in. They used to be
  // a fixed twelve thumbnails, which on a wide window filled about a third of
  // the width and left the rest empty - the large blank region in the gallery.
  const listWrapRef = useRef<HTMLDivElement>(null)
  const [listWidth, setListWidth] = useState(0)
  useEffect(() => {
    const el = listWrapRef.current
    if (!el) return
    const measure = (): void => setListWidth(el.clientWidth)
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [activeView])
  // 80px tile + 5px gap. One cell is held back for the "+N more" affordance.
  const TIMELINE_CELL = 85
  const timelinePreviewCount = Math.max(
    6,
    Math.min(40, Math.floor((listWidth - 90) / TIMELINE_CELL) - 1)
  )

  useEffect(() => {
    const handleResize = () => setWindowWidth(window.innerWidth)
    window.addEventListener('resize', handleResize)
    return () => window.removeEventListener('resize', handleResize)
  }, [])

  // Not `allFiles.filter(...)`: allFiles only holds the open drive's loaded
  // rows, so favourites on any other drive were silently dropped.
  const allFavFiles = favRecords

  const chunkArray = <T,>(array: T[], size: number): T[][] => {
    const result: T[][] = []
    for (let i = 0; i < array.length; i += size) {
      result.push(array.slice(i, i + size))
    }
    return result
  }

  // 2. Timeline Items construction
  // Built from the group summary. Preview rows resolve through the same paged
  // getRow the grid uses, so a timeline over a million files still holds only
  // the handful of rows actually shown.
  const timelineItems = useMemo(() => {
    if (activeView !== 'Timeline') return []
    const items: any[] = []
    for (const g of libraryGroups) {
      items.push({
        type: 'timeline-header',
        key: `timeline-header-${g.key}`,
        monthKey: g.key,
        label: formatGroupKey(g.key),
        filesCount: g.count
      })
      const previewCount = Math.min(timelinePreviewCount, g.count)
      const rowFiles: ScannedFile[] = []
      for (let i = 0; i < previewCount; i++) {
        const f = getRow(g.offset + i)
        if (f) rowFiles.push(f)
      }
      items.push({
        type: 'timeline-row',
        key: `timeline-row-${g.key}`,
        monthKey: g.key,
        offset: g.offset,
        previewCount,
        rowFiles,
        hasMore: g.count > previewCount,
        remaining: g.count - previewCount
      })
    }
    return items
  }, [libraryGroups, formatGroupKey, getRow, activeView, timelinePreviewCount])

  // Keep the previews for visible timeline groups resident.
  useEffect(() => {
    if (activeView !== 'Timeline' || libraryGroups.length === 0) return
    const first = libraryGroups[0]
    const last = libraryGroups[Math.min(libraryGroups.length - 1, 20)]
    ensureRange(first.offset, last.offset + Math.min(timelinePreviewCount, last.count))
  }, [activeView, libraryGroups, ensureRange, timelinePreviewCount])

  // 3. Years Items construction
  // Year totals come from the summary, so no file rows are needed to build this.
  const yearsItems = useMemo(() => {
    if (activeView !== 'Years') return []
    const items: any[] = []
    items.push({ type: 'years-header', key: 'years-header' })
    const yearTotals: Record<string, { count: number; offset: number }> = {}
    for (const g of libraryGroups) {
      const year = groupYear(g)
      const bucket = yearTotals[year]
      if (bucket) bucket.count += g.count
      else yearTotals[year] = { count: g.count, offset: g.offset }
    }
    const yearNum = (y: string): number => (/^\d+$/.test(y) ? Number(y) : -Infinity)
    const years = Object.keys(yearTotals).sort((a, b) => yearNum(b) - yearNum(a))
    // One grid for every year: CSS decides the columns from the real width.
    // Rows used to be chunked by a width estimate that did not match the
    // grid's own column count, which left a blank band at the right.
    items.push({ type: 'years-grid', key: 'years-grid', years, yearTotals, yearPreviews })
    return items
  }, [libraryGroups, activeView, yearPreviews])

  // 4. Favourites Items construction
  const favouritesItems = useMemo(() => {
    if (activeNav !== 'favourites') return []
    const items: any[] = []
    items.push({
      type: 'favourites-header',
      key: 'favourites-header'
    })
    const tilesPerRow = Math.max(1, Math.floor((windowWidth - 260) / (100 + 5)))
    const chunked = chunkArray(allFavFiles, tilesPerRow)
    chunked.forEach((rowFiles, rowIndex) => {
      items.push({
        type: 'favourites-row',
        key: `favourites-row-${rowIndex}`,
        rowFiles
      })
    })
    return items
  }, [allFavFiles, activeNav, windowWidth])

  // 5. Trash Items construction
  const trashItems = useMemo(() => {
    if (activeNav !== 'trash') return []
    const items: any[] = []
    items.push({
      type: 'trash-header',
      key: 'trash-header'
    })
    const tilesPerRow = Math.max(1, Math.floor((windowWidth - 260) / (100 + 5)))
    const chunked = chunkArray(trashedFiles, tilesPerRow)
    chunked.forEach((rowFiles, rowIndex) => {
      items.push({
        type: 'trash-row',
        key: `trash-row-${rowIndex}`,
        rowFiles
      })
    })
    return items
  }, [trashedFiles, activeNav, windowWidth])

  // Combine items list based on current active state
  const virtualItems = useMemo(() => {
    if (activeNav === 'favourites') return favouritesItems
    if (activeNav === 'trash') return trashItems
    if (activeView === 'Timeline') return timelineItems
    if (activeView === 'Years') return yearsItems
    return []
  }, [activeNav, activeView, favouritesItems, trashItems, timelineItems, yearsItems])

  const [gridScrollRequest, setGridScrollRequest] = useState<{ key: string; nonce: number } | null>(null)

  // Timeline keeps its place across a rearrangement too. Its list is two
  // items per group (header, preview row), so the top item names the group;
  // the grid does the same at tile precision (PhotoGrid's anchor probe).
  const timelineTopRef = useRef(0)
  const timelineStateRef = useRef({ items: timelineItems, groups: libraryGroups, getRow })
  timelineStateRef.current = { items: timelineItems, groups: libraryGroups, getRow }
  const timelineActive = activeView === 'Timeline' && activeNav !== 'favourites' && activeNav !== 'trash'
  useEffect(() => {
    if (!timelineActive) return
    const probe = (mode: GalleryAnchor['mode']): GalleryAnchor | null => {
      const { items, groups, getRow: row } = timelineStateRef.current
      const item = items[timelineTopRef.current]
      const g = item && groups.find((x) => x.key === item.monthKey)
      if (!g) return null
      const f = row(g.offset)
      return { path: f?.path ?? null, volumeId: f?.volume_id ?? null, date: f?.date ?? g.maxDate ?? null, offsetPx: 0, mode }
    }
    anchorProbeRef.current = probe
    return () => {
      if (anchorProbeRef.current === probe) anchorProbeRef.current = null
    }
  }, [timelineActive, anchorProbeRef])
  const appliedTimelineAnchorRef = useRef<number | null>(null)
  useEffect(() => {
    const n = anchorTarget?.nonce ?? null
    // A target that arrived while another view was showing is not this list's.
    if (!timelineActive || !anchorTarget) {
      appliedTimelineAnchorRef.current = n
      return
    }
    if (appliedTimelineAnchorRef.current === n) return
    appliedTimelineAnchorRef.current = n
    virtuosoRef.current?.scrollToIndex({ index: anchorTarget.groupIndex * 2, align: 'start' })
  }, [timelineActive, anchorTarget])
  const [visibleKey, setVisibleKey] = useState<string | null>(null)
  const onVisibleKeyChange = useCallback((key: string | null) => {
    setVisibleKey(key)
  }, [])
  // The scrubber's position dot is moved directly through this ref on every
  // scroll frame - true scroll progress, not React state, so scrolling never
  // re-renders this whole view. See DateScrubber's indicatorRef prop doc.
  const scrubberDotRef = useRef<HTMLDivElement>(null)
  const onScrollFracChange = useCallback((frac: number) => {
    if (scrubberDotRef.current) scrubberDotRef.current.style.transform = `translateY(${frac * 100}%)`
  }, [])
  const jumpToGroup = useCallback((key: string | undefined) => {
    setActiveView('Grid')
    if (key) setGridScrollRequest({ key, nonce: Date.now() })
  }, [setActiveView])
  const handleYearClick = useCallback((year: string) => {
    setYearFilter(null)
    jumpToGroup(libraryGroups.find(g => groupYear(g) === year)?.key)
  }, [libraryGroups, setYearFilter, jumpToGroup])

  const renderItem = (item: any) => {
    switch (item.type) {
      case 'timeline-header': {
        const { monthKey, filesCount, allSel } = item
        return (
          <div style={{ position: 'relative', marginBottom: '10px' }}>
            <div style={{ position: 'absolute', left: '-28.5px', top: '8px', width: '8px', height: '8px', borderRadius: '50%', background: '#e11d2e', border: '2px solid var(--app-bg, #0a0a0c)' }} />
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', height: '24px' }}>
              <div style={{ fontSize: '18px', fontWeight: 700, color: '#ffffff', letterSpacing: '-0.3px', lineHeight: 1 }}>
                {monthKey}
              </div>
              {groupBy === 'day' && (
                <div
                  onClick={(e) => handleGroupCheckboxClick(monthKey, e)}
                  className={`group-header-checkbox ${allSel ? 'group-header-checkbox-active' : ''}`}
                  style={{
                    width: '16px',
                    height: '16px',
                    borderRadius: '2px',
                    background: allSel ? '#e11d2e' : 'rgba(0,0,0,0.6)',
                    border: `1.5px solid ${allSel ? '#e11d2e' : 'rgba(255,255,255,0.3)'}`,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontSize: '9px',
                    cursor: 'pointer',
                    color: 'var(--app-fg, #f2f2f0)',
                    marginLeft: '4px'
                  }}
                >
                  {allSel && <Check size={10} strokeWidth={3} />}
                </div>
              )}
            </div>
            <div style={{ fontSize: '11px', color: 'var(--app-fg-dim, #8a8a8f)', marginTop: '4px' }}>{filesCount} files</div>
          </div>
        )
      }
      case 'timeline-row': {
        const { rowFiles, files, hasMore, remaining, monthKey } = item
        return (
          <div style={{ display: 'flex', gap: '5px', flexWrap: 'wrap', marginBottom: '28px' }}>
            {rowFiles.map((file: ScannedFile) => (
              <div key={file.path} style={{ width: '80px', height: '80px', flexShrink: 0 }}>
              <FileTile
                file={file}
                thumbKey={file.thumb}
                onOpen={(f, e) => handleTileOpen(f, files, e)}
                onFav={handleFav}
                isFav={favourites.has(file.path)}
                isSelected={selected.has(file.path)}
                onSelect={handleSelect}
                onContextMenu={(f, e) => handleTileContextMenu(f, files, e)}
                tileSize={80}
                onDragStart={onDragStart}
                selectedPaths={Array.from(selected)}
              />
              </div>
            ))}
            {hasMore && <div onClick={() => jumpToGroup(monthKey)} title="Show all in grid" style={{ width: '80px', height: '80px', borderRadius: '4px', background: 'var(--app-surface-2, var(--app-surface-2, #161619))', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '11px', color: '#e11d2e', cursor: 'pointer', fontWeight: 600 }}>+{remaining} more</div>}
          </div>
        )
      }
      case 'years-header': {
        return (
          <div className="years-head">
            <h1 className="years-title">All years</h1>
            {yearFilter && (
              <button type="button" className="years-filter" onClick={() => setYearFilter(null)}>
                <X size={12} aria-hidden="true" /> {yearFilter}
              </button>
            )}
          </div>
        )
      }
      case 'years-grid': {
        const { years, yearTotals, yearPreviews: previews } = item as {
          years: string[]
          yearTotals: Record<string, { count: number; offset: number }>
          yearPreviews: Record<string, ScannedFile[]>
        }
        return (
          <div className="years-grid">
            {years.map((year, yi) => {
              const count = yearTotals[year]?.count ?? 0
              const previewFiles = previews?.[year] ?? []
              // A heading per decade: thirty-odd identical cards in one run
              // read as a wall, and the gaps between years (2008, 2004, 2002)
              // were easy to miss.
              const decade = decadeOf(year)
              const newDecade = decade !== decadeOf(years[yi - 1])
              return (
                <React.Fragment key={year}>
                {newDecade && (
                  <h2 className="years-decade">
                    {decade}
                  </h2>
                )}
                <button
                  type="button"
                  className="year-card"
                  onClick={() => handleYearClick(year)}
                  aria-label={`${year}, ${count.toLocaleString()} files`}
                >
                  <span className="year-previews">
                    {[0, 1, 2, 3].map((i) => {
                      const thumb = previewFiles[i]?.thumb
                      return (
                        <span key={i} className="year-cell">
                          {isUsableThumb(thumb) ? <YearThumb path={thumb} /> : <Camera size={18} aria-hidden="true" />}
                        </span>
                      )
                    })}
                  </span>
                  <span className="year-label">
                    <span className="year-name">{year}</span>
                    <span className="year-count">{count.toLocaleString()} files</span>
                  </span>
                </button>
                </React.Fragment>
              )
            })}
          </div>
        )
      }
      case 'favourites-row': {
        const { rowFiles } = item
        return (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(100px, 1fr))', gap: '5px', marginBottom: '5px' }}>
            {rowFiles.map((file: ScannedFile) => (
              <FileTile key={file.path} file={file} thumbKey={file.thumb} onOpen={(f, e) => handleTileOpen(f, allFavFiles, e)} onFav={handleFav} isFav={true} isSelected={selected.has(file.path)} onSelect={handleSelect} onContextMenu={(f, e) => handleTileContextMenu(f, allFavFiles, e)} tileSize={100} onDragStart={onDragStart} selectedPaths={Array.from(selected)} />
            ))}
          </div>
        )
      }
      case 'favourites-header': {
        return (
          <div style={{ fontSize: '22px', fontWeight: 700, color: '#ffffff', letterSpacing: '-0.5px', marginBottom: '16px' }}>
            Favourites <span style={{ color: '#e11d2e', fontSize: '14px', fontWeight: 500 }}>{allFavFiles.length} items</span>
          </div>
        )
      }
      case 'trash-row': {
        const { rowFiles } = item
        return (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(100px, 1fr))', gap: '5px', marginBottom: '5px' }}>
            {rowFiles.map((file: ScannedFile) => (
              <FileTile 
                key={file.path} 
                file={file} 
                thumbKey={file.thumb}
                onOpen={(f, e) => handleTileOpen(f, trashedFiles, e)} 
                onFav={handleFav} 
                isFav={false} 
                isSelected={false} 
                onSelect={handleSelect} 
                onContextMenu={(f, e) => handleTileContextMenu(f, trashedFiles, e)} 
                tileSize={100}
                isTrashView={true}
                onRestore={handleRestore}
                onDeletePermanently={f => setFileToDeletePermanently(f)}
              />
            ))}
          </div>
        )
      }
      case 'trash-header': {
        return (
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px' }}>
            <div>
              <h2 style={{ fontSize: '22px', fontWeight: 700, color: 'var(--app-fg, #f2f2f0)', letterSpacing: '-0.5px', margin: 0 }}>
                Trash Collection
              </h2>
              <div style={{ fontSize: '9px', color: 'var(--app-fg-dim, #8a8a8f)', marginTop: '4px', textTransform: 'uppercase', letterSpacing: '0.5px' }}>
                Items stay in Trash for 30 days, then go to the Windows Recycle Bin. Drives without one keep them here.
              </div>
            </div>
            {trashedFiles.length > 0 && (
              <button
                onClick={() => setShowEmptyTrashConfirm(true)}
                className="cred-button"
                style={{ background: '#e11d2e', color: 'var(--app-fg, #f2f2f0)', border: 'none', fontWeight: 700 }}
              >
                Empty Trash ({trashedFiles.length})
              </button>
            )}
          </div>
        )
      }
      default:
        return null
    }
  }

  const animationStyle = useMemo(() => {
    if (activeNav === 'favourites' || activeNav === 'trash') return undefined
    if (activeView === 'Years') {
      return { animation: transitioning ? 'slideOutLeft 0.28s forwards' : 'slideInRight 0.28s forwards' }
    }
    if (activeView === 'Grid' || activeView === 'Timeline') {
      return {
        animation: transitioning && activeView === 'Grid' ? 'slideOutLeft 0.28s forwards'
          : transitioning && activeView === 'Timeline' ? 'slideOutRight 0.28s forwards'
            : activeView === 'Timeline' ? 'slideInRight 0.28s forwards' : 'slideInLeft 0.28s forwards'
      }
    }
    return undefined
  }, [activeView, activeNav, transitioning])

  const virtuosoComponents = useMemo(() => {
    const listStyle: React.CSSProperties = {
      padding: '20px',
      boxSizing: 'border-box'
    }
    if (activeView === 'Timeline' && activeNav !== 'favourites' && activeNav !== 'trash' && activeNav !== 'places') {
      listStyle.paddingLeft = '44px'
      listStyle.borderLeft = '1.5px solid rgba(255,255,255,0.04)'
      listStyle.marginLeft = '20px'
    }
    return {
      List: React.forwardRef<HTMLDivElement, any>(({ style, children, ...props }, ref) => (
        <div
          ref={ref}
          {...props}
          style={{
            ...style,
            ...listStyle
          }}
        >
          {children}
        </div>
      ))
    }
  }, [activeView, activeNav])

  const overscanPx = useMemo(() => {
    if (activeView === 'Timeline') return 550
    if (activeView === 'Years') return 1000
    return 500
  }, [activeView])

  const tileSizePercent = (tileSize / 120) * 100

  // Cached files for this drive are already loaded (see hasFiles below) - background
  // scanning/indexing must never hide them. Only a genuinely empty, never-scanned
  // drive falls through to the full-screen "indexing" state further down.
  //
  // The grid itself only ever reads through the paginated library (getRow/
  // ensureRange), so the group summary knowing there is at least one file is
  // the whole condition. There is no longer a second, unbounded "all rows for
  // this drive" fetch to wait on - that fetch was the gap between "cached index
  // on disk" and "grid on screen", and on a large volume it was also what froze
  // both processes.
  const hasFiles = librarySummaryHasData

  const isVirtualized =
    (hasFiles || !scanning) &&
    selectedDrive &&
    activeNav !== 'places' &&
    activeNav !== 'archive' &&
    activeNav !== 'settings' &&
    activeView !== 'Map' &&
    !(activeNav === 'trash' && trashedFiles.length === 0) &&
    !(activeNav === 'favourites' && allFavFiles.length === 0)

  // A gallery with nothing in it has several very different causes, and showing
  // the same blank grid for all of them is what made a diagnostic session look
  // like a lost library. Each one now says which it is.
  // Map is a destination of its own, like Settings: a full-height page with
  // none of the gallery chrome. The bottom inset keeps the floating dock clear
  // of the map's own controls at every window size.
  // Not gated on `scanning`: the map reads the index, so a background scan is
  // no reason to drop the user back into the gallery when they ask for Map.
  // Events is a destination of its own too: browsing by calendar event, kept
  // apart from the date gallery. Tiles are the gallery's own, so opening,
  // favouriting and the context menu behave exactly as they do there.
  if (activeNav === 'events') {
    return (
      <EventsSection
        drive={selectedDrive}
        onOpenSettings={onOpenSettings}
        renderTile={(f: ScannedFile, list: ScannedFile[], size: number) => (
          <FileTile
            file={f}
            thumbKey={f.thumb}
            onOpen={(file, e) => handleTileOpen(file, list, e)}
            onFav={handleFav}
            isFav={favourites.has(f.path)}
            isSelected={false}
            onSelect={() => {}}
            onContextMenu={(file, e) => handleTileContextMenu(file, list, e)}
            tileSize={size}
          />
        )}
      />
    )
  }

  // Duplicates: a page of its own, like Events. Its tiles are the gallery's, so
  // a copy opens, favourites and right-clicks exactly as it does there.
  if (activeNav === 'duplicates' && selectedDrive) {
    return (
      <DuplicatesPage
        drive={selectedDrive}
        onTrash={onTrashFiles}
        renderTile={(f: ScannedFile, list: ScannedFile[], size: number) => (
          <FileTile
            file={f}
            thumbKey={f.thumb}
            onOpen={(file, e) => handleTileOpen(file, list, e)}
            onFav={handleFav}
            isFav={favourites.has(f.path)}
            isSelected={false}
            onSelect={() => {}}
            onContextMenu={(file, e) => handleTileContextMenu(file, list, e)}
            tileSize={size}
          />
        )}
      />
    )
  }

  if (activeNav === 'diskusage' && selectedDrive) return <DiskUsagePage drive={selectedDrive} />

  if (activeNav === 'map') {
    return (
      <div
        className="view-transition-enter"
        style={{ flex: 1, minHeight: 0, padding: '16px 20px 104px', display: 'flex' }}
      >
        <MapPage query={libraryQuery} onOpenFile={handleTileOpen} />
      </div>
    )
  }

  const driveTitle = selectedDrive === ALL_DRIVES ? 'All Drives' : selectedDrive
  if (selectedDrive && !hasFiles && activeNav !== 'archive' && activeNav !== 'trash' && activeNav !== 'settings' && activeNav !== 'places') {
    const loading = libraryState !== 'ready' || scanning
    const diagnostic = !!runtimeMode?.safeMode
    return (
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '14px', padding: '40px', textAlign: 'center' }}>
        {loading ? (
          <>
            <div style={{ width: '220px', height: '2px', background: '#1c1c22', overflow: 'hidden' }}>
              <div style={{ height: '100%', width: '40%', background: 'linear-gradient(90deg, transparent, #e11d2e, transparent)', animation: 'shimmer 1.4s ease-in-out infinite' }} />
            </div>
            <div style={{ fontSize: '12px', color: 'var(--app-fg, #f2f2f0)', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '1px' }}>
              Loading {driveTitle}…
            </div>
            <div style={{ fontSize: '10px', color: 'var(--app-fg-dim, #8a8a8f)' }}>
              {scanning ? `${scanCount.toLocaleString()} files mapped so far` : 'Reading the cached index'}
            </div>
          </>
        ) : diagnostic ? (
          <>
            <AlertTriangle size={40} color="#f5c542" />
            <div style={{ fontSize: '13px', color: '#f5c542', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '1px' }}>
              Diagnostic mode — your library is not loaded
            </div>
            <div style={{ fontSize: '11px', color: 'var(--app-fg-dim, #8a8a8f)', maxWidth: '520px', lineHeight: 1.6 }}>
              This window is using an isolated diagnostic database, so {driveTitle} has no records here.
              Your real library is untouched. Close this window and open <strong style={{ color: 'var(--app-fg, #f2f2f0)' }}>DiskFrame</strong> (not
              “DiskFrame — Diagnostics”) to browse it.
            </div>
            <div style={{ fontSize: '9px', color: 'var(--app-fg-muted, #52525b)', wordBreak: 'break-all', maxWidth: '520px' }}>{runtimeMode?.userDataPath}</div>
          </>
        ) : driveOpened?.identityUnresolved ? (
          <>
            <AlertTriangle size={40} style={{ color: 'var(--app-fg-muted, #52525b)' }} />
            <div style={{ fontSize: '13px', color: 'var(--app-fg, #f2f2f0)', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '1px' }}>
              Could not verify {driveTitle}
            </div>
            <div style={{ fontSize: '11px', color: 'var(--app-fg-dim, #8a8a8f)', maxWidth: '460px', lineHeight: 1.6 }}>
              DiskFrame could not confirm which physical drive is connected at {driveTitle} right now, so
              its catalogue is not shown rather than risking someone else&apos;s. Reconnecting the drive or
              trying again usually resolves this.
            </div>
          </>
        ) : driveOpened?.needsInitialScan ? (
          <>
            <FolderOpen size={40} style={{ color: 'var(--app-fg-muted, #52525b)' }} />
            <div style={{ fontSize: '13px', color: 'var(--app-fg, #f2f2f0)', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '1px' }}>
              {driveTitle} has not been indexed yet
            </div>
            <div style={{ fontSize: '11px', color: 'var(--app-fg-dim, #8a8a8f)', maxWidth: '460px', lineHeight: 1.6 }}>
              Opening a drive only reads the existing index — it never scans on its own. Scanning a large
              drive reads every folder and can take a long time.
            </div>
            <button onClick={onReconcile} className="cred-button" style={{ marginTop: '4px', padding: '8px 18px', background: '#e11d2e', borderColor: '#e11d2e', color: '#fff', fontWeight: 700 }}>
              Scan {driveTitle} now
            </button>
          </>
        ) : (
          <>
            <FolderOpen size={40} style={{ color: 'var(--app-fg-muted, #52525b)' }} />
            <div style={{ fontSize: '13px', color: 'var(--app-fg, #f2f2f0)', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '1px' }}>
              Nothing matches in {driveTitle}
            </div>
            <div style={{ fontSize: '11px', color: 'var(--app-fg-dim, #8a8a8f)', maxWidth: '460px', lineHeight: 1.6 }}>
              {driveOpened ? `${driveOpened.indexed.toLocaleString()} records are indexed for this drive, but none match the current filter or search.` : 'No records match the current filter or search.'}
            </div>
          </>
        )}
      </div>
    )
  }

  if (isVirtualized && activeView === 'Grid' && activeNav !== 'favourites' && activeNav !== 'trash') {
    return (
      <div className="view-transition-enter" style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0, ...animationStyle }}>
        {/* Above the grid, because it explains why a block of it is unavailable
            and offers the one action that fixes the whole block. */}
        {selectedDrive !== ALL_DRIVES && (
          <div style={{ padding: '0 20px' }}>
            <UnresolvedFolders drive={selectedDrive} onRelinked={onFoldersRelinked} refreshKey={unresolvedKey} />
          </div>
        )}
        <PhotoGrid
          groups={libraryGroups}
          getRow={getRow}
          pageVersion={pageVersion}
          ensureRange={ensureRange}
          formatGroupKey={formatGroupKey}
          selected={selected}
          favourites={favourites}
          tileSize={tileSize}
          onTileSizeCommit={onTileSizeCommit}
          onZoomOutBeyond={onGridZoomOutBeyond}
          onZoomInBeyond={onGridZoomInBeyond}
          onOpen={handleTileOpen}
          onSelect={handleSelect}
          onFav={handleFav}
          onContextMenu={handleTileContextMenu}
          onGroupCheckboxClick={handleGroupCheckboxClick}
          onMarquee={handleMarquee}
          onEmptyClick={handleEmptyGridClick}
          scrollRequest={gridScrollRequest}
          anchorTarget={anchorTarget}
          anchorProbeRef={anchorProbeRef}
          thumbVersion={thumbVersion}
          hoverPreviewsEnabled={hoverPreviewsEnabled}
          onVisibleKeyChange={onVisibleKeyChange}
          onScrollFracChange={onScrollFracChange}
        />
        <DateScrubber
          groups={libraryGroups}
          formatGroupKey={formatGroupKey}
          currentKey={visibleKey}
          onJump={jumpToGroup}
          indicatorRef={scrubberDotRef}
        />
      </div>
    )
  }

  if (isVirtualized) {
    return (
      <div
        ref={listWrapRef}
        onWheel={handleWheel}
        className="view-transition-enter"
        style={{
          flex: 1,
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          minHeight: 0,
          ...animationStyle
        }}
      >
        {/* Only in the library itself; Settings and Map have their own pages. */}
        {activeNav !== 'trash' && (
          <div style={{ padding: '0 20px' }}>
            {selectedDrive !== ALL_DRIVES && <UnresolvedFolders drive={selectedDrive} onRelinked={onFoldersRelinked} />}
          </div>
        )}
        <Virtuoso
          style={{ flex: 1 }}
          data={virtualItems}
          itemContent={(_, item) => renderItem(item)}
          overscan={overscanPx}
          components={virtuosoComponents}
          ref={virtuosoRef}
          rangeChanged={(r) => {
            timelineTopRef.current = r.startIndex
          }}
        />
      </div>
    )
  }

  return (
    <div
      style={{ flex: 1, overflowY: 'auto', overflowX: 'hidden', padding: '20px' }}
      onWheel={handleWheel}
    >
      {/* Settings Panel View */}
      {!scanning && activeNav === 'settings' && (
        <div className="view-transition-enter settings-page">
          <header className="settings-header">
            <h2 className="settings-title">Settings</h2>
            <p className="settings-subtitle">
              Manage your appearance, interface, playback and application preferences.
            </p>
          </header>

          {/* Two stacks rather than a row grid: the cards differ in height,
            so pairing them row by row left holes. Left is how DiskFrame
            looks and behaves, right is what it connects to; on a narrow
            content area the stacks simply follow one another. */}
          <div className="settings-grid">
            <div className="settings-col">
              <AppearanceSetting />

              <SettingsCard
                id="interface"
                icon={<LayoutGrid size={16} />}
                title="Interface Layout"
                description="How large the photo and video tiles are in the gallery."
              >
                <div className="settings-row settings-row--stack">
                  <div className="settings-row-head">
                    <label htmlFor="settings-tile-size-slider" className="settings-label">
                      Grid tile size
                    </label>
                    <span className="settings-value" aria-hidden="true">
                      {Math.round(tileSizePercent)}% · {tileSize}px
                    </span>
                  </div>
                  <SettingsSlider
                    id="settings-tile-size-slider"
                    min={50}
                    max={200}
                    step={5}
                    value={Math.round(tileSizePercent)}
                    aria-valuetext={`${Math.round(tileSizePercent)}%, ${tileSize} pixels`}
                    onChange={(e) => onTileSizeChange(Number(e.target.value))}
                  />
                  <div className="settings-scale" aria-hidden="true">
                    <span>Smaller · 50%</span>
                    <span>200% · Larger</span>
                  </div>
                </div>
              </SettingsCard>

              <SettingsCard
                id="window"
                icon={<Monitor size={16} />}
                title="Window"
                description="How DiskFrame opens on your screen."
              >
                <SettingRow
                  label="Open in full screen"
                  htmlFor="settings-start-fullscreen"
                  hint={
                    <>
                      Applies the next time DiskFrame opens. Press F11, or use Exit full screen at
                      the top right, to leave or re-enter full screen at any time. A video&apos;s
                      own full screen is separate.
                    </>
                  }
                >
                  <SettingsSwitch
                    id="settings-start-fullscreen"
                    checked={startFullscreen}
                    onChange={onStartFullscreenChange}
                  />
                </SettingRow>
              </SettingsCard>

              <SettingsCard
                id="playback"
                icon={<CirclePlay size={16} />}
                title="Playback"
                description="Video behaviour in the gallery."
              >
                <SettingRow
                  label="Video hover previews"
                  htmlFor="settings-hover-previews"
                  hint="Play a short muted preview when you hover over a video tile."
                >
                  <SettingsSwitch
                    id="settings-hover-previews"
                    checked={hoverPreviewsEnabled}
                    onChange={onHoverPreviewsChange}
                  />
                </SettingRow>
              </SettingsCard>

              <SettingsCard
                id="deleting"
                icon={<Trash2 size={16} />}
                title="Deleting files"
                description="Deleted files wait in DiskFrame Trash for 30 days, where you can restore them."
              >
                <SettingRow
                  label="Empty Trash and Delete Forever"
                  hint={
                    deleteMode === 'permanent'
                      ? 'Files are deleted for good, also on drives with no Recycle Bin such as USB sticks and SD cards. This cannot be undone.'
                      : 'Files go to the Windows Recycle Bin. Drives without one (USB sticks, SD cards, network shares) keep the files in Trash instead.'
                  }
                >
                  <GlassSelect
                    label="What Empty Trash and Delete Forever do"
                    value={deleteMode}
                    onChange={onDeleteModeChange}
                    options={[
                      { value: 'recycle', label: 'Move to Recycle Bin' },
                      { value: 'permanent', label: 'Delete permanently' }
                    ]}
                  />
                </SettingRow>
              </SettingsCard>
              <SupportCard />
            </div>

            <div className="settings-col">
              <UpdateSettings />
              <CalendarSettings />
              <PrivacySettings />

              <SettingsCard
                id="search"
                icon={<SearchIcon size={16} />}
                title="Search"
                description="Find files by name, date or place."
              >
                <SettingRow
                  label="Floating search button"
                  htmlFor="settings-ai-search-button"
                  hint="The round button at the bottom right of the gallery. Turning it off removes the button and its search overlay until you turn it back on here."
                >
                  <SettingsSwitch
                    id="settings-ai-search-button"
                    checked={aiSearchButtonEnabled}
                    onChange={onAiSearchButtonChange}
                  />
                </SettingRow>
              </SettingsCard>

              <AboutConnect
                version={runtimeMode?.appVersion ?? null}
                buildCommit={runtimeMode?.buildCommit ?? null}
              />
            </div>
          </div>
        </div>
      )}

      {/* Coming soon components */}
      {!scanning && activeNav === 'archive' && (
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', height: '100%', gap: '12px' }} className="view-transition-enter">
          <FolderArchive size={48} style={{ color: 'var(--app-fg-muted, #52525b)' }} />
          <div style={{ fontSize: '13px', fontWeight: 700, color: 'var(--app-fg, #f2f2f0)', textTransform: 'uppercase', letterSpacing: '1px' }}>Archive</div>
          <div style={{ fontSize: '11px', color: 'var(--app-fg-dim, #8a8a8f)', padding: '5px 12px', borderRadius: '4px', background: 'var(--app-surface, var(--app-surface, #111114))', border: '1px solid rgba(255,255,255,0.04)' }}>Coming soon</div>
        </div>
      )}

      {/* Trash Lifecycle Bin View - Empty state only */}
      {!scanning && activeNav === 'trash' && trashedFiles.length === 0 && (
        <div className="view-transition-enter">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px' }}>
            <div>
              <h2 style={{ fontSize: '22px', fontWeight: 700, color: 'var(--app-fg, #f2f2f0)', letterSpacing: '-0.5px', margin: 0 }}>
                Trash Collection
              </h2>
              <div style={{ fontSize: '9px', color: 'var(--app-fg-dim, #8a8a8f)', marginTop: '4px', textTransform: 'uppercase', letterSpacing: '0.5px' }}>
                Items stay in Trash for 30 days, then go to the Windows Recycle Bin. Drives without one keep them here.
              </div>
            </div>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', height: '50vh', gap: '12px' }}>
            <Trash2 size={48} style={{ color: 'var(--app-fg-muted, #52525b)' }} />
            <div style={{ fontSize: '13px', color: 'var(--app-fg-dim, #8a8a8f)', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '1px' }}>Trash is empty.</div>
            <div style={{ fontSize: '10px', color: 'var(--app-fg-muted, #52525b)' }}>Soft-deleted photos and videos will appear here.</div>
          </div>
        </div>
      )}

      {/* Prompt scan drive / Interactive Drive Selection Grid */}
      {!selectedDrive && activeNav !== 'archive' && activeNav !== 'trash' && activeNav !== 'settings' && (
        <DriveSelectionView
          drives={drives}
          onDriveSelect={handleDriveClick}
        />
      )}

      {/* Indexing scanner progress - only shown when a drive has never been indexed yet.
          Once any cached files exist, isVirtualized takes over and the grid renders
          instead, with the scan running quietly in the status bar (ScanProgressDisplay). */}
      {scanning && !hasFiles && activeNav !== 'archive' && activeNav !== 'trash' && (
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', height: '100%', gap: '12px' }} className="view-transition-enter">
          <div style={{ fontSize: '13px', color: '#e11d2e', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '1px' }}>Indexing media on {selectedDrive}...</div>
          <div style={{ fontSize: '10px', color: 'var(--app-fg-dim, #8a8a8f)', textTransform: 'uppercase', letterSpacing: '0.5px' }}>{scanCount.toLocaleString()} files mapped</div>
          <div style={{ width: '200px', height: '2px', background: '#1c1c22', borderRadius: '0px', overflow: 'hidden' }}>
            <div style={{ height: '100%', width: '40%', background: 'linear-gradient(90deg, transparent, #e11d2e, transparent)', animation: 'shimmer 1.4s ease-in-out infinite' }} />
          </div>
          <div style={{ fontSize: '10px', color: 'var(--app-fg-muted, #52525b)', maxWidth: '380px', textAlign: 'center', lineHeight: 1.6 }}>
            Files appear here as they are found. An external drive is slow to read, so
            the whole volume takes a while — you can stop and keep whatever has been found.
          </div>
          <button onClick={onCancelScan} className="cred-button" style={{ padding: '6px 14px' }}>
            Stop scanning
          </button>
        </div>
      )}

      {/* Favourites Grid - Empty state only */}
      {!scanning && activeNav === 'favourites' && allFavFiles.length === 0 && (
        <div className="view-transition-enter">
          <div style={{ fontSize: '22px', fontWeight: 700, color: '#ffffff', letterSpacing: '-0.5px', marginBottom: '8px' }}>
            Favourites <span style={{ color: '#e11d2e', fontSize: '14px', fontWeight: 500 }}>0 items</span>
          </div>
          <div style={{ color: 'var(--app-fg-dim, #8a8a8f)', fontSize: '13px', marginTop: '16px' }}>No favourites yet. Add items to your favorites.</div>
        </div>
      )}

      {/* Places Map View featuring Map/Globe toggle */}
      {!scanning && activeNav === 'places' && (
        <div style={{ height: 'calc(100vh - 120px)', display: 'flex', flexDirection: 'column', gap: '10px' }} className="view-transition-enter">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexShrink: 0 }}>
            <div style={{ fontSize: '10px', color: 'var(--app-fg-dim, #8a8a8f)', textTransform: 'uppercase', letterSpacing: '1px', fontWeight: 700 }}>
              📍 {rowList.length.toLocaleString()}{rowListTruncated || discovering ? '+' : ''} Mapped Coordinates
            </div>
            <div style={{ display: 'flex', background: 'var(--app-surface, var(--app-surface, #111113))', borderRadius: '4px', padding: '2px', border: '1px solid rgba(255,255,255,0.04)' }}>
              <button
                onClick={() => setPlacesSubView('map')}
                style={{
                  padding: '4px 12px',
                  borderRadius: '3px',
                  border: 'none',
                  fontSize: '10px',
                  fontWeight: 700,
                  cursor: 'pointer',
                  background: placesSubView === 'map' ? 'rgba(225,29,46,0.15)' : 'transparent',
                  color: placesSubView === 'map' ? '#e11d2e' : 'var(--app-fg-dim, #8a8a8f)',
                  textTransform: 'uppercase',
                  letterSpacing: '0.5px',
                  transition: 'transform 0.15s cubic-bezier(0.34, 1.56, 0.64, 1)'
                }}
                onMouseDown={e => e.currentTarget.style.transform = 'scale(0.95)'}
                onMouseUp={e => e.currentTarget.style.transform = 'scale(1)'}
              >
                Map
              </button>
              <button
                onClick={() => setPlacesSubView('globe')}
                style={{
                  padding: '4px 12px',
                  borderRadius: '3px',
                  border: 'none',
                  fontSize: '10px',
                  fontWeight: 700,
                  cursor: 'pointer',
                  background: placesSubView === 'globe' ? 'rgba(225,29,46,0.15)' : 'transparent',
                  color: placesSubView === 'globe' ? '#e11d2e' : 'var(--app-fg-dim, #8a8a8f)',
                  textTransform: 'uppercase',
                  letterSpacing: '0.5px',
                  transition: 'transform 0.15s cubic-bezier(0.34, 1.56, 0.64, 1)'
                }}
                onMouseDown={e => e.currentTarget.style.transform = 'scale(0.95)'}
                onMouseUp={e => e.currentTarget.style.transform = 'scale(1)'}
              >
                Globe
              </button>
            </div>
          </div>
          <div style={{ flex: 1, minHeight: 0 }}>
            {placesSubView === 'map' ? (
              <MapView files={rowList} onOpen={(f, list, e) => handleTileOpen(f, list, e)} />
            ) : (
              <React.Suspense fallback={null}>
                <GlobeView files={rowList} onOpen={(f, list) => handleTileOpen(f, list)} />
              </React.Suspense>
            )}
          </div>
        </div>
      )}

      {/* Map View tab */}
      {!scanning && activeView === 'Map' && activeNav !== 'places' && activeNav !== 'archive' && activeNav !== 'trash' && (
        <div style={{ height: 'calc(100vh - 120px)' }} className="view-transition-enter">
          <MapView files={rowList} onOpen={(f, list, e) => handleTileOpen(f, list, e)} />
        </div>
      )}
    </div>
  )
})

// ─── ROOT COMPONENT ──────────────────────────────────────────────────────────
export default function App(): React.JSX.Element {
  const [activeNav, setActiveNav] = useState('all')
  const [drives, setDrives] = useState<DriveInfo[]>([])
  const [selectedDrive, setSelectedDrive] = useState<string | null>(null)
  const [scanning, setScanning] = useState(false)
  const [scanCount, setScanCount] = useState(0)
  
  const currentDriveRef = useRef<string | null>(null)

  // Background changes are parked here rather than applied, so the gallery
  // never rearranges itself under an active reader. The user applies them with
  // the "Updates available" button.
  // Set only when the main process launched in diagnostic mode with a sample folder.
  const [safeModeSample, setSafeModeSample] = useState<{ folder: string; count: number } | null>(null)
  // Queried once on mount. A pushed event could be missed if the renderer
  // subscribed after it fired, which is how a diagnostic session (isolated,
  // empty database) was mistaken for the real app having lost its library.
  const [runtimeMode, setRuntimeMode] = useState<{
    safeMode: boolean
    userDataPath: string
    isDefaultUserData: boolean
    appVersion: string
    buildCommit: string
  } | null>(null)
  // Keeping the user's place across a change of grouping, view order or sort
  // (galleryAnchor.ts): the active view's probe reports what is at the top of
  // the viewport, captured into anchorRef just before the change; useLibrary
  // sends it with the new summary and hands back where to scroll.
  const anchorProbeRef = useRef<((mode: GalleryAnchor['mode']) => GalleryAnchor | null) | null>(null)
  const anchorRef = useRef<GalleryAnchor | null>(null)
  const captureAnchor = useCallback((mode: GalleryAnchor['mode']): void => {
    anchorRef.current = anchorProbeRef.current?.(mode) ?? null
  }, [])
  // What the cached open reported: how many records exist for this drive, and
  // whether it has never been indexed (which needs a first scan the user asks for).
  const [driveOpened, setDriveOpened] = useState<{
    drive: string
    indexed: number
    needsInitialScan: boolean
    identityUnresolved: boolean
  } | null>(null)
  const [updatesPending, setUpdatesPending] = useState(false)
  /** Bumped when the open drive's catalogue was reconciled, so the missing-
   *  folder notice re-asks instead of showing what it found on open. */
  const [unresolvedKey, setUnresolvedKey] = useState(0)
  // True once the summary says this drive has something on screen. A background
  // change is parked rather than applied while that is the case, so the gallery
  // never rearranges under an active reader.
  const hasRowsRef = useRef(false)
  // Set as soon as the grid asks for anything past the first page. Progressive
  // results during a first-time scan are applied automatically until then;
  // after it, they are parked behind the "Updates available" button.
  const scrolledRef = useRef(false)
  const lastScanReloadRef = useRef(0)

  const [favourites, setFavourites] = useState<Set<string>>(new Set())
  // Full favourite rows, across every drive, already filtered of trashed
  // and hidden items by the main process.
  const [favRecords, setFavRecords] = useState<ScannedFile[]>([])
  const [selected, setSelected] = useState<Set<string>>(new Set())
  // Read by handlers that must not re-create themselves on every selection
  // change (the grid re-renders every tile when onSelect's identity changes).
  const selectedRef = useRef(selected)
  selectedRef.current = selected
  // `index` navigates the paged library. `list` is only set by the views that
  // are not the library - favourites, trash - which hold their own arrays.
  const [lightbox, setLightbox] = useState<{ file: ScannedFile; index: number; rect?: DOMRect; list?: ScannedFile[] } | null>(null)
  // A safe eject of the drive the viewer is showing closes the viewer, which
  // stops its playback the same way closing it by hand does.
  useEffect(
    () =>
      window.api.onDriveEjecting(({ letters }) =>
        setLightbox((lb) => (lb && letters.includes(lb.file.path.slice(0, 2).toUpperCase()) ? null : lb))
      ),
    []
  )
  // Navigation reads the library live, so it is not pinned to whatever rows
  // happened to be resident when the viewer opened.
  const libraryRef = useRef<ReturnType<typeof useLibrary> | null>(null)
  const lightboxRef = useRef<typeof lightbox>(null)
  lightboxRef.current = lightbox
  const [activeView, setActiveView] = useState('Grid')
  // All Files' folder view: the folder being browsed (null = the drive's root).
  // In Grid/Timeline it limits the gallery to that folder.
  const [browseFolder, setBrowseFolder] = useState<string | null>(null)

  // Both of these are user preferences, so they outlive the window. Same
  // localStorage the theme uses - no round trip to the main process for a
  // value the renderer is the only reader of.
  const [tileSize, setTileSize] = useState(() => {
    const v = Number(localStorage.getItem('diskframe-tile-size'))
    return v >= 60 && v <= 240 ? v : 120
  })
  const [transitioning, setTransitioning] = useState(false)
  const zoomTicksRef = useRef(0)
  const lastZoomDirRef = useRef<'in' | 'out' | null>(null)

  // Redesign / Trash / AI State
  const [groupBy, setGroupBy] = useState<'day' | 'month' | 'year' | 'location' | 'favorites' | 'none'>('day')
  const [viewOrder, setViewOrder] = useState<'default' | 'reverse'>('default')
  // Orders the files inside each group (libraryQuery.SortKey). Independent of
  // viewOrder, which decides which end of the timeline comes first.
  const [sortKey, setSortKey] = useState<'date' | 'size-desc' | 'size-asc'>('date')
  // Bumped when the user picks a different grouping or order from the menus.
  // The list they were looking at no longer exists, so staying at the same
  // pixel offset drops them somewhere arbitrary in the new one - which reads
  // as "the sort did nothing". Zoom-driven grouping changes do NOT bump this:
  // they keep their own anchor so the zoom animation stays continuous.

  // Settings and Map are destinations, not library filters. Keeping the query
  // on the last gallery filter means visiting one neither re-runs the library
  // query nor loses which filter the user was browsing.
  const [galleryNav, setGalleryNav] = useState('all')
  useEffect(() => {
    if (
      activeNav !== 'settings' &&
      activeNav !== 'map' &&
      activeNav !== 'events' &&
      activeNav !== 'duplicates' &&
      activeNav !== 'diskusage'
    )
      setGalleryNav(activeNav)
  }, [activeNav])
  const [hoverPreviewsEnabled, setHoverPreviewsEnabled] = useState(
    () => localStorage.getItem('diskframe-hover-previews') !== 'off'
  )
  const [aiSearchButtonEnabled, setAiSearchButtonEnabled] = useState(
    () => localStorage.getItem('diskframe-ai-search-button') !== 'off'
  )
  // The window's own full screen, as the main process reports it, and the
  // preference for whether the app opens that way.
  const [appFullscreen, setAppFullscreen] = useState(false)
  const [startFullscreen, setStartFullscreen] = useState(true)
  useEffect(() => {
    window.api.getWindowFullscreen?.().then(setAppFullscreen).catch(() => {})
    window.api.getStartFullscreen?.().then(setStartFullscreen).catch(() => {})
    return window.api.onWindowFullscreenChanged?.(setAppFullscreen)
  }, [])
  const toggleAppFullscreen = useCallback((): void => {
    void window.api.setWindowFullscreen(!appFullscreen)
  }, [appFullscreen])
  const handleStartFullscreenChange = useCallback((on: boolean): void => {
    setStartFullscreen(on)
    void window.api.setStartFullscreen(on)
  }, [])

  useEffect(() => {
    localStorage.setItem('diskframe-tile-size', String(tileSize))
  }, [tileSize])
  useEffect(() => {
    localStorage.setItem('diskframe-hover-previews', hoverPreviewsEnabled ? 'on' : 'off')
  }, [hoverPreviewsEnabled])
  useEffect(() => {
    localStorage.setItem('diskframe-ai-search-button', aiSearchButtonEnabled ? 'on' : 'off')
  }, [aiSearchButtonEnabled])
  // Collapsed on every fresh launch. sessionStorage remembers the choice for
  // this window only, so reopening the app starts collapsed again.
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try {
      return sessionStorage.getItem('df.sidebarCollapsed') !== 'false'
    } catch {
      return true
    }
  })
  useEffect(() => {
    try {
      sessionStorage.setItem('df.sidebarCollapsed', String(sidebarCollapsed))
    } catch {
      /* private mode - the default (collapsed) still applies */
    }
  }, [sidebarCollapsed])
  const [searchQuery, setSearchQuery] = useState('')
  // 1.6.0 feature counters: feature names only (src/main/analytics.ts), and
  // nothing leaves the PC unless the user allowed usage counts.
  const onMap = activeNav === 'map' || activeView === 'Map'
  const viewerOpen = !!lightbox
  const searching = searchQuery.trim() !== ''
  const onAllDrives = selectedDrive === ALL_DRIVES
  useEffect(() => {
    if (activeNav === 'events') window.api.trackFeature('events_opened')
  }, [activeNav])
  useEffect(() => {
    if (onMap) window.api.trackFeature('map_opened')
  }, [onMap])
  useEffect(() => {
    if (viewerOpen) window.api.trackFeature('viewer_opened')
  }, [viewerOpen])
  useEffect(() => {
    if (searching) window.api.trackFeature('search_used')
  }, [searching])
  useEffect(() => {
    if (onAllDrives) window.api.trackFeature('all_drives_opened')
  }, [onAllDrives])
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; file: ScannedFile; currentList: ScannedFile[] } | null>(null)
  const [addToCollection, setAddToCollection] = useState<ScannedFile[] | null>(null)
  const [fileToDelete, setFileToDelete] = useState<ScannedFile | null>(null)
  const [showBatchDeleteConfirm, setShowBatchDeleteConfirm] = useState(false)

  // Trash UI States
  const [trashedFiles, setTrashedFiles] = useState<ScannedFile[]>([])
  const [trashCount, setTrashCount] = useState(0)
  const [fileToDeletePermanently, setFileToDeletePermanently] = useState<ScannedFile | null>(null)
  const [showEmptyTrashConfirm, setShowEmptyTrashConfirm] = useState(false)

  // Floating AI search interface states
  const [showAiOverlay, setShowAiOverlay] = useState(false)

  // File Copy/Cut/Paste States
  // The copy/move in hand, and once it returns, its result. The dialog shows
  // the outcome itself, so transfers raise no toast of their own.
  const [transfer, setTransfer] = useState<TransferJob | null>(null)
  const transferSeq = useRef(0)
  const transferBusy = useRef(false)
  const runTransfer = useCallback(
    async (mode: 'copy' | 'move', paths: string[], drive: string, destDir?: string): Promise<TransferResult | null> => {
      // One at a time: a paste pressed during a transfer must not start another.
      if (transferBusy.current) return null
      transferBusy.current = true
      const id = ++transferSeq.current
      setTransfer({ id, mode, total: paths.length, source: sourceFolder(paths), dest: destDir ?? `${drive}\\`, startedAt: performance.now() })
      try {
        const result =
          mode === 'copy' ? await window.api.fsCopyPaste(paths, drive, destDir) : await window.api.fsCutPaste(paths, drive, destDir)
        setTransfer((t) => (t?.id === id ? { ...t, result } : t))
        return result
      } catch (err) {
        console.error('[transfer]', err)
        setTransfer((t) => (t?.id === id ? { ...t, error: true } : t))
        return null
      } finally {
        transferBusy.current = false
      }
    },
    []
  )
  const closeTransfer = useCallback(() => setTransfer(null), [])
  const [toastMsg, setToastMsg] = useState<string | null>(null)
  // Settings > Deleting files. Main reads its own stored copy when it deletes;
  // this one only words the Settings row and the Trash confirmations.
  const [deleteMode, setDeleteMode] = useState<'recycle' | 'permanent'>('recycle')
  const handleDeleteModeChange = useCallback((mode: 'recycle' | 'permanent') => {
    setDeleteMode(mode)
    void window.api.setDeleteMode(mode).then(setDeleteMode)
  }, [])
  const [indexingFolder, setIndexingFolder] = useState(false)

  // The one signal that hides gallery chrome. `lightbox` is the shared
  // viewer-open state, so every viewer - photo, video, PDF, generic preview,
  // and the loading and error states of each - hides the circle, dock and date
  // ruler identically. A class on <body> rather than prop-drilling a flag into
  // the grid subtree for three widgets that only need to disappear.
  useEffect(() => {
    document.body.classList.toggle('viewer-open', !!lightbox)
    return () => document.body.classList.remove('viewer-open')
  }, [lightbox])

  // Index one folder the user picks, through the normal library path.
  // Bounded by the main process (file count + depth); no thumbnails are
  // generated here - those follow the viewport like any other view.
  // Files and folders dropped from Explorer: indexed by the same code as a
  // scan or Index Folder (main/dropImport.ts); the gallery refreshes itself
  // from the files-updated event, and the toast says what happened.
  const droppedOnDriveRef = useRef(selectedDrive)
  droppedOnDriveRef.current = selectedDrive
  const handleDroppedPaths = useCallback(async (paths: string[]): Promise<void> => {
    setToastMsg(`Adding ${paths.length.toLocaleString()} item${paths.length === 1 ? '' : 's'}…`)
    try {
      const r = await window.api.importDropped(paths)
      // Files go into their own drive's library: say so when that is not the one on screen.
      const elsewhere = r.drives.filter((d) => d !== droppedOnDriveRef.current)
      setToastMsg(dropSummary(r) + (elsewhere.length ? ` · in ${elsewhere.join(', ')}` : ''))
    } catch (err) {
      console.error('[drop]', err)
      setToastMsg('Could not add the dropped files')
    }
  }, [])

  const handleIndexFolder = useCallback(async (): Promise<void> => {
    const folder = await window.api.pickFolder()
    if (!folder) return
    setIndexingFolder(true)
    try {
      const r = await window.api.indexFolder(folder)
      if (!r.ok) {
        setToastMsg(`Could not index folder: ${r.error ?? 'unknown error'}`)
        return
      }
      // Say plainly when the walk stopped early. A partial result must not
      // read like a complete one - nothing outside what was visited has been
      // examined, let alone found missing.
      const why =
        r.stoppedBy === 'cancelled'
          ? ' - cancelled, partial'
          : r.stoppedBy === 'files'
            ? ' - stopped at the file cap, run again to continue'
            : r.stoppedBy === 'entries'
              ? ' - stopped at the entry cap, run again to continue'
              : ''
      setToastMsg(
        `Indexed ${r.added} new file${r.added === 1 ? '' : 's'} of ${r.seen ?? 0} seen ` +
          `(${r.visited ?? 0} entries visited) from ${folder}${why}`
      )
    } catch (err) {
      setToastMsg(`Could not index folder: ${String(err)}`)
    } finally {
      setIndexingFolder(false)
    }
  }, [])
  const [_dragOverDrive, _setDragOverDrive] = useState<string | null>(null)
  const clipboardPathsRef = useRef<string[]>([])
  const clipboardActionRef = useRef<'copy' | 'cut' | null>(null)

  // Queue to buffer thumbnail ready events, preventing multiple full re-renders
  const thumbQueueRef = useRef<{ filePath: string; thumbPath: string; volumeId?: string | null; tries?: number }[]>([])
  // Held in a ref so the drain interval (created once) always reaches the
  // current library instance without being torn down and rebuilt.
  const patchLibraryThumbRef = useRef<(path: string, thumb: string, volumeId?: string | null) => boolean>(() => false)
  const [thumbVersion, setThumbVersion] = useState(0)
  // Each Years card's four preview rows; see the effect that fills it.
  const [yearPreviews, setYearPreviews] = useState<Record<string, ScannedFile[]>>({})

  // Bumped on every call; a response whose id has since been superseded (the
  // user switched drives while it was in flight) is dropped rather than
  // applied, so a slow query for a drive that is no longer open can never
  // briefly show its counts over the one now selected.
  const trashRequestIdRef = useRef(0)
  const refreshTrash = useCallback(async () => {
    const drive = currentDriveRef.current
    const requestId = ++trashRequestIdRef.current
    if (!drive) {
      setTrashedFiles([])
      setTrashCount(0)
      return
    }
    try {
      const list = await window.api.getTrashedFiles(drive)
      if (requestId !== trashRequestIdRef.current) return
      setTrashedFiles(list || [])
      const count = await window.api.getTrashCount(drive)
      if (requestId !== trashRequestIdRef.current) return
      setTrashCount(count || 0)
    } catch (e) {
      console.error('Error fetching trash list/count:', e)
    }
  }, [])

  // Asks for the authoritative favourites list for the currently open drive.
  // The response is tagged with that drive (see onFavouritesUpdated below),
  // so a request for a drive since switched away from is safely ignored
  // rather than applied when it lands.
  const loadFavourites = useCallback((): void => {
    const drive = currentDriveRef.current
    if (!drive) {
      setFavRecords([])
      setFavourites(new Set())
      return
    }
    window.api.getFavourites(drive)
  }, [])

  // A transfer stopped because this page reloaded mid-pause says so once.
  useEffect(() => {
    void window.api.fsTransferNotice?.().then((n) => n && setToastMsg(n))
  }, [])

  // Auto-clear toast alert messages after 3s
  useEffect(() => {
    if (toastMsg) {
      const t = setTimeout(() => setToastMsg(null), 3000)
      return () => clearTimeout(t)
    }
    return undefined
  }, [toastMsg])

  // Process buffered thumbnails queue on a interval (once every 300ms)
  useEffect(() => {
    const timer = setInterval(() => {
      if (thumbQueueRef.current.length === 0) return
      const batch = [...thumbQueueRef.current]
      thumbQueueRef.current = []


      // Thumbnails don't change grouping or order, so patch the resident row in
      // place and bump a version counter rather than re-querying (which would
      // re-sort and re-anchor the grid for a picture arriving).
      //
      // Rows live only in the library's bounded page cache. A thumbnail for a
      // row that is not resident has nowhere to go and nothing to repaint, so
      // it is retried a few times (its page may still be in flight) and then
      // dropped - the page query will read the thumb from SQLite anyway.
      let patched = false
      const unmatched: { filePath: string; thumbPath: string; volumeId?: string | null; tries?: number }[] = []
      for (const item of batch) {
        const { thumbPath, volumeId } = item
        if (patchLibraryThumbRef.current(item.filePath, thumbPath, volumeId)) { patched = true; continue }
        const tries = (item.tries ?? 0) + 1
        if (tries <= 10) unmatched.push({ filePath: item.filePath, thumbPath, volumeId, tries })
      }
      if (unmatched.length > 0) thumbQueueRef.current.unshift(...unmatched.slice(0, 2000))
      if (patched) setThumbVersion(v => v + 1)

      // A thumbnail names the volume it came from; a row of another volume
      // that shares the literal path (All Drives) never takes it.
      const thumbFor = (f: ScannedFile): string | undefined => {
        for (const item of batch) if (item.filePath === f.path && (item.volumeId == null || item.volumeId === f.volume_id)) return item.thumbPath
        return undefined
      }
      // Years cards hold their own rows, outside the page cache.
      setYearPreviews((prev) => {
        let changed = false
        const next: Record<string, ScannedFile[]> = {}
        for (const [year, rows] of Object.entries(prev)) {
          next[year] = rows.map((f) => {
            const t = thumbFor(f)
            if (!t || t === f.thumb) return f
            changed = true
            return { ...f, thumb: t }
          })
        }
        return changed ? next : prev
      })

      setTrashedFiles(prev => {
        let hasChanges = false
        const newFiles = prev.map(f => {
          const t = thumbFor(f)
          if (t) {
            hasChanges = true
            return { ...f, thumb: t }
          }
          return f
        })
        return hasChanges ? newFiles : prev
      })
    }, 300)

    return () => clearInterval(timer)
  }, [])

  // Setup fully cleanable IPC listeners on mount and return cleanup callbacks
  useEffect(() => {
    let mountedKey = ''
    const unsubDrives = window.api.onDrivesUpdated((d) => {
      setDrives(d as DriveInfo[])
      const key = (d as { name: string; volumeId?: string | null }[]).map((x) => `${x.name}=${x.volumeId ?? ''}`).sort().join(',')
      if (mountedKey && key !== mountedKey && currentDriveRef.current === ALL_DRIVES) window.api.openDrive(ALL_DRIVES)
      mountedKey = key
    })
    const unsubFavs = window.api.onFavouritesUpdated(({ drive, files }) => {
      // Scoped to one volume, never merged across drives (see getFavourites
      // in the main process). Tagged with the drive it was computed for, so
      // a response for a drive since switched away from - the query started
      // before the switch, but only resolved after - is dropped instead of
      // briefly showing over the one now selected.
      if (drive !== currentDriveRef.current) return
      const records = (files as ScannedFile[]) || []
      setFavRecords(records)
      setFavourites(new Set(records.map((f) => f.path)))
    })
    // Ask for the authoritative list once on mount, then again whenever a
    // favourite is toggled, so the badge and the view never drift.
    loadFavourites()
    const unsubFavToggle = window.api.onFavouriteToggled
      ? window.api.onFavouriteToggled(() => loadFavourites())
      : () => {}
    // Progressive first-time results.
    //
    // The scan utility commits to SQLite every 500 files, so rows are readable
    // long before the walk finishes - but nothing re-read the summary, so a
    // 2 TB first scan showed a spinner (and then a stale "0 files" next to a
    // real group count) until the whole volume had been walked. Re-reading the
    // cheap summary on a throttle surfaces real entries as they are found.
    //
    // Measured: the summary is ~230ms of synchronous main-process work on a
    // 41k-row volume, so SCAN_RELOAD_MS keeps its duty cycle low rather than
    // trading the old freeze for a stutter. Once the user has scrolled, updates
    // are parked instead of applied so the gallery does not move under them.
    const SCAN_RELOAD_MS = 2500
    const unsubProgress = window.api.onScanProgress((d) => {
      if (d.drive && d.drive !== currentDriveRef.current) return
      setScanCount(d.count)
      setScanning(true)
      const action = progressiveUpdateAction({
        nowMs: Date.now(),
        lastReadMs: lastScanReloadRef.current,
        intervalMs: SCAN_RELOAD_MS,
        scrolled: scrolledRef.current,
        hasRows: hasRowsRef.current
      })
      if (action === 'skip') return
      lastScanReloadRef.current = Date.now()
      if (action === 'park') {
        setUpdatesPending(true)
        return
      }
      libraryRef.current?.reload()
    })
    const unsubComplete = window.api.onScanComplete((d) => {
      // A scan of some other drive finishing must not take over the view.
      if (d.drive !== currentDriveRef.current) return
      setScanning(false); setScanCount(d.count)
      // The catalogue is now complete. Re-read it unconditionally: this is the
      // point at which the counts the status bar shows become the real ones.
      libraryRef.current?.reload()
      refreshTrash()
    })
    // Carries no rows any more - just "this drive's catalogue changed". The
    // renderer re-reads the small group summary and the pages it is showing.
    const unsubFiles = window.api.onFilesUpdated(({ drive, reason }) => {
      // Tagged with the drive it describes. Previously whichever payload
      // arrived last was filed under whatever drive was on screen, so a
      // background sync of another volume replaced the open gallery.
      if (!drive || drive !== currentDriveRef.current) return

      // Files added, moved, renamed or deleted outside DiskFrame, confirmed
      // by the watcher or by reconciliation. Applied straight away - the user
      // should never have to ask for a deletion they made in Explorer to show
      // - but without blanking the grid: refresh() swaps the new rows in at
      // once, keeping the scroll position.
      if (reason === 'sync') {
        void libraryRef.current?.refresh()
        refreshTrash()
        loadFavourites()
        setUnresolvedKey((n) => n + 1)
        return
      }

      if (reason === 'background' && hasRowsRef.current) {
        // Something changed underneath a gallery the user is already reading.
        // Applying it would re-sort and re-anchor the grid mid-scroll, so it is
        // held until they ask for it.
        setUpdatesPending(true)
        return
      }
      setUpdatesPending(false)
      libraryRef.current?.reload()
      refreshTrash()
    })
    // A reconciliation finished: the missing-folder notice can now say only
    // what is genuinely unresolved (a deleted folder has been confirmed and
    // dropped by then, rather than shown as something to locate).
    const unsubSync = window.api.onSyncFinished?.((d) => {
      if (d.drive !== currentDriveRef.current) return
      setUnresolvedKey((n) => n + 1)
      // An automatic check never removes most of a drive on its own; say so,
      // or the missing files just sit there as broken tiles with no way out.
      if (d.reason !== 'manual' && /too many to believe/.test(d.message)) {
        setToastMsg(`Many files on ${d.drive} are no longer on the drive. Use “Check for changes” to review them.`)
      } else if (d.reason === 'manual' && d.removed > 0) {
        setToastMsg(`Removed ${d.removed.toLocaleString()} files that are no longer on ${d.drive}.`)
      }
    }) ?? (() => {})
    const unsubThumb = window.api.onThumbReady((d) => {
      thumbQueueRef.current.push(d)
    })
    const unsubElevation = window.api.onElevationStatus
      ? window.api.onElevationStatus((status) => {
          if (!status.isElevated) {
            setToastMsg(`MFT Notice: ${status.message}`)
          }
        })
      : () => {}
    // Diagnostic mode: the main process has indexed one small sample folder
    // and nothing else. Open it directly - no drive click, no scan request.
    const unsubSample = window.api.onSafeModeSample
      ? window.api.onSafeModeSample(({ drive, folder, count }) => {
          console.log(`[safe-mode] sample folder ${folder} (${count} files)`)
          currentDriveRef.current = drive
          setSelectedDrive(drive)
          setFavRecords([])
          setFavourites(new Set())
          setTrashedFiles([])
          setTrashCount(0)
          setSafeModeSample({ folder, count })
          setScanning(false)
          setActiveNav('all')
          setActiveView('Grid')
          setHoverPreviewsEnabled(false)
          window.api.getFiles(drive)
        })
      : () => {}

    const unsubOpened = window.api.onDriveOpened
      ? window.api.onDriveOpened((d) => {
          if (d.drive !== currentDriveRef.current) return
          setDriveOpened(d)
          setScanning(false)
          // The summary fired the moment the drive was selected, which can be
          // before open-drive has resolved and cached this letter's volume
          // identity - and a summary with no identity honestly returns nothing.
          // Nothing re-ran it, which is exactly how the status bar came to read
          // "0 files" beside "1,007 groupings" on a drive with 40,960 records.
          // Identity is primed by the time this event exists, so re-read.
          libraryRef.current?.reload()
        })
      : () => {}

    const unsubToggled = window.api.onFavouriteToggled((d) => {
      setFavourites(prev => {
        const next = new Set(prev)
        if (d.isFav) next.add(d.filePath); else next.delete(d.filePath)
        return next
      })
    })

    window.api.getTileSize()
      .then((size) => {
        if (size && size >= 30) {
          setTileSize(size)
        }
      })
      .catch((err) => console.error('Error loading tile size preference:', err))

    window.api.getViewOrder()
      .then((order) => setViewOrder(order === 'reverse' ? 'reverse' : 'default'))
      .catch((err) => console.error('Error loading view order preference:', err))

    window.api.getDeleteMode?.()
      .then(setDeleteMode)
      .catch((err) => console.error('Error loading delete mode:', err))

    window.api.getHoverPreviews()
      .then((enabled) => setHoverPreviewsEnabled(enabled !== false))
      .catch((err) => console.error('Error loading hover previews preference:', err))

    window.api.getAiSearchButton()
      .then((enabled) => setAiSearchButtonEnabled(enabled !== false))
      .catch((err) => console.error('Error loading AI search button preference:', err))

    window.api.getRuntimeMode?.()
      .then(setRuntimeMode)
      .catch(() => setRuntimeMode(null))

    window.api.getDrives()
    loadFavourites()
    refreshTrash()

    return () => {
      unsubDrives()
      unsubFavs()
      unsubFavToggle()
      unsubProgress()
      unsubComplete()
      unsubFiles()
      unsubThumb()
      unsubSync()
      unsubElevation()
      unsubToggled()
      unsubSample()
      unsubOpened()
    }
  }, [refreshTrash, loadFavourites])

  // Trigger reload when navigating
  useEffect(() => {
    if (activeNav === 'trash') {
      refreshTrash()
    }
  }, [activeNav, refreshTrash])

  // Escape key listener for the AI search overlay modal
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShowAiOverlay(false)
      }
    }
    if (showAiOverlay) {
      window.addEventListener('keydown', handleKeyDown)
    }
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [showAiOverlay])

  const handleDriveClick = (name: string): void => {
    setSelectedDrive(name); currentDriveRef.current = name
    // Opening is not scanning. Flagging it as a scan made every cached open
    // show the full-screen "Indexing media" panel for a frame, and now also
    // flagged the catalogue as incomplete when it is not. A real scan announces
    // itself through scan-progress below.
    setScanning(false); setScanCount(0); setActiveNav('all'); setActiveView('Grid')
    setSelected(new Set())
    // Switching drives discards anything parked for the previous one.
    setUpdatesPending(false)
    hasRowsRef.current = false
    scrolledRef.current = false
    lastScanReloadRef.current = 0

    setDriveOpened(null)
    // Favourites and trash are scoped to the drive just left - cleared here,
    // synchronously, rather than left showing that drive's counts until the
    // new drive's fetch resolves. loadFavourites/refreshTrash read
    // currentDriveRef (already updated above) and tag their requests with it,
    // so even if a fetch for the old drive is still in flight it cannot land
    // and overwrite these.
    setFavRecords([])
    setFavourites(new Set())
    setTrashedFiles([])
    setTrashCount(0)
    loadFavourites()
    refreshTrash()
    // Cached-only. Opening a drive no longer reconciles it: that used to stat
    // every indexed file before the user had even decided to stay. Use the
    // "Check for changes" action to reconcile.
    window.api.openDrive(name)
  }

  const handleCancelScan = useCallback((): void => {
    const drive = currentDriveRef.current
    if (!drive) return
    // Optimistic: the scan is over as far as the UI is concerned either way, and
    // whatever was already committed stays browsable.
    setScanning(false)
    void window.api.cancelScan(drive).then(() => libraryRef.current?.reload())
  }, [])

  const handleReconcile = useCallback((): void => {
    if (!selectedDrive) return
    setScanning(true)
    setScanCount(0)
    window.api.reconcileDrive(selectedDrive)
  }, [selectedDrive])

  const handleSettingsTileSizeChange = (percent: number) => {
    const newSize = Math.max(55, Math.round((percent / 100) * 120))
    setTileSize(newSize)
    window.api.setTileSize(newSize).catch((err) => console.error(err))
  }

  const handleViewOrderChange = (order: 'default' | 'reverse') => {
    // The same photo stays where it is on screen; the timeline turns around it.
    if (order !== viewOrder) captureAnchor('file')
    setViewOrder(order)
    window.api.setViewOrder(order).catch((err) => console.error(err))
  }

  const handleHoverPreviewsChange = (enabled: boolean) => {
    setHoverPreviewsEnabled(enabled)
    window.api.setHoverPreviews(enabled).catch((err) => console.error(err))
  }

  const handleAiSearchButtonChange = (enabled: boolean) => {
    setAiSearchButtonEnabled(enabled)
    window.api.setAiSearchButton(enabled).catch((err) => console.error(err))
  }

  const _handleRescan = useCallback((name: string): void => {
    setScanning(true); setScanCount(0); currentDriveRef.current = name
    setSelected(new Set())
    window.api.rescanDrive(name)
  }, [])

  const handleFav = useCallback((file: ScannedFile): void => {
    // Optimistic Update immediately in renderer
    setFavourites(prev => {
      const next = new Set(prev)
      if (next.has(file.path)) next.delete(file.path); else next.add(file.path)
      return next
    })
    window.api.toggleFavourite(file.path, file.volume_id)
  }, [])

  const handleReveal = useCallback((file: ScannedFile): void => { window.api.revealFile(file.path) }, [])

  // The library is read through SQLite. The renderer keeps the group summary
  // and a bounded window of pages - never the whole index.
  const libraryQuery = useMemo<LibraryQuery | null>(
    () =>
      selectedDrive
        ? {
            drive: selectedDrive,
            nav: galleryNav,
            search: searchQuery,
            groupBy,
            order: viewOrder,
            sort: sortKey,
            folder: galleryNav === 'all' ? browseFolder : null
          }
        : null,
    [selectedDrive, galleryNav, searchQuery, groupBy, viewOrder, sortKey, browseFolder]
  )
  // A folder belongs to the drive it was found on.
  useEffect(() => setBrowseFolder(null), [selectedDrive])
  // Folders is a view of All Files only.
  const showFolders = activeView === 'Folders' && activeNav === 'all'
  useEffect(() => {
    if (activeView === 'Folders' && activeNav !== 'all') setActiveView('Grid')
  }, [activeView, activeNav])
  const library = useLibrary(libraryQuery, anchorRef)
  // Derived, not a second source of truth. It used to be its own state, set
  // when the full-catalogue payload landed - so it said "ready" based on one
  // query while the counts beside it came from another, which is how the status
  // bar managed to show "0 files" and "1,007 groupings" at the same time.
  const libraryState: 'idle' | 'loading' | 'ready' = !selectedDrive
    ? 'idle'
    : library.state === 'ready'
      ? 'ready'
      : 'loading'
  hasRowsRef.current = library.total > 0

  // Everything past the first page counts as "the user has scrolled", after
  // which progressive scan results are parked rather than applied.
  const libraryEnsureRange = library.ensureRange
  const ensureRange = useCallback(
    (start: number, end: number): void => {
      if (start > 0) scrolledRef.current = true
      libraryEnsureRange(start, end)
    },
    [libraryEnsureRange]
  )

  // The map, the globe and the search overlay are the only views that need a
  // list of rows rather than a viewport. They get a bounded one, read on demand
  // and only while one of them is open - never a standing copy of the drive.
  const needsRowList = activeNav === 'places' || activeView === 'Map' || showAiOverlay
  const geoOnly = activeNav === 'places' || activeView === 'Map'
  const [rowList, setRowList] = useState<{ rows: ScannedFile[]; truncated: boolean }>({
    rows: [],
    truncated: false
  })
  const libraryFetchRange = library.fetchRange
  useEffect(() => {
    if (!needsRowList || !libraryQuery || library.state !== 'ready' || library.total === 0) {
      setRowList({ rows: [], truncated: false })
      return
    }
    let cancelled = false
    // Places and the map want files that actually have coordinates; the search
    // overlay wants whatever the current filter holds.
    const q = geoOnly ? { ...libraryQuery, nav: 'places' } : libraryQuery
    void libraryFetchRange(0, library.total, q).then((res) => {
      if (!cancelled) setRowList(res)
    })
    return () => {
      cancelled = true
    }
  }, [needsRowList, geoOnly, libraryQuery, libraryFetchRange, library.state, library.total])
  // The cheap summary knowing there is at least one file is enough to show
  // the grid - it does not need to wait for the slower full-row driveFiles
  // fetch. total === 0 is left alone here (falls through to the existing
  // needs-initial-scan / diagnostic messaging, which reads driveOpened).
  const librarySummaryHasData = library.state === 'ready' && library.total > 0

  // A relink rewrites where thousands of rows point, so the library is re-read
  // and any remembered failure for those paths is dropped rather than left to
  // keep showing the old state.
  const handleFoldersRelinked = useCallback((): void => {
    library.reload()
    setThumbVersion((n) => n + 1)
  }, [library])

  useEffect(() => {
    return window.api.onFolderRelinked(() => {
      library.reload()
      setThumbVersion((n) => n + 1)
    })
  }, [library])

  // Each Years card shows four thumbnails. Those rows are almost never in the
  // page cache, because the cache follows the grid's viewport, so the cards
  // fell back to grey camera placeholders and nothing ever filled them in -
  // a screen of empty blocks that looked like a broken gallery.
  //
  // This reads a few dozen rows per year directly, outside the page cache, so
  // the whole view costs about twenty small LIMIT queries however large the
  // library is. The grid's bounded cache is untouched.
  //
  // It used to keep only rows that already had a thumbnail among the first 12,
  // and never asked for one: a year whose first files had none stayed on
  // camera placeholders for good, and a '!' status sentinel counted as a
  // thumbnail. It now picks four photos or videos, and the ones still owed a
  // thumbnail are requested; they fill in as they arrive (see the drain above).
  useEffect(() => {
    if (activeView !== 'Years' || !libraryQuery || library.groups.length === 0) return
    const firstOffset: Record<string, number> = {}
    for (const g of library.groups) {
      const y = groupYear(g)
      if (firstOffset[y] === undefined) firstOffset[y] = g.offset
    }
    let cancelled = false
    const q = libraryQuery
    void (async () => {
      const next: Record<string, ScannedFile[]> = {}
      const owed: string[] = []
      for (const [year, offset] of Object.entries(firstOffset)) {
        if (cancelled) return
        try {
          // A wider window than the four cells need: the first rows of a year
          // are often ones that cannot show a picture (a drive not connected,
          // a file that failed), and with 40 most cards came up empty.
          const res = await window.api.libraryPage(q, offset, 160)
          const media = (res.rows as ScannedFile[]).filter(
            (r) =>
              PREVIEW_EXTS.has((r.ext || '').toLowerCase()) &&
              // The window can run into the next year when this one is short.
              (!/^\d{4}$/.test(year) || (r.date || '').startsWith(year))
          )
          // Four different pictures: copies of one photo in two folders would
          // otherwise fill a card with the same image.
          const seen = new Set<string>()
          const distinct = media.filter((r) => {
            const k = (r.name || '').toLowerCase() + '|' + r.size
            if (seen.has(k)) return false
            seen.add(k)
            return true
          })
          const pick = [...distinct.filter((r) => isUsableThumb(r.thumb)), ...distinct.filter((r) => !r.thumb)].slice(0, 4)
          if (pick.length) next[year] = pick
          for (const r of pick) if (!r.thumb) owed.push(r.path)
        } catch {
          // Leave that one card on its placeholder rather than failing the view.
        }
      }
      if (cancelled) return
      setYearPreviews(next)
      if (owed.length) window.api.prioritizeThumbnails({ visible: owed, prefetch: [] }).catch(() => {})
    })()
    return () => {
      cancelled = true
    }
  }, [activeView, libraryQuery, library.groups])
  libraryRef.current = library
  // Settings is its own page: grouping, sorting, the view tabs, gallery
  // search, Index Folder, the date ruler, the action circle and the
  // gallery footer all belong to the library, not to it.
  const isGalleryPage =
    activeNav !== 'settings' &&
    activeNav !== 'map' &&
    activeNav !== 'events' &&
    activeNav !== 'duplicates' &&
    activeNav !== 'diskusage'
  const formatGroupKey = useMemo(() => makeGroupFormatter(groupBy), [groupBy])
  patchLibraryThumbRef.current = library.patchThumb



  const applyPendingUpdates = useCallback((): void => {
    setUpdatesPending(false)
    libraryRef.current?.reload()
    refreshTrash()
  }, [refreshTrash])
  const totalFiles = library.total

  // Stable reference so MagneticDock (not memoized against unrelated App
  // re-renders otherwise) only actually re-renders when one of these changes,
  // not on every drive-poll/thumbnail-batch tick.
  // favourites holds every favourited path across all drives; allFavFiles is
  // only the ones resident for the drive in view. Counting the latter made the
  // badge read "1" while four files were favourited, because the other three
  // were on a drive that was not open.
  // Same list the Favourites view renders, so the badge cannot disagree.
  const favCount = favRecords.length
  // Favourites whose drive is not currently connected. They are kept and
  // counted - never deleted to make a number match - but called out so the
  // list does not look as though items are missing.
  const connectedLetters = useMemo(
    () => new Set(drives.map((d) => (d.name || '').slice(0, 2).toUpperCase())),
    [drives]
  )
  const offlineFavCount = favRecords.filter(
    (f) => f.drive && !connectedLetters.has(f.drive.slice(0, 2).toUpperCase())
  ).length
  const dockItems = useMemo(
    () => [
      { id: 'all', label: 'All files', icon: <FolderArchive size={18} />, isActive: activeNav === 'all', onClick: () => setActiveNav('all') },
      { id: 'photos', label: 'Photos', icon: <ImageIcon size={18} />, isActive: activeNav === 'photos', onClick: () => setActiveNav('photos') },
      { id: 'videos', label: 'Videos', icon: <Film size={18} />, isActive: activeNav === 'videos', onClick: () => setActiveNav('videos') },
      { id: 'map', label: 'Map', icon: <MapIcon size={18} />, isActive: activeNav === 'map', onClick: () => setActiveNav('map') },
      { id: 'events', label: 'Events', icon: <Compass size={18} />, isActive: activeNav === 'events', onClick: () => setActiveNav('events') },
      { id: 'favourites', label: 'Favourites', icon: <Star size={18} />, isActive: activeNav === 'favourites', badge: favCount, onClick: () => setActiveNav('favourites') },
      { id: 'duplicates', label: 'Duplicates', icon: <Copy size={18} />, isActive: activeNav === 'duplicates', onClick: () => setActiveNav('duplicates') },
      { id: 'diskusage', label: 'Disk usage', icon: <ChartPie size={18} />, isActive: activeNav === 'diskusage', onClick: () => setActiveNav('diskusage') },
      { id: 'trash', label: 'Trash', icon: <Trash2 size={18} />, isActive: activeNav === 'trash', badge: trashCount, onClick: () => setActiveNav('trash') },
      { id: 'settings', label: 'Settings', icon: <Settings size={18} />, isActive: activeNav === 'settings', onClick: () => setActiveNav('settings') }
    ],
    [activeNav, favCount, trashCount]
  )

  const handleGridTileSizeCommit = useCallback((size: number): void => {
    setTileSize(size)
    window.api.setTileSize(size).catch((err) => console.error(err))
  }, [])

  const switchView = useCallback((view: string): void => {
    setTransitioning(true)
    zoomTicksRef.current = 0
    setTimeout(() => { setActiveView(view); setTransitioning(false) }, 280)
  }, [])

  // Zooming past either end of the tile-size range steps the grouping instead
  // of switching view: day -> month -> year on the way out, and back on the way
  // in. The zoom animation itself is untouched; this only reacts to the
  // boundary callbacks the grid already emitted.
  const GROUP_LADDER = ['day', 'month', 'year'] as const
  const groupZoomLockRef = useRef(0)

  const stepGrouping = useCallback(
    (direction: 'coarser' | 'finer'): void => {
      // Near a threshold a gesture can fire twice; a short lock stops the
      // grouping flickering between two levels.
      const now = performance.now()
      if (now - groupZoomLockRef.current < 450) return

      const idx = GROUP_LADDER.indexOf(groupBy as (typeof GROUP_LADDER)[number])
      if (idx === -1) return // a non-date grouping (location/favorites) is left alone
      const nextIdx = direction === 'coarser' ? idx + 1 : idx - 1
      if (nextIdx < 0 || nextIdx >= GROUP_LADDER.length) return
      groupZoomLockRef.current = now

      // Keep the photo the user is looking at where it is (galleryAnchor.ts).
      captureAnchor('file')
      setGroupBy(GROUP_LADDER[nextIdx])
    },
    [groupBy, captureAnchor]
  )

  const handleGridZoomOutBeyond = useCallback((): void => stepGrouping('coarser'), [stepGrouping])
  const handleGridZoomInBeyond = useCallback((): void => stepGrouping('finer'), [stepGrouping])

  // Ctrl+wheel / pinch on the Timeline and Years views (the Grid handles its own zoom).
  // Grid ⇄ Timeline ⇄ Years, like All Photos ⇄ Months ⇄ Years.
  const handleWheel = useCallback((e: React.WheelEvent): void => {
    if (!e.ctrlKey || transitioning) return
    if (activeView !== 'Timeline' && activeView !== 'Years') return

    const dir: 'in' | 'out' = e.deltaY > 0 ? 'out' : 'in'
    if (dir !== lastZoomDirRef.current) { zoomTicksRef.current = 0; lastZoomDirRef.current = dir }
    // Trackpads fire many small events; count accumulated distance instead of raw events.
    zoomTicksRef.current += Math.min(1, Math.abs(e.deltaY) / 40)
    if (zoomTicksRef.current < 2) return

    if (activeView === 'Timeline') switchView(dir === 'in' ? 'Grid' : 'Years')
    else if (dir === 'in') switchView('Timeline')
    else zoomTicksRef.current = 0
  }, [activeView, transitioning, switchView])

  // Filtering, grouping, ordering and counting all happen in SQLite now
  // (see libraryQuery.ts). A second implementation used to live here, over a
  // full in-renderer copy of the drive's catalogue - that copy was the thing
  // that had to be deleted, and the two implementations had already drifted:
  // the grid's group headers carry raw library keys ("2026-09-10") while this
  // one keyed its groups by formatted labels, so "Select" on a group header
  // matched nothing at all.

  /**
   * Shift-range selection, resolved against the library's own ordering.
   *
   * This used to index into a flattened in-renderer copy of the whole drive.
   * The anchor and the clicked tile are both on screen, so both are in the
   * library's resident pages; everything between them is read from SQLite in
   * the query's order, which is the order the grid is actually showing.
   */
  const handleSelect = useCallback((file: ScannedFile, e: React.MouseEvent): void => {
    const anchor = lastSelectedPathRef.current
    lastSelectedPathRef.current = file.path

    if (e.shiftKey && anchor && anchor !== file.path) {
      const lib = libraryRef.current
      const lastIdx = lib?.indexOfPath(anchor) ?? -1
      const currentIdx = lib?.indexOfPath(file.path) ?? -1
      if (lib && lastIdx !== -1 && currentIdx !== -1) {
        const shouldSelect = !selectedRef.current.has(file.path)
        const start = Math.min(lastIdx, currentIdx)
        const end = Math.max(lastIdx, currentIdx)
        void lib.fetchRange(start, end - start + 1).then(({ rows }) => {
          setSelected(prev => {
            const next = new Set(prev)
            for (const r of rows) {
              if (shouldSelect) next.add(r.path); else next.delete(r.path)
            }
            return next
          })
        })
        return
      }
      // The anchor has been evicted from the page cache (scrolled a long way
      // since). Fall through to a plain toggle rather than guess a range.
    }

    setSelected(prev => {
      const next = new Set(prev)
      if (next.has(file.path)) next.delete(file.path); else next.add(file.path)
      return next
    })
  }, [])

  const lastSelectedPathRef = useRef<string | null>(null)

  // Drag selection: the marquee's files, on top of what was selected when the
  // drag began (Ctrl) or instead of it. The same `selected` set every bulk
  // action reads, so Favourite, Transfer and Delete see drag-selected files.
  const marqueeBaseRef = useRef<Set<string> | null>(null)
  const handleMarquee = useCallback((paths: string[], add: boolean, done: boolean): void => {
    if (!marqueeBaseRef.current) marqueeBaseRef.current = add ? new Set(selectedRef.current) : new Set()
    const next = new Set(marqueeBaseRef.current)
    for (const p of paths) next.add(p)
    setSelected(next)
    if (done) {
      marqueeBaseRef.current = null
      if (paths.length) lastSelectedPathRef.current = paths[paths.length - 1] // Shift+click ranges from here
    }
  }, [])
  const handleEmptyGridClick = useCallback((): void => {
    if (selectedRef.current.size) setSelected(new Set())
  }, [])

  const handleTileOpen = useCallback((file: ScannedFile, indexOrList: number | ScannedFile[], _e?: React.MouseEvent): void => {
    // All Drives lists files whose drive is not connected (or whose letter
    // another drive has now). They keep their thumbnail, but opening one would
    // read whatever is at that path today - so it is never opened.
    if (file.offline) {
      setToastMsg(`${file.name} is on a drive that is not connected. Connect it to open this file.`)
      return
    }
    // The viewer's opening flight starts from this file's own tile. Not the
    // event target: "Open in Viewer" in the context menu would hand over the
    // menu item's rectangle. No visible tile -> no rect -> the viewer fades in.
    const rect = findTileBox(file.path)
      ? (document.querySelector(`[data-tile="${CSS.escape(file.path)}"], [data-grid-tile="${CSS.escape(file.path)}"]`) as HTMLElement).getBoundingClientRect()
      : undefined
    if (typeof indexOrList === 'number') {
      setLightbox({ file, index: indexOrList, rect })
    } else {
      const i = indexOrList.indexOf(file)
      setLightbox({ file, index: i < 0 ? 0 : i, rect, list: indexOrList })
    }
  }, [])

  /**
   * Step to the next/previous file in the ACTIVE query order.
   *
   * The grid used to hand the viewer a one-element array, so prev/next had
   * nowhere to go at all. Navigating by library index instead follows the
   * current filter and sort, and crosses a database page boundary by asking
   * for the page and waiting briefly for it rather than stopping at the edge
   * of what is resident.
   */
  const navigateLightbox = useCallback(async (delta: number): Promise<void> => {
    const lb = lightboxRef.current
    const lib = libraryRef.current
    if (!lb) return
    // A view with its own array (favourites, trash) navigates that array.
    if (lb.list) {
      let next = lb.index + delta
      while (next >= 0 && next < lb.list.length && lb.list[next].offline) next += delta
      if (next < 0 || next >= lb.list.length) return
      setLightbox({ file: lb.list[next], index: next, list: lb.list })
      return
    }
    if (!lib) return
    // Steps over All Drives rows whose drive is not connected (see handleTileOpen).
    for (let next = lb.index + delta, hops = 0; hops < 500; next += delta, hops++) {
      if (next < 0 || next >= lib.total) return
      let row = lib.getRow(next)
      if (!row) {
        lib.ensureRange(next, next)
        for (let i = 0; i < 24 && !row; i++) {
          await new Promise((r) => setTimeout(r, 50))
          row = libraryRef.current?.getRow(next)
        }
      }
      if (!row) return
      if (row.offline) continue
      setLightbox({ file: row, index: next })
      return
    }
  }, [])

  /**
   * If the file open in the viewer was just removed, show the one that took
   * its place - the next file, or the previous one at the end - or close the
   * viewer when nothing is left. Runs after removePaths, so the library has
   * already moved the next row into this index.
   */
  const advanceViewerPast = useCallback((gone: Set<string>): void => {
    const lb = lightboxRef.current
    if (!lb || !gone.has(lb.file.path)) return
    if (lb.list) {
      const list = lb.list.filter((f) => !gone.has(f.path))
      if (list.length === 0) return setLightbox(null)
      const index = Math.min(lb.index, list.length - 1)
      setLightbox({ file: list[index], index, list })
      return
    }
    const lib = libraryRef.current
    for (const index of [lb.index, lb.index - 1]) {
      const row = index >= 0 ? lib?.getRow(index) : undefined
      if (row && !gone.has(row.path)) {
        setLightbox({ file: row, index })
        return
      }
    }
    setLightbox(null)
  }, [])

  /**
   * Moves files to DiskFrame's Trash - the one path for the context menu,
   * multi-select and the viewer.
   *
   * The gallery changes first: the tiles leave the grid, group counts and
   * totals drop, the selection, the Favourites list and the Trash badge follow,
   * and the viewer steps past the file if it was open. Then the main process
   * is asked, and what it reports is applied: anything it could not trash is
   * put back by the re-read and named in a message. The re-read swaps rows in
   * place, so nothing on screen blanks. Nothing is deleted from disk here.
   */
  const trashFiles = useCallback(
    async (items: { path: string; volumeId?: string | null }[]): Promise<void> => {
      if (items.length === 0) return
      const gone = new Set(items.map((i) => i.path))
      libraryRef.current?.removePaths(gone)
      setSelected((prev) => {
        if (![...gone].some((p) => prev.has(p))) return prev
        const next = new Set(prev)
        for (const p of gone) next.delete(p)
        return next
      })
      setFavRecords((prev) => prev.filter((f) => !gone.has(f.path)))
      setTrashCount((c) => c + gone.size)
      advanceViewerPast(gone)

      let failed: string[] = []
      try {
        const res = (await window.api.trashFiles(
          items.map((i) => (i.volumeId !== undefined ? { path: i.path, volumeId: i.volumeId } : i.path))
        )) as { success?: string[]; failed?: string[] }
        failed = res?.failed ?? []
      } catch (err) {
        console.error('Trash failed', err)
        failed = [...gone]
      }
      if (failed.length > 0) {
        setToastMsg(
          failed.length === gone.size
            ? `Could not move ${failed.length === 1 ? 'the file' : `${failed.length} files`} to Trash - nothing was changed`
            : `Moved ${gone.size - failed.length} to Trash; ${failed.length} could not be moved and are back in the gallery`
        )
      }
      void libraryRef.current?.refresh()
      refreshTrash()
      loadFavourites()
    },
    [advanceViewerPast, refreshTrash, loadFavourites]
  )

  // The viewer's trash button.
  const handleFileDeleted = useCallback(
    (file: ScannedFile): void => void trashFiles([{ path: file.path, volumeId: file.volume_id }]),
    [trashFiles]
  )
  // Duplicates' "Move to Trash".
  const trashDuplicateFiles = useCallback(
    (files: ScannedFile[]): Promise<void> => trashFiles(files.map((f) => ({ path: f.path, volumeId: f.volume_id }))),
    [trashFiles]
  )

  const handleBatchFavorite = useCallback(async (): Promise<void> => {
    for (const path of selected) {
      window.api.toggleFavourite(path)
    }
    setSelected(new Set())
  }, [selected])

  const handleBatchDelete = useCallback((): void => {
    if (selected.size > 0) {
      setShowBatchDeleteConfirm(true)
    }
  }, [selected])

  // Copy or move the selection into a folder the user picked. The progress
  // overlay follows the main process's per-file events; the toast says what
  // landed, and the first reason anything did not.
  const handleTransfer = useCallback(
    async (mode: 'copy' | 'move', destDir: string): Promise<void> => {
      const paths = Array.from(selected)
      if (paths.length === 0) return
      const drive = destDir.slice(0, 2).toUpperCase()
      const res = await runTransfer(mode, paths, drive, destDir)
      if (!res) return
      setSelected(new Set())
      // Moved files have left this drive's gallery.
      if (mode === 'move' && res.success.length > 0) void libraryRef.current?.refresh()
    },
    [selected, runTransfer]
  )

  const handleTileContextMenu = useCallback((file: ScannedFile, currentList: ScannedFile[], e: React.MouseEvent) => {
    e.preventDefault()
    setContextMenu({
      x: e.clientX,
      y: e.clientY,
      file,
      currentList
    })
  }, [])

  // Global Delete hotkey listener
  useEffect(() => {
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Delete' && selected.size > 0) {
        handleBatchDelete()
      }
    }
    window.addEventListener('keydown', handleGlobalKeyDown)
    return () => window.removeEventListener('keydown', handleGlobalKeyDown)
  }, [selected, handleBatchDelete])

  // Day bulk select & contiguous shift click
  const lastSelectedGroupRef = useRef<string | null>(null)

  /**
   * "Select" on a group header, resolved from the library summary.
   *
   * Each summary group carries its offset and count in the current ordering, so
   * the group's rows are one bounded range read - no in-renderer copy of the
   * catalogue, and the keys now match: the header hands back the library's own
   * group key, which is what this looks up. (The previous version looked raw
   * keys up in a map keyed by formatted labels, so it selected nothing.)
   */
  const handleGroupCheckboxClick = useCallback((groupKey: string, e: React.MouseEvent) => {
    const lib = libraryRef.current
    if (!lib) return
    const range = groupSelectionRange(lib.groups, groupKey, lastSelectedGroupRef.current, e.shiftKey)
    if (!range) return
    lastSelectedGroupRef.current = groupKey
    const { start, count } = range

    void lib.fetchRange(start, count).then(({ rows, truncated }) => {
      if (truncated) setToastMsg(`Selected the first ${rows.length.toLocaleString()} of ${count.toLocaleString()} files`)
      setSelected(prev => {
        // "All of this group already selected" has to be decided from the rows
        // actually read, not from a count - a truncated read must not report
        // the whole group as selected.
        const allSel = rows.length > 0 && rows.every(r => prev.has(r.path))
        const next = new Set(prev)
        for (const r of rows) {
          if (allSel) next.delete(r.path); else next.add(r.path)
        }
        return next
      })
    })
  }, [])

  // Drag and Drop tiles
  // Tiles start a real OS drag on mouse move (startFileDrag, with the file's
  // own preview). Chromium's HTML drag of the same tile is cancelled: it used
  // to start alongside it with a red "N files" badge as its image.
  const handleDragStart = useCallback((_file: ScannedFile, e: React.DragEvent) => {
    e.preventDefault()
  }, [])

  // Drag and Drop drop-zones (Sidebar Drives)
  const _handleDragOverDrive = useCallback((e: React.DragEvent) => {
    e.preventDefault()
  }, [])

  const _handleDragEnterDrive = useCallback((driveName: string, e: React.DragEvent) => {
    e.preventDefault()
    _setDragOverDrive(driveName)
  }, [])

  const _handleDragLeaveDrive = useCallback((e: React.DragEvent) => {
    e.preventDefault()
    _setDragOverDrive(null)
  }, [])

  const _handleDropDrive = useCallback(async (driveName: string, e: React.DragEvent) => {
    e.preventDefault()
    _setDragOverDrive(null)
    try {
      const dataStr = e.dataTransfer.getData('text/plain')
      if (!dataStr) return
      const payload = JSON.parse(dataStr) as { paths?: string[] }
      if (!payload.paths || payload.paths.length === 0) return

      if (await runTransfer(e.ctrlKey ? 'copy' : 'move', payload.paths, driveName)) setSelected(new Set())
    } catch (err) {
      console.error('Drop error', err)
      setToastMsg('Failed to process dropped files')
    }
  }, [runTransfer])

  void [_handleRescan, _handleDragOverDrive, _handleDragEnterDrive, _handleDragLeaveDrive, _handleDropDrive]

  // Keyboard I/O shortcuts (Ctrl+C, Ctrl+X, Ctrl+V)
  useEffect(() => {
    const handleKeyDown = async (e: KeyboardEvent) => {
      const active = document.activeElement
      if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.getAttribute('contenteditable') === 'true')) {
        return
      }

      if (e.ctrlKey || e.metaKey) {
        if (e.key === 'c' || e.key === 'C') {
          if (selected.size > 0) {
            e.preventDefault()
            clipboardPathsRef.current = Array.from(selected)
            clipboardActionRef.current = 'copy'
            setToastMsg(`${selected.size} file${selected.size > 1 ? 's' : ''} copied to clipboard`)
          }
        } else if (e.key === 'x' || e.key === 'X') {
          if (selected.size > 0) {
            e.preventDefault()
            clipboardPathsRef.current = Array.from(selected)
            clipboardActionRef.current = 'cut'
            setToastMsg(`${selected.size} file${selected.size > 1 ? 's' : ''} cut to clipboard`)
          }
        } else if (e.key === 'v' || e.key === 'V') {
          if (selectedDrive && selectedDrive !== ALL_DRIVES && clipboardPathsRef.current.length > 0 && clipboardActionRef.current) {
            e.preventDefault()
            const action = clipboardActionRef.current
            const paths = clipboardPathsRef.current
            const result = await runTransfer(action === 'copy' ? 'copy' : 'move', paths, selectedDrive)
            if (result) {
              setSelected(new Set())
              if (action === 'cut' && !result.cancelled) {
                clipboardPathsRef.current = []
                clipboardActionRef.current = null
              }
            }
          }
        }
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [selected, selectedDrive, runTransfer])

  // Custom Trash Operations
  // Out of Trash at once; back into the gallery (in its proper place, which
  // only the database knows) by a re-read that does not blank the grid.
  const handleRestore = useCallback(async (file: ScannedFile) => {
    setTrashedFiles((prev) => prev.filter((f) => f.path !== file.path))
    setTrashCount((c) => Math.max(0, c - 1))
    try {
      const res = (await window.api.restoreFiles([{ path: file.path, volumeId: file.volume_id }])) as {
        failed?: string[]
      }
      if (res?.failed?.length) setToastMsg(`Could not restore "${file.name}" - it is still in Trash`)
    } catch (err) {
      console.error(err)
      setToastMsg(`Could not restore "${file.name}" - it is still in Trash`)
    }
    void libraryRef.current?.refresh()
    refreshTrash()
    loadFavourites()
  }, [refreshTrash, loadFavourites])

  // Close context menu helper
  useEffect(() => {
    const closeMenu = () => setContextMenu(null)
    window.addEventListener('click', closeMenu)
    return () => window.removeEventListener('click', closeMenu)
  }, [])

  const [yearFilter, setYearFilter] = useState<string | null>(null)

  return (
    <div style={{ display: 'flex', width: '100vw', height: '100vh', background: 'var(--app-bg, #0a0a0c)', color: 'var(--app-fg, #f2f2f0)', fontFamily: 'system-ui, sans-serif', fontSize: '13px', overflow: 'hidden', position: 'fixed', inset: 0 }}>
      <style>{`
        /* Inline animations for AI Search FAB Breathing Pulse */
        /* Only transform and opacity move, so the pulse runs on the compositor.
           Animating box-shadow itself forced a main-thread frame and a repaint
           60 times a second for as long as the gallery was open; the brighter
           glow is a second shadow on ::after, faded in and out instead.

           Three breaths when the gallery appears, then it rests. Running for
           ever, even on the compositor, it cost the gallery most of its frames:
           a steady 2,000 px/s scroll over 10,000 photos drew 65-174 frames with
           the pulse running and about 300 with it stopped (4 runs each). */
        @keyframes breathingPulse {
          0%, 100% { transform: scale(1); opacity: 0.95; }
          50% { transform: scale(1.03); opacity: 1; }
        }
        @keyframes breathingGlow {
          0%, 100% { opacity: 0; }
          50% { opacity: 1; }
        }
        .ai-fab::after {
          content: '';
          position: absolute;
          inset: -1px;
          border-radius: 50%;
          box-shadow: 0 0 20px rgba(225, 29, 46, 0.55);
          opacity: 0;
          pointer-events: none;
          animation: breathingGlow 4s ease-in-out 3;
        }
        @media (prefers-reduced-motion: reduce) {
          .ai-fab, .ai-fab::after { animation: none !important; }
        }
        /* It had outline: none, so a keyboard user could not see it was focused. */
        .ai-fab:focus-visible {
          outline: 2px solid var(--app-fg, #f2f2f0);
          outline-offset: 3px;
        }
        
        /* Checkbox visibility selectors on group-header hover */
        .group-header .group-header-checkbox {
          opacity: 0;
          transition: opacity 0.15s ease-in-out;
        }
        .group-header:hover .group-header-checkbox {
          opacity: 1;
        }
        .group-header-checkbox-active {
          opacity: 1 !important;
        }

        /* Embedded core visual parameters */
        ::-webkit-scrollbar { width: 4px; height: 4px; }
        ::-webkit-scrollbar-track { background: var(--app-bg, #0a0a0c); }
        ::-webkit-scrollbar-thumb { background: #1c1c22; border-radius: 0px; }
        ::-webkit-scrollbar-thumb:hover { background: #e11d2e; }
      `}</style>

      {/* Sidebar - only rendered after a drive is selected, and when not collapsed */}
      {selectedDrive && !sidebarCollapsed && (
        <div style={{ width: '230px', minWidth: '230px', background: '#0c0c0f', borderRight: '1px solid rgba(255,255,255,0.04)', display: 'flex', flexDirection: 'column', height: '100vh', overflowY: 'auto' }}>
          <div style={{ padding: '20px 22px 14px', borderBottom: '1px solid rgba(255,255,255,0.04)' }}>
            <div style={{ fontSize: '12px', fontWeight: 700, color: '#ffffff', letterSpacing: '1px', textTransform: 'uppercase' }}>DiskFrame</div>
            <div style={{ fontSize: '9px', color: 'var(--app-fg-dim, #8a8a8f)', marginTop: '4px', textTransform: 'uppercase', letterSpacing: '0.5px' }}>Universal media indexing</div>
          </div>

          {/* Collections */}
          <div style={{ padding: '4px 0' }}>
            <div style={{ fontSize: '9px', color: 'var(--app-fg-dim, #8a8a8f)', textTransform: 'uppercase', letterSpacing: '1px', padding: '0 22px', marginBottom: '8px', fontWeight: 700 }}>Collections</div>
            {[
              { id: 'all', label: 'All files', icon: <FolderArchive size={14} /> },
              { id: 'photos', label: 'Photos', icon: <ImageIcon size={14} /> },
              { id: 'videos', label: 'Videos', icon: <Film size={14} /> },
              { id: 'docs', label: 'Documents', icon: <FileText size={14} /> },
              { id: 'screenshots', label: 'Screenshots', icon: <Camera size={14} /> },
              { id: 'places', label: 'Places Map', icon: <MapIcon size={14} /> },
              { id: 'events', label: 'Events', icon: <Compass size={14} /> },
              { id: 'favourites', label: 'Favourites', icon: <Star size={14} /> },
              { id: 'duplicates', label: 'Duplicates', icon: <Copy size={14} /> },
              { id: 'diskusage', label: 'Disk usage', icon: <ChartPie size={14} /> },
              { id: 'trash', label: 'Trash', icon: <Trash2 size={14} /> },
              { id: 'settings', label: 'Settings', icon: <Settings size={14} /> }
            ].map(item => (
              <div key={item.id} onClick={() => setActiveNav(item.id)} className={`snav ${activeNav === item.id ? 'active' : ''}`}>
                <span style={{ display: 'flex', alignItems: 'center', marginRight: '12px', color: activeNav === item.id ? '#e11d2e' : 'var(--app-fg-dim, #8a8a8f)' }}>{item.icon}</span>
                <span style={{ flex: 1, fontSize: '11px', textTransform: 'uppercase', letterSpacing: '0.5px' }}>{item.label}</span>
                {item.id === 'favourites' && favCount > 0 && (
                  <span style={{ fontSize: '9px', color: 'var(--app-fg, #f2f2f0)', background: 'rgba(225, 29, 46, 0.25)', borderRadius: '2px', padding: '2px 5px', fontWeight: 700 }}>{favCount}</span>
                )}
                {item.id === 'trash' && trashCount > 0 && (
                  <span style={{ fontSize: '9px', color: 'var(--app-fg, #f2f2f0)', background: '#e11d2e', borderRadius: '2px', padding: '2px 5px', fontWeight: 700 }}>{trashCount}</span>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Main Container */}
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', height: '100vh', overflow: 'hidden', minWidth: 0, background: 'var(--app-bg, #0a0a0c)' }}>
        
        {/* Top bar header - only rendered after a drive is selected */}
        {selectedDrive && (
          <div className="df-glass df-glass-strong" style={{ display: 'flex', alignItems: 'center', gap: '14px', padding: '12px 18px',
            // Tall enough for the selection bar (36px + padding + border): selecting the first file or clearing the last
            // no longer moves the whole gallery 9px - which also shifted tiles under the pointer mid drag-select.
            minHeight: 'calc(36px + 24px + 1px)', boxSizing: 'border-box', flexShrink: 0, borderRadius: 0, borderLeft: 'none', borderRight: 'none', borderTop: 'none', flexWrap: 'wrap', rowGap: '8px' }}>
            
            <div style={{ flex: 1, display: 'flex', alignItems: 'center', gap: '12px' }}>
              <button
                onClick={() => setSidebarCollapsed(v => !v)}
                title={sidebarCollapsed ? 'Show side panel' : 'Hide side panel'}
                style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', width: '26px', height: '26px', background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.06)', borderRadius: '4px', cursor: 'pointer', color: 'var(--app-fg-dim, #8a8a8f)' }}
              >
                {sidebarCollapsed ? <PanelLeft size={13} /> : <PanelLeftClose size={13} />}
              </button>
              {selectedDrive ? (
                <div
                  onClick={() => {
                    setSelectedDrive(null)
                    setActiveNav('all')
                  }}
                  title="Return to Drive Selection screen"
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '6px',
                    cursor: 'pointer',
                    padding: '4px 8px',
                    borderRadius: '4px',
                    background: 'rgba(255, 255, 255, 0.03)',
                    border: '1px solid rgba(255, 255, 255, 0.06)',
                    fontSize: '10px',
                    color: 'var(--app-fg-dim, #8a8a8f)',
                    textTransform: 'uppercase',
                    letterSpacing: '1px',
                    fontWeight: 700,
                    transition: 'all 0.15s cubic-bezier(0.34, 1.56, 0.64, 1)',
                    userSelect: 'none'
                  }}
                  onMouseEnter={(e) => {
                    e.currentTarget.style.background = 'rgba(225, 29, 46, 0.12)'
                    e.currentTarget.style.borderColor = 'rgba(225, 29, 46, 0.4)'
                  }}
                  onMouseLeave={(e) => {
                    e.currentTarget.style.background = 'rgba(255, 255, 255, 0.03)'
                    e.currentTarget.style.borderColor = 'rgba(255, 255, 255, 0.06)'
                  }}
                >
                  <ArrowLeft size={12} color="#e11d2e" />
                  <span>
                    <span style={{ color: '#ffffff' }}>{selectedDrive === ALL_DRIVES ? 'All Drives' : selectedDrive}</span> · <span style={{ color: '#e11d2e' }}>{activeNav === 'diskusage' ? 'disk usage' : activeNav}</span>
                  </span>
                </div>
              ) : (
                <div style={{ fontSize: '10px', color: 'var(--app-fg-dim, #8a8a8f)', textTransform: 'uppercase', letterSpacing: '1px', fontWeight: 700 }}>
                  Select a drive
                </div>
              )}
              
              {selectedDrive === ALL_DRIVES && (
                <DriveScopeChip
                  onChanged={() => {
                    // A different set of drives: re-open, which re-reads favourites and trash too.
                    handleDriveClick(ALL_DRIVES)
                  }}
                />
              )}
              {/* Search Input */}
              {selectedDrive && isGalleryPage && (
                <input
                  type="text"
                  placeholder="Search file, camera:, date:, ext:, loc: ..."
                  value={searchQuery}
                  onChange={e => setSearchQuery(e.target.value)}
                  className="cred-input"
                  style={{ width: '260px', padding: '4px 10px', fontSize: '11px', height: '24px', border: '1px solid rgba(225,29,46,0.1)' }}
                />
              )}
              {/* Bounded: indexes exactly the chosen folder, nothing drive-wide. */}
              {selectedDrive && isGalleryPage && (
                <button
                  onClick={handleIndexFolder}
                  disabled={indexingFolder}
                  className="cred-input"
                  style={{ padding: '4px 10px', fontSize: '10px', height: '24px', cursor: indexingFolder ? 'default' : 'pointer', textTransform: 'uppercase', letterSpacing: '0.5px', fontWeight: 700, background: 'var(--app-surface, var(--app-surface, #111113))', border: '1px solid rgba(225,29,46,0.35)', color: indexingFolder ? 'var(--app-fg-dim, #8a8a8f)' : '#e11d2e' }}
                  title="Index one folder into the library (bounded, no drive-wide scan)"
                >
                  {indexingFolder ? 'Indexing...' : '+ Index folder'}
                </button>
              )}
              {indexingFolder && (
                <button
                  onClick={() => void window.api.cancelIndexFolder()}
                  className="cred-input"
                  style={{ padding: '4px 10px', fontSize: '10px', height: '24px', cursor: 'pointer', textTransform: 'uppercase', letterSpacing: '0.5px', fontWeight: 700, background: 'var(--app-surface, var(--app-surface, #111113))', border: '1px solid rgba(255,255,255,0.15)', color: 'var(--app-fg-dim, #8a8a8f)' }}
                  title="Stop indexing and keep whatever has been found so far"
                >
                  Cancel
                </button>
              )}
            </div>

            {selected.size > 0 && activeNav !== 'trash' && (
              <div className="sel-bar" role="toolbar" aria-label="Selection">
                <span className="sel-count">{selected.size.toLocaleString()} selected</span>
                <button type="button" className="sel-action" onClick={handleBatchFavorite}>
                  <Heart size={14} aria-hidden="true" /> Favourite
                </button>
                <TransferMenu
                  count={selected.size}
                  drives={drives as TransferDrive[]}
                  currentDrive={selectedDrive}
                  onTransfer={handleTransfer}
                />
                <button type="button" className="sel-action" onClick={handleBatchDelete}>
                  <Trash2 size={14} aria-hidden="true" /> Delete
                </button>
                <button
                  type="button"
                  className="sel-clear"
                  aria-label="Clear selection"
                  title="Clear selection"
                  onClick={() => setSelected(new Set())}
                >
                  <X size={14} aria-hidden="true" />
                </button>
              </div>
            )}

            {/* Group By selector */}
            {selectedDrive && isGalleryPage && (activeView === 'Grid' || activeView === 'Timeline') && activeNav !== 'trash' && (
              <GlassSelect
                label="Grouping"
                value={groupBy}
                onChange={(v) => {
                  if (v === groupBy) return
                  captureAnchor('file')
                  setGroupBy(v as never)
                }}
                options={[
                  { value: 'day', label: 'Group by Day' },
                  { value: 'month', label: 'Group by Month' },
                  { value: 'year', label: 'Group by Year' },
                  { value: 'location', label: 'Group by Location' },
                  { value: 'favorites', label: 'Group by Favorites' },
                  { value: 'none', label: 'No grouping' }
                ]}
              />
            )}

            {/* Sort: what orders the files inside each group. */}
            {selectedDrive && isGalleryPage && (activeView === 'Grid' || activeView === 'Timeline') && activeNav !== 'trash' && (
              <GlassSelect
                label="Sort"
                value={sortKey}
                onChange={(v) => {
                  if (v === sortKey) return
                  // A new sort is about the start of a group, not one photo in it.
                  captureAnchor('group')
                  setSortKey(v)
                }}
                options={SORT_OPTIONS}
              />
            )}


            {/* View order */}
            {selectedDrive && isGalleryPage && (activeView === 'Grid' || activeView === 'Timeline') && activeNav !== 'trash' && (
              <GlassSelect
                label="View order"
                value={viewOrder}
                onChange={(v) => handleViewOrderChange(v as 'default' | 'reverse')}
                options={[
                  { value: 'default', label: 'Top to bottom' },
                  { value: 'reverse', label: 'Bottom to top' }
                ]}
              />
            )}

            {/* The folder the gallery is limited to: its name opens it among its folders. */}
            {activeNav === 'all' && browseFolder && !showFolders && (
              <div className="fold-chip">
                <button type="button" onClick={() => setActiveView('Folders')} title={browseFolder}>
                  <FolderOpen size={13} aria-hidden="true" />
                  {browseFolder.slice(0, -1).split('\\').pop()}
                </button>
                <button type="button" aria-label="Show every folder" title="Show every folder" onClick={() => setBrowseFolder(null)}>
                  <X size={13} aria-hidden="true" />
                </button>
              </div>
            )}

            {/* Views selector tab */}
            {isGalleryPage && activeNav !== 'trash' && (
              <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                <div style={{ display: 'flex', gap: '2px', background: 'var(--app-surface, var(--app-surface, #111113))', borderRadius: '4px', padding: '2px', border: '1px solid rgba(255,255,255,0.04)' }}>
                  {(activeNav === 'all' ? ['Grid', 'Timeline', 'Years', 'Folders'] : ['Grid', 'Timeline', 'Years']).map(v => (
                    <div key={v} onClick={() => setActiveView(v)} style={{ padding: '3px 10px', borderRadius: '3px', cursor: 'pointer', fontSize: '10px', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.5px', background: activeView === v ? '#1e1e24' : 'transparent', color: activeView === v ? '#ffffff' : 'var(--app-fg-dim, #8a8a8f)', transition: 'all 0.15s ease' }}>{v}</div>
                  ))}
                </div>
              </div>
            )}
            <WindowControls on={appFullscreen} onToggle={toggleAppFullscreen} />
          </div>
        )}
        {/* The drive page has no top bar, so the controls float in the same corner. */}
        {!selectedDrive && !lightbox && (
          <WindowControls on={appFullscreen} onToggle={toggleAppFullscreen} floating />
        )}

        {/* Isolated Scroll Content Area */}
        {showFolders && libraryQuery ? (
          <FoldersPage
            query={libraryQuery}
            folder={browseFolder}
            onBrowse={setBrowseFolder}
            onShowFiles={(f) => {
              setBrowseFolder(f)
              setActiveView('Grid')
            }}
          />
        ) : (
        <MainContentArea
          favRecords={favRecords}
          activeNav={activeNav}
          activeView={activeView}
          scanning={scanning}
          scanCount={scanCount}
          selectedDrive={selectedDrive}
          drives={drives}
          handleDriveClick={handleDriveClick}
          rowList={rowList.rows}
          rowListTruncated={rowList.truncated}
          favourites={favourites}
          selected={selected}
          handleTileOpen={handleTileOpen}
          handleFav={handleFav}
          handleSelect={handleSelect}
          handleTileContextMenu={handleTileContextMenu}
          onOpenSettings={() => setActiveNav('settings')}
          trashedFiles={trashedFiles}
          handleRestore={handleRestore}
          setShowEmptyTrashConfirm={setShowEmptyTrashConfirm}
          setFileToDeletePermanently={setFileToDeletePermanently}
          yearFilter={yearFilter}
          setYearFilter={setYearFilter}
          tileSize={tileSize}
          setTileSize={setTileSize}
          onTileSizeChange={handleSettingsTileSizeChange}
          transitioning={transitioning}
          setTransitioning={setTransitioning}
          libraryGroups={library.groups}
          getRow={library.getRow}
          pageVersion={library.pageVersion}
          ensureRange={ensureRange}
          yearPreviews={yearPreviews}
          libraryQuery={libraryQuery}
          onFoldersRelinked={handleFoldersRelinked}
          formatGroupKey={formatGroupKey}
          handleWheel={handleWheel}
          handleGroupCheckboxClick={handleGroupCheckboxClick}
          handleMarquee={handleMarquee}
          handleEmptyGridClick={handleEmptyGridClick}
          groupBy={groupBy}
          onDragStart={handleDragStart}
          setActiveView={setActiveView}
          onTileSizeCommit={handleGridTileSizeCommit}
          onGridZoomOutBeyond={handleGridZoomOutBeyond}
          onGridZoomInBeyond={handleGridZoomInBeyond}
          anchorTarget={library.anchorTarget}
          anchorProbeRef={anchorProbeRef}
          thumbVersion={thumbVersion}
          hoverPreviewsEnabled={hoverPreviewsEnabled}
          onHoverPreviewsChange={handleHoverPreviewsChange}
          deleteMode={deleteMode}
          onDeleteModeChange={handleDeleteModeChange}
          onTrashFiles={trashDuplicateFiles}
          aiSearchButtonEnabled={aiSearchButtonEnabled}
          onAiSearchButtonChange={handleAiSearchButtonChange}
          startFullscreen={startFullscreen}
          onStartFullscreenChange={handleStartFullscreenChange}
          unresolvedKey={unresolvedKey}
          libraryState={libraryState}
          discovering={scanning}
          librarySummaryHasData={librarySummaryHasData}
          runtimeMode={runtimeMode}
          driveOpened={driveOpened}
          onReconcile={handleReconcile}
          onCancelScan={handleCancelScan}
        />
        )}

        {/* Status bar - only rendered after a drive is selected */}
        {selectedDrive && (
          <div className="df-glass" style={{ padding: '7px 18px', display: 'flex', alignItems: 'center', gap: '14px', flexShrink: 0, flexWrap: 'wrap', rowGap: '6px', borderRadius: 0, borderLeft: 'none', borderRight: 'none', borderBottom: 'none' }}>
            <div style={{ fontSize: '9px', color: 'var(--app-fg-dim, #8a8a8f)', textTransform: 'uppercase', letterSpacing: '0.5px' }}><span style={{ color: 'var(--app-fg, #f2f2f0)', fontWeight: 700 }}>{drives.length}</span> drives</div>
            {/* While the library is still arriving these counts are unknown, not
                zero. Printing 0 made a loading gallery indistinguishable from an
                empty one - and from a diagnostic database with nothing in it. */}
            <div style={{ fontSize: '9px', color: 'var(--app-fg-dim, #8a8a8f)', textTransform: 'uppercase', letterSpacing: '0.5px' }}><span style={{ color: 'var(--app-fg, #f2f2f0)', fontWeight: 700 }}>{libraryState === 'ready' ? totalFiles.toLocaleString() + (scanning ? '+' : '') : '—'}</span> files</div>
            {isGalleryPage && (
            <div style={{ fontSize: '9px', color: 'var(--app-fg-dim, #8a8a8f)', textTransform: 'uppercase', letterSpacing: '0.5px' }}><span style={{ color: 'var(--app-fg, #f2f2f0)', fontWeight: 700 }}>{libraryState === 'ready' ? library.groups.length.toLocaleString() + (scanning ? '+' : '') : '—'}</span> groupings</div>
            )}
            <div style={{ fontSize: '9px', color: 'var(--app-fg-dim, #8a8a8f)', textTransform: 'uppercase', letterSpacing: '0.5px' }}><span style={{ color: '#e11d2e', fontWeight: 700 }}><Heart size={8} fill="#e11d2e" style={{ display: 'inline', verticalAlign: 'middle', marginRight: '3px' }} /> {libraryState === 'ready' ? favCount : '—'}</span> favourites{offlineFavCount > 0 && (
                <span title="Favourites on a drive that is not connected. They are kept and counted, not deleted."> ({offlineFavCount} offline)</span>
              )}</div>
            {selected.size > 0 && <div style={{ fontSize: '9px', color: '#e11d2e', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.5px' }}><Check size={8} style={{ display: 'inline', verticalAlign: 'middle', marginRight: '3px' }} /> {selected.size} selected</div>}
            {isGalleryPage && activeView === 'Grid' && <div style={{ fontSize: '9px', color: 'var(--app-fg-dim, #8a8a8f)', textTransform: 'uppercase', letterSpacing: '0.5px' }}>tile: <span style={{ color: 'var(--app-fg, #f2f2f0)', fontWeight: 700 }}>{tileSize}px</span></div>}
            {/* Driven by a queried flag, not a one-shot event, so a diagnostic
                session is always labelled even if the sample never loaded or
                the user navigated to a real drive. */}
            {runtimeMode?.safeMode && (
              <div
                title={`Diagnostic mode. Isolated data at ${runtimeMode.userDataPath}. Your real library is not loaded here.`}
                style={{
                  fontSize: '9px',
                  fontWeight: 700,
                  textTransform: 'uppercase',
                  letterSpacing: '0.5px',
                  color: 'var(--app-bg, #0a0a0c)',
                  background: '#f5c542',
                  borderRadius: '2px',
                  padding: '3px 10px',
                  whiteSpace: 'nowrap'
                }}
              >
                Diagnostic mode — isolated data
              </div>
            )}
            {!runtimeMode?.safeMode && runtimeMode && !runtimeMode.isDefaultUserData && (
              <div
                title={`Using a non-default data directory: ${runtimeMode.userDataPath}`}
                style={{
                  fontSize: '9px', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.5px',
                  color: 'var(--app-bg, #0a0a0c)', background: '#f5c542', borderRadius: '2px', padding: '3px 10px', whiteSpace: 'nowrap'
                }}
              >
                Alternate data directory
              </div>
            )}
            {/* Reconciliation is a deliberate action now. Opening a drive only
                reads the cached index. */}
            {scanning && isGalleryPage && (
              <div
                title="Still discovering files on this drive. Counts and ordering are a partial view and will change as more are found."
                style={{
                  fontSize: '9px', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.5px',
                  color: 'var(--app-bg, #0a0a0c)', background: '#f5c542', borderRadius: '2px',
                  padding: '3px 10px', whiteSpace: 'nowrap'
                }}
              >
                Incomplete — discovering
              </div>
            )}
            {selectedDrive && selectedDrive !== ALL_DRIVES && !scanning && isGalleryPage && (
              <button
                onClick={handleReconcile}
                title={`Re-check ${selectedDrive} for new, changed or removed files. This reads the drive and may take a while on a large library.`}
                style={{
                  display: 'flex', alignItems: 'center', gap: '6px',
                  fontSize: '9px', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.5px',
                  color: 'var(--app-fg-dim, #8a8a8f)', background: 'rgba(255,255,255,0.03)',
                  border: '1px solid rgba(255,255,255,0.08)', borderRadius: '2px',
                  padding: '3px 10px', cursor: 'pointer', whiteSpace: 'nowrap'
                }}
              >
                <RotateCcw size={10} /> Check for changes
              </button>
            )}
            {safeModeSample && (
              <div
                title={safeModeSample.folder}
                style={{
                  fontSize: '9px',
                  fontWeight: 700,
                  textTransform: 'uppercase',
                  letterSpacing: '0.5px',
                  color: 'var(--app-bg, #0a0a0c)',
                  background: '#f5c542',
                  borderRadius: '2px',
                  padding: '3px 10px',
                  whiteSpace: 'nowrap'
                }}
              >
                Diagnostic mode — sample folder, {safeModeSample.count} files
              </div>
            )}
            {updatesPending && (
              <button
                onClick={applyPendingUpdates}
                title="New or changed files were found. Click to apply them."
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px',
                  fontSize: '9px',
                  fontWeight: 700,
                  textTransform: 'uppercase',
                  letterSpacing: '0.5px',
                  color: 'var(--app-fg, #f2f2f0)',
                  background: 'rgba(225,29,46,0.12)',
                  border: '1px solid rgba(225,29,46,0.45)',
                  borderRadius: '2px',
                  padding: '3px 10px',
                  cursor: 'pointer'
                }}
              >
                <RotateCcw size={10} color="#e11d2e" /> Updates available — Refresh
              </button>
            )}
            <div style={{ marginLeft: 'auto' }}>
              {scanning ? (
                <ScanProgressDisplay scanning={scanning} scanCount={scanCount} />
              ) : (
                <div style={{ fontSize: '8px', color: '#e11d2e', background: 'rgba(225, 29, 46, 0.08)', border: '1px solid rgba(225, 29, 46, 0.2)', borderRadius: '2px', padding: '1px 6px', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.5px' }}>● index live</div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Magnetic glass navigation dock, floating above the status bar */}
      {selectedDrive && (
        <div className="gallery-chrome app-dock-anchor">
          <MagneticDock items={dockItems} />
        </div>
      )}

      {/* Floating AI search action button (offset bottom: 55px to float above status bar).
          isGalleryPage already excludes Settings and Map; !lightbox excludes the
          open-file viewer explicitly rather than relying on it being visually
          covered, and aiSearchButtonEnabled is the user's own Settings toggle. */}
      {selectedDrive && isGalleryPage && !lightbox && aiSearchButtonEnabled && (
        <button
          onClick={() => setShowAiOverlay(true)}
          className="gallery-chrome ai-fab"
          style={{
            position: 'fixed',
            bottom: '55px',
            right: '24px',
            width: '56px',
            height: '56px',
            borderRadius: '50%',
            background: 'var(--app-bg, #0a0a0c)',
            border: '1px solid #e11d2e',
            boxShadow: '0 0 16px rgba(225, 29, 46, 0.4)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            cursor: 'pointer',
            zIndex: 2000,
            animation: 'breathingPulse 4s ease-in-out 3',
            transition: 'transform 0.15s cubic-bezier(0.34, 1.56, 0.64, 1), box-shadow 0.15s'
          }}
          onMouseEnter={e => {
            e.currentTarget.style.transform = 'scale(1.08)'
            e.currentTarget.style.boxShadow = '0 0 24px rgba(225, 29, 46, 0.6)'
          }}
          onMouseLeave={e => {
            e.currentTarget.style.transform = 'scale(1)'
            e.currentTarget.style.boxShadow = '0 0 16px rgba(225, 29, 46, 0.4)'
          }}
          onMouseDown={e => {
            e.currentTarget.style.transform = 'scale(0.95)'
          }}
          onMouseUp={e => {
            e.currentTarget.style.transform = 'scale(1.08)'
          }}
          title="Ask AI Search Agent"
          aria-label="Ask AI Search Agent"
        >
          <svg width="28" height="28" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
            <circle cx="12" cy="12" r="10" stroke="#e11d2e" strokeWidth="1.5" strokeDasharray="3 3" />
            <circle cx="12" cy="12" r="5" stroke="var(--app-fg, #f2f2f0)" strokeWidth="1.5" />
            <path d="M12 2L12 7M12 17L12 22M2 12L7 12M17 12L22 12" stroke="#e11d2e" strokeWidth="1" strokeLinecap="round" />
          </svg>
        </button>
      )}

      {/* AI Search overlay modal */}
      {showAiOverlay && (
        <div
          onClick={() => setShowAiOverlay(false)}
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0,0,0,0.75)',
            backdropFilter: 'blur(10px)',
            zIndex: 2500,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            animation: 'fadeIn 0.25s cubic-bezier(0.22, 1, 0.36, 1)'
          }}
        >
          <div
            onClick={e => e.stopPropagation()}
            className="cred-glass"
            style={{
              width: '95%',
              maxWidth: '680px',
              height: '80vh',
              borderRadius: '4px', // CRED sharp corners
              border: '1px solid rgba(225, 29, 46, 0.25)',
              boxShadow: 'none',
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
              animation: 'slideInUp 0.3s cubic-bezier(0.34, 1.56, 0.64, 1)'
            }}
          >
            {/* Header */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '16px 20px', borderBottom: '1px solid rgba(255,255,255,0.04)', flexShrink: 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', fontSize: '10px', fontWeight: 700, color: '#e11d2e', textTransform: 'uppercase', letterSpacing: '1.5px' }}>
                <Sparkles size={12} style={{ marginRight: '6px' }} /> AI Search Agent
              </div>
              <button
                onClick={() => setShowAiOverlay(false)}
                style={{
                  background: 'transparent',
                  border: 'none',
                  color: 'var(--app-fg-dim, #8a8a8f)',
                  fontSize: '18px',
                  cursor: 'pointer',
                  transition: 'transform 0.15s cubic-bezier(0.34, 1.56, 0.64, 1), color 0.15s',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  padding: 0
                }}
                onMouseEnter={e => e.currentTarget.style.color = '#e11d2e'}
                onMouseLeave={e => e.currentTarget.style.color = 'var(--app-fg-dim, #8a8a8f)'}
                onMouseDown={e => e.currentTarget.style.transform = 'scale(0.85)'}
                onMouseUp={e => e.currentTarget.style.transform = 'scale(1)'}
              >
                <X size={16} />
              </button>
            </div>
            
            {/* Search Agent content */}
            <div style={{ flex: 1, minHeight: 0, padding: '20px', overflowY: 'auto' }}>
              <SearchAgent
                files={rowList.rows}
                favourites={favourites}
                onOpen={(f, list) => {
                  setShowAiOverlay(false)
                  handleTileOpen(f, list)
                }}
                onFav={handleFav}
                selectedPaths={selected}
                onSelect={handleSelect}
                onContextMenu={handleTileContextMenu}
              />
            </div>
          </div>
        </div>
      )}

      {/* Main Image Viewer */}
      {lightbox && (
        <MediaViewer
          file={lightbox.file}
          // Bounded neighbour window: the previous, current and next resident
          // rows. Enough for the viewer to preload one either side and to know
          // whether the arrows apply, without holding the whole library.
          list={
            lightbox.list
              ? lightbox.list
              : ([
                  library.getRow(lightbox.index - 1),
                  lightbox.file,
                  library.getRow(lightbox.index + 1)
                ].filter(Boolean) as ScannedFile[])
          }
          isFav={favourites.has(lightbox.file.path)}
          onFav={handleFav}
          onReveal={handleReveal}
          onClose={() => setLightbox(null)}
          onNext={() => void navigateLightbox(1)}
          onPrev={() => void navigateLightbox(-1)}
          onDelete={handleFileDeleted}
          rect={lightbox.rect}
        />
      )}

      {/* Custom Context Menu Overlay */}
      {contextMenu && (
        <div
          className="cred-glass"
          style={{
            position: 'fixed',
            top: `${contextMenu.y}px`,
            left: `${contextMenu.x}px`,
            zIndex: 9999,
            borderRadius: '4px', // CRED sharp corners
            padding: '5px 0',
            minWidth: '170px',
            boxShadow: 'none',
            animation: 'fadeIn 0.15s ease-out'
          }}
        >
          {activeNav !== 'trash' ? (
            <>
              <div
                onClick={(e) => handleTileOpen(contextMenu.file, contextMenu.currentList, e)}
                style={{ padding: '8px 16px', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '8px', fontSize: '10px', textTransform: 'uppercase', letterSpacing: '0.5px', fontWeight: 600 }}
                onMouseEnter={e => e.currentTarget.style.background = 'rgba(255,255,255,0.06)'}
                onMouseLeave={e => e.currentTarget.style.background = 'transparent'}
              >
                <ImageIcon size={12} color="var(--app-fg-dim, #8a8a8f)" /> Open in Viewer
              </div>
              <div
                onClick={() => handleFav(contextMenu.file)}
                style={{ padding: '8px 16px', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '8px', fontSize: '10px', textTransform: 'uppercase', letterSpacing: '0.5px', fontWeight: 600 }}
                onMouseEnter={e => e.currentTarget.style.background = 'rgba(255,255,255,0.06)'}
                onMouseLeave={e => e.currentTarget.style.background = 'transparent'}
              >
                <Heart size={12} color="#e11d2e" fill={favourites.has(contextMenu.file.path) ? '#e11d2e' : 'none'} /> {favourites.has(contextMenu.file.path) ? 'Unfavourite' : 'Favourite'}
              </div>
              {selectedDrive && (
                <div
                  // The selection when this tile is part of it, else this tile.
                  onClick={() => {
                    const f = contextMenu.file
                    const many = selected.has(f.path) && selected.size > 1 ? contextMenu.currentList.filter((r) => selected.has(r.path)) : []
                    setAddToCollection(many.length > 1 ? many : [f])
                  }}
                  style={{ padding: '8px 16px', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '8px', fontSize: '10px', textTransform: 'uppercase', letterSpacing: '0.5px', fontWeight: 600 }}
                  onMouseEnter={e => e.currentTarget.style.background = 'rgba(255,255,255,0.06)'}
                  onMouseLeave={e => e.currentTarget.style.background = 'transparent'}
                >
                  <Compass size={12} color="var(--app-fg-dim, #8a8a8f)" /> Add to collection…
                </div>
              )}
              {/* Never for a file whose drive is not connected: the path may be another drive's file now. */}
              {!contextMenu.file.offline && (
                <div
                  onClick={() => handleReveal(contextMenu.file)}
                  style={{ padding: '8px 16px', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '8px', fontSize: '10px', textTransform: 'uppercase', letterSpacing: '0.5px', fontWeight: 600 }}
                  onMouseEnter={e => e.currentTarget.style.background = 'rgba(255,255,255,0.06)'}
                  onMouseLeave={e => e.currentTarget.style.background = 'transparent'}
                >
                  <FolderOpen size={12} color="var(--app-fg-dim, #8a8a8f)" /> Show in Folder
                </div>
              )}
              <div
                onClick={() => navigator.clipboard.writeText(contextMenu.file.path)}
                style={{ padding: '8px 16px', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '8px', fontSize: '10px', textTransform: 'uppercase', letterSpacing: '0.5px', fontWeight: 600 }}
                onMouseEnter={e => e.currentTarget.style.background = 'rgba(255,255,255,0.06)'}
                onMouseLeave={e => e.currentTarget.style.background = 'transparent'}
              >
                <Copy size={12} color="var(--app-fg-dim, #8a8a8f)" /> Copy Path
              </div>
              <div style={{ height: '1px', background: 'rgba(255,255,255,0.06)', margin: '4px 0' }} />
              <div
                onClick={() => setFileToDelete(contextMenu.file)}
                style={{ padding: '8px 16px', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '8px', fontSize: '10px', textTransform: 'uppercase', letterSpacing: '0.5px', fontWeight: 700, color: '#e11d2e' }}
                onMouseEnter={e => e.currentTarget.style.background = 'rgba(255,255,255,0.06)'}
                onMouseLeave={e => e.currentTarget.style.background = 'transparent'}
              >
                <Trash2 size={12} color="#e11d2e" /> Move to Trash
              </div>
            </>
          ) : (
            <>
              <div
                onClick={() => handleRestore(contextMenu.file)}
                style={{ padding: '8px 16px', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '8px', fontSize: '10px', textTransform: 'uppercase', letterSpacing: '0.5px', fontWeight: 600 }}
                onMouseEnter={e => e.currentTarget.style.background = 'rgba(255,255,255,0.06)'}
                onMouseLeave={e => e.currentTarget.style.background = 'transparent'}
              >
                <RotateCcw size={12} color="var(--app-fg-dim, #8a8a8f)" /> Restore File
              </div>
              <div
                onClick={() => setFileToDeletePermanently(contextMenu.file)}
                style={{ padding: '8px 16px', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '8px', fontSize: '10px', textTransform: 'uppercase', letterSpacing: '0.5px', fontWeight: 700, color: '#e11d2e' }}
                onMouseEnter={e => e.currentTarget.style.background = 'rgba(255,255,255,0.06)'}
                onMouseLeave={e => e.currentTarget.style.background = 'transparent'}
              >
                <Trash2 size={12} color="#e11d2e" /> Delete Forever
              </div>
            </>
          )}
        </div>
      )}

      <UpdateNotice busy={!!transfer || !!lightbox} />
      <StartupSheets />
      <DropOverlay onDropPaths={handleDroppedPaths} />

      {/* Floating toast notification */}
      {addToCollection && selectedDrive && (
        <AddToCollectionDialog
          drive={selectedDrive}
          files={addToCollection}
          onClose={() => setAddToCollection(null)}
          onDone={(msg) => {
            setAddToCollection(null)
            setToastMsg(msg)
          }}
        />
      )}
      {toastMsg && (
        <div className="cred-glass" style={{ position: 'fixed', bottom: '80px', right: '24px', padding: '12px 20px', borderRadius: '4px', zIndex: 10000, display: 'flex', alignItems: 'center', gap: '8px', color: 'var(--app-fg, #f2f2f0)', border: '1px solid #e11d2e', fontSize: '11px', textTransform: 'uppercase', letterSpacing: '1.5px', fontWeight: 700 }}>
          <Sparkles size={12} color="#e11d2e" /> {toastMsg}
        </div>
      )}

      {/* Copy/move progress, then its outcome, from the main process's own events. */}
      {transfer && <TransferProgress key={transfer.id} job={transfer} onClose={closeTransfer} />}

      {/* Single File Soft Trash Confirm Modal */}
      {fileToDelete && (
        <div
          onClick={() => setFileToDelete(null)}
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0,0,0,0.75)',
            backdropFilter: 'blur(8px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 10000,
            animation: 'fadeIn 0.2s ease-out'
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="cred-glass"
            style={{
              padding: '24px 32px',
              borderRadius: '4px', // CRED sharp corners
              maxWidth: '400px',
              width: '90%',
              textAlign: 'center',
              display: 'flex',
              flexDirection: 'column',
              gap: '20px',
              boxShadow: 'none',
              animation: 'slideInUp 0.25s cubic-bezier(0.22, 1, 0.36, 1)'
            }}
          >
            <div style={{ fontSize: '14px', fontWeight: 700, color: '#ffffff', textTransform: 'uppercase', letterSpacing: '1px' }}>
              Move this file to Trash?
            </div>
            <div style={{ fontSize: '11px', color: 'var(--app-fg-dim, #8a8a8f)', lineHeight: 1.5 }}>
              The file "{fileToDelete.name}" will be moved to DiskFrame Trash, where you can restore it for 30 days.
            </div>
            <div style={{ display: 'flex', gap: '12px', justifyContent: 'center', marginTop: '8px' }}>
              <button
                onClick={() => setFileToDelete(null)}
                className="cred-button"
                style={{ flex: 1, justifyContent: 'center', padding: '10px' }}
              >
                Cancel
              </button>
              <button
                onClick={() => {
                  const f = fileToDelete
                  setFileToDelete(null)
                  void trashFiles([{ path: f.path, volumeId: f.volume_id }])
                }}
                className="cred-button"
                style={{
                  flex: 1,
                  justifyContent: 'center',
                  background: '#e11d2e',
                  borderColor: '#e11d2e',
                  color: '#ffffff',
                  padding: '10px'
                }}
              >
                Move to Trash
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Batch Files Soft Trash Confirm Modal */}
      {showBatchDeleteConfirm && (
        <div
          onClick={() => setShowBatchDeleteConfirm(false)}
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0,0,0,0.75)',
            backdropFilter: 'blur(8px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 10000,
            animation: 'fadeIn 0.2s ease-out'
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="cred-glass"
            style={{
              padding: '24px 32px',
              borderRadius: '4px', // CRED sharp corners
              maxWidth: '400px',
              width: '90%',
              textAlign: 'center',
              display: 'flex',
              flexDirection: 'column',
              gap: '20px',
              boxShadow: 'none',
              animation: 'slideInUp 0.25s cubic-bezier(0.22, 1, 0.36, 1)'
            }}
          >
            <div style={{ fontSize: '14px', fontWeight: 700, color: '#ffffff', textTransform: 'uppercase', letterSpacing: '1px' }}>
              Move selected files to Trash?
            </div>
            <div style={{ fontSize: '11px', color: 'var(--app-fg-dim, #8a8a8f)', lineHeight: 1.5 }}>
              Are you sure you want to move the {selected.size} selected files to Trash? You can restore them from Trash for 30 days.
            </div>
            <div style={{ display: 'flex', gap: '12px', justifyContent: 'center', marginTop: '8px' }}>
              <button
                onClick={() => setShowBatchDeleteConfirm(false)}
                className="cred-button"
                style={{ flex: 1, justifyContent: 'center', padding: '10px' }}
              >
                Cancel
              </button>
              <button
                onClick={() => {
                  setShowBatchDeleteConfirm(false)
                  void trashFiles(Array.from(selected, (path) => ({ path })))
                }}
                className="cred-button"
                style={{
                  flex: 1,
                  justifyContent: 'center',
                  background: '#e11d2e',
                  borderColor: '#e11d2e',
                  color: '#ffffff',
                  padding: '10px'
                }}
              >
                Move to Trash
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Single File Delete Forever Confirm Modal */}
      {fileToDeletePermanently && (
        <div
          onClick={() => setFileToDeletePermanently(null)}
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0,0,0,0.85)',
            backdropFilter: 'blur(12px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 10000,
            animation: 'fadeIn 0.2s ease-out'
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="cred-glass"
            style={{
              padding: '28px 36px',
              borderRadius: '4px', // CRED sharp corners
              maxWidth: '420px',
              width: '90%',
              textAlign: 'center',
              display: 'flex',
              flexDirection: 'column',
              gap: '20px',
              border: '1.5px solid #e11d2e',
              boxShadow: 'none',
              animation: 'slideInUp 0.25s cubic-bezier(0.22, 1, 0.36, 1)'
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px', fontSize: '16px', fontWeight: 700, color: '#e11d2e', textTransform: 'uppercase', letterSpacing: '1px' }}>
              <AlertTriangle size={18} /> {deleteMode === 'permanent' ? 'Permanent Deletion' : 'Delete from Trash'}
            </div>
            <div style={{ fontSize: '11px', color: 'var(--app-fg-dim, #8a8a8f)', lineHeight: 1.5 }}>
              {deleteMode === 'permanent'
                ? `"${fileToDeletePermanently.name}" will be deleted permanently. It will not go to the Recycle Bin and cannot be undone.`
                : `"${fileToDeletePermanently.name}" will be moved to the Windows Recycle Bin.`}
            </div>
            <div style={{ display: 'flex', gap: '12px', justifyContent: 'center', marginTop: '8px' }}>
              <button
                onClick={() => setFileToDeletePermanently(null)}
                className="cred-button"
                style={{ flex: 1, justifyContent: 'center', padding: '10px' }}
              >
                Cancel
              </button>
              <button
                onClick={async () => {
                  try {
                    const res = await window.api.deleteFilesPermanently([{ path: fileToDeletePermanently.path, volumeId: fileToDeletePermanently.volume_id }])
                    if (res?.failed?.length)
                      setToastMsg(
                        deleteMode === 'permanent'
                          ? `Could not delete "${fileToDeletePermanently.name}" - it is still in Trash (drive offline, or the file is in use)`
                          : `Could not delete "${fileToDeletePermanently.name}" - it is still in Trash (drive offline, or it has no Recycle Bin)`
                      )
                    refreshTrash()
                  } catch (err) {
                    console.error(err)
                  } finally {
                    setFileToDeletePermanently(null)
                  }
                }}
                className="cred-button"
                style={{
                  flex: 1,
                  justifyContent: 'center',
                  background: '#e11d2e',
                  borderColor: '#e11d2e',
                  color: 'var(--app-fg, #f2f2f0)',
                  padding: '10px'
                }}
              >
                {deleteMode === 'permanent' ? 'Delete Forever' : 'Move to Recycle Bin'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Empty Trash Confirm Modal */}
      {showEmptyTrashConfirm && (
        <div
          onClick={() => setShowEmptyTrashConfirm(false)}
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0,0,0,0.85)',
            backdropFilter: 'blur(12px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 10000,
            animation: 'fadeIn 0.2s ease-out'
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="cred-glass"
            style={{
              padding: '28px 36px',
              borderRadius: '4px', // CRED sharp corners
              maxWidth: '420px',
              width: '90%',
              textAlign: 'center',
              display: 'flex',
              flexDirection: 'column',
              gap: '20px',
              border: '1.5px solid #e11d2e',
              boxShadow: 'none',
              animation: 'slideInUp 0.25s cubic-bezier(0.22, 1, 0.36, 1)'
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px', fontSize: '16px', fontWeight: 700, color: '#e11d2e', textTransform: 'uppercase', letterSpacing: '1px' }}>
              <AlertTriangle size={18} /> Empty Trash Bin
            </div>
            <div style={{ fontSize: '11px', color: 'var(--app-fg-dim, #8a8a8f)', lineHeight: 1.5 }}>
              {deleteMode === 'permanent'
                ? `${trashCount === 1 ? 'The 1 item' : `All ${trashCount} items`} in Trash will be deleted permanently. Nothing goes to the Recycle Bin and this cannot be undone.`
                : `${trashCount === 1 ? 'The 1 item' : `All ${trashCount} items`} in Trash will be moved to the Windows Recycle Bin.`}
            </div>
            <div style={{ display: 'flex', gap: '12px', justifyContent: 'center', marginTop: '8px' }}>
              <button
                onClick={() => setShowEmptyTrashConfirm(false)}
                className="cred-button"
                style={{ flex: 1, justifyContent: 'center', padding: '10px' }}
              >
                Cancel
              </button>
              <button
                onClick={async () => {
                  try {
                    if (currentDriveRef.current) {
                      const res = await window.api.emptyTrash(currentDriveRef.current)
                      if (res?.left)
                        setToastMsg(
                          `${res.left} item${res.left > 1 ? 's' : ''} could not be ${deleteMode === 'permanent' ? 'deleted' : 'sent to the Recycle Bin'} and ${res.left > 1 ? 'are' : 'is'} still in Trash`
                        )
                    }
                    refreshTrash()
                  } catch (err) {
                    console.error(err)
                  } finally {
                    setShowEmptyTrashConfirm(false)
                  }
                }}
                className="cred-button"
                style={{
                  flex: 1,
                  justifyContent: 'center',
                  background: '#e11d2e',
                  borderColor: '#e11d2e',
                  color: 'var(--app-fg, #f2f2f0)',
                  padding: '10px'
                }}
              >
                Empty Trash
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}