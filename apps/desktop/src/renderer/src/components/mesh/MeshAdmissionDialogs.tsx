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
  | { step: 'starting' }
  | { step: 'ready'; session: MeshAdmitSession }
  | { step: 'failed'; message: string }

/** Which device is being added: a phone scans the QR, a desktop gets a link and the code apart from it. */
export type MeshAdmitKind = 'phone' | 'desktop'

export function MeshAdmitDialog(props: {
  kind: MeshAdmitKind
  state: MeshAdmitDialogState
  onClose: () => void
  onRetry: () => void
}) {
  const { t } = useTranslation()
  const open = props.state.step !== 'idle'
  const phone = props.kind === 'phone'

  const copyText = (text: string) => {
    void navigator.clipboard.writeText(text)
    toast.success(t('settings.remote.mesh.admit.copied'))
  }

  const waiting = (
    <p className="flex items-center justify-center gap-1.5 text-xs text-muted-foreground">
      <Loader2 className="size-3 animate-spin" />
      {t('settings.remote.mesh.admit.waiting')}
    </p>
  )

  const codeBlock = (code: string) => (
    <div className="flex flex-col items-center gap-1">
      <span className="text-[11px] text-muted-foreground">{t('settings.remote.mesh.admit.codeLabel')}</span>
      <span className="rounded-md border border-border bg-muted px-4 py-1.5 font-mono text-2xl tracking-[0.3em] text-foreground">
        {code}
      </span>
    </div>
  )

  return (
    <PairingDialog
      open={open}
      onOpenChange={(next) => { if (!next) props.onClose() }}
      title={t(phone ? 'settings.remote.mesh.admit.phoneTitle' : 'settings.remote.mesh.admit.desktopTitle')}
      description={t(phone ? 'settings.remote.mesh.admit.phoneDescription' : 'settings.remote.mesh.admit.desktopDescription')}
    >
      {props.state.step === 'starting' && (
        <div className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" />
          {t('common.loading')}
        </div>
      )}

      {props.state.step === 'ready' && phone && (
        <PairingQrPanel
          hint={t('settings.remote.mesh.admit.phoneHint')}
          value={props.state.session.qrUrl}
          onCancel={props.onClose}
          status={(
            <div className="w-full space-y-2.5 text-center">
              {codeBlock(props.state.session.code)}
              {waiting}
            </div>
          )}
        />
      )}

      {props.state.step === 'ready' && !phone && (() => {
        const { session } = props.state
        return (
          <div className="space-y-4 py-2">
            <p className="text-sm text-muted-foreground">{t('settings.remote.mesh.admit.desktopDescription')}</p>
            <div className="space-y-1">
              <label htmlFor="mesh-admit-link" className="text-xs font-medium text-foreground">
                {t('settings.remote.mesh.admit.linkLabel')}
              </label>
              <div className="flex gap-2">
                <input
                  id="mesh-admit-link"
                  readOnly
                  value={session.inviteUrl}
                  className="h-8 min-w-0 flex-1 rounded-md border border-border bg-muted/40 px-2.5 font-mono text-xs text-foreground"
                  onFocus={(e) => e.currentTarget.select()}
                />
                <Button size="sm" variant="outline" className="h-8 shrink-0 gap-1.5 text-xs" onClick={() => copyText(session.inviteUrl)}>
                  <Copy className="size-3" />
                  {t('settings.remote.mesh.admit.copyLink')}
                </Button>
              </div>
            </div>
            {codeBlock(session.code)}
            <p className="text-center text-xs text-muted-foreground">{t('settings.remote.mesh.admit.codeApart')}</p>
            {waiting}
            <DialogFooter>
              <Button variant="ghost" onClick={props.onClose}>{t('common.cancel')}</Button>
            </DialogFooter>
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
          <Button disabled={props.busy || !inviteUrl.trim() || (code.length !== 6 && !/[?&]code=\d{6}\b/.test(inviteUrl))} onClick={() => void handleSubmit()}>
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
