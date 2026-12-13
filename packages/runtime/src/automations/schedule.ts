import { Cron } from 'croner'
import type { AutomationSchedule } from '@superone/shared/agent-types'

export function scheduleCronList(schedule: AutomationSchedule): string[] {
  if (Array.isArray(schedule.crons) && schedule.crons.length > 0) {
    const cleaned = schedule.crons.map((c) => c.trim()).filter(Boolean)
    if (cleaned.length > 0) return cleaned
  }
  const single = schedule.cron?.trim()
  return single ? [single] : []
}

export function scheduleOneTimeDates(schedule: AutomationSchedule): Date[] {
  const rawList = Array.isArray(schedule.runAts) && schedule.runAts.length > 0
    ? schedule.runAts
    : schedule.runAt
      ? [schedule.runAt]
      : []
  const dates: Date[] = []
  for (const raw of rawList) {
    const d = new Date(raw)
    if (!Number.isNaN(d.getTime())) dates.push(d)
  }
  dates.sort((a, b) => a.getTime() - b.getTime())
  const unique: Date[] = []
  for (const d of dates) {
    const prev = unique[unique.length - 1]
    if (!prev || prev.getTime() !== d.getTime()) unique.push(d)
  }
  return unique
}

export function computeNextRuns(schedule: AutomationSchedule, count = 3, after?: Date): Date[] {
  if (count <= 0) return []
  if (schedule.type === 'manual') return []
  if (schedule.type === 'one-time') {
    const threshold = (after ?? new Date()).getTime()
    return scheduleOneTimeDates(schedule)
      .filter((d) => d.getTime() > threshold)
      .slice(0, count)
  }
  const crons = scheduleCronList(schedule)
  if (crons.length === 0) return []
  try {
    const merged: Date[] = []
    for (const expr of crons) {
      const job = new Cron(expr)
      if (typeof job.nextRuns === 'function') {
        merged.push(...job.nextRuns(count, after))
      } else {
        const single = job.nextRun(after)
        if (single) merged.push(single)
      }
    }
    merged.sort((a, b) => a.getTime() - b.getTime())
    const unique: Date[] = []
    for (const run of merged) {
      const prev = unique[unique.length - 1]
      if (!prev || prev.getTime() !== run.getTime()) {
        unique.push(run)
        if (unique.length >= count) break
      }
    }
    return unique
  } catch {
    return []
  }
}

export function minimumIntervalMinutes(schedule: AutomationSchedule, samples = 6): number | null {
  if (schedule.type !== 'recurring') return null
  const runs = computeNextRuns(schedule, samples)
  if (runs.length < 2) return null
  let shortest = Infinity
  for (let i = 1; i < runs.length; i++) {
    shortest = Math.min(shortest, (runs[i]!.getTime() - runs[i - 1]!.getTime()) / 60_000)
  }
  return Number.isFinite(shortest) ? shortest : null
}

export function computeNextRunAt(schedule: AutomationSchedule, after?: Date): string | undefined {
  if (schedule.type === 'manual') return undefined
  if (schedule.type === 'one-time') {
    if (Array.isArray(schedule.runAts) && schedule.runAts.length > 0) {
      const dates = scheduleOneTimeDates(schedule)
      if (dates.length === 0) return undefined
      const threshold = (after ?? new Date()).getTime()
      const upcoming = dates.find((d) => d.getTime() > threshold)
      if (after) return upcoming?.toISOString()
      return (upcoming ?? dates[0])?.toISOString()
    }
    if (after) return undefined
    return schedule.runAt
  }
  return computeNextRuns(schedule, 1, after)[0]?.toISOString()
}
