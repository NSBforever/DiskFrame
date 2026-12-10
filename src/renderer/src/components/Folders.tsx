import { useEffect, useState } from 'react'
import { ChevronRight, Images } from 'lucide-react'
import { mediaUrl } from '../../../main/mediaUrl'
import { ALL_DRIVES_KEY, PHOTO_EXTS, type FolderChild } from '../../../main/libraryQuery'
import type { LibraryQuery } from '../hooks/useLibrary'
import './Folders.css'

/** "624 photos · 19 videos · 3 files" - only the parts that are not zero. */
function countsLine(c: FolderChild): string {
  const other = c.n - c.photos - c.videos
  const part = (n: number, one: string): string | null =>
    n ? `${n.toLocaleString()} ${one}${n === 1 ? '' : 's'}` : null
  return [part(c.photos, 'photo'), part(c.videos, 'video'), part(other, 'file')]
    .filter(Boolean)
    .join(' · ')
}

function coverUrl(c: FolderChild): string | null {
  if (c.cover_thumb) return mediaUrl(c.cover_thumb)
  const ext = c.cover.slice(c.cover.lastIndexOf('.')).toLowerCase()
  return PHOTO_EXTS.includes(ext) ? mediaUrl(c.cover, c.cover_volume) : null
}

/**
 * All Files as folders: one level at a time, each subfolder a card with its
 * newest picture as the cover. A folder with no subfolders opens straight
 * into the gallery, limited to that folder.
 */
export default function FoldersPage({
  query,
  folder,
  onBrowse,
  onShowFiles
}: {
  /** The gallery's query; its folder is replaced by `folder`. */
  query: LibraryQuery
  /** The folder shown, or null for the drive's root. */
  folder: string | null
  onBrowse: (folder: string | null) => void
  onShowFiles: (folder: string) => void
}): React.JSX.Element {
  const [entries, setEntries] = useState<FolderChild[] | null>(null)
  const allDrives = query.drive === ALL_DRIVES_KEY
  // All Drives starts above the drive letters; a drive starts at its root.
  const base = folder ?? (allDrives ? '' : `${query.drive}\\`)

  useEffect(() => {
    let live = true
    setEntries(null)
    window.api.libraryFolders({ ...query, folder }).then((rows) => {
      if (!live) return
      // Nothing left to browse: show the folder's files instead.
      if (folder && rows.every((r) => r.name === '')) onShowFiles(folder)
      else setEntries(rows)
    })
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-read only when what is shown changes
  }, [query.drive, query.nav, query.search, folder])

  const subfolders = entries?.filter((e) => e.name !== '') ?? []
  const loose = entries?.find((e) => e.name === '')
  const total = entries?.reduce((s, e) => s + e.n, 0) ?? 0
  // "C:\Pictures\Trip\" -> [C:, Pictures, Trip], each with the folder it opens
  // (null = the starting level).
  const segs = base.split('\\').filter(Boolean)
  const crumbs: { name: string; path: string | null }[] = [
    ...(allDrives ? [{ name: 'All Drives', path: null }] : []),
    ...segs.map((name, i) => ({
      name,
      path: !allDrives && i === 0 ? null : segs.slice(0, i + 1).join('\\') + '\\'
    }))
  ]

  return (
    <div className="fold-page view-transition-enter">
      <nav className="fold-crumbs" aria-label="Folder path">
        {crumbs.map((c, i) => (
          <span key={c.path ?? 'root'} className="fold-crumb">
            {i > 0 && <ChevronRight size={14} aria-hidden="true" />}
            <button
              type="button"
              disabled={i === crumbs.length - 1}
              onClick={() => onBrowse(c.path)}
            >
              {c.name}
            </button>
          </span>
        ))}
        {entries && total > 0 && base && (
          <button type="button" className="df-button fold-all" onClick={() => onShowFiles(base)}>
            <Images size={14} aria-hidden="true" /> Show all {total.toLocaleString()} here
          </button>
        )}
      </nav>

      {entries === null ? (
        <div className="fold-empty">Reading folders…</div>
      ) : entries.length === 0 ? (
        <div className="fold-empty">No files in this folder match.</div>
      ) : (
        <div className="fold-grid">
          {subfolders.map((c) => (
            <FolderCard key={c.name} entry={c} onOpen={() => onBrowse(`${base}${c.name}\\`)} />
          ))}
          {loose && subfolders.length > 0 && (
            <FolderCard
              entry={{ ...loose, name: 'Files in this folder' }}
              loose
              onOpen={() => onShowFiles(base)}
            />
          )}
        </div>
      )}
    </div>
  )
}

function FolderCard({
  entry,
  loose,
  onOpen
}: {
  entry: FolderChild
  loose?: boolean
  onOpen: () => void
}): React.JSX.Element {
  const [broken, setBroken] = useState(false)
  const src = broken ? null : coverUrl(entry)
  return (
    <button
      type="button"
      className={`fold-card${loose ? ' is-loose' : ''}`}
      onClick={onOpen}
      title={loose ? undefined : entry.name}
    >
      <span className="fold-shape" aria-hidden="true">
        <span className="fold-tab" />
        <span className="fold-body">
          {src && (
            <img src={src} alt="" loading="lazy" decoding="async" onError={() => setBroken(true)} />
          )}
        </span>
      </span>
      <span className="fold-name">{entry.name}</span>
      <span className="fold-count">{countsLine(entry)}</span>
    </button>
  )
}
