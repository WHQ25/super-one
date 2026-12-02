import { Bell } from 'lucide-react'
import { cn } from '@superone/ui/lib/utils'

export function SidebarAttentionBadge({
  count,
  className,
  slot = 'environment-attention-count',
}: {
  count: number
  className?: string
  slot?: string
}) {
  if (count <= 0) return null
  return (
    <span
      data-slot={slot}
      className={cn(
        'inline-flex shrink-0 items-center gap-0.5 rounded-full bg-sidebar-foreground/10 px-1.5 py-0.5 text-[11px] font-medium leading-none text-sidebar-foreground/80 tabular-nums',
        className,
      )}
    >
      <Bell className="size-3 shrink-0" />
      <span>{count}</span>
    </span>
  )
}
