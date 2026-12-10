import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { Check, Copy, Loader2, Trash2 } from 'lucide-react'
import { Virtuoso } from 'react-virtuoso'
import { ALL_DRIVES_KEY } from '../../../main/libraryQuery'
import type { ScannedFile } from '../App'
import type { RenderTile } from './Events'
import './Duplicates.css'

/**
 * Duplicates: sets of byte-identical files on this drive (or across All
 * Drives), found by duplicatesWorker.ts. In each set one copy is kept (the
 * oldest, by default) and the others are marked; "Move to Trash" sends the
 * marked ones to DiskFrame Trash, where they can be restored for 30 days.
 * A set can never have every copy marked.
 */

const keyOf = (f: ScannedFile): string => `${f.volume_id ?? ''}|${f.path}`

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let v = bytes / 1024
  let i = 0
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i++
  }
  return `${v >= 100 ? Math.round(v) : v.toFixed(1)} ${units[i]}`
}

/** The copy kept by default: the oldest file, then the shortest path (usually the original's folder). */
function defaultKeeper(group: ScannedFile[]): ScannedFile {
  return [...group].sort(
    (a, b) =>
      (a.mtime ?? Infinity) - (b.mtime ?? Infinity) ||
      a.path.length - b.path.length ||
      a.path.localeCompare(b.path)
  )[0]
}

/** The folder, shortened to the drive and its last two folders: the part that tells copies apart. */
function folderOf(p: string): string {
  const parts = p.split('\\').slice(0, -1)
  if (parts.length <= 3) return parts.join('\\') + (parts.length === 1 ? '\\' : '')
  return [parts[0], '…', ...parts.slice(-2)].join('\\')
}

/** Results survive leaving the page; a new search, or Trash, replaces them. */
const lastResults = new Map<string, ScannedFile[][]>()

type Status = 'idle' | 'running' | 'done' | 'error'

/** Tiles shown per set until "Show all"; the hidden copies still count and are still marked. */
const SHOWN = 12

export default function DuplicatesPage({
  drive,
  renderTile,
  onTrash
}: {
  drive: string
  renderTile: RenderTile
  onTrash: (files: ScannedFile[]) => Promise<void>
}): React.JSX.Element {
  const cached = lastResults.get(drive)
  const [status, setStatus] = useState<Status>(cached ? 'done' : 'idle')
  const [groups, setGroups] = useState<ScannedFile[][]>(cached ?? [])
  const [marked, setMarked] = useState<Set<string>>(() => markExtras(cached ?? []))
  const [progress, setProgress] = useState({ done: 0, total: 0, bytes: 0 })
  const [error, setError] = useState('')
  const [trashing, setTrashing] = useState(false)
  // A set of thousands (a camera's identical test clips) shows its first tiles until opened.
  const [expanded, setExpanded] = useState<Set<string>>(new Set())

  const show = useCallback(
    (next: ScannedFile[][]) => {
      next.sort((a, b) => b[0].size * (b.length - 1) - a[0].size * (a.length - 1))
      lastResults.set(drive, next)
      setGroups(next)
      setMarked(markExtras(next))
    },
    [drive]
  )

  const find = useCallback(async () => {
    setStatus('running')
    setError('')
    setProgress({ done: 0, total: 0, bytes: 0 })
    const off = window.api.onDuplicatesProgress(setProgress)
    try {
      const r = await window.api.findDuplicates(drive)
      if (r.cancelled) setStatus(lastResults.has(drive) ? 'done' : 'idle')
      else if (r.error) {
        setError(r.error)
        setStatus('error')
      } else {
        show((r.groups ?? []) as ScannedFile[][])
        setStatus('done')
      }
    } finally {
      off()
    }
  }, [drive, show])

  // Leaving the page (or switching drive) stops a search in progress.
  useEffect(() => () => void window.api.cancelDuplicates(), [drive])

  const toggle = (f: ScannedFile, group: ScannedFile[]): void => {
    setMarked((prev) => {
      const next = new Set(prev)
      const k = keyOf(f)
      if (next.has(k)) next.delete(k)
      else if (group.filter((x) => !next.has(keyOf(x))).length > 1) next.add(k) // keep at least one
      return next
    })
  }

  const markedFiles = useMemo(
    () => groups.flat().filter((f) => marked.has(keyOf(f))),
    [groups, marked]
  )
  const markedBytes = markedFiles.reduce((n, f) => n + f.size, 0)

  const trashMarked = async (): Promise<void> => {
    setTrashing(true)
    try {
      await onTrash(markedFiles)
      const gone = new Set(markedFiles.map(keyOf))
      show(groups.map((g) => g.filter((f) => !gone.has(keyOf(f)))).filter((g) => g.length > 1))
    } finally {
      setTrashing(false)
    }
  }

  const pct = progress.total ? Math.round((progress.done / progress.total) * 100) : 0

  return (
    <div className="dup-page view-transition-enter">
      <header className="dup-head">
        <div>
          <h2 className="dup-title">Duplicates</h2>
          <p className="dup-sub">
            Byte-for-byte identical copies
            {drive === ALL_DRIVES_KEY ? ' across your drives' : ` on ${drive}`}, even under
            different names. Copies you remove go to DiskFrame Trash for 30 days.
          </p>
        </div>
        <div className="dup-actions">
          {status === 'running' ? (
            <button className="df-button" onClick={() => void window.api.cancelDuplicates()}>
              Cancel
            </button>
          ) : (
            <button
              className={status === 'done' ? 'df-button' : 'df-button df-button-primary'}
              onClick={() => void find()}
            >
              <Copy size={14} aria-hidden="true" />
              {status === 'done' ? 'Search again' : 'Find duplicates'}
            </button>
          )}
          {status === 'done' && markedFiles.length > 0 && (
            <button
              className="df-button df-button-primary"
              disabled={trashing}
              onClick={() => void trashMarked()}
            >
              <Trash2 size={14} aria-hidden="true" />
              Move {markedFiles.length.toLocaleString()}{' '}
              {markedFiles.length === 1 ? 'copy' : 'copies'} to Trash ({formatSize(markedBytes)})
            </button>
          )}
        </div>
      </header>

      {status === 'running' && (
        <div className="dup-progress" role="status">
          <div className="dup-bar">
            <div style={{ width: `${pct}%` }} />
          </div>
          <span>
            <Loader2 size={13} className="dup-spin" aria-hidden="true" /> Comparing{' '}
            {progress.done.toLocaleString()} of {progress.total.toLocaleString()} same-size files ·{' '}
            {formatSize(progress.bytes)} read
          </span>
        </div>
      )}

      {status === 'error' && <p className="dup-empty">The search stopped: {error}</p>}

      {status === 'idle' && (
        <div className="dup-empty">
          <Copy size={44} aria-hidden="true" />
          <p>Find files stored more than once, to free up space.</p>
          <p className="dup-hint">
            Only files that share a size are read, so most libraries take seconds. Drives that are
            not plugged in are skipped.
          </p>
        </div>
      )}

      {status === 'done' && groups.length === 0 && (
        <div className="dup-empty">
          <Check size={44} aria-hidden="true" />
          <p>No duplicates found.</p>
        </div>
      )}

      {status === 'done' && groups.length > 0 && (
        <>
          <p className="dup-summary">
            {groups.length.toLocaleString()} {groups.length === 1 ? 'set' : 'sets'} of duplicates ·{' '}
            {formatSize(groups.reduce((n, g) => n + g[0].size * (g.length - 1), 0))} can be freed.
            The oldest copy of each is kept; use Keep and Remove to change.
          </p>
          <Virtuoso
            className="dup-list"
            data={groups}
            computeItemKey={(_, g) => keyOf(g[0])}
            itemContent={(_, g) => (
              <section className="dup-group">
                <div className="dup-group-head">
                  {g.length} copies · {formatSize(g[0].size)} each
                </div>
                <div className="dup-items">
                  {(expanded.has(keyOf(g[0])) ? g : g.slice(0, SHOWN)).map((f) => {
                    const remove = marked.has(keyOf(f))
                    return (
                      <div key={keyOf(f)} className={`dup-item${remove ? ' is-marked' : ''}`}>
                        <div className="dup-tile">{renderTile(f, g, 150)}</div>
                        <div className="dup-path" title={f.path}>
                          {folderOf(f.path)}
                        </div>
                        <button
                          className={`dup-choice${remove ? ' is-marked' : ''}`}
                          aria-pressed={remove}
                          onClick={() => toggle(f, g)}
                        >
                          {remove ? (
                            <Trash2 size={12} aria-hidden="true" />
                          ) : (
                            <Check size={12} aria-hidden="true" />
                          )}
                          {remove ? 'Remove' : 'Keep'}
                        </button>
                      </div>
                    )
                  })}
                  {g.length > SHOWN && !expanded.has(keyOf(g[0])) && (
                    <button
                      className="df-button dup-more"
                      onClick={() => setExpanded((s) => new Set(s).add(keyOf(g[0])))}
                    >
                      Show all {g.length.toLocaleString()}
                    </button>
                  )}
                </div>
              </section>
            )}
          />
        </>
      )}
    </div>
  )
}

function markExtras(groups: ScannedFile[][]): Set<string> {
  const s = new Set<string>()
  for (const g of groups) {
    const keep = defaultKeeper(g)
    for (const f of g) if (f !== keep) s.add(keyOf(f))
  }
  return s
}
