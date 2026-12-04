import type { ReactNode } from 'react'
import { Loader2 } from 'lucide-react'

/**
 * A button's content while its action is in flight: a spinner and a running
 * label (`Sending…`, `Submitting…`) in place of the idle content. Pair the
 * button with `PENDING_BUTTON_CLASS` so the disabled busy button stays legible.
 */
export function PendingLabel({ pending, label, children }: { pending: boolean; label: string; children: ReactNode }) {
  if (!pending) return <>{children}</>
  return (
    <>
      <Loader2 aria-hidden className="size-3 animate-spin" />
      <span role="status">{label}</span>
    </>
  )
}

/** Keeps the busy (and therefore disabled) button at full opacity. */
export const PENDING_BUTTON_CLASS = 'aria-busy:disabled:opacity-100'
