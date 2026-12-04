import type { ReactNode } from 'react'
import { Search } from 'lucide-react'
import { Button } from '@superone/ui/components/ui/button'
import { CommandShortcut } from '@superone/ui/components/ui/command'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@superone/ui/components/ui/tooltip'
import { cn } from '@superone/ui/lib/utils'

export const SIDEBAR_HEADER_BUTTON_CLASS =
  'border-sidebar-border bg-sidebar text-sidebar-foreground hover:bg-sidebar hover:border-sidebar-foreground/25 hover:text-sidebar-foreground'

export interface SidebarSearchHeaderProps {
  label: string
  ariaLabel?: string
  shortcutHint: string
  onSearchClick: () => void
  action?: ReactNode
  className?: string
}

export function SidebarSearchHeader({
  label,
  ariaLabel,
  shortcutHint,
  onSearchClick,
  action,
  className,
}: SidebarSearchHeaderProps) {
  return (
    <div className={cn('mb-1 flex items-center gap-1.5', className)}>
      <TooltipProvider delayDuration={300}>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-slot="sidebar-search-trigger"
              onClick={onSearchClick}
              aria-label={ariaLabel ?? label}
              className={cn('min-w-0 flex-1 justify-center gap-1.5', SIDEBAR_HEADER_BUTTON_CLASS)}
            >
              <Search className="size-3.5" />
              <span className="truncate">{label}</span>
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom">
            <span>{label}</span>{' '}
            <CommandShortcut>{shortcutHint}</CommandShortcut>
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
      {action}
    </div>
  )
}
