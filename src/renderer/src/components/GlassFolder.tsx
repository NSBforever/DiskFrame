import React, { useId } from 'react'

export type GlassFolderBadge = 'done' | 'warn' | 'stopped' | null

/**
 * A translucent glass folder, drawn in SVG so it stays sharp at any scale and
 * needs no image files. The sheets behind the front pane are blurred through
 * it; the sheets showing above it are sharp, which is what reads as glass.
 *
 * `sheets` (0-3) is how full it looks. The transfer dialog sets it from real
 * counts only, so the destination fills as files actually arrive.
 */
export default function GlassFolder({
  sheets,
  accent = false,
  badge = null,
  className
}: {
  sheets: number
  /** A faint red light inside: the folder files are going to. */
  accent?: boolean
  badge?: GlassFolderBadge
  className?: string
}): React.JSX.Element {
  // useId gives ":r1:"; colons are not safe inside url(#...).
  const id = useId().replace(/:/g, '')
  const front = 'M8 42Q8 36 14 36H106Q112 36 112 42V80Q112 88 104 88H16Q8 88 8 80Z'
  const back =
    'M8 22Q8 14 16 14H42Q46 14 48.5 16.8L52 20.5H104Q112 20.5 112 28.5V80Q112 88 104 88H16Q8 88 8 80Z'
  const sheetEls = [0, 1, 2].map((k) => (
    <rect
      key={k}
      className={`gf-sheet${k < sheets ? '' : ' is-empty'}`}
      x={21 + k * 2}
      y={31 - k * 5}
      width={78 - k * 4}
      height={48}
      rx={2.5}
      fill={`rgba(255,255,255,${0.05 + k * 0.035})`}
      stroke={`rgba(255,255,255,${0.16 + k * 0.08})`}
      strokeWidth={0.6}
    />
  ))
  return (
    <svg
      className={`glass-folder${className ? ` ${className}` : ''}`}
      viewBox="0 0 120 100"
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <linearGradient id={`${id}b`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#fff" stopOpacity="0.09" />
          <stop offset="1" stopColor="#fff" stopOpacity="0.02" />
        </linearGradient>
        <linearGradient id={`${id}f`} x1="0" y1="0" x2="0.35" y2="1">
          <stop offset="0" stopColor="#fff" stopOpacity="0.13" />
          <stop offset="0.5" stopColor="#fff" stopOpacity="0.04" />
          <stop offset="1" stopColor="#fff" stopOpacity="0.015" />
        </linearGradient>
        <linearGradient id={`${id}h`} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#fff" stopOpacity="0" />
          <stop offset="0.35" stopColor="#fff" stopOpacity="0.6" />
          <stop offset="1" stopColor="#fff" stopOpacity="0" />
        </linearGradient>
        <radialGradient id={`${id}g`} cx="0.5" cy="1" r="0.75">
          <stop offset="0" stopColor="#e11d2e" stopOpacity="0.32" />
          <stop offset="1" stopColor="#e11d2e" stopOpacity="0" />
        </radialGradient>
        <linearGradient id={`${id}r`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#fff" stopOpacity="0.34" />
          <stop offset="0.5" stopColor="#fff" stopOpacity="0.1" />
          <stop offset="1" stopColor="#fff" stopOpacity="0.18" />
        </linearGradient>
        {/* Above the front pane: only there are the sheets seen sharp. */}
        <clipPath id={`${id}a`}>
          <rect x="0" y="0" width="120" height="36.5" />
        </clipPath>
        <clipPath id={`${id}c`}>
          <path d={front} />
        </clipPath>
        <filter id={`${id}x`} x="-10%" y="-10%" width="120%" height="120%">
          <feGaussianBlur stdDeviation="1.6" />
        </filter>
        <filter id={`${id}s`} x="-20%" y="-200%" width="140%" height="500%">
          <feGaussianBlur stdDeviation="3" />
        </filter>
      </defs>

      <ellipse
        cx="60"
        cy="93"
        rx="46"
        ry="3.5"
        fill="#000"
        opacity="0.55"
        filter={`url(#${id}s)`}
      />
      <path d={back} fill={`url(#${id}b)`} stroke="rgba(255,255,255,0.13)" strokeWidth="0.8" />
      <g clipPath={`url(#${id}a)`}>{sheetEls}</g>
      {/* The same sheets again, blurred, seen through the front pane. */}
      <g clipPath={`url(#${id}c)`}>
        <g filter={`url(#${id}x)`} opacity="0.75">
          {sheetEls}
        </g>
      </g>
      <path d={front} fill={`url(#${id}f)`} />
      {accent && <path className="gf-glow" d={front} fill={`url(#${id}g)`} />}
      {/* A soft reflection across the pane, and the lit top edge. */}
      <path d="M30 36H52L36 88H14Z" fill="#fff" opacity="0.05" clipPath={`url(#${id}c)`} />
      <path d={front} fill="none" stroke={`url(#${id}r)`} strokeWidth="0.9" />
      <path d="M14 36.6H106" stroke={`url(#${id}h)`} strokeWidth="1" />

      {badge && (
        <g className="gf-badge" transform="translate(101 79)">
          <circle
            r="9"
            fill={badge === 'done' ? '#e11d2e' : 'rgba(20,20,26,0.92)'}
            stroke={
              badge === 'done'
                ? 'rgba(255,255,255,0.35)'
                : badge === 'warn'
                  ? '#e11d2e'
                  : 'rgba(255,255,255,0.3)'
            }
            strokeWidth="1"
          />
          {badge === 'done' && (
            <path
              d="M-4 0.2L-1.2 3L4.2 -2.8"
              fill="none"
              stroke="#fff"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          )}
          {badge === 'warn' && (
            <path
              d="M0 -4.2V0.8M0 3.6V3.7"
              fill="none"
              stroke="#ff6b76"
              strokeWidth="1.8"
              strokeLinecap="round"
            />
          )}
          {badge === 'stopped' && (
            <rect x="-3" y="-3" width="6" height="6" rx="1" fill="rgba(255,255,255,0.75)" />
          )}
        </g>
      )}
    </svg>
  )
}
