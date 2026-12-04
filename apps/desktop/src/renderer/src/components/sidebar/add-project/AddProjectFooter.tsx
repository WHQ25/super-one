import { useTranslation } from 'react-i18next'
import { Kbd } from '@superone/ui/components/ui/kbd'

interface AddProjectFooterProps {
  isPathStep: boolean
  enterHint: string | null
  itemCount: number
  selectedIndex: number
  showBackHint: boolean
  confirmHintKey: string | null
  canClose: boolean
}

export function AddProjectFooter({
  isPathStep,
  enterHint,
  itemCount,
  selectedIndex,
  showBackHint,
  confirmHintKey,
  canClose,
}: AddProjectFooterProps) {
  const { t } = useTranslation()
  const showEnterHint = Boolean(enterHint)
  const showNavHint = itemCount > 0
  const showConfirmHint = Boolean(confirmHintKey)
  const hasLeadingHint = isPathStep || showEnterHint || showNavHint || showBackHint || showConfirmHint

  return (
    <div
      data-testid="add-project-footer"
      className="flex h-9 shrink-0 items-center justify-between border-t border-border/60 bg-background/60 px-3.5 text-[11px] text-muted-foreground dark:bg-muted/15"
    >
      <div className="flex flex-wrap items-center gap-2">
        {isPathStep && (
          <span className="inline-flex items-center gap-1">
            <Kbd>tab</Kbd> <span>{t('sidebar.addProject.hintTab')}</span>
          </span>
        )}
        {showEnterHint && (
          <>
            {isPathStep ? <span className="opacity-40">·</span> : null}
            <span className="inline-flex items-center gap-1">
              <Kbd>↵</Kbd> <span>{enterHint}</span>
            </span>
          </>
        )}
        {showNavHint && (
          <>
            {isPathStep || showEnterHint ? <span className="opacity-40">·</span> : null}
            <span className="inline-flex items-center gap-1">
              <Kbd>↑↓</Kbd> <span>{t('sidebar.addProject.hintNav')}</span>
            </span>
          </>
        )}
        {showBackHint && (
          <>
            <span className="opacity-40">·</span>
            <span className="inline-flex items-center gap-1">
              <Kbd>⌫</Kbd> <span>{t('sidebar.addProject.hintBack')}</span>
            </span>
          </>
        )}
        {showConfirmHint && (
          <>
            <span className="opacity-40">·</span>
            <span className="inline-flex items-center gap-1">
              <Kbd>⇧↵</Kbd> <span>{t(confirmHintKey!)}</span>
            </span>
          </>
        )}
        {canClose && (
          <>
            {hasLeadingHint ? <span className="opacity-40">·</span> : null}
            <span className="inline-flex items-center gap-1">
              <Kbd>esc</Kbd> <span>{t('sidebar.addProject.hintCancel')}</span>
            </span>
          </>
        )}
      </div>
      {itemCount > 0 && (
        <span className="shrink-0 tabular-nums text-muted-foreground/65">
          {selectedIndex + 1} / {itemCount}
        </span>
      )}
    </div>
  )
}
