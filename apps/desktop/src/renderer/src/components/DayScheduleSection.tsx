import { useState, type ReactNode } from 'react'
import { Plus } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { DayScheduleEntry } from '@superone/shared/agent-types'
import { nextDefaultTime } from './schedule-builder'

export interface DayOption {
  value: number
  shortLabel: string
  fullLabel: string
}

export function DayScheduleSection({
  options,
  entries,
  defaultTime,
  onChange,
  onClear,
  renderTimePicker,
}: {
  options: readonly DayOption[]
  entries: DayScheduleEntry[]
  defaultTime: string
  onChange: (entries: DayScheduleEntry[]) => void
  onClear?: () => void
  renderTimePicker: (
    value: string,
    onTimeChange: (next: string) => void,
    onDelete?: () => void,
  ) => ReactNode
}) {
  const { t } = useTranslation()
  const [focusedDay, setFocusedDay] = useState<number>(entries[0]?.day ?? options[0]!.value)

  // A removed day hands focus to the first remaining one in the same render.
  const fallbackDay = entries[0]?.day ?? options[0]!.value
  if (focusedDay !== fallbackDay && !entries.some((entry) => entry.day === focusedDay)) {
    setFocusedDay(fallbackDay)
  }

  const activeEntry = entries.find((entry) => entry.day === focusedDay) ?? entries[0]
  const totalSlots = entries.reduce((sum, entry) => sum + entry.times.length, 0)
  const labelByDay = new Map(options.map((opt) => [opt.value, opt.fullLabel]))

  const commit = (nextEntries: DayScheduleEntry[]) => {
    if (nextEntries.length === 0) return
    onChange(nextEntries)
  }

  const handleDayClick = (day: number) => {
    const existing = entries.find((entry) => entry.day === day)
    if (!existing) {
      commit([...entries, { day, times: [defaultTime] }])
      setFocusedDay(day)
      return
    }
    if (day === activeEntry?.day) {
      if (entries.length <= 1) return
      const remaining = entries.filter((entry) => entry.day !== day)
      commit(remaining)
      setFocusedDay(remaining[0]!.day)
      return
    }
    setFocusedDay(day)
  }

  const handleAddTime = () => {
    if (!activeEntry) return
    const nextTime = nextDefaultTime(activeEntry.times)
    commit(entries.map((entry) => (
      entry.day === activeEntry.day
        ? { ...entry, times: [...entry.times, nextTime] }
        : entry
    )))
  }

  const handleUpdateTime = (index: number, nextTime: string) => {
    if (!activeEntry) return
    commit(entries.map((entry) => {
      if (entry.day !== activeEntry.day) return entry
      return { ...entry, times: entry.times.map((item, i) => (i === index ? nextTime : item)) }
    }))
  }

  const handleRemoveTime = (index: number) => {
    if (!activeEntry) return
    if (totalSlots <= 1) {
      onClear?.()
      return
    }
    if (activeEntry.times.length <= 1) {
      const remaining = entries.filter((entry) => entry.day !== activeEntry.day)
      commit(remaining)
      setFocusedDay(remaining[0]!.day)
      return
    }
    commit(entries.map((entry) => (
      entry.day === activeEntry.day
        ? { ...entry, times: entry.times.filter((_, i) => i !== index) }
        : entry
    )))
  }

  return (
    <div className="flex flex-col gap-2.5">
      <div className="grid grid-cols-7 gap-1">
        {options.map((opt) => {
          const entry = entries.find((item) => item.day === opt.value)
          const isFocused = activeEntry?.day === opt.value
          const isScheduled = Boolean(entry)
          return (
            <button
              key={opt.value}
              type="button"
              onClick={() => handleDayClick(opt.value)}
              aria-pressed={isScheduled}
              className={`relative whitespace-nowrap rounded-md border px-1 py-1 text-center text-[11px] tabular-nums transition-colors ${
                isFocused
                  ? 'border-primary bg-primary/15 font-medium text-primary'
                  : isScheduled
                    ? 'border-primary/50 bg-primary/5 text-primary hover:border-primary'
                    : 'border-border text-muted-foreground hover:border-primary/50'
              }`}
            >
              {opt.shortLabel}
              {entry && entry.times.length > 1 && (
                <span className="absolute bottom-0.5 left-1/2 size-1 -translate-x-1/2 rounded-full bg-primary" />
              )}
            </button>
          )
        })}
      </div>

      {activeEntry && (
        <div className="flex flex-col gap-1.5 rounded-md border border-border/70 p-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-foreground">
              {labelByDay.get(activeEntry.day) ?? String(activeEntry.day)}
            </span>
            <button
              type="button"
              onClick={handleAddTime}
              className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[11px] text-primary transition-colors hover:bg-primary/10"
            >
              <Plus className="size-3" />
              <span>{t('resources.schedule.addTime')}</span>
            </button>
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            {activeEntry.times.map((time, index) => (
              <div key={`${activeEntry.day}-${index}`} className="min-w-0">
                {renderTimePicker(
                  time,
                  (next) => handleUpdateTime(index, next),
                  totalSlots > 1 || onClear ? () => handleRemoveTime(index) : undefined,
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
