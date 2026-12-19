import { useState, useMemo } from 'react'
import { CalendarIcon, Clock, Plus, X } from 'lucide-react'
import { format } from 'date-fns'
import { useTranslation } from 'react-i18next'
import { Calendar } from '@superone/ui/components/ui/calendar'
import { Button } from '@superone/ui/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@superone/ui/components/ui/popover'
import type { AutomationSchedule } from '@superone/shared/agent-types'
import { computeNextRuns } from '@superone/runtime/automations/schedule'
import { DayScheduleSection, type DayOption } from './DayScheduleSection'
import {
  buildCustomSchedule,
  buildDailySchedule,
  buildHourlySchedule,
  buildManualSchedule,
  buildMonthlySchedule,
  buildOneTimeSchedule,
  buildWeeklySchedule,
  nextDefaultHourlyTime,
  nextDefaultTime,
  normalizeCustomCrons,
  normalizeDailyTimes,
  normalizeDaySchedules,
  normalizeHourlyTimes,
  normalizeOneTimeRuns,
} from './schedule-builder'

const DAY_KEYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const
const DAY_VALUES = [1, 2, 3, 4, 5, 6, 0] as const
const MONTH_VALUES = Array.from({ length: 31 }, (_, i) => i + 1)

type SchedulePreset = 'once' | 'hourly' | 'daily' | 'weekly' | 'monthly'

function formatNextRun(d: Date): string {
  return format(d, 'MMM d HH:mm')
}

function normalizeTimeDraft(raw: string, maxFirst = 23, fallback = '09:00'): string {
  const parts = (raw || fallback).split(':')
  const first = Math.min(maxFirst, Math.max(0, parseInt(parts[0] ?? '', 10) || 0))
  const second = Math.min(59, Math.max(0, parseInt(parts[1] ?? '', 10) || 0))
  return `${String(first).padStart(2, '0')}:${String(second).padStart(2, '0')}`
}

/** A finished clock value. Partial text such as "14:3" is still being typed. */
function finishedClock(raw: string, maxFirst = 23): { first: number; second: number } | null {
  const match = /^(\d{2}):(\d{2})$/.exec(raw)
  if (!match) return null
  const first = Number(match[1])
  const second = Number(match[2])
  if (first > maxFirst || second > 59) return null
  return { first, second }
}

function TimePicker({
  value,
  onChange,
  onFocus,
  onBlur,
  onDelete,
  mode = 'hh:mm',
  className,
}: {
  value: string
  onChange: (v: string) => void
  onFocus?: () => void
  onBlur?: () => void
  onDelete?: () => void
  mode?: 'hh:mm' | 'mm:ss'
  className?: string
}) {
  const { t } = useTranslation()
  const maxFirst = mode === 'mm:ss' ? 59 : 23
  const fallback = mode === 'mm:ss' ? '00:00' : '09:00'
  const label = mode === 'mm:ss' ? 'MM:SS' : 'HH:MM'

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const raw = e.target.value.replace(/[^\d:]/g, '')
    if (raw.length <= 5) {
      onChange(raw)
    }
  }

  const handleBlur = (event: React.FocusEvent<HTMLInputElement>) => {
    const next = normalizeTimeDraft(event.currentTarget.value, maxFirst, fallback)
    if (next !== value) onChange(next)
    onBlur?.()
  }

  return (
    <div
      className={`flex min-w-0 items-center gap-1.5 rounded-md border border-input bg-transparent px-2 py-1 focus-within:ring-1 focus-within:ring-ring ${className ?? 'w-full'}`}
    >
      <Clock className="size-3.5 shrink-0 text-muted-foreground" />
      <input
        type="text"
        inputMode="numeric"
        value={value}
        onChange={handleChange}
        onFocus={onFocus}
        onBlur={handleBlur}
        placeholder={label}
        aria-label={label}
        className="min-w-0 flex-1 bg-transparent text-center text-xs tabular-nums outline-none"
      />
      {onDelete && (
        <button
          type="button"
          aria-label={t('common.delete')}
          onClick={onDelete}
          className="shrink-0 rounded p-0.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <X className="size-3" />
        </button>
      )}
    </div>
  )
}

function OneTimeRow({
  iso,
  canDelete,
  onChange,
  onDelete,
}: {
  iso: string
  canDelete: boolean
  onChange: (nextIso: string) => void
  onDelete: () => void
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [timeFocused, setTimeFocused] = useState(false)
  const parsed = new Date(iso)
  const validDate = Number.isNaN(parsed.getTime()) ? undefined : parsed
  const timeStr = validDate
    ? `${String(validDate.getHours()).padStart(2, '0')}:${String(validDate.getMinutes()).padStart(2, '0')}`
    : '09:00'
  // The field is bound to an ISO instant, which cannot represent "14:3".
  // Keep that text locally until it is a finished HH:MM or the field blurs.
  const [timeDraft, setTimeDraft] = useState(timeStr)
  if (!timeFocused && timeDraft !== timeStr) setTimeDraft(timeStr)

  const handleDate = (date: Date | undefined) => {
    if (!date) return
    const [hh, mm] = timeStr.split(':').map(Number)
    const next = new Date(date)
    next.setHours(hh, mm, 0, 0)
    onChange(next.toISOString())
    setOpen(false)
  }

  const handleTime = (nextTime: string) => {
    const finished = finishedClock(nextTime)
    if (!finished) {
      setTimeDraft(nextTime)
      return
    }
    setTimeDraft(nextTime)
    const base = validDate ? new Date(validDate) : new Date()
    base.setHours(finished.first, finished.second, 0, 0)
    const nextIso = base.toISOString()
    if (nextIso !== iso) onChange(nextIso)
  }

  return (
    <div className="flex items-center gap-1.5">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button variant="outline" size="sm" className="h-7 min-w-0 flex-1 justify-start gap-1.5 px-2 text-xs font-normal">
            <CalendarIcon className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="truncate">{validDate ? format(validDate, 'MMM d, yyyy') : t('resources.schedule.pickDate')}</span>
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-auto border-border p-0">
          <Calendar
            mode="single"
            selected={validDate}
            onSelect={handleDate}
            disabled={(date) => date < new Date(new Date().setHours(0, 0, 0, 0))}
          />
        </PopoverContent>
      </Popover>
      <TimePicker
        value={timeDraft}
        onChange={handleTime}
        onFocus={() => setTimeFocused(true)}
        onBlur={() => setTimeFocused(false)}
        onDelete={canDelete ? onDelete : undefined}
        className="w-28 shrink-0"
      />
    </div>
  )
}

export function SchedulePicker({
  value,
  onChange,
}: {
  value: AutomationSchedule
  onChange: (schedule: AutomationSchedule) => void
}) {
  const { t } = useTranslation()
  const [advanced, setAdvanced] = useState(value.preset === 'custom')
  const [hourlyDrafts, setHourlyDrafts] = useState<Record<number, string>>({})
  const preset: SchedulePreset | null = value.type === 'manual'
    ? null
    : (value.preset as SchedulePreset) ?? (value.type === 'one-time' ? 'once' : 'daily')

  const nextRuns = useMemo(() => computeNextRuns(value, 3), [value])

  const weeklyOptions = useMemo<DayOption[]>(
    () => DAY_KEYS.map((key, i) => {
      const label = t(`resources.schedule.days.${key}`)
      return { value: DAY_VALUES[i]!, shortLabel: label, fullLabel: label }
    }),
    [t],
  )

  const monthlyOptions = useMemo<DayOption[]>(
    () => MONTH_VALUES.map((day) => ({
      value: day,
      shortLabel: String(day),
      fullLabel: t('resources.schedule.dayOfMonth', { days: String(day) }),
    })),
    [t],
  )

  const setPreset = (p: SchedulePreset) => {
    if (p === 'once') {
      onChange(buildOneTimeSchedule(value, normalizeOneTimeRuns(value)))
    } else if (p === 'hourly') {
      onChange(buildHourlySchedule(value, normalizeHourlyTimes(value)))
    } else if (p === 'daily') {
      onChange(buildDailySchedule(value, normalizeDailyTimes(value)))
    } else if (p === 'weekly') {
      const entries = normalizeDaySchedules(value.weeklySchedules, value.dayOfWeek, value.timeOfDay, DAY_VALUES)
      onChange(buildWeeklySchedule(value, entries, DAY_VALUES))
    } else {
      const entries = normalizeDaySchedules(value.monthlySchedules, value.dayOfMonth, value.timeOfDay, MONTH_VALUES)
      onChange(buildMonthlySchedule(value, entries))
    }
    setAdvanced(false)
  }

  const oneTimeRuns = normalizeOneTimeRuns(value)
  const hourlyTimes = normalizeHourlyTimes(value)
  const dailyTimes = normalizeDailyTimes(value)
  const weeklyEntries = normalizeDaySchedules(value.weeklySchedules, value.dayOfWeek, value.timeOfDay, DAY_VALUES)
  const monthlyEntries = normalizeDaySchedules(value.monthlySchedules, value.dayOfMonth, value.timeOfDay, MONTH_VALUES)
  const customCrons = normalizeCustomCrons(value)

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium text-muted-foreground">
          {advanced ? t('resources.schedule.cronExpression') : t('resources.schedule.timePicker')}
        </span>
        <button
          type="button"
          className="text-[11px] text-muted-foreground underline"
          onClick={() => {
            if (!advanced) {
              setAdvanced(true)
              if (value.preset !== 'custom') {
                onChange(buildCustomSchedule(value, normalizeCustomCrons(value)))
              }
            } else {
              setAdvanced(false)
            }
          }}
        >
          {advanced ? t('resources.schedule.simple') : t('resources.schedule.advanced')}
        </button>
      </div>

      {!advanced && (
        <>
          <div className="flex flex-wrap gap-1.5">
            {(['once', 'hourly', 'daily', 'weekly', 'monthly'] as SchedulePreset[]).map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => setPreset(p)}
                className={`whitespace-nowrap rounded-full border px-2.5 py-0.5 text-[11px] capitalize transition-colors ${
                  preset === p
                    ? 'border-primary bg-primary/10 text-primary'
                    : 'border-border text-muted-foreground hover:border-primary/50'
                }`}
              >
                {t(`resources.schedule.preset.${p}`)}
              </button>
            ))}
          </div>

          {preset === 'once' && (
            <div className="flex flex-col gap-2">
              <div className="flex flex-col gap-1.5">
                {oneTimeRuns.map((iso, index) => (
                  <OneTimeRow
                    key={index}
                    iso={iso}
                    canDelete
                    onChange={(nextIso) => {
                      const next = oneTimeRuns.map((item, i) => (i === index ? nextIso : item))
                      onChange(buildOneTimeSchedule(value, next))
                    }}
                    onDelete={() => {
                      if (oneTimeRuns.length <= 1) {
                        onChange(buildManualSchedule())
                        return
                      }
                      onChange(buildOneTimeSchedule(value, oneTimeRuns.filter((_, i) => i !== index)))
                    }}
                  />
                ))}
              </div>
              <button
                type="button"
                onClick={() => {
                  const last = new Date(oneTimeRuns[oneTimeRuns.length - 1]!)
                  const next = Number.isNaN(last.getTime()) ? new Date() : new Date(last.getTime() + 60 * 60_000)
                  onChange(buildOneTimeSchedule(value, [...oneTimeRuns, next.toISOString()]))
                }}
                className="inline-flex w-fit items-center gap-0.5 rounded px-1.5 py-0.5 text-[11px] text-primary transition-colors hover:bg-primary/10"
              >
                <Plus className="size-3" />
                <span>{t('resources.schedule.addTime')}</span>
              </button>
            </div>
          )}

          {preset === 'hourly' && (
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs text-muted-foreground">{t('resources.schedule.atMinute')}</span>
                <button
                  type="button"
                  onClick={() => {
                    setHourlyDrafts({})
                    onChange(buildHourlySchedule(value, [...hourlyTimes, nextDefaultHourlyTime(hourlyTimes)]))
                  }}
                  className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[11px] text-primary transition-colors hover:bg-primary/10"
                >
                  <Plus className="size-3" />
                  <span>{t('resources.schedule.addTime')}</span>
                </button>
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                {hourlyTimes.map((time, index) => (
                  <TimePicker
                    key={index}
                    mode="mm:ss"
                    value={hourlyDrafts[index] ?? time}
                    onChange={(next) => {
                      setHourlyDrafts((prev) => ({ ...prev, [index]: next }))
                      if (finishedClock(next, 59)) {
                        const updated = hourlyTimes.map((item, i) => (i === index ? next : item))
                        onChange(buildHourlySchedule(value, updated))
                      }
                    }}
                    onBlur={() => {
                      setHourlyDrafts((prev) => {
                        const rest = { ...prev }
                        delete rest[index]
                        return rest
                      })
                    }}
                    onDelete={() => {
                      setHourlyDrafts({})
                      if (hourlyTimes.length <= 1) {
                        onChange(buildManualSchedule())
                        return
                      }
                      onChange(buildHourlySchedule(value, hourlyTimes.filter((_, i) => i !== index)))
                    }}
                  />
                ))}
              </div>
            </div>
          )}

          {preset === 'daily' && (
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs text-muted-foreground">{t('resources.schedule.time')}</span>
                <button
                  type="button"
                  onClick={() => onChange(buildDailySchedule(value, [...dailyTimes, nextDefaultTime(dailyTimes)]))}
                  className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[11px] text-primary transition-colors hover:bg-primary/10"
                >
                  <Plus className="size-3" />
                  <span>{t('resources.schedule.addTime')}</span>
                </button>
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                {dailyTimes.map((time, index) => (
                  <TimePicker
                    key={index}
                    value={time}
                    onChange={(next) => {
                      const updated = dailyTimes.map((item, i) => (i === index ? next : item))
                      onChange(buildDailySchedule(value, updated))
                    }}
                    onDelete={() => {
                      if (dailyTimes.length <= 1) {
                        onChange(buildManualSchedule())
                        return
                      }
                      onChange(buildDailySchedule(value, dailyTimes.filter((_, i) => i !== index)))
                    }}
                  />
                ))}
              </div>
            </div>
          )}

          {preset === 'weekly' && (
            <DayScheduleSection
              options={weeklyOptions}
              entries={weeklyEntries}
              defaultTime={value.timeOfDay ?? '09:00'}
              onChange={(next) => onChange(buildWeeklySchedule(value, next, DAY_VALUES))}
              onClear={() => onChange(buildManualSchedule())}
              renderTimePicker={(timeVal, onTimeChange, onDelete) => (
                <TimePicker value={timeVal} onChange={onTimeChange} onDelete={onDelete} />
              )}
            />
          )}

          {preset === 'monthly' && (
            <DayScheduleSection
              options={monthlyOptions}
              entries={monthlyEntries}
              defaultTime={value.timeOfDay ?? '09:00'}
              onChange={(next) => onChange(buildMonthlySchedule(value, next))}
              onClear={() => onChange(buildManualSchedule())}
              renderTimePicker={(timeVal, onTimeChange, onDelete) => (
                <TimePicker value={timeVal} onChange={onTimeChange} onDelete={onDelete} />
              )}
            />
          )}
        </>
      )}

      {advanced && (
        <div className="flex flex-col gap-2">
          <div className="flex flex-col gap-1.5">
            {customCrons.map((expr, index) => (
              <div key={index} className="flex items-center gap-1">
                <input
                  type="text"
                  className="min-w-0 flex-1 rounded-md border border-input bg-transparent px-2 py-1 font-mono text-xs outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  value={expr}
                  onChange={(e) => {
                    const next = customCrons.map((item, i) => (i === index ? e.target.value : item))
                    onChange(buildCustomSchedule(value, next))
                  }}
                  placeholder="0 9 * * 1-5"
                />
                <button
                  type="button"
                  aria-label={t('common.delete')}
                  onClick={() => {
                    if (customCrons.length <= 1) {
                      onChange(buildManualSchedule())
                      setAdvanced(false)
                      return
                    }
                    onChange(buildCustomSchedule(value, customCrons.filter((_, i) => i !== index)))
                  }}
                  className="rounded p-0.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                >
                  <X className="size-3" />
                </button>
              </div>
            ))}
          </div>
          <button
            type="button"
            onClick={() => onChange(buildCustomSchedule(value, [...customCrons, '0 9 * * *']))}
            className="inline-flex w-fit items-center gap-0.5 rounded px-1.5 py-0.5 text-[11px] text-primary transition-colors hover:bg-primary/10"
          >
            <Plus className="size-3" />
            <span>{t('resources.schedule.addCron')}</span>
          </button>
        </div>
      )}

      {nextRuns.length > 0 && (
        <div className="text-[11px] text-muted-foreground">
          {t('resources.schedule.nextRuns', { runs: nextRuns.map(formatNextRun).join(', ') })}
        </div>
      )}
    </div>
  )
}
