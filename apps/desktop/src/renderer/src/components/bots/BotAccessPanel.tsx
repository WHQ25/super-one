import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Loader2, TriangleAlert } from 'lucide-react'
import { toast } from 'sonner'
import type { BotSummary } from '@superone/shared/bot'
import type { BotAccessChange, BotAccessView, BotManagementAPI } from '@superone/shared/bot-management'
import { Button } from '@superone/ui/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@superone/ui/components/ui/select'
import { Switch } from '@superone/ui/components/ui/switch'

const P = 'settings.bots.access'
/** The select's value for the bot's own profile; no profile of the user's has this id. */
const OWN = '__own__'

/**
 * What of the user's a bot may reach: the browser profile it browses in and
 * whether it may use the user's Chrome. A bot starts with neither, and only
 * the user changes that, here.
 */
export function BotAccessPanel({ bot, api }: { bot: Pick<BotSummary, 'id' | 'spec'>; api: Pick<BotManagementAPI, 'access' | 'setAccess'> }) {
  const { t } = useTranslation()
  const [view, setView] = useState<BotAccessView | null>(null)
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const computer = bot.spec.computer.kind

  const load = useCallback(() => {
    let alive = true
    setView(null)
    setFailed(false)
    api.access(bot.id).then((next) => { if (alive) setView(next) }, () => { if (alive) setFailed(true) })
    return () => { alive = false }
  }, [api, bot.id])
  // Loaded again after a move to another computer, which changes what can be granted.
  useEffect(load, [load, computer])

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

  if (failed) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-xs text-muted-foreground" data-bot-access="failed">
        <span>{t(`${P}.loadFailed`)}</span>
        <Button size="sm" variant="outline" onClick={load}>{t(`${P}.retry`)}</Button>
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
    </div>
  )
}
