import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ChevronRight, Folder, FolderOpen, HardDrive, Loader2, RefreshCw } from 'lucide-react'
import { ALL_DRIVES_KEY, DOC_EXTS, PHOTO_EXTS, VIDEO_EXTS } from '../../../main/libraryQuery'
import { formatBytes, squarify, type DuNode, type Rect } from '../../../main/treemap'
import ScanRing from './ScanRing'
import './DiskUsage.css'

/**
 * Disk usage: a treemap of everything on the drive, by size, from the walk in
 * diskUsageWorker.ts. Folders are outlined boxes holding their contents; files
 * are filled by kind. Click a folder to go into it, double-click a file to
 * show it in Explorer. The list beside the map is the same folder as text.
 */

type View = NonNullable<Awaited<ReturnType<typeof window.api.diskUsageView>>>
type Kind = 'photo' | 'video' | 'doc' | 'other'

const KINDS = new Map<string, Kind>([
  ...[
    ...PHOTO_EXTS,
    '.gif',
    '.bmp',
    '.tif',
    '.tiff',
    '.dng',
    '.cr2',
    '.cr3',
    '.nef',
    '.arw',
    '.raf',
    '.orf',
    '.rw2'
  ].map((e) => [e, 'photo'] as [string, Kind]),
  ...VIDEO_EXTS.map((e) => [e, 'video'] as [string, Kind]),
  ...[...DOC_EXTS, '.md', '.rtf', '.odt', '.xls', '.ppt'].map((e) => [e, 'doc'] as [string, Kind])
])
function kindOf(n: DuNode): string {
  if (n.rest) return 'rest'
  if (n.kids) return 'folder'
  const i = n.name.lastIndexOf('.')
  return (i > 0 && KINDS.get(n.name.slice(i).toLowerCase())) || 'other'
}
const LEGEND: [string, string][] = [
  ['photo', 'Photos'],
  ['video', 'Videos'],
  ['doc', 'Documents'],
  ['other', 'Other files'],
  ['folder', 'Folders'],
  ['rest', 'Too small to show']
]

const HEADER = 18
const PAD = 3

interface Block extends Rect {
  node: DuNode
  /** Names below the viewed folder: one for its children, two for theirs. */
  sub: string[]
  framed: boolean
}

function ago(at: number): string {
  const m = Math.round((Date.now() - at) / 60000)
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`
}

/** Remounted for each drive, so a drive's page starts fresh. */
export default function DiskUsagePage({ drive }: { drive: string }): React.JSX.Element {
  return <DriveUsage key={drive} drive={drive} />
}

function DriveUsage({ drive }: { drive: string }): React.JSX.Element {
  const root = drive.slice(0, 2).toUpperCase()
  const [status, setStatus] = useState<'loading' | 'idle' | 'done' | 'error'>('loading')
  // A walk keeps running in the main process when this page closes; the page joins it on returning.
  const [running, setRunning] = useState(false)
  const [view, setView] = useState<View | null>(null)
  const [progress, setProgress] = useState({ files: 0, bytes: 0, dir: '', used: 0 })
  const [error, setError] = useState('')
  const [hover, setHover] = useState<{ b: Block; x: number; y: number } | null>(null)
  const mapRef = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ w: 0, h: 0 })

  // Set false when the page closes or the drive changes, so a walk finishing
  // later does not update a page that has moved on.
  const live = useRef({ on: true })
  // The folder on show, so a walk that finishes stays in it.
  const shownPath = useRef<string[]>([])

  // The folder at `path` of the last walk; its root if the folder has gone; idle if there was no walk.
  const open = useCallback(
    async (path: string[]) => {
      const me = live.current
      const v =
        (await window.api.diskUsageView(root, path)) ??
        (path.length ? await window.api.diskUsageView(root, []) : null)
      if (!me.on) return
      shownPath.current = v?.path ?? []
      setHover(null)
      setView(v)
      setStatus(v ? 'done' : 'idle')
    },
    [root]
  )

  // Starts a walk, or joins the one already running for this drive.
  const scan = useCallback(async () => {
    const me = live.current
    setRunning(true)
    setError('')
    const r = await window.api.diskUsageScan(root)
    if (!me.on) return
    setRunning(false)
    if (r.error) {
      setError(r.error)
      setStatus('error')
    } else await open(shownPath.current)
  }, [root, open])

  useEffect(() => {
    const me = { on: true }
    live.current = me
    const off = window.api.onDiskUsageProgress((p) => {
      if (p.drive === root) setProgress(p)
    })
    void (async () => {
      // A running walk first: that answers at once, while opening the saved walk can take a second or two.
      const s = await window.api.diskUsageState(root)
      if (!me.on) return
      if (s?.progress) setProgress(s.progress)
      if (s?.running) void scan()
      await open([])
    })()
    return () => {
      me.on = false
      off()
    }
  }, [root, open, scan])

  useLayoutEffect(() => {
    const el = mapRef.current
    if (!el) return
    const ro = new ResizeObserver(([e]) =>
      setSize({ w: e.contentRect.width, h: e.contentRect.height })
    )
    ro.observe(el)
    return () => ro.disconnect()
  }, [status])

  const blocks = useMemo(() => {
    const out: Block[] = []
    if (!view || !size.w || !size.h) return out
    // Folders with room are framed and hold their own contents, down to the
    // levels the view sent; smaller ones, or ones whose contents were not
    // sent, are one solid block. Parents come first, so children draw on top.
    const lay = (kids: DuNode[], box: Rect, sub: string[]): void => {
      for (const r of squarify(kids, box)) {
        if (r.w < 2 || r.h < 2) continue
        const n = r.item
        const path = [...sub, n.name]
        const framed = !!n.kids?.length && !n.rest && r.w > 48 && r.h > HEADER + 14
        out.push({ ...r, node: n, sub: path, framed })
        if (framed)
          lay(
            n.kids!,
            { x: r.x + PAD, y: r.y + HEADER, w: r.w - 2 * PAD - 2, h: r.h - HEADER - PAD - 2 },
            path
          )
      }
    }
    lay(view.node.kids ?? [], { x: 0, y: 0, w: size.w, h: size.h }, [])
    return out
  }, [view, size])

  const fullPath = (sub: string[]): string => [root, ...(view?.path ?? []), ...sub].join('\\')
  const goTo = (path: string[]): void => void open(path)

  // Click: into the folder under the pointer - the item itself, or the folder it sits in.
  const onClick = (b: Block): void => {
    if (!view) return
    const folder = b.node.kids && !b.node.rest ? b.sub : b.sub.slice(0, -1)
    if (folder.length) goTo([...view.path, ...folder])
  }
  const onDoubleClick = (b: Block): void => {
    if (!b.node.kids && !b.node.rest) window.api.revealFile(fullPath(b.sub))
  }

  // Backspace goes up a folder.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Backspace' || !view?.path.length) return
      if ((e.target as HTMLElement)?.closest('input, textarea, [contenteditable]')) return
      e.preventDefault()
      goTo(view.path.slice(0, -1))
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  if (drive === ALL_DRIVES_KEY) {
    return (
      <div className="du-page view-transition-enter">
        <div className="du-empty">
          <HardDrive size={44} aria-hidden="true" />
          <p>Disk usage looks at one drive at a time. Open a drive to see what fills it.</p>
        </div>
      </div>
    )
  }

  const pct = progress.used ? Math.min(99, Math.round((progress.bytes / progress.used) * 100)) : 0
  const used = view?.capacity != null && view.free != null ? view.capacity - view.free : 0
  const unread = used - (view?.total ?? 0)

  return (
    <div className="du-page view-transition-enter">
      <header className="du-head">
        <div>
          <h2 className="du-title">Disk usage</h2>
          <p className="du-sub">
            Everything on {root} by size. DiskFrame reads folder listings and file sizes only; it
            never opens or changes a file.
          </p>
        </div>
        <div className="du-actions">
          {running ? (
            <button className="df-button" onClick={() => void window.api.cancelDiskUsage(root)}>
              Cancel
            </button>
          ) : (
            status !== 'loading' && (
              <button
                className={status === 'done' ? 'df-button' : 'df-button df-button-primary'}
                onClick={() => void scan()}
              >
                <RefreshCw size={14} aria-hidden="true" />
                {status === 'done' ? 'Scan again' : `Scan ${root}`}
              </button>
            )
          )}
        </div>
      </header>

      {running && view && (
        <div className="du-progress" role="status">
          <div className="du-bar">
            <div style={{ width: `${pct}%` }} />
          </div>
          <span>
            <Loader2 size={13} className="du-spin" aria-hidden="true" />{' '}
            {progress.files.toLocaleString()} files · {formatBytes(progress.bytes)}
            {progress.used ? ` of ${formatBytes(progress.used)} used` : ''}
          </span>
          <span className="du-dir" title={progress.dir}>
            {progress.dir}
          </span>
        </div>
      )}

      {running && !view && (
        <ScanRing pct={progress.used ? pct : undefined} label={`Scanning ${root}`}>
          <span>
            {progress.files.toLocaleString()} files · {formatBytes(progress.bytes)}
            {progress.used ? ` of ${formatBytes(progress.used)} used` : ''}
          </span>
          <span className="scan-ring-path" title={progress.dir}>
            {progress.dir || 'Listing folders…'}
          </span>
        </ScanRing>
      )}

      {status === 'loading' && !running && <ScanRing label="Opening last scan" />}

      {status === 'error' && <p className="du-empty">The scan stopped: {error}</p>}

      {status === 'idle' && !running && (
        <div className="du-empty">
          <HardDrive size={44} aria-hidden="true" />
          <p>See which folders and files take up the space on {root}.</p>
          <p className="du-hint">
            Every folder on the drive is listed, so a system drive with millions of files takes a
            few minutes. The result is kept, and refreshed each time DiskFrame starts.
          </p>
        </div>
      )}

      {status === 'done' && view && (
        <>
          <nav className="du-crumbs" aria-label="Folder">
            {[root, ...view.path].map((name, i, all) => (
              <span key={i} className="du-crumb">
                {i > 0 && <ChevronRight size={13} aria-hidden="true" />}
                <button disabled={i === all.length - 1} onClick={() => goTo(view.path.slice(0, i))}>
                  {name}
                </button>
              </span>
            ))}
            <span className="du-folder-size">
              {formatBytes(view.node.size)} · {view.node.count.toLocaleString()} files
            </span>
            <button
              className="df-button du-reveal"
              onClick={() => window.api.revealFile(fullPath([]))}
            >
              <FolderOpen size={13} aria-hidden="true" /> Show in Explorer
            </button>
          </nav>

          <div className="du-body">
            <div
              ref={mapRef}
              className="du-map"
              aria-hidden="true"
              onMouseLeave={() => setHover(null)}
            >
              {blocks.map((b, i) => (
                <div
                  key={i}
                  className={`du-block du-${kindOf(b.node)}${b.framed ? ' du-frame' : ''}`}
                  style={{ left: b.x, top: b.y, width: b.w - 2, height: b.h - 2 }}
                  onClick={(e) => {
                    e.stopPropagation()
                    onClick(b)
                  }}
                  onDoubleClick={(e) => {
                    e.stopPropagation()
                    onDoubleClick(b)
                  }}
                  onMouseMove={(e) => {
                    e.stopPropagation()
                    setHover({ b, x: e.clientX, y: e.clientY })
                  }}
                >
                  {(b.framed ? b.w > 50 : b.w > 56 && b.h > 20) && (
                    <span className="du-label">
                      {b.node.rest ? 'Smaller items' : b.node.name}
                      {(b.framed || b.h > 34) && <em>{formatBytes(b.node.size)}</em>}
                    </span>
                  )}
                </div>
              ))}
            </div>

            <aside className="du-list" aria-label={`Largest in ${view.path.at(-1) ?? root}`}>
              {(view.node.kids ?? []).map((k, i) => {
                const folder = !!k.kids && !k.rest
                return (
                  <button
                    key={i}
                    className="du-row"
                    disabled={!!k.rest}
                    title={
                      folder ? `Open ${k.name}` : k.rest ? undefined : `Show ${k.name} in Explorer`
                    }
                    onClick={() =>
                      folder
                        ? goTo([...view.path, k.name])
                        : window.api.revealFile(fullPath([k.name]))
                    }
                  >
                    {folder ? (
                      <Folder size={12} className="du-row-icon" aria-hidden="true" />
                    ) : (
                      <span className={`du-swatch du-${kindOf(k)}`} aria-hidden="true" />
                    )}
                    <span className="du-row-name">
                      {k.rest ? `Smaller items · ${k.count.toLocaleString()} files` : k.name}
                    </span>
                    <span className="du-row-size">{formatBytes(k.size)}</span>
                    <span className="du-row-bar" aria-hidden="true">
                      <span
                        style={{
                          width: `${view.node.size ? (k.size / view.node.size) * 100 : 0}%`
                        }}
                      />
                    </span>
                  </button>
                )
              })}
            </aside>
          </div>

          <footer className="du-foot">
            <ul className="du-legend">
              {LEGEND.map(([k, label]) => (
                <li key={k}>
                  {k === 'folder' ? (
                    <Folder size={12} className="du-row-icon" aria-hidden="true" />
                  ) : (
                    <span className={`du-swatch du-${k}`} aria-hidden="true" />
                  )}
                  {label}
                </li>
              ))}
            </ul>
            <span>
              Scanned {ago(view.at)}: {formatBytes(view.total)} in {view.files.toLocaleString()}{' '}
              files
              {used > 0 && ` of ${formatBytes(used)} used`}
              {used > 0 &&
                unread > used * 0.01 &&
                `. ${formatBytes(unread)} is out of view: system files such as the page file and restore points`}
              {view.denied > 0 &&
                `${used > 0 && unread > used * 0.01 ? ', and' : '.'} ${view.denied.toLocaleString()} folders Windows keeps private`}
              .
            </span>
          </footer>
        </>
      )}

      {hover && (
        <div
          className="du-tip"
          role="tooltip"
          style={{
            left: Math.min(hover.x + 14, window.innerWidth - 260),
            top: Math.min(hover.y + 16, window.innerHeight - 90)
          }}
        >
          <strong>
            {hover.b.node.rest
              ? `Smaller items · ${hover.b.node.count.toLocaleString()} files`
              : hover.b.node.name}
          </strong>
          <span>
            {formatBytes(hover.b.node.size)}
            {view?.node.size
              ? ` · ${((hover.b.node.size / view.node.size) * 100).toFixed(1)}% of this folder`
              : ''}
          </span>
          {!!hover.b.node.kids && !hover.b.node.rest && (
            <span>{hover.b.node.count.toLocaleString()} files · click to open</span>
          )}
          {!hover.b.node.kids && !hover.b.node.rest && (
            <span>Double-click to show in Explorer</span>
          )}
        </div>
      )}
    </div>
  )
}
