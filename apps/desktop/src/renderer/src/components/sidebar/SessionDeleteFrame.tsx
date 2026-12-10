import type { ReactNode } from 'react'
import { Trash2 } from 'lucide-react'
import { cn } from '@superone/ui/lib/utils'
import type { SessionDeletePhase } from '@/lib/session-action-pending'

/** A delete is in flight or the row is collapsing: the title dims and the glyph shows the trash. */
export function isSessionDeleteBusy(phase: SessionDeletePhase | null): boolean {
  return phase === 'deleting' || phase === 'removing'
}

/**
 * Wraps a sidebar session row through a delete. Inert while the host works, so
 * clicks, the context menu and drag cannot reach a session that is going away;
 * collapses once the delete succeeds; shakes back when it fails. Without a
 * phase it adds no layout of its own.
 */
export function SessionDeleteFrame({ phase, children }: { phase: SessionDeletePhase | null; children: ReactNode }) {
  const busy = isSessionDeleteBusy(phase)
  return (
    <div
      inert={busy || undefined}
      data-delete-phase={phase ?? undefined}
      className={cn(
        phase && 'grid transition-[grid-template-rows,opacity] duration-200 ease-out',
        phase === 'removing' ? 'grid-rows-[0fr] opacity-0' : phase && 'grid-rows-[1fr]',
        phase === 'failed' && 'animate-session-delete-shake',
      )}
    >
      <div className={cn(phase && 'min-h-0 overflow-hidden')}>{children}</div>
    </div>
  )
}

/** The leading glyph while a delete is in flight. Red, except on the vivid selected fill. */
export function SessionDeletingGlyph({ label, className }: { label: string; className?: string }) {
  return (
    <Trash2
      aria-label={label}
      className={cn('animate-session-deleting text-destructive in-[.sidebar-selected]:text-sidebar-accent-foreground', className)}
    />
  )
}
