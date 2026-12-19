import type { AutomationSchedule, DayScheduleEntry } from '@superone/shared/agent-types'

export function normalizeTimeString(raw: string): string {
  const parts = (raw || '09:00').split(':')
  const h = Math.min(23, Math.max(0, parseInt(parts[0], 10) || 0))
  const m = Math.min(59, Math.max(0, parseInt(parts[1], 10) || 0))
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
}

export function nextDefaultTime(existing: string[]): string {
  const normalized = new Set(existing.map(normalizeTimeString))
  for (const candidate of ['09:00', '12:00', '18:00', '21:00']) {
    if (!normalized.has(candidate)) return candidate
  }
  const last = existing[existing.length - 1] ?? '09:00'
  const [h, m] = normalizeTimeString(last).split(':').map(Number)
  for (let offset = 1; offset <= 23; offset++) {
    const nextHour = (h + offset) % 24
    const candidate = `${String(nextHour).padStart(2, '0')}:${String(m).padStart(2, '0')}`
    if (!normalized.has(candidate)) return candidate
  }
  return '09:00'
}

export function normalizeMinuteSecondString(raw: string): string {
  const parts = (raw || '00:00').split(':')
  const m = Math.min(59, Math.max(0, parseInt(parts[0], 10) || 0))
  const s = Math.min(59, Math.max(0, parseInt(parts[1], 10) || 0))
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

export function nextDefaultHourlyTime(existing: string[]): string {
  const normalized = new Set(existing.map(normalizeMinuteSecondString))
  for (const candidate of ['00:00', '30:00', '15:00', '45:00', '10:00', '20:00', '40:00', '50:00']) {
    if (!normalized.has(candidate)) return candidate
  }
  for (let m = 0; m < 60; m++) {
    const candidate = `${String(m).padStart(2, '0')}:00`
    if (!normalized.has(candidate)) return candidate
  }
  return '00:00'
}

export function defaultTomorrowIso(): string {
  const tomorrow = new Date()
  tomorrow.setDate(tomorrow.getDate() + 1)
  tomorrow.setHours(9, 0, 0, 0)
  return tomorrow.toISOString()
}

export function normalizeOneTimeRuns(schedule: AutomationSchedule): string[] {
  if (schedule.runAts && schedule.runAts.length > 0) {
    return schedule.runAts
  }
  if (schedule.runAt) return [schedule.runAt]
  return [defaultTomorrowIso()]
}

export function buildOneTimeSchedule(base: AutomationSchedule, runAts: string[]): AutomationSchedule {
  const sorted = [...runAts].sort((a, b) => Date.parse(a) - Date.parse(b))
  const firstDate = sorted[0] ? new Date(sorted[0]) : null
  const timeOfDay = firstDate && !Number.isNaN(firstDate.getTime())
    ? `${String(firstDate.getHours()).padStart(2, '0')}:${String(firstDate.getMinutes()).padStart(2, '0')}`
    : base.timeOfDay ?? '09:00'
  return {
    ...base,
    type: 'one-time',
    preset: undefined,
    runAt: sorted[0],
    runAts: sorted.length > 1 ? sorted : undefined,
    timeOfDay,
    timesOfDay: undefined,
    cron: undefined,
    crons: undefined,
    dayOfWeek: undefined,
    weeklySchedules: undefined,
    dayOfMonth: undefined,
    monthlySchedules: undefined,
    minuteOfHour: undefined,
    minutesOfHour: undefined,
  }
}

export function normalizeHourlyTimes(schedule: AutomationSchedule): string[] {
  if (schedule.preset === 'hourly' && schedule.timesOfDay && schedule.timesOfDay.length > 0) {
    return schedule.timesOfDay.map(normalizeMinuteSecondString)
  }
  if (schedule.minutesOfHour && schedule.minutesOfHour.length > 0) {
    return schedule.minutesOfHour.map((m) => `${String(Math.max(0, Math.min(59, Math.trunc(m)))).padStart(2, '0')}:00`)
  }
  if (typeof schedule.minuteOfHour === 'number') {
    return [`${String(Math.max(0, Math.min(59, Math.trunc(schedule.minuteOfHour)))).padStart(2, '0')}:00`]
  }
  return ['00:00']
}

export function buildHourlySchedule(base: AutomationSchedule, times: string[]): AutomationSchedule {
  const normalized = times.map(normalizeMinuteSecondString)
  const uniqueSorted = [...new Set(normalized)].sort()
  const effective = uniqueSorted.length > 0 ? uniqueSorted : ['00:00']
  const parsed = effective.map((entry) => {
    const [m, s] = entry.split(':').map(Number)
    return { m: m ?? 0, s: s ?? 0 }
  })
  const hasSeconds = parsed.some((p) => p.s > 0)
  const uniqueMinutes = [...new Set(parsed.map((p) => p.m))].sort((a, b) => a - b)
  const crons = hasSeconds ? parsed.map((p) => `${p.s} ${p.m} * * * *`) : undefined
  return {
    ...base,
    type: 'recurring',
    preset: 'hourly',
    cron: hasSeconds ? crons![0] : `${uniqueMinutes.join(',')} * * * *`,
    crons: crons && crons.length > 1 ? crons : undefined,
    runAt: undefined,
    runAts: undefined,
    minuteOfHour: uniqueMinutes[0],
    minutesOfHour: uniqueMinutes.length > 1 ? uniqueMinutes : undefined,
    timesOfDay: normalized.length ? normalized : effective,
    dayOfWeek: undefined,
    weeklySchedules: undefined,
    dayOfMonth: undefined,
    monthlySchedules: undefined,
  }
}

export function normalizeDailyTimes(schedule: AutomationSchedule): string[] {
  if (schedule.preset !== 'hourly' && schedule.timesOfDay && schedule.timesOfDay.length > 0) {
    return schedule.timesOfDay
  }
  return [schedule.timeOfDay ?? '09:00']
}

export function buildDailySchedule(base: AutomationSchedule, times: string[]): AutomationSchedule {
  const effective = times.length > 0 ? times : ['09:00']
  const seen = new Set<string>()
  const crons: string[] = []
  for (const raw of effective) {
    const norm = normalizeTimeString(raw)
    if (seen.has(norm)) continue
    seen.add(norm)
    const [hour, min] = norm.split(':').map(Number)
    crons.push(`${min} ${hour} * * *`)
  }
  return {
    ...base,
    type: 'recurring',
    preset: 'daily',
    cron: crons[0],
    crons: crons.length > 1 ? crons : undefined,
    runAt: undefined,
    runAts: undefined,
    timeOfDay: effective[0],
    timesOfDay: effective.length > 1 ? effective : undefined,
    dayOfWeek: undefined,
    weeklySchedules: undefined,
    dayOfMonth: undefined,
    monthlySchedules: undefined,
    minuteOfHour: undefined,
    minutesOfHour: undefined,
  }
}

export function normalizeDaySchedules(
  entries: DayScheduleEntry[] | undefined,
  fallbackDays: number[] | undefined,
  fallbackTime: string | undefined,
  order: readonly number[],
): DayScheduleEntry[] {
  const validSet = new Set(order)
  const orderIndex = new Map(order.map((day, i) => [day, i]))
  const sortDays = (a: number, b: number) => (orderIndex.get(a) ?? a) - (orderIndex.get(b) ?? b)

  if (entries && entries.length > 0) {
    const byDay = new Map<number, string[]>()
    for (const entry of entries) {
      if (!validSet.has(entry.day)) continue
      const existing = byDay.get(entry.day) ?? []
      const times = entry.times.length > 0 ? entry.times : ['09:00']
      byDay.set(entry.day, [...existing, ...times])
    }
    const list = Array.from(byDay.entries())
      .sort(([a], [b]) => sortDays(a, b))
      .map(([day, times]) => ({ day, times }))
    if (list.length > 0) return list
  }

  const days = fallbackDays && fallbackDays.length > 0
    ? [...new Set(fallbackDays.filter((d) => validSet.has(d)))].sort(sortDays)
    : [order[0]!]
  const time = fallbackTime ?? '09:00'
  return (days.length > 0 ? days : [order[0]!]).map((day) => ({ day, times: [time] }))
}

function compileDayCrons(entries: DayScheduleEntry[], kind: 'weekly' | 'monthly'): string[] {
  const daysByTime = new Map<string, Set<number>>()
  for (const entry of entries) {
    for (const rawTime of entry.times) {
      const normalized = normalizeTimeString(rawTime)
      let set = daysByTime.get(normalized)
      if (!set) {
        set = new Set<number>()
        daysByTime.set(normalized, set)
      }
      set.add(entry.day)
    }
  }
  const crons: string[] = []
  for (const [time, daySet] of daysByTime.entries()) {
    const [hour, min] = time.split(':').map(Number)
    const days = Array.from(daySet).sort((a, b) => a - b).join(',')
    crons.push(kind === 'weekly' ? `${min} ${hour} * * ${days}` : `${min} ${hour} ${days} * *`)
  }
  return crons
}

export function buildWeeklySchedule(
  base: AutomationSchedule,
  entries: DayScheduleEntry[],
  order: readonly number[],
): AutomationSchedule {
  const orderIndex = new Map(order.map((day, i) => [day, i]))
  const sorted = [...entries].sort((a, b) => (orderIndex.get(a.day) ?? a.day) - (orderIndex.get(b.day) ?? b.day))
  const crons = compileDayCrons(sorted, 'weekly')
  return {
    ...base,
    type: 'recurring',
    preset: 'weekly',
    cron: crons[0],
    crons: crons.length > 1 ? crons : undefined,
    runAt: undefined,
    runAts: undefined,
    timeOfDay: sorted[0]?.times[0] ?? '09:00',
    timesOfDay: undefined,
    dayOfWeek: sorted.map((e) => e.day),
    weeklySchedules: sorted,
    dayOfMonth: undefined,
    monthlySchedules: undefined,
    minuteOfHour: undefined,
    minutesOfHour: undefined,
  }
}

export function buildMonthlySchedule(
  base: AutomationSchedule,
  entries: DayScheduleEntry[],
): AutomationSchedule {
  const sorted = [...entries].sort((a, b) => a.day - b.day)
  const crons = compileDayCrons(sorted, 'monthly')
  return {
    ...base,
    type: 'recurring',
    preset: 'monthly',
    cron: crons[0],
    crons: crons.length > 1 ? crons : undefined,
    runAt: undefined,
    runAts: undefined,
    timeOfDay: sorted[0]?.times[0] ?? '09:00',
    timesOfDay: undefined,
    dayOfWeek: undefined,
    weeklySchedules: undefined,
    dayOfMonth: sorted.map((e) => e.day),
    monthlySchedules: sorted,
    minuteOfHour: undefined,
    minutesOfHour: undefined,
  }
}

export function buildManualSchedule(): AutomationSchedule {
  return { type: 'manual' }
}

export function normalizeCustomCrons(schedule: AutomationSchedule): string[] {
  if (schedule.crons && schedule.crons.length > 0) return schedule.crons
  if (schedule.cron !== undefined) return [schedule.cron]
  return ['0 9 * * *']
}

export function buildCustomSchedule(base: AutomationSchedule, crons: string[]): AutomationSchedule {
  const list = crons.length > 0 ? crons : ['']
  return {
    ...base,
    type: 'recurring',
    preset: 'custom',
    cron: list[0],
    crons: list.length > 1 ? list : undefined,
    runAt: undefined,
    runAts: undefined,
  }
}
