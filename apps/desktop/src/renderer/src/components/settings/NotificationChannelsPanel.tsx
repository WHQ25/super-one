import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Loader2, Send } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@superone/ui/components/ui/button'
import { Input } from '@superone/ui/components/ui/input'
import { Switch } from '@superone/ui/components/ui/switch'
import { cn } from '@superone/ui/lib/utils'
import {
  WEBHOOK_FORMATS,
  type NotificationChannelsAPI,
  type NotificationChannelsView,
  type WebhookFormat,
} from '@superone/shared/notification-channels'
import {
  isNotificationChannelEnabled,
  NOTIFICATION_CHANNEL_IDS,
  type NotificationChannelId,
  type NotificationSettings,
} from '@superone/shared/notifications'

const P = 'settings.general.notifications.channels'
const message = (error: unknown) => error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(error)

type RemoteChannel = Exclude<NotificationChannelId, 'desktop'>

function FormField({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block min-w-0 space-y-1">
      <span className="text-xs text-muted-foreground">{label}</span>
      {children}
    </label>
  )
}

function WebhookForm({ api, view, onSaved, onCancel }: { api: NotificationChannelsAPI; view: NotificationChannelsView; onSaved: (next: NotificationChannelsView) => void; onCancel: () => void }) {
  const { t } = useTranslation()
  const [format, setFormat] = useState<WebhookFormat>(view.webhook.configured ? view.webhook.format : 'slack')
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const save = async (remove = false) => {
    setBusy(true)
    setError('')
    try {
      onSaved(await api.setWebhook(remove ? null : { format, url }))
    } catch (err) {
      setError(message(err))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="space-y-2 rounded-md border border-border p-2.5" data-channel-form="webhook">
      <div className="flex flex-wrap gap-1" role="radiogroup" aria-label={t(`${P}.webhookFormat`)}>
        {WEBHOOK_FORMATS.map((item) => (
          <Button key={item} size="sm" type="button" role="radio" aria-checked={format === item} variant={format === item ? 'secondary' : 'ghost'} onClick={() => setFormat(item)}>
            {t(`${P}.formats.${item}`)}
          </Button>
        ))}
      </div>
      <FormField label={t(`${P}.webhookUrl`)}>
        <Input type="password" autoComplete="off" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://" />
      </FormField>
      {error && <p className="text-xs text-destructive" role="alert">{error}</p>}
      <div className="flex flex-wrap justify-end gap-1.5">
        {view.webhook.configured && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void save(true)}>{t(`${P}.remove`)}</Button>}
        <Button size="sm" variant="ghost" disabled={busy} onClick={onCancel}>{t('common.cancel')}</Button>
        <Button size="sm" disabled={busy || !url.trim()} onClick={() => void save()}>{busy && <Loader2 className="size-4 animate-spin" />}{t('common.save')}</Button>
      </div>
    </div>
  )
}

function TwilioForm({ api, view, onSaved, onCancel }: { api: NotificationChannelsAPI; view: NotificationChannelsView; onSaved: (next: NotificationChannelsView) => void; onCancel: () => void }) {
  const { t } = useTranslation()
  const stored = view.twilio.configured ? view.twilio : null
  const [fields, setFields] = useState({ accountSid: '', authToken: '', from: stored?.from ?? '', to: stored?.to ?? '' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const set = (key: keyof typeof fields) => (e: { target: { value: string } }) => setFields((current) => ({ ...current, [key]: e.target.value }))
  const save = async (remove = false) => {
    setBusy(true)
    setError('')
    try {
      onSaved(await api.setTwilio(remove ? null : fields))
    } catch (err) {
      setError(message(err))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="space-y-2 rounded-md border border-border p-2.5" data-channel-form="twilio">
      <div className="grid gap-2 @md:grid-cols-2">
        <FormField label={t(`${P}.accountSid`)}>
          <Input autoComplete="off" value={fields.accountSid} onChange={set('accountSid')} placeholder={stored?.accountSid ?? 'AC…'} />
        </FormField>
        <FormField label={t(`${P}.authToken`)}>
          <Input type="password" autoComplete="off" value={fields.authToken} onChange={set('authToken')} placeholder={stored ? t(`${P}.keepSecret`) : ''} />
        </FormField>
        <FormField label={t(`${P}.fromNumber`)}>
          <Input autoComplete="off" value={fields.from} onChange={set('from')} placeholder="+14155550100" />
        </FormField>
        <FormField label={t(`${P}.toNumber`)}>
          <Input autoComplete="off" value={fields.to} onChange={set('to')} placeholder="+14155550123" />
        </FormField>
      </div>
      {error && <p className="text-xs text-destructive" role="alert">{error}</p>}
      <div className="flex flex-wrap justify-end gap-1.5">
        {stored && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void save(true)}>{t(`${P}.remove`)}</Button>}
        <Button size="sm" variant="ghost" disabled={busy} onClick={onCancel}>{t('common.cancel')}</Button>
        <Button size="sm" disabled={busy || (!stored && !fields.accountSid.trim())} onClick={() => void save()}>{busy && <Loader2 className="size-4 animate-spin" />}{t('common.save')}</Button>
      </div>
    </div>
  )
}

/**
 * Where a notification goes: the desktop banner, and the channels that reach
 * the user away from this machine — a phone push, a chat webhook, a Twilio
 * text or call — which carry only a bot asking for the user. Each remote
 * channel shows whether it is set up and can send a test.
 */
export function NotificationChannelsPanel({ api, settings, onToggle }: {
  api: NotificationChannelsAPI
  settings: NotificationSettings
  onToggle: (channel: NotificationChannelId, enabled: boolean) => void
}) {
  const { t } = useTranslation()
  const [view, setView] = useState<NotificationChannelsView | null>(null)
  const [loadError, setLoadError] = useState('')
  const [editing, setEditing] = useState<'webhook' | 'twilio' | null>(null)
  const [testing, setTesting] = useState<RemoteChannel | null>(null)
  const [testErrors, setTestErrors] = useState<Partial<Record<RemoteChannel, string>>>({})

  const load = useCallback(() => {
    setLoadError('')
    api.view().then(setView).catch((err) => setLoadError(message(err)))
  }, [api])
  useEffect(load, [load])

  const test = async (channel: RemoteChannel) => {
    setTesting(channel)
    setTestErrors(({ [channel]: _old, ...rest }) => rest)
    try {
      await api.test(channel)
      toast.success(t(`${P}.testSent`))
    } catch (err) {
      setTestErrors((current) => ({ ...current, [channel]: message(err) }))
    } finally {
      setTesting(null)
    }
  }
  const saved = (next: NotificationChannelsView) => {
    setView(next)
    setEditing(null)
    toast.success(t(`${P}.saved`))
  }

  if (loadError) {
    return (
      <p className="text-xs text-destructive" role="alert">
        {loadError} <Button variant="link" size="sm" className="h-auto p-0" onClick={load}>{t('common.retry')}</Button>
      </p>
    )
  }
  if (!view) return <div className="flex items-center gap-2 text-xs text-muted-foreground"><Loader2 className="size-3.5 animate-spin" />{t('common.loading')}</div>

  const configured: Record<NotificationChannelId, boolean> = {
    desktop: true,
    phone: view.phones.length > 0,
    webhook: view.webhook.configured,
    sms: view.twilio.configured,
    call: view.twilio.configured,
  }
  const status: Record<NotificationChannelId, string> = {
    desktop: t(`${P}.desktopStatus`),
    phone: view.phones.length ? t(`${P}.phoneStatus`, { names: view.phones.map((phone) => phone.name).join(', ') }) : t(`${P}.phoneEmpty`),
    webhook: view.webhook.configured ? `${t(`${P}.formats.${view.webhook.format}`)} · ${view.webhook.host}` : t(`${P}.notSetUp`),
    sms: view.twilio.configured ? t(`${P}.twilioStatus`, { to: view.twilio.to }) : t(`${P}.needsTwilio`),
    call: view.twilio.configured ? t(`${P}.twilioStatus`, { to: view.twilio.to }) : t(`${P}.needsTwilio`),
  }
  const editorOf = (channel: NotificationChannelId): 'webhook' | 'twilio' | null => channel === 'webhook' ? 'webhook' : channel === 'sms' ? 'twilio' : null

  return (
    <div className="@container space-y-2" data-notification-channels>
      {NOTIFICATION_CHANNEL_IDS.map((channel) => {
        const editor = editorOf(channel)
        const testError = channel === 'desktop' ? undefined : testErrors[channel]
        return (
          <div key={channel} className="space-y-1.5">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-sm">{t(`${P}.${channel}`)}</p>
                <p className={cn('truncate text-xs text-muted-foreground')} title={status[channel]}>{status[channel]}</p>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                {editor && (
                  <Button size="sm" variant="ghost" onClick={() => setEditing(editing === editor ? null : editor)}>
                    {configured[channel] ? t(`${P}.edit`) : t(`${P}.setUp`)}
                  </Button>
                )}
                {channel !== 'desktop' && (
                  <Button size="sm" variant="ghost" aria-label={t(`${P}.testOn`, { channel: t(`${P}.${channel}`) })} disabled={!configured[channel] || testing !== null} onClick={() => void test(channel)}>
                    {testing === channel ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />}{t(`${P}.test`)}
                  </Button>
                )}
                <Switch
                  aria-label={t(`${P}.${channel}`)}
                  checked={isNotificationChannelEnabled(settings, channel)}
                  onCheckedChange={(next) => onToggle(channel, next)}
                />
              </div>
            </div>
            {testError && <p className="text-xs text-destructive" role="alert">{testError}</p>}
            {editor === 'webhook' && editing === 'webhook' && <WebhookForm api={api} view={view} onSaved={saved} onCancel={() => setEditing(null)} />}
            {editor === 'twilio' && editing === 'twilio' && <TwilioForm api={api} view={view} onSaved={saved} onCancel={() => setEditing(null)} />}
          </div>
        )
      })}
      <p className="text-xs text-muted-foreground">{t(`${P}.hint`)}</p>
    </div>
  )
}
