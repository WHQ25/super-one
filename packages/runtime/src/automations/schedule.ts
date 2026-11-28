/**
 * Shared automation schedule helpers (desktop + node parity).
 * Electron-free; depends only on croner + shared schedule types.
 */

import { Cron } from 'croner'
import type { AutomationSchedule } from '@superone/shared/agent-types'

/**
 * Compute the next run instant for a schedule.
 * - one-time: returns `runAt` as-is (ISO string)
 * - recurring: uses croner next fire time
 */
/** The shortest gap between upcoming runs of a recurring schedule, in minutes; null for one-time or unparseable. */
export function minimumIntervalMinutes(schedule: AutomationSchedule, samples = 6): number | null {
  if (schedule.type !== 'recurring' || !schedule.cron) return null
  try {
    const runs = new Cron(schedule.cron).nextRuns(samples)
    let shortest = Infinity
    for (let i = 1; i < runs.length; i++) shortest = Math.min(shortest, (runs[i]!.getTime() - runs[i - 1]!.getTime()) / 60_000)
    return Number.isFinite(shortest) ? shortest : null
  } catch {
    return null
  }
}

export function computeNextRunAt(schedule: AutomationSchedule): string | undefined {
  if (schedule.type === 'one-time') {
    return schedule.runAt
  }
  if (!schedule.cron) return undefined
  try {
    const job = new Cron(schedule.cron)
    const next = job.nextRun()
    return next?.toISOString()
  } catch {
    return undefined
  }
}
