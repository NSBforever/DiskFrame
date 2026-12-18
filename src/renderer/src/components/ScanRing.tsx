import React from 'react'
import './ScanRing.css'

const TICKS = 72

/**
 * A ring of ticks for a scan in progress: the share done lit in the accent,
 * the percentage in the middle. Without `pct` (not known yet) a short lit arc
 * goes round instead.
 */
export default function ScanRing({
  pct,
  label,
  children
}: {
  pct?: number
  label: string
  children?: React.ReactNode
}): React.JSX.Element {
  const known = pct != null
  const lit = known ? Math.round((Math.min(100, Math.max(0, pct)) / 100) * TICKS) : 0
  return (
    <div className="scan-ring" role="status" aria-live="polite">
      <div className="scan-ring-dial">
        <svg
          viewBox="0 0 200 200"
          className={known ? undefined : 'scan-ring-spin'}
          aria-hidden="true"
        >
          {Array.from({ length: TICKS }, (_, i) => {
            // Without a percentage: the last 16 ticks lit, brightest at the head.
            const on = known ? i < lit : i >= TICKS - 16
            return (
              <line
                key={i}
                x1="100"
                y1="8"
                x2="100"
                y2="30"
                transform={`rotate(${(i * 360) / TICKS} 100 100)`}
                className={on ? 'scan-ring-on' : 'scan-ring-off'}
                style={on && !known ? { opacity: (i - (TICKS - 16) + 1) / 16 } : undefined}
              />
            )
          })}
        </svg>
        <div className="scan-ring-center">
          {known && <strong>{Math.round(pct)}%</strong>}
          <span>{label}</span>
        </div>
      </div>
      {children && <div className="scan-ring-detail">{children}</div>}
    </div>
  )
}
