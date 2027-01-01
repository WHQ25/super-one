import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { HarnessId } from '@superone/shared/agent-types'
import { Button } from '@superone/ui/components/ui/button'
import { Checkbox } from '@superone/ui/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@superone/ui/components/ui/dialog'
import { SessionDeleteDescription } from './SessionDeleteDescription'
import { getDeleteSessionRecovery, setSkipDeleteConfirm } from './session-delete-helpers'

export interface DeleteSessionTarget {
  sessionId: string
  title: string
  folderPath: string
  provider: HarnessId
}

interface DeleteSessionDialogProps {
  target: DeleteSessionTarget | null
  onClose: () => void
  onConfirm: (target: DeleteSessionTarget) => void
}

export function DeleteSessionDialog({ target, onClose, onConfirm }: DeleteSessionDialogProps) {
  const { t } = useTranslation()
  const [skipConfirm, setSkipConfirm] = useState(false)

  const handleClose = () => {
    setSkipConfirm(false)
    onClose()
  }

  const handleConfirm = () => {
    if (!target) return
    if (skipConfirm) setSkipDeleteConfirm()
    setSkipConfirm(false)
    onConfirm(target)
  }

  return (
    <Dialog open={!!target} onOpenChange={(open) => { if (!open) handleClose() }}>
      <DialogContent showCloseButton={false} className="max-w-sm">
        <DialogHeader>
          <DialogTitle>{t('sidebar.deleteSession.title')}</DialogTitle>
          <DialogDescription asChild>
            <SessionDeleteDescription
              title={target?.title ?? ''}
              folderPath={target?.folderPath ?? ''}
              recovery={getDeleteSessionRecovery(target?.provider ?? 'claude', target?.sessionId ?? '')}
            />
          </DialogDescription>
        </DialogHeader>
        <DialogFooter className="flex-row items-center gap-2">
          <label className="mr-auto flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
            <Checkbox checked={skipConfirm} onCheckedChange={(v) => setSkipConfirm(v === true)} />
            {t('sidebar.deleteSession.dontAsk')}
          </label>
          <Button variant="outline" onClick={handleClose}>{t('common.cancel')}</Button>
          <Button variant="destructive" onClick={handleConfirm}>{t('sidebar.deleteSession.delete')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
