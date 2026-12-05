import { useEffect, useState } from 'react'
import { AlertTriangle } from 'lucide-react'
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
import type { WindowClosePromptRequest, WindowClosePromptResponse } from '@superone/shared/agent-types'

export interface WindowCloseDialogViewProps {
  request: WindowClosePromptRequest | null
  onRespond: (response: WindowClosePromptResponse) => void
}

export function WindowCloseDialogView({ request, onRespond }: WindowCloseDialogViewProps) {
  const { t } = useTranslation()

  if (!request) return null

  const cancel = () => {
    onRespond({ requestId: request.requestId, action: 'cancel' })
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) cancel()
      }}
    >
      <DialogContent showCloseButton={false} className="max-w-md">
        {request.kind === 'close-action' ? (
          <>
            <DialogHeader>
              <DialogTitle>{t('settings.general.tray.closePromptTitle')}</DialogTitle>
              <DialogDescription>{t('settings.general.tray.closePromptDetail')}</DialogDescription>
            </DialogHeader>
            <DialogFooter className="sm:justify-between">
              <Button
                variant="outline"
                onClick={() => onRespond({ requestId: request.requestId, action: 'quit' })}
              >
                {t('settings.general.tray.quitApp')}
              </Button>
              <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center">
                <Button variant="ghost" onClick={cancel}>
                  {t('common.cancel')}
                </Button>
                <Button
                  onClick={() => onRespond({ requestId: request.requestId, action: 'minimize-to-tray' })}
                >
                  {t('settings.general.tray.minimizeToTray')}
                </Button>
              </div>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>{t('settings.general.tray.quitConfirmTitle')}</DialogTitle>
              <DialogDescription>
                {request.hasRunningWork
                  ? t('settings.general.tray.quitConfirmDetailRunning')
                  : t('settings.general.tray.quitConfirmDetailIdle')}
              </DialogDescription>
            </DialogHeader>
            {request.hasRunningWork && (
              <div className="flex items-start gap-2 rounded-md border border-warning/30 bg-warning/10 p-3 text-xs text-foreground">
                <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" />
                <span>{t('settings.general.tray.quitConfirmDetailRunning')}</span>
              </div>
            )}
            <DialogFooter className="gap-2 sm:gap-2">
              <Button variant="outline" onClick={cancel}>
                {t('common.cancel')}
              </Button>
              <Button
                variant="destructive"
                onClick={() => onRespond({ requestId: request.requestId, action: 'quit' })}
              >
                {t('settings.general.tray.quitConfirmButton')}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}

export function WindowCloseDialogHost() {
  const [request, setRequest] = useState<WindowClosePromptRequest | null>(null)

  useEffect(() => {
    return window.app.onWindowClosePrompt((next) => {
      setRequest(next)
    })
  }, [])

  return (
    <WindowCloseDialogView
      request={request}
      onRespond={(response) => {
        setRequest(null)
        void window.app.respondWindowClosePrompt(response)
      }}
    />
  )
}
