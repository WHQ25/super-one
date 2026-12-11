import type { ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'
import { cn } from '@superone/ui/lib/utils'

export interface ComposerStatusAction { label: string; title?: string; busy?: boolean; onClick?: () => void }

/** One centered status line, with optional underlined actions, that replaces the composer. */
export function ComposerStatusBanner({ icon: Icon, iconClassName, children, actions = [] }: {
  icon: LucideIcon
  iconClassName?: string
  children: ReactNode
  actions?: ComposerStatusAction[]
}) {
  return (
    <div className="flex flex-wrap items-center justify-center gap-x-2 gap-y-0.5 px-4 py-3 text-center text-sm text-muted-foreground" role="status">
      <span className="flex min-w-0 max-w-full items-center gap-x-2">
        <Icon className={cn('size-3.5 shrink-0', iconClassName)} />
        <span className="min-w-0 break-words">{children}</span>
      </span>
      {actions.map((action) => (
        <button
          key={action.label}
          type="button"
          title={action.title}
          disabled={action.busy}
          onClick={action.onClick}
          className="text-foreground underline underline-offset-2 hover:opacity-80 disabled:opacity-50"
        >
          {action.label}
        </button>
      ))}
    </div>
  )
}
