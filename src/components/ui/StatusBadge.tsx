import type { HealthState } from '../../../shared/health.ts'

/** The usual word for each state. The longer sentences live in components/health/text.ts. */
const WORD: Record<HealthState, string> = {
  up: 'Up',
  warning: 'Warning',
  down: 'Down',
  stale: 'Stale',
  checking: 'Checking',
  unmonitored: 'Not monitored',
}

export interface StatusBadgeProps {
  state: HealthState
  /** Words for the state, read by a screen reader. Defaults to the usual word: Up, Warning, Down, Stale, Checking, Not monitored. */
  label?: string
  /** Set when the same words are already written next to the mark, so they are not read twice. */
  decorative?: boolean
  /** The slow pulse, used only by the overall health indicator. */
  pulse?: boolean
  title?: string
  className?: string
  /** Width and height of the mark in pixels. */
  size?: number
}

/** Each state has a shape of its own, so it can be told apart without its colour:
 *  up a filled circle, warning a triangle, down a square, stale a broken ring, checking a ring
 *  with a dot, not monitored a dash. */
function Shape({ state }: { state: HealthState }) {
  switch (state) {
    case 'up':
      return <circle cx="6" cy="6" r="4" fill="currentColor" />
    case 'warning':
      return <path d="M6 1.7 10.9 10.2H1.1Z" fill="currentColor" stroke="currentColor" strokeLinejoin="round" />
    case 'down':
      return <rect x="1.8" y="1.8" width="8.4" height="8.4" rx="1.8" fill="currentColor" />
    case 'stale':
      return (
        <circle cx="6" cy="6" r="3.9" fill="none" stroke="currentColor" strokeWidth="1.7" strokeDasharray="2.6 1.9" />
      )
    case 'checking':
      return (
        <>
          <circle cx="6" cy="6" r="3.9" fill="none" stroke="currentColor" strokeWidth="1.5" />
          <circle cx="6" cy="6" r="1.4" fill="currentColor" />
        </>
      )
    default:
      return <path d="M2.6 6h6.8" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
  }
}

/**
 * The one place a state becomes a mark. Colour is never the only signal: the mark has a shape of its
 * own for every state, and it always carries the state in words for a screen reader, unless the words
 * are already written beside it.
 */
export function StatusBadge({ state, label, decorative, pulse, title, className, size = 10 }: StatusBadgeProps) {
  return (
    <span
      className={`dot${pulse ? ' pulse' : ''}${className ? ` ${className}` : ''}`}
      data-state={state}
      title={title}
      aria-hidden={decorative || undefined}
    >
      <svg width={size} height={size} viewBox="0 0 12 12" aria-hidden="true" focusable="false">
        <Shape state={state} />
      </svg>
      {!decorative && <span className="sr-only">{label ?? WORD[state]}</span>}
    </span>
  )
}

/** The mark with its word written beside it: the form used wherever there is room for text. */
export function StatusLabel({
  state,
  children,
  className,
  size,
}: {
  state: HealthState
  /** The words to show. Defaults to the usual word for the state. */
  children?: React.ReactNode
  className?: string
  size?: number
}) {
  return (
    <span className={`status-label${className ? ` ${className}` : ''}`} data-state={state}>
      <StatusBadge state={state} decorative size={size} />
      <span>{children ?? WORD[state]}</span>
    </span>
  )
}
