import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { CalendarClock, HeartPulse } from 'lucide-react'
import { toast } from 'sonner'
import { Switch } from '@superone/ui/components/ui/switch'
import { cn } from '@superone/ui/lib/utils'
import type { BotManagementAPI, BotRoutineView } from '@superone/shared/bot-management'

const P = 'settings.bots.routines'

export function BotRoutinesPanel({ botId, api, flat = false }: { botId: string; api: BotManagementAPI; flat?: boolean }) {
  const { t } = useTranslation()
  const [routines, setRoutines] = useState<BotRoutineView[] | null>(null)
  const load = useCallback(async () => {
    try {
      setRoutines(await api.routines(botId))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
      setRoutines([])
    }
  }, [api, botId])
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- load sets state only after awaiting the routines
    void load()
  }, [load])

  if (!routines) return <p className={cn('text-xs text-muted-foreground/70', flat ? 'px-2 py-1' : 'px-3 py-2')}>{t('common.loading')}</p>
  if (!routines.length) return <p className={cn('text-xs text-muted-foreground/70', flat ? 'px-2 py-1' : 'px-3 py-3')}>{t(`${P}.empty`)}</p>
  return (
    <ul className={cn(flat ? 'space-y-0.5' : 'divide-y divide-border/60')} data-bot-routines={botId}>
      {routines.map((routine) => {
        const Icon = routine.runTarget === 'home' ? HeartPulse : CalendarClock
        return (
          <li
            key={routine.id}
            className={cn(
              'flex min-w-0 items-center gap-3',
              flat ? 'rounded-md px-2 py-1.5 hover:bg-muted/40' : 'px-3 py-2',
              !routine.enabled && 'opacity-60',
            )}
          >
            <Icon className="size-4 shrink-0 text-muted-foreground" />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium">{routine.name}</p>
              <p className="truncate text-xs text-muted-foreground">
                {routine.scheduleSummary}
                {' · '}
                {t(routine.runTarget === 'home' ? `${P}.home` : `${P}.isolated`)}
                {routine.lastRunStatus ? ` · ${t(`${P}.status.${routine.lastRunStatus}`, { defaultValue: routine.lastRunStatus })}` : ''}
                {routine.failureCount ? ` · ${t(`${P}.failures`, { count: routine.failureCount })}` : ''}
              </p>
            </div>
            <Switch
              aria-label={routine.name}
              checked={routine.enabled}
              onCheckedChange={(enabled) => {
                void api.setRoutineEnabled(routine.id, enabled, botId).then(load).catch((err) => toast.error(err instanceof Error ? err.message : String(err)))
              }}
            />
          </li>
        )
      })}
    </ul>
  )
}
