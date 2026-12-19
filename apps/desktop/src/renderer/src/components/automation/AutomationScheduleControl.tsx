import { lazy, Suspense, useState } from 'react'
import { CalendarClock, ChevronDown, Webhook as WebhookIcon } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import type { AutomationSchedule } from '@superone/shared/agent-types'
import { parseRemoteProjectKey } from '@superone/shared/remote-resource-key'
import { Popover, PopoverContent, PopoverTrigger } from '@superone/ui/components/ui/popover'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@superone/ui/components/ui/tabs'
import { cn } from '@superone/ui/lib/utils'
import { SELECTOR_TRIGGER_CLASS } from '@/components/chat/model-selector/GroupedModelEffortSelector'
import {
  isAutomationTargetUnavailable,
  updateActiveAutomationSchedule,
} from '@/lib/automation-composer-actions'
import { useAutomationComposerStore } from '@/stores/automation-composer'
import { useMultiHostSidebarStore } from '@/stores/multi-host-sidebar'
import { AutomationBoundWebhooksSection } from './AutomationBoundWebhooksSection'
import { useBoundAutomationWebhooks } from './use-bound-automation-webhooks'

const SchedulePicker = lazy(() => import('@/components/SchedulePicker').then((m) => ({ default: m.SchedulePicker })))

const DAY_KEY_BY_VALUE: Record<number, 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun'> = {
  1: 'mon',
  2: 'tue',
  3: 'wed',
  4: 'thu',
  5: 'fri',
  6: 'sat',
  0: 'sun',
}

function capitalizePreset(label: string): string {
  return label ? label[0]!.toUpperCase() + label.slice(1) : label
}

export function formatAutomationScheduleType(schedule: AutomationSchedule, t: TFunction): string {
  if (schedule.type === 'manual') {
    return t('resources.schedule.manual', { defaultValue: 'Manual' })
  }
  if (schedule.type === 'one-time') {
    return capitalizePreset(t('resources.schedule.preset.once'))
  }
  if (schedule.preset === 'custom') {
    return t('resources.schedule.advanced')
  }
  if (schedule.preset === 'hourly') {
    return capitalizePreset(t('resources.schedule.preset.hourly'))
  }
  if (schedule.preset === 'weekly') {
    return capitalizePreset(t('resources.schedule.preset.weekly'))
  }
  if (schedule.preset === 'monthly') {
    return capitalizePreset(t('resources.schedule.preset.monthly'))
  }
  return capitalizePreset(t('resources.schedule.preset.daily'))
}

export function formatAutomationScheduleDetail(schedule: AutomationSchedule, t: TFunction): string {
  if (schedule.type === 'manual') {
    return t('resources.schedule.manual', { defaultValue: 'Manual' })
  }
  if (schedule.preset === 'custom') {
    const list = schedule.crons?.filter(Boolean)
    if (list && list.length > 0) return list.join(' · ')
    return schedule.cron?.trim() || t('resources.schedule.label')
  }
  if (schedule.type === 'one-time') {
    const rawRuns = schedule.runAts?.length ? schedule.runAts : schedule.runAt ? [schedule.runAt] : []
    const formatted = rawRuns.flatMap((iso) => {
      const date = new Date(iso)
      if (Number.isNaN(date.getTime())) return []
      const md = `${date.getMonth() + 1}/${date.getDate()}`
      const hh = String(date.getHours()).padStart(2, '0')
      const mm = String(date.getMinutes()).padStart(2, '0')
      return [`${md} ${hh}:${mm}`]
    })
    if (formatted.length > 0) {
      return `${capitalizePreset(t('resources.schedule.preset.once'))} ${formatted.join(' · ')}`
    }
    return capitalizePreset(t('resources.schedule.preset.once'))
  }
  if (schedule.preset === 'hourly') {
    if (schedule.timesOfDay && schedule.timesOfDay.length > 0) {
      const formatted = schedule.timesOfDay.map((entry) => {
        const [mm = '00', ss = '00'] = entry.split(':')
        return ss === '00' ? `:${mm}` : `${mm}:${ss}`
      })
      return `${capitalizePreset(t('resources.schedule.preset.hourly'))} ${formatted.join(', ')}`
    }
    const mins = schedule.minutesOfHour?.length
      ? schedule.minutesOfHour
      : [schedule.minuteOfHour ?? 0]
    return `${capitalizePreset(t('resources.schedule.preset.hourly'))} ${mins.map((m) => `:${String(m).padStart(2, '0')}`).join(', ')}`
  }
  if (schedule.preset === 'weekly') {
    const entries = schedule.weeklySchedules?.length
      ? schedule.weeklySchedules
      : (schedule.dayOfWeek?.length ? schedule.dayOfWeek : [1]).map((day) => ({
          day,
          times: [schedule.timeOfDay ?? '09:00'],
        }))
    const labelOf = (day: number) => {
      const key = DAY_KEY_BY_VALUE[day]
      return key ? t(`resources.schedule.days.${key}`) : String(day)
    }
    const allSingleSameTime = entries.every((e) => e.times.length === 1 && e.times[0] === entries[0]!.times[0])
    if (allSingleSameTime) {
      return `${entries.map((e) => labelOf(e.day)).join(', ')} ${entries[0]!.times[0]}`.trim()
    }
    return entries.map((e) => `${labelOf(e.day)} ${e.times.join(', ')}`).join(' · ')
  }
  if (schedule.preset === 'monthly') {
    const entries = schedule.monthlySchedules?.length
      ? [...schedule.monthlySchedules].sort((a, b) => a.day - b.day)
      : [...(schedule.dayOfMonth?.length ? schedule.dayOfMonth : [1])]
          .sort((a, b) => a - b)
          .map((day) => ({ day, times: [schedule.timeOfDay ?? '09:00'] }))
    const allSingleSameTime = entries.every((e) => e.times.length === 1 && e.times[0] === entries[0]!.times[0])
    if (allSingleSameTime) {
      const days = entries.map((e) => e.day).join(', ')
      return `${capitalizePreset(t('resources.schedule.preset.monthly'))} ${t('resources.schedule.dayOfMonth', { days })} ${entries[0]!.times[0]}`.trim()
    }
    const parts = entries.map((e) => `${t('resources.schedule.dayOfMonth', { days: String(e.day) })} ${e.times.join(', ')}`)
    return `${capitalizePreset(t('resources.schedule.preset.monthly'))} ${parts.join(' · ')}`.trim()
  }
  const dailyTimes = schedule.timesOfDay?.length ? schedule.timesOfDay : [schedule.timeOfDay ?? '09:00']
  return `${capitalizePreset(t('resources.schedule.preset.daily'))} ${dailyTimes.join(', ')}`
}

export function formatAutomationScheduleSummary(schedule: AutomationSchedule, t: TFunction): string {
  if (schedule.type === 'manual') {
    return formatAutomationScheduleDetail(schedule, t)
  }
  if (schedule.preset === 'custom') {
    const list = schedule.crons?.filter(Boolean)
    if (list && list.length > 1) return t('resources.schedule.cronsCount', { count: list.length })
    return schedule.cron?.trim() || t('resources.schedule.label')
  }
  if (schedule.type === 'one-time') {
    const rawRuns = schedule.runAts?.length ? schedule.runAts : schedule.runAt ? [schedule.runAt] : []
    if (rawRuns.length > 1) return t('resources.schedule.onceCount', { count: rawRuns.length })
    return formatAutomationScheduleDetail(schedule, t)
  }
  if (schedule.preset === 'hourly') {
    const count = schedule.timesOfDay?.length
      ?? (schedule.minutesOfHour?.length ? schedule.minutesOfHour.length : 1)
    if (count > 1) {
      return `${capitalizePreset(t('resources.schedule.preset.hourly'))} ${t('resources.schedule.timesCount', { count })}`
    }
    return formatAutomationScheduleDetail(schedule, t)
  }
  if (schedule.preset === 'weekly') {
    const entries = schedule.weeklySchedules?.length
      ? schedule.weeklySchedules
      : (schedule.dayOfWeek?.length ? schedule.dayOfWeek : [1]).map((day) => ({
          day,
          times: [schedule.timeOfDay ?? '09:00'],
        }))
    const totalTimes = entries.reduce((sum, entry) => sum + entry.times.length, 0)
    if (totalTimes > 1) {
      return `${capitalizePreset(t('resources.schedule.preset.weekly'))} ${t('resources.schedule.timesCount', { count: totalTimes })}`
    }
    return formatAutomationScheduleDetail(schedule, t)
  }
  if (schedule.preset === 'monthly') {
    const entries = schedule.monthlySchedules?.length
      ? schedule.monthlySchedules
      : (schedule.dayOfMonth?.length ? schedule.dayOfMonth : [1]).map((day) => ({
          day,
          times: [schedule.timeOfDay ?? '09:00'],
        }))
    const totalTimes = entries.reduce((sum, entry) => sum + entry.times.length, 0)
    if (totalTimes > 1) {
      return `${capitalizePreset(t('resources.schedule.preset.monthly'))} ${t('resources.schedule.timesCount', { count: totalTimes })}`
    }
    return formatAutomationScheduleDetail(schedule, t)
  }
  const dailyTimes = schedule.timesOfDay?.length ? schedule.timesOfDay : [schedule.timeOfDay ?? '09:00']
  if (dailyTimes.length > 1) {
    return `${capitalizePreset(t('resources.schedule.preset.daily'))} ${t('resources.schedule.timesCount', { count: dailyTimes.length })}`
  }
  return formatAutomationScheduleDetail(schedule, t)
}

export function AutomationStatusBanner() {
  const { t } = useTranslation()
  const draft = useAutomationComposerStore((state) => state.active)
  const environments = useMultiHostSidebarStore((state) => state.environments)

  if (!draft) return null

  const executionPath = draft.editAutomation ? draft.editAutomation.projectPath : draft.projectPath
  const unavailable = isAutomationTargetUnavailable(executionPath, environments)
  const message = unavailable ? t('resources.automation.environmentUnavailable') : draft.error

  if (!message) return null

  return (
    <p role="alert" className="mb-1.5 px-1 text-xs text-destructive">
      {message}
    </p>
  )
}

export function AutomationScheduleControl() {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [tab, setTab] = useState<'schedule' | 'webhook'>('schedule')
  const draft = useAutomationComposerStore((state) => state.active)
  const editAutomationId = draft?.editAutomation?.id
  const targetPath = draft?.editAutomation?.projectPath ?? draft?.projectPath
  const isRemote = Boolean(parseRemoteProjectKey(targetPath ?? ''))
  const boundWebhooks = useBoundAutomationWebhooks(editAutomationId, targetPath)

  if (!draft) return null

  const isWebhookTrigger = draft.schedule.type === 'manual' && boundWebhooks.length > 0
  const summary = isWebhookTrigger
    ? t('resources.automation.webhookTrigger', { defaultValue: 'Webhook' })
    : formatAutomationScheduleSummary(draft.schedule, t)
  const detail = isWebhookTrigger
    ? boundWebhooks.map((wh) => wh.name).join(', ')
    : formatAutomationScheduleDetail(draft.schedule, t)

  const isReadOnly = draft.busy

  const handleOpenChange = (nextOpen: boolean) => {
    if (isReadOnly) return
    setOpen(nextOpen)
  }

  return (
    <Popover open={open && !isReadOnly} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-testid="automation-schedule-trigger"
          disabled={isReadOnly}
          aria-label={t('resources.schedule.label')}
          title={detail}
          className={cn(SELECTOR_TRIGGER_CLASS, 'max-w-[220px] shrink-0 disabled:pointer-events-none disabled:opacity-50')}
        >
          {isWebhookTrigger ? <WebhookIcon className="size-3.5 shrink-0" /> : <CalendarClock className="size-3.5 shrink-0" />}
          <span className="min-w-0 truncate">{summary}</span>
          <ChevronDown className={cn('size-3 shrink-0 transition-transform duration-200', open && 'rotate-180')} />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        side="top"
        sideOffset={8}
        className="w-[356px] overflow-y-auto p-0"
        style={{ maxHeight: 'var(--radix-popper-available-height)' }}
      >
        <Tabs value={tab} onValueChange={(v) => setTab(v as 'schedule' | 'webhook')} className="gap-0">
          <div className="px-3 pt-3">
            <TabsList className="grid h-9 w-full grid-cols-2">
              <TabsTrigger value="schedule" className="gap-1.5 py-1.5 text-xs">
                <CalendarClock className="size-3.5" />
                {t('resources.schedule.label', { defaultValue: 'Schedule' })}
              </TabsTrigger>
              <TabsTrigger value="webhook" className="gap-1.5 py-1.5 text-xs">
                <WebhookIcon className="size-3.5" />
                {t('webhooks.title', { defaultValue: 'Webhooks' })}
              </TabsTrigger>
            </TabsList>
          </div>
          <TabsContent value="schedule" className="mt-0 p-3">
            <Suspense fallback={<div className="h-24" role="status" aria-busy="true" />}>
              <SchedulePicker value={draft.schedule} onChange={updateActiveAutomationSchedule} />
            </Suspense>
          </TabsContent>
          <TabsContent value="webhook" className="mt-0">
            {!draft.editAutomation ? (
              <p className="px-3 py-4 text-center text-xs text-muted-foreground">
                {t('webhooks.saveAutomationFirst', {
                  defaultValue: 'Save this automation first to bind webhook triggers.',
                })}
              </p>
            ) : isRemote ? (
              <p className="px-3 py-4 text-center text-xs text-muted-foreground">
                {t('webhooks.localOnly', {
                  defaultValue: 'Webhooks are only available for local projects.',
                })}
              </p>
            ) : (
              <AutomationBoundWebhooksSection
                boundWebhooks={boundWebhooks}
                onOpenWebhooks={() => setOpen(false)}
              />
            )}
          </TabsContent>
        </Tabs>
      </PopoverContent>
    </Popover>
  )
}
