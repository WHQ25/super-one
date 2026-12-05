import { useTranslation } from 'react-i18next'
import { cn } from '@superone/ui/lib/utils'
import { useFullscreen } from '@/hooks/useFullscreen'
import { useMaximized } from '@/hooks/useMaximized'

interface WindowsCaptionControlsProps {
  showDivider?: boolean
  className?: string
}

export function WindowsCaptionControls({ showDivider = false, className }: WindowsCaptionControlsProps): React.JSX.Element | null {
  const { t } = useTranslation()
  const isMaximized = useMaximized()
  const isFullscreen = useFullscreen()
  if (window.app?.platform !== 'win32') return null
  const isExpanded = isMaximized || isFullscreen
  const maximizeLabel = isExpanded ? t('tooltips.restoreWindow') : t('tooltips.maximizeWindow')

  return (
    <div
      data-windows-caption-controls=""
      className={cn('flex shrink-0 items-center gap-0.5', className)}
      style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
    >
      {showDivider && <span className="mx-1 h-3.5 w-px shrink-0 bg-border" aria-hidden="true" />}
      <button
        type="button"
        aria-label={t('tooltips.minimizeWindow')}
        title={t('tooltips.minimizeWindow')}
        onClick={() => void window.app.minimizeWindow?.()}
        className="flex h-6 w-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
      >
        <svg className="size-3" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.2">
          <line x1="2" y1="6" x2="10" y2="6" />
        </svg>
      </button>
      <button
        type="button"
        aria-label={maximizeLabel}
        title={maximizeLabel}
        onClick={() => void window.app.toggleMaximizeWindow?.()}
        className="flex h-6 w-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
      >
        {isExpanded ? (
          <svg className="size-3" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.15">
            <rect x="2.2" y="3.8" width="6" height="6" rx="1" />
            <path d="M4.2 3.8V3a1 1 0 0 1 1-1h3.8a1 1 0 0 1 1 1v3.8a1 1 0 0 1-1 1h-.8" />
          </svg>
        ) : (
          <svg className="size-3" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.15">
            <rect x="2.2" y="2.2" width="7.6" height="7.6" rx="1" />
          </svg>
        )}
      </button>
      <button
        type="button"
        aria-label={t('tooltips.closeWindow')}
        title={t('tooltips.closeWindow')}
        onClick={() => void window.app.closeWindow?.()}
        className="flex h-6 w-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-destructive hover:text-destructive-foreground"
      >
        <svg className="size-3" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.2">
          <line x1="2.5" y1="2.5" x2="9.5" y2="9.5" />
          <line x1="9.5" y1="2.5" x2="2.5" y2="9.5" />
        </svg>
      </button>
    </div>
  )
}
