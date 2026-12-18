import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Check, Copy, Loader2, Trash2 } from 'lucide-react'
import { Virtuoso } from 'react-virtuoso'
import { ALL_DRIVES_KEY } from '../../../main/libraryQuery'
import { formatBytes as formatSize } from '../../../main/treemap'
import type { ScannedFile } from '../App'
import type { RenderTile } from './Events'
import ScanRing from './ScanRing'
import './Duplicates.css'

/**
 * Duplicates: sets of byte-identical files on this drive (or across All
 * Drives), found by duplicatesWorker.ts. In each set one copy is kept (the
 * oldest, by default) and the others are marked; "Move to Trash" sends the
 * marked ones to DiskFrame Trash, where they can be restored for 30 days.
 * A set can never have every copy marked. Copies inside an installed app or a
 * code project (file.needed, from the main process) are kept unless the user
 * marks them: the program looks for them at that path.
 */

const keyOf = (f: ScannedFile): string => `${f.volume_id ?? ''}|${f.path}`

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

type Status = 'loading' | 'idle' | 'done' | 'error'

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
  // Results live in the main process (saved across restarts); a search keeps
  // running there when this page closes, and the page joins it on returning.
  const [status, setStatus] = useState<Status>('loading')
  const [running, setRunning] = useState(false)
  const [groups, setGroups] = useState<ScannedFile[][]>([])
  const [marked, setMarked] = useState<Set<string>>(new Set())
  const [progress, setProgress] = useState({ done: 0, total: 0, bytes: 0 })
  const [error, setError] = useState('')
  const [trashing, setTrashing] = useState(false)
  // A set of thousands (a camera's identical test clips) shows its first tiles until opened.
  const [expanded, setExpanded] = useState<Set<string>>(new Set())

  const show = useCallback((next: ScannedFile[][]) => {
    next.sort((a, b) => b[0].size * (b.length - 1) - a[0].size * (a.length - 1))
    setGroups(next)
    setMarked(markExtras(next))
  }, [])

  // Set false when the page closes or the drive changes, so a search finishing
  // later does not update a page that has moved on.
  const live = useRef({ drive, on: true })

  // Starts a search, or joins the one already running for this drive.
  const find = useCallback(async () => {
    const me = live.current
    setRunning(true)
    setError('')
    const r = await window.api.findDuplicates(drive)
    if (!me.on) return
    setRunning(false)
    if (r.cancelled) setStatus((s) => (s === 'done' ? 'done' : 'idle'))
    else if (r.error) {
      setError(r.error)
      setStatus('error')
    } else {
      show((r.groups ?? []) as ScannedFile[][])
      setStatus('done')
    }
  }, [drive, show])

  useEffect(() => {
    const me = { drive, on: true }
    live.current = me
    setStatus('loading')
    setRunning(false)
    setGroups([])
    setProgress({ done: 0, total: 0, bytes: 0 })
    const off = window.api.onDuplicatesProgress((p) => {
      if (p.drive === drive) setProgress(p)
    })
    void window.api.duplicatesState(drive).then((s) => {
      if (!me.on) return
      if (s?.groups) show(s.groups as ScannedFile[][])
      setStatus(s?.groups ? 'done' : 'idle')
      if (s?.progress) setProgress(s.progress)
      if (s?.running) void find()
    })
    return () => {
      me.on = false
      off()
    }
  }, [drive, find, show])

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

  const trash = async (files: ScannedFile[]): Promise<void> => {
    setTrashing(true)
    try {
      await onTrash(files)
      const gone = new Set(files.map(keyOf))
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
          {running ? (
            <button className="df-button" onClick={() => void window.api.cancelDuplicates(drive)}>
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
              onClick={() => void trash(markedFiles)}
            >
              <Trash2 size={14} aria-hidden="true" />
              Move {markedFiles.length.toLocaleString()}{' '}
              {markedFiles.length === 1 ? 'copy' : 'copies'} to Trash ({formatSize(markedBytes)})
            </button>
          )}
        </div>
      </header>

      {running && status !== 'done' && (
        <ScanRing pct={progress.total ? pct : undefined} label="Comparing files">
          <span>
            {progress.done.toLocaleString()} of {progress.total.toLocaleString()} same-size files ·{' '}
            {formatSize(progress.bytes)} read
          </span>
        </ScanRing>
      )}

      {running && status === 'done' && (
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

      {status === 'idle' && !running && (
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
            {formatSize(markedBytes)} marked to free. The oldest copy of each is kept, and so is
            every copy inside an installed app or a code project, which needs it where it is. Use
            Keep and Remove to change, then move one set or all of them to Trash.
          </p>
          <Virtuoso
            className="dup-list"
            data={groups}
            computeItemKey={(_, g) => keyOf(g[0])}
            itemContent={(_, g) => {
              const inSet = g.filter((f) => marked.has(keyOf(f)))
              return (
                <section className="dup-group">
                  <div className="dup-group-head">
                    <span>
                      {g.length} copies · {formatSize(g[0].size)} each
                      {g.every((f) => f.needed) && ' · all inside apps or projects'}
                    </span>
                    {inSet.length > 0 && (
                      <button
                        className="dup-set-trash"
                        disabled={trashing}
                        onClick={() => void trash(inSet)}
                      >
                        <Trash2 size={12} aria-hidden="true" />
                        Move {inSet.length === 1 ? 'this copy' : `${inSet.length} copies`} to Trash
                        ({formatSize(inSet.reduce((n, f) => n + f.size, 0))})
                      </button>
                    )}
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
                          {f.needed && (
                            <div
                              className="dup-needed"
                              title={`${f.needed}: it may stop working if this copy is removed.`}
                            >
                              {f.needed}
                            </div>
                          )}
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
              )
            }}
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
    for (const f of g) if (f !== keep && !f.needed) s.add(keyOf(f))
  }
  return s
}
