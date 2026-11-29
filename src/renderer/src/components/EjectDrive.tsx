import React, { useCallback, useEffect, useState } from 'react'
import { X } from 'lucide-react'
import { refusalMessage } from '../../../main/ejectPolicy'
import './Events.css'
import './Updates.css'

/** The eject symbol, drawn with the same 2px round strokes as the lucide icons beside it. */
export function EjectIcon({ size = 16 }: { size?: number }): React.JSX.Element {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M12 5 5 13.5h14z" />
      <path d="M5 18.5h14" />
    </svg>
  )
}

type Plan = Awaited<ReturnType<typeof window.api.ejectPlan>>
type Phase =
  | { kind: 'checking' }
  | { kind: 'confirm'; plan: Plan }
  | { kind: 'ejecting'; plan: Plan }
  | { kind: 'done'; letters: string[] }
  | { kind: 'vetoed'; message: string; hint: string }
  | { kind: 'refused'; message: string }

const STOPS: Record<string, string> = {
  scan: 'The scan of this drive will stop. Files it already found are kept.',
  check: 'The check for changes will stop, and run again when the drive is back.',
  playback: 'The video playing from this drive will stop.'
}

/**
 * Asks Windows which device this is, confirms with the user, then ejects it.
 * Success is only ever what Windows confirmed; a veto keeps the drive and says why.
 */
export function EjectDialog({
  letter,
  label,
  onClose,
  onBusy
}: {
  letter: string
  label: string
  onClose: () => void
  /** True while the eject runs, so the card shows it and nothing else starts one. */
  onBusy: (busy: boolean) => void
}): React.JSX.Element {
  const [phase, setPhase] = useState<Phase>({ kind: 'checking' })

  const eject = useCallback(
    async (plan: Plan) => {
      setPhase({ kind: 'ejecting', plan })
      onBusy(true)
      try {
        const r = await window.api.ejectDrive(letter)
        if (r.ok) setPhase({ kind: 'done', letters: r.letters.length ? r.letters : [letter] })
        else if (r.error === 'vetoed')
          setPhase({ kind: 'vetoed', message: r.message, hint: r.hint })
        else setPhase({ kind: 'refused', message: r.message })
      } catch {
        setPhase({ kind: 'refused', message: refusalMessage('failed') })
      } finally {
        onBusy(false)
      }
    },
    [letter, onBusy]
  )

  /** Resolves the device again (it may have changed); `thenEject` skips the question after a veto. */
  const check = useCallback(
    async (thenEject: boolean) => {
      setPhase({ kind: 'checking' })
      try {
        const p = await window.api.ejectPlan(letter)
        if (!p.ok) setPhase({ kind: 'refused', message: p.message })
        else if (thenEject && !p.blocking) void eject(p)
        else setPhase({ kind: 'confirm', plan: p })
      } catch {
        setPhase({ kind: 'refused', message: refusalMessage('failed') })
      }
    },
    [letter, eject]
  )

  useEffect(() => {
    void check(false)
  }, [check])

  const busy = phase.kind === 'ejecting'
  useEffect(() => {
    const k = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || busy) return
      e.preventDefault()
      e.stopPropagation()
      onClose()
    }
    window.addEventListener('keydown', k, true)
    return () => window.removeEventListener('keydown', k, true)
  }, [busy, onClose])

  const title =
    phase.kind === 'done'
      ? 'Drive safely ejected'
      : phase.kind === 'vetoed'
        ? `${label} is still in use`
        : phase.kind === 'refused'
          ? `Can’t eject ${label}`
          : `Eject ${label}?`
  const plan = phase.kind === 'confirm' || phase.kind === 'ejecting' ? phase.plan : null
  const others = plan ? plan.letters.filter((l) => l !== letter) : []

  return (
    <div
      className="ev-modal-back"
      onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}
    >
      <div
        className="ev-modal ev-modal-small glass-panel eject-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="eject-title"
      >
        <div className="ev-modal-head">
          <div>
            <h2 id="eject-title">{title}</h2>
            {plan?.deviceName && <p className="ev-dim">{plan.deviceName}</p>}
          </div>
          <button
            type="button"
            className="ev-icon-btn"
            aria-label="Close"
            disabled={busy}
            onClick={onClose}
          >
            <X size={16} />
          </button>
        </div>
        <div className="ev-modal-body eject-body" role="status" aria-live="polite">
          {phase.kind === 'checking' && (
            <p className="eject-line">
              <span className="eject-spin" aria-hidden /> Asking Windows about {letter}…
            </p>
          )}
          {phase.kind === 'confirm' && (
            <>
              <p>Windows will stop the drive so it can be unplugged safely.</p>
              {others.length > 0 && (
                <p className="eject-warn">
                  {others.join(', ')} {others.length === 1 ? 'is' : 'are'} on the same device and
                  will be ejected too.
                </p>
              )}
              {phase.plan.blocking && (
                <p className="eject-warn">{refusalMessage(phase.plan.blocking)}</p>
              )}
              {phase.plan.stops.map(
                (s) =>
                  STOPS[s] && (
                    <p key={s} className="ev-dim">
                      {STOPS[s]}
                    </p>
                  )
              )}
              <p className="ev-dim">
                Your library, favourites and decisions are kept. Its files show as not connected
                until you plug it back in.
              </p>
            </>
          )}
          {phase.kind === 'ejecting' && (
            <>
              <p className="eject-line">
                <span className="eject-spin" aria-hidden /> Closing DiskFrame’s files on{' '}
                {phase.plan.letters.join(', ') || letter}, then asking Windows to eject…
              </p>
              <p className="ev-dim">
                Right after a scan or a video, Windows can take up to 20 seconds to let go.
              </p>
            </>
          )}
          {phase.kind === 'done' && <p>You can unplug {label} now.</p>}
          {phase.kind === 'vetoed' && (
            <>
              <p>Windows kept the drive connected. {phase.message}</p>
              <p className="ev-dim">{phase.hint}</p>
            </>
          )}
          {phase.kind === 'refused' && <p>{phase.message}</p>}
        </div>
        <div className="ev-modal-foot">
          {phase.kind === 'done' ? (
            <button
              type="button"
              className="df-button df-button-primary"
              autoFocus
              onClick={onClose}
            >
              Done
            </button>
          ) : phase.kind === 'vetoed' ? (
            <>
              <button type="button" className="df-button" onClick={onClose}>
                Close
              </button>
              <button
                type="button"
                className="df-button df-button-primary"
                autoFocus
                onClick={() => void check(true)}
              >
                Try again
              </button>
            </>
          ) : phase.kind === 'refused' ? (
            <button type="button" className="df-button" autoFocus onClick={onClose}>
              Close
            </button>
          ) : (
            <>
              {/* Cancel has the focus: Enter alone never ejects. */}
              <button
                type="button"
                className="df-button"
                autoFocus
                disabled={busy}
                onClick={onClose}
              >
                Cancel
              </button>
              <button
                type="button"
                className="df-button df-button-primary"
                disabled={phase.kind !== 'confirm' || !!phase.plan.blocking}
                onClick={() => phase.kind === 'confirm' && void eject(phase.plan)}
              >
                {busy ? 'Ejecting…' : 'Proceed'}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
