import type { CSSProperties } from 'react'
import { Loader2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button } from '@superone/ui/components/ui/button'
import { Switch } from '@superone/ui/components/ui/switch'
import {
  cancelAutomationEdit,
  closeAutomationComposer,
  isAutomationTargetUnavailable,
  submitActiveAutomation,
  toggleActiveAutomationEnabled,
} from '@/lib/automation-composer-actions'
import { useAutomationComposerStore } from '@/stores/automation-composer'
import { useMultiHostSidebarStore } from '@/stores/multi-host-sidebar'

const NO_DRAG: CSSProperties = { WebkitAppRegion: 'no-drag' } as CSSProperties

export function AutomationHeaderActions() {
  const { t } = useTranslation()
  const draft = useAutomationComposerStore((state) => state.active)
  const environments = useMultiHostSidebarStore((state) => state.environments)

  if (!draft) return null

  const executionPath = draft.editAutomation ? draft.editAutomation.projectPath : draft.projectPath
  const unavailable = isAutomationTargetUnavailable(executionPath, environments)
  const hasPrompt = draft.prompt.trim().length > 0

  if (draft.mode === 'view') {
    return (
      <div
        data-testid="automation-header-actions"
        className="flex shrink-0 items-center gap-1.5"
        style={NO_DRAG}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <Switch
          checked={draft.enabled}
          disabled={draft.busy || unavailable}
          onCheckedChange={(checked) => void toggleActiveAutomationEnabled(checked)}
          aria-label={t('resources.automation.enabled')}
          className="scale-90"
        />
      </div>
    )
  }

  const isEdit = draft.mode === 'edit'
  const confirmLabel = isEdit
    ? t('resources.automation.save')
    : t('resources.automation.confirmCreate')

  return (
    <div
      data-testid="automation-header-actions"
      className="flex shrink-0 items-center gap-1.5"
      style={NO_DRAG}
      onMouseDown={(event) => event.stopPropagation()}
    >
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="h-6 px-2 text-xs"
        disabled={draft.busy}
        onClick={() => (isEdit ? cancelAutomationEdit() : closeAutomationComposer())}
      >
        {t('common.cancel')}
      </Button>
      <Button
        type="button"
        size="sm"
        className="h-6 px-2.5 text-xs"
        disabled={!hasPrompt || draft.busy || unavailable}
        onClick={() => void submitActiveAutomation()}
      >
        {draft.busy && <Loader2 className="size-3 animate-spin" />}
        <span>{confirmLabel}</span>
      </Button>
    </div>
  )
}
