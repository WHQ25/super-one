import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { AlertTriangle, Copy, Loader2 } from 'lucide-react'
import type { MeshAdmitSession, MeshJoinInput } from '@superone/shared/mesh/devices-view'
import { Button } from '@superone/ui/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@superone/ui/components/ui/dialog'
import { PairingDialog } from '../PairingDialog'
import { PairingQrPanel } from '../PairingQrPanel'

export type MeshAdmitDialogState =
  | { step: 'idle' }
  | { step: 'starting'; hint?: string }
  | { step: 'ready'; session: MeshAdmitSession; hint?: string }
  | { step: 'failed'; message: string; hint?: string }

export function MeshAdmitDialog(props: {
  state: MeshAdmitDialogState
  onClose: () => void
  onRetry: () => void
}) {
  const { t } = useTranslation()
  const open = props.state.step !== 'idle'

  const copyText = (text: string) => {
    void navigator.clipboard.writeText(text)
    toast.success(t('settings.remote.mesh.admit.copied'))
  }

  return (
    <PairingDialog
      open={open}
      onOpenChange={(next) => { if (!next) props.onClose() }}
      title={t('settings.remote.mesh.admit.title')}
      description={t('settings.remote.mesh.admit.description')}
    >
      {props.state.step === 'starting' && (
        <div className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" />
          {t('common.loading')}
        </div>
      )}

      {props.state.step === 'ready' && (() => {
        const { session, hint } = props.state
        return (
          <div className="space-y-3">
            <PairingQrPanel
              hint={hint ?? t('settings.remote.mesh.admit.description')}
              value={session.qrUrl}
              onCancel={props.onClose}
              status={(
                <div className="w-full space-y-2.5 text-center">
                  <div className="flex flex-col items-center gap-1">
                    <span className="text-[11px] text-muted-foreground">
                      {t('settings.remote.mesh.admit.codeLabel')}
                    </span>
                    <span className="rounded-md border border-border bg-muted px-4 py-1.5 font-mono text-2xl tracking-[0.3em] text-foreground">
                      {session.code}
                    </span>
                  </div>
                  <p className="flex items-center justify-center gap-1.5 text-xs text-muted-foreground">
                    <Loader2 className="size-3 animate-spin" />
                    {t('settings.remote.mesh.admit.waiting')}
                  </p>
                  <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7 gap-1.5 text-xs"
                      onClick={() => copyText(session.qrUrl)}
                    >
                      <Copy className="size-3" />
                      {t('settings.remote.mesh.admit.copyInvite')}
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7 gap-1.5 text-xs"
                      onClick={() => copyText(session.cliCommand)}
                    >
                      <Copy className="size-3" />
                      {t('settings.remote.mesh.admit.copyCli')}
                    </Button>
                  </div>
                </div>
              )}
            />
          </div>
        )
      })()}

      {props.state.step === 'failed' && (
        <div className="space-y-4 py-2">
          <p className="break-words text-sm text-destructive">{props.state.message}</p>
          <DialogFooter>
            <Button variant="ghost" onClick={props.onClose}>{t('common.cancel')}</Button>
            <Button onClick={props.onRetry}>{t('settings.remote.mesh.admit.retry')}</Button>
          </DialogFooter>
        </div>
      )}
    </PairingDialog>
  )
}

export function MeshJoinDialog(props: {
  open: boolean
  inMesh: boolean
  busy: boolean
  onOpenChange: (open: boolean) => void
  onSubmit: (input: MeshJoinInput) => Promise<void>
}) {
  const { t } = useTranslation()
  const [inviteUrl, setInviteUrl] = useState('')
  const [code, setCode] = useState('')
  const [error, setError] = useState<string | null>(null)

  const handleSubmit = async () => {
    setError(null)
    try {
      await props.onSubmit({ inviteUrl: inviteUrl.trim(), code: code.trim() || undefined })
      setInviteUrl('')
      setCode('')
      props.onOpenChange(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <Dialog open={props.open} onOpenChange={(next) => !props.busy && props.onOpenChange(next)}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t('settings.remote.mesh.join.title')}</DialogTitle>
          <DialogDescription>{t('settings.remote.mesh.join.description')}</DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          {props.inMesh && (
            <div className="flex gap-2 rounded-md border border-warning/30 bg-warning/10 p-2.5 text-xs text-foreground">
              <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" />
              <span>{t('settings.remote.mesh.join.replaceWarning')}</span>
            </div>
          )}

          <div className="space-y-1">
            <label htmlFor="mesh-join-invite" className="text-xs font-medium text-foreground">
              {t('settings.remote.mesh.join.inviteLabel')}
            </label>
            <input
              id="mesh-join-invite"
              className="h-8 w-full rounded-md border border-border bg-background px-2.5 font-mono text-xs focus:outline-none focus:ring-1 focus:ring-ring"
              placeholder={t('settings.remote.mesh.join.invitePlaceholder')}
              value={inviteUrl}
              disabled={props.busy}
              onChange={(e) => setInviteUrl(e.target.value)}
            />
          </div>

          <div className="space-y-1">
            <label htmlFor="mesh-join-code" className="text-xs font-medium text-foreground">
              {t('settings.remote.mesh.join.codeLabel')}
            </label>
            <input
              id="mesh-join-code"
              className="h-8 w-full rounded-md border border-border bg-background px-2.5 font-mono text-xs tracking-widest focus:outline-none focus:ring-1 focus:ring-ring"
              placeholder={t('settings.remote.mesh.join.codePlaceholder')}
              maxLength={6}
              value={code}
              disabled={props.busy}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
            />
          </div>

          {error && <p className="text-xs text-destructive">{error}</p>}
        </div>

        <DialogFooter>
          <Button variant="outline" disabled={props.busy} onClick={() => props.onOpenChange(false)}>
            {t('common.cancel')}
          </Button>
          <Button disabled={props.busy || !inviteUrl.trim()} onClick={() => void handleSubmit()}>
            {props.busy ? (
              <>
                <Loader2 className="mr-1.5 size-3.5 animate-spin" />
                {t('settings.remote.mesh.join.joining')}
              </>
            ) : (
              t('settings.remote.mesh.join.submit')
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function MeshConfirmDialog(props: {
  open: boolean
  title: string
  description: string
  confirmLabel: string
  destructive?: boolean
  busy?: boolean
  onOpenChange: (open: boolean) => void
  onConfirm: () => void
}) {
  const { t } = useTranslation()
  return (
    <Dialog open={props.open} onOpenChange={(next) => !props.busy && props.onOpenChange(next)}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{props.title}</DialogTitle>
          <DialogDescription>{props.description}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" disabled={props.busy} onClick={() => props.onOpenChange(false)}>
            {t('common.cancel')}
          </Button>
          <Button
            variant={props.destructive ? 'destructive' : 'default'}
            disabled={props.busy}
            onClick={props.onConfirm}
          >
            {props.confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
