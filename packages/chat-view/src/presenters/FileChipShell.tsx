import type { ComponentPropsWithRef, ReactNode } from 'react'
import { cn } from '@superone/ui/lib/utils'

interface FileChipShellProps extends Omit<ComponentPropsWithRef<'span'>, 'title' | 'className' | 'children'> {
  icon: ReactNode
  name: string
  title?: string
  /** Already formatted, e.g. `#L12-20`. */
  lineRange?: string
  /** Applied to the label so a caller can widen or clamp it. */
  className?: string
  /**
   * Use the parent's free width. The directory ellipsizes first and the filename
   * stays visible, so a wide row shows more of the path instead of a fixed budget.
   */
  fit?: boolean
}

/**
 * The visual shell every file chip shares — desktop tool rows, markdown links and the
 * WebView row alike. Only the icon and the click behaviour are platform-bound (the
 * desktop drags the file and opens a tab, the phone asks the native shell), so those
 * arrive as props and the chrome stays in one place.
 *
 * Remaining props land on the outer span, and `ref` forwards to it, so the desktop can
 * hand the chip to a Radix `asChild` trigger for its context menu.
 */
function FileChipLabel({ name, className, fit }: { name: string; className?: string; fit?: boolean }) {
  if (!fit) return <span className={cn('truncate', className)}>{name}</span>
  const slash = name.lastIndexOf('/')
  if (slash < 0) return <span className={cn('min-w-0 truncate', className)}>{name}</span>
  const dir = name.slice(0, slash)
  const base = name.slice(slash)
  return (
    <span className={cn('flex min-w-0 overflow-hidden', className)}>
      {dir ? <span data-file-chip-dir className="min-w-[1em] truncate">{dir}</span> : null}
      <span data-file-chip-base className="min-w-0 shrink-[0.01] truncate">{base}</span>
    </span>
  )
}

export function FileChipShell({ icon, name, title, lineRange, className, fit, ...rest }: FileChipShellProps) {
  return (
    <span
      role="button"
      title={title}
      {...rest}
      className={cn(
        'inline-flex min-w-0 cursor-pointer items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-foreground hover:bg-muted/80 transition-colors',
        fit && 'max-w-full shrink overflow-hidden',
      )}
    >
      {icon}
      <FileChipLabel name={name} className={className} fit={fit} />
      {lineRange && <span className="shrink-0 text-muted-foreground text-xs">{lineRange}</span>}
    </span>
  )
}
