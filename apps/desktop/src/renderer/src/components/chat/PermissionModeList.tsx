import { useTranslation } from 'react-i18next'
import type { PermissionMode } from '@superone/shared/agent-types'
import type { AutoModeEligibility } from '@/lib/auto-mode-eligibility'
import { modes } from '@/lib/permission-modes'

interface PermissionModeListProps {
  activeMode: PermissionMode
  availableModes?: PermissionMode[]
  autoEligibility?: AutoModeEligibility
  onSelect: (mode: PermissionMode) => void
}

export function PermissionModeList({ activeMode, availableModes, autoEligibility, onSelect }: PermissionModeListProps) {
  const { t } = useTranslation()
  const visibleModes = availableModes ? modes.filter((mode) => availableModes.includes(mode.id)) : modes
  return (
    <>
      <div className="px-2 py-1.5 text-xs text-muted-foreground">{t('chat.permissionModeTitle')}</div>
      {visibleModes.map((mode) => {
        // Only block when eligibility is provided and explicitly fails. Missing
        // eligibility (remote, or SuperOne no longer gating) keeps Auto selectable.
        const isAutoBlocked = mode.id === 'auto' && autoEligibility != null && autoEligibility.ok === false
        const label = t(`chat.permissionModes.${mode.id}.label`)
        const description = isAutoBlocked
          ? autoEligibility?.message ?? t(`chat.permissionModes.${mode.id}.description`)
          : t(`chat.permissionModes.${mode.id}.description`)
        const active = mode.id === activeMode
        const showDivider = mode.id === 'dontAsk'
        return (
          <div key={mode.id}>
            {showDivider && <div className="my-1 border-t border-border/60" />}
            <button
              disabled={isAutoBlocked}
              title={isAutoBlocked ? description : undefined}
              onClick={() => {
                if (isAutoBlocked) return
                onSelect(mode.id)
              }}
              className={`w-full rounded px-2 py-1.5 text-left text-xs transition-colors ${
                active
                  ? `${mode.activeBg} text-foreground`
                  : `text-foreground ${mode.hoverBg}`
              } ${isAutoBlocked ? 'cursor-not-allowed opacity-50 hover:bg-transparent' : ''}`}
            >
              <div className={`flex items-center gap-1.5 font-medium ${mode.color}`}>
                {mode.icon}
                {label}
              </div>
              <div className="mt-0.5 text-xs text-muted-foreground">{description}</div>
            </button>
          </div>
        )
      })}
    </>
  )
}
