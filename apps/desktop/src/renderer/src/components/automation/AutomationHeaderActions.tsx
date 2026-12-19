import { useState, type CSSProperties } from 'react'
import { Loader2, Play, Trash2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button } from '@superone/ui/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@superone/ui/components/ui/dialog'
import { IconButton } from '@superone/ui/components/ui/icon-button'
import { Switch } from '@superone/ui/components/ui/switch'
import {
  cancelAutomationEdit,
  closeAutomationComposer,
  deleteActiveAutomation,
  isAutomationTargetUnavailable,
  runActiveAutomationNow,
  submitActiveAutomation,
  toggleActiveAutomationEnabled,
} from '@/lib/automation-composer-actions'
import { useAutomationComposerStore } from '@/stores/automation-composer'
import { useMultiHostSidebarStore } from '@/stores/multi-host-sidebar'

const NO_DRAG: CSSProperties = { WebkitAppRegion: 'no-drag' } as CSSProperties

export function AutomationHeaderActions() {
  const { t } = useTranslation()
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false)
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
        className="flex shrink-0 items-center gap-1"
        style={NO_DRAG}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <IconButton
          size="xs"
          variant="ghost"
          aria-label={t('sidebar.contextMenu.runNow')}
          tooltip={t('sidebar.contextMenu.runNow')}
          disabled={draft.running || unavailable}
          onClick={() => void runActiveAutomationNow()}
        >
          {draft.running ? <Loader2 className="size-3.5 animate-spin" /> : <Play className="size-3.5" />}
        </IconButton>
        <IconButton
          size="xs"
          variant="destructive"
          aria-label={t('sidebar.contextMenu.delete')}
          tooltip={t('sidebar.contextMenu.delete')}
          disabled={draft.busy}
          onClick={() => setConfirmDeleteOpen(true)}
        >
          <Trash2 className="size-3.5" />
        </IconButton>
        {draft.editAutomation ? (
          <div className="flex items-center pl-1 @3xl:hidden">
            <Switch
              checked={draft.enabled}
              disabled={draft.busy || unavailable}
              onCheckedChange={(checked) => void toggleActiveAutomationEnabled(checked)}
              aria-label={draft.name || t('resources.automation.defaultName')}
            />
          </div>
        ) : null}
        <Dialog
          open={confirmDeleteOpen}
          onOpenChange={(next) => {
            if (!next && !draft.busy) setConfirmDeleteOpen(false)
          }}
        >
          <DialogContent showCloseButton={!draft.busy}>
            <DialogHeader>
              <DialogTitle>
                {t('resources.automation.deleteConfirmTitle', {
                  name: draft.name || t('resources.automation.defaultName'),
                })}
              </DialogTitle>
              <DialogDescription>
                {t('resources.automation.deleteConfirmDescription')}
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={draft.busy}
                onClick={() => setConfirmDeleteOpen(false)}
              >
                {t('common.cancel')}
              </Button>
              <Button
                type="button"
                variant="destructive"
                disabled={draft.busy}
                onClick={() => {
                  void deleteActiveAutomation().then((ok) => {
                    if (ok) setConfirmDeleteOpen(false)
                  })
                }}
              >
                {draft.busy && <Loader2 className="size-4 animate-spin" />}
                {t('common.delete')}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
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
