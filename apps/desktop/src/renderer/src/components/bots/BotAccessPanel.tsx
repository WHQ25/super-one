import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Loader2, Plus, TriangleAlert, X } from 'lucide-react'
import { toast } from 'sonner'
import type { BotSummary } from '@superone/shared/bot'
import type { BotAccessChange, BotAccessDevice, BotAccessView, BotManagementAPI } from '@superone/shared/bot-management'
import { Button } from '@superone/ui/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@superone/ui/components/ui/select'
import { Switch } from '@superone/ui/components/ui/switch'

const P = 'settings.bots.access'
/** The select's value for the bot's own profile; no profile of the user's has this id. */
const OWN = '__own__'

/** One thing the bot was given, with the button that takes it back. */
function Granted({ name, detail, disabled, onRemove }: { name: string; detail?: string; disabled: boolean; onRemove: () => void }) {
  const { t } = useTranslation()
  return (
    <li className="flex min-w-0 items-center gap-2 rounded-md border border-border/60 bg-background px-2 py-1">
      <span className="min-w-0 flex-1 truncate text-xs text-foreground" title={detail ?? name}>{name}</span>
      <Button size="icon-sm" variant="ghost" className="size-5 shrink-0" disabled={disabled} aria-label={t(`${P}.remove`, { name })} onClick={onRemove}>
        <X className="size-3" />
      </Button>
    </li>
  )
}

/**
 * What of the user's a bot may reach: the browser profile it browses in,
 * whether it may use the user's Chrome, the apps on this computer it may
 * operate, the devices it may take and, for a bot on another computer,
 * whether it may read the user's other machines' sessions and use this
 * desktop's speech and image generation. A bot starts with none of it, and
 * only the user changes that, here.
 */
export function BotAccessPanel({ bot, api }: { bot: Pick<BotSummary, 'id' | 'spec'>; api: Pick<BotManagementAPI, 'access' | 'setAccess' | 'accessDevices'> }) {
  const { t } = useTranslation()
  const [view, setView] = useState<BotAccessView | null>(null)
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  /** The devices that can be added: null while the list is closed, 'loading' while it is being read. */
  const [offered, setOffered] = useState<BotAccessDevice[] | 'loading' | null>(null)
  const computer = bot.spec.computer.kind
  /** Which computer it runs on: a move between two of them changes what holds, as a move here does. */
  const where = 'environmentId' in bot.spec.computer ? `${computer}:${bot.spec.computer.environmentId}` : computer

  const fetchAccess = useCallback(() => {
    let alive = true
    api.access(bot.id).then((next) => { if (alive) setView(next) }, () => { if (alive) setFailed(true) })
    return () => { alive = false }
  }, [api, bot.id])
  const clearAccess = () => {
    setView(null)
    setFailed(false)
    setOffered(null)
  }
  const retry = () => {
    clearAccess()
    fetchAccess()
  }
  // Loaded again after a move to another computer, which changes what can be granted.
  // The last view is dropped during render, before it paints.
  const [accessFor, setAccessFor] = useState({ api, botId: bot.id, where })
  if (accessFor.api !== api || accessFor.botId !== bot.id || accessFor.where !== where) {
    setAccessFor({ api, botId: bot.id, where })
    clearAccess()
  }
  useEffect(fetchAccess, [fetchAccess, where])

  const change = async (next: BotAccessChange) => {
    setBusy(true)
    try {
      setView(await api.setAccess(bot.id, next))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  // Listed only when asked for: finding the simulators and phones on this machine takes a moment.
  const offer = async () => {
    setOffered('loading')
    try {
      setOffered(await api.accessDevices())
    } catch (err) {
      setOffered(null)
      toast.error(err instanceof Error ? err.message : String(err))
    }
  }

  if (failed) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-xs text-muted-foreground" data-bot-access="failed">
        <span>{t(`${P}.loadFailed`)}</span>
        <Button size="sm" variant="outline" onClick={retry}>{t(`${P}.retry`)}</Button>
      </div>
    )
  }
  if (!view) {
    return (
      <div className="flex items-center gap-2 px-3 py-2.5 text-xs text-muted-foreground" data-bot-access="loading">
        <Loader2 className="size-3.5 animate-spin" />
        {t(`${P}.loading`)}
      </div>
    )
  }

  return (
    <div className="divide-y divide-border/60" data-bot-access={bot.id}>
      <div className="flex min-w-0 flex-col gap-2 px-3 py-2.5 @md:flex-row @md:items-start @md:justify-between @md:gap-3">
        <div className="min-w-0 space-y-0.5">
          <p className="text-xs font-medium text-foreground">{t(`${P}.browserProfile`)}</p>
          <p className="text-[11px] leading-relaxed text-muted-foreground">{t(`${P}.browserProfileHint`)}</p>
          {view.browserProfileId && computer !== 'host' && (
            <p className="flex items-start gap-1 text-[11px] leading-relaxed text-amber-600 dark:text-amber-400" data-bot-access-warning>
              <TriangleAlert className="mt-0.5 size-3 shrink-0" />
              <span>{t(`${P}.browserProfileAway`)}</span>
            </p>
          )}
        </div>
        <Select
          value={view.browserProfileId ?? OWN}
          disabled={busy}
          onValueChange={(value) => void change({ kind: 'browser-profile', profileId: value === OWN ? null : value })}
        >
          <SelectTrigger size="sm" className="w-full min-w-0 @md:w-48" aria-label={t(`${P}.browserProfile`)}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={OWN}>{t(`${P}.ownProfile`)}</SelectItem>
            {view.browserProfiles.map((profile) => (
              <SelectItem key={profile.id} value={profile.id}>{t(`${P}.yourProfile`, { name: profile.name })}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="flex items-start justify-between gap-3 px-3 py-2.5">
        <div className="min-w-0 space-y-0.5">
          <p className="text-xs font-medium text-foreground">{t(`${P}.userChrome`)}</p>
          <p className="text-[11px] leading-relaxed text-muted-foreground">
            {t(view.userChromeAvailable ? `${P}.userChromeHint` : `${P}.userChromeUnavailable`)}
          </p>
        </div>
        <Switch
          aria-label={t(`${P}.userChrome`)}
          checked={view.userChrome}
          disabled={busy || !view.userChromeAvailable}
          onCheckedChange={(allowed) => void change({ kind: 'user-chrome', allowed })}
        />
      </div>
      {view.runsElsewhere && ([
        ['session-records', 'sessionRecords', view.sessionRecords],
        ['media-generation', 'mediaGeneration', view.mediaGeneration],
      ] as const).map(([kind, key, allowed]) => (
        <div key={kind} className="flex items-start justify-between gap-3 px-3 py-2.5" data-bot-access-grant={kind}>
          <div className="min-w-0 space-y-0.5">
            <p className="text-xs font-medium text-foreground">{t(`${P}.${key}`)}</p>
            <p className="text-[11px] leading-relaxed text-muted-foreground">{t(`${P}.${key}Hint`)}</p>
          </div>
          <Switch
            aria-label={t(`${P}.${key}`)}
            checked={allowed}
            disabled={busy}
            onCheckedChange={(next) => void change({ kind, allowed: next })}
          />
        </div>
      ))}
      <div className="space-y-1.5 px-3 py-2.5" data-bot-access-apps>
        <div className="min-w-0 space-y-0.5">
          <p className="text-xs font-medium text-foreground">{t(`${P}.computerApps`)}</p>
          <p className="text-[11px] leading-relaxed text-muted-foreground">
            {t(view.computerAvailable ? `${P}.computerAppsHint` : `${P}.computerAppsUnavailable`)}
          </p>
        </div>
        {view.computerApps.length > 0 ? (
          <ul className="grid grid-cols-1 gap-1 @md:grid-cols-2">
            {view.computerApps.map((app) => (
              <Granted key={app.bundleId} name={app.app} detail={app.bundleId} disabled={busy} onRemove={() => void change({ kind: 'computer-app', bundleId: app.bundleId, allowed: false })} />
            ))}
          </ul>
        ) : view.computerAvailable && (
          <p className="text-[11px] text-muted-foreground/70">{t(`${P}.computerAppsEmpty`)}</p>
        )}
      </div>
      <div className="space-y-1.5 px-3 py-2.5" data-bot-access-devices>
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 space-y-0.5">
            <p className="text-xs font-medium text-foreground">{t(`${P}.devices`)}</p>
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              {t(view.deviceAsks ? `${P}.devicesHint` : `${P}.devicesHintAway`)}
            </p>
          </div>
          {offered === null && (
            <Button size="sm" variant="outline" className="shrink-0" disabled={busy} onClick={() => void offer()}>
              <Plus className="size-3.5" />
              {t(`${P}.addDevice`)}
            </Button>
          )}
        </div>
        {view.devices.length > 0 ? (
          <ul className="grid grid-cols-1 gap-1 @md:grid-cols-2">
            {view.devices.map((device) => (
              <Granted key={device.deviceId} name={device.name} detail={device.deviceId} disabled={busy} onRemove={() => void change({ kind: 'device', deviceId: device.deviceId, allowed: false })} />
            ))}
          </ul>
        ) : (
          <p className="text-[11px] text-muted-foreground/70">{t(`${P}.devicesEmpty`)}</p>
        )}
        {offered !== null && (
          <div className="space-y-1 rounded-md border border-border/60 bg-background p-2" data-bot-access-offer>
            {offered === 'loading' ? (
              <p className="flex items-center gap-2 text-[11px] text-muted-foreground">
                <Loader2 className="size-3 animate-spin" />
                {t(`${P}.addDeviceLoading`)}
              </p>
            ) : (() => {
              const rest = offered.filter((device) => !view.devices.some((given) => given.deviceId === device.deviceId))
              return rest.length === 0 ? (
                <p className="text-[11px] text-muted-foreground">{t(`${P}.addDeviceNone`)}</p>
              ) : (
                <ul className="max-h-40 space-y-0.5 overflow-y-auto">
                  {rest.map((device) => (
                    <li key={device.deviceId}>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-auto w-full min-w-0 justify-start px-2 py-1 text-left text-xs"
                        disabled={busy}
                        onClick={() => void change({ kind: 'device', deviceId: device.deviceId, allowed: true })}
                      >
                        <span className="min-w-0 truncate">{device.name}</span>
                      </Button>
                    </li>
                  ))}
                </ul>
              )
            })()}
            {offered !== 'loading' && (
              <div className="flex justify-end">
                <Button size="sm" variant="ghost" onClick={() => setOffered(null)}>{t(`${P}.addDeviceDone`)}</Button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
