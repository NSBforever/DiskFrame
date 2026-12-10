import React, { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { AlertTriangle } from 'lucide-react'
import GlassFolder, { type GlassFolderBadge } from './GlassFolder'
import {
  transferPhase,
  transferHeadline,
  percentDone,
  measuredSpeed,
  formatSpeed,
  folderName,
  failureReason,
  renamedNote,
  type TransferEvent,
  type TransferResult
} from '../../../main/transferProgress'
import './TransferProgress.css'

export interface TransferJob {
  id: number
  mode: 'copy' | 'move'
  total: number
  source: { name: string; path: string; folders: number }
  /** The folder the files go into. */
  dest: string
  /** performance.now() when the request was sent, for the measured speed. */
  startedAt: number
  result?: TransferResult
  error?: boolean
}

// Moving files take a gentle arc from one folder to the other.
const ARC = 'M6 58C56 24 144 24 194 58'

function TransferPath({
  moving,
  percent
}: {
  moving: boolean
  percent: number
}): React.JSX.Element {
  return (
    <svg className="xfer-path" viewBox="0 0 200 100" aria-hidden="true" focusable="false">
      <path
        d={ARC}
        fill="none"
        stroke="rgba(255,255,255,0.14)"
        strokeWidth="1"
        strokeDasharray="1.5 5"
        strokeLinecap="round"
      />
      {/* The lit part of the track is the real share of files done. */}
      <path
        className="xfer-path-lit"
        d={ARC}
        pathLength={100}
        fill="none"
        stroke="#e11d2e"
        strokeWidth="1.25"
        strokeLinecap="round"
        strokeDasharray={`${percent} 100`}
      />
      {moving &&
        [0, 1, 2].map((i) => (
          <g key={i} className="xp-file" opacity="0">
            <path d="M-5 -6.5H1.5L5 -3V6.5H-5Z" fill="rgba(240,240,244,0.9)" />
            <path d="M1.5 -6.5V-3H5" fill="none" stroke="rgba(0,0,0,0.3)" strokeWidth="0.8" />
            <rect x="-3" y="1" width="6" height="1.2" rx="0.6" fill="#e11d2e" opacity="0.8" />
            <animateMotion
              dur="2.4s"
              begin={`${i * 0.8}s`}
              repeatCount="indefinite"
              path={ARC}
              keyPoints="0;1"
              keyTimes="0;1"
              calcMode="spline"
              keySplines="0.45 0 0.55 1"
            />
            <animate
              attributeName="opacity"
              values="0;1;1;0"
              keyTimes="0;0.18;0.82;1"
              dur="2.4s"
              begin={`${i * 0.8}s`}
              repeatCount="indefinite"
            />
          </g>
        ))}
    </svg>
  )
}

/**
 * The copy/move progress dialog. Everything it shows comes from the main
 * process: per-file events while the transfer runs, then its final result.
 * It never moves ahead of them, so the bar can sit still during one long video
 * - the files travelling along the arc only say that work is under way.
 *
 * It subscribes to the progress events itself, so a transfer of thousands of
 * files re-renders this dialog, not the whole app, and at most once a frame.
 */
export default function TransferProgress({
  job,
  onClose
}: {
  job: TransferJob
  onClose: () => void
}): React.JSX.Element {
  const [snap, setSnap] = useState<{ ev: TransferEvent; doneAt: number } | null>(null)
  const [stopping, setStopping] = useState(false)
  const [pausing, setPausing] = useState(false)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const titleId = useId()
  const detailId = useId()

  useEffect(() => {
    let raf = 0
    let doneAt = 0
    let latest: TransferEvent | null = null
    const off = window.api.onFsIoProgress((d) => {
      if (!d.active) doneAt = performance.now()
      latest = d
      if (!raf)
        raf = requestAnimationFrame(() => {
          raf = 0
          if (latest) setSnap({ ev: latest, doneAt })
        })
    })
    return () => {
      off()
      cancelAnimationFrame(raf)
    }
  }, [])

  const ev = snap?.ev ?? null
  const phase = transferPhase({
    total: job.total,
    event: ev,
    result: job.result,
    error: !!job.error,
    stopping,
    pausing
  })
  const finished = !!job.result || !!job.error
  const r = job.result
  const completed = r ? job.total - r.cancelled : (ev?.completed ?? 0)
  const ok = r ? r.success.length : ev ? ev.completed - ev.failed : 0
  const failedSoFar = r ? job.total - r.success.length - r.cancelled : (ev?.failed ?? 0)
  // While running: files processed. Once finished: files that actually made it,
  // so a failed or stopped transfer never reads as 100%.
  const shown = finished ? ok : completed
  const percent = percentDone(shown, job.total)
  const { title, detail } = transferHeadline(phase, job.mode, job.total, r, ev?.completed ?? 0)
  const speed =
    !finished && ev && snap
      ? measuredSpeed(ev.bytesWritten, snap.doneAt - job.startedAt - ev.pausedMs)
      : null
  const moving = phase === 'transferring' || phase === 'stopping' || phase === 'pausing'
  const renamed = r ? (r.renamed ?? 0) : (ev?.renamed ?? 0)

  // Sheets come from real counts: the destination fills with what arrived,
  // and a move's source empties with what left.
  const share = job.total ? ok / job.total : 0
  const destSheets = ok > 0 ? Math.max(1, Math.ceil(share * 3)) : 0
  const sourceSheets = job.mode === 'move' ? 3 - Math.floor(share * 3) : 3
  const badge: GlassFolderBadge =
    phase === 'completed'
      ? 'done'
      : phase === 'partial' || phase === 'failed' || phase === 'interrupted'
        ? 'warn'
        : phase === 'cancelled'
          ? 'stopped'
          : null

  // Focus stays on the one button: Cancel while running, Done after.
  useEffect(() => {
    buttonRef.current?.focus()
  }, [finished])

  // Full success closes by itself, as Explorer's own dialog does; anything
  // else stays until the user has read it.
  useEffect(() => {
    if (phase !== 'completed' || renamed > 0) return
    const t = setTimeout(onClose, 1800)
    return () => clearTimeout(t)
  }, [phase, renamed, onClose])

  // Focus stays inside the dialog: Tab cycles its buttons and nothing else.
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    if (e.key === 'Tab') {
      e.preventDefault()
      const buttons = [
        ...e.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')
      ]
      if (buttons.length) {
        const i = buttons.indexOf(document.activeElement as HTMLButtonElement)
        buttons[(i + (e.shiftKey ? -1 : 1) + buttons.length) % buttons.length].focus()
      }
    }
    if (finished && e.key === 'Escape') onClose()
  }

  const failures = r?.failed ?? []
  // One reason for everything (a missing destination) is already the detail line.
  const showFailures =
    failures.length > 0 &&
    !(phase === 'failed' && failures.every((f) => f.error === failures[0].error))
  const destName = folderName(job.dest)
  const sourceName =
    job.source.folders > 1 ? `${job.source.name} · ${job.source.folders} folders` : job.source.name

  return createPortal(
    <div className="xfer-backdrop">
      <div
        className={`xfer is-${phase}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={detailId}
        onKeyDown={onKeyDown}
      >
        <header className="xfer-head">
          <h2 id={titleId} className="xfer-title" aria-live="polite">
            {title}
          </h2>
          <p id={detailId} className="xfer-detail">
            {detail}
          </p>
        </header>

        <div className="xfer-stage">
          <figure className="xfer-end">
            <GlassFolder sheets={sourceSheets} />
            <figcaption>
              <span className="xfer-end-label">From</span>
              <span className="xfer-end-name" title={job.source.path}>
                {sourceName}
              </span>
            </figcaption>
          </figure>
          <TransferPath moving={moving} percent={percent} />
          <figure className="xfer-end">
            <GlassFolder
              sheets={destSheets}
              accent={!finished || phase === 'completed'}
              badge={badge}
            />
            <figcaption>
              <span className="xfer-end-label">To</span>
              <span className="xfer-end-name" title={job.dest}>
                {destName}
              </span>
            </figcaption>
          </figure>
        </div>

        <div className="xfer-figures">
          <span className="xfer-pct">
            {percent}
            <span className="xfer-pct-sign">%</span>
          </span>
          <span className="xfer-count">
            {shown.toLocaleString()} of {job.total.toLocaleString()}{' '}
            {job.total === 1 ? 'file' : 'files'}{' '}
            {finished ? (job.mode === 'copy' ? 'copied' : 'moved') : 'completed'}
            {failedSoFar > 0 && (
              <span className="xfer-count-bad"> · {failedSoFar.toLocaleString()} failed</span>
            )}
            {renamed > 0 && <span> · {renamed.toLocaleString()} renamed</span>}
          </span>
        </div>
        <div
          className="xfer-bar"
          role="progressbar"
          aria-label={
            finished ? `Files ${job.mode === 'copy' ? 'copied' : 'moved'}` : 'Files completed'
          }
          aria-valuemin={0}
          aria-valuemax={job.total}
          aria-valuenow={shown}
          aria-valuetext={`${shown} of ${job.total} files`}
        >
          <div className="xfer-bar-fill" style={{ transform: `scaleX(${percent / 100})` }} />
        </div>
        {!finished && (
          <div className="xfer-meta">
            <span className="xfer-file" title={ev?.currentFile}>
              {ev?.currentFile ?? 'Starting…'}
            </span>
            {speed !== null && <span className="xfer-speed">{formatSpeed(speed)}</span>}
          </div>
        )}

        {finished && renamed > 0 && <p className="xfer-renamed">{renamedNote(renamed)}</p>}

        {showFailures && (
          <ul className="xfer-failures" aria-label="Files that failed">
            {failures.slice(0, 3).map((f) => (
              <li
                key={f.path}
                title={`${f.path}
${f.error}`}
              >
                <AlertTriangle size={13} aria-hidden="true" />
                <span className="xfer-failures-name">{folderName(f.path)}</span>
                <span className="xfer-failures-why">{failureReason(f.error)}</span>
              </li>
            ))}
            {failures.length > 3 && (
              <li className="xfer-failures-more">
                and {(failures.length - 3).toLocaleString()} more
              </li>
            )}
          </ul>
        )}

        <footer className="xfer-foot">
          <span className="xfer-note">
            {finished
              ? ''
              : stopping
                ? 'Stopping after this file…'
                : 'Pause and Cancel take effect after the current file.'}
          </span>
          {!finished && (
            <button
              type="button"
              className="df-button"
              disabled={stopping}
              aria-pressed={pausing}
              onClick={() => {
                const next = !pausing
                setPausing(next)
                void window.api.fsPauseTransfer(next)
              }}
            >
              {pausing ? 'Resume' : 'Pause'}
            </button>
          )}
          {finished ? (
            <button
              ref={buttonRef}
              type="button"
              className="df-button df-button-primary"
              onClick={onClose}
            >
              Done
            </button>
          ) : (
            <button
              ref={buttonRef}
              type="button"
              className="df-button"
              disabled={stopping}
              onClick={() => {
                setStopping(true)
                void window.api.fsCancelTransfer()
              }}
            >
              Cancel
            </button>
          )}
        </footer>
      </div>
    </div>,
    document.body
  )
}
