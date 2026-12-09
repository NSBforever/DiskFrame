import { useCallback, useEffect, useRef, useState } from 'react'
import { HardDrive, Usb } from 'lucide-react'
import { AllDrivesCard } from './AllDrives'
import { EjectDialog, EjectIcon } from './EjectDrive'
import { ejectedToast } from '../../../main/ejectPolicy'
import './DriveSelectGrid.css'

export interface Drive {
  id: string
  label: string
  letter: string
  type: 'internal' | 'external' | 'unknown'
  /** Physical medium, independent of how the drive is attached. */
  media: 'ssd' | 'hdd' | 'unknown'
  model: string | null
  totalBytes: number
  freeBytes: number
  /**
   * No volume identity could be read for this letter, and no backing volume was
   * found for it either. It is still listed - the app cannot tell whether it is
   * real - but its catalogue state is unknown, so the card must not claim one.
   */
  identityUnverified: boolean
  /** Records indexed for this drive's verified volume; undefined until known. */
  indexedCount: number | undefined
  /** Attached by USB/SD and not the system drive: the card offers Safe eject. */
  ejectable: boolean
}

interface DriveSelectGridProps {
  onSelectDrive: (drive: Drive) => void
  /** Opens All Drives (every indexed drive, or the chosen ones, as one library). */
  onSelectAll?: () => void
  drives?: any[]
}

// Usage-bar color anchors: flat green through 40%, interpolating to yellow at
// 60%, orange at 80%, flat red from 95%. Piecewise-linear in RGB space.
import { usageColor } from '../../../main/usageColor'

function mapRawDrive(d: any): Drive {
  const totalBytes = (d.total || 0) * 1024 * 1024 * 1024
  const freeBytes = (d.free || 0) * 1024 * 1024 * 1024
  const nameUpper = (d.name || '').toUpperCase().trim()
  const rawLabel = (d.label || d.volumeName || d.name || '').trim()

  // connectionType comes from the main process, which maps this volume to its
  // physical disk and checks the real bus (Get-PhysicalDisk .BusType) rather
  // than guessing from the drive letter or filesystem name.
  const driveType: Drive['type'] =
    d.connectionType === 'internal' || d.connectionType === 'external' ? d.connectionType : 'unknown'

  const cleanLetter = nameUpper.endsWith('\\') ? nameUpper.slice(0, -1) : nameUpper

  // Clean any existing trailing drive letter brackets e.g. "(C:)" or "(C:) (C:)"
  let baseName = rawLabel.endsWith('\\') ? rawLabel.slice(0, -1) : rawLabel
  baseName = baseName.replace(/(\s*\([A-Z]:\))+$/gi, '').trim()

  let displayLabel = ''
  if (!baseName || baseName === cleanLetter || baseName.length <= 3) {
    displayLabel = `Local Disk (${cleanLetter})`
  } else {
    displayLabel = `${baseName} (${cleanLetter})`
  }

  const media: Drive['media'] =
    d.mediaType === 'ssd' || d.mediaType === 'hdd' ? d.mediaType : 'unknown'

  return {
    id: d.name,
    label: displayLabel,
    letter: cleanLetter,
    type: driveType,
    media,
    model: typeof d.model === 'string' && d.model ? d.model : null,
    totalBytes,
    freeBytes,
    identityUnverified: d.identityUnverified === true,
    indexedCount: typeof d.indexedCount === 'number' ? d.indexedCount : undefined,
    ejectable: d.ejectable === true
  }
}

function formatBytes(bytes: number): string {
  if (!bytes) return '0 GB'
  const gb = bytes / 1024 ** 3
  if (gb > 1024) return (gb / 1024).toFixed(2) + ' TB'
  return gb.toFixed(1) + ' GB'
}

/**
 * The homescreen title, in frosted glass that catches the light under the
 * cursor. The pointer is read at most once a frame and written to CSS custom
 * properties on the heading itself, so moving the mouse never re-renders React
 * and nothing runs while the pointer is still (the slow drift is CSS). The
 * letter shapes are drawn by the mask in DriveSelectGrid.css, which spells the
 * same words: change both together.
 */
function GlassTitle(): React.JSX.Element {
  const ref = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    const el = ref.current
    if (!el) return undefined
    let frame = 0
    let x = 0
    let y = 0
    const paint = (): void => {
      frame = 0
      const r = el.getBoundingClientRect()
      if (!r.width || !r.height) return
      const fx = Math.min(1, Math.max(0, (x - r.left) / r.width))
      const fy = Math.min(1, Math.max(0, (y - r.top) / r.height))
      el.style.setProperty('--sx', `${(x - r.left).toFixed(1)}px`)
      el.style.setProperty('--sy', `${(y - r.top).toFixed(1)}px`)
      el.style.setProperty('--px', (fx * 2 - 1).toFixed(3))
      el.style.setProperty('--py', (fy * 2 - 1).toFixed(3))
      el.style.setProperty('--glow', '1')
    }
    const move = (e: PointerEvent): void => {
      x = e.clientX
      y = e.clientY
      if (!frame) frame = requestAnimationFrame(paint)
    }
    const leave = (): void => {
      if (frame) cancelAnimationFrame(frame)
      frame = 0
      // The light fades (CSS transition); the layers settle back to centre.
      el.style.setProperty('--glow', '0')
      el.style.setProperty('--px', '0')
      el.style.setProperty('--py', '0')
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerleave', leave)
    return () => {
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerleave', leave)
      if (frame) cancelAnimationFrame(frame)
    }
  }, [])
  return (
    <h1 ref={ref} className="glass-title">
      SELECT A DRIVE
      <span className="glass-material" aria-hidden>
        <i className="glass-field" />
        <i className="glass-flutes" />
        <i className="glass-band" />
        <i className="glass-spec" />
      </span>
    </h1>
  )
}

export default function DriveSelectGrid({ onSelectDrive, onSelectAll, drives: propDrives }: DriveSelectGridProps) {
  // Seeded from the list the app already holds (returning from a drive), then
  // kept current by every 'drives-updated'. Each entry carries its own indexed
  // count, so a card never says "Not indexed yet" while a separate count
  // request is still on its way - which is what every card briefly said before.
  const [drives, setDrives] = useState<Drive[]>(() => (propDrives ?? []).map(mapRawDrive))
  // "No drives" is only said once the main process has actually answered. The
  // old 2.5s timeout said it on every cold start, while enumeration was still
  // waiting on PowerShell.
  const [received, setReceived] = useState(() => (propDrives?.length ?? 0) > 0)
  // The card whose Eject was pressed, and the letter being ejected right now.
  const [ejectFor, setEjectFor] = useState<Drive | null>(null)
  const [ejectingLetter, setEjectingLetter] = useState<string | null>(null)
  const closeEject = useCallback(() => setEjectFor(null), [])
  // An ejected drive simply has no card, like any unplugged one; this says it went safely.
  const [toast, setToast] = useState<string | null>(null)
  const onEjected = useCallback((answer: { ok: boolean }) => setToast(ejectedToast(answer)), [])
  useEffect(() => {
    if (!toast) return undefined
    const t = setTimeout(() => setToast(null), 4000)
    return () => clearTimeout(t)
  }, [toast])
  const ejectBusy = useCallback(
    (busy: boolean) => setEjectingLetter(busy ? (ejectFor?.letter ?? null) : null),
    [ejectFor]
  )

  useEffect(() => {
    if (typeof window === 'undefined' || !window.api) return undefined
    const unbind = window.api.onDrivesUpdated((rawDrives) => {
      setDrives((rawDrives || []).map((d) => mapRawDrive(d)))
      setReceived(true)
    })
    window.api.getDrives()
    return () => {
      unbind()
    }
  }, [])

  if (received && drives.length === 0) {
    return (
      <div className="drive-empty-state">
        <div className="drive-empty-icon">🖴</div>
        <div className="drive-empty-title">SELECT A DRIVE TO SCAN AND EXPLORE</div>
        <div className="drive-empty-sub">Smart EXIF-based local photo organizer</div>
      </div>
    )
  }

  return (
    <div className="drive-grid-container">
      <div className="glass-title-wrap">
        <div style={{ fontSize: '11px', color: 'var(--app-fg-dim, #8a8a8f)', textTransform: 'uppercase', letterSpacing: '1px', fontWeight: 600 }}>
          {received ? 'Choose a storage volume to scan and organize media files' : 'Looking for drives…'}
        </div>
        <GlassTitle />
      </div>
      {/* The drives keep the exact place they had before All Drives moved: the
          page centres this block on the drive row alone, and All Drives hangs
          below it (drive-grid-below is out of flow), so it never pushes the
          drives up or down. */}
      <div className="drive-grid-anchor">
      <div className="drive-grid">
        {drives.map((drive) => {
          const usedPct = drive.totalBytes > 0 ? ((drive.totalBytes - drive.freeBytes) / drive.totalBytes) * 100 : 0
          // The icon always renders: an unknown connection still gets the
          // neutral drive glyph rather than a gap.
          const Icon = drive.type === 'external' ? Usb : HardDrive
          const badgeText = drive.type === 'unknown' ? 'Drive' : drive.type.toUpperCase()
          const mediaText = drive.media === 'unknown' ? null : drive.media.toUpperCase()
          const realCount = drive.indexedCount
          const ejecting = ejectingLetter === drive.letter
          return (
            // The Eject button sits beside the card, never inside it: a button
            // within a button is not reachable on its own from the keyboard.
            <div key={drive.id} className={`drive-card-wrap${ejecting ? ' is-ejecting' : ''}`}>
            <button
              className="drive-card"
              // Being ejected: nothing may open it meanwhile.
              disabled={ejecting}
              onClick={() => onSelectDrive(drive)}
              // A restrained highlight that follows the cursor inside the card.
              // Written to CSS custom properties so only the card's own
              // background paints - no React state, so moving the mouse never
              // re-renders the grid.
              onPointerMove={(e) => {
                const el = e.currentTarget
                const r = el.getBoundingClientRect()
                el.style.setProperty('--mx', `${((e.clientX - r.left) / r.width) * 100}%`)
                el.style.setProperty('--my', `${((e.clientY - r.top) / r.height) * 100}%`)
                el.style.setProperty('--glow', '1')
              }}
              onPointerLeave={(e) => {
                // Fully reset on leave, and on navigation, so no card is left lit.
                e.currentTarget.style.setProperty('--glow', '0')
              }}
              onBlur={(e) => e.currentTarget.style.setProperty('--glow', '0')}
            >
              <div className="drive-card-top">
                <Icon className="drive-icon" size={26} color={drive.type === 'unknown' ? '#6a6a78' : '#e5e5e5'} />
                <span className="drive-badge-row">
                  <span className={`drive-badge drive-badge-${drive.type}`}>{badgeText}</span>
                  {mediaText && <span className="drive-badge drive-badge-media">{mediaText}</span>}
                </span>
              </div>
              <div className="drive-name">
                {drive.label}
              </div>
              <div className="drive-space">
                {formatBytes(drive.totalBytes - drive.freeBytes)} used of {formatBytes(drive.totalBytes)} — {formatBytes(drive.freeBytes)} free
              </div>
              <div className="drive-progress">
                <div
                  className="drive-progress-fill"
                  style={{
                    width: `${usedPct}%`,
                    background: usageColor(usedPct)
                  }}
                />
              </div>
              <div className="drive-filecount">
                {ejecting
                  ? 'Ejecting…'
                  : drive.identityUnverified
                  ? // Its catalogue is looked up by the volume verified at this
                    // letter. With no verified volume there is no count to
                    // report, and "Not indexed yet" would be a claim the app
                    // cannot make.
                    'Drive could not be verified'
                  : realCount === undefined
                    ? <span className="drive-filecount-loading" />
                    : realCount > 0
                      ? `${realCount.toLocaleString()} files indexed`
                      : 'Not indexed yet'}
              </div>
            </button>
            {drive.ejectable && (
              <button
                type="button"
                className="drive-eject"
                data-tip="Safely eject drive"
                aria-label={`Safely eject ${drive.label}`}
                aria-busy={ejecting}
                // One eject at a time; the dialog says when another is running.
                disabled={ejectingLetter !== null}
                onClick={() => setEjectFor(drive)}
              >
                {ejecting ? <span className="eject-spin" aria-hidden /> : <EjectIcon size={15} />}
              </button>
            )}
            </div>
          )
        })}
      </div>
      {ejectFor && <EjectDialog letter={ejectFor.letter} label={ejectFor.label} onClose={closeEject} onBusy={ejectBusy} onEjected={onEjected} />}
      {toast && (
        <div className="cred-glass eject-toast" role="status">
          <EjectIcon size={13} /> {toast}
        </div>
      )}
        {onSelectAll && (
          <div className="drive-grid-below">
            <AllDrivesCard onOpen={onSelectAll} />
          </div>
        )}
      </div>
    </div>
  )
}
