import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertTriangle, CheckCircle2, Cpu, Loader2, RefreshCw } from 'lucide-react'
import { Badge } from '@superone/ui/components/ui/badge'
import { Button } from '@superone/ui/components/ui/button'
import { cn } from '@superone/ui/lib/utils'
import type { BotManagementAPI } from '@superone/shared/bot-management'
import type { BotRuntimeCapabilityView } from '@superone/shared/bot-program'

const P = 'settings.bots.runtimes'

export interface BotRuntimesPanelProps {
  botId: string
  api?: Pick<BotManagementAPI, 'runtimes' | 'onChanged'>
  initialRuntimes?: BotRuntimeCapabilityView[]
}

export function BotRuntimesPanel({ botId, api = window.app?.bots, initialRuntimes }: BotRuntimesPanelProps) {
  const { t } = useTranslation()
  const [runtimes, setRuntimes] = useState<BotRuntimeCapabilityView[] | null>(initialRuntimes ?? null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(!initialRuntimes)

  const load = useCallback(async (quiet = false) => {
    if (!api?.runtimes) {
      setRuntimes([])
      setLoading(false)
      return
    }
    if (!quiet) setLoading(true)
    setError(null)
    try {
      setRuntimes(await api.runtimes(botId))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }, [api, botId])

  useEffect(() => {
    if (initialRuntimes) return
    let cancelled = false
    void Promise.resolve().then(() => { if (!cancelled) void load(false) })
    const stop = api?.onChanged?.(() => { void load(true) })
    return () => {
      cancelled = true
      stop?.()
    }
  }, [api, initialRuntimes, load])

  if (loading) {
    return (
      <div className="flex items-center gap-1.5 px-3 py-2.5 text-xs text-muted-foreground" data-runtimes-loading>
        <Loader2 className="size-3.5 animate-spin" />
        {t(`${P}.loading`)}
      </div>
    )
  }

  if (error) {
    return (
      <div className="flex items-center justify-between gap-2 px-3 py-2.5 text-xs text-destructive" data-runtimes-error>
        <span className="min-w-0 flex-1 break-words">{error}</span>
        <Button size="sm" variant="outline" onClick={() => void load(false)} className="h-7 shrink-0 px-2 text-xs">
          <RefreshCw className="size-3" />
          {t('common.retry')}
        </Button>
      </div>
    )
  }

  if (!runtimes || runtimes.length === 0) {
    return (
      <p className="px-3 py-2.5 text-xs text-muted-foreground" data-runtimes-empty>
        {t(`${P}.empty`)}
      </p>
    )
  }

  return (
    <div className="divide-y divide-border/60" data-bot-runtimes={botId}>
      {runtimes.map((rt) => {
        const reason = rt.availabilityReason ?? (rt.available ? 'ready' : 'unavailable')
        return (
          <div
            key={rt.id}
            className="flex flex-col gap-1.5 px-3 py-2.5 text-xs @md:flex-row @md:items-center @md:justify-between"
            data-runtime-row={rt.id}
          >
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <Cpu className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="font-medium text-foreground">{rt.label}</span>
                {rt.isDefault && (
                  <Badge variant="secondary" className="font-normal">{t(`${P}.defaultBadge`)}</Badge>
                )}
                <span className="text-muted-foreground">
                  {rt.harnessId}{rt.model ? ` · ${rt.model}` : ''}
                </span>
              </div>
              <p className="text-muted-foreground">
                {t(`${P}.host`)}: {rt.environmentId} · {t(`${P}.activeSessions`)}: {rt.activeSessions} · {t(`${P}.modalities`)}: {rt.modalities.join(', ')}
              </p>
            </div>
            <Badge
              variant="outline"
              data-runtime-status={reason}
              className={cn(
                'shrink-0 gap-1 font-normal',
                rt.available
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                  : 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400',
              )}
            >
              {rt.available ? <CheckCircle2 className="size-3" /> : <AlertTriangle className="size-3" />}
              {t(`${P}.status.${reason}`)}
            </Badge>
          </div>
        )
      })}
    </div>
  )
}
