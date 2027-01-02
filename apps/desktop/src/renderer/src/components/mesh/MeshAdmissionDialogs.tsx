import { useState } from 'react'
import { QRCodeSVG } from 'qrcode.react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { AlertTriangle, Copy, Loader2 } from 'lucide-react'
import type { MeshAdmitSession, MeshJoinInput, MeshLeaveMode, MeshLeavePreview } from '@superone/shared/mesh/devices-view'
import { Checkbox } from '@superone/ui/components/ui/checkbox'
import { Button } from '@superone/ui/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@superone/ui/components/ui/dialog'
import { MeshRoleOptions } from './MeshRoleOptions'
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
  /** An admin phone is in this mesh's roster: Add Desktop also shows the link as a QR for an admin phone of the joining desktop. */
  adminPhoneQr?: boolean
  state: MeshAdmitDialogState
  /** Personal mesh: whether the computer that joins controls the others; it may change until it joins. */
  controller?: { checked: boolean; onChange: (controller: boolean) => void }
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
          status={waiting}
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
            {props.adminPhoneQr && (
              <div className="flex items-center gap-3 rounded-lg border border-border/60 bg-muted/20 p-3" data-mesh-admin-phone-qr="">
                {/* The QR code needs a light quiet zone to scan in dark mode too. */}
                <div className="shrink-0 rounded-md bg-white p-1.5">
                  <QRCodeSVG value={session.inviteUrl} size={96} />
                </div>
                <p className="text-xs text-muted-foreground">{t('settings.remote.mesh.admit.adminPhoneHint')}</p>
              </div>
            )}
            {codeBlock(session.code)}
            {props.controller && (
              <MeshRoleOptions
                label={t('settings.remote.mesh.roles.title')}
                hasOther
                options={[{ role: 'controller', checked: props.controller.checked }]}
                onChange={(_role, checked) => props.controller!.onChange(checked)}
              />
            )}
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
  /** A managed mesh is active here, which another managed one replaces. */
  replaces: boolean
  busy: boolean
  /** Members of the active mesh this desktop can carry along: it is their owner or admin and reaches them now. */
  carryable?: ReadonlyArray<{ key: string; name: string }>
  onOpenChange: (open: boolean) => void
  onSubmit: (input: MeshJoinInput) => Promise<void>
}) {
  const { t } = useTranslation()
  const [inviteUrl, setInviteUrl] = useState('')
  const [code, setCode] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [worker, setWorker] = useState(true)
  // A personal mesh is joined next to the ones this device is in; a managed one takes the place of another.
  const personal = /[?&]type=personal\b/.test(inviteUrl)
  const carryable = personal ? [] : props.carryable ?? []
  const [carry, setCarry] = useState<ReadonlySet<string>>(new Set())
  // All selected by default each time the dialog opens, adopted while rendering.
  const [openFor, setOpenFor] = useState(false)
  if (openFor !== props.open) {
    setOpenFor(props.open)
    if (props.open) {
      setCarry(new Set((props.carryable ?? []).map((member) => member.key)))
      setWorker(true)
    }
  }

  const handleSubmit = async () => {
    setError(null)
    try {
      await props.onSubmit({
        inviteUrl: inviteUrl.trim(),
        code: code.trim() || undefined,
        ...(personal ? { worker } : carry.size > 0 ? { carry: [...carry] } : {}),
      })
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
          {props.replaces && !personal && inviteUrl.trim() !== '' && (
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

          {carryable.length > 0 && (
            <fieldset className="space-y-1.5" data-mesh-join-carry="">
              <legend className="text-xs font-medium text-foreground">{t('settings.remote.mesh.join.carryLabel')}</legend>
              <p className="text-[11px] text-muted-foreground">{t('settings.remote.mesh.join.carryHint')}</p>
              <div className="divide-y divide-border/40 rounded-md border border-border/50">
                {carryable.map((member) => (
                  <label key={member.key} className="flex items-center gap-2 px-2.5 py-1.5 text-xs text-foreground">
                    <Checkbox
                      checked={carry.has(member.key)}
                      disabled={props.busy}
                      onCheckedChange={(checked) => setCarry((prev) => {
                        const next = new Set(prev)
                        if (checked === true) next.add(member.key)
                        else next.delete(member.key)
                        return next
                      })}
                    />
                    <span className="truncate">{member.name}</span>
                  </label>
                ))}
              </div>
            </fieldset>
          )}

          {personal && (
            <div data-mesh-join-role="">
              <MeshRoleOptions label={t('settings.remote.mesh.join.roleLabel')} hasOther busy={props.busy} options={[{ role: 'worker', checked: worker }]} onChange={(_role, checked) => setWorker(checked)} />
            </div>
          )}

          {error && <p className="break-words text-xs text-destructive">{error}</p>}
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

/**
 * Leave the active mesh alone, listing the members the rest of the mesh then
 * cannot reach, or with the members this desktop carried in.
 */
export function MeshLeaveDialog(props: {
  open: boolean
  busy: boolean
  /** Loaded when the dialog opens; null while loading. */
  preview: MeshLeavePreview | null
  onOpenChange: (open: boolean) => void
  onConfirm: (mode: MeshLeaveMode) => void
}) {
  const { t } = useTranslation()
  const [mode, setMode] = useState<MeshLeaveMode>('alone')
  // Each opening starts from leaving alone, reset while rendering.
  const [openFor, setOpenFor] = useState(false)
  if (openFor !== props.open) {
    setOpenFor(props.open)
    if (props.open) setMode('alone')
  }
  const preview = props.preview
  const names = (list: readonly string[]) => list.join(', ')
  const option = (value: MeshLeaveMode, label: string, detail: string | null) => (
    <label className={`flex cursor-pointer gap-2.5 rounded-md border px-3 py-2 ${mode === value ? 'border-primary/50 bg-primary/5' : 'border-border/60'}`}>
      <input
        type="radio"
        name="mesh-leave-mode"
        className="mt-0.5"
        checked={mode === value}
        disabled={props.busy}
        onChange={() => setMode(value)}
      />
      <span className="min-w-0">
        <span className="block text-xs font-medium text-foreground">{label}</span>
        {detail && <span className="mt-0.5 block text-[11px] text-muted-foreground">{detail}</span>}
      </span>
    </label>
  )
  return (
    <Dialog open={props.open} onOpenChange={(next) => !props.busy && props.onOpenChange(next)}>
      <DialogContent className="sm:max-w-md" data-mesh-leave-dialog="">
        <DialogHeader>
          <DialogTitle>{t('settings.remote.mesh.status.leaveConfirmTitle')}</DialogTitle>
          <DialogDescription>{t('settings.remote.mesh.status.leaveConfirmDescription')}</DialogDescription>
        </DialogHeader>
        {!preview ? (
          <div className="flex items-center justify-center gap-2 py-4 text-xs text-muted-foreground">
            <Loader2 className="size-3.5 animate-spin" />
            {t('common.loading')}
          </div>
        ) : (
          <div className="space-y-2" role="radiogroup" aria-label={t('settings.remote.mesh.leave.modeLabel')}>
            {preview.returnsTo && (
              <p className="text-xs text-muted-foreground">{t('settings.remote.mesh.leave.returnsTo', { name: preview.returnsTo })}</p>
            )}
            {option(
              'alone',
              t('settings.remote.mesh.leave.alone'),
              preview.unreachable.length > 0 ? t('settings.remote.mesh.leave.unreachable', { names: names(preview.unreachable) }) : null,
            )}
            {preview.brought.length > 0 && option(
              'with-brought',
              t('settings.remote.mesh.leave.withBrought', { count: preview.brought.length }),
              names(preview.brought),
            )}
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" disabled={props.busy} onClick={() => props.onOpenChange(false)}>
            {t('common.cancel')}
          </Button>
          <Button variant="destructive" disabled={props.busy || !preview} onClick={() => props.onConfirm(mode)}>
            {t('settings.remote.mesh.status.leaveMesh')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
